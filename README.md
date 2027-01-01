# DELSU Economics Election Information Portal

The public website is a static, backend-free GitHub Pages site. It publishes candidate qualification announcements, electoral positions, and election updates. It does **not** accept votes, verify student identities, or provide a secure voting system.

## Live website

<https://ikokogreatsamsungs21ultra-ux.github.io/delsu-economics-election-portal/>

GitHub Actions deploys the contents of `site/` to GitHub Pages whenever changes to that directory or the deployment workflow are pushed to `main`.

The **Admin dashboard** link opens a mobile-friendly dashboard preview modeled on the requested design. Its student/vote counts and election status can be changed for preview and are stored only in that browser. **Reset data** restores those preview values to zero and “Not started”; it does not alter published candidate information or server data.

## Updating candidate announcements

Edit `site/election.json` and push the change to `main`. Candidate records use this shape:

```json
{
  "name": "Candidate full name",
  "position": "President",
  "status": "qualified",
  "photo": "./assets/candidates/candidate-name.jpg",
  "manifesto": "Optional public manifesto."
}
```

Use `qualified` or `disqualified` for `status`. Candidate photos, when available, belong in `site/assets/candidates/`; omit `photo` when no photo is ready. Set the election `status`, `announcement`, and `updated` fields in the same JSON file. Only publish information approved for public release; never add matriculation numbers, passwords, private records, or individual votes.

The portal starts with the requested 19 positions and no candidate records. Names and photographs must be supplied and approved by the department before they can be published.

## Preview locally

```sh
python3 -m http.server 8000 --directory site
```

Open <http://localhost:8000>. This small static file server is only for preview; the deployed website runs on GitHub Pages and needs no application server or database.

## Important limitation

Because this site has no backend, the dashboard preview is not authenticated and its data is not shared between browsers. It cannot securely authenticate administrators or students, verify eligibility, stop repeat voting across devices, keep ballots private, or calculate trusted election results. Do not use it to conduct an official election or collect votes. The repository also contains older optional Express/PostgreSQL backend source, but GitHub Pages deploys only `site/` and does not run that backend.
