# Changelog

All notable changes to AGT Galactic Trivia are documented in this file. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/) as the AGT Web Application Specification requires (§21).

## [3.0.0] - Unreleased

### Upgrade notes

- **AGT sign-in role map:** `iam.roleMap` matches AGT IAM's tiers exactly (`READ`, `WRITE`, `SUBADMIN1`, `SUBADMIN2`,
  `ADMIN`). Before upgrading, check your `config.yaml`: a map of role names like `{ Editor: Editor }` matches nothing,
  so every AGT member would get `iam.defaultRole`. See `config.example.yaml`.
- **`iam.appId`:** a wrong application ID now makes AGT sign-in answer `503 iam_unavailable` and logs a server-log
  error. Check the server log after upgrading if AGT sign-in is on.
- `config.yaml` may no longer set `leaderboards.enabled` or `leaderboards.size`: the server refuses to start with one
  line naming the key. Delete the `leaderboards` section (a section whose keys are all commented out is fine). The
  dashboard's values for them are deleted by a migration.
- **Security fix without a deprecation period (VER-10):** the quiz no longer carries `correctChoiceIds`. A client
  that graded answers itself must check each answer with `POST /api/quiz/check` (#98). Keeping the field would have
  left every answer readable before answering.

### Added

- `POST /api/quiz/check` checks one practice answer on the server, for visitors and members alike, and returns the
  correct answers; it writes nothing and is limited by the new `rateLimits.quizChecks` (600 per 15 minutes) (#98).
- Quiz questions carry `multiAnswer`, so the player UI still shows checkboxes for a multi-answer question (#98).
- **Question types** (#100): every question has a `type`. The schema, validation, storage and grading for True/False,
  Numeric, Short answer, Fill in the blank, Ordering and Matching are in place, shared by the practice check, saved
  results and ranked runs, all or nothing. Members can still write only multiple choice: each other type opens with its
  form and play screen (#101–#104). Quiz and ranked questions carry `type`, `matches` and `unit`; a check returns
  `correctOrder`, `correctPairs`, `correctNumber`, `tolerance` and `acceptedAnswers` as well; member questions carry
  `type`, `isTrue`, `numeric`, `acceptedAnswers`, `items` and `pairs`. See *Question types* in `docs/API.md`.
- **True/False and Numeric questions** (#101): members write them in the question form, with a type picker and a
  preview, and play them in practice quizzes, the answer review and ranked runs. True and False are shown in the
  player's language. A Numeric answer is typed with the player's own decimal separator (a comma in French, for
  example) or a point; a wrong answer shows the correct one and the range that counts, from the author's tolerance.
  Strings in every language.
- **Short answer and Fill in the blank questions** (#102): members write them with a list of accepted answers and a
  **Try an answer** box that shows whether an answer would count; players type the answer, in a text field or in the
  blank inside the question. Answers are matched leniently: case, accents, apostrophe styles, punctuation, extra spaces
  and a leading "the", "a" or "an" are ignored, numbers count as digits or words, and one typo is allowed from 6
  letters and two from 10 (never on numbers or shorter answers). A right answer with a typo says which answer it
  counted as. In practice quizzes, the answer review and ranked runs, with strings in every language.
- New report reason **My answer should have counted** (`answer_should_count`) for Short answer and Fill in the blank
  questions: the report carries the answer the member typed (`answer`), and Moderators see it in the report queue
  (#102). It is the only place a typed answer is kept.
- **Ordering questions** (#103): members write 3 to 6 items in the right order, moving them with Move up and Move
  down; players get them shuffled (never already in order) and put them in order with Move up and Move down buttons on
  each item, or by dragging. Each move is announced to screen readers, and the whole question works with the keyboard
  alone. A wrong order says which items were in the right place and where the others belong, with the correct order.
  In practice quizzes, the answer review and ranked runs, with strings in every language.
- **Matching questions** (#104): members write 3 to 6 pairs, each item with its match; players get both sides
  shuffled and choose a match for each item from a dropdown, so no dragging is needed. Each match is used once:
  choosing it for another item takes it from the first, which is announced to screen readers. A wrong answer says
  which items were matched right and what the others match, with the correct pairs. In practice quizzes, the answer
  review and ranked runs, with strings in every language. Every question type can now be written.
- **Ranked time limits per question type** (#105): `ranked.secondsPerQuestion` is the base, and each question gets
  it times its type's factor: multiple choice and True/False 1×, Numeric 1.5×, Short answer, Fill in the blank,
  Ordering and Matching 2×. The speed bonus is worked out against each question's own limit, the run screen's
  countdown uses it, and the Ranked page says how long each kind of question gets. The limit is stored when a
  question is shown (migration `0016_ranked_answer_limits`), so a running run keeps it; ranked questions carry
  `limitMs`.
- **Question explanations ("Did you know?")** (#106): a question can have an explanation in Markdown (up to 1000
  characters, stored as written less trailing whitespace, with a counter in the form) and a source link (`http:` or `https:` only). Players see them once their
  answer is checked, right or wrong, and again in the answer review; never in the quiz draw or a ranked run. The
  explanation is optional, but encouraged: the question form, the save notice (`explanation` `recommended`) and the
  review queue say when one is missing. Markdown is rendered only through one component with `react-markdown` and
  `remark-gfm`: raw HTML shows as text, only links written with `http://` or `https://` are kept (the same check as the
  source link), links open in a new tab with `rel="noopener noreferrer"` and say so to screen readers, and images are
  never loaded, only their text shown (SEC-12, SEC-13, SEC-14). Member questions and the check carry `explanation` and `sourceUrl`;
  migration `0017_question_explanations`. Strings in every language.
- **Category cover images** (#107): Moderators set a cover image for a category on the Categories page, with
  required alt text (up to 300 characters), change the alt text alone, replace the image or remove it; players see
  the cover on the category's card. `PUT` and `DELETE /api/member/categories/{id}/cover`, and `GET /api/images/{id}`,
  which serves an image in use with its detected type, `Content-Disposition: inline` and `nosniff`. Images are
  PNG, JPEG, WebP or GIF by their magic bytes, never SVG; a declared type or extension that names another type is
  refused (`415 image_rejected`, a new error code), and the size limit, the new `uploads.maxImageBytes` setting
  (10 MiB at most), applies while the upload streams (SEC-9). Files are stored as `<uuid>.<ext>` in the new
  `storage.uploadsDir` (`uploads` in the data directory), with their type, size and SHA-256 in the new `images`
  table (DATA-9, migration `0018_images`); a replaced or removed image, and the cover of a deleted category, are
  deleted. Uploads are limited by the new `rateLimits.imageUploads` (120 per 15 minutes) and audited by image ID,
  type and size. Categories carry `cover` (`{ imageId, alt }` or null), and the public settings `maxImageBytes`.
  Strings in every language.
- **Images in questions** (#108): any question can have an image, set from **Image** on its card in the question
  workshop by whoever may change the question, with required alt text that describes it without giving the answer
  away; a new file replaces it, the alt text can change alone, and removing it or deleting the question deletes the
  image. Players see it under the question, sized for phones, in practice and the answer review (lazily there), and
  a question takes no answer until its image has loaded; the form's preview and the review queue show it too.
  Questions with an image are not drawn in ranked runs, where the download would count against the clock, and one
  that gets an image during a run is left out of it unless already shown; the Admin's ranked category counts leave
  them out. Until the question is approved, only its author
  and Moderators can load it, through the new `GET /api/member/images/{id}`; `GET /api/images/{id}` serves it once
  the question is approved (SEC-9). `PUT` and `DELETE /api/member/questions/{id}/image`; quiz questions and member
  questions carry `image` (`{ imageId, alt }` or null); migration `0019_question_images`.
  Uploads are checked as covers are, limited by `rateLimits.imageUploads` and audited by image ID, type, size and
  changed field names, never the alt text. Strings in every language.
- **Home page** (#109): `/` now opens on a home page with the featured category, the archive's numbers (approved
  questions, the categories that have some, and the writers credited with one), the top three of the ranked board
  while Ranked mode is on, and the five questions approved most recently (prompts only). The featured category is a
  different playable one each UTC day, unless a Moderator features one with **Feature on the home page** on the
  Categories page (`PUT /api/member/featured-category`, audited, `409 conflict` when another Moderator changed the featured category since the page was read; migration `0020_featured_category`). Everything
  comes from one public read, `GET /api/home`, so the page appears at once. Strings in every language.
- **Daily Challenge** (#110, `/?page=daily`): the same `daily.questionCount` questions (5) for everyone each UTC day,
  from the categories the Admin includes (**Daily Challenge categories** in the Settings tab,
  `GET`/`PUT /api/admin/daily/categories`), worked out from the date and a key in `app_secrets` (SEC-8) so drawing
  writes nothing. Visitors play with `POST /api/daily/check`, which stores nothing. A member's first answer
  (`POST /api/member/daily/answers`) starts their one attempt of the day, each answer is final, and finished days
  make a streak (current and best) shown on the challenge, the home page and My scores. The results show a
  spoiler-free 🟩🟥 grid to share, and each answer's explanation (#106). New settings `daily.enabled` (on) and
  `daily.questionCount`, the public setting `daily`, `daily` on `GET /api/home`, migration `0021_daily_challenge`, and
  the error codes `daily_closed`, `daily_day_over` and `daily_answered`. Audited by day and question position, never
  the answer. Strings in every language.
- **Ranked seasons and the Hall of Fame** (#111): the Admin plans seasons (name, start, end) under **Ranked seasons**
  in the Settings tab (`GET`/`POST /api/admin/ranked/seasons`, `PUT`/`DELETE /api/admin/ranked/seasons/{id}`). Seasons
  never overlap (`season_overlap`); a running season keeps its start, a finished one its times (`locked`), and only an
  upcoming one can be deleted (`409 season_started`). A ranked run counts towards the season in which it ends; runs
  that end between seasons make an off-season board that starts empty after each season. The ranked board and a
  member's rating, rank and runs are those of the season or off-season now (`season`, `periodStartsAt` and
  `periodEndsAt` on `GET /api/ranked/leaderboard`, `season` on `GET /api/member/ranked/me`). When a season ends, a
  background job keeps its final top `ranked.hallOfFameSize` (new setting, 3) members of the public board as the
  **Hall of Fame** below the board (`GET /api/ranked/hall-of-fame`); a member who later turns off **Show me
  publicly** leaves their place empty until they turn it on again. Migration `0022_ranked_seasons`, audited by season
  name and changed field names. Strings in every language.
- **Backups include the uploaded images** (#107): `uploads/<uuid>.<ext>` for every image the database uses, copied
  with the database snapshot while writes wait (BAK-2, BAK-9). A restore checks each one (in the archive, an
  accepted image by its contents, and the type, size and checksum the database records; `archive_rejected` with the
  new reason `invalid_upload`), drops images nothing uses, swaps the uploads directory with the database, checks that
  every image the restored data uses is there, and puts the old images back if the restore fails (BAK-3, BAK-4,
  BAK-10). The restore preview counts the images.

- `GET /api/settings/public` returns `iam: { signIn }`, the AGT sign-in flag of AGT Web Application Specification
  7.0.0 (IAM-1).
- An email address entered as the Traveller Name gets its own message, "Enter your Traveller Name, not an email
  address." (`400 validation_failed` with the field code `email_not_allowed`, spec IAM-5), in every language.

### Changed

- **The category list moved to `/?page=play`** (#109): `/` is the home page. **Browse every category** and the
  quiz's **Categories** and **Choose another** go to the list, and an unknown or empty `?category=` link falls back
  to it; `?category=` links work as before. Moderators' managed categories carry `featured`.
- A migration rebuilds the `question_reports` table for the new report reason, keeping every report (#102).
- A migration gives every question a type (multiple choice for every existing question) and rebuilds the
  `question_choices` table with a side and pair key, keeping every choice and its ID (#100).
- A practice check (`POST /api/quiz/check`) that names a choice the question does not have, or a choice twice, is
  refused with `400 validation_failed` on `answer.choiceIds` instead of counting as wrong, as saved results and ranked
  answers already were. All three now share one answer check (#100).

- **Spec:** the app follows AGT Web Application Specification **7.0.0** (tag `v7.0.0`). The spec now standardizes
  member accounts (§9.4) and AGT sign-in (§9.5), so they are no longer deviations.
- **AGT sign-in reads AGT IAM's answers by the 7.0.0 rules:**
  - a sign-in needs `verified` as well as `authenticated`;
  - `expiresIn` in the form `"86400s (24h)"` now limits the session to 24 hours (it was ignored before);
  - only the `error` field of an error answer is read;
  - an answer with an empty Traveller Name is refused (`502 iam_bad_gateway`);
  - `400 MISSING_APP_ID` means `iam.appId` is wrong, and now answers `503 iam_unavailable` with a server-log
    error instead of `400 validation_failed`.
- **Tiers:** `NONE` is no longer refused. AGT IAM never sends it; like any tier `iam.roleMap` does not list, it gets
  `iam.defaultRole`. `NOACCESS` and an empty tier are still refused.
- **Role map example:** `config.example.yaml` and the README map AGT IAM's real tiers:
  `{ WRITE: Editor, SUBADMIN1: Moderator, SUBADMIN2: Moderator, ADMIN: Moderator }`. Check your own `iam.roleMap`:
  tiers are matched exactly, so a map of role names like `{ Editor: Editor }` matches nothing.
- `POST /api/member/password` answers an AGT member with `409 managed_by_iam` instead of `403 forbidden`, as spec
  MEM-6 requires: their password belongs to their AGT account.
- **Show me on leaderboards** in the account menu is now **Show me publicly**, in every language, and its help says what
  becomes public: the display name on the ranked board, with the rating, runs and accuracy, while practice scores stay
  private. The API field keeps its name, `leaderboardOptIn` (#97).
- **Breaking:** `POST /api/member/questions/{id}/reports` answers `201 { report, notices }` and
  `PUT /api/member/preferences` answers `200 { preferences, notices }`, like every other create and replace route
  (API-2). Before, they answered the bare report and the bare preferences, deprecated since 2.2.0 (#63).

### Deprecated

- `agtSignIn` in `GET /api/settings/public`: read `iam.signIn` instead. It is removed in 4.0.0 (VER-10).

### Removed

- **Breaking:** the per-category **leaderboards** (#49), deprecated since 2.2.0: `GET /api/categories/{id}/leaderboard`,
  the `leaderboards.enabled` and `leaderboards.size` settings, the `leaderboards` public setting, the
  `leaderboards_closed` error, the **Leaderboard** button on a category and its `?category=<short name>&view=leaderboard`
  page (an old link opens the category). The ranked board replaces them (#66), and **Show me on leaderboards** now
  appears in the account menu only while Ranked mode is on (#96).
- **Breaking:** saving a result (`POST /api/member/results`) without `attemptToken` is refused with
  `400 validation_failed` (`attemptToken` `required`). Send the `attempt.token` of the quiz
  `GET /api/categories/{id}/quiz` drew; it has been deprecated since 2.1.0. The player UI has always sent it (#95).

### Fixed

- The answer feedback box no longer runs past a 300 px wide screen at twice the text size (UI-12, A11Y-6).
- A ranked run its member left partway no longer stays active for ever, out of the rating. Once the time of the
  question last shown and of every question after it has run out, the server finishes the run: the questions not
  answered score 0 and the run counts. A background job checks every minute, waiting for a backup and pausing during a
  restore (BAK-8) (#99).

### Security

- **Breaking:** practice answers are checked on the server. `GET /api/categories/{id}/quiz` no longer sends
  `correctChoiceIds`, which let anyone read every answer in the browser's network tab. **Lock answer** now waits for
  the check ("Checking your answer…", with a retry when it fails); a question withdrawn during the quiz counts neither
  right nor wrong (#98).
- An AGT IAM error answer's `message` and `travellerFound` are never read, logged or passed on; `travellerFound`
  would confirm that an account exists.

## [2.2.1] - 2026-12-01

### Fixed

- **Show me on leaderboards** is in the account menu whenever Ranked mode is on, not only while the per-category
  leaderboards are. Before, with leaderboards off, members could see the ranked board but had no way to appear on
  it. Its help text now names the ranked board too (#92).

## [2.2.0] - 2026-11-21

### Added

- **Leave this quiz?** Once an answer is locked in, leaving a quiz before its results, through the Categories
  button, the logo, a header link or the browser's Back, asks first: **Keep playing** or **Leave quiz**. Reloading
  or closing the tab gets the browser's own prompt (#67).
- **Answer shortcuts:** while a question is open, **A**–**F** or **1**–**6** picks the answer with that letter, or
  toggles it on a multi-answer question, and **Enter** locks it in as before. A hint under the question says so,
  except on touch screens (#68).
- **Share result** on the results screen: a summary such as "AGT Galactic Trivia – Biology: 3/3 (100%) – Atlas
  Archivist" with the category's link, in the reader's language, through the device's share sheet, the clipboard,
  or a field to copy by hand. Nothing is sent to the server (#71).
- **Find a category** above the category list narrows it as you type, by name, short name or description, ignoring
  case and accents, and says how many categories are shown (#74).
- **Your best** on each category a signed-in member has played: their best percentage and number of plays, on the
  category card and the length choice, updated after each saved result (#69).
- **Trends on My scores:** each category's card draws a small line of the member's latest 10 results, with the
  latest in words. `GET /api/member/stats` returns them as `recentPercents`, oldest first (#72).
- **Ranked mode** on the server, off by default (`ranked.enabled`, `ranked.questionsPerRun`,
  `ranked.secondsPerQuestion`, `ranked.ratingRuns`, `ranked.cooldownDays`, `ranked.boardSize`): timed runs drawn from
  the categories the Admin includes, shown one question at a time and graded on the server, which never says whether
  an answer was right; a rating from each member's latest runs and one public board. New routes under
  `/api/member/ranked/`, `GET /api/ranked/leaderboard`, `GET`/`PUT /api/admin/ranked/categories`, `ranked` in the
  public settings, and an additive migration (#66).
- **Ranked** in a member's header while Ranked mode is on (`/?page=ranked`): the rules and their rating, then a run
  one question at a time with a countdown, answer shortcuts and no feedback, and only the totals at the end
  (score, correct answers, average time, rating and its change). Leaving a run asks first; it can be continued
  later. `GET /api/member/ranked/me` also returns `questionsPerRun` and `secondsPerQuestion` (#66).
- The **Ranked board** (`/?page=board`), public while Ranked mode is on: members who chose to appear on leaderboards
  by rating, with newcomers listed as provisional, by display name only. **My scores** shows a member's own rating,
  rank, runs, accuracy and latest runs. The dashboard's **Settings** tab gets a **Ranked mode** group and **Ranked
  categories**, where the Admin leaves categories out of ranked runs (#66).
- **Search and category filters** on My questions and the Review queue: part of the question text and a category,
  kept by **Load more**, with **Clear filters** when nothing matches (#73).

### Changed

- On narrow screens (760 px and below) a member's page buttons (My scores, My questions, Review queue, Categories)
  move into one **Menu** button, which lists them with their names and carries the review count; the name and role
  get a line of their own, so the header's buttons stay on one row. The current page is marked in the header and
  the menu (#70).

### Deprecated

- The per-category **leaderboards** (#49): `GET /api/categories/{id}/leaderboard`, the `leaderboards.enabled` and
  `leaderboards.size` settings, the `leaderboards` public setting and the `leaderboards_closed` error still work, and
  3.0.0 removes them. The one ranked board replaces them (#66); **Show me on leaderboards** stays and decides who
  appears on it.
- `POST /api/member/questions/{id}/reports` answers `201` with the bare report, and `PUT /api/member/preferences`
  answers `200` with the bare preferences. Both still work as before, but 3.0.0 will answer
  `{ report, notices }` and `{ preferences, notices }`, like every other create and replace route (API-2, #63).

## [2.1.0] - 2026-11-20

### Added

- **Review your answers** on the results screen: every question of the quiz in the order played, with your answer, the
  correct one, and whether it was right. It works without signing in, and nothing is sent to the server (#44).
- `GET /api/categories/{id}/quiz` returns the quiz's signed `attempt`, and `POST /api/member/results` takes its token
  as `attemptToken` (error `attempt_invalid` when it does not fit). The key that signs attempts is generated at
  startup and kept in the database, so backups carry it (#45).
- **Report a problem** with a question: signed-in members report a question while they play it or from the answer
  review, with a reason and optional details. Moderators see the open reports under **Reported questions** on the
  Review queue page, counted in the header, and mark them resolved or dismiss them (#46).
- **Move questions** on the Categories page: Moderators move every question of a category, whatever its status, to
  another category in one step, from the category's card or from a refused delete, and can then delete it (#47).
- The **Members** tab shows each member's last sign-in, or "Never", and filters the members who have not signed in
  for 30, 90 or 365 days. A member sign-in now records the time, so like every other change it is refused during a
  restore (#48).
- **Leaderboards**, off by default (`leaderboards.enabled`, `leaderboards.size`): each category gets a public board of
  the members who turn on **Show me on leaderboards** in their account, by display name, ranked by their best quiz of
  at least `quiz.shortLength` questions, of any length, saved from a signed attempt (#49, #60).

### Changed

- A category offers only the quiz lengths that differ: with no more questions than a short quiz it offers only the
  full quiz, and with no more than a long quiz, the short and the full ones, instead of the same quiz up to three
  times (#43).

### Deprecated

- Saving a result (`POST /api/member/results`) without `attemptToken` still works as before but is deprecated; 3.0.0
  will refuse it. Send the `attempt.token` of the quiz `GET /api/categories/{id}/quiz` drew (#45).

### Fixed

- The admin dashboard's buttons with an icon and a label (Sign out, the log filters, export and clear, the import's
  and backup's preview, download, import and restore) showed the icon at full size against the text; it is now
  text-sized and spaced like the rest of the app (#39, #40).
- A quiz showed every question's answers in the order they were written, and the 1.x sheet often lists the correct
  answer first, so "A" was right far more often than chance. The answers are now shuffled each time a quiz is drawn
  (#41).
- A rounded percentage chose the rank, so 199 of 200 showed 100 % and earned Atlas Archivist, and 149 of 200 counted
  as 75 %. The rank now comes from the exact score, and a percentage (on the results screen and in **My scores**)
  shows 100 % only for a perfect score and 0 % only when no answer was right (#42).
- A member's saved score is now tied to the quiz the server drew. Every quiz comes with a signed attempt, and a
  result that carries it must answer exactly the questions drawn, for that category and length, within a day; each
  quiz is saved once, so **Try again** after a save whose answer was lost no longer saves it twice. Before, a result
  could answer only some questions, claim any length, or be saved again (#45).

## [2.0.0] - 2026-11-20

### Upgrade notes

- 2.0.0 replaces the static AWS Amplify app and its published Google Sheet with a self-hosted server. There is
  nothing to upgrade in place: install 2.0.0 as the README describes, then bring the sheet's categories and questions
  in on the dashboard's **Import** tab. The release
  notes below grow with each part of the rebuild (#6).
- Node.js 26 and npm 11.20 or newer within npm 11 are required.

### Added

- `config.yaml` for every non-secret setting, validated at startup: an unknown key or an invalid value stops the
  server with a message naming the key. `config.example.yaml` lists every key with its default (#10).
- Settings for the site title, the support link and the short and long quiz lengths (10 and 30 questions by
  default), which the admin dashboard will also be able to change; the configuration file always wins (#10).
- A SQLite database in the data directory, created and migrated automatically at startup. A database from a newer
  version stops the server instead of being changed (#10).
- `GET /api/health` now checks the database, `GET /api/settings/public` returns the public settings, and
  `GET /api/openapi.json` describes the API (OpenAPI 3.1). Every error has the same JSON body with a stable code
  (`docs/API.md`) (#10).
- First-run setup at `/admin`: with the one-time `AGT_TRIVIA_SETUP_PASSWORD` from `.env`, create the single Admin
  account. Setup cannot run again once the Admin exists; the server and the dashboard remind you to remove the
  variable (#11).
- Admin sign-in with a session cookie, sign-out, and a password change that signs out every other session.
  Sign-in, setup and the password change are rate limited (`session.*` and `rateLimits.*` in `config.yaml`) (#11).
- The admin dashboard with its **Settings** tab, where the Admin changes the site title and the quiz lengths
  (settings set in `config.yaml` are shown read-only), and its **Account** tab (#11).
- All ten AGT languages (English, French, German, Spanish, Brazilian Portuguese, Italian, Thai, Mandarin Chinese,
  Hindi and Japanese) and a text size from 1× to 2×, chosen in the dashboard's Settings dialog and remembered in this
  browser for both pages. Error messages are shown in the chosen language (#11).
- The server log and the audit log, kept in their own file (`storage.logDatabaseFile`) and never in backups, with
  **Server log** and **Audit log** tabs to filter, search and export them (JSON Lines or CSV) and to clear the server
  log. Addresses are stored only as pseudonymous hashes; retention is set with the `logs.*` settings (#12).
- A time-zone choice (the device's, or a fixed UTC offset) in the Settings dialog, for the times the dashboard shows
  (#12).
- **Backup & restore** tab: download a backup (a ZIP with the database, `config.yaml` and a manifest with checksums;
  never `.env`, sessions or the logs), preview an uploaded backup without changing anything, and restore it. A
  restore saves the current data as a pre-restore backup first, puts it back if anything fails, and signs everyone
  out; `config.yaml` is never restored, but its differences are shown. Limits for uploads are the `backup.*`
  settings; pre-restore backups go to `storage.backupsDir` (#13).
- While a restore runs, the API answers `503` with `Retry-After` and both pages show a maintenance notice and retry;
  `GET /api/health` reports `maintenance`. Changes made while a backup is taken wait for it (#13).

- Installation with Docker Compose (an image that runs as a non-root user on a read-only file system, published on
  `127.0.0.1:8082` only) or as a systemd service on Ubuntu/Debian, with an example Caddy configuration for HTTPS.
  The README covers installing a release, TLS and reverse proxies, upgrading and rolling back (#14).

- Quiz categories and questions in the database, replacing the Google Sheet's two tables. A question has 2 to 4
  answers, at least one correct; more than one correct answer makes it a multi-answer question, and answers may now
  contain commas. Only approved questions are public. Categories no longer have a theme (#15).
- `GET /api/categories` lists the categories with their number of approved questions, and
  `GET /api/categories/{id}/quiz?length=short|long|all` draws a random quiz from them (#15).
- Backup previews and restore reports count categories and questions (#15).
- The game, rebuilt on the new server: choose a category, a short, long or full quiz, answer single- and
  multi-answer questions with feedback after each one, and see your score, percentage and rank. Links like
  `/?category=space` open a category directly, ignoring case (#16).
- **Member accounts** with the roles Player, Editor and Moderator, created by the Admin in the new **Members** tab
  (no self-registration). Members sign in with the **Sign in** button in the game's header, and the **Account**
  button shows their account, changes their password and signs them out. A role change, deactivation, password
  reset or deletion signs the member out everywhere; member sessions are never backed up (#17).
- **AGT sign-in**: members can sign in with their AGT account through AGT IAM, off by default. The first sign-in
  creates the member; every sign-in sets the role from the AGT IAM tier (`iam.roleMap`, Player by default). Set
  `iam.baseUrl`, `iam.appId` and `AGT_TRIVIA_IAM_API_KEY`, then turn it on in the Settings tab (#18).
- A **Settings** button in the header for the language and the text size, shared with the admin dashboard, and a
  footer with the Alliance links and the support link (#16).
- **Writing and reviewing questions**: Editors write questions in **My questions** (`/?page=questions`) with a live
  preview and the writing guidelines, save them as drafts and submit them; Moderators approve them into the quiz or
  reject them with a note in the **Review queue** (`/?page=review`, with a count in the header), and can change,
  unpublish and delete any question. A changed rejected question is a draft again; approved questions are locked for
  Editors. Two people changing the same question never overwrite each other: the second one is asked to reload (#19).
- **Category management**: Moderators create, edit and delete categories on the **Categories** page
  (`/?page=categories`), which lists them in display order with their questions counted by status. Changing a short
  name warns that old links break; a category with questions cannot be deleted until they are moved or deleted (#20).
- **Score history**: a signed-in member's finished quiz is saved to their history automatically, graded by the
  server. **My scores** (`/?page=scores`) shows their plays, best and average percentage per category and their
  results, newest first; only they can see it, and **Clear history** deletes it. The Settings dialog now also sets
  the time zone for these dates (#21).
- **Import** tab in the admin dashboard: upload the 1.x Google Sheet's `validCategories` and `pendingQuestions` tabs
  as CSV, preview what would be added and every row that needs fixing (with its file, row and column), and import it
  all in one go. Existing categories and questions are skipped, so importing again adds nothing; the files are never
  kept. The README shows how to download the tabs from Google Sheets (#22).

### Changed

- The app is rebuilt on the AGT Web Application Specification v6.0.1 stack: a Fastify 5 server with a React 19 +
  Vite 8 client, in TypeScript, with a separate admin page at `/admin` (#9).
- The game is fully keyboard-accessible and announces its feedback to screen readers; whether an answer was right
  is shown with an icon and words, not only colour. The former starfield, "Network online" signal and themes are
  gone (#16).
- The page uses the AGT look: the official AGT logo, the NMS Futura font and the AGT base stylesheet, bundled and
  served by the app itself (#9).

### Removed

- The AWS Amplify build (`amplify.yml`), the build-time `VITE_*` settings and the bundled example CSV files (#9).

### Security

- Pages may load images only from the app itself: the Content-Security-Policy's `img-src` is `'self'` (#10).
- An uploaded backup is checked completely before anything changes: only the expected files, safe paths, size and
  entry limits before unpacking, checksums, database integrity, no triggers or views, and a valid Admin password
  hash. If a restore fails and even putting the old data back fails, the app stays in maintenance and refuses to
  start until the data is restored (#13).

## [1.0.0] - 2026-08-04

### Added

- The static trivia app: categories with priorities and short codes, `?category=` links, short, long and full
  quizzes, single- and multi-answer questions, scores and ranks, read from a published Google Sheet.
