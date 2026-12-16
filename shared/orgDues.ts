// Org dues TRACKING (LOOP-340). Loop never moves money.
//
// Frame: My Orgs "NEEDS YOU" row "AIAA dues – $20 · Due Fri – covers Fall
// semester · Pay" (10463:39415). The decision behind the whole feature: Loop
// is not a payment processor and takes no card details, so "Pay" opens the
// org's OWN link (Venmo, a Google Form, their website) through the app's
// external-link warning, and an officer marks the member paid by hand once the
// money shows up wherever the org collects it. Nothing here can confirm a
// payment, and nothing pretends to.
//
// Shared so the console form, the server validator and the member row agree
// on the limits and the wording. Dependency-free, as shared/ requires.

/** $1,000.00 -- far above any club's dues; a typo guard, not a policy. */
export const MAX_DUES_CENTS = 100_000;

/** "Fall semester", "2026-27": what the dues cover. */
export const MAX_DUES_LABEL = 40;

/**
 * Parse what an officer typed ("20", "$20", "20.5", "20.50") into cents, or
 * null when it is not a positive amount with at most two decimals within
 * MAX_DUES_CENTS. Integer cents end to end: no float ever holds money.
 */
export function parseDuesAmount(input: string): number | null {
  const m = /^\s*\$?\s*(\d{1,6})(?:\.(\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return cents > 0 && cents <= MAX_DUES_CENTS ? cents : null;
}

/** 2000 -> "$20", 2050 -> "$20.50". Whole dollars drop the ".00", as the frame does. */
export function formatDuesAmount(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0
    ? `$${dollars.toLocaleString('en-US')}`
    : `$${dollars.toLocaleString('en-US')}.${String(rest).padStart(2, '0')}`;
}

/** A calendar date, "2026-12-18". Dues are due on a day, not at an instant. */
export function isDuesDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, mo, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Due today", "Due tomorrow", "Due Fri" (within a week), "Due Dec 20",
 * "Overdue". `today` is the viewer's LOCAL calendar date as YYYY-MM-DD, so a
 * date-only due date is compared day to day and never shifts by a timezone.
 */
export function describeDueDate(dueDate: string | null, today: string): string | null {
  if (!dueDate || !isDuesDate(dueDate) || !isDuesDate(today)) return null;
  const toDay = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86_400_000;
  };
  const diff = toDay(dueDate) - toDay(today);
  if (diff < 0) return 'Overdue';
  if (diff === 0) return 'Due today';
  if (diff === 1) return 'Due tomorrow';
  const [y, m, d] = dueDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (diff < 7) return `Due ${WEEKDAYS[dt.getUTCDay()]}`;
  return `Due ${MONTHS[m - 1]} ${d}`;
}
