# Longhorn Loop — Server

Cloudflare Worker backend (Hono + D1). Deployed at
`loop-db.longhorn-developers.workers.dev` in production.

## Local setup

Works on macOS, Linux, and Windows — anywhere Node + Wrangler run.

```bash
cd server
npm install
cp .dev.vars.example .dev.vars   # defaults work for local dev
npx wrangler d1 execute loop-db --local --file=schema.sql
npm run dev:lan
```

Worker is now running on port 8787. One more step: the app talks to the
**deployed** Worker by default, so tell it to use yours instead. In the repo
root:

```bash
echo "EXPO_PUBLIC_USE_LOCAL_API=1" >> .env
npx expo start --clear
```

It works out the right address on its own, including from a real phone on your
wifi. On startup it prints which backend it chose:

```
[api] http://192.168.1.24:8787  (EXPO_PUBLIC_USE_LOCAL_API=1)
```

If that line says `(default)` and a workers.dev URL, the flag did not take —
`EXPO_PUBLIC_*` is inlined at build time, so `.env` edits need `--clear` and an
app reload.

You do not need a Cloudflare account to do any of this. Everything above runs
against a SQLite file on your own machine.

### The dev scripts

| script              | what it does                                                |
| ------------------- | ----------------------------------------------------------- |
| `npm run dev`       | `--env local`, localhost only. Simulator and Expo web.      |
| `npm run dev:lan`   | `--env local`, `--ip 0.0.0.0`. Also reachable from a phone. |
| `npm run dev:cloud` | Full config, remote bindings. Needs Cloudflare access.      |

`dev` binds to localhost, which is the phone itself when you open the app on a
real device — nothing is listening there, so every request fails. `dev:lan`
binds to `0.0.0.0` so other devices on your wifi can reach it.

### Why `--env local` exists

Workers AI and Vectorize have no local emulation. When wrangler sees the
top-level `[ai]` and `[[vectorize]]` bindings it opens a _remote proxy session_
against the Longhorn Developers Cloudflare account before serving a single
request, so plain `wrangler dev` fails for anyone not signed in to it:

```
[ERROR] A request to the Cloudflare API (/accounts/9f38.../workers/subdomain/edge-preview) failed.
[ERROR] Failed to start the remote proxy session.
```

Those two bindings are only used by the ingest path — semantic tagging of
scraped events, which runs on a cron. Nothing a person clicks in the app touches
them, and every call site already handles the binding being absent. So
`[env.local]` in `wrangler.toml` leaves them out and local dev stays offline.

Use `dev:cloud` if you are specifically working on ingest or semantic tagging;
that one does need an account.

Bindings are not inherited by named environments in wrangler, so `[env.local]`
repeats `DB`, `EVENT_IMAGES` and the vars. If you add a binding the app needs at
request time, add it in both places.

## Testing on a physical phone

Expo Go on a real device cannot resolve `localhost` to your dev machine --
`localhost` is the phone. Two things have to be true:

1. **The Worker accepts LAN connections.** Start it with `npm run dev:lan`.
2. **The phone and the dev machine are on the same network.** University Wi-Fi
   that isolates clients (and most guest networks) will block this even when
   both devices show as connected.

The app derives the dev machine's address from the same host Metro served the
bundle from, so no IP needs to be typed in. If a request still fails, the error
now names the exact URL it tried, e.g.

```
Network request failed. Could not reach http://192.168.1.24:8787 -- check that
the Worker is running (`npm run dev:lan` in /server) and that this device is on
the same network as the dev machine.
```

Verify that URL from the phone's browser: it should return `{"status":"ok"}` at
`/health`. If the browser can't load it either, it's the network or the bind,
not the app.

### Overriding the API URL

Set `EXPO_PUBLIC_API_BASE_URL` in a root `.env` to point the app somewhere else
-- the deployed Worker, a teammate's machine, or a tunnel. This is required
when running `expo start --tunnel`, since the tunnel only proxies Metro and not
port 8787.

```bash
EXPO_PUBLIC_API_BASE_URL=https://loop-db.longhorn-developers.workers.dev
```

### Seed events

Manual scrapes are triggered per source via `POST /events/scrape/:name`.
Every call needs `Authorization: Bearer <CRON_SECRET>` (`dev-cron-secret` in
`.dev.vars.example`); without a configured secret the route refuses everyone.
Send a JSON body to use a scraper's manual entry point (`dryRun`, `maxEvents`);
send no body to run the full scraper the way the cron does. An unknown name
returns the list of available sources.

```bash
curl -X POST http://localhost:8787/events/scrape/hornslink \
  -H "Authorization: Bearer dev-cron-secret" \
  -H "Content-Type: application/json" \
  -d '{"maxPages":3}'
```

Pulls events from HornsLink into your local D1.

```bash
curl -X POST http://localhost:8787/events/scrape/mccombs \
  -H "Authorization: Bearer dev-cron-secret" \
  -H "Content-Type: application/json" \
  -d '{"dryRun":true}'
```

Scrapes McCombs events (`calendar.mccombs.utexas.edu`). Pass `"dryRun":true`
to log what would be written without touching D1, or omit it (or set
`false`) to upsert for real. `maxEvents` caps how many events are processed
(default 500).

```bash
curl -X POST http://localhost:8787/events/scrape/hornslinkOrgs \
  -H "Authorization: Bearer dev-cron-secret" \
  -H "Content-Type: application/json" \
  -d '{"tagOnly":true,"limit":50}'
```

Tags organizations waiting in the queue (`organizations.tags_stale = 1`)
without scraping HornsLink; `limit` is 100 at most. The response's `remaining`
is how many are still queued. The daily org job does this too, after its
scrape. Local dev has no AI binding, so there you only get keyword tags and
`remaining` never falls.

## Secrets

- `.dev.vars` — used by `wrangler dev`. Git-ignored. Copy `.dev.vars.example` to start.
- `.dev.vars.example` — template, committed.
- Production secrets — set via `wrangler secret put NAME` (needs Cloudflare access).

## Migrations

Schema changes go in `migrations/NNNN_*.sql`, mirrored in `schema.sql`
(`test/test_schema_migration_parity.ts` checks the two agree).

**Merging a migration does not apply it.** Nothing in CI or deploy touches the
production database, so after a PR with a new migration merges, someone with
Cloudflare access has to run:

```bash
npm run db:migrations:status   # what prod hasn't run yet
npm run db:migrate:prod        # apply it; recorded in prod's d1_migrations
```

Apply it **before or with** the deploy that reads the new table. Skipping this
is how 0020 and 0021 sat unapplied for weeks while
`/events/:id/announcements` returned 500 on every event (LOOP-308).

When you add a migration, also add its filename to `EXPECTED_MIGRATIONS` in
`src/lib/migrationStatus.ts`. CI fails until you do
(`scripts/check-migration-list.mjs`), because that list is how the Worker
notices prod is behind:

- `GET /health/schema` returns **503** with the `pending` migration names
  while prod is missing any, 200 otherwise. Point an uptime monitor at it.
- Every cron tick logs `[cron] database is behind the code: ...` while it is.

## Moderation log

LOOP-402. Every event, announcement and org post is checked by two Workers AI
models, plus a larger third one when they disagree. The result goes in
`moderation_checks`. Code and tunables are in `src/lib/moderation/`.

`MODERATION_MODE` in `wrangler.toml` (deploy to apply):

| Mode      | What happens                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `off`     | Nothing runs                                                                                                                |
| `log`     | Checks run in the background. New posts are never held back                                                                 |
| `enforce` | Posting waits for the check. `limit` keeps a post out of feeds, `reject` hides it from everyone but its author and officers |

Move to `enforce` only after reading what `log` would have rejected. Going back
to `log` or `off` stops new decisions; posts still waiting on an outage are
released, posts already limited or hidden stay that way.

**Reports** (`reports.ts`) are acted on in both `log` and `enforce`. The first
one has the AI check the post again, 5 points take it out of feeds while the
larger model decides, and 10 keep it out of feeds whatever the AI says. Only the
AI (or a moderator) can hide a post. In `off`, 5 reports hide it, as before.

The AI only reads words. A report about a person, about anything with a picture,
or for `misinformation` or `other` gets no "it doesn't break our rules" from it:
`needs_person` is 1, `outcome` stays NULL, and the email to `MODERATION_EMAIL`
says a person has to look.

**Appeals** (`appeals.ts`): one per decision, answered by the larger model. It is
not shown what the author wrote.

**Accounts** (`accounts.ts`): three rejected posts in 30 days, or one threat,
flags the account and emails moderators. Only a moderator can suspend anyone.

Reports with `needs_person` = 1 wait at the top of the moderation screen. "Keep"
closes them with nothing held against the reporters, "Dismiss reports" counts them
as wrong. Reports about organizations are only emailed.

**Moderators** use Settings > Moderation in the app, and get the emails (flags,
threats, and a summary on Mondays at 9:00). While there are none, those go to
`MODERATION_EMAIL`, which also gets an email for every report. Add one with:

```bash
npx wrangler d1 execute loop-db --remote --command \
  "INSERT INTO moderators (user_id) SELECT id FROM users WHERE email = '...'"
# and to remove one
npx wrangler d1 execute loop-db --remote --command \
  "DELETE FROM moderators WHERE user_id = (SELECT id FROM users WHERE email = '...')"
```

- If Workers AI is down, posts still go through (as `limited` in `enforce`) and
  the check is retried every 15 minutes, up to 8 times.
- Rows hold a copy of the post. They are deleted after 90 days, or with the
  author's account.

```sql
-- what would have been rejected or held back
SELECT id, decision, reason, content_json, calls_json, created_at
FROM moderation_checks WHERE decision <> 'publish' ORDER BY id DESC LIMIT 50;

-- decisions per day
SELECT date(created_at) AS day, decision, COUNT(*) AS n
FROM moderation_checks GROUP BY day, decision ORDER BY day DESC;

-- usage per day and model (10,000 neurons a day are free)
SELECT date(m.created_at) AS day, j.value ->> 'model' AS model, COUNT(*) AS calls,
       ROUND(SUM(j.value ->> 'neurons')) AS neurons
FROM moderation_checks m, json_each(m.calls_json) j
GROUP BY day, model ORDER BY day DESC;
```

## Event Images

User-created event uploads are stored in the `longhorn-loop-event-images`
R2 bucket through the Worker binding `EVENT_IMAGES`.

Set `EVENT_IMAGE_PUBLIC_BASE_URL` to the bucket's public r2.dev URL or a
custom domain, without a trailing slash. Uploaded objects are written under
`events/user-created/{userId}/{uuid}.{ext}` and the event row stores
`EVENT_IMAGE_PUBLIC_BASE_URL` plus that object key.

### `RESEND_DEV_MODE`

When `RESEND_DEV_MODE=true`, `/auth/send-code` prints the verification
code to the wrangler console instead of calling Resend. Useful because
Resend's free tier only allows sending to one verified inbox, which
makes signup hard to test as a team.

To test signup locally:

1. Have `RESEND_DEV_MODE=true` in `.dev.vars`
2. Sign up in the app with any email
3. Look at the wrangler terminal — you'll see a line like:
   ```
   [DEV] Verification code for you@example.com: 123456
   ```
4. Paste that code into the verification screen

Never set `RESEND_DEV_MODE` in production.

## Useful commands

```bash
# inspect local D1
npx wrangler d1 execute loop-db --local --command="SELECT * FROM events LIMIT 5"

# wipe and re-seed local D1
npx wrangler d1 execute loop-db --local --command="DROP TABLE IF EXISTS events"
npx wrangler d1 execute loop-db --local --file=schema.sql

# tail prod Worker logs (needs Cloudflare access)
npx wrangler tail

# is prod's database behind the code?
curl https://loop-db.longhorn-developers.workers.dev/health/schema
```
