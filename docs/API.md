# AGT Galactic Trivia API

The server's REST API lives under `/api/`. The complete, generated description is the OpenAPI 3.1 document at
`GET /api/openapi.json` (API-11); this guide explains the conventions it follows. It covers the whole rebuild (#6).

## Requests and responses

- JSON in and out (`application/json`), camelCase property names (API-4). Request bodies are at most 2 MiB.
- Requests are checked against the route's schema: a missing or wrong-typed property, or one the route does not
  declare, is rejected (API-10). Nothing is silently dropped or converted.
- IDs are lowercase UUIDv4 strings (API-5); a malformed ID answers `404`.
- Times are ISO 8601 UTC strings ending in `Z` (API-7).
- No CORS headers are ever sent (API-9): the API serves only the app's own pages.

## Authentication

- **Public routes** need nothing.
- **The Admin** signs in with `POST /api/admin/login`, which sets the `agt_trivia_session` cookie (`HttpOnly`,
  `SameSite=Strict`, and `Secure` over HTTPS, `session.secureCookie`). Every `/api/admin/*` route except login needs
  it (`401 unauthorized` otherwise). No bearer token is accepted.
- **Members** (players, editors and moderators, #17) sign in with `POST /api/member/login`, which sets the
  `agt_trivia_member_session` cookie, with the same attributes. Every `/api/member/*` route except login needs it.
  **The two cookies never stand in for each other:** an Admin route ignores the member cookie and a member route
  ignores the Admin's, so a Moderator is never the Admin and the Admin is never a member.
- **CSRF:** every state-changing request to `/api/setup`, `/api/admin/*` and `/api/member/*`, sign-in and sign-out
  included, and every `POST /api/quiz/check`, must carry the header `x-agt-request: 1` (`403 csrf` otherwise). The
  browser client adds it.
- **Rate limits:** first-run setup, Admin and member sign-in and both password changes allow `rateLimits.*` requests
  per client address (10 per 15 minutes by default, each route counted separately); then `429 rate_limited`.
  `POST /api/quiz/check` allows `rateLimits.quizChecks` (600 per 15 minutes by default).
- **Roles:** a Player plays and keeps a score history; an Editor also writes questions; a Moderator also reviews
  them and manages categories. A member route the role does not allow answers `403 forbidden`.

## Question authoring (#19)

Editors write questions and submit them for review; Moderators approve or reject them. Who may do what:

| Action | Editor (own questions only) | Moderator (any question) |
| --- | --- | --- |
| Read, list | Their own | Every question |
| Create | As a draft | As a draft |
| Replace, delete | Draft, pending or rejected | Any status; an approved question stays approved |
| Submit | Draft or rejected | Draft or rejected |
| Approve, reject | — | Pending (their own included) |
| Unpublish | — | Approved |

- A Player gets `403 forbidden` on every question route; an Editor gets `404 not_found` for another member's
  question and `403 forbidden` for changing their own approved one.
- **Optimistic concurrency:** every change carries the `version` that was read (in the body, or `?version=` for a
  delete), and the version goes up by one with each change. A different version, or a status the action does not
  start from, answers `409 conflict` and changes nothing: reload and try again.
- **Credit:** `authorCredit` (1 to 64 characters, or empty or `null` for none) is the "Submitted by" players see.
  Left out, a new question is credited to the author's display name and a changed one keeps its credit. Only
  Moderators may change it; an Editor who sends a different credit gets `400 validation_failed` with the field
  error `authorCredit` `not_allowed`.
- **Notices** (API-2, never errors): `prompt` `too_many_words` for a question of more than 15 words, `prompt`
  `duplicate` when another question of the same category has the same text, ignoring case, and `explanation`
  `recommended` for a question without an explanation (#106).
- **Explanation** (#106): `explanation` is Markdown of up to 1000 characters, stored as written less trailing whitespace,
  which is not counted either (SEC-12; only spaces count as none), and `sourceUrl` an `http:` or `https:` URL of up to 500 characters, trimmed
  (`sourceUrl` `invalid_url` otherwise, SEC-13). Both are optional; left out of a `PUT`, they are cleared. Players get
  them only from `POST /api/quiz/check`, once their answer is checked; never in the quiz draw or a ranked run.
- The audit log records each change with the question ID, its status and the names of the changed fields, never the
  question's text or the review note (LOG-14).

## Member preferences (#49)

Members choose with `PUT /api/member/preferences` (`{ leaderboardOptIn }`, off by default; **Show me publicly** in the
account menu, #97) whether they appear, by display name only, on the ranked board (see Ranked mode); turning it off takes them off it at once. The per-category
leaderboards (`GET /api/categories/{id}/leaderboard`, the `leaderboards.*` settings, the `leaderboards` public setting
and `403 leaderboards_closed`), deprecated since 2.2.0, were removed in 3.0.0 (#96).

## Ranked mode (#66)

While `ranked.enabled` is on (`403 ranked_closed` otherwise), any member plays **ranked runs**. The server owns a
run: `POST /api/member/ranked/runs` draws `ranked.questionsPerRun` approved questions from the categories the Admin
includes (`categories.ranked`, on for every category until the Admin leaves it out), one at a time from each in a
random order, leaving out those the member was shown within `ranked.cooldownDays` (`409 ranked_unavailable` with
`reason` `too_few_questions` or `cooldown`). A member has one active run; starting another forfeits it.

`POST …/next` shows the current question with its `limitMs` and `deadline` (#105: the question's limit from when the
server first showed it, which is `ranked.secondsPerQuestion` times its type's factor: 1× for multiple choice and
True/False, 1.5× for Numeric, 2× for Short answer, Fill in the blank, Ordering and Matching; the limit is stored when
the question is shown, and asking again shows it again with the same deadline). `POST …/answers` takes the first answer to the
question being shown (`409 question_not_current` for any other). An answer more than 2 seconds after the deadline is
`late` and scores nothing; unanswered questions expire. A run whose time has run out (from the question last shown,
or from the start, every remaining question's own limit plus the 2 seconds) is finished by the
server: a background job closes it within a minute, and `POST …/next` answers it with `question: null` and the
totals (#99). **No response says whether an answer was right or what the
correct one is**, and `totals` appear only once the run has ended. A question unapproved or deleted during the run is
left out of its score.

A correct answer scores 100 points plus a speed bonus of up to 50, falling to 0 at the deadline; each correct answer
in a row after the first adds 10, up to 50. A member's **rating** is the mean score of their latest
`ranked.ratingRuns` ended runs, forfeited ones included. `GET /api/ranked/leaderboard` ranks the active members who
turned on **Show me publicly** (`leaderboardOptIn`) by rating, then accuracy, then who reached it first; members with fewer than 3
ended runs are listed as `provisional`. Display names only (API-3).

### Seasons and the Hall of Fame (#111)

The Admin plans **seasons** with `/api/admin/ranked/seasons`: `{ name, startsAt, endsAt }`, times in ISO 8601 with
any offset, stored as UTC (DATA-7). A season runs from `startsAt` (included) to `endsAt` (excluded); seasons never
overlap (`season_overlap` with `{ name }` of the other season), and `endsAt` must be after `startsAt`
(`not_after_start`). A new season, or an upcoming season's new start, can't be in the past (`in_the_past`). Once a
season has started its `startsAt` is `locked`, and its end can move only to a time not yet passed; once it has
finished, only its name changes (`endsAt` `locked`). Only an upcoming season can be deleted (`409 season_started`).
Each change is at the season's `version` (`409 conflict` otherwise).

A ranked run counts towards the season in which it **ended** (`finishedAt`), or towards the off-season, which runs from
the end of the latest season to the start of the next and starts empty after each season. `GET
/api/ranked/leaderboard`, a member's `GET /api/member/ranked/me` (rating, runs, rank, history) and the totals of a run
are worked out over that period alone. Within a minute of a season's end, a background job keeps the season's final
public board (members who turned on **Show me publicly**, with at least 3 runs) as its Hall of Fame: the top
`ranked.hallOfFameSize` places (3 by default, the value then in force), once. `GET /api/ranked/hall-of-fame` shows
each finished season, latest first, with the places of members who still appear publicly: a member who turns off
**Show me publicly** leaves their place empty (the others keep theirs) until they turn it on again; a deleted
member's place is gone.

## Daily Challenge (#110)

While `daily.enabled` is on (`403 daily_closed` otherwise), everyone gets the same `daily.questionCount` questions
each UTC day. They are worked out, not stored: each approved question of the categories the Admin includes
(`categories.daily`, on for every category until the Admin leaves it out) gets a score from an HMAC of the day and its
ID under a key in `app_secrets` (SEC-8), and the lowest scores are taken in turn from each category. Drawing writes
nothing, and nobody can tell a later day's questions in advance. `GET /api/daily` returns them without their answers.

Visitors check each answer with `POST /api/daily/check` (`{ day, questionId, answer }`), which stores nothing. A
member answers with `POST /api/member/daily/answers` instead: the first answer of the day starts their **one
attempt**, which keeps that day's questions, and the first answer to each question is final (`409 daily_answered`).
Both refuse a `day` that is not today (`409 daily_day_over`, with the current `day`), so a challenge left open past
midnight UTC ends. A question unapproved or deleted on the day, before the member answers it, is left out of their
attempt in that same write, and stays left out if it is approved again; an attempt is finished once no question
waits, and that is stored, so changes to a question on a later day never change a past day or a streak. A finished
attempt counts towards the member's **streak**: the days in a row they finished it, up to today, or up to yesterday while
today's is still open. Neither response records nor returns the answer given beyond its check.

## Question reports (#46)

Any signed-in member can report a problem with an **approved** question (any other status, or an unknown ID, answers
`404`, as if it did not exist): a `reason` (`wrong_answer`, `unclear`, `typo`, `outdated`, `answer_should_count` or
`other`) and a `note` of at most 500 characters, which `other` needs (`reason` `required` or `not_allowed`, `note`
`required` or `too_long`). `answer_should_count`, "My answer should have counted" (#102), is only for a Short answer or
Fill in the blank question (`reason` `not_allowed` otherwise) and takes the `answer` the member typed, trimmed, 1 to
200 characters (`answer` `required` or `too_long`); any other reason takes no `answer` (`answer` `not_allowed`). The
report is the only place a typed answer is kept: results and ranked runs store only whether it was right.
A member has at most one open report per question (`409 report_exists`). Reports are never anonymous, so they need
no ALTCHA (ALT-1).

Only Moderators list reports (oldest first, `status` `open` by default) and close them: `resolve` or `dismiss` an
open report at the `version` that was read, with an optional `resolutionNote` (`409 conflict` when it changed or is
no longer open). The reporting member is not told. A report is deleted with its question; deleting a member keeps
their reports without their ID or name. The audit log records a report with its question and reason and whether a
note and an answer were given, never the notes or the answer (LOG-14).

## Category management (#20)

Moderators manage categories; every other member gets `403 forbidden`. Short names (1 to 16 letters, digits and
`-`) and names (1 to 100 characters) are unique ignoring case: a clash is a `validation_failed` field error with the
code `duplicate`. Descriptions have 1 to 300 characters and priorities are whole numbers from 0 to 100. A replace or
delete carries the `version` that was read (`409 conflict` otherwise). A category with questions of any status cannot
be deleted (`409 category_not_empty`, with `params.count`), so no question is ever left without a category: move the
questions (all at once, below, or one by one with `PUT /api/member/questions/{id}`) or delete them first. A new short
name breaks old `?category=` links.

`POST /api/member/categories/{id}/move-questions` (#47) moves every question of a category, whatever its status, to
`targetCategoryId`, at the category's `version` (`409 conflict` otherwise), so it can be deleted. The target must be
another existing category (`targetCategoryId` `required` or `not_allowed`). Each moved question gets a new `version`,
so someone editing it is asked to reload; members' saved results keep the old category. Moved questions whose text a
question of the target already has are counted in a `targetCategoryId` `duplicate` notice (`params.count`).

## Question types (#100)

Every question has a `type`, and members may write every type: multiple choice (`choice`), True/False
(`true_false`), Numeric (`numeric`, #101), Short answer (`short_answer`), Fill in the blank (`fill_blank`, #102),
Ordering (`ordering`, #103) and Matching (`matching`, #104). A type added later is refused with
`400 validation_failed` and the field error `type` `not_allowed` until the release that brings its form and play
screen. A question carries only the fields of its type, and a field of another type is `not_allowed`. Grading is all or nothing, on the server, for every type.

| Type | Author's fields | What players see | Player's answer | Right when |
| --- | --- | --- | --- | --- |
| `choice` | `choices`: 2 to 4 `{ text, isCorrect }`, one or more correct | `choices` shuffled; `multiAnswer` | `choiceIds` | exactly the correct choices |
| `true_false` | `isTrue` | `choices`: True, then False | `choiceIds` (one) | the right one |
| `numeric` | `numeric: { answer, tolerance, unit }` (each number at most 10¹² in absolute value, `tolerance` ≥ 0, `unit` up to 20 characters or empty) | no choices; `unit` | `number` | within `tolerance` of `answer` |
| `short_answer` | `acceptedAnswers`: 1 to 10 texts | no choices | `text` (up to 200 characters) | it matches an accepted answer by the matching rules below |
| `fill_blank` | `acceptedAnswers`, and a prompt with exactly one blank, `___` (three or more underscores; `prompt` `invalid_format` otherwise) | no choices | `text` | as `short_answer` |
| `ordering` | `items`: 3 to 6 texts in the right order | `choices`: the items shuffled, never already in order | `order`: every item ID once | every item in place |
| `matching` | `pairs`: 3 to 6 `{ left, right }` | `choices` (left) and `matches` (right), each side shuffled | `pairs`: `[{ leftId, rightId }]` | every pair right |

Texts are trimmed and unique within their list, ignoring case (`<field>.N` `duplicate`); a Matching pair's errors
name `pairs.N.left` or `pairs.N.right`. A player's answer naming a choice, item or pair the question does not have,
or one twice, is `400 validation_failed` on that answer field; a missing answer counts as wrong, except in a ranked run,
where every answer is required. The check of an answer (#98) returns the correct answer in the fields of its type:
`correctChoiceIds`, `correctNumber` and `tolerance`, `acceptedAnswers`, `correctOrder` (item IDs) or `correctPairs`;
the others are empty or `null`.

**Matching typed answers (#102).** A Short answer or Fill in the blank answer counts when it matches one of the
accepted answers (`src/lib/answerMatching.ts`, shared with the question form's *Try an answer*):

- case, accents, apostrophe styles (`Vy'keen`, `Vy’keen`, `Vykeen`), punctuation and extra spaces are ignored, and so
  is a leading `the`, `a` or `an`;
- numbers count written as digits or English words (`twenty-one` is `21`, `1,000` is `1000`);
- one typo (a letter added, left out or changed, or two neighbours swapped) is allowed from 6 letters in the accepted
  answer, two from 10; never when either answer has a number in it, and never below 6 letters, so `Gek` never matches
  `Geek`.

Accepted answers that compare the same are duplicates (`acceptedAnswers.N` `duplicate`), and one without a letter or
digit is `acceptedAnswers.N` `invalid_format`.

## Score history (#21)

Every member, whatever their role, keeps their own results, and only they can read or clear them: the routes act on
the signed-in member and take no member ID. `POST /api/member/results` carries each answer in the field of its question's type
(see *Question types*), never a score. The server grades them against the category's approved questions as they are now:

- Each question may be answered once (`answers.N` `duplicate`), each choice, item or pair given once, and every one must
  be the question's, in the field of its type (`answers.N` `not_allowed` or `duplicate`). An empty answer counts as wrong; a multi-answer question counts only with
  exactly its correct choices.
- A question approved in another category is refused (`answers.N` `not_allowed`). A question that is no longer
  approved, or no longer exists, is left out of the score and listed in `skippedQuestionIds`; when nothing is left,
  the answer is `409 conflict` and nothing is saved.
- There are 1 to as many answers as the category has approved questions (`answers` `too_few` or `too_many`); an
  unknown category answers `404`.
- `attemptToken` (#45, required since 3.0.0; `400 validation_failed` with `attemptToken` `required` without it) is the `attempt.token` of the quiz `GET /api/categories/{id}/quiz` drew: an HMAC the server
  signs with a generated key (`app_secrets`, SEC-8) over the attempt ID, the category, the length, the drawn questions
  in order and an expiry a day later. Drawing a quiz stores nothing. The result's `categoryId`,
  `length` and question IDs, in the order drawn, must match it (`400 attempt_invalid`, `params.reason` `invalid`,
  `expired` or `mismatch`). An attempt is saved once: sending it again answers `200` with the saved result (and no
  `skippedQuestionIds`), and another member sending it gets `409 conflict`.

The audit log records a saved result with its category, length, score and total, never the answers (LOG-14).

## The sheet import (#22)

`POST /api/admin/import` reads the 1.x Google Sheet's `validCategories` and `pendingQuestions` tabs, downloaded as
CSV; the server never fetches the sheet (SEC-14). Each file is at most 1 MiB (`413 file_too_large`), sent as
`text/csv`, `text/plain` or `application/vnd.ms-excel`, and must be UTF-8 text without NUL bytes (`400
validation_failed` with the file as `field`, `invalid_format` or `not_allowed`). The files are parsed in memory and
discarded (the SEC-9 deviation in `AGENTS.md`).

Every bad row is a `FieldError` whose `field` is the file (`categories` or `questions`) and whose `params` are the
sheet `row` (the header is row 1), the `column`, and for an unknown category or correct answer the `value`. A preview
returns them in `problems` and changes nothing; an import with any refuses the whole import. Categories are matched
by name and questions by category and text (ignoring case); what already exists is skipped (`skip`), so importing
twice adds nothing. The audit log records the action, the files and the counts, never the rows (LOG-14).

## Routes

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` when the server and its database answer (SRV-11) |
| `GET /api/settings/public` | The settings the player UI needs: `siteTitle`, `supportUrl`, `quizShortLength`, `quizLongLength`, `iam` (`{ signIn }`: AGT sign-in is on and configured, spec IAM-1), `agtSignIn` (the same value; **deprecated** since 3.0.0, removed in 4.0.0: read `iam.signIn`) `ranked` (`ranked.enabled`, #66), `daily` (`daily.enabled`, #110) and `maxImageBytes` (`uploads.maxImageBytes`, #107) (CFG-10). `leaderboards` was removed in 3.0.0 (#96) |
| `GET /api/home` | The home page (#109): `{ featured, community, recentQuestions, rankedBoard, daily }`. `featured` is `{ category, chosen }` (`category` as in `GET /api/categories`; `chosen` when a Moderator featured it, otherwise the day's category, a different playable one each UTC day) or null when no category has approved questions; `community` is `{ questionCount, categoryCount, writerCount }` (approved questions, the categories with any, and the members and credited authors who wrote one); `recentQuestions` the latest 5 approved, newest first, `[{ id, type, prompt, authorCredit, approvedAt, category: { shortName, name } }]`, prompts only; `rankedBoard` the top 3 entries of `GET /api/ranked/leaderboard` while Ranked mode is on, else null; `daily` is `{ day, questionCount }` while the Daily Challenge is on (#110), else null. Writes nothing |
| `GET /api/categories` | Every category, `[{ id, shortName, name, description, priority, questionCount, cover }]`, lower `priority` first, then by name; `questionCount` counts approved questions; `cover` is `{ imageId, alt }` or null (#107). A plain array (API-8) |
| `GET /api/images/{id}` | An uploaded image anyone may see: a category's cover (#107) or the image of an approved question (#108): the file with its detected `Content-Type`, `Content-Disposition: inline` and `X-Content-Type-Options: nosniff` (SEC-9); its `ETag` is its SHA-256, and a matching `If-None-Match` answers `304`. Any other ID answers `404 not_found` |
| `GET /api/categories/{id}/quiz?length=short\|long\|all` | A random quiz: `{ category, length, questions, attempt }`, with `quiz.shortLength`, `quiz.longLength` or all approved questions (fewer when the category has fewer). Each question is `{ id, type, prompt, choices: [{ id, text }], matches: [{ id, text }], unit, multiAnswer, image, authorCredit }` (`image` is `{ imageId, alt }` or null, #108) (see *Question types*), choices shuffled anew for every quiz (each keeps its ID); `multiAnswer` is true when more than one choice is correct. Since 3.0.0 there is no answer key (`correctChoiceIds` was removed, #98): check each answer with `POST /api/quiz/check`. `attempt` is `{ id, token, expiresAt }`, the signed attempt the check and a member's result take (#45). An unknown or malformed `id` answers `404 not_found` |
| `POST /api/quiz/check` | `{ attemptToken, questionId, answer }`: checks one answer of a drawn quiz (#98), for visitors and members alike; `200 { questionId, correct, correctChoiceIds, correctOrder, correctPairs, correctNumber, tolerance, acceptedAnswers, explanation, sourceUrl }` (`explanation` and `sourceUrl`, #106, empty for none). The answer goes in the field of the question's type (see *Question types*); a missing or empty one counts as wrong, while another type's field or a choice the question does not have (or gives twice) is `400 validation_failed` on `answer.<field>`. Needs the CSRF header, writes nothing (so no ALTCHA, ALT-1), and is limited by `rateLimits.quizChecks`. `400 attempt_invalid` (`params.reason` `invalid` or `expired`) for a token this server did not sign or one older than a day; `404 not_found` for a question that is not an approved question of the attempt's category (unapproved, moved or deleted since the draw: the player UI counts it as withdrawn) |
| `GET /api/setup/status` | `{ adminExists, setupPasswordConfigured }` (AUTH-5) |
| `POST /api/setup` | `{ setupPassword, username, password }`: creates the Admin with `AGT_TRIVIA_SETUP_PASSWORD` and signs it in; `201 { username }` |
| `POST /api/admin/login` | `{ username, password }`: signs the Admin in; `200 { username }` |
| `POST /api/admin/logout` | Ends the session; `204` |
| `GET /api/admin/session` | `{ username, version, setupPasswordStillSet }` |
| `POST /api/admin/password` | `{ currentPassword, password }`: changes the password, ends every other session; `200 { username }` |
| `POST /api/member/login` | `{ username, password }`: signs a member in (the username ignoring case) and records the time (#48), so it is a data write: `503 maintenance` during a restore; `200` the member: `{ id, username, displayName, role, authSource }` |
| `POST /api/member/iam/login` | `{ travellerName, password }`: signs a member in with their AGT account through AGT IAM (#18); the first sign-in creates the member, every sign-in sets the role from the AGT tier, matched exactly (spec IAM-7). The password goes only to AGT IAM; `200` the member. An email address instead of a Traveller Name answers `400 validation_failed` with the field code `email_not_allowed` on `travellerName` |
| `POST /api/member/logout` | Ends the member session; `204` |
| `GET /api/member/session` | The signed-in member |
| `POST /api/member/password` | `{ currentPassword, password }`: changes a local member's password, ends their other sessions; `200` the member. An AGT member gets `409 managed_by_iam` (spec MEM-6) |
| `GET /api/member/questions` | Questions, newest first: `{ items, nextCursor }` (API-8; `limit`, `cursor`, `status`, `categoryId`, `q` to search the text, `mine=true`). Editors see only their own; Moderators every question. Each is `{ id, categoryId, prompt, status, type, choices: [{ id, text, isCorrect }], isTrue, numeric, acceptedAnswers, items, pairs, explanation, sourceUrl, image, authorCredit, reviewNote, createdBy, createdByName, approvedAt, version, createdAt, updatedAt }` (#19) |
| `GET /api/member/preferences`, `PUT /api/member/preferences` | The member's own `{ leaderboardOptIn }` (#49); any member, for themselves. `GET` answers the preferences, `PUT` answers `{ preferences, notices }` (API-2; the bare preferences before 3.0.0, #63) |
| `GET /api/member/question-counts` | `{ mine: { draft, pending, approved, rejected }, reviewQueue, openReports }`: the member's own questions by status, and for Moderators the number of pending questions and of open question reports (#46; both `null` for Editors) |
| `GET /api/member/questions/{id}` | One question. A question an Editor did not write answers `404` |
| `POST /api/member/questions` | `{ categoryId, prompt, type?, choices: [{ text, isCorrect }], explanation?, sourceUrl?, authorCredit? }` and the other fields of its type (*Question types*; `type` defaults to `choice`): a new draft; `201 { question, notices }` |
| `PUT /api/member/questions/{id}` | The same fields and `version`: replaces the question; a rejected one becomes a draft; `200 { question, notices }` |
| `DELETE /api/member/questions/{id}?version=` | Deletes the question, its answers and its image; `204` |
| `PUT /api/member/questions/{id}/image` | `multipart/form-data` with `version`, `alt` (1 to 300 characters) and, to set or replace the image, the `image` file (#108; whoever may change the question, `rateLimits.imageUploads`): checked as covers are (`415 image_rejected`, `413 file_too_large`). Without `image`, only the alt text changes (`image` `required` when there is none). A replaced image is deleted; like any change, a rejected question becomes a draft. `200` the question |
| `DELETE /api/member/questions/{id}/image?version=` | Removes the question's image and deletes it (#108); `200` the question |
| `GET /api/member/images/{id}` | An image `GET /api/images/{id}` serves, or the image of a question the member may read (their own; any for Moderators), served the same way (#108, SEC-9). The image of a question that is not approved is served only here; any other ID answers `404 not_found` |
| `POST /api/member/questions/{id}/submit` | `{ version }`: draft or rejected → pending; `200` the question |
| `POST /api/member/questions/{id}/approve` | `{ version }`: pending → approved, in the public quiz (Moderators); `200` the question |
| `POST /api/member/questions/{id}/reject` | `{ version, reviewNote }`: pending → rejected, with a required note for the author (Moderators); `200` the question |
| `POST /api/member/questions/{id}/reports` | `{ reason, note, answer? }` (`answer` only with `answer_should_count`, #102): reports a problem with an approved question (any member, #46); `201 { report, notices }` (API-2; the bare report before 3.0.0, #63) |
| `GET /api/member/reports` | Question reports, oldest first, as a work queue (an API-8 deviation, #63): `{ items, nextCursor }` ( `status`, `limit`, `cursor`), Moderators only. Each is `{ id, questionId, questionPrompt, questionStatus, categoryId, categoryName, reason, note, answer, status, reportedBy, reportedByName, resolvedByName, resolvedAt, resolutionNote, version, createdAt, updatedAt }` |
| `POST /api/member/reports/{id}/resolve`, `POST /api/member/reports/{id}/dismiss` | `{ version, resolutionNote }`: closes an open report as `resolved` or `dismissed` (Moderators); `200` the report |
| `POST /api/member/questions/{id}/unpublish` | `{ version }`: approved → draft (Moderators); `200` the question |
| `GET /api/member/categories` | Every category in display order, `[{ id, shortName, name, description, priority, questionCounts: { draft, pending, approved, rejected }, cover, featured, version, createdAt, updatedAt }]` (Moderators, #20; `featured`, #109). A plain array (API-8) |
| `POST /api/member/categories` | `{ shortName, name, description, priority }`: creates a category; `201 { category, notices }` |
| `PUT /api/member/categories/{id}` | The same fields and `version`: replaces the category; `200 { category, notices }` |
| `POST /api/member/categories/{id}/move-questions` | `{ targetCategoryId, version }`: moves every question of the category to another one (Moderators, #47); `200 { source, target, moved, notices }` |
| `DELETE /api/member/categories/{id}?version=` | Deletes a category without questions (`409 category_not_empty` otherwise), and its cover image; `204` |
| `PUT /api/member/categories/{id}/cover` | `multipart/form-data` with `version`, `alt` (1 to 300 characters) and, to set or replace the image, the `image` file (#107, Moderators, `rateLimits.imageUploads`): a PNG, JPEG, WebP or GIF by its magic bytes, never SVG (`415 image_rejected`, also when the declared type or extension names another type), at most `uploads.maxImageBytes` (`413 file_too_large`). Without `image`, only the alt text of the current cover changes (`image` `required` when there is none). A replaced image is deleted; `200 { category, notices }` |
| `PUT /api/member/featured-category` | `{ categoryId, expectedCategoryId }`: features a category on the home page, or none with `null`, which brings back the daily rotation (Moderators, #109). `expectedCategoryId` is the category the Moderator saw featured (null for none); when another Moderator changed it since, nothing changes and the answer is `409 conflict`. At most one category is featured; a category without approved questions can be chosen and is skipped until it has some. Categories keep their `version`. An unknown or malformed ID answers `404 not_found`; `200 { categoryId }` |
| `DELETE /api/member/categories/{id}/cover?version=` | Removes the cover and deletes its image (Moderators, #107); `200 { category, notices }` |
| `POST /api/member/results` | `{ categoryId, length, attemptToken, answers: [{ questionId, choiceIds }] }`: grades a finished quiz and saves it in the member's history (#21); `201 { result, skippedQuestionIds, notices }`, or `200` with the saved result when the attempt was already saved (#45; `attemptToken` is required since 3.0.0). A result is `{ id, categoryId, categoryName, length, score, total, percent, finishedAt }`; `percent` is rounded, but 100 only for a perfect score and 0 only for none right |
| `GET /api/member/results` | The member's own results, newest first: `{ items, nextCursor }` (API-8; `limit`, `cursor`, `categoryId`) |
| `DELETE /api/member/results` | Clears the member's own history; `204` |
| `GET /api/member/stats` | Per category that still exists: `[{ categoryId, categoryName, plays, bestPercent, averagePercent, lastPlayedAt, recentPercents }]`, the most recently played first; percentages are rounded like `percent`; `recentPercents` holds the latest 10 results' percentages, oldest first (#72) |
| `POST /api/member/ranked/runs` | Starts a ranked run, forfeiting the member's open one (#66); `201 { run, notices }` |
| `POST /api/member/ranked/runs/{id}/next` | Shows the current question and records when; `200 { run, question }` with `question` `{ position, type, prompt, choices: [{ id, text }], matches, unit, multi, servedAt, limitMs, deadline, remainingMs }`, or null once the run has finished |
| `POST /api/member/ranked/runs/{id}/answers` | `{ position, choiceIds }` (or the answer field of the question's type, required): answers the question being shown; `200 { run, late }`, never whether it was right |
| `GET /api/member/ranked/runs/{id}` | One of the member's runs: `{ id, status, questionCount, secondsPerQuestion, closedCount, startedAt, finishedAt, totals }`; `totals` (`{ score, correctCount, countedCount, averageAnswerMs, rating, ratingChange }`) only once ended |
| `GET /api/member/ranked/me` | `{ enabled, questionsPerRun, secondsPerQuestion, season, rating, runs, provisional, accuracy, rank, activeRunId, history }`: the member's own rating and latest 20 ended runs (totals only) of the season or off-season now (#111) |
| `GET /api/ranked/leaderboard` | Public while `ranked.enabled` is on: `{ ratingRuns, provisionalRuns, season, periodStartsAt, periodEndsAt, entries: [{ rank, displayName, rating, runs, accuracy }], provisional: [...] }`, over the season running now (`season` `{ id, name, startsAt, endsAt }`) or the off-season (`season` null; `periodStartsAt` and `periodEndsAt` null when open-ended) (#111) |
| `GET /api/ranked/hall-of-fame` | Public while `ranked.enabled` is on: every finished season, latest first (at most 20), `[{ id, name, startsAt, endsAt, entries: [{ place, displayName, rating, runs, accuracy }] }]`, only the places of members who appear publicly now (#111) |
| `GET /api/admin/ranked/seasons`, `POST /api/admin/ranked/seasons` | Every season, by start: `[{ id, name, startsAt, endsAt, status, finalized, version }]` (`status` `upcoming`, `running` or `finished`; `finalized` once its Hall of Fame is kept); `POST { name, startsAt, endsAt }` → `201 { season, notices }` (#111) |
| `PUT /api/admin/ranked/seasons/{id}`, `DELETE /api/admin/ranked/seasons/{id}?version=` | `PUT { name, startsAt, endsAt, version }` → `200 { season, notices }` under the rules above; `DELETE` an upcoming season → `204` (#111) |
| `GET /api/admin/ranked/categories`, `PUT /api/admin/ranked/categories` | Every category `{ id, shortName, name, questionCount, ranked }` (`questionCount`: approved questions without an image, what ranked runs draw from, #108); `PUT { categories: [{ id, ranked }] }` changes only those listed; `200 { categories, notices }` |
| `GET /api/daily` | Today's Daily Challenge (#110): `{ day, nextDayAt, questions }`, each question as in a quiz with its `position`; empty when no included category has approved questions. Writes nothing |
| `POST /api/daily/check` | `{ day, questionId, answer }`: checks a visitor's answer like `POST /api/quiz/check`; stores nothing |
| `GET /api/member/daily` | `{ day, nextDayAt, questions, attempt, streak }`: once the member has answered, their attempt's questions; `attempt` is `{ questionCount, correctCount, countedCount, finished, answers: [{ position, status, correct }] }` or null; `streak` is `{ current, best }` |
| `POST /api/member/daily/answers` | `{ day, questionId, answer }`: records the member's final answer; `200 { check, attempt, streak }` with `check` as in `POST /api/quiz/check` |
| `GET /api/admin/daily/categories`, `PUT /api/admin/daily/categories` | Every category `{ id, shortName, name, questionCount, daily }`; `PUT { categories: [{ id, daily }] }` changes only those listed; `200 { categories, notices }` |
| `GET /api/admin/members` | Member accounts, newest first: `{ items, nextCursor }` (API-8; `limit`, `cursor`, `q` to search usernames and display names, and `idleDays` for the members who never signed in or not for that many days, #48). Each has `lastSignInAt`, null until the first sign-in |
| `POST /api/admin/members` | `{ username, displayName, role, password }`: creates a local member; `201 { member, notices }` |
| `PUT /api/admin/members/{id}` | `{ displayName, role, isActive }`; a role change or deactivation signs the member out; for an AGT member only `isActive` may change (`409 managed_by_iam`); `200 { member, notices }` |
| `POST /api/admin/members/{id}/password` | `{ password }`: sets a local member's password and signs them out; `200` the member |
| `DELETE /api/admin/members/{id}` | Deletes the member and their sessions; their questions stay, without their ID; `204` |
| `GET /api/admin/settings` | `{ settings, iam }`: `iam` is the AGT sign-in status `{ enabled, available, missing }`, and `settings` every dashboard setting with `value`, `source` (`config`, `dashboard` or `default`), `locked`, `default` and `description` |
| `PUT /api/admin/settings` | `{ values: { key: value or null } }`: changes settings (`null` resets one); `200 { settings, iam, notices }`. Switching `iam.enabled` off signs every AGT member out |
| `GET /api/admin/logs/server`, `GET /api/admin/logs/audit` | The server log and the audit log, newest first, with filters (`limit`, `cursor`) |
| `GET /api/admin/logs/server/export`, `GET /api/admin/logs/audit/export` | The same entries as JSON Lines or CSV (`format=jsonl` or `csv`) |
| `GET /api/admin/logs/server/summary`, `POST /api/admin/logs/server/seen` | Unseen warnings and errors, and marking them seen |
| `DELETE /api/admin/logs/server` | Clears the server log; the audit log cannot be cleared |
| `POST /api/admin/import` | `multipart/form-data` with `action` (`preview` or `import`) and the `categories` and `questions` files (one or both): the 1.x sheet's CSV downloads (#22). `200 { action, imported, categories: { create, skip }, questions: { create, skip, approved, pending }, problems }`; an import with bad rows answers `400 validation_failed` with them in `fields` |
| `GET /api/admin/backup` | A backup archive (`application/zip`): `manifest.json`, `database.sqlite` and `config.yaml` |
| `POST /api/admin/restore` | `multipart/form-data` with `action` (`preview` or `restore`) and the `backup` file: previews or restores a backup |
| `GET /api/openapi.json` | The OpenAPI document |

## Errors

Every non-2xx response has the same body (API-6):

```json
{
  "error": "validation_failed",
  "message": "The request is invalid: prompt is required.",
  "fields": [{ "field": "prompt", "code": "required", "message": "prompt is required." }]
}
```

`error` is a stable snake_case code that clients translate and may branch on; `message` is English text for people
and logs, which clients show only for codes they do not know. `params` carries the values a translated text needs,
and `fields` lists field-level problems, each with a `field` (the request property, dotted for nested ones), a field
`code` and its own `params`.

| `error` | Status | When | `params` |
| --- | --- | --- | --- |
| `invalid_request` | 400 | The request is malformed: bad JSON, a bad query string or path parameter | — |
| `validation_failed` | 400 | The body failed validation; `fields` says where | — |
| `unknown_setting` | 400 | A settings update names a key that is not a dashboard setting | `{ key }` |
| `invalid_setting` | 400 | A settings update has a value the setting does not allow | `{ key }` |
| `file_required` | 400 | A restore upload without its `backup` file | — |
| `attempt_invalid` | 400 | A result's `attemptToken` cannot be used: not signed by this server (`params.reason` `invalid`), older than 24 hours (`expired`), or for another category, length or set of questions than the answers (`mismatch`); nothing was saved | `{ reason }` |
| `unauthorized` | 401 | No valid Admin session on an Admin route, or no valid member session on a member route | — |
| `invalid_credentials` | 401 | Wrong username or password, or wrong current password | — |
| `invalid_setup_password` | 401 | Wrong setup password | — |
| `csrf` | 403 | A state-changing request without `x-agt-request: 1` | — |
| `iam_disabled` | 403 | AGT sign-in while `iam.enabled` is off | — |
| `app_access_denied` | 403 | AGT IAM does not authorize the traveller for this app (or gives the tier `NOACCESS` or `NONE`); nothing was created | — |
| `forbidden` | 403 | The member's role does not allow this (a Player on a question route, an Editor changing an approved question), or an AGT member asks to change a password here | — |
| `not_found` | 404 | Unknown route, or an unknown or invisible resource | — |
| `ranked_closed` | 403 | A ranked run or the ranked board while `ranked.enabled` is off (#66) | — |
| `ranked_unavailable` | 409 | A ranked run cannot start: the included categories have too few approved questions, or too few the member has not seen within `ranked.cooldownDays` (#66) | `{ reason: 'too_few_questions' \| 'cooldown', count }` |
| `run_not_active` | 409 | The ranked run has ended (#66) | `{ status }` |
| `daily_closed` | 403 | The Daily Challenge while `daily.enabled` is off (#110) | — |
| `daily_day_over` | 409 | The answer is for another day's challenge than today's (UTC) (#110) | `{ day }`: today |
| `daily_answered` | 409 | The member has answered this question of today's challenge already (#110) | — |
| `season_started` | 409 | A ranked season that has started cannot be deleted; rename it instead (#111) | — |
| `question_not_current` | 409 | An answer to a question of the run that is not the one being shown (#66) | — |
| `image_rejected` | 415 | An uploaded image is not a PNG, JPEG, WebP or GIF by its contents (never SVG), or its declared type or extension names another type (#107, SEC-9) | — |
| `report_exists` | 409 | The member already has an open report on this question; nothing was saved | — |
| `category_not_empty` | 409 | The category still has questions (`params.count`, of any status); move or delete them first | `count` |
| `conflict` | 409 | The question or category changed since it was read (another `version`, or a question's status), a backup or restore is already running, or the server stayed busy for 30 seconds; nothing was changed | — |
| `managed_by_iam` | 409 | The Admin changes an AGT member's name, role or password: AGT IAM sets those; only activate, deactivate or delete | — |
| `defined_in_config` | 409 | A settings update names a key that `config.yaml` sets; nothing was changed | `{ key }` |
| `setup_complete` | 410 | First-run setup after the Admin exists | — |
| `file_too_large` | 413 | A backup upload larger than `backup.maxZipBytes` | `{ maxBytes }` |
| `body_too_large` | 413 | The request body is larger than the route accepts | `{ maxBytes }` |
| `multipart_required` | 415 | A restore that is not `multipart/form-data` | — |
| `archive_rejected` | 422 | The backup archive failed a check; nothing was changed. `params.reason` says which: `too_large`, `not_zip`, `unsafe_zip`, `missing_manifest`, `invalid_manifest`, `not_a_backup`, `newer_format`, `unlisted_file`, `missing_file`, `checksum_mismatch`, `invalid_database`, `disallowed_entry`, `newer_schema`, `schema_mismatch`, `missing_tables`, `invalid_admin`, `invalid_upload` (an image the database uses is missing, not an accepted image, or differs from its record, #107) | `{ reason }` |
| `rate_limited` | 429 | Too many requests; the `Retry-After` header says when to retry | `{ retryAfterSeconds }` |
| `internal` | 500 | An unexpected error; the server log has the details | — |
| `iam_bad_gateway` | 502 | AGT IAM could not be reached or answered unexpectedly | — |
| `setup_password_missing` | 503 | First-run setup, but `AGT_TRIVIA_SETUP_PASSWORD` is not set | — |
| `iam_unavailable` | 503 | AGT sign-in is on but not fully configured, or AGT IAM refused this app (see the server log) | — |
| `maintenance` | 503 | A restore is running or has failed, or a write waited 30 seconds for a backup; `Retry-After: 10` | `{ retryAfterSeconds }` |
| `iam_timeout` | 504 | AGT IAM did not answer within `iam.timeoutSeconds` | — |

Field codes: `required`, `too_long` (`{ max }`), `too_short` (`{ min }`), `out_of_range` (`{ min?, max? }`),
`too_many` (`{ max }`), `too_large` (`{ max }` in MiB, a chosen image file, #107), `too_few` (`{ min }`, a list with too few items), `invalid_format`, `invalid_url`,
`not_allowed`, `duplicate`, `mismatch` (`{ other }`), `not_after_start`, `in_the_past`, `season_overlap` (`{ name }`), `locked` (#111), `same_as_setup_password`, `email_not_allowed` (an email address where AGT IAM needs a Traveller Name, spec IAM-5) and `correct_choice_required` (a
question without a correct answer); notices also use `too_many_words` and `recommended` (an optional field worth
filling in, #106).

## Notices

A successful write may return `notices` (API-2): non-blocking warnings with the same shape as field errors. A question
whose prompt has more than 15 words gets `too_many_words` (`{ max, count }`) on `prompt`, and one without an
explanation `recommended` on `explanation` (#106).

## Public data

Public routes return only the fields their schemas list (API-3). Since 3.0.0 the quiz carries no answer key: each
answer is checked by `POST /api/quiz/check` once the player locks it, which returns the correct answers then (#98).
Playing writes nothing. Questions that are not approved,
review notes and the members who wrote or approved a question are never public.
