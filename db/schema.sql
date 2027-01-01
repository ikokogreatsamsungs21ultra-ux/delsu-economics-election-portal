CREATE TABLE IF NOT EXISTS administrators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE IF NOT EXISTS elections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT 'DELSU Economics Department Election',
  status text NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'ongoing', 'ended')),
  duration_minutes integer NOT NULL DEFAULT 60 CHECK (duration_minutes BETWEEN 1 AND 10080),
  scheduled_start_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'ongoing' AND starts_at IS NOT NULL AND ends_at IS NOT NULL)
      OR status <> 'ongoing'),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at >= starts_at)
);

ALTER TABLE elections ADD COLUMN IF NOT EXISTS scheduled_start_at timestamptz;

CREATE TABLE IF NOT EXISTS positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  sort_order integer NOT NULL,
  UNIQUE (election_id, id),
  UNIQUE (election_id, name),
  UNIQUE (election_id, sort_order)
);

CREATE TABLE IF NOT EXISTS students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matric_hash char(64) NOT NULL UNIQUE,
  matric_ciphertext bytea NOT NULL,
  matric_nonce bytea NOT NULL,
  matric_tag bytea NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE IF NOT EXISTS candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
  position_id uuid NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 120),
  manifesto text NOT NULL DEFAULT '' CHECK (char_length(manifesto) <= 2000),
  photo bytea NOT NULL,
  photo_mime text NOT NULL CHECK (photo_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'qualified', 'disqualified')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (election_id, id, position_id),
  FOREIGN KEY (election_id, position_id) REFERENCES positions(election_id, id) ON DELETE CASCADE,
  CHECK (octet_length(photo) <= 5242880)
);

CREATE TABLE IF NOT EXISTS voter_participation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  receipt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  voted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (election_id, student_id),
  UNIQUE (receipt_id)
);

CREATE TABLE IF NOT EXISTS ballots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
  position_id uuid NOT NULL REFERENCES positions(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE RESTRICT,
  FOREIGN KEY (election_id, position_id) REFERENCES positions(election_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (election_id, candidate_id, position_id) REFERENCES candidates(election_id, id, position_id) ON DELETE RESTRICT,
  UNIQUE (election_id, id, position_id)
);

CREATE INDEX IF NOT EXISTS ballots_results_idx ON ballots (election_id, position_id, candidate_id);
CREATE INDEX IF NOT EXISTS candidates_election_status_idx ON candidates (election_id, status);
CREATE INDEX IF NOT EXISTS participation_election_idx ON voter_participation (election_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  administrator_id uuid REFERENCES administrators(id) ON DELETE RESTRICT,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS app_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_messages (
  id bigserial PRIMARY KEY,
  election_id uuid NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  sender_role text NOT NULL CHECK (sender_role IN ('student', 'admin')),
  administrator_id uuid REFERENCES administrators(id) ON DELETE SET NULL,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((sender_role = 'student' AND administrator_id IS NULL)
      OR (sender_role = 'admin' AND administrator_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS support_messages_conversation_idx
  ON support_messages (election_id, student_id, id DESC);
