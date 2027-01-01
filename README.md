# DELSU Economics Department E‑Voting System

A Node.js/Express and PostgreSQL election portal for the Department of Economics, Delta State University. The app serves its own responsive web client and JSON API from one origin. It is not a static GitHub Pages app: authentication, voter verification, election state, and ballots are handled by the server.

## Features

- Separate student and administrator sign-in.
- Administrator registration of unique matriculation numbers, individually or in a one-number-per-row / first-column CSV paste.
- Matriculation numbers are normalized, encrypted at rest with AES-256-GCM, and indexed by a keyed HMAC; the HMAC and encryption keys are separate.
- Candidate registration with JPEG/PNG/WebP photo, manifesto, qualification status, editing, and deletion before voting.
- Twelve requested starter positions; administrators can add, rename, delete, and reorder positions before the election.
- Election duration, manual start/end, server-enforced timeout, monitoring totals, and activity audit log.
- A unique participation record prevents repeat voting. Ballot rows contain no student identifier or participation receipt; administrators cannot query an individual student's choices through the app.
- Results are withheld by the API until the election is ended, then published with totals, percentages, ties/winners, CSV export, and print-to-PDF.
- Strong reset confirmation starts a new election from the current positions and candidates while preserving administrators, registered students, old ballots, participation, and audit history as archived records.
- PostgreSQL-backed sessions, bcrypt administrator passwords, CSRF tokens, same-site HTTP-only cookies, login rate limiting, input checks, and security headers.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later
- A PostgreSQL database URL

## Local setup

```sh
npm install
cp .env.example .env
```

Set `DATABASE_URL`, `SESSION_SECRET`, `MATRIC_HMAC_SECRET`, and `MATRIC_ENCRYPTION_KEY` in `.env`. Generate three independent values (do not reuse them):

```sh
openssl rand -base64 48
openssl rand -hex 32
openssl rand -hex 32
```

Use the first output as `SESSION_SECRET`, the second as `MATRIC_HMAC_SECRET`, and the third as `MATRIC_ENCRYPTION_KEY`. The encryption key must be exactly 64 hexadecimal characters. Never commit `.env` or put secrets in frontend files.

Create a PostgreSQL database, then initialize the tables and the default election:

```sh
createdb delsu_election
npm start
```

The server applies `db/schema.sql` and seeds the twelve default positions on first startup. Stop it with Ctrl+C, create the first administrator in an interactive terminal, then start the app:

```sh
npm run create-admin -- election-admin
npm start
```

The administrator password is entered without terminal echo and must be at least 14 characters. Open <http://localhost:3000>. Set `COOKIE_SECURE=true` when serving locally over HTTPS; production always uses secure cookies.

## Deploy with a managed PostgreSQL database

Deploy this repository as a **Node web service** on a provider such as Render (not GitHub Pages):

1. Create a managed PostgreSQL database and keep its connection URL private.
2. Create a Node web service connected to this repository. Use build command `npm ci`, start command `npm start`, and health-check path `/healthz`.
3. Configure `DATABASE_URL`, `NODE_ENV=production`, `SESSION_SECRET`, `MATRIC_HMAC_SECRET`, and `MATRIC_ENCRYPTION_KEY` as private service environment variables. Generate independent secrets using the commands above. Use the provider's TLS PostgreSQL URL.
4. Deploy once to initialize the schema. Open a one-off shell or secure console on the service and run `npm run create-admin -- election-admin` interactively. Do not pass an administrator password as a command-line argument or commit it to source.
5. Confirm HTTPS, cookie behavior, database backups, and service health; then enter the administrator dashboard and import only the approved election roster.

The server listens on `PORT` provided by the host. Candidate photos are stored in PostgreSQL, so no ephemeral local file storage is required. Keep database and application backups access-controlled. Back up `MATRIC_ENCRYPTION_KEY` securely: losing it makes registered matriculation numbers unreadable. Rotating that key requires a planned data migration.

## Operations and election workflow

1. An administrator registers the approved student roster and creates/qualifies candidates for every position.
2. Set a duration and manually start voting. Starting locks positions, students, and candidate details.
3. Students sign in with a registered DELSU matriculation number, select one candidate per position, review, and submit. The database transaction locks participation and enforces a single submission even for concurrent attempts.
4. End voting manually or let the server enforce the configured deadline. Results become available only after the election status is ended.
5. Export the results CSV or print/save the results page as PDF.
6. To reuse the election setup, create a new election with the exact phrase `RESET ELECTION`. Positions and candidates are copied forward; past ballots, participation, and audit records stay attached to the archived election. The administrator password and voter register remain in place.

## Data model

`administrators`, `elections`, `positions`, `students`, `candidates`, `voter_participation`, `ballots`, and `audit_logs` are defined in `db/schema.sql`. The `ballots` table deliberately has no student or participation foreign key. Participation is stored in a separate table with a unique `(election_id, student_id)` constraint. Keep direct database access restricted to trusted operators; database owners can see stored ballot rows and should not receive routine election-admin credentials.

## Checks

```sh
npm test
npm audit
```

`npm test` covers matriculation normalization and ballot-shape validation. A real election deployment must additionally be tested against a staging PostgreSQL instance, including concurrent duplicate submissions, timer expiry, backups/restoration, and access-control review.

## Important deployment limitation

This repository contains the functional backend and deployment setup, but this coding session cannot provision a managed PostgreSQL database or hosting account, create production secrets, enroll real students, or authorize an official election. Do not use it for an official ballot until the Department approves the process and an independent security review and staging election are completed. The old browser-local demo is not used by this server-backed version.
