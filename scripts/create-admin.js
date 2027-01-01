import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import bcrypt from "bcryptjs";
import pg from "pg";

const { Pool } = pg;
const username = process.argv[2]?.trim().toLowerCase();
if (!/^[a-z0-9._-]{3,80}$/.test(username || "")) {
  console.error("Usage: npm run create-admin -- <username>");
  process.exit(1);
}
if (!process.stdin.isTTY || !process.stdin.setRawMode) {
  console.error("Run this command from an interactive terminal so the password can be entered without echo.");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL before creating an administrator.");
  process.exit(1);
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    let value = "";
    const onData = chunk => {
      for (const character of chunk.toString("utf8")) {
        if (character === "\u0003") {
          cleanup();
          reject(new Error("Cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
        } else if (character >= " ") {
          value += character;
        }
      }
    };
    const cleanup = () => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
    };
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  await pool.query(await readFile(path.join(root, "db/schema.sql"), "utf8"));
  const password = await readHidden("New administrator password (minimum 14 characters): ");
  const confirmation = await readHidden("Confirm password: ");
  if (password.length < 14) throw new Error("Administrator passwords must be at least 14 characters.");
  if (password !== confirmation) throw new Error("The password entries do not match.");
  const passwordHash = await bcrypt.hash(password, 12);
  const result = await pool.query(
    "INSERT INTO administrators (username, password_hash) VALUES ($1, $2) RETURNING id",
    [username, passwordHash]
  );
  await pool.query(
    "INSERT INTO audit_logs (administrator_id, action, details) VALUES ($1, 'administrator.created', '{}'::jsonb)",
    [result.rows[0].id]
  );
  console.log(`Administrator '${username}' created.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
