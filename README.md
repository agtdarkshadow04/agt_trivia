# AGT Galactic Trivia

> **AI Disclosure:** This software was created using generative AI.

AGT Galactic Trivia is the trivia game of the Alliance of Galactic Travellers. Visitors pick a category and play a
short, long or full quiz of single- and multi-answer questions, and see their score and rank. Version 2.0.0, being
built now (#6), turns the former static app on a published Google Sheet into a self-hosted web application: members
keep a score history, write and review questions in the app, and a single installation Admin manages members,
settings, backups and logs from a separate page at `/admin`. It is fully self-hosted: it uses no cloud service and
no CDN, the server makes no outbound requests (except one to AGT IAM per [AGT sign-in](#agt-sign-in), which is off
until you turn it on), and the browser loads everything from your server. All data will
live on your machine, in the app's SQLite database and data directory, with the settings in `config.yaml` and the
secrets in `.env`.

> **Status:** 2.0.0 is under construction. This README describes what exists today; sections for parts that are
> not built yet say so and link the issue that adds them. The live site still runs the 1.x static app from the
> frozen `amplify` branch.

## Contents

- [Installation](#installation)
- [First run](#first-run)
- [Configuration reference](#configuration-reference)
- [Admin dashboard](#admin-dashboard)
  - [Importing the Google Sheet](#importing-the-google-sheet)
- [Playing](#playing)
- [Writing and reviewing questions](#writing-and-reviewing-questions)
- [Members and roles](#members-and-roles)
- [AGT sign-in](#agt-sign-in)
- [Backup & restore](#backup--restore)
- [Logs](#logs)
- [Content safety](#content-safety)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Credits](#credits)

## Installation

Two methods, both on Ubuntu 24.04 LTS or Debian 12/13: [Docker Compose](#docker-compose) or a
[local installation](#local-installation-ubuntudebian) as a systemd service. Either way, install a **release tag**,
never `main`: in the commands below, replace `vX.Y.Z` with the latest release from the repository's Releases page
(2.0.0 or later; the 1.x tags are the former static app). The app serves plain HTTP on port 8082 of the loopback
interface; put a [TLS reverse proxy](#tls-and-reverse-proxies) in front of it.

### Docker Compose

Needs Docker Engine with the Compose plugin.

```bash
git clone https://github.com/agtdarkshadow04/agt_trivia.git
cd agt_trivia
git checkout vX.Y.Z
cp config.example.yaml config.yaml
cp .env.example .env
chmod 600 .env
# Edit .env: set AGT_TRIVIA_SETUP_PASSWORD (see First run)
docker compose up -d --build
```

`config.yaml` must exist before the first `docker compose up`, because it is mounted into the container (read-only);
uncomment in it what you change. Data lives in the Docker volume `trivia-data` (`/app/data` in the container): the
database, the log store and the pre-restore backups. The container runs as the non-root `node` user on a read-only
file system, and the port is published on `127.0.0.1` only.

`docker compose ps` shows the service `healthy` after a few seconds; then open `http://127.0.0.1:8082/admin` (or
your proxy's address) for [First run](#first-run). Logs: `docker compose logs trivia`.

### Local installation (Ubuntu/Debian)

As a user with `sudo`:

```bash
# 1. Node.js 26 from NodeSource, and build tools for the SQLite module
curl -fsSL https://deb.nodesource.com/setup_26.x -o /tmp/nodesource_setup.sh
sudo -E bash /tmp/nodesource_setup.sh
sudo apt-get install -y nodejs git build-essential python3

# 2. System user and code
sudo useradd --system --home-dir /var/lib/agt-trivia --shell /usr/sbin/nologin agt-trivia
sudo git clone https://github.com/agtdarkshadow04/agt_trivia.git /opt/agt-trivia
sudo git -C /opt/agt-trivia checkout vX.Y.Z
cd /opt/agt-trivia
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev

# 3. Configuration
sudo mkdir -p /etc/agt-trivia
sudo cp config.example.yaml /etc/agt-trivia/config.yaml
sudo cp .env.example /etc/agt-trivia/.env
sudo chmod 600 /etc/agt-trivia/.env
# Edit /etc/agt-trivia/config.yaml: uncomment storage: and set dataDir: /var/lib/agt-trivia
# Edit /etc/agt-trivia/.env: set AGT_TRIVIA_SETUP_PASSWORD (see First run)

# 4. Service
sudo cp deploy/agt-trivia.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now agt-trivia
```

The service ([`deploy/agt-trivia.service`](deploy/agt-trivia.service)) runs as the `agt-trivia` user with systemd's
sandboxing; it may write only to `/var/lib/agt-trivia`, which holds the database, the log store and the backups.
`systemctl status agt-trivia` should say `active (running)`; then open `http://127.0.0.1:8082/admin` for
[First run](#first-run). Logs: `journalctl -u agt-trivia`.

### TLS and reverse proxies

The app speaks plain HTTP and is reachable only from the same machine. Serve it over HTTPS through a reverse proxy
on that machine. With [Caddy](https://caddyserver.com), [`deploy/Caddyfile.example`](deploy/Caddyfile.example) is
all it takes: replace `trivia.example.org` with your domain, and Caddy obtains and renews the certificate.

Then tell the app to trust the proxy, in `config.yaml`:

```yaml
server:
  trustProxy: 127.0.0.1
```

Use `127.0.0.1` for a local installation. With Docker, the app sees the proxy connect from the Docker network's
gateway: use that address (`docker network inspect agt_trivia_default`, `Gateway`) or the network's CIDR range.
Without `trustProxy`, the app ignores `X-Forwarded-*`: it cannot tell that visitors used HTTPS, so the Admin's
session cookie is not marked `Secure` and every visitor shares the proxy's address for rate limits and logs. Keep
`session.secureCookie: auto`.

Only if the proxy runs on another machine: set `server.host` (local installation) or the published address in
`docker-compose.yml` (Docker) to an interface that machine can reach, and allow that port from the proxy's address
only, with a firewall.

### Upgrading

1. Read the release's upgrade notes in [`CHANGELOG.md`](CHANGELOG.md).
2. Download a backup (**Backup & restore** tab), and keep it until the new version works.
3. Check out the new tag and rebuild. Migrations run at startup.

Docker Compose:

```bash
git fetch --tags
git checkout vX.Y.Z
docker compose up -d --build
```

Local installation:

```bash
cd /opt/agt-trivia
sudo git fetch --tags
sudo git checkout vX.Y.Z
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo systemctl restart agt-trivia
```

The dashboard's header shows the running version.

A `config.yaml` key a major version removed stops the server with one line that names it and says what to do; for
example 3.0.0 removed the `leaderboards` keys. Delete them and start again.

### Rolling back

Going back to an older version in place is not possible: once a newer version has migrated the database, an older
one refuses to start with it. To roll back, check out the previous tag and rebuild as in [Upgrading](#upgrading),
then put back the backup from before the upgrade:

- **Docker Compose:** `docker compose down`, then `docker volume rm agt_trivia_trivia-data` (this deletes the
  current data and the logs), `git checkout` the previous tag, `docker compose up -d --build`.
- **Local installation:** `sudo systemctl stop agt-trivia`, then
  `sudo rm /var/lib/agt-trivia/agt-trivia.sqlite*` (the database only; the logs stay), check out the previous tag
  and rebuild, `sudo systemctl start agt-trivia`.

The app then starts empty: run [First run](#first-run) again with a setup password, and restore the backup in the
**Backup & restore** tab. A backup made by the newer version cannot be restored into the older one.

## First run

The installation has a single **Admin** account, created once on first run with a one-time setup password.

1. Choose a setup password and put it in `.env` (Docker Compose: `.env` beside `docker-compose.yml`; local
   installation: `/etc/agt-trivia/.env`; both copied from [`.env.example`](.env.example)):
   `AGT_TRIVIA_SETUP_PASSWORD=<something long and random>` (at most 1024 characters). Start or restart the server
   (`docker compose up -d`, or `sudo systemctl restart agt-trivia`).
2. Open `/admin`. The setup screen asks for the setup password, the Admin username and a new password (at least 12
   characters, different from the setup password). The setup password never becomes the Admin password and is
   never stored.
3. **Remove `AGT_TRIVIA_SETUP_PASSWORD` and restart.** It is no longer needed: setup cannot run again once the
   Admin exists. Until you remove it, the server log warns at every start and the dashboard shows a reminder.
   - Docker Compose: delete the line from `.env`, then `docker compose up -d`.
   - Local installation: delete the line from `/etc/agt-trivia/.env`, then `sudo systemctl restart agt-trivia`.

If the variable is not set, the setup screen says "Setup is unavailable" and nothing can be created.

## Configuration reference

Settings come from three places:

- **`config.yaml`**, for everything that is not a secret. The server reads `./config.yaml` (or the file
  `AGT_TRIVIA_CONFIG_FILE` names); without one it uses the defaults and logs a warning. Copy
  [`config.example.yaml`](config.example.yaml), which lists every key with its default, and uncomment what you change.
  An unknown key or an invalid value stops the server with a message naming the key. The app never writes this file.
- **`.env`**, for secrets only: see [`.env.example`](.env.example).
- **The dashboard's Settings tab**, for the keys in the second table below.

**Precedence: config file > dashboard > default.** A key set in `config.yaml` cannot be changed from the dashboard.

### Config-file-only keys

| Key | Default | Description |
| --- | --- | --- |
| `server.host` | `127.0.0.1` | Listen address; `AGT_TRIVIA_SERVER_HOST` sets it when the file does not (the Docker image uses `0.0.0.0`) |
| `server.port` | `8082` | Listen port |
| `server.trustProxy` | `false` | Trust `X-Forwarded-*` headers from a TLS reverse proxy: `true`, or the proxy's address or CIDR range (one or a list) |
| `server.logLevel` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` (stdout) |
| `storage.dataDir` | `data` | Where the app keeps its data, relative to the working directory |
| `storage.databaseFile` | `agt-trivia.sqlite` | The SQLite database, relative to `storage.dataDir` |
| `storage.logDatabaseFile` | `logs.sqlite` | The log store (server log and audit log), relative to `storage.dataDir`; never in backups |
| `storage.backupsDir` | `backups` | Pre-restore backups and the temporary files of backups and restores, relative to `storage.dataDir` |
| `storage.uploadsDir` | `uploads` | Uploaded images (category covers and question images), relative to `storage.dataDir`; part of every backup |
| `session.ttlHours` | `12` | How long an Admin or member sign-in lasts, in hours (1–168) |
| `session.secureCookie` | `auto` | Whether the session cookie is `Secure`: `auto` (when the request came over HTTPS; behind a proxy that needs `server.trustProxy`), `true` or `false` |
| `rateLimits.login` | 10 per 15 minutes | Admin and member sign-in and both password changes, each counted separately, per client address |
| `rateLimits.setup` | 10 per 15 minutes | First-run setup, per client address |
| `rateLimits.adminUploads` | 120 per 15 minutes | Backup previews and restores, and the sheet import, per client address |
| `rateLimits.quizChecks` | 600 per 15 minutes | Practice answers checked by the server, one per question played, per client address |
| `rateLimits.imageUploads` | 120 per 15 minutes | Image uploads (category covers and question images), per client address |
| `iam.baseUrl` | — | The AGT IAM address for [AGT sign-in](#agt-sign-in): `https://`, or `http://` only to localhost |
| `iam.appId` | — | The App ID AGT IAM registered for this installation |
| `iam.timeoutSeconds` | `10` | How long an AGT sign-in waits for AGT IAM (1–30) |
| `iam.defaultRole` | `Player` | The role of an authorized traveller whose AGT tier `iam.roleMap` does not name |
| `iam.roleMap` | `{}` | AGT IAM tier → role (`Player`, `Editor` or `Moderator`), matched exactly as AGT IAM sends it; the README example maps `WRITE`, `SUBADMIN1`, `SUBADMIN2` and `ADMIN` |

### Dashboard-editable keys

| Key | Default | Description |
| --- | --- | --- |
| `site.title` | `AGT Galactic Trivia` | Name shown in the header and the browser title (1–100 characters) |
| `site.supportUrl` | `https://www.nms-agt.com/support` | Support link: an absolute `http:` or `https:` URL |
| `quiz.shortLength` | `10` | Questions in a short quiz (1–100, fewer than `quiz.longLength`) |
| `quiz.longLength` | `30` | Questions in a long quiz (2–500, more than `quiz.shortLength`) |
| `ranked.enabled` | `false` | Whether members can play [ranked runs](#ranked-mode) and the ranked board is public |
| `ranked.questionsPerRun` | `10` | Questions in a ranked run (3–50) |
| `ranked.secondsPerQuestion` | `20` | Seconds to answer each ranked question (5–120) |
| `ranked.ratingRuns` | `10` | How many of a member's latest ranked runs their rating averages (1–50) |
| `ranked.cooldownDays` | `14` | Days before a member can be shown a ranked question again (0–365) |
| `ranked.boardSize` | `20` | How many members the ranked board shows (3–100) |
| `ranked.hallOfFameSize` | `3` | How many places each finished [ranked season](#ranked-seasons-and-the-hall-of-fame) keeps in the Hall of Fame (1–20) |
| `daily.enabled` | `true` | Whether the [Daily Challenge](#daily-challenge) is offered |
| `daily.questionCount` | `5` | Questions in the Daily Challenge (3–20) |
| `iam.enabled` | `false` | Whether members can sign in with their AGT account ([AGT sign-in](#agt-sign-in)); needs `iam.baseUrl`, `iam.appId` and `AGT_TRIVIA_IAM_API_KEY`. Turning it off signs every AGT member out |
| `uploads.maxImageBytes` | `10485760` (10 MiB) | Largest image upload, in bytes (1024 to 10 MiB, which is also the cap) |
| `backup.maxZipBytes` | `209715200` (200 MiB) | Largest backup upload, in bytes (1024 to 2 GiB) |
| `backup.maxUncompressedBytes` | `1073741824` (1 GiB) | Largest total size of a backup's files once unpacked, in bytes (1024 to 8 GiB) |
| `backup.maxEntries` | `10000` | Most files in a backup archive (1–100000) |
| `logs.serverRetentionDays` | `30` | Days the server log keeps an entry (1–3650) |
| `logs.serverMaxEntries` | `100000` | Most server log entries (1000–10000000); the oldest go first |
| `logs.auditRetentionDays` | `365` | Days the audit log keeps an entry (30–3650) |
| `logs.auditMaxEntries` | `1000000` | Most audit log entries (10000–10000000); the oldest failures go first, then the oldest successes |

### Environment variables

| Variable | Purpose |
| --- | --- |
| `AGT_TRIVIA_SETUP_PASSWORD` | In `.env`: the one-time setup password for [First run](#first-run). Remove it after setup |
| `AGT_TRIVIA_IAM_API_KEY` | In `.env`: the API key AGT IAM gave this installation, for [AGT sign-in](#agt-sign-in) |
| `AGT_TRIVIA_CONFIG_FILE` | Path of `config.yaml` (default `./config.yaml`); set by the Dockerfile and the systemd unit |
| `AGT_TRIVIA_SERVER_HOST` | Listen address when `server.host` is not in `config.yaml`; set by the Dockerfile |
| `AGT_TRIVIA_STATIC_DIR` | Development only: the built client, instead of `dist/` |

The database is a single SQLite file, migrated automatically at startup. A database made by a newer version of the
app stops the server instead of being changed.

## Admin dashboard

The Admin signs in at `/admin`. The header shows the app version, a **Settings** button for the language, time zone
and text size (stored in this browser and shared with the game), **View site** and **Sign out**. The tabs:

- **Members** creates member accounts, and changes a member's display name, role and active flag, sets a new
  password or deletes the account (see [Members and roles](#members-and-roles)).
- **Settings** edits the [dashboard-editable keys](#dashboard-editable-keys). Settings defined in `config.yaml` are
  shown read-only, marked "Set in the configuration file".
- **Server log** shows, filters, searches, exports and clears the server log (see [Logs](#logs)). While there are
  unseen warnings or errors, the tab shows a badge with their count and the dashboard a link to it.
- **Audit log** shows, filters, searches and exports the audit log. It cannot be edited or cleared.
- **Import** brings in the categories and questions of the 1.x Google Sheet (see
  [Importing the Google Sheet](#importing-the-google-sheet)).
- **Backup & restore** downloads a backup, and previews and restores one (see [Backup & restore](#backup--restore)).
- **Account** changes the Admin password. This signs out every other Admin session.

### Importing the Google Sheet

The **Import** tab moves the categories and questions of the 1.x trivia sheet (AGT_Trivia_App_DB) into the app. The
server never contacts Google: you download two of the sheet's tabs as CSV files and upload them.

1. On the **Backup & restore** tab, download a backup, so you can go back if the import is not what you wanted.
2. Open the sheet in Google Sheets, select the **validCategories** tab and choose **File → Download →
   Comma-separated values (.csv)**.
3. Do the same for the **pendingQuestions** tab. Not **approvedQuestions**: it only shows the approved rows of
   pendingQuestions, which already has every question, approved or not.
4. On the **Import** tab, choose both files and **Preview**. The preview counts the categories and questions the
   import would add and those already in the app, and lists every row it cannot import, with its file, row number
   (as the sheet numbers it) and column. Fix those rows in the sheet, download the files again and preview again;
   nothing is imported while any row has a problem.
5. **Import** adds everything at once, in one transaction.

How the sheet maps to the app:

- **Categories** (`catName`, `catNameShort`, `catDesc`, `catPriority`) are matched by name, ignoring case: a category
  that already exists is left as it is. `catTheme` and `adminNotes` are not imported.
- **Questions**: `isApproved` TRUE becomes **Approved** (in the quiz at once), FALSE **Waiting for review**.
  `author` becomes the "Submitted by" credit, and `adminNotes` the review note. `answers` and `correctAnswer` are
  split on commas, with or without spaces, and the correct answers are matched to the answers ignoring case; more
  than one correct answer makes a multi-answer question, which `isMultiAnswer` must agree with. Imported questions
  have no member as their author.
- The empty rows Google Sheets exports (`,FALSE,,,,,,`) are skipped. A question whose category already has the same
  text, ignoring case, is skipped too, so importing the same files again adds nothing.

The files may be at most 1 MiB each and must be UTF-8 text. They are read once and never stored, kept on disk or
served. Every preview and import is in the audit log, with its counts only.

## Playing

Questions belong to **categories**, each with a short name (used in links), a name, a description and a priority
(lower comes first, then by name). A question has 2 to 4 answers; when more than one is correct, players must pick
all of them. Questions are drafted, reviewed and approved by members; only **approved** questions are ever shown to
players, and review notes never are.

The **home page** at `/` shows:

- **Today's category**, a different playable category each day (UTC), or the **Featured category** a Moderator
  chose;
- the archive's numbers: approved questions, the categories that have some, and the writers credited with one;
- the [Daily Challenge](#daily-challenge), with a member's result and streak;
- the top three of the ranked board, while Ranked mode is on;
- the five questions approved most recently, with their category (prompts only, never the answers).

**Browse every category** opens the category list (`/?page=play`), where visitors play:

1. **Choose a category.** Categories are listed by priority, then by name, with their short name, number of
   questions and description. A category without approved questions is shown but cannot be chosen. **Find a
   category** narrows the list as you type, matching the name, short name or description, ignoring case and
   accents; each card keeps its number in the full list.
2. **Choose a length**: a short quiz (`quiz.shortLength` questions), a long one (`quiz.longLength`) or the full
   quiz (all of them). Only the lengths that differ are offered: a category with no more questions than a short
   quiz offers only the full quiz. Questions, and the order of their answers, are drawn at random each time.
3. **Answer.** A single-answer question has radio buttons ("Select one answer"); a multi-answer one has checkboxes
   ("Select every correct answer") and counts only when exactly the correct answers are chosen. **Lock answer**
   shows whether it was right, the correct answers, and who submitted the question; then **Next question**. With a
   keyboard, **A**–**F** or **1**–**6** picks the answer with that letter (toggles it on a multi-answer question),
   and **Enter** locks it in and moves on.
4. **Results**: the score, the percentage and a rank: Atlas Archivist (every answer right), Galactic Cartographer
   (75 % or more), Seasoned Traveller (50 % or more) or Pathfinder. The rank comes from the exact score, and the
   percentage shows 100 % only for a perfect score (199 of 200 is 99 %). **Review your answers** lists every
   question with your answer and the correct one. **Replay category** draws a new quiz from the same category;
   **Choose another** returns to the category list. **Share result** opens the device's share sheet with a short summary
   (the category, the score, the percentage and the rank) and the category's link, or copies it to the clipboard;
   where neither works, it shows the text to copy by hand. Nothing is sent to the server.

A link to a category opens it directly: `/?category=<short name>`, ignoring case (for example `/?category=space`).
An unknown or empty category falls back to the category list with a notice. Back and Forward move between the home
page, the list and the categories.

Once an answer is locked in, leaving the quiz before its results (the Categories button, the logo, a header link or
the browser's Back) first asks **Leave this quiz?**: **Keep playing** returns to the question, **Leave quiz** goes
on and the answers are lost. Reloading or closing the tab gets the browser's own prompt.

**Lock answer** has the server check the answer (a moment of "Checking your answer…"; if the check fails, the error
is shown and **Lock answer** tries again), so the correct answers never reach the browser before the player answers.
A question withdrawn while the quiz is played counts neither right nor wrong. Anonymous play saves nothing. The **Settings** button in the header sets the
language, the time zone (for the dates in [score history](#score-history)) and the text size (1× to 2×); they are stored in this browser and shared with the admin dashboard. The
questions and categories themselves stay in English, in every language.

### Daily Challenge

The **Daily Challenge** (`/?page=daily`, on by default: `daily.enabled`) gives everyone the same
`daily.questionCount` questions (5 by default) each day, from midnight to midnight UTC. They come from the categories
the Admin ticks under **Daily Challenge categories** in the dashboard's Settings tab (all of them until the Admin
leaves some out), spread across the categories. The server works them out from the date and a key it keeps with
the data, so nobody can know a later day's questions in advance, and a backup restores the same questions.

Visitors play it like a quiz, with each answer checked on the server, and nothing is kept: reloading starts over.
A signed-in member gets **one attempt a day**: their first answer starts it, every answer is final, and leaving
keeps their place, so **Continue today's challenge** goes on with the next question. A finished day counts towards
their **streak**, the days in a row they finished it (the current one, alive until a day is missed, and their best),
on the challenge, the home page and My scores. A question unapproved or deleted that day before the member reaches it
is left out, even if it comes back; a day once over never changes. An attempt keeps its questions even if the Admin changes the categories that day; a challenge left open past
midnight UTC ends, and **Play today's challenge** starts the new one.

The results show the score, a grid of 🟩 (right), 🟥 (wrong) and ⬛ (left out) squares in the order played, each
answer's explanation in **Review your answers**, and when the next challenge starts. **Share result** shares the
date, the score, the grid and a member's streak with the challenge's link: never the questions or answers. The
server stores whether each of a member's answers was right, never the answer given, and the audit log records the
day and the question's place.

### Score history

Signed-in members, whatever their role, keep their results. When a member finishes a quiz, the results screen sends
their answers to the server at once ("Saved to your history", with **Try again** if saving fails). The server grades
them itself against the category's approved questions, so a score can't be made up in the browser; answers to
questions that were unapproved or deleted while the quiz was played are left out, and the results screen says how
many. Every quiz the server draws carries a signed attempt: the result must answer exactly the questions drawn,
within a day, and each quiz is saved once, so **Try again** after a lost answer never saves it twice. Anonymous players see an invitation to sign in instead, and nothing is stored for them.

**My scores** (the trophy button in the header, `/?page=scores`) shows, per category, how often the member played,
their best and average percentage, when they last played and, from two results on, a line of their latest 10
results with the latest in words; and their history, newest first, with dates in the
language and time zone of their settings. The category list and the length choice also show a member's best and
number of plays ("Your best: 90% · Plays: 4") on each category they have played.

What is stored, per finished quiz: the member, the category (and its name at the time), the quiz length, the score
and the number of questions, the time it was finished, and for each question whether the answer was right, never the
answers chosen. Nobody else sees a member's results, not even Moderators or the Admin in the dashboard; they are in backups like
the rest of the data. **Clear
history** on My scores deletes all of a member's results, and deleting a member deletes theirs. A deleted category's
results stay in the history under its old name.

### Ranked mode

Ranked mode is off by default (`ranked.enabled`). While it is on, signed-in members play **ranked runs**, and one
public **ranked board** lists the members who turned on **Show me publicly** in their account, which offers it
while Ranked mode is on. **Their display name becomes public**, which the account menu says; turning it off takes
them off the board at once, and inactive members never appear. To take an unwanted name off the board, the Admin
renames or deactivates the member. Practice, the quizzes described above, stays as it is and
never counts on the ranked board.

Members open it with **Ranked** in the header (`/?page=ranked`), which shows the rules and their rating. **Start
ranked run** brings the questions one by one, each with a countdown; **Submit answer** (or the answer's letter and
Enter) sends it, and the next question follows at once. A member who leaves a run partway is asked first, and can
**Continue your run** later while its time keeps running; **Start a new run** forfeits it. A run left until every
remaining question's time has run out is closed by the server and counts, with the missed questions scoring 0.

The **Ranked board** (`/?page=board`, linked from the category list, Ranked and its totals) is public while Ranked
mode is on. **My scores** shows a member's rating, rank, number of runs, accuracy and their latest runs (totals only).
The Admin sets Ranked mode in the dashboard's **Settings** tab, which also lists every category under **Ranked
categories**: untick one to leave it out of ranked runs. New categories are included. Each category's count there
leaves out questions with an image, which ranked runs never draw.

The server runs every ranked run:

- A run is `ranked.questionsPerRun` questions (10 by default), drawn from the approved questions without an image
  in every category the Admin includes (all of them, until the Admin leaves some out) and spread across them, so one large category cannot fill a run. A member
  is not shown a ranked question again within `ranked.cooldownDays` (14 by default); when too few unseen questions
  remain, Ranked mode says to come back later.
- Questions come one at a time, timed by the server. Each has `ranked.secondsPerQuestion` (20 by default) times its
  type's factor to answer: multiple choice and True/False 1×, Numeric 1.5×, Short answer, Fill in the blank,
  Ordering and Matching 2× (40 seconds by default), since typing and arranging take longer than choosing. The
  countdown shows each question's own limit, and a question keeps the limit it had when it was shown.
  The first answer is final. A late or missing answer scores 0, and leaving a run partway, or starting another,
  forfeits it: it still counts. A run whose member never comes back ends on its own once the time of the question
  last shown and of every question after it has run out (each with the 2-second allowance), so leaving a bad run
  never protects a rating.
- **Nothing says whether an answer was right**, during the run or after it, and the correct answers are never shown.
  At the end, the member sees only the totals: the score, how many were right, the average answer time and how
  their rating changed.
- A correct answer scores 100 points plus up to 50 for speed, falling to 0 at the question's own time limit; each correct answer in
  a row after the first adds 10, up to 50. A question unapproved or deleted during a run doesn't count.
- A member's **rating** is the average score of their latest `ranked.ratingRuns` runs (10 by default). The board
  ranks members by rating, then accuracy, then who got there first, and lists members with fewer than 3 runs as
  provisional. It shows display names only.

The questions are the same ones Practice plays, and Practice shows their answers, so studying them stays possible;
the time limit and the cooldown make that worth little. Ranked runs are in backups like the rest of the data, and
deleting a member deletes their runs.

#### Ranked seasons and the Hall of Fame

The Admin plans **seasons** under **Ranked seasons** in the dashboard's Settings tab: a name, a start and an end, in
the browser's time zone. Seasons never overlap. An upcoming season can be changed or deleted freely; a running season
keeps its start but can be renamed and its end moved (not into the past, nor past the next season's start); a
finished season can only be renamed.

A ranked run counts towards the season in which it **ends**. The ranked board, and each member's rating, rank and
runs, are those of the season running now, which the board names with its end. Ranked play never stops between
seasons: runs that end then count towards an **off-season** board, which starts empty after each season and never
enters the Hall of Fame. Before the first season, the board covers every run so far.

Within a minute of a season's end, its final top `ranked.hallOfFameSize` places (3 by default) of the public board
are kept as the season's **Hall of Fame**, shown below the board with each member's display name and rating. Only
members who turned on **Show me publicly** and had at least 3 runs in the season are on it. **A member who later
turns off Show me publicly is removed from the Hall of Fame**: their place stays empty and the others keep theirs, and
turning it on again shows it again. Deleting a member removes their places.

## Writing and reviewing questions

Editors and Moderators write questions; Moderators review them. A question goes through these statuses:

| Status | Meaning |
| --- | --- |
| **Draft** | Being written. New questions start here; so does a rejected question once it is changed, and an approved one a Moderator unpublishes |
| **Waiting for review** | Submitted. Its author can still change it |
| **Approved** | In the public quiz. Locked for Editors; a Moderator's change keeps it approved |
| **Rejected** | Sent back with a Moderator's note, which only the author and Moderators see. The author changes it and submits it again |

**My questions** (the pencil button in the header, `/?page=questions`) lists the member's own questions with their
status and any review note; Moderators can show every member's questions. **New question** opens the form: a
category, the question (questions over 15 words get a notice), its type and answer, and a live preview as players see
it, next to the writing guidelines (ask about things that do not change over time,
credit the author, change only your own questions, write in English, add an explanation). An optional
**explanation** ("Did you know?", up to 1000 characters of Markdown: **bold**, *italic*, links and lists) and
**source link** (`http://` or `https://`) are shown to players once their answer is checked, right or wrong, and
in the answer review, but never during a ranked run. Raw HTML in an explanation shows as text, and links open in a
new tab. An explanation is optional but encouraged: the form, the save notice and the review queue say when a
question has none. **Save draft** keeps it; **Save and submit**
sends it for review. Players see the question credited to the author's display name ("Submitted by …"); only
Moderators can change or remove the credit. A question whose text another question of the category already has
gets a notice, not an error.

Any question can have an **image** (for example "Which ship class is this?"): once the question is saved, **Image** on
its card sets one, under the same rules as a category's cover image (PNG, JPEG, WebP or GIF of at most
`uploads.maxImageBytes`, checked by its contents, never SVG), with required **alt text** that describes the image
without giving the answer away. Whoever may change the question may change its image: a new file replaces it, the alt
text can change alone, and **Remove image** deletes it; deleting the question deletes its image too. Players see the
image under the question, sized for phones, in practice and in the answer review; a question takes no answer until
its image has loaded (or 15 seconds have passed). **Questions with an image are not used in ranked runs**, where the
download would count against the clock; the image dialog says so. Until the question is approved, only its author
and Moderators can load the image.

A question has one of these types:

| Type | The author gives | Players |
| --- | --- | --- |
| **Multiple choice** | 2 to 4 answers, every correct one marked | Pick the correct answer, or every correct one |
| **True or false** | Whether the statement is true | Pick True or False, in their own language |
| **Number** | The answer, an optional tolerance (±) and an optional unit | Type a number with their own decimal separator; a wrong one shows the range that counts |
| **Short answer** | 1 to 10 accepted answers | Type the answer |
| **Fill in the blank** | A question with one blank, `___`, and 1 to 10 accepted answers | Type the missing words in the blank |
| **Ordering** | 3 to 6 items, in the right order | Put the shuffled items in order with Move up and Move down, or by dragging; a wrong order shows which items were in the right place |
| **Matching** | 3 to 6 pairs: each item with its match | Choose a match for each item from a dropdown, each match used once; a wrong answer shows which pairs were right |

A typed answer counts when it matches an accepted one, whatever its case, accents, apostrophes, punctuation or a
leading "the", "a" or "an"; numbers count as digits or words, and one typo is allowed from 6 letters, two from 10
(never on numbers or shorter answers). **Try an answer** in the form shows whether an answer would count.

The **Review queue** (the clipboard button in the header, with the number of questions waiting, `/?page=review`)
lists the submitted questions, newest first. Moderators **approve** a question, which adds it to the quiz at once,
or **reject** it with a required note for its author. Moderators may approve their own questions. They can also
edit, **unpublish** (back to a draft, out of the quiz) and delete any question; Editors delete their own until they
are approved.

Both pages can **search the question text** (ignoring case) and **filter by category**; My questions also filters
by status. **Load more** keeps the filters, and **Clear filters** starts again from every question.

If two people change the same question at once, the second change is refused with a message to reload, and
nothing is overwritten. Players and visitors never see drafts, submitted or rejected questions, or review notes.

### Reporting a problem with a question

Signed-in members, whatever their role, can **Report a problem** with a question while they play it, or from
**Review your answers** at the end of the quiz: a reason (the marked answer is wrong, the question is unclear, a
spelling or typing mistake, out of date, or something else) and optional details, which "something else" needs.
After a wrong Short answer or Fill in the blank answer they can also choose **My answer should have counted**, which
sends the answer they typed; it is the only place a typed answer is kept. A member has at most one open report per
question. Visitors can't report: that would need a proof-of-work check
against spam.

Moderators find the open reports under **Reported questions** on the Review queue page, oldest first, with the
question, its category, the reason, the details, the player's answer and who sent it; the header's count includes them. They fix or
unpublish the question under **My questions**, then **Mark resolved** the report, or **Dismiss** it, with an
optional note for the record. The member who sent it is not told. A report goes when its question is deleted, and
keeps no name once its member is deleted.

### Categories

Moderators manage the categories on the **Categories** page (the folder button in the header,
`/?page=categories`). It lists them in the order players see them, each with its short name, priority, description
and how many of its questions are approved, waiting for review, drafts or rejected. **New category** and **Edit**
open a dialog for the name, short name (1 to 16 letters, digits and hyphens), description and priority (0 to 100;
lower comes first, then by name). Names and short names are unique, ignoring case.

The short name is part of every link to the category (`/?category=<short name>`): changing it breaks the old links,
and the edit dialog says so. A category can be deleted only once it has no questions of any status. **Move
questions** on a category's card (and on the message a refused delete shows) moves all of them at once, whatever
their status, to the category you choose; members' saved scores keep the old category. If a moved question has the
same text as one already in the target, the page says how many, so you can check them under **My questions**. Players see a new category as soon as it exists, but can
choose it only once it has approved questions.

**Feature on the home page** on a category's card makes it the home page's **Featured category** instead of the
day's; only one category is featured at a time, and **Stop featuring** brings the daily rotation back. A featured
category without approved questions is skipped until it has some.

**Cover image** on a category's card sets the picture players see on that category's card in the category list and
on the home page: a PNG,
JPEG, WebP or GIF of at most `uploads.maxImageBytes` (10 MiB by default), with **alt text** that describes it for
players who cannot see it (required, up to 300 characters). The server checks each file by its contents, so an SVG
or any other file is refused whatever its name. With a cover set, you can change the alt text alone, choose a new
file to replace the image, or **Remove cover**. A replaced or removed image, and the cover of a deleted category, is
deleted from the server. Images are stored in `storage.uploadsDir` under names the server makes up, and are part of
every backup. They take little room: count on the size of the files you upload, at most 10 MiB each.

## Members and roles

Besides the single **Admin**, who runs the installation, there are **members**: people with an account on the game.
The Admin is not a member: it never plays, writes or reviews questions, and a member is never the Admin.
Anonymous visitors can still play without an account.

| Role | Can |
| --- | --- |
| **Player** | Play, keep a score history, play ranked runs and appear on the ranked board if they choose, and report a problem with a question |
| **Editor** | What a Player can, plus write questions and submit them, and edit or delete their own until they are approved |
| **Moderator** | What an Editor can, plus review (approve, reject, edit, unpublish, delete) any question, their own included, handle question reports, and manage the categories |

There is no self-registration: the Admin creates member accounts in the **Members** tab, with a username (3 to 64
lowercase letters, digits, dots, underscores or hyphens), a display name, a role and a first password. Members
can also sign in with their AGT account, which creates their member account at the first sign-in (see
[AGT sign-in](#agt-sign-in)).

Members sign in with the **Sign in** button in the game's header (`/?page=login`). Signed in, the header shows their
display name and role, and an **Account** button that shows their account, changes their password and signs them
out. On wide screens their pages (My scores, and for their role My questions, the Review queue and Categories) are
icon buttons in the header; on narrow screens they are in the **Menu**, each with its name, and the Review queue's
count shows on the Menu button. Member sessions use their own cookie, which the admin dashboard never accepts, and last `session.ttlHours`.

The **Members** tab shows when each member last signed in (local or with their AGT account), or "Never", and its
**Signed in** filter lists the members who have not signed in for 30, 90 or 365 days, so stale accounts are easy to
find and deactivate. Recording the time makes a sign-in a change to the data: like every other change, it is refused
with a maintenance message while a backup is being restored.

A member is signed out everywhere when they change their password, and when the Admin changes their role,
deactivates them (an inactive member cannot sign in), sets a new password for them or deletes them. Deleting a
member keeps the questions they wrote, without their name.

## AGT sign-in

Members can sign in with their **AGT account** (their AGT Traveller Name and password) through AGT IAM, the
Alliance's identity service, besides local accounts. It is **off by default**; while it is off, the server makes no
outbound request at all.

To turn it on:

1. Ask an AGT IAM administrator to register an App ID for your installation, with the `auth:verify` capability but
   **without** `census:update`, and to assign travellers their tiers (`READ`, `WRITE`, `SUBADMIN1`, `SUBADMIN2` or
   `ADMIN`; `NOACCESS` refuses). They give you the App ID and an API key.
2. In `config.yaml`:

   ```yaml
   iam:
     baseUrl: https://iam.example.org   # the AGT IAM address: https://, or http:// only to localhost
     appId: agt-trivia                  # the App ID AGT IAM registered
     roleMap: { WRITE: Editor, SUBADMIN1: Moderator, SUBADMIN2: Moderator, ADMIN: Moderator }
   ```

3. In `.env`: `AGT_TRIVIA_IAM_API_KEY=<the API key>`. Restart the server.
4. In the dashboard's **Settings** tab, tick **Let members sign in with their AGT account**. The tab says what is
   still missing while something is.

The sign-in page then offers **Local account** and **AGT account**. With an AGT account:

- The server sends one request per sign-in to `<iam.baseUrl>/api/v1/auth/verify`, with the Traveller Name, the
  password, the App ID and the API key: over HTTPS only, without following redirects, waiting at most
  `iam.timeoutSeconds`, reading at most 64 KiB, never retrying. The AGT password, AGT IAM's token and the API key
  are never stored, logged or shown.
- The first sign-in creates the member, named after the traveller, without a username or password here.
- Every sign-in sets the role again from the traveller's AGT IAM tier through `iam.roleMap`, matched exactly as AGT
  IAM sends it. A tier the map does not name (`READ` in the example) gets `iam.defaultRole`, **Player**. The tier
  `NOACCESS`, an empty tier and travellers AGT IAM does not authorize are refused, and nothing is created. An `ADMIN`
  tier never makes anyone the dashboard's Admin. A changed role signs the member's other sessions out.
- AGT IAM accepts only the Traveller Name: an email address is refused with "Enter your Traveller Name, not an email
  address." The session ends after `session.ttlHours`, or sooner if AGT IAM's token expires sooner.
- The Admin sees AGT members in the **Members** tab, with their traveller ID and tier, and can only activate,
  deactivate or delete them: AGT IAM sets their name and role. A deactivated AGT member cannot sign in.
- Turning AGT sign-in off signs every AGT member out at once; their accounts and questions stay.

## Backup & restore

The **Backup & restore** tab of the dashboard downloads a backup and restores one. A backup is one ZIP file,
`agt-trivia-backup-<time>.zip`, with:

- `database.sqlite`: a consistent copy of the database (the Admin account and the dashboard settings; categories,
  questions, members and their score histories; the generated key that signs quiz attempts), without sessions;
- `uploads/`: every uploaded image the database uses (category covers and question images);
- `config.yaml`, when the server has one;
- `manifest.json`: the app and schema versions, the time, and each file's size and SHA-256 checksum.

`.env`, sessions and the [logs](#logs) are never in a backup. **A backup contains the Admin's password hash** (and,
later, the members'): keep it as safe as the server itself, and restore only backups you made or trust.

Taking a backup takes a moment: changes wait while the copy is made (at most 30 seconds, then they answer "Maintenance
in progress"); reading goes on.

To restore, choose the file and **Preview backup**. The server checks the whole archive first and changes nothing:
the manifest and every checksum, that it holds only the files a backup has, the size limits (`backup.*`), that the
database is intact, contains only the app's tables and indexes, and is not from a newer version, that every image it
uses is in the archive, is a PNG, JPEG, WebP or GIF by its contents and matches what the database records (images it
does not use are left out), and that its Admin password hash is valid. The preview shows when and by which version the backup was made, what it contains, the
settings `config.yaml` overrides, and how its `config.yaml` differs from the current one. **`config.yaml` is never
restored**: copy what you want from the diff (or download the backup's file) and edit the server's file by hand.

Then confirm and **Restore backup**. The restore:

1. checks the archive again, then puts the app in maintenance: requests in progress finish (if they take longer
   than 30 seconds, the restore gives up and changes nothing), and new ones answer "Maintenance in progress";
2. saves the current data as `pre-restore-backup-<time>.zip` in `storage.backupsDir` (the server keeps it; delete
   it when you no longer need it);
3. replaces the database file and the uploaded images, upgrades an older backup's database, and checks it, every
   image it uses included;
4. drops dashboard settings that the current `config.yaml` sets, and ends every session.

Everyone is signed out; sign in with the Admin account from the backup. If anything fails in steps 3 or 4, the
previous database and images are put back and nothing changes.

Backups and restores run one at a time. Older backups are upgraded; backups from a newer version are refused.

## Logs

The server keeps two logs in their own SQLite file, `storage.logDatabaseFile` (`logs.sqlite` in the data directory).
**Logs are not part of backups**, and a restore never changes them.

- The **server log** holds what the server did by itself: startup (version, schema versions, address, which
  configuration file), configuration warnings such as the setup-password reminder, every migration applied,
  retention runs, unexpected errors with their stack, and shutdown. Entries at `info` level and above are stored,
  whatever `server.logLevel` says; that key only controls what is also printed to stdout.
- The **audit log** holds what people did, each with its outcome: every request that changes something, downloads of
  log exports, denied attempts on the Admin's and the members' pages (401 and 403), and every rate-limited request.
  Repeated failures from one address within a minute are counted in one entry. Changes include:
  - the Admin's setup, sign-in, sign-out and password change, settings changes and clearing the server log;
  - member sign-in and sign-out, with a local account or [AGT sign-in](#agt-sign-in), and members' password changes;
  - the Members tab: creating, changing, deactivating, deleting members and setting their passwords;
  - writing, submitting, approving, rejecting, unpublishing and deleting questions;
  - creating, changing and deleting categories, and moving their questions;
  - reporting a question, and resolving or dismissing a report;
  - saving and clearing score results, and turning **Show me publicly** on or off;
  - the sheet import, backups downloaded and restores.

  Entries name what changed by its ID, its status and the names of the changed fields. Settings changes record the
  old and new values; nothing else records submitted values. Question and choice text, review notes, report notes
  and quiz answers are never copied into the log, and passwords, tokens and cookies are never logged.

**Privacy:** the audit log stores who acted: the Admin's username, or a member's username (for an AGT member, their
traveller name), with the kind of actor (`admin`, `member` or `anonymous`). For every entry it also stores a
pseudonymous network identifier: the
first 16 hex characters of an HMAC of the client address (the /64 prefix for IPv6), with a random key kept in the log
store. Raw IP addresses are never stored, in either log. Entries are kept for `logs.auditRetentionDays` (365 days by
default, at least 30) and the server log's for `logs.serverRetentionDays` (30 days); each log also has a maximum
number of entries. A retention job removes older entries at startup and every hour, and notes each run that deleted
something in the server log.

Both tabs export the entries matching the current filters as JSON Lines or CSV. CSV cells that start like a
spreadsheet formula (`=`, `+`, `-`, `@`, a tab or a carriage return) get a leading `'`, so opening an export never runs
one.

## Content safety

- Every response carries a strict Content-Security-Policy (no inline scripts or styles, no external hosts),
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` and `Cross-Origin-Opener-Policy`, and
  API and HTML responses are never cached. The API sends no CORS headers.
- The fonts and the logo are bundled and served by the app; nothing is loaded from another site.
- The Admin's and members' passwords are hashed with scrypt (`N = 2^15, r = 8, p = 1`); a stored hash in any other
  format can never verify. Sessions use random tokens stored only as SHA-256 hashes, in an `HttpOnly`,
  `SameSite=Strict` cookie, and every request that changes something needs the `x-agt-request: 1` header.
- The Admin and members have separate cookies (`agt_trivia_session` and `agt_trivia_member_session`). Each is accepted
  only on its own routes, so a member session never opens the Admin dashboard, and the reverse.
- With [AGT sign-in](#agt-sign-in), a traveller's AGT password is sent only to AGT IAM, and neither it nor AGT IAM's
  answer token is stored or logged. `AGT_TRIVIA_IAM_API_KEY` stays in `.env`.
- Setup, Admin and member sign-in (local and AGT) and both password changes are rate limited (`rateLimits.login`,
  `rateLimits.setup`).
- The quiz never carries its answers: the server checks each one when it is locked (`rateLimits.quizChecks`), so the
  answers can't be read from the network traffic before answering.
- Everything members write is plain text: questions, choices, categories, review notes, report notes and display
  names. It is shown through React's escaping, never as HTML: no Markdown, no links and no images.
- Uploaded images (category covers by Moderators, question images by whoever may change the question) must be PNG, JPEG, WebP or GIF by their contents, never SVG;
  a declared type or file name that says otherwise is refused, and the size limit applies while the file arrives. They
  are stored under names the server makes up and served as images (`Content-Disposition: inline`, `nosniff`). The
  image of a question that is not approved is served only to its author and Moderators.
- The [sheet import](#importing-the-google-sheet) accepts only from the Admin two CSV files of at most 1 MiB each,
  checked as UTF-8 text. They are parsed in memory and never written to disk, stored or served.

## Development

Requires Node.js 26 and npm 11.20 or newer within npm 11.

```bash
npm ci
npm run check
```

| Command | What it does |
| --- | --- |
| `npm run dev:server` | Builds and runs the server on `127.0.0.1:8082`, with `./config.yaml` if present and its data in `./data/` |
| `npm run dev` | Vite dev server on `http://localhost:5173`, proxying `/api/` to the server |
| `npm run check` | Type check, unit and server tests, and the production build |
| `npm run test:e2e` | Builds, then runs the Playwright browser tests against the real server |
| `npm run build` | Client into `dist/`, server into `dist-server/index.mjs` |
| `npm start` | Runs the built server |

The browser tests need Chromium: run `npx playwright install --with-deps chromium` once.

| Path | Contents |
| --- | --- |
| `server/` | Fastify server, its SQLite migrations (`server/migrations/`) and its tests (`server/test/`) |
| `src/` | Player UI (React), with `src/admin/` for the admin page and `src/lib/` for shared logic |
| `public/` | The AGT logo, fonts and font licences |
| `tests/e2e/` | Browser tests |
| `docs/API.md` | API guide; the full description is `GET /api/openapi.json` |
| `docs/agt-webapp-spec.md` | The AGT Web Application Specification v7.0.0 the app follows |

Contributor and AI-agent guidance is in [`AGENTS.md`](AGENTS.md); the rules the app follows are in the
[AGT Web Application Specification](docs/agt-webapp-spec.md).

## Troubleshooting

- **The server does not start:** it logs one line saying why, on stdout, and exits with status 1. The usual causes:
  - `Invalid config.yaml: <key>: …`: fix or remove that key; [`config.example.yaml`](config.example.yaml) shows
    every allowed key and value.
  - `The database schema version N is newer than this version of the app supports`: the data was written by a newer
    release. Run that release again, or restore a backup made by this one. The database is left unchanged.
  - `The server could not listen on …`: another program uses port 8082; set `server.port`.
  - `AGT_TRIVIA_SETUP_PASSWORD is longer than 1024 characters`: set a shorter value in `.env` and restart.
- **"Setup is unavailable" on `/admin`:** `AGT_TRIVIA_SETUP_PASSWORD` is not set, or the server was not restarted
  after you set it.
- **Locked out of the Admin account:** delete the Admin and its sessions with the SQLite command-line tool and run
  first-run setup again:
  1. Stop the server.
  2. Run `sqlite3 data/agt-trivia.sqlite "DELETE FROM sessions; DELETE FROM admin;"` (the path is
     `storage.dataDir`/`storage.databaseFile`).
  3. Set `AGT_TRIVIA_SETUP_PASSWORD` in `.env`, start the server and open `/admin`.
- **A member forgot their password:** the Admin sets a new one in the **Members** tab (Edit, Set a new password).
- **"Too many attempts. Try again in N seconds."** Sign-in, the password change and setup are rate limited per
  client address (`rateLimits.*`). Behind a reverse proxy, set `server.trustProxy` to the proxy's address, or every
  visitor shares the proxy's address and one limit.
- **Signed out right after signing in, behind HTTPS:** the session cookie is `Secure` only when the server knows the
  request came over HTTPS. Set `server.trustProxy` so it believes the proxy's `X-Forwarded-Proto`, or set
  `session.secureCookie: true`.
- **Something went wrong:** open the **Server log** tab first. Unexpected errors are there with their details, and
  the matching audit entry has the same request ID.
- **"Maintenance in progress":** a restore is running, or a change waited 30 seconds for a backup. The page retries
  by itself after a few seconds.
- **A restore failed** and could not be rolled back (the dashboard says so): the app stays in maintenance, and only
  the Admin who ran the restore can use the **Backup & restore** tab, to restore another backup. Restore the
  `pre-restore-backup-<time>.zip` the server log names (in `storage.backupsDir`), or another backup. If the server
  was restarted meanwhile, it refuses to start, because `restore-failed.json` is in the data directory. Then restore
  by hand:
  1. Stop the server.
  2. Unpack `database.sqlite` from the pre-restore backup the marker file names (or from another backup) and copy it
     over the database (`storage.dataDir`/`storage.databaseFile`); delete the database's `-wal` and `-shm` files and
     any `*.restore-old-*` and `*.restore-new-*` files beside it.
  3. Delete `restore-failed.json` from the data directory and start the server.
- **"The replaced database files could not be deleted"** after a restore: delete the `*.restore-old-*` files the
  server log names, next to the database in `storage.dataDir`.

## Credits

The AGT logo and the fonts come unmodified from the
[AGT Web Application Specification](https://github.com/agtdarkshadow04/agt_webapp_specification/blob/v7.0.0/assets/README.md)
(v7.0.0). The logo is © Alliance of Galactic Travellers, all rights reserved, and is used only in AGT apps.

- **NMS Futura** (`public/NMSFuturaProBook_Kerned.ttf`), the interface font: by No Man's Sky Community Developers &
  Designers (NMSCD), designer Blend3rman (licence notice © 2020 Hector Javier Gonzalez Rivera), based on the typeface
  of Hello Games' No Man's Sky. Licensed under the [SIL Open Font License 1.1](public/fonts/NMSFuturaProBook-OFL.txt).
  Source: [NMSCD/No-Mans-Sky-Universal-Font](https://github.com/NMSCD/No-Mans-Sky-Universal-Font/blob/master/assets/font/NMSFuturaProBook_Kerned/Web-TT/NMSFuturaProBook_Kerned.ttf).
- **Twemoji Country Flags** (`public/fonts/TwemojiCountryFlags.woff2`), which shows the flags of the language
  choices: flag artwork by Twitter, Inc. and other contributors (Twemoji),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); font packaging © 2022 TalkJS, MIT
  ([licence file](public/fonts/TwemojiCountryFlags-LICENSE.md)). Source:
  [talkjs/country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) 0.1.10.

The app shows no portal codes, so it does not bundle the NMS Glyphs Mono font.
