import "dotenv/config";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import connectPgSimple from "connect-pg-simple";
import express from "express";
import { rateLimit } from "express-rate-limit";
import session from "express-session";
import helmet from "helmet";
import multer from "multer";
import pg from "pg";
import { defaultPositions } from "./lib/defaults.js";
import { hashMatric, HttpError, normalizeMatric, validateBallot, validateNewPassword, validateSupportMessage } from "./lib/validation.js";

const { Pool } = pg;
const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const production = process.env.NODE_ENV === "production";

function requiredEnv(name, minLength = 1) {
  const value = process.env[name];
  if (!value || value.length < minLength) {
    throw new Error(`${name} must be configured with at least ${minLength} characters.`);
  }
  return value;
}

const sessionSecret = requiredEnv("SESSION_SECRET", 32);
const matricSecret = requiredEnv("MATRIC_HMAC_SECRET", 32);
const encryptionKey = Buffer.from(requiredEnv("MATRIC_ENCRYPTION_KEY", 64), "hex");
if (encryptionKey.length !== 32) throw new Error("MATRIC_ENCRYPTION_KEY must be 64 hexadecimal characters.");
const databaseUrl = requiredEnv("DATABASE_URL");
const pool = new Pool({
  connectionString: databaseUrl,
  ssl: production ? { rejectUnauthorized: true } : undefined,
  max: Number.parseInt(process.env.DB_POOL_SIZE || "10", 10)
});
const PgSession = connectPgSimple(session);
const csrfToken = () => randomBytes(32).toString("base64url");

function requireText(value, label, maxLength) {
  if (typeof value !== "string") throw new HttpError(400, `${label} is required.`);
  const result = value.trim();
  if (!result || result.length > maxLength) throw new HttpError(400, `${label} must be between 1 and ${maxLength} characters.`);
  return result;
}

function encryptMatric(value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext, nonce, tag: cipher.getAuthTag() };
}

function decryptMatric(row) {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, row.matric_nonce);
  decipher.setAuthTag(row.matric_tag);
  return Buffer.concat([decipher.update(row.matric_ciphertext), decipher.final()]).toString("utf8");
}

function toPublicCandidate(row) {
  return {
    id: row.id,
    positionId: row.position_id,
    name: row.full_name,
    manifesto: row.manifesto,
    status: row.status,
    photo: `data:${row.photo_mime};base64,${row.photo.toString("base64")}`
  };
}

async function initializeDatabase() {
  const schema = await readFile(path.join(root, "db/schema.sql"), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74123, 1001)");
    await client.query(schema);
    const election = await client.query("SELECT id FROM elections ORDER BY created_at DESC LIMIT 1");
    let electionId = election.rows[0]?.id;
    if (!electionId) {
      const created = await client.query("INSERT INTO elections (name) VALUES ($1) RETURNING id", ["DELSU Economics Department Election"]);
      electionId = created.rows[0].id;
    }
    const positionMigration = await client.query(
      "SELECT 1 FROM app_migrations WHERE name = 'default-positions-v2'"
    );
    if (!positionMigration.rowCount) {
      await client.query(
        `WITH defaults AS (
           SELECT name, sort_order::int
           FROM unnest($2::text[]) WITH ORDINALITY AS defaults(name, sort_order)
         ),
         missing AS (
           SELECT defaults.name,
             (SELECT coalesce(max(sort_order), 0) FROM positions WHERE election_id = $1)
               + row_number() OVER (ORDER BY defaults.sort_order)::int AS sort_order
           FROM defaults
           WHERE NOT EXISTS (
             SELECT 1 FROM positions
             WHERE positions.election_id = $1 AND positions.name = defaults.name
           )
         )
         INSERT INTO positions (election_id, name, sort_order)
         SELECT $1, name, sort_order FROM missing`,
        [electionId, defaultPositions]
      );
      await client.query(
        "INSERT INTO app_migrations (name) VALUES ('default-positions-v2')"
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getCurrentElection(client = pool) {
  const result = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1");
  if (!result.rows[0]) throw new Error("Election is not initialized.");
  return result.rows[0];
}

async function refreshTimedElection(client = pool) {
  const election = await getCurrentElection(client);
  if (election.status === "ongoing" && new Date(election.ends_at) <= new Date()) {
    await client.query(
      "UPDATE elections SET status = 'ended' WHERE id = $1 AND status = 'ongoing' AND ends_at <= now()",
      [election.id]
    );
    return getCurrentElection(client);
  }
  return election;
}

async function audit(adminId, action, details = {}, client = pool) {
  await client.query(
    "INSERT INTO audit_logs (administrator_id, action, details) VALUES ($1, $2, $3::jsonb)",
    [adminId, action, JSON.stringify(details)]
  );
}

function draftOperation(action, handler) {
  return async (req, res, next) => {
    const client = await pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      await client.query("SELECT pg_advisory_xact_lock(74123, 1002)");
      const current = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1 FOR UPDATE");
      const election = current.rows[0];
      if (!election) throw new Error("Election is not initialized.");
      if (election.status !== "not_started") throw new HttpError(409, "Election setup is locked after voting starts.");
      const outcome = await handler(req, client, election);
      const auditAction = typeof action === "function" ? action(req, outcome) : action;
      await audit(req.session.adminId, auditAction, outcome?.auditDetails || {}, client);
      await client.query("COMMIT");
      transactionOpen = false;
      if (outcome?.status === 204) return res.status(204).end();
      res.status(outcome?.status || 200).json(outcome?.body ?? { ok: true });
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK");
      next(error);
    } finally {
      client.release();
    }
  };
}

function ensureCsrf(req, _res, next) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin) {
    try {
      const url = new URL(origin);
      if (url.host !== req.get("host") || (production && url.protocol !== "https:")) {
        throw new HttpError(403, "Request origin was rejected.");
      }
    } catch (error) {
      return next(error instanceof HttpError ? error : new HttpError(403, "Request origin was rejected."));
    }
  }
  if (!req.session.csrfToken || req.get("x-csrf-token") !== req.session.csrfToken) {
    return next(new HttpError(403, "Session token is missing or expired. Refresh and try again."));
  }
  next();
}

function requireAdmin(req, _res, next) {
  if (req.session.role !== "admin" || !req.session.adminId) return next(new HttpError(401, "Administrator sign-in required."));
  next();
}

async function requireStudent(req, _res, next) {
  if (req.session.role !== "student" || !req.session.studentId) return next(new HttpError(401, "Student sign-in required."));
  try {
    const student = await pool.query(
      "SELECT 1 FROM students WHERE id = $1 AND disabled_at IS NULL",
      [req.session.studentId]
    );
    if (!student.rowCount) return next(new HttpError(401, "Student registration is disabled. Contact the election administrator."));
    next();
  } catch (error) {
    next(error);
  }
}

app.set("trust proxy", production ? 1 : false);
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: "1mb", type: "application/json" }));
app.use(session({
  store: new PgSession({ pool, tableName: "web_sessions", createTableIfMissing: true }),
  name: "delsu.election.sid",
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === "true" || production,
    sameSite: "strict",
    maxAge: 8 * 60 * 60 * 1000
  }
}));
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  res.vary("Cookie");
  if (!req.session.csrfToken) req.session.csrfToken = csrfToken();
  next();
});
app.use("/api", ensureCsrf);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again later." }
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    const supported = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!supported.has(file.mimetype)) return callback(new HttpError(400, "Use a JPEG, PNG, or WebP candidate photo."));
    callback(null, true);
  }
});

app.get("/healthz", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

function validatePhoto(file) {
  if (!file) return;
  const bytes = file.buffer;
  const valid = file.mimetype === "image/jpeg"
    ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : file.mimetype === "image/png"
      ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : file.mimetype === "image/webp"
        ? bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
        : false;
  if (!valid) throw new HttpError(400, "The photo contents do not match a supported image format.");
}

app.get("/api/bootstrap", async (req, res) => {
  const election = await refreshTimedElection();
  const positions = await pool.query(
    "SELECT id, name, sort_order FROM positions WHERE election_id = $1 ORDER BY sort_order",
    [election.id]
  );
  const candidates = await pool.query(
    `SELECT id, position_id, full_name, manifesto, status, photo, photo_mime
     FROM candidates WHERE election_id = $1 AND status IN ('qualified', 'disqualified')
     ORDER BY position_id, full_name`,
    [election.id]
  );
  let user = null;
  if (req.session.role === "admin") {
    user = { role: "admin", username: req.session.username };
  } else if (req.session.role === "student") {
    const student = await pool.query(
      "SELECT 1 FROM students WHERE id = $1 AND disabled_at IS NULL",
      [req.session.studentId]
    );
    if (!student.rowCount) {
      req.session.role = null;
      req.session.studentId = null;
      req.session.hasVoted = false;
    } else {
      const participation = await pool.query(
        "SELECT 1 FROM voter_participation WHERE election_id = $1 AND student_id = $2",
        [election.id, req.session.studentId]
      );
      req.session.hasVoted = Boolean(participation.rows[0]);
      user = { role: "student", hasVoted: req.session.hasVoted };
    }
  }
  res.json({
    csrfToken: req.session.csrfToken,
    user,
    election: {
      name: election.name,
      status: election.status,
      durationMinutes: election.duration_minutes,
      scheduledStartAt: election.scheduled_start_at,
      startsAt: election.starts_at,
      endsAt: election.ends_at
    },
    positions: positions.rows,
    candidates: candidates.rows.map(toPublicCandidate),
    results: election.status === "ended" ? await calculateResults(election.id) : null
  });
});

app.post("/api/auth/student", loginLimiter, async (req, res) => {
  const matric = normalizeMatric(req.body?.matric);
  const student = await pool.query(
    "SELECT id FROM students WHERE matric_hash = $1 AND disabled_at IS NULL",
    [hashMatric(matric, matricSecret)]
  );
  if (!student.rows[0]) throw new HttpError(401, "Unable to verify this student. Check the matriculation number or contact the election administrator.");
  const election = await refreshTimedElection();
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.csrfToken = csrfToken();
  req.session.role = "student";
  req.session.studentId = student.rows[0].id;
  const participated = await pool.query(
    "SELECT 1 FROM voter_participation WHERE election_id = $1 AND student_id = $2",
    [election.id, student.rows[0].id]
  );
  req.session.hasVoted = Boolean(participated.rows[0]);
  res.json({ csrfToken: req.session.csrfToken, user: { role: "student", hasVoted: req.session.hasVoted } });
});

app.post("/api/auth/admin", loginLimiter, async (req, res) => {
  const username = requireText(req.body?.username, "Username", 80).toLowerCase();
  const password = req.body?.password;
  if (typeof password !== "string" || !password.length || password.length > 200) throw new HttpError(400, "Password is required.");
  if (!/^[a-z0-9._-]{3,80}$/.test(username)) throw new HttpError(400, "Username must use 3–80 letters, numbers, dots, underscores, or hyphens.");
  const result = await pool.query(
    "SELECT id, username, password_hash FROM administrators WHERE username = $1 AND disabled_at IS NULL",
    [username]
  );
  const admin = result.rows[0];
  if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
    throw new HttpError(401, "Incorrect administrator username or password.");
  }
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.csrfToken = csrfToken();
  req.session.role = "admin";
  req.session.adminId = admin.id;
  req.session.username = admin.username;
  await audit(admin.id, "administrator.signed_in");
  res.json({ csrfToken: req.session.csrfToken, user: { role: "admin", username: admin.username } });
});

app.post("/api/admin/password", requireAdmin, loginLimiter, async (req, res) => {
  const currentPassword = req.body?.currentPassword;
  if (typeof currentPassword !== "string" || !currentPassword.length || currentPassword.length > 200) {
    throw new HttpError(400, "Enter your current password.");
  }
  const newPassword = validateNewPassword(req.body?.newPassword);
  if (currentPassword === newPassword) throw new HttpError(400, "Choose a new password different from your current password.");

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const admin = await client.query(
      "SELECT password_hash FROM administrators WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",
      [req.session.adminId]
    );
    if (!admin.rows[0] || !(await bcrypt.compare(currentPassword, admin.rows[0].password_hash))) {
      throw new HttpError(401, "Current administrator password is incorrect.");
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await client.query(
      "UPDATE administrators SET password_hash = $2 WHERE id = $1",
      [req.session.adminId, passwordHash]
    );
    await audit(req.session.adminId, "administrator.password_changed", {}, client);
    await client.query("COMMIT");
    transactionOpen = false;
    res.json({ ok: true });
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.get("/api/student/support/messages", requireStudent, async (req, res) => {
  const election = await refreshTimedElection();
  const result = await pool.query(
    `SELECT sender_role, message, created_at
     FROM support_messages
     WHERE election_id = $1 AND student_id = $2
     ORDER BY id DESC LIMIT 200`,
    [election.id, req.session.studentId]
  );
  res.json(result.rows.reverse());
});

app.post("/api/student/support/messages", requireStudent, async (req, res) => {
  const message = validateSupportMessage(req.body?.message);
  const election = await refreshTimedElection();
  const result = await pool.query(
    `INSERT INTO support_messages (election_id, student_id, sender_role, message)
     VALUES ($1, $2, 'student', $3)
     RETURNING sender_role, message, created_at`,
    [election.id, req.session.studentId, message]
  );
  res.status(201).json(result.rows[0]);
});

app.get("/api/admin/support/conversations", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  const result = await pool.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (m.student_id) m.student_id, s.matric_ciphertext, s.matric_nonce, s.matric_tag,
         m.sender_role, m.message, m.created_at
       FROM support_messages m
       JOIN students s ON s.id = m.student_id
       WHERE m.election_id = $1
       ORDER BY m.student_id, m.id DESC
     ) conversations
     ORDER BY created_at DESC`,
    [election.id]
  );
  res.json(result.rows.map(row => ({
    studentId: row.student_id,
    matric: decryptMatric(row),
    lastSender: row.sender_role,
    lastMessage: row.message,
    updatedAt: row.created_at
  })));
});

app.get("/api/admin/support/conversations/:studentId/messages", requireAdmin, async (req, res) => {
  const election = await refreshTimedElection();
  const student = await pool.query("SELECT id FROM students WHERE id = $1", [req.params.studentId]);
  if (!student.rowCount) throw new HttpError(404, "Student registration not found.");
  const result = await pool.query(
    `SELECT sender_role, message, created_at
     FROM support_messages
     WHERE election_id = $1 AND student_id = $2
     ORDER BY id DESC LIMIT 200`,
    [election.id, req.params.studentId]
  );
  res.json(result.rows.reverse());
});

app.post("/api/admin/support/conversations/:studentId/messages", requireAdmin, async (req, res) => {
  const message = validateSupportMessage(req.body?.message);
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const election = await refreshTimedElection(client);
    const student = await client.query("SELECT id FROM students WHERE id = $1", [req.params.studentId]);
    if (!student.rowCount) throw new HttpError(404, "Student registration not found.");
    const result = await client.query(
      `INSERT INTO support_messages (election_id, student_id, sender_role, administrator_id, message)
       VALUES ($1, $2, 'admin', $3, $4)
       RETURNING sender_role, message, created_at`,
      [election.id, req.params.studentId, req.session.adminId, message]
    );
    await audit(req.session.adminId, "support.message_replied", { studentId: req.params.studentId }, client);
    await client.query("COMMIT");
    transactionOpen = false;
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/api/auth/logout", async (req, res) => {
  await new Promise((resolve, reject) => req.session.destroy(error => error ? reject(error) : resolve()));
  res.clearCookie("delsu.election.sid", { httpOnly: true, sameSite: "strict", secure: process.env.COOKIE_SECURE === "true" || production });
  res.status(204).end();
});

app.get("/api/admin/overview", requireAdmin, async (req, res) => {
  const election = await refreshTimedElection();
  const [students, voted, activity] = await Promise.all([
    pool.query("SELECT count(*)::int AS count FROM students WHERE disabled_at IS NULL"),
    pool.query("SELECT count(*)::int AS count FROM voter_participation WHERE election_id = $1", [election.id]),
    pool.query(
      "SELECT action, details, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 30"
    )
  ]);
  res.json({
    electionId: election.id,
    status: election.status,
    startsAt: election.starts_at,
    endsAt: election.ends_at,
    scheduledStartAt: election.scheduled_start_at,
    durationMinutes: election.duration_minutes,
    eligible: students.rows[0].count,
    voted: voted.rows[0].count,
    remaining: students.rows[0].count - voted.rows[0].count,
    activity: activity.rows
  });
});

app.get("/api/admin/students", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  const result = await pool.query(
    `SELECT s.id, s.matric_ciphertext, s.matric_nonce, s.matric_tag, s.registered_at, s.disabled_at,
       EXISTS (SELECT 1 FROM voter_participation vp WHERE vp.election_id = $1 AND vp.student_id = s.id) AS has_voted
     FROM students s ORDER BY s.registered_at DESC`,
    [election.id]
  );
  res.json(result.rows.map(row => ({
    id: row.id,
    matric: decryptMatric(row),
    registered_at: row.registered_at,
    disabled_at: row.disabled_at,
    has_voted: row.has_voted
  })));
});

app.post("/api/admin/students", requireAdmin, draftOperation("students.registered", async (req, client, _election) => {
  const values = Array.isArray(req.body?.matricNumbers) ? req.body.matricNumbers : [req.body?.matric];
  if (values.length > 5000) throw new HttpError(400, "Register no more than 5,000 students in one request.");
  const normalized = [...new Set(values.filter(value => value != null).map(normalizeMatric))];
  if (!normalized.length) throw new HttpError(400, "Add at least one matriculation number.");
  let inserted = 0;
  for (const matric of normalized) {
    const encrypted = encryptMatric(matric);
    const result = await client.query(
      "INSERT INTO students (matric_hash, matric_ciphertext, matric_nonce, matric_tag) VALUES ($1, $2, $3, $4) ON CONFLICT (matric_hash) DO NOTHING",
      [hashMatric(matric, matricSecret), encrypted.ciphertext, encrypted.nonce, encrypted.tag]
    );
    inserted += result.rowCount;
  }
  return {
    status: 201,
    body: { submitted: normalized.length, inserted, duplicates: normalized.length - inserted },
    auditDetails: { submitted: normalized.length, inserted }
  };
}));

app.patch("/api/admin/students/:id", requireAdmin, draftOperation(req => req.body?.disabled ? "student.disabled" : "student.enabled", async (req, client) => {
  const disabled = req.body?.disabled;
  if (typeof disabled !== "boolean") throw new HttpError(400, "Choose whether to enable or disable this student.");
  const result = await client.query(
    "UPDATE students SET disabled_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1 RETURNING id",
    [req.params.id, disabled]
  );
  if (!result.rowCount) throw new HttpError(404, "Student registration not found.");
  return { body: { ok: true } };
}));

app.get("/api/admin/positions", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  const result = await pool.query(
    "SELECT id, name, sort_order FROM positions WHERE election_id = $1 ORDER BY sort_order",
    [election.id]
  );
  res.json(result.rows);
});

app.post("/api/admin/positions", requireAdmin, draftOperation("position.created", async (req, client, election) => {
  const name = requireText(req.body?.name, "Position name", 100);
  const result = await client.query(
    `INSERT INTO positions (election_id, name, sort_order)
     VALUES ($1, $2, (SELECT coalesce(max(sort_order), 0) + 1 FROM positions WHERE election_id = $1))
     RETURNING id, name, sort_order`,
    [election.id, name]
  );
  return { status: 201, body: result.rows[0], auditDetails: { positionId: result.rows[0].id } };
}));

app.patch("/api/admin/positions/order", requireAdmin, draftOperation("positions.reordered", async (req, client, election) => {
  const ids = req.body?.ids;
  const current = await client.query("SELECT id FROM positions WHERE election_id = $1 ORDER BY sort_order", [election.id]);
  if (!Array.isArray(ids) || ids.length !== current.rowCount || new Set(ids).size !== current.rowCount
      || ids.some(id => !current.rows.some(row => row.id === id))) {
    throw new HttpError(400, "Provide every election position exactly once in the new order.");
  }
  await client.query("UPDATE positions SET sort_order = -sort_order WHERE election_id = $1", [election.id]);
  for (const [index, id] of ids.entries()) {
    await client.query("UPDATE positions SET sort_order = $3 WHERE id = $1 AND election_id = $2", [id, election.id, index + 1]);
  }
  return { body: { ok: true } };
}));

app.patch("/api/admin/positions/:id", requireAdmin, draftOperation("position.updated", async (req, client, election) => {
  const name = requireText(req.body?.name, "Position name", 100);
  const result = await client.query(
    "UPDATE positions SET name = $3 WHERE id = $1 AND election_id = $2 RETURNING id, name, sort_order",
    [req.params.id, election.id, name]
  );
  if (!result.rowCount) throw new HttpError(404, "Position not found.");
  return { body: result.rows[0], auditDetails: { positionId: req.params.id } };
}));

app.delete("/api/admin/positions/:id", requireAdmin, draftOperation("position.deleted", async (req, client, election) => {
  const result = await client.query("DELETE FROM positions WHERE id = $1 AND election_id = $2", [req.params.id, election.id]);
  if (!result.rowCount) throw new HttpError(404, "Position not found.");
  return { status: 204, auditDetails: { positionId: req.params.id } };
}));

app.get("/api/admin/candidates", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  const result = await pool.query(
    `SELECT c.id, c.position_id, c.full_name, c.manifesto, c.status, c.photo, c.photo_mime,
       p.name AS position_name
     FROM candidates c JOIN positions p ON p.id = c.position_id
     WHERE c.election_id = $1 ORDER BY p.sort_order, c.full_name`,
    [election.id]
  );
  res.json(result.rows.map(row => ({ ...toPublicCandidate(row), positionName: row.position_name })));
});

app.post("/api/admin/candidates", requireAdmin, upload.single("photo"), draftOperation("candidate.created", async (req, client, election) => {
  if (!req.file) throw new HttpError(400, "Upload a candidate photograph.");
  validatePhoto(req.file);
  const positionId = requireText(req.body?.positionId, "Position", 64);
  const fullName = requireText(req.body?.fullName, "Candidate name", 120);
  const manifesto = typeof req.body?.manifesto === "string" ? req.body.manifesto.trim() : "";
  if (manifesto.length > 2000) throw new HttpError(400, "Manifestos must be 2,000 characters or fewer.");
  const position = await client.query("SELECT id FROM positions WHERE id = $1 AND election_id = $2", [positionId, election.id]);
  if (!position.rowCount) throw new HttpError(400, "Select a position in this election.");
  const result = await client.query(
    `INSERT INTO candidates (election_id, position_id, full_name, manifesto, photo, photo_mime)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, position_id, full_name, manifesto, status, photo, photo_mime`,
    [election.id, positionId, fullName, manifesto, req.file.buffer, req.file.mimetype]
  );
  return {
    status: 201,
    body: toPublicCandidate(result.rows[0]),
    auditDetails: { candidateId: result.rows[0].id, positionId }
  };
}));

app.patch("/api/admin/candidates/:id", requireAdmin, upload.single("photo"), draftOperation("candidate.updated", async (req, client, election) => {
  validatePhoto(req.file);
  const name = requireText(req.body?.fullName, "Candidate name", 120);
  const manifesto = typeof req.body?.manifesto === "string" ? req.body.manifesto.trim() : "";
  if (manifesto.length > 2000) throw new HttpError(400, "Manifestos must be 2,000 characters or fewer.");
  const result = await client.query(
    `UPDATE candidates SET full_name = $3, manifesto = $4,
       photo = coalesce($5, photo), photo_mime = coalesce($6, photo_mime)
     WHERE id = $1 AND election_id = $2
     RETURNING id, position_id, full_name, manifesto, status, photo, photo_mime`,
    [req.params.id, election.id, name, manifesto, req.file?.buffer ?? null, req.file?.mimetype ?? null]
  );
  if (!result.rowCount) throw new HttpError(404, "Candidate not found.");
  return { body: toPublicCandidate(result.rows[0]), auditDetails: { candidateId: req.params.id } };
}));

app.patch("/api/admin/candidates/:id/status", requireAdmin, draftOperation("candidate.status_changed", async (req, client, election) => {
  const status = req.body?.status;
  if (!["pending", "qualified", "disqualified"].includes(status)) throw new HttpError(400, "Choose a valid candidate status.");
  const result = await client.query(
    "UPDATE candidates SET status = $3 WHERE id = $1 AND election_id = $2 RETURNING id, status",
    [req.params.id, election.id, status]
  );
  if (!result.rowCount) throw new HttpError(404, "Candidate not found.");
  return { body: result.rows[0], auditDetails: { candidateId: req.params.id, status } };
}));

app.delete("/api/admin/candidates/:id", requireAdmin, draftOperation("candidate.deleted", async (req, client, election) => {
  const result = await client.query("DELETE FROM candidates WHERE id = $1 AND election_id = $2", [req.params.id, election.id]);
  if (!result.rowCount) throw new HttpError(404, "Candidate not found.");
  return { status: 204, auditDetails: { candidateId: req.params.id } };
}));

app.patch("/api/admin/election/duration", requireAdmin, draftOperation("election.duration_set", async (req, client, election) => {
  const minutes = Number(req.body?.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw new HttpError(400, "Duration must be between 1 minute and 7 days.");
  await client.query("UPDATE elections SET duration_minutes = $2 WHERE id = $1", [election.id, minutes]);
  return { body: { durationMinutes: minutes }, auditDetails: { minutes } };
}));

app.patch("/api/admin/election/schedule", requireAdmin, draftOperation("election.schedule_set", async (req, client, election) => {
  const startsAt = req.body?.startsAt;
  if (startsAt !== null && typeof startsAt !== "string") {
    throw new HttpError(400, "Choose a start date and time or clear the schedule.");
  }
  let scheduledStart = null;
  if (startsAt !== null) {
    const timestamp = Date.parse(startsAt);
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      throw new HttpError(400, "The scheduled start time must be in the future.");
    }
    scheduledStart = new Date(timestamp).toISOString();
  }
  await client.query("UPDATE elections SET scheduled_start_at = $2 WHERE id = $1", [election.id, scheduledStart]);
  return { body: { scheduledStartAt: scheduledStart }, auditDetails: { scheduledStartAt: scheduledStart } };
}));

app.post("/api/admin/election/start", requireAdmin, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74123, 1002)");
    const electionResult = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1 FOR UPDATE");
    const election = electionResult.rows[0];
    if (!election) throw new Error("Election is not initialized.");
    if (election.status !== "not_started") throw new HttpError(409, "This election cannot be started in its current state.");
    const [positions, students] = await Promise.all([
      client.query(
        `SELECT p.id, p.name FROM positions p WHERE p.election_id = $1
         AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.position_id = p.id AND c.status = 'qualified')`,
        [election.id]
      ),
      client.query("SELECT count(*)::int AS count FROM students WHERE disabled_at IS NULL")
    ]);
    if (!positions.rowCount) {
      const all = await client.query("SELECT count(*)::int AS count FROM positions WHERE election_id = $1", [election.id]);
      if (!all.rows[0].count) throw new HttpError(409, "Add at least one position before starting.");
    } else {
      throw new HttpError(409, `Qualify at least one candidate for: ${positions.rows.map(row => row.name).join(", ")}.`);
    }
    if (!students.rows[0].count) throw new HttpError(409, "Register eligible students before starting the election.");
    const started = await client.query(
      `UPDATE elections SET status = 'ongoing', starts_at = now(), scheduled_start_at = NULL,
         ends_at = now() + duration_minutes * interval '1 minute'
       WHERE id = $1 AND status = 'not_started' RETURNING *`,
      [election.id]
    );
    if (!started.rowCount) throw new HttpError(409, "This election was started by another administrator.");
    await audit(req.session.adminId, "election.started", { electionId: election.id }, client);
    await client.query("COMMIT");
    res.json({ status: started.rows[0].status, startsAt: started.rows[0].starts_at, endsAt: started.rows[0].ends_at });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/api/admin/election/end", requireAdmin, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74123, 1002)");
    const electionResult = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1 FOR UPDATE");
    const election = electionResult.rows[0];
    if (!election) throw new Error("Election is not initialized.");
    if (election.status !== "ongoing") throw new HttpError(409, "There is no ongoing election to end.");
    const ended = await client.query("UPDATE elections SET status = 'ended', ends_at = now() WHERE id = $1 RETURNING id", [election.id]);
    await audit(req.session.adminId, "election.ended", { electionId: election.id }, client);
    await client.query("COMMIT");
    res.json({ status: "ended", electionId: ended.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/api/admin/election/reset", requireAdmin, async (req, res) => {
  if (req.body?.confirmation !== "RESET ELECTION") throw new HttpError(400, "Type RESET ELECTION exactly to confirm.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74123, 1002)");
    const electionResult = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1 FOR UPDATE");
    const election = electionResult.rows[0];
    if (!election) throw new Error("Election is not initialized.");
    const next = await client.query(
      "INSERT INTO elections (name, duration_minutes) VALUES ($1, $2) RETURNING id",
      [election.name, election.duration_minutes]
    );
    await client.query(
      `INSERT INTO positions (election_id, name, sort_order)
       SELECT $1, name, sort_order FROM positions WHERE election_id = $2`,
      [next.rows[0].id, election.id]
    );
    const disabledStudents = await client.query(
      "UPDATE students SET disabled_at = now() WHERE disabled_at IS NULL"
    );
    await audit(req.session.adminId, "election.reset", {
      archivedElectionId: election.id,
      newElectionId: next.rows[0].id,
      disabledStudents: disabledStudents.rowCount
    }, client);
    await client.query("COMMIT");
    res.json({
      status: "not_started",
      electionId: next.rows[0].id,
      disabledStudents: disabledStudents.rowCount
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

async function calculateResults(electionId) {
  const [election, summary, rows] = await Promise.all([
    pool.query("SELECT status FROM elections WHERE id = $1", [electionId]),
    pool.query(
      "SELECT count(*)::int AS total FROM voter_participation WHERE election_id = $1",
      [electionId]
    ),
    pool.query(
      `SELECT p.id AS position_id, p.name AS position_name, p.sort_order,
         c.id AS candidate_id, c.full_name, c.status, count(b.id)::int AS votes
       FROM positions p LEFT JOIN candidates c ON c.position_id = p.id AND c.status = 'qualified'
       LEFT JOIN ballots b ON b.election_id = p.election_id AND b.position_id = p.id AND b.candidate_id = c.id
       WHERE p.election_id = $1
       GROUP BY p.id, p.name, p.sort_order, c.id, c.full_name, c.status
       ORDER BY p.sort_order, c.full_name`,
      [electionId]
    )
  ]);
  if (election.rows[0]?.status !== "ended") throw new HttpError(403, "Election results are not available before the election ends.");
  const grouped = new Map();
  for (const row of rows.rows) {
    if (!grouped.has(row.position_id)) grouped.set(row.position_id, { id: row.position_id, name: row.position_name, candidates: [] });
    if (row.candidate_id) grouped.get(row.position_id).candidates.push({
      id: row.candidate_id,
      name: row.full_name,
      votes: row.votes
    });
  }
  const positions = [...grouped.values()].map(position => {
    const total = position.candidates.reduce((sum, candidate) => sum + candidate.votes, 0);
    const highest = Math.max(0, ...position.candidates.map(candidate => candidate.votes));
    const winners = highest ? position.candidates.filter(candidate => candidate.votes === highest) : [];
    return {
      ...position,
      totalVotes: total,
      winnerIds: winners.map(candidate => candidate.id),
      candidates: position.candidates.map(candidate => ({
        ...candidate,
        percent: total ? Math.round((candidate.votes / total) * 10000) / 100 : 0
      }))
    };
  });
  const eligible = await pool.query("SELECT count(*)::int AS count FROM students WHERE disabled_at IS NULL");
  return {
    positions,
    totalVoters: summary.rows[0].total,
    eligibleStudents: eligible.rows[0].count,
    unusedRegistrations: Math.max(0, eligible.rows[0].count - summary.rows[0].total)
  };
}

app.get("/api/admin/results", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  res.json(await calculateResults(election.id));
});

app.get("/api/admin/results.csv", requireAdmin, async (_req, res) => {
  const election = await refreshTimedElection();
  const results = await calculateResults(election.id);
  const escapeCsv = value => {
    const text = String(value).replaceAll('"', '""');
    return `"${/^[\s]*[=+\-@]/.test(text) ? `'${text}` : text}"`;
  };
  const lines = [["Position", "Candidate", "Votes", "Percent", "Winner"]];
  for (const position of results.positions) {
    for (const candidate of position.candidates) {
      lines.push([
        position.name,
        candidate.name,
        candidate.votes,
        candidate.percent,
        position.winnerIds.includes(candidate.id) ? "Yes" : "No"
      ]);
    }
  }
  res.type("text/csv").attachment("delsu-election-results.csv").send(lines.map(row => row.map(escapeCsv).join(",")).join("\r\n"));
});

app.post("/api/ballots", requireStudent, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74123, 1002)");
    const electionResult = await client.query("SELECT * FROM elections ORDER BY created_at DESC LIMIT 1 FOR UPDATE");
    const election = electionResult.rows[0];
    if (!election || election.status !== "ongoing" || new Date(election.ends_at) <= new Date()) {
      if (election?.status === "ongoing") await client.query("UPDATE elections SET status = 'ended' WHERE id = $1", [election.id]);
      throw new HttpError(409, "Voting is not currently open.");
    }
    const student = await client.query(
      "SELECT id FROM students WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",
      [req.session.studentId]
    );
    if (!student.rowCount) throw new HttpError(401, "Student registration is not active.");
    const positions = await client.query("SELECT id FROM positions WHERE election_id = $1 ORDER BY sort_order", [election.id]);
    const choices = validateBallot(positions.rows, req.body?.choices);
    const participated = await client.query(
      "SELECT id FROM voter_participation WHERE election_id = $1 AND student_id = $2",
      [election.id, req.session.studentId]
    );
    if (participated.rowCount) throw new HttpError(409, "A ballot has already been submitted for this student.");
    for (const [positionId, candidateId] of choices) {
      const eligible = await client.query(
        `SELECT id FROM candidates
         WHERE id = $1 AND position_id = $2 AND election_id = $3 AND status = 'qualified'`,
        [candidateId, positionId, election.id]
      );
      if (!eligible.rowCount) throw new HttpError(400, "A selected candidate is not eligible for that position.");
    }
    const participation = await client.query(
      "INSERT INTO voter_participation (election_id, student_id) VALUES ($1, $2) RETURNING receipt_id",
      [election.id, req.session.studentId]
    );
    for (const [positionId, candidateId] of choices) {
      await client.query(
        "INSERT INTO ballots (election_id, position_id, candidate_id) VALUES ($1, $2, $3)",
        [election.id, positionId, candidateId]
      );
    }
    await client.query("COMMIT");
    req.session.hasVoted = true;
    res.status(201).json({ receipt: participation.rows[0].receipt_id, message: "Your ballot has been recorded." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.use("/api", (_req, _res, next) => next(new HttpError(404, "API endpoint not found.")));
app.use(express.static(path.join(root, "public"), { extensions: ["html"] }));
app.get("/{*path}", (_req, res) => res.sendFile(path.join(root, "public", "index.html")));
app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: "Candidate photos must be 5 MB or smaller." });
  }
  const status = error instanceof HttpError ? error.status
    : ["23505", "23503", "22P02"].includes(error.code) ? (error.code === "22P02" ? 400 : 409)
      : Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status >= 500) console.error(error);
  const message = status >= 500 ? "The request could not be completed."
    : error.code === "23505" ? "A record with that value already exists."
      : error.code === "23503" ? "This record is still in use."
        : error.code === "22P02" ? "A record identifier is invalid."
          : error.message;
  res.status(status).json({ error: message });
});

const server = await (async () => {
  await initializeDatabase();
  const port = Number.parseInt(process.env.PORT || "3000", 10);
  return app.listen(port, "0.0.0.0", () => console.log(`DELSU Economics Election Portal listening on ${port}`));
})();

async function shutdown() {
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
