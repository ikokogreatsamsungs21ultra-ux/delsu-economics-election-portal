# DELSU Economics Department Election Portal

This repository includes the Node.js/Express and PostgreSQL application for the Department of Economics election. The application serves its own public, student, and administrator screens from one origin. GitHub Pages cannot run this backend; the functional portal must be deployed as a Node web service with a PostgreSQL database.

## Portal features

- Administrators sign in with a password, register eligible matriculation numbers, manage electoral positions, and add candidates with names, photographs, and manifestos.
- Administrators can qualify or disqualify candidates, change positions before voting starts, manage election timing, monitor turnout, export results, and change their password.
- Students can message the administrator from their signed-in portal; administrators can reply to registered students from **Support chat**.
- The 19 requested positions are added when the database is initialized; existing elections are also updated with any missing defaults.
- Administrators can publish a planned start time and set election duration. The public page shows the planned/actual start, end time, and live remaining time while voting is open.
- Students enter only their matriculation number. The server checks it against the administrator-managed roster and limits each registered number to one ballot per election.
- Each ballot requires one selection per position. After submission, the portal confirms that the vote was counted; aggregate results are withheld until the election ends.
- Ballot choices are stored separately from voter participation. Administrators cannot see an individual's selections through the app.
- Reset starts a fresh election, archives the previous ballots, participation, and audit history, keeps positions and administrator accounts, and disables the old student roster. Register new students and candidates for the fresh election; archived student records are retained and can be re-enabled individually.

**Matriculation-only login does not prove who is entering the number.** Anyone who knows a registered student's matriculation number may be able to vote as them. Use this login method only if the department accepts that impersonation risk; it is not suitable for a high-assurance official election.

## Run locally

Requirements: Node.js 20+ and PostgreSQL 14+.

```sh
npm ci
cp .env.example .env
```

Set `DATABASE_URL`, `SESSION_SECRET`, `MATRIC_HMAC_SECRET`, and `MATRIC_ENCRYPTION_KEY` in `.env`. Generate three independent secrets:

```sh
openssl rand -base64 48
openssl rand -hex 32
openssl rand -hex 32
```

Use the outputs in the matching environment variables. The encryption key must be 64 hex characters. Keep all secrets out of source control.

Create the database and start the app once to initialize its schema and default positions:

```sh
createdb delsu_election
npm start
```

Stop the app, create the first administrator in a private interactive terminal, and restart:

```sh
npm run create-admin -- election-admin
npm start
```

The administrator password is not echoed and must be at least 14 characters. Open <http://localhost:3000>.

## Deploy the functional portal

Deploy this repository as a Node web service on a host such as Render, with a managed PostgreSQL database:

1. Create the PostgreSQL database and keep its connection URL private.
2. Create a Node web service for this repository with build command `npm ci`, start command `npm start`, and health check `/healthz`.
3. Configure `DATABASE_URL`, `NODE_ENV=production`, `SESSION_SECRET`, `MATRIC_HMAC_SECRET`, and `MATRIC_ENCRYPTION_KEY` as private service variables. Use independent secrets and the provider's TLS database URL.
4. Deploy to initialize the database. In the service's private shell, run `npm run create-admin -- election-admin` interactively.
5. Use the Node service's HTTPS URL as the public voting portal. GitHub Pages hosts only the separate static candidate-information site; it cannot process logins or votes.

The app stores candidate photographs in PostgreSQL, uses encrypted matriculation records, hashed administrator passwords, secure sessions, and server-side duplicate-vote checks. Back up the database and encryption key securely.

## Election workflow

1. Sign in as administrator and add the approved voter roster under **Manage students**.
2. Review or edit **Manage positions**; register each candidate with a name, position, and photo under **Manage candidates**.
3. Qualify approved candidates. Register students and ensure every position has a qualified candidate before starting.
4. Set the duration and start the election. Student and candidate registries lock while voting is open.
5. Students sign in with a registered matriculation number, select one candidate for each position, review, and submit. The portal displays a counted-vote confirmation.
6. End voting to reveal the final result totals and export reports.
7. Change the administrator password from **Settings**. To archive the current election and start fresh with no candidates or active student registrations, type `RESET ELECTION` under the reset control, then register the new roster and candidates. Positions and administrator accounts are retained.

## Validation

```sh
npm test
npm audit
```

Unit tests cover matriculation normalization, password length validation, and ballot shape. An authenticated end-to-end election still requires a staging PostgreSQL deployment and approved test accounts.

## Current deployment status

The [GitHub Pages URL](https://ikokogreatsamsungs21ultra-ux.github.io/delsu-economics-election-portal/) is a static information page and is **not** the functional voting application. A Node hosting service, database, production secrets, and an administrator account must be configured before students can sign in or cast votes. Do not conduct an official election until the department approves the process and the deployed system has passed staging and independent security review.
