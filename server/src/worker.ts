// Cloudflare Worker entry point -- replaces Express index.ts for production
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { SendEmailBinding } from './email/send';
import { runEventCleanup } from './lib/eventCleanup';
import { attendanceRoutes, checkinPassRoutes } from './routes/attendance.worker';
import { feedbackRoutes } from './routes/feedback.worker';
import { authRoutes } from './routes/auth.worker';
import { eventRoutes } from './routes/events.worker';
import { feedRoutes } from './routes/feed.worker';
import { moderationRoutes } from './routes/moderation.worker';
import { notificationRoutes } from './routes/notifications.worker';
import { orgExportRoutes } from './routes/orgExport.worker';
import { orgFileRoutes } from './routes/orgFiles.worker';
import { orgOverviewRoutes } from './routes/orgOverview.worker';
import { orgRoutes } from './routes/orgs.worker';
import { pointRequestRoutes } from './routes/pointRequests.worker';
import { pointsRoutes } from './routes/points.worker';
import { savedRoutes } from './routes/saved.worker';
import { reportRoutes } from './routes/reports.worker';
import { settingsRoutes } from './routes/settings.worker';
import { userRoutes } from './routes/users.worker';
import { hasCronSecret } from './lib/cronAuth';
import { getMigrationStatus } from './lib/migrationStatus';
import { purgeOldChecks, retryPending } from './lib/moderation';
import { EVENT_NOT_HIDDEN } from './lib/moderation/visibility';
import { sendWeeklySummary } from './lib/moderation/weekly';
import { sendDueFeedbackForms } from './lib/eventFeedback';
import { blockDeletedOrgs } from './lib/orgDeletion';
import { sendHeadcountSummaries } from './lib/orgHeadcountNotifications';
import { publishDuePosts } from './lib/orgPosts';
import { jobsDue } from './lib/schedule';
import { ORG_DIRECTORY_SCRAPER, SCRAPERS } from './scrapers/registry';
import { checkPushReceipts, sendPendingPushes } from './lib/push';

export type Env = {
  DB: D1Database;
  EVENT_IMAGES?: R2Bucket;
  EVENT_IMAGE_PUBLIC_BASE_URL?: string;
  // Workers AI binding used for LLM event-tag classification. Optional so
  // tests/local dev still typecheck; tagging falls back to keywords when absent.
  AI?: Ai;
  // 'log' records what the moderation checks would do, 'enforce' does it;
  // anything else is off
  // (LOOP-402, lib/moderation/config.ts).
  MODERATION_MODE?: string;
  JWT_SECRET: string;
  RESEND_API_KEY: string;
  // When set to "true" in .dev.vars, the Worker logs verification codes to
  // the wrangler console instead of sending them through Resend. Never set
  // in production.
  RESEND_DEV_MODE?: string;
  // Sender for verification emails. Set in wrangler.toml [vars]; the domain
  // must be verified with whichever provider is active or every send fails.
  // Falls back to the default in auth.worker.ts when unset.
  EMAIL_FROM?: string;
  // 'cloudflare' | 'postmark' | 'resend' | 'dev'. See email/send.ts — this is
  // a variable because UT's gateway blocks our current sender and we do not
  // yet know which provider it will accept.
  EMAIL_PROVIDER?: string;
  // Cloudflare Email Service binding. Present only once wrangler.toml declares
  // [[send_email]] AND the domain is onboarded in the dashboard.
  EMAIL?: SendEmailBinding;
  POSTMARK_API_TOKEN?: string;
  // Optional in the type because it genuinely can be missing: prod ran for
  // months without it. lib/cronAuth.ts fails closed when it is.
  CRON_SECRET?: string;
  WORKER_URL: string;
  // Service binding to this same Worker (LOOP-309), used by the scrape cron to
  // dispatch each scraper into its own invocation. Absent under
  // `wrangler dev --env local`, which falls back to WORKER_URL. See scheduled().
  SELF?: Fetcher;
  // Fixed code for the App Review reviewer bypass (LOOP-???, see APP_REVIEW_EMAIL
  // in shared/utEmail.ts and issueVerificationCode in auth.worker.ts). A Worker
  // secret, never committed, so the public bypass address alone isn't enough to
  // sign in. Unset in local dev -- the bypass address just 400s there.
  APP_REVIEW_CODE?: string;
  // Where reports are emailed (lib/reportAlert.ts). A secret so the inbox isn't
  // published in this repo. Unset means reports are only logged and stored.
  MODERATION_EMAIL?: string;
};

const app = new Hono<{ Bindings: Env }>();

// Middleware
app.use(
  '*',
  cors({
    origin: '*',
    // PATCH must be listed or the browser's preflight blocks every partial
    // update — Edit Profile save, the avatar, the Settings toggles, org role
    // swaps and org notification settings are all PATCH, and all failed with
    // an opaque "Failed to fetch" on web until this was added.
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    // Read by the web client off file downloads (LOOP-364 files, LOOP-374
    // roster CSV): the browser hides every non-safelisted response header
    // from fetch() unless it is exposed here, so the filename would be lost.
    exposeHeaders: ['Content-Disposition', 'X-Row-Count'],
  }),
);

// Send push for whatever the request just wrote (LOOP-342, lib/push.ts). After
// the response, so a slow Expo never delays the person who triggered it.
app.use('*', async (c, next) => {
  await next();
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) || !c.res.ok) return;
  try {
    c.executionCtx.waitUntil(pushPending(c.env.DB));
  } catch {
    // No execution context (a test calling the app directly). The cron sends it.
  }
});

// Health check. Deliberately touches nothing: it answers "is the Worker up".
app.get('/health', (c) => c.json({ status: 'ok' }));

// Is prod's schema behind the code? (LOOP-308, lib/migrationStatus.ts)
// 503 while any migration is pending, so an uptime monitor pointed here goes
// red the moment code that needs a new table is deployed without it. Public
// like /health: it reveals migration file names, which are already public in
// the repo, and nothing about the data.
app.get('/health/schema', async (c) => {
  const status = await getMigrationStatus(c.env.DB);
  return c.json(status, status.status === 'behind' ? 503 : 200);
});

// Routes
app.route('/auth', authRoutes);
app.route('/users', userRoutes);
// GET /users/me/checkin-pass ("Scan a member"), kept beside the route that
// verifies it in attendance.worker.ts. No userRoutes path has the shape
// /me/checkin-pass, so the two sub-apps never compete for it.
app.route('/users', checkinPassRoutes);
// Attendance / QR check-in (LOOP-363) shares the /events prefix. Every one of
// its paths is deeper than eventRoutes' `/:id`, so the two never compete.
app.route('/events', attendanceRoutes);
// Post-event feedback forms (LOOP-368), same reasoning: all deeper than `/:id`.
app.route('/events', feedbackRoutes);
app.route('/events', eventRoutes);
app.route('/feed', feedRoutes);
app.route('/moderation', moderationRoutes);
app.route('/notifications', notificationRoutes);
app.route('/saved', savedRoutes);
// Before every /orgs mount: a deleted org is a 404 on all of its routes.
app.use('/orgs/:orgId/*', blockDeletedOrgs);
app.route('/orgs', orgRoutes);
// Points program (LOOP-369). Every path is /:orgId/<two or more segments>, so
// it never competes with orgRoutes.
app.route('/orgs', pointsRoutes);
// Point requests with photo proof (LOOP-373), same shape of paths.
app.route('/orgs', pointRequestRoutes);
// Files library (LOOP-364): /orgs/:orgId/files...
app.route('/orgs', orgFileRoutes);
// Roster CSV export (LOOP-374): /orgs/:orgId/export.
app.route('/orgs', orgExportRoutes);
// Console Overview + My Orgs attention (LOOP-381): /orgs/:orgId/overview,
// /orgs/mine/attention.
app.route('/orgs', orgOverviewRoutes);
app.route('/settings', settingsRoutes);
app.route('/reports', reportRoutes);

// Cron: ONE trigger, "*/15 * * * *" in wrangler.toml [triggers] (LOOP-295).
// Which jobs run on a tick is decided from its scheduled time by jobsDue() in
// lib/schedule.ts, which documents the cadence of each:
//   reminders     every tick
//   scrape        every 6 hours on the hour, UTC (00/06/12/18)
//   orgDirectory  08:00 UTC daily (LOOP-241). The HornsLink org directory, on
//                 its own daily schedule rather than the 6-hour event sweep:
//                 org rosters change slowly, and the run includes a bounded
//                 pass of per-org HTML fetches with no reason to repeat it.
//   eventCleanup  09:00 UTC daily (LOOP-150). Hard-deletes expired events
//                 nobody engaged with and archives (soft-deletes) expired
//                 events a user created, RSVP'd to, or saved.

/** Never rejects: push is extra, and must not fail the work that caused it. */
async function pushPending(db: D1Database): Promise<void> {
  try {
    await sendPendingPushes(db);
  } catch (err) {
    console.error('[push] sweep failed:', err);
  }
}

// Lead time before an event starts at which we send a reminder notification.
const REMINDER_LEAD_TIME_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Scans saved (bookmarked) events that are starting soon and haven't been
 * reminded about yet, and inserts a notification row for each one.
 *
 * Two set-based statements in one batch (LOOP-353). As a loop, a failed UPDATE
 * after a successful INSERT sent the same reminder again 15 minutes later. The
 * INSERT has to run first: the UPDATE is what makes rows stop matching. It
 * writes notifications itself rather than through lib/notifications.ts, because
 * the rows come straight from the SELECT.
 */
async function sendEventReminders(env: Env): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const windowEnd = new Date(now.getTime() + REMINDER_LEAD_TIME_MS).toISOString();

  // Saved events starting within the reminder window that haven't had a
  // reminder sent yet, for people who want reminders: the Settings switch if
  // they ever saved one, otherwise what they chose at sign-up. Shared by both
  // statements so they can't disagree about who is due. Binds: now, windowEnd.
  const due = `FROM saved_events s
     JOIN events e ON e.id = s.event_id
     JOIN users u ON u.id = s.user_id
     LEFT JOIN user_settings us ON us.user_id = s.user_id
     LEFT JOIN organizations o ON e.host_organization_id = o.id
     WHERE s.reminder_sent_at IS NULL
       AND COALESCE(us.event_reminders, u.notifications_enabled) = 1
       AND e.start_datetime > ?
       AND e.start_datetime <= ?
       AND e.status = 'active'
       AND ${EVENT_NOT_HIDDEN}`;
  // Whole hours until the start, never less than 1.
  const hours = `MAX(1, CAST(ROUND((julianday(e.start_datetime) - julianday(?)) * 24) AS INTEGER))`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO notifications
         (user_id, type, title, subtitle, avatar_url, thumbnail_url, event_id)
       SELECT s.user_id, 'event_reminder', e.title,
              'is happening in ' || ${hours} || CASE ${hours} WHEN 1 THEN ' hour!' ELSE ' hours!' END,
              o.profile_picture, e.image_url, e.id
       ${due}`,
    ).bind(nowIso, nowIso, nowIso, windowEnd),
    env.DB.prepare(
      `UPDATE saved_events SET reminder_sent_at = ?
        WHERE id IN (SELECT s.id ${due})`,
    ).bind(nowIso, nowIso, windowEnd),
  ]);
}

// The 6-hour scrape. Fires every scraper in the registry, each in its
// own Worker invocation (LOOP-265), so one scraper's subrequests, D1
// queries and CPU time don't count against the others'.
//
// THROUGH THE SELF SERVICE BINDING, NOT fetch(WORKER_URL) (LOOP-309).
// LOOP-265 dispatched with a plain fetch() to this Worker's own
// workers.dev URL. Cloudflare does not route a Worker's fetch() back into
// a Worker on the same account like an outside request; the documented
// way for one Worker to call another -- itself included -- is a service
// binding. After that change landed (2026-08-26) no scraped row in prod
// was updated again: the newest updated_at on every source was from late
// August, though every run rewrites every row it sees. The failure was
// only ever logged as "dispatch failed: <status>", which nobody saw.
//
// WORKER_URL stays as the fallback because `wrangler dev --env local` has
// no service bindings, and there the URL is localhost, which works.
function dispatchScrapers(env: Env, ctx: ExecutionContext): void {
  // /events/scrape/:name fails closed without CRON_SECRET (lib/cronAuth.ts),
  // so dispatching would only produce one 401 per scraper. Say the actual
  // problem once instead. Prod ran without this secret until 2026-11-12,
  // hidden because the old check compared against "Bearer undefined".
  if (!hasCronSecret(env.CRON_SECRET)) {
    console.error(
      '[cron] scrape skipped: CRON_SECRET is not set. Run `wrangler secret put CRON_SECRET`.',
    );
    return;
  }

  for (const scraper of SCRAPERS) {
    const path = `/events/scrape/${scraper.name}`;
    const init: RequestInit = {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    };
    const dispatch = env.SELF
      ? env.SELF.fetch(new Request(`https://self${path}`, init))
      : fetch(`${env.WORKER_URL}${path}`, init);

    ctx.waitUntil(
      dispatch
        .then(async (r) => {
          if (r.ok) return;
          // The body, not just the status: a Cloudflare error page or the
          // route's own { error } is what says WHY, and the status alone hid
          // this for two and a half months.
          const body = (await r.text().catch(() => '')).slice(0, 300);
          console.error(`[cron] ${scraper.name} dispatch failed: ${r.status} ${body}`);
        })
        .catch((err) => console.error(`[cron] ${scraper.name} dispatch error:`, err)),
    );
  }
}

// Logs, never throws: a failed check must not take the tick's jobs with it.
// 'unknown' (no d1_migrations table, e.g. a local DB built from schema.sql)
// stays quiet so `wrangler dev` isn't noisy.
async function warnIfSchemaBehind(db: D1Database): Promise<void> {
  try {
    const status = await getMigrationStatus(db);
    if (status.status === 'behind') {
      console.error(
        `[cron] database is behind the code: ${status.pending.length} migration(s) not applied ` +
          `(${status.pending.join(', ')}). Run \`npm run db:migrate:prod\` in server/.`,
      );
    }
  } catch (err) {
    console.error('[cron] migration check failed:', err);
  }
}

// Export fetch + scheduled handlers together.
// Hono's default export is a fetch handler; wrapping lets us add cron support.
export default {
  fetch: app.fetch.bind(app),

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    // Every tick, not on a schedule of its own: it is one small query, and an
    // unapplied migration is an outage for whatever reads that table, so it
    // should be in the logs every 15 minutes until someone fixes it (LOOP-308).
    ctx.waitUntil(warnIfSchemaBehind(env.DB));

    ctx.waitUntil(
      checkPushReceipts(env.DB).catch((err) => console.error('[cron] push receipts failed:', err)),
    );
    // Each job that writes notifications ends with a push sweep, so its rows
    // don't wait for the next tick. Claiming makes overlapping sweeps safe.
    const push = () => pushPending(env.DB);

    // Every job due at this tick, each in its own waitUntil with its own
    // catch, so one failing job can't take the others down with it.
    for (const job of jobsDue(event.scheduledTime)) {
      switch (job) {
        case 'reminders':
          ctx.waitUntil(
            sendEventReminders(env)
              .catch((err) => console.error('[cron] reminders failed:', err))
              .finally(push),
          );
          // Feedback forms (LOOP-368) ride the every-tick job rather than
          // adding a ScheduledJob: same cadence, and a form due at 18:07 is
          // sent at 18:15 at the latest, which is all "2 hours after" needs.
          // Own waitUntil + catch so a failure here can't cost the reminders.
          ctx.waitUntil(
            sendDueFeedbackForms(env.DB)
              .then(
                (r) => {
                  if (r.forms > 0) {
                    console.log(
                      `[cron] feedback forms: ${r.forms} sent, ${r.notifications} notification(s)`,
                    );
                  }
                },
                (err) => console.error('[cron] feedback forms failed:', err),
              )
              .finally(push),
          );
          // Scheduled Updates posts (LOOP-372), same reasoning as feedback
          // forms: every tick, so a post set for 18:00 is out by 18:15.
          ctx.waitUntil(
            publishDuePosts(env.DB)
              .then(
                (r) => {
                  if (r.published > 0)
                    console.log(`[cron] scheduled posts: ${r.published} published`);
                },
                (err) => console.error('[cron] scheduled posts failed:', err),
              )
              .finally(push),
          );
          // Moderation checks an AI outage left unfinished (LOOP-402).
          ctx.waitUntil(
            retryPending(env).then(
              (r) => {
                if (r.retried > 0) console.log(`[cron] moderation: ${r.retried} check(s) retried`);
              },
              (err) => console.error('[cron] moderation retry failed:', err),
            ),
          );
          break;
        case 'orgDirectory':
          ctx.waitUntil(
            ORG_DIRECTORY_SCRAPER.run(env).catch((err) =>
              console.error('[cron] org directory failed:', err),
            ),
          );
          break;
        case 'eventCleanup':
          ctx.waitUntil(
            runEventCleanup(env.DB).then(
              (counts) =>
                console.log(
                  `[cron] event cleanup: archived ${counts.archived}, purged ${counts.purged}`,
                ),
              (err) => console.error('[cron] event cleanup failed:', err),
            ),
          );
          ctx.waitUntil(
            purgeOldChecks(env.DB).then(
              (n) => {
                if (n > 0) console.log(`[cron] moderation: purged ${n} old check(s)`);
              },
              (err) => console.error('[cron] moderation purge failed:', err),
            ),
          );
          break;
        case 'scrape':
          dispatchScrapers(env, ctx);
          break;
        case 'headcountSummary':
          // 08:00 Austin: "N going today" to the officers of each org-hosted
          // event happening today (LOOP-345).
          ctx.waitUntil(
            sendHeadcountSummaries(env.DB, event.scheduledTime)
              .then(
                (r) =>
                  console.log(
                    `[cron] headcount summary: ${r.events} event(s), ${r.notifications} notification(s)`,
                  ),
                (err) => console.error('[cron] headcount summary failed:', err),
              )
              .finally(push),
          );
          break;
        case 'moderationWeekly':
          ctx.waitUntil(
            sendWeeklySummary(env).catch((err) =>
              console.error('[cron] moderation summary failed:', err),
            ),
          );
          break;
      }
    }
  },
};
