// Push delivery through the Expo Push API (LOOP-342).
//
// A SWEEP, NOT A CALL AT EACH INSERT. Notification rows are written from many
// places, several of them inside a batch with the caller's own writes, where
// nothing can be awaited between the insert and the commit. So whoever writes
// a row does nothing extra: sendPendingPushes() picks up rows that have not
// been claimed, after each write request and after each cron job
// (src/worker.ts). A new notification type gets push for free.
//
// AT MOST ONCE. Rows are claimed before they are sent. If Expo is unreachable
// the push is lost and the in-app row remains, which is better than a phone
// buzzing twice.
//
// Which notifications exist at all is already decided by each feature's own
// settings check, so the only switch read here is channel_push.

const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** Expo's limit on messages per request. */
export const PUSH_CHUNK_SIZE = 100;
/** Under D1's 100 bound parameters per statement. */
const IDS_PER_STATEMENT = 90;
const TICKETS_PER_STATEMENT = 45;
const CLAIM_LIMIT = 500;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
const defaultFetcher: Fetcher = (url, init) => fetch(url, init);

type ClaimedRow = {
  id: number;
  user_id: number;
  type: string;
  title: string;
  subtitle: string | null;
  event_id: number | null;
  org_id: number | null;
};

type Message = {
  to: string;
  title: string;
  body: string | undefined;
  /** What tap routing reads (LOOP-346): routeForNotification's input. */
  data: { type: string; eventId?: number; orgId?: number; notificationId: number };
};

type ExpoResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };

const marks = (n: number) => Array(n).fill('?').join(', ');

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function postExpo<T>(url: string, body: unknown, fetcher: Fetcher): Promise<T> {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Expo push API ${res.status}`);
  return (await res.json()) as T;
}

async function deleteTokens(db: D1Database, tokens: string[]): Promise<void> {
  for (const part of chunks(tokens, IDS_PER_STATEMENT)) {
    await db
      .prepare(`DELETE FROM push_tokens WHERE token IN (${marks(part.length)})`)
      .bind(...part)
      .run();
  }
}

/**
 * Takes rows nobody has sent yet. The hour limit means a sender that was down
 * for a day doesn't come back and announce yesterday.
 */
async function claim(db: D1Database): Promise<ClaimedRow[]> {
  const { results } = await db
    .prepare(
      `UPDATE notifications SET push_claimed_at = datetime('now')
        WHERE id IN (SELECT id FROM notifications
                      WHERE push_claimed_at IS NULL
                        AND created_at >= datetime('now', '-1 hour')
                      ORDER BY id LIMIT ${CLAIM_LIMIT})
      RETURNING id, user_id, type, title, subtitle, event_id, org_id`,
    )
    .all<ClaimedRow>();
  return results;
}

async function tokensFor(db: D1Database, userIds: number[]): Promise<Map<number, string[]>> {
  const byUser = new Map<number, string[]>();
  for (const part of chunks(userIds, IDS_PER_STATEMENT)) {
    const { results } = await db
      .prepare(
        `SELECT t.user_id, t.token
           FROM push_tokens t
           LEFT JOIN user_settings us ON us.user_id = t.user_id
          WHERE t.user_id IN (${marks(part.length)})
            AND COALESCE(us.channel_push, 1) = 1`,
      )
      .bind(...part)
      .all<{ user_id: number; token: string }>();
    for (const { user_id, token } of results) {
      byUser.set(user_id, [...(byUser.get(user_id) ?? []), token]);
    }
  }
  return byUser;
}

async function deliver(db: D1Database, messages: Message[], fetcher: Fetcher): Promise<void> {
  for (const part of chunks(messages, PUSH_CHUNK_SIZE)) {
    // One failed request must not cost the chunks after it.
    try {
      const { data } = await postExpo<{ data: ExpoResult[] }>(EXPO_SEND_URL, part, fetcher);
      const dead: string[] = [];
      const tickets: { id: string; token: string }[] = [];
      // Results come back in the order the messages were sent.
      data.forEach((result, i) => {
        if (result.status === 'ok' && result.id) {
          tickets.push({ id: result.id, token: part[i].to });
        } else if (result.details?.error === 'DeviceNotRegistered') {
          dead.push(part[i].to);
        }
      });
      await deleteTokens(db, dead);
      for (const group of chunks(tickets, TICKETS_PER_STATEMENT)) {
        await db
          .prepare(
            `INSERT OR IGNORE INTO push_tickets (ticket_id, token)
             VALUES ${group.map(() => '(?, ?)').join(', ')}`,
          )
          .bind(...group.flatMap((t) => [t.id, t.token]))
          .run();
      }
    } catch (err) {
      console.error('[push] send failed:', err);
    }
  }
}

/** Sends every unclaimed notification. Returns how many messages went to Expo. */
export async function sendPendingPushes(
  db: D1Database,
  fetcher: Fetcher = defaultFetcher,
): Promise<number> {
  let sent = 0;
  for (;;) {
    const rows = await claim(db);
    if (rows.length === 0) return sent;

    const tokens = await tokensFor(db, [...new Set(rows.map((r) => r.user_id))]);
    const messages = rows.flatMap((row) =>
      (tokens.get(row.user_id) ?? []).map((to) => ({
        to,
        title: row.title,
        body: row.subtitle ?? undefined,
        data: {
          type: row.type,
          eventId: row.event_id ?? undefined,
          orgId: row.org_id ?? undefined,
          notificationId: row.id,
        },
      })),
    );
    await deliver(db, messages, fetcher);
    sent += messages.length;
    if (rows.length < CLAIM_LIMIT) return sent;
  }
}

/**
 * Asks Expo what became of earlier sends and drops tokens for apps that are
 * gone. Receipts take a while to exist and Expo keeps them about a day.
 */
export async function checkPushReceipts(
  db: D1Database,
  fetcher: Fetcher = defaultFetcher,
): Promise<void> {
  await db.prepare(`DELETE FROM push_tickets WHERE created_at < datetime('now', '-1 day')`).run();

  const { results } = await db
    .prepare(
      `SELECT ticket_id, token FROM push_tickets
        WHERE created_at <= datetime('now', '-15 minutes')
        ORDER BY created_at LIMIT 1000`,
    )
    .all<{ ticket_id: string; token: string }>();
  if (results.length === 0) return;

  const { data } = await postExpo<{ data: Record<string, ExpoResult> }>(
    EXPO_RECEIPTS_URL,
    { ids: results.map((r) => r.ticket_id) },
    fetcher,
  );
  const answered = results.filter((r) => data[r.ticket_id]);
  await deleteTokens(
    db,
    answered
      .filter((r) => data[r.ticket_id].details?.error === 'DeviceNotRegistered')
      .map((r) => r.token),
  );
  for (const part of chunks(answered, IDS_PER_STATEMENT)) {
    await db
      .prepare(`DELETE FROM push_tickets WHERE ticket_id IN (${marks(part.length)})`)
      .bind(...part.map((r) => r.ticket_id))
      .run();
  }
}
