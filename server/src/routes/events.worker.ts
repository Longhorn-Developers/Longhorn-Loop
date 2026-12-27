// Events routes for Cloudflare Worker
import { Hono } from 'hono';
import { parseStoredAvatarConfig } from '../../../shared/avatar';
import {
  MAX_BENEFIT_COUNT,
  MAX_BENEFIT_NAME_LENGTH,
  normalizeBenefitName,
} from '../../../shared/eventBenefits';
import { EVENT_TYPE_IDS, isEventType, type EventTypeId } from '../../../shared/eventTypes';
import {
  MAX_EVENT_CAPACITY,
  isRsvpStatus,
  parseWritableEventStatus,
  type RsvpStatus,
  type WritableEventStatus,
} from '../../../shared/eventStatus';
import { presentEventDates } from '../lib/eventVisibility';
import { checkExternalUrlInput } from '../../../shared/externalUrl';
import { isDifferentLocation } from '../../../shared/eventLocationChange';
import { BUCKET_ID_SET, TAXONOMY_BUCKETS } from '../../../shared/taxonomy';
import { isViewSource } from '../../../shared/orgInsights';
import { MAX_SERIES_OCCURRENCES } from '../../../shared/eventRecurrence';
import { classifyAspectRatio, parseImageDimensions } from '../events/normalize';
import type { ImageAspectRatio } from '../events/types';
import { blockedAuthorFilter, blockedUserFilter, isBlockedBetween } from '../lib/blocks';
import { imageUploadProblem, isFileLike, putImageBytes } from '../lib/images';
import { parsePointCategoryId } from '../lib/orgPoints';
import { getAuthUser, getUserId } from '../lib/utils';
import { sendReportAlert } from '../lib/reportAlert';
import { checkinWindow } from '../lib/checkinToken';
import { isCronAuthorized } from '../lib/cronAuth';
import { notifyFollowersOfNewEvent } from '../lib/orgFollowerNotifications';
import { describeEventChanges, notifyEventChanged } from '../lib/eventChangeNotifications';
import { getEventAudience, notifyUsers } from '../lib/eventAudience';
import { moderate } from '../lib/moderation';
import { initialState, isEnforcing } from '../lib/moderation/config';
import { getState, moderationFor } from '../lib/moderation/state';
import { EVENT_IN_FEEDS, EVENT_NOT_HIDDEN, isHiddenState } from '../lib/moderation/visibility';
import type { ModerationResult, ModerationState } from '../../../shared/moderation';
import { notifyHeadcountMilestone } from '../lib/orgHeadcountNotifications';
import { isNonPhysicalLocation, resolveBuilding } from '../lib/utBuildings';
import { getManualScraper, SCRAPERS } from '../scrapers/registry';
import type { Env } from '../worker';
import { SQL_NOW_ISO } from '../lib/eventDatetime';

export const eventRoutes = new Hono<{ Bindings: Env }>();

// Once an event has this many reports it's filtered from feeds globally.
//
// Exported so the caller's own collections -- Saved (routes/saved.worker.ts)
// and the profile's Going / Saved tabs (routes/users.worker.ts) -- hide at the
// same count as the event page below. Those lists used to skip the report
// filter entirely, so an event hidden from every feed and 404ing on its own
// page still sat in your Saved list as a card that opened onto "not found".
// (feed.worker.ts keeps its own copy of the 5; keep the two in step.)
export const REPORT_HIDE_THRESHOLD = 5;

const REPORT_REASONS = new Set(['violent_harmful', 'misinformation', 'troll_spam', 'other']);
const USER_CREATED_SOURCE = 'user_created';
const MAX_TITLE_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_LOCATION_LENGTH = 200;
const MAX_URL_LENGTH = 2048;
const MAX_CATEGORY_COUNT = 20;
const MAX_CATEGORY_NAME_LENGTH = 120;
const EXPIRES_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const ISO_8601_WITH_TIMEZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const VALID_IMAGE_ASPECT_RATIOS = new Set<ImageAspectRatio>([
  'vertical',
  'square',
  'horizontal',
  'none',
]);
const THEME_BY_DISCOVERY_BUCKET: Record<string, string> = {
  music: 'Music',
  arts: 'Arts',
  sports: 'Sports',
  food: 'Social',
  tech: 'Technology',
  education: 'Academic',
  learning: 'Academic',
  outdoors: 'Outdoors',
  gaming: 'Social',
  social: 'Social',
  health: 'Health',
  shopping: 'Social',
  business: 'Business',
  performing: 'Arts',
  travel: 'Social',
  pets: 'Social',
  home: 'Social',
  nightlife: 'Social',
  science: 'Academic',
  spirituality: 'Spirituality',
};

type ValidationErrors = Record<string, string>;
type CreateEventBody = Record<string, unknown>;

type AuthDbUser = {
  id: number;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
};

type NormalizedCategory = {
  id: string;
  name: string | null;
};

type ImageFields = {
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  imageAspectRatio: ImageAspectRatio;
  imageMimeType: string | null;
  imageAltText: string | null;
};

async function getUserByEmail(db: D1Database, email: string): Promise<AuthDbUser | null> {
  const row = await db
    .prepare('SELECT id, email, first_name, last_name FROM users WHERE email = ?')
    .bind(email)
    .first();
  if (!row) return null;
  return {
    id: row.id as number,
    email: row.email as string,
    first_name: (row.first_name as string | null | undefined) ?? null,
    last_name: (row.last_name as string | null | undefined) ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readStringField(body: CreateEventBody, keys: string[]): string | null {
  for (const key of keys) {
    const value = cleanString(body[key]);
    if (value !== null) return value;
  }
  return null;
}

/**
 * Whether the caller actually mentioned a field.
 *
 * PATCH needs this and POST does not: readStringField answers "is there a
 * usable value here", which collapses "absent" and "present but empty" into
 * the same null. A partial update has to tell those apart — omitting
 * `description` must leave the column alone, while sending `description: ""`
 * is a deliberate clear.
 */
function hasField(body: CreateEventBody, keys: string[]): boolean {
  return keys.some((key) => Object.prototype.hasOwnProperty.call(body, key));
}

/** Request keys for the event's points category (LOOP-369). */
const POINT_CATEGORY_KEYS = ['point_category_id', 'pointCategoryId'];

/** Request keys for the wizard's event type (LOOP-274). */
const EVENT_TYPE_KEYS = ['event_type', 'eventType'];

/**
 * The Create Event wizard's "Event type" answer (LOOP-274).
 *
 * Absent, null or "" all mean "no type", which is NULL in the column and
 * sends the profile chip filter back to event_tags -- the same state every
 * scraped event is in. Anything else must be an id from shared/eventTypes.ts:
 * an unknown value is rejected rather than stored, because a stray string in
 * event_type would hide the event from every chip but All (it is non-NULL, so
 * the tag fallback no longer applies, and it matches no type list).
 */
function parseEventType(body: CreateEventBody, errors: ValidationErrors): EventTypeId | null {
  const raw = readStringField(body, EVENT_TYPE_KEYS);
  if (raw === null) {
    // readStringField skips non-strings, which would quietly turn
    // `event_type: 3` into "no type". Say so instead.
    const junk = EVENT_TYPE_KEYS.some((key) => {
      const value = body[key];
      return value !== undefined && value !== null && typeof value !== 'string';
    });
    if (junk) errors.event_type = `Must be one of: ${EVENT_TYPE_IDS.join(', ')}`;
    return null;
  }
  if (!isEventType(raw)) {
    errors.event_type = `Must be one of: ${EVENT_TYPE_IDS.join(', ')}`;
    return null;
  }
  return raw;
}

/**
 * events.capacity (LOOP-360). Absent, null or "" mean "no limit" (NULL).
 * Anything else must be a whole number in 1..MAX_EVENT_CAPACITY -- 0 is
 * rejected rather than read as "no limit", because an officer who typed 0
 * meant something and it is not obvious what.
 *
 * Not readIntegerField: that folds junk into null, which here would silently
 * clear a capacity the caller was trying to set.
 */
function parseCapacity(body: CreateEventBody, errors: ValidationErrors): number | null {
  const raw = body.capacity;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string' && raw.trim().length === 0) return null;
  const value =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isInteger(value) || value < 1 || value > MAX_EVENT_CAPACITY) {
    errors.capacity = `Must be a whole number from 1 to ${MAX_EVENT_CAPACITY}`;
    return null;
  }
  return value;
}

/**
 * The status a create body asks for (LOOP-360). Omitted means a normal,
 * published event -- what every client before drafts sends.
 */
function parseCreateStatus(body: CreateEventBody, errors: ValidationErrors): WritableEventStatus {
  const raw = body.status;
  if (raw === undefined || raw === null || raw === '') return 'active';
  const parsed = parseWritableEventStatus(raw);
  if (!parsed) {
    errors.status = "Must be 'active' or 'draft'";
    return 'active';
  }
  return parsed;
}

function readIntegerField(body: CreateEventBody, keys: string[]): number | null {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function readNumberField(body: CreateEventBody, keys: string[]): number | null {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function parseRequiredString(
  body: CreateEventBody,
  keys: string[],
  field: string,
  maxLength: number,
  errors: ValidationErrors,
): string | null {
  const value = readStringField(body, keys);
  if (!value) {
    errors[field] = 'Required';
    return null;
  }
  if (value.length > maxLength) {
    errors[field] = `Must be ${maxLength} characters or fewer`;
    return null;
  }
  return value;
}

function parseOptionalString(
  body: CreateEventBody,
  keys: string[],
  field: string,
  maxLength: number,
  errors: ValidationErrors,
): string | null {
  const value = readStringField(body, keys);
  if (!value) return null;
  if (value.length > maxLength) {
    errors[field] = `Must be ${maxLength} characters or fewer`;
    return null;
  }
  return value;
}

function parseIsoDatetime(
  value: string | null,
  field: string,
  required: boolean,
  errors: ValidationErrors,
): string | null {
  if (!value) {
    if (required) errors[field] = 'Required';
    return null;
  }
  if (!ISO_8601_WITH_TIMEZONE.test(value)) {
    errors[field] = 'Must be an ISO 8601 datetime with timezone';
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    errors[field] = 'Must be a valid datetime';
    return null;
  }
  // toISOString is the stored format for every event datetime (LOOP-296,
  // lib/eventDatetime.ts): fixed-width UTC, so TEXT order is time order.
  return parsed.toISOString();
}

function computeExpiresAt(endDatetime: string, startDatetime: string): string {
  const base = endDatetime || startDatetime;
  return new Date(new Date(base).getTime() + EXPIRES_AFTER_MS).toISOString();
}

/** One date of a series, normalized to the stored ISO format. */
type Occurrence = { start: string; end: string };

/**
 * The `occurrences` field of POST /events/create (LOOP-399): every date of a
 * series, as [{ start_datetime, end_datetime }]. null when the field is
 * absent, which is the single-event request every client before LOOP-399
 * sends and which stays exactly as it was.
 *
 * Strict rather than forgiving, because each entry becomes a public event
 * page and a notification-worthy post:
 *   - 1 to MAX_SERIES_OCCURRENCES entries. The cap is the SAME constant the
 *     wizard's expansion stops at (shared/eventRecurrence.ts), so the client
 *     can never list a date the server refuses -- and a hand-rolled request
 *     cannot use the endpoint to write hundreds of rows in one call.
 *   - every entry needs both ends, each a zoned ISO datetime (the same rule as
 *     the top-level fields), end on or after start.
 *   - no two entries may start at the same instant. That is never what an
 *     officer meant -- it is a client bug or a double-tap -- and silently
 *     dropping one would make the response's id count disagree with what the
 *     client asked for.
 * Returned sorted by start, so the first row written (and the one the
 * follower notification names) is the earliest date whatever order arrived.
 */
function parseOccurrences(body: CreateEventBody, errors: ValidationErrors): Occurrence[] | null {
  const raw = body.occurrences;
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    errors.occurrences = 'Must be an array';
    return null;
  }
  if (raw.length === 0) {
    errors.occurrences = 'Must include at least one date';
    return null;
  }
  if (raw.length > MAX_SERIES_OCCURRENCES) {
    errors.occurrences = `Must include ${MAX_SERIES_OCCURRENCES} dates or fewer`;
    return null;
  }

  const out: Occurrence[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      errors.occurrences = 'Each date must be an object with start_datetime and end_datetime';
      return null;
    }
    // A scratch error bag: parseIsoDatetime writes under the field name it is
    // given, and one message for the whole array reads better than fifty-two.
    const itemErrors: ValidationErrors = {};
    const start = parseIsoDatetime(
      readStringField(item, ['start_datetime', 'startDatetime']),
      'start',
      true,
      itemErrors,
    );
    const end = parseIsoDatetime(
      readStringField(item, ['end_datetime', 'endDatetime']),
      'end',
      true,
      itemErrors,
    );
    if (!start || !end) {
      errors.occurrences = 'Each date needs an ISO 8601 start_datetime and end_datetime';
      return null;
    }
    if (Date.parse(end) < Date.parse(start)) {
      errors.occurrences = 'Each end_datetime must be on or after its start_datetime';
      return null;
    }
    out.push({ start, end });
  }

  // Stored format is fixed-width UTC, so string order is time order.
  out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  for (let i = 1; i < out.length; i += 1) {
    if (out[i].start === out[i - 1].start) {
      errors.occurrences = 'Two dates start at the same time';
      return null;
    }
  }
  return out;
}

function truncateLocation(location: string | null): string | null {
  if (!location) return null;
  if (location.length <= 40) return location;
  return `${location.slice(0, 37)}...`;
}

// Scheme-less input is normalised to https:// rather than refused (LOOP-282).
// A tester pasted "texasperformingarts.evenue.net" as their RSVP and got
// 'Must be a valid URL' -- `new URL()` throws without a scheme -- so the only
// way to post was to know to type the prefix. checkExternalUrlInput is the
// same rule the client applies while typing and the event page applies before
// opening a link, so all three agree on what a web address is; `new URL()`
// then only canonicalises.
function validateUrl(value: string | null, field: string, errors: ValidationErrors): string | null {
  if (!value) return null;
  if (value.length > MAX_URL_LENGTH) {
    errors[field] = `Must be ${MAX_URL_LENGTH} characters or fewer`;
    return null;
  }
  const checked = checkExternalUrlInput(value);
  if (checked.kind === 'empty') return null;
  if (checked.kind === 'invalid') {
    errors[field] = checked.reason;
    return null;
  }
  try {
    const url = new URL(checked.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      errors[field] = 'Must be an http or https URL';
      return null;
    }
    return url.toString();
  } catch {
    errors[field] = 'Must be a valid URL';
    return null;
  }
}

function slugifyCategoryId(name: string, index: number): string {
  const slug = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `category-${index + 1}`;
}

function normalizeCategories(
  body: CreateEventBody,
  errors: ValidationErrors,
): NormalizedCategory[] {
  const raw = body.categories ?? body.interestTags ?? body.interest_tags;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.categories = 'Must be an array';
    return [];
  }
  if (raw.length > MAX_CATEGORY_COUNT) {
    errors.categories = `Must include ${MAX_CATEGORY_COUNT} categories or fewer`;
    return [];
  }

  const categories: NormalizedCategory[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    let id: string | null = null;
    let name: string | null = null;

    if (typeof item === 'string') {
      name = cleanString(item);
      id = name ? slugifyCategoryId(name, index) : null;
    } else if (isRecord(item)) {
      name =
        readStringField(item, ['name', 'category_name', 'categoryName', 'label']) ??
        readStringField(item, ['id', 'category_id', 'categoryId']);
      id = readStringField(item, ['id', 'category_id', 'categoryId']);
      if (!id && name) id = slugifyCategoryId(name, index);
    }

    if (!id) {
      errors.categories = 'Each category must be a string or include an id/name';
      return;
    }
    if (id.length > MAX_CATEGORY_NAME_LENGTH || (name && name.length > MAX_CATEGORY_NAME_LENGTH)) {
      errors.categories = `Category values must be ${MAX_CATEGORY_NAME_LENGTH} characters or fewer`;
      return;
    }

    const dedupeKey = id.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      categories.push({ id, name });
    }
  });

  return errors.categories ? [] : categories;
}

/**
 * Perks, for `event_benefits`.
 *
 * Deliberately looser than normalizeCategories: a benefit is a bare string
 * with no id to slugify, and the vocabulary is HornsLink's rather than ours
 * (see shared/eventBenefits.ts). Anything within the caps is accepted, so a
 * value the scraper already writes stays writable from the app.
 *
 * Deduplicated case-insensitively even though case is preserved on the way in
 * — "Free Food" and "free food" are one perk, and the UNIQUE(event_id,
 * benefit_name) index would not catch that pair.
 */
function normalizeBenefits(body: CreateEventBody, errors: ValidationErrors): string[] {
  const raw = body.benefits ?? body.perks;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.benefits = 'Must be an array';
    return [];
  }
  if (raw.length > MAX_BENEFIT_COUNT) {
    errors.benefits = `Must include ${MAX_BENEFIT_COUNT} perks or fewer`;
    return [];
  }

  const benefits: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = normalizeBenefitName(item);
    if (!name) {
      errors.benefits = 'Each perk must be a non-empty string';
      return [];
    }
    if (name.length > MAX_BENEFIT_NAME_LENGTH) {
      errors.benefits = `Perk values must be ${MAX_BENEFIT_NAME_LENGTH} characters or fewer`;
      return [];
    }
    const dedupeKey = name.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      benefits.push(name);
    }
  }

  return benefits;
}

/** Write the perk set for an event. Callers own the delete-first when editing. */
async function insertBenefits(db: D1Database, eventId: number, benefits: string[]): Promise<void> {
  for (const benefit of benefits) {
    await db
      .prepare(`INSERT OR IGNORE INTO event_benefits (event_id, benefit_name) VALUES (?, ?)`)
      .bind(eventId, benefit)
      .run();
  }
}

function normalizeAspectRatio(
  raw: string | null,
  width: number | null,
  height: number | null,
  hasImage: boolean,
  errors: ValidationErrors,
): ImageAspectRatio {
  if (raw) {
    if (VALID_IMAGE_ASPECT_RATIOS.has(raw as ImageAspectRatio)) return raw as ImageAspectRatio;
    errors.image_aspect_ratio = 'Must be vertical, square, horizontal, or none';
  }
  return classifyAspectRatio(width, height, hasImage);
}

function parseImageUrlFields(
  imageUrl: string | null,
  metadata: CreateEventBody,
  errors: ValidationErrors,
): ImageFields {
  const validatedUrl = validateUrl(imageUrl, 'image_url', errors);
  if (!validatedUrl) {
    return {
      imageUrl: null,
      imageWidth: null,
      imageHeight: null,
      imageAspectRatio: 'none',
      imageMimeType: null,
      imageAltText: null,
    };
  }

  const imageWidth = readIntegerField(metadata, ['image_width', 'imageWidth', 'width']);
  const imageHeight = readIntegerField(metadata, ['image_height', 'imageHeight', 'height']);
  const imageMimeType = parseOptionalString(
    metadata,
    ['image_mime_type', 'imageMimeType', 'mime_type', 'mimeType'],
    'image_mime_type',
    100,
    errors,
  );
  const imageAltText = parseOptionalString(
    metadata,
    ['image_alt_text', 'imageAltText', 'alt_text', 'altText'],
    'image_alt_text',
    250,
    errors,
  );
  const imageAspectRatio = normalizeAspectRatio(
    readStringField(metadata, [
      'image_aspect_ratio',
      'imageAspectRatio',
      'aspect_ratio',
      'aspectRatio',
    ]),
    imageWidth,
    imageHeight,
    true,
    errors,
  );

  return {
    imageUrl: validatedUrl,
    imageWidth,
    imageHeight,
    imageAspectRatio,
    imageMimeType,
    imageAltText,
  };
}

function parseDataImage(
  input: string,
  fallbackMimeType: string | null,
): {
  bytes: Uint8Array;
  mimeType: string;
} | null {
  const dataUriMatch = input.match(/^data:([^;,]+);base64,(.+)$/);
  const mimeType = dataUriMatch?.[1] ?? fallbackMimeType;
  const base64 = dataUriMatch?.[2] ?? input;
  if (!mimeType) return null;

  try {
    const binary = atob(base64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { bytes, mimeType };
  } catch {
    return null;
  }
}

async function storeImageBytes(
  env: Env,
  userId: number,
  bytes: Uint8Array,
  mimeType: string,
  filename: string | null,
  altText: string | null,
  errors: ValidationErrors,
): Promise<ImageFields> {
  const problem = imageUploadProblem(env.EVENT_IMAGES, mimeType, bytes.byteLength);
  if (problem) {
    errors.image = problem;
  } else if (!env.EVENT_IMAGE_PUBLIC_BASE_URL) {
    errors.image = 'Image public URL base is not configured';
  }

  if (errors.image) {
    return {
      imageUrl: null,
      imageWidth: null,
      imageHeight: null,
      imageAspectRatio: 'none',
      imageMimeType: null,
      imageAltText: null,
    };
  }

  // Storage is lib/images.ts's putImageBytes, shared with point-request
  // proof photos (LOOP-373); this function adds the public URL and dimensions.
  const key = await putImageBytes(
    env.EVENT_IMAGES!,
    `events/user-created/${userId}`,
    bytes,
    mimeType,
    filename,
    { createdByUserId: String(userId) },
  );

  const dimensions = parseImageDimensions(bytes);
  const imageWidth = dimensions?.width ?? null;
  const imageHeight = dimensions?.height ?? null;
  const publicBaseUrl = env.EVENT_IMAGE_PUBLIC_BASE_URL!.replace(/\/+$/g, '');

  return {
    imageUrl: `${publicBaseUrl}/${key}`,
    imageWidth,
    imageHeight,
    imageAspectRatio: classifyAspectRatio(imageWidth, imageHeight, true, 0.05),
    imageMimeType: mimeType,
    imageAltText: altText,
  };
}

/** Body keys that arrive as a JSON array (or a comma list) inside multipart. */
const ARRAY_FORM_KEYS = new Set([
  'categories',
  'interestTags',
  'interest_tags',
  'benefits',
  'perks',
  // A series' dates (LOOP-399): a JSON array of { start_datetime,
  // end_datetime }. Never a comma list -- the fallback below would split an
  // object into nonsense, which parseOccurrences then rejects as malformed.
  'occurrences',
]);

function assignFormField(body: CreateEventBody, key: string, value: string): void {
  if (ARRAY_FORM_KEYS.has(key)) {
    try {
      body[key] = JSON.parse(value);
      return;
    } catch {
      body[key] = value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      return;
    }
  }
  body[key] = value;
}

async function readCreateEventBody(request: Request): Promise<{
  body: CreateEventBody | null;
  uploadedImage: File | null;
  malformed: boolean;
}> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) return { body: null, uploadedImage: null, malformed: true };

    const body: CreateEventBody = {};
    let uploadedImage: File | null = null;
    for (const [key, value] of form.entries()) {
      if (isFileLike(value)) {
        if (key === 'image' && value.size > 0) uploadedImage = value;
      } else {
        assignFormField(body, key, value);
      }
    }
    return { body, uploadedImage, malformed: false };
  }

  const parsed = await request.json().catch(() => null);
  if (!isRecord(parsed)) return { body: null, uploadedImage: null, malformed: true };
  return { body: parsed, uploadedImage: null, malformed: false };
}

async function resolveImageFields(
  env: Env,
  userId: number,
  body: CreateEventBody,
  uploadedImage: File | null,
  errors: ValidationErrors,
): Promise<ImageFields> {
  const empty: ImageFields = {
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    imageAspectRatio: 'none',
    imageMimeType: null,
    imageAltText: null,
  };

  if (uploadedImage) {
    const bytes = new Uint8Array(await uploadedImage.arrayBuffer());
    const altText = parseOptionalString(
      body,
      ['image_alt_text', 'imageAltText', 'alt_text', 'altText'],
      'image_alt_text',
      250,
      errors,
    );
    if (Object.keys(errors).length > 0) return empty;
    return storeImageBytes(
      env,
      userId,
      bytes,
      uploadedImage.type || 'application/octet-stream',
      uploadedImage.name,
      altText,
      errors,
    );
  }

  const image = body.image;
  if (isRecord(image)) {
    const imageUrl = readStringField(image, ['url', 'image_url', 'imageUrl']);
    if (imageUrl) return parseImageUrlFields(imageUrl, image, errors);

    const imageData = readStringField(image, ['data', 'base64', 'base64_data', 'base64Data']);
    if (imageData) {
      const parsed = parseDataImage(
        imageData,
        readStringField(image, ['mime_type', 'mimeType', 'image_mime_type', 'imageMimeType']),
      );
      if (!parsed) {
        errors.image = 'Must include valid base64 image data and a MIME type';
        return empty;
      }
      return storeImageBytes(
        env,
        userId,
        parsed.bytes,
        parsed.mimeType,
        readStringField(image, ['filename', 'fileName', 'name']),
        readStringField(image, ['alt_text', 'altText', 'image_alt_text', 'imageAltText']),
        errors,
      );
    }
  }

  if (typeof image === 'string') {
    const imageString = image.trim();
    if (imageString.length > 0) {
      if (imageString.startsWith('data:')) {
        const parsed = parseDataImage(
          imageString,
          readStringField(body, ['image_mime_type', 'imageMimeType']),
        );
        if (!parsed) {
          errors.image = 'Must include valid base64 image data and a MIME type';
          return empty;
        }
        return storeImageBytes(env, userId, parsed.bytes, parsed.mimeType, null, null, errors);
      }
      return parseImageUrlFields(imageString, body, errors);
    }
  }

  const imageBase64 = readStringField(body, ['image_base64', 'imageBase64']);
  if (imageBase64) {
    const parsed = parseDataImage(
      imageBase64,
      readStringField(body, ['image_mime_type', 'imageMimeType']),
    );
    if (!parsed) {
      errors.image = 'Must include valid base64 image data and a MIME type';
      return empty;
    }
    return storeImageBytes(env, userId, parsed.bytes, parsed.mimeType, null, null, errors);
  }

  const imageUrl = readStringField(body, ['image_url', 'imageUrl']);
  if (imageUrl) return parseImageUrlFields(imageUrl, body, errors);

  return empty;
}

/**
 * Resolve the org an event is being posted as (LOOP-281).
 *
 * The create wizard's first step lets an admin or editor post as one of their
 * orgs, and the row has always had a `host_organization_id` column for it --
 * GET /orgs/:orgId/events filters on nothing else. Until this function the
 * INSERT simply never populated it, so an org-posted event went in with a NULL
 * org and the console that exists to manage it could not see it. Same shape as
 * LOOP-259 (event_benefits) and LOOP-261 (organizations.bio): a column that
 * everything downstream reads and the create path never wrote.
 *
 * Membership is re-checked here rather than trusted from the client. /orgs/mine
 * is what populates the picker, but a request is a request: without this check
 * any authenticated user could attribute an event to any org by id, which puts
 * a post on a real org's public profile.
 *
 * Both roles may post. `editor` exists to let someone publish events without
 * being handed the ability to change membership, so restricting this to `admin`
 * would empty the role of its purpose.
 *
 * Returns the org's id AND its canonical name: `host_organization_name` is
 * denormalized onto the event for the feed cards, and reading it from the
 * organizations row keeps it from being whatever display string the caller's
 * cached /orgs/mine response happened to hold.
 */
async function resolveHostOrganization(
  db: D1Database,
  body: CreateEventBody,
  userId: number,
  errors: ValidationErrors,
): Promise<{ id: number; name: string } | null> {
  // Presence is checked before parsing, and NOT with readStringField /
  // readNumberField: both fold "absent" and "unparseable" into null, and those
  // have to differ here. Absent means the user chose to post personally, which
  // is valid; unparseable means a request naming an org we can't resolve,
  // which must fail rather than quietly posting under the caller's own name
  // and reproducing the bug this function exists to fix.
  //
  // Both shapes arrive in practice: the create wizard posts multipart, where
  // every field is text, while the route also accepts JSON, where the id is a
  // number.
  const raw =
    body.host_organization_id ?? body.hostOrganizationId ?? body.org_id ?? body.orgId ?? null;
  if (raw === null || (typeof raw === 'string' && raw.trim().length === 0)) return null;

  const orgId = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(orgId) || orgId <= 0) {
    errors.host_organization_id = 'Must be a valid organization id';
    return null;
  }

  const row = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name
         FROM org_members m
         JOIN organizations o ON o.id = m.org_id
        WHERE m.org_id = ? AND m.user_id = ? AND o.deleted_at IS NULL`,
    )
    .bind(orgId, userId)
    .first<{ id: number; name: string | null }>();

  // Deliberately the same message for "no such org" and "not your org": the
  // picker only ever offers orgs the caller belongs to, so either answer means
  // a request the app would not have made, and distinguishing them turns this
  // endpoint into a membership oracle.
  if (!row) {
    errors.host_organization_id = 'You are not a member of that organization';
    return null;
  }

  return { id: row.id, name: (row.name ?? '').trim() };
}

function getHostName(body: CreateEventBody, user: AuthDbUser): string {
  const poster = body.poster;
  if (isRecord(poster)) {
    const posterName = readStringField(poster, ['name']);
    if (posterName) return posterName;
  }

  const name = [user.first_name, user.last_name]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
  return name || user.email;
}

async function getCreatedEvent(
  db: D1Database,
  eventId: number,
): Promise<Record<string, unknown> | null> {
  const event = await db
    .prepare(
      `SELECT e.*, o.profile_picture as org_profile_picture
       FROM events e
       LEFT JOIN organizations o ON e.host_organization_id = o.id
       WHERE e.id = ?`,
    )
    .bind(eventId)
    .first();

  if (!event) return null;

  const categories = await db
    .prepare('SELECT category_id, category_name FROM event_categories WHERE event_id = ?')
    .bind(eventId)
    .all();

  const benefits = await db
    .prepare('SELECT benefit_name FROM event_benefits WHERE event_id = ?')
    .bind(eventId)
    .all();

  return {
    ...presentEventDates(event),
    categories: categories.results.map((category: any) => ({
      id: category.category_id,
      name: category.category_name,
    })),
    benefits: benefits.results.map((benefit: any) => benefit.benefit_name),
  };
}

// Returns a SQL fragment + params that hide events the caller already
// reported, any event over the global threshold, and (LOOP-180) any event
// posted by someone the caller has blocked or who has blocked the caller.
function buildVisibilityFilter(userId: number | null): {
  sql: string;
  params: any[];
} {
  const params: any[] = [REPORT_HIDE_THRESHOLD];
  let sql = `
    AND (
      SELECT COUNT(*) FROM event_reports er WHERE er.event_id = e.id
    ) < ?
  `;
  if (userId !== null) {
    sql += `
      AND NOT EXISTS (
        SELECT 1 FROM event_reports er2
        WHERE er2.event_id = e.id AND er2.user_id = ?
      )
    `;
    params.push(userId);
  }

  const blocked = blockedAuthorFilter(userId);
  sql += blocked.sql;
  params.push(...blocked.params);

  return { sql, params };
}

/** Everything about a created event except its dates, shared by every row of a series. */
type EventInsertRow = {
  userId: number;
  title: string;
  description: string | null;
  venueType: string;
  locationShort: string | null;
  locationFull: string | null;
  latitude: number | null;
  longitude: number | null;
  hostOrgId: number | null;
  hostName: string;
  eventUrl: string | null;
  rsvpUrl: string | null;
  image: ImageFields;
  theme: string | null;
  eventType: string | null;
  status: string;
  capacity: number | null;
  pointCategoryId: number | null;
  moderationState: ModerationState;
};

/**
 * The events INSERT for one row. 31 bound parameters -- well inside D1's 100
 * per statement -- which is why a series is N of these in a batch rather than
 * one multi-row VALUES list (52 rows x 31 would be 1,612).
 *
 * Every row gets its own source_event_id: UNIQUE(source, source_event_id) is
 * the scrapers' upsert key and must stay one-per-row.
 */
function eventInsertStatement(
  db: D1Database,
  row: EventInsertRow,
  startDatetime: string | null,
  endDatetime: string | null,
  seriesId: string | null,
): D1PreparedStatement {
  // An undated draft has nothing to expire from; the cleanup job's
  // EXPIRED_CONDITION reads NULL as "not expired", so it is left alone until
  // it is published with a date.
  const expiresAt = startDatetime
    ? computeExpiresAt(endDatetime ?? startDatetime, startDatetime)
    : null;
  return db
    .prepare(
      `INSERT INTO events (
         source, source_event_id, title, description,
         start_datetime, end_datetime, venue_type, location_short, location_full,
         latitude, longitude, host_organization_id, host_organization_name,
         event_url, rsvp_url,
         image_url, image_width, image_height,
         image_aspect_ratio, image_mime_type, image_alt_text,
         theme, visibility, rsvp_total, expires_at,
         created_by_user_id, event_type, status, capacity, point_category_id,
         series_id, moderation_state
       ) VALUES (
         ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?,
         ?, ?, ?,
         ?, 'Public', 0, ?,
         ?, ?, ?, ?, ?,
         ?, ?
       )`,
    )
    .bind(
      USER_CREATED_SOURCE,
      `user-${row.userId}-${crypto.randomUUID()}`,
      row.title,
      row.description,
      // '' for an undated draft: start_datetime is NOT NULL (migration 0028).
      startDatetime ?? '',
      endDatetime,
      row.venueType,
      row.locationShort,
      row.locationFull,
      row.latitude,
      row.longitude,
      row.hostOrgId,
      row.hostName,
      row.eventUrl,
      row.rsvpUrl,
      row.image.imageUrl,
      row.image.imageWidth,
      row.image.imageHeight,
      row.image.imageAspectRatio,
      row.image.imageMimeType,
      row.image.imageAltText,
      row.theme,
      expiresAt,
      row.userId,
      row.eventType,
      row.status,
      row.capacity,
      row.pointCategoryId,
      seriesId,
      row.moderationState,
    );
}

/**
 * Feed ranking reads event_tags, not event_categories. Scraped events get
 * tagged by the classifier at ingest; user-created events are hand-tagged
 * here so they flow into the same ranking. The picked tags all belong to the
 * chosen discovery bucket (the create UI scopes them to it), so each is a
 * { bucket, tag } pair with source 'user' -- at full confidence: a creator
 * hand-picking a tag is the strongest signal we have, stronger than a
 * semantic guess.
 */
function userTagMatches(
  discoveryBucket: string | null,
  categories: NormalizedCategory[],
): { bucketId: string; tag: string; source: 'user'; score: number }[] {
  if (!discoveryBucket || !BUCKET_ID_SET.has(discoveryBucket)) return [];
  const bucketTags = new Set(TAXONOMY_BUCKETS.find((b) => b.id === discoveryBucket)?.tags ?? []);
  return categories
    .filter((cat) => cat.name && bucketTags.has(cat.name))
    .map((cat) => ({
      bucketId: discoveryBucket,
      tag: cat.name as string,
      source: 'user' as const,
      score: 1,
    }));
}

/**
 * Write every date of a series (LOOP-399) in ONE db.batch, so it is atomic:
 * a failure part-way leaves no half-series behind for the officer to find and
 * clean up, and a retry cannot double the dates that did get written.
 *
 * Statement count is N + 3 at most (52 + 3), not N x (1 + tags + perks +
 * categories): the child rows are written once for the whole series by
 * joining on the new series_id, with the list passed as ONE JSON parameter
 * and unpacked by json_each. That keeps each child statement at two or three
 * bound parameters however many tags there are -- D1 caps a statement at 100
 * -- and keeps the batch far under the per-invocation query limit.
 *
 * The ids are read back by series_id rather than collected from each result's
 * last_row_id, so they come out in date order from the rows actually stored.
 */
async function insertEventSeries(
  db: D1Database,
  row: EventInsertRow,
  occurrences: Occurrence[],
  categories: NormalizedCategory[],
  benefits: string[],
  tagMatches: { bucketId: string; tag: string }[],
): Promise<{ seriesId: string; eventIds: number[] }> {
  const seriesId = crypto.randomUUID();
  const statements: D1PreparedStatement[] = occurrences.map((o) =>
    eventInsertStatement(db, row, o.start, o.end, seriesId),
  );
  if (categories.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO event_categories (event_id, category_id, category_name)
           SELECT e.id, json_extract(j.value, '$.id'), json_extract(j.value, '$.name')
             FROM events e, json_each(?) j
            WHERE e.series_id = ?`,
        )
        .bind(JSON.stringify(categories), seriesId),
    );
  }
  if (benefits.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO event_benefits (event_id, benefit_name)
           SELECT e.id, j.value FROM events e, json_each(?) j WHERE e.series_id = ?`,
        )
        .bind(JSON.stringify(benefits), seriesId),
    );
  }
  if (tagMatches.length > 0) {
    // One bucket per post (the wizard scopes tags to it), so it binds once.
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO event_tags (event_id, bucket_id, tag, source, score)
           SELECT e.id, ?, j.value, 'user', 1 FROM events e, json_each(?) j
            WHERE e.series_id = ?`,
        )
        .bind(tagMatches[0].bucketId, JSON.stringify(tagMatches.map((m) => m.tag)), seriesId),
    );
  }
  await db.batch(statements);

  const { results } = await db
    .prepare('SELECT id FROM events WHERE series_id = ? ORDER BY start_datetime, id')
    .bind(seriesId)
    .all<{ id: number }>();
  return { seriesId, eventIds: (results ?? []).map((r) => Number(r.id)) };
}

// POST /events/create -- authenticated users create their own events.
eventRoutes.post('/create', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const user = await getUserByEmail(c.env.DB, auth.email);
  if (!user) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const { body, uploadedImage, malformed } = await readCreateEventBody(c.req.raw);
  if (malformed || !body) return c.json({ error: 'INVALID_BODY' }, 400);

  const errors: ValidationErrors = {};
  // Drafts (LOOP-360) relax the required fields to the title alone: an officer
  // saving "Spring Social" before the room is booked has no date to give.
  // Every field that IS sent is still validated exactly as for a published
  // event, so a draft can never hold a value the publish step would reject on
  // shape -- only on absence.
  const status = parseCreateStatus(body, errors);
  const isDraft = status === 'draft';
  // A series (LOOP-399). When present it IS the schedule, so the top-level
  // start/end stop being required (the wizard still sends them, set to the
  // first date, so a Worker that predates this field posts that one event
  // rather than failing). A draft is always one row: the Drafts tab has no
  // notion of a series, and publishing one would have to fan out from PATCH.
  const occurrences = parseOccurrences(body, errors);
  if (isDraft && occurrences && occurrences.length > 1) {
    errors.occurrences = 'A draft cannot be a series';
  }
  const title = parseRequiredString(body, ['title'], 'title', MAX_TITLE_LENGTH, errors);
  const description = parseOptionalString(
    body,
    ['description'],
    'description',
    MAX_DESCRIPTION_LENGTH,
    errors,
  );
  const topLevelStart = parseIsoDatetime(
    readStringField(body, ['start_datetime', 'startDatetime', 'datetime']),
    'start_datetime',
    !isDraft && !occurrences,
    errors,
  );
  const rawEndDatetime = parseIsoDatetime(
    readStringField(body, ['end_datetime', 'endDatetime']),
    'end_datetime',
    false,
    errors,
  );
  const topLevelEnd = rawEndDatetime ?? topLevelStart;

  if (
    topLevelStart &&
    topLevelEnd &&
    new Date(topLevelEnd).getTime() < new Date(topLevelStart).getTime()
  ) {
    errors.end_datetime = 'Must be on or after start_datetime';
  }
  // The row(s) to write. A series of one is just an event: it is written by
  // the single path below with no series_id, exactly as if the dates had been
  // sent at the top level.
  const startDatetime = occurrences ? occurrences[0].start : topLevelStart;
  const endDatetime = occurrences ? occurrences[0].end : topLevelEnd;
  const isSeriesPost = occurrences !== null && occurrences.length > 1;

  // venue_type arrived with LOOP-260 as a hard requirement, but the create
  // wizard has no in-person/online control and sends no such field — so every
  // post from the app was failing validation with a message about a control
  // the user cannot see. Absent now means in_person, which is what a free-text
  // location has always meant and what every row predating LOOP-260 is.
  //
  // A value that IS sent is still checked: this is a default for the client
  // that doesn't know about the field yet, not a relaxation of the field. Once
  // the wizard grows the toggle, the default stops being reachable from the
  // app and can be reconsidered.
  const rawVenueType = readStringField(body, ['venue_type', 'venueType']);
  const venueType = rawVenueType ?? 'in_person';

  if (venueType !== 'in_person' && venueType !== 'online') {
    errors.venue_type = 'Must be either in_person or online';
  }

  const locationObject = isRecord(body.location) ? body.location : null;
  const locationFull =
    parseOptionalString(
      body,
      ['location_full', 'locationFull'],
      'location_full',
      MAX_LOCATION_LENGTH,
      errors,
    ) ??
    parseOptionalString(
      locationObject ?? {},
      ['full', 'full_name', 'fullName', 'name'],
      'location_full',
      MAX_LOCATION_LENGTH,
      errors,
    ) ??
    parseOptionalString(body, ['location'], 'location', MAX_LOCATION_LENGTH, errors);
  const locationShort =
    parseOptionalString(body, ['location_short', 'locationShort'], 'location_short', 40, errors) ??
    parseOptionalString(
      locationObject ?? {},
      ['short', 'short_name', 'shortName'],
      'location_short',
      40,
      errors,
    ) ??
    truncateLocation(locationFull);
  const rsvpUrl = validateUrl(readStringField(body, ['rsvp_url', 'rsvpUrl']), 'rsvp_url', errors);
  const eventUrl = validateUrl(
    readStringField(body, ['event_url', 'eventUrl']),
    'event_url',
    errors,
  );
  const theme =
    parseOptionalString(body, ['theme'], 'theme', 80, errors) ??
    (() => {
      const discoveryBucket = readStringField(body, ['discovery_bucket', 'discoveryBucket']);
      return discoveryBucket ? (THEME_BY_DISCOVERY_BUCKET[discoveryBucket] ?? null) : null;
    })();
  const latitude = readNumberField(body, ['latitude', 'lat']);
  const longitude = readNumberField(body, ['longitude', 'lng', 'lon']);
  // The wizard has sent this since the first create flow; until LOOP-274 it
  // was read by nothing and dropped on the floor.
  const eventType = parseEventType(body, errors);
  const capacity = parseCapacity(body, errors);
  const categories = normalizeCategories(body, errors);
  const benefits = normalizeBenefits(body, errors);
  const hostOrg = await resolveHostOrganization(c.env.DB, body, user.id, errors);
  // A draft is only ever visible in an org console's Drafts tab (GET
  // /orgs/:orgId/events?tab=drafts). A personal draft would have nowhere to
  // be found again, so it is refused rather than written and lost.
  if (isDraft && !hostOrg && !errors.host_organization_id) {
    errors.status = 'Drafts must be posted as an organization';
  }
  // Points category (LOOP-369): must be one of the HOST org's categories --
  // see parsePointCategoryId. Multipart sends it as a string; both parse.
  let pointCategoryId: number | null = null;
  if (hasField(body, POINT_CATEGORY_KEYS) && !errors.host_organization_id) {
    const raw = body.point_category_id ?? body.pointCategoryId;
    const parsedCategory = await parsePointCategoryId(c.env.DB, raw, hostOrg?.id ?? null);
    if (parsedCategory.ok) pointCategoryId = parsedCategory.value;
    else errors.point_category_id = parsedCategory.error;
  }
  const imageFields =
    Object.keys(errors).length === 0
      ? await resolveImageFields(c.env, user.id, body, uploadedImage, errors)
      : {
          imageUrl: null,
          imageWidth: null,
          imageHeight: null,
          imageAspectRatio: 'none' as ImageAspectRatio,
          imageMimeType: null,
          imageAltText: null,
        };

  if (Object.keys(errors).length > 0 || !title || (!isDraft && (!startDatetime || !endDatetime))) {
    return c.json({ error: 'VALIDATION_ERROR', fields: errors }, 400);
  }

  // Posting as an org names the org, not the person at the keyboard -- the
  // event belongs to the org on every surface that shows a host.
  const hostName = hostOrg?.name || getHostName(body, user);
  const row: EventInsertRow = {
    userId: user.id,
    title,
    description,
    venueType,
    locationShort,
    locationFull,
    latitude,
    longitude,
    hostOrgId: hostOrg?.id ?? null,
    hostName,
    eventUrl,
    rsvpUrl,
    image: imageFields,
    theme,
    eventType,
    status,
    capacity,
    pointCategoryId,
    // Private until published either way, so a draft has nothing to hide from.
    moderationState: isDraft ? 'visible' : initialState(c.env),
  };
  const discoveryBucket = readStringField(body, ['discovery_bucket', 'discoveryBucket']);
  const tagMatches = userTagMatches(discoveryBucket, categories);

  if (isSeriesPost) {
    const { seriesId, eventIds } = await insertEventSeries(
      c.env.DB,
      row,
      occurrences,
      categories,
      benefits,
      tagMatches,
    );

    // ONE notification for the whole series (LOOP-344's fan-out, LOOP-399's
    // rule). Twelve dates are one decision by the org, and a follower whose
    // activity list fills with twelve identical "Weekly Build Night" rows
    // mutes the org -- which costs every future post, not just this one. The
    // first date is the one named, because it is the one that is soonest.
    // Same failure handling as the single path: never fails the request.
    // (A series is never a draft -- parseOccurrences' caller refuses that.)
    //
    // While moderation is enforcing, it sends this once the event is visible.
    if (hostOrg && eventIds.length > 0 && !isEnforcing(c.env)) {
      try {
        await notifyFollowersOfNewEvent(c.env.DB, eventIds[0]);
      } catch (err) {
        console.error(`[events] follower notifications failed for series ${seriesId}:`, err);
      }
    }

    // Checked once for the series: every date carries the same words (LOOP-402).
    let moderation: ModerationResult | null = null;
    if (eventIds.length > 0) {
      moderation = await moderate(c, {
        contentType: 'event',
        contentId: eventIds[0],
        trigger: 'create',
        authorUserId: user.id,
      });
    }

    // The first event in full (the shape single-event clients already read),
    // plus every id in date order so the client can link each one.
    const event = eventIds.length > 0 ? await getCreatedEvent(c.env.DB, eventIds[0]) : null;
    return c.json(
      { event, event_ids: eventIds, series_id: seriesId, ...(moderation && { moderation }) },
      201,
    );
  }

  const result = await eventInsertStatement(c.env.DB, row, startDatetime, endDatetime, null).run();

  const eventId = Number((result.meta as { last_row_id?: number }).last_row_id);
  for (const category of categories) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO event_categories (event_id, category_id, category_name)
       VALUES (?, ?, ?)`,
    )
      .bind(eventId, category.id, category.name)
      .run();
  }

  // Perks. The `?benefit=` filter and the ingest write have existed since the
  // first HornsLink scrape; this is the create path finally populating the
  // same table, so a user event can be found by the filter that already works
  // for scraped ones (LOOP-259).
  await insertBenefits(c.env.DB, eventId, benefits);

  if (tagMatches.length > 0) {
    const { writeEventTags } = await import('../lib/classifier');
    await writeEventTags(c.env.DB, eventId, tagMatches);
  }

  // Tell the org's followers (LOOP-344). Only when posting as an org -- a
  // personal post has no followers in this sense -- and only here, on create:
  // an edit is LOOP-320's change notification, not a new post.
  //
  // Awaited, but it can never fail the request. The event is already written;
  // a 500 now would tell the poster their post failed, they would post it
  // again, and the followers who did get notified would get it twice.
  //
  // Not for a draft (LOOP-360): nothing has been announced yet. The fan-out
  // runs when PATCH /events/:id publishes it instead.
  // Nor while moderation is enforcing: it sends this once the event is visible.
  if (hostOrg && !isDraft && !isEnforcing(c.env)) {
    try {
      await notifyFollowersOfNewEvent(c.env.DB, eventId);
    } catch (err) {
      console.error(`[events] follower notifications failed for event ${eventId}:`, err);
    }
  }

  // Moderation check (LOOP-402). A draft is private until it is published, so
  // it is checked then, not now.
  let moderation: ModerationResult | null = null;
  if (!isDraft) {
    moderation = await moderate(c, {
      contentType: 'event',
      contentId: eventId,
      trigger: 'create',
      authorUserId: user.id,
    });
  }

  const event = await getCreatedEvent(c.env.DB, eventId);
  return c.json({ event, ...(moderation && { moderation }) }, 201);
});

// ---------------------------------------------------------------------------
// PATCH /events/:id -- edit an existing event (LOOP-136).
// ---------------------------------------------------------------------------
//
// Backs the pencil affordance on the Events tab of the Org Management console.
// Scope is the core fields the product owner signed off on: title, description,
// start/end datetime, location, and category/interest tags. Image replacement
// and recurrence are deliberately NOT here — see the header comment on
// app/components/org/EditEventOverlay.tsx for why.
//
// Partial by contract: a key the caller omits is never written. That is what
// makes this safe to call from an overlay that only knows about six fields —
// it cannot clobber image_url, the denormalized counters, or any other column
// it has never heard of. (rsvp_url joined the editable set in LOOP-282.)
//
// Validation reuses the POST /events/create helpers rather than restating the
// rules. A second validator would drift, and the first thing to drift would be
// a length cap that the create form enforces and the edit form doesn't.
//
// Body (all optional; camelCase aliases accepted, same as create):
//   title            string, 1..80
//   description      string|null, <=500  (null / "" clears it)
//   start_datetime   ISO 8601 with timezone
//   end_datetime     ISO 8601 with timezone, or null to pin it to the start
//   location         string, <=200  (also location_full / location_short).
//                    On a published event, a real move also records
//                    previous_location / location_changed_at (LOOP-340) and
//                    re-resolves latitude / longitude from the new text.
//   categories       string[] | {id,name}[], <=20   (also interestTags)
//   benefits         string[], <=10, each <=60      (also perks)
//   rsvp_url         http(s) URL, scheme optional; null / "" clears it
//                    (LOOP-282, also rsvpUrl)
//   discovery_bucket taxonomy bucket id; rewrites event_tags when sent
//                    alongside categories
//   event_type       id from shared/eventTypes.ts; null / "" clears it
//                    (LOOP-274, also eventType)
//   capacity         positive integer <= MAX_EVENT_CAPACITY; null / "" clears
//                    it (LOOP-360)
//   point_category_id  one of the host org's points categories; null / ""
//                    clears it (LOOP-369). Not retroactive: check-ins already
//                    recorded keep the points (or lack of them) they got.
//   checkin_opens_at / checkin_closes_at
//                    ISO 8601 window override; null / "" restores the default
//                    (LOOP-363)
//   status           'active' (or 'published') publishes a draft (LOOP-360).
//                    Runs the publish checks -- a real start_datetime -- and
//                    fires the follower notification create skipped. 'draft'
//                    on a published event is 409 CANNOT_UNPUBLISH: people may
//                    already have RSVP'd, saved or been notified, and pulling
//                    it back would strand all three.
//
// Responses:
//   200 { event }                        the updated row, shaped like create's
//   400 { error: 'INVALID_EVENT_ID' }
//   400 { error: 'INVALID_BODY' }
//   400 { error: 'VALIDATION_ERROR', fields: {...} }
//   401 { error: 'UNAUTHORIZED' | 'USER_NOT_FOUND' }
//   403 { error: 'FORBIDDEN' }
//   404 { error: 'EVENT_NOT_FOUND' }

/** Every request key that means "the caller is changing where this happens". */
const LOCATION_KEYS = [
  'location',
  'location_full',
  'locationFull',
  'location_short',
  'locationShort',
];

const START_KEYS = ['start_datetime', 'startDatetime', 'datetime'];
const END_KEYS = ['end_datetime', 'endDatetime'];
const CATEGORY_KEYS = ['categories', 'interestTags', 'interest_tags'];
const BENEFIT_KEYS = ['benefits', 'perks'];
const RSVP_URL_KEYS = ['rsvp_url', 'rsvpUrl'];

/** Event columns whose text the moderation check reads (LOOP-402). */
const MODERATED_EVENT_COLUMNS = ['title', 'description', 'location_full', 'location_short'];

/**
 * May `userId` edit this event?
 *
 * Two independent grants, matching how events get into the system:
 *   - the creator of a user-created event owns it outright;
 *   - admins AND editors of the hosting org can manage that org's events —
 *     schema.sql is explicit that an editor "can post/manage events, cannot
 *     manage people", so this is deliberately looser than the admin-only gate
 *     on the Members tab.
 *
 * Membership is org-scoped: being an editor of one org grants nothing over
 * another org's events. That falls out of the org_id in the WHERE clause and
 * is the case the tests pin hardest.
 */
async function canEditEvent(
  db: D1Database,
  event: { host_organization_id: number | null; created_by_user_id: number | null },
  userId: number,
): Promise<boolean> {
  if (event.created_by_user_id !== null && event.created_by_user_id === userId) return true;
  if (event.host_organization_id === null) return false;

  const row = await db
    .prepare(
      `SELECT m.role FROM org_members m JOIN organizations o ON o.id = m.org_id
        WHERE m.org_id = ? AND m.user_id = ? AND o.deleted_at IS NULL`,
    )
    .bind(event.host_organization_id, userId)
    .first();

  return row?.role === 'admin' || row?.role === 'editor';
}

eventRoutes.patch('/:id', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const user = await getUserByEmail(c.env.DB, auth.email);
  if (!user) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'), 10);
  if (!Number.isFinite(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  const existing = await c.env.DB.prepare(
    `SELECT id, start_datetime, end_datetime, host_organization_id, created_by_user_id, status,
            location_full, location_short, previous_location, title, image_url
       FROM events WHERE id = ?`,
  )
    .bind(eventId)
    .first();
  if (!existing) return c.json({ error: 'EVENT_NOT_FOUND' }, 404);

  // Re-checked here on every call. The console hides the pencil for anyone who
  // can't edit, but that is presentation: this is the check that counts.
  const allowed = await canEditEvent(
    c.env.DB,
    {
      host_organization_id: (existing.host_organization_id as number | null) ?? null,
      created_by_user_id: (existing.created_by_user_id as number | null) ?? null,
    },
    user.id,
  );
  if (!allowed) return c.json({ error: 'FORBIDDEN' }, 403);

  const parsed = await c.req.json().catch(() => null);
  if (!isRecord(parsed)) return c.json({ error: 'INVALID_BODY' }, 400);
  const body = parsed as CreateEventBody;

  const errors: ValidationErrors = {};
  // Column name -> new value. Only what the caller actually sent lands here,
  // and the keys are literals from this file, never strings off the request.
  const updates: Record<string, unknown> = {};

  // Publish / unpublish (LOOP-360). Resolved first because publishing changes
  // which fields are required below.
  const wasDraft = existing.status === 'draft';
  let publishing = false;
  if (hasField(body, ['status'])) {
    const requested = parseWritableEventStatus(body.status);
    if (!requested) {
      errors.status = "Must be 'active' or 'draft'";
    } else if (requested === 'draft' && !wasDraft) {
      return c.json({ error: 'CANNOT_UNPUBLISH' }, 409);
    } else if (requested === 'active' && existing.status === 'cancelled') {
      // A cancelled event's audience was already told it is off (DELETE
      // /events/:id). Reviving it silently would leave them believing that.
      return c.json({ error: 'EVENT_CANCELLED' }, 409);
    } else if (requested === 'active' && wasDraft) {
      publishing = true;
      updates.status = 'active';
      updates.moderation_state = initialState(c.env);
    }
  }

  if (hasField(body, ['title'])) {
    const title = parseRequiredString(body, ['title'], 'title', MAX_TITLE_LENGTH, errors);
    // Required-if-present: an event with a blank title is unusable in every
    // list that renders it, so clearing the title is rejected rather than
    // treated as a clear.
    if (title) updates.title = title;
  }

  if (hasField(body, ['description'])) {
    updates.description = parseOptionalString(
      body,
      ['description'],
      'description',
      MAX_DESCRIPTION_LENGTH,
      errors,
    );
  }

  // Datetimes are validated against each other, not just individually, so the
  // effective pair is resolved first: whatever was sent, falling back to what
  // is already stored. An event whose end_datetime is NULL reads as
  // instantaneous, matching the COALESCE the feed queries use.
  const patchesStart = hasField(body, START_KEYS);
  const patchesEnd = hasField(body, END_KEYS);
  // '' is an undated draft (migration 0028), and stays '' until a start is sent.
  let effectiveStart = (existing.start_datetime as string | null) ?? '';
  let effectiveEnd = (existing.end_datetime as string | null) ?? effectiveStart;

  if (patchesStart) {
    const next = parseIsoDatetime(
      readStringField(body, START_KEYS),
      'start_datetime',
      true,
      errors,
    );
    if (next) {
      effectiveStart = next;
      updates.start_datetime = next;
    }
  }

  if (patchesEnd) {
    const raw = readStringField(body, END_KEYS);
    // An explicitly emptied end means "single instant", which the create path
    // spells as end = start. Storing that rather than NULL keeps the two paths
    // producing the same row for the same user intent.
    const next =
      raw === null ? effectiveStart : parseIsoDatetime(raw, 'end_datetime', false, errors);
    if (next) {
      effectiveEnd = next;
      updates.end_datetime = next;
    }
  }

  if (
    effectiveStart &&
    effectiveEnd &&
    new Date(effectiveEnd).getTime() < new Date(effectiveStart).getTime()
  ) {
    errors.end_datetime = 'Must be on or after start_datetime';
  }

  // The full create-time requirement, applied at the moment a draft goes
  // public: a published event with no start would sort as the oldest thing in
  // every list and could never be RSVP'd to sensibly. The title cannot be
  // missing -- it was required to save the draft at all.
  if (publishing && !effectiveStart && !errors.start_datetime) {
    errors.start_datetime = 'Required to publish';
  }

  // expires_at is derived, so moving either endpoint has to move it too or the
  // cleanup job (LOOP-150) purges a rescheduled event on its old schedule.
  // Publishing sets it too: an undated draft was saved with NULL.
  if (patchesStart || patchesEnd || publishing) {
    updates.expires_at = effectiveStart
      ? computeExpiresAt(effectiveEnd || effectiveStart, effectiveStart)
      : null;
  }

  if (hasField(body, ['capacity'])) {
    updates.capacity = parseCapacity(body, errors);
  }

  if (hasField(body, POINT_CATEGORY_KEYS)) {
    const raw = body.point_category_id ?? body.pointCategoryId;
    const parsedCategory = await parsePointCategoryId(
      c.env.DB,
      raw,
      (existing.host_organization_id as number | null) ?? null,
    );
    if (parsedCategory.ok) updates.point_category_id = parsedCategory.value;
    else errors.point_category_id = parsedCategory.error;
  }

  // Check-in window override (LOOP-363). null / "" returns that end to the
  // default (30 min before start / 60 min after end, lib/checkinToken.ts), so
  // only an officer's deliberate override is ever stored and moving the event
  // keeps moving its window.
  for (const column of ['checkin_opens_at', 'checkin_closes_at'] as const) {
    if (hasField(body, [column])) {
      const raw = readStringField(body, [column]);
      updates[column] = raw === null ? null : parseIsoDatetime(raw, column, false, errors);
    }
  }
  if (
    typeof updates.checkin_opens_at === 'string' &&
    typeof updates.checkin_closes_at === 'string' &&
    updates.checkin_closes_at <= updates.checkin_opens_at
  ) {
    errors.checkin_closes_at = 'Must be after checkin_opens_at';
  }

  if (hasField(body, LOCATION_KEYS)) {
    const locationObject = isRecord(body.location) ? body.location : null;
    const locationFull =
      parseOptionalString(
        body,
        ['location_full', 'locationFull'],
        'location_full',
        MAX_LOCATION_LENGTH,
        errors,
      ) ??
      parseOptionalString(
        locationObject ?? {},
        ['full', 'full_name', 'fullName', 'name'],
        'location_full',
        MAX_LOCATION_LENGTH,
        errors,
      ) ??
      parseOptionalString(body, ['location'], 'location', MAX_LOCATION_LENGTH, errors);
    // Both columns move together. location_short is a display truncation of
    // location_full, so leaving the old one behind would show the previous
    // room next to the new address.
    updates.location_full = locationFull;
    updates.location_short =
      parseOptionalString(
        body,
        ['location_short', 'locationShort'],
        'location_short',
        40,
        errors,
      ) ??
      parseOptionalString(
        locationObject ?? {},
        ['short', 'short_name', 'shortName'],
        'location_short',
        40,
        errors,
      ) ??
      truncateLocation(locationFull);

    // Room-change history (LOOP-340, migration 0043). Only for an event that
    // was already published -- a draft has no audience to have learned the
    // old room -- and only when the place really differs (shared/
    // eventLocationChange.ts ignores case and spacing, so tidying "gdc" to
    // "GDC" is not a move). Moving BACK to the recorded previous room clears
    // the history instead: everyone who knew the original is already right.
    // Whether the chip shows is decided by the reader (isRecentRoomChange);
    // every move is recorded here.
    const oldLocation =
      (existing.location_full as string | null) || (existing.location_short as string | null);
    const newLocation =
      (updates.location_full as string | null) || (updates.location_short as string | null);
    if (!wasDraft && isDifferentLocation(oldLocation, newLocation)) {
      const previous = existing.previous_location as string | null;
      if (previous && !isDifferentLocation(previous, newLocation)) {
        updates.previous_location = null;
        updates.location_changed_at = null;
      } else {
        updates.previous_location = oldLocation;
        updates.location_changed_at = new Date().toISOString();
      }
      // The old pin is the old building: Directions and the walk time would
      // lead people to the room they were just told not to go to. Re-resolve
      // from the new text, or clear it so the client's /coordinates backfill
      // (which only writes a NULL pair) can place it.
      const building = resolveBuilding(newLocation);
      updates.latitude = building ? building.latitude : null;
      updates.longitude = building ? building.longitude : null;
    }
  }

  // RSVP link (LOOP-282). Create Event made a bad link permanent: a tester
  // posted a ticketed event, found the link wrong, and had no way to fix it.
  // Same validator as create, so a link the edit form accepts is one the
  // create form would have, scheme normalisation included. An explicit null or
  // "" clears it -- an event can stop taking external RSVPs.
  if (hasField(body, RSVP_URL_KEYS)) {
    updates.rsvp_url = validateUrl(readStringField(body, RSVP_URL_KEYS), 'rsvp_url', errors);
  }

  // Event type (LOOP-274). Same parser as create. An explicit null or "" clears
  // it, matching rsvp_url and description, which hands the event back to the
  // tag-based chip filter; omitting the key leaves it alone.
  if (hasField(body, EVENT_TYPE_KEYS)) {
    updates.event_type = parseEventType(body, errors);
  }

  const patchesCategories = hasField(body, CATEGORY_KEYS);
  const categories = patchesCategories ? normalizeCategories(body, errors) : [];

  const patchesBenefits = hasField(body, BENEFIT_KEYS);
  const benefits = patchesBenefits ? normalizeBenefits(body, errors) : [];

  const discoveryBucket = readStringField(body, ['discovery_bucket', 'discoveryBucket']);
  if (discoveryBucket) {
    // theme is a pure function of the bucket on the create path; recomputing it
    // here keeps a re-bucketed event from keeping its old theme forever.
    const theme = THEME_BY_DISCOVERY_BUCKET[discoveryBucket];
    if (theme) updates.theme = theme;
  }

  if (Object.keys(errors).length > 0) {
    return c.json({ error: 'VALIDATION_ERROR', fields: errors }, 400);
  }

  const columns = Object.keys(updates);
  if (columns.length > 0) {
    await c.env.DB.prepare(
      `UPDATE events
          SET ${columns.map((column) => `${column} = ?`).join(', ')},
              updated_at = datetime('now')
        WHERE id = ?`,
    )
      .bind(...columns.map((column) => updates[column]), eventId)
      .run();
  }

  // Categories are a set, not a column, so "edit" is replace-all. Skipped
  // entirely when the caller didn't mention them, which is the whole point of
  // a partial patch.
  if (patchesCategories) {
    await c.env.DB.prepare('DELETE FROM event_categories WHERE event_id = ?').bind(eventId).run();
    for (const category of categories) {
      await c.env.DB.prepare(
        `INSERT OR IGNORE INTO event_categories (event_id, category_id, category_name)
         VALUES (?, ?, ?)`,
      )
        .bind(eventId, category.id, category.name)
        .run();
    }
  }

  // Perks are a set too, and replace-all for the same reason as categories:
  // there is no per-row identity to diff against, and an edit that removes a
  // perk has to be expressible. Sending `benefits: []` clears them; omitting
  // the key leaves them alone.
  if (patchesBenefits) {
    await c.env.DB.prepare('DELETE FROM event_benefits WHERE event_id = ?').bind(eventId).run();
    await insertBenefits(c.env.DB, eventId, benefits);
  }

  // event_tags drives feed ranking and is rewritten only when the caller sent
  // BOTH a bucket and a tag list — i.e. actually edited the tag picker. Sending
  // one alone would otherwise wipe the classifier's semantic tags on a scraped
  // event as a side effect of, say, fixing a typo in the title.
  if (patchesCategories && discoveryBucket && BUCKET_ID_SET.has(discoveryBucket)) {
    const bucketTags = new Set(TAXONOMY_BUCKETS.find((b) => b.id === discoveryBucket)?.tags ?? []);
    const { writeEventTags } = await import('../lib/classifier');
    await writeEventTags(
      c.env.DB,
      eventId,
      categories
        .filter((cat) => cat.name && bucketTags.has(cat.name))
        .map((cat) => ({
          bucketId: discoveryBucket,
          tag: cat.name as string,
          source: 'user' as const,
          score: 1,
        })),
    );
  }

  // Tell the org's followers now that there is something to tell them about
  // (LOOP-360): create skipped this for the draft. After every write, so a
  // follower opening the notification finds the event as published. Same
  // never-fail rule as create -- the publish has already happened.
  // While moderation is enforcing, it sends this once the event is visible.
  if (publishing && existing.host_organization_id !== null && !isEnforcing(c.env)) {
    try {
      await notifyFollowersOfNewEvent(c.env.DB, eventId);
    } catch (err) {
      console.error(`[events] follower notifications failed for event ${eventId}:`, err);
    }
  }

  // Moderation check (LOOP-402): on publish, or when an edit to something
  // already public touched its words. A date or capacity change is not words.
  const editsWords = patchesBenefits || MODERATED_EVENT_COLUMNS.some((column) => column in updates);
  let moderation: ModerationResult | null = null;
  if (publishing || (!wasDraft && editsWords)) {
    moderation = await moderate(c, {
      contentType: 'event',
      contentId: eventId,
      trigger: publishing ? 'publish' : 'edit',
      authorUserId: user.id,
    });
  }

  // Tell attendees about a new date, time or place (LOOP-343). Only for an event
  // that was already live -- a draft has no audience -- and not one that is
  // over, where an edit is tidying the record. Never fails the edit. After the
  // check above: an edit it just hid must not reach attendees (LOOP-402).
  const endsAt = effectiveEnd || effectiveStart;
  const live =
    existing.status !== 'draft' &&
    existing.status !== 'cancelled' &&
    !isHiddenState(await getState(c.env.DB, 'event', eventId));
  if (live && !hasEnded(endsAt)) {
    const locationOf = (row: Record<string, unknown>) =>
      (row.location_full as string | null) || (row.location_short as string | null);
    const changes = describeEventChanges(
      {
        start: existing.start_datetime as string | null,
        end: existing.end_datetime as string | null,
        location: locationOf(existing),
      },
      {
        start: effectiveStart,
        end: effectiveEnd,
        location: locationOf('location_full' in updates ? updates : existing),
      },
    );
    try {
      await notifyEventChanged(
        c.env.DB,
        {
          id: eventId,
          title: (updates.title ?? existing.title) as string,
          imageUrl: (existing.image_url as string | null) ?? null,
          orgId: (existing.host_organization_id as number | null) ?? null,
        },
        user.id,
        changes,
      );
    } catch (err) {
      console.error(`[events] change notifications failed for event ${eventId}:`, err);
    }
  }

  const event = await getCreatedEvent(c.env.DB, eventId);
  return c.json({ event, ...(moderation && { moderation }) });
});

function hasEnded(end: string): boolean {
  return !!end && new Date(end).getTime() < Date.now();
}

// DELETE /events/:id -- the host removes their own event.
//
// CANCEL, NOT A ROW DELETE, AND NOT AN ARCHIVE. `events.status` already exists
// (DEFAULT 'active') and the read paths that matter already filter on it — the
// feed, the event detail, the org console, and the worker's reminder query — so
// flipping it to 'cancelled' takes the event out of discovery everywhere in one
// write.
//
// `is_archived` was the other candidate and is the wrong one: it cannot tell an
// attendee that an event was CANCELLED apart from one that merely EXPIRED.
// Someone who RSVP'd and would otherwise turn up to a locked door deserves that
// distinction, and the column that carries it is status. (LOOP-277.)
//
// A hard DELETE is the third option and the worst: it cascades through
// event_rsvps, saved_events, event_tags and notifications, so an accidental
// delete is unrecoverable and the notice telling people it was cancelled
// deletes itself on the way out.
//
// The modal promises "anyone who saved or RSVP'd will no longer see it, and
// users will be notified" — the status change does the first half, the fan-out
// below does the second. GET /events/:id answers 404 for a cancelled event to
// everyone who could not have deleted it, and the Saved list (GET /saved) and
// the profile's Going / Saved tabs (GET /users/me/events) drop it too. The
// event stays visible to its creator and the host org's admins/editors (same
// canEditEvent grant as below), and RSVP history stays intact.
eventRoutes.delete('/:id', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const user = await getUserByEmail(c.env.DB, auth.email);
  if (!user) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'), 10);
  if (!Number.isFinite(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  const existing = await c.env.DB.prepare(
    `SELECT id, title, image_url, status, host_organization_id, created_by_user_id
       FROM events WHERE id = ?`,
  )
    .bind(eventId)
    .first();
  if (!existing) return c.json({ error: 'EVENT_NOT_FOUND' }, 404);

  // Same grant as editing: the creator owns their event, org admins and
  // editors manage their org's. Nothing here is looser than the pencil.
  const allowed = await canEditEvent(
    c.env.DB,
    {
      host_organization_id: (existing.host_organization_id as number | null) ?? null,
      created_by_user_id: (existing.created_by_user_id as number | null) ?? null,
    },
    user.id,
  );
  if (!allowed) return c.json({ error: 'FORBIDDEN' }, 403);

  // Already cancelled: succeed quietly rather than 404. Double-tapping Delete
  // on a slow connection should not read as an error, and re-notifying the
  // audience about a second cancellation would be worse than doing nothing.
  if (existing.status === 'cancelled') {
    return c.json({ ok: true, alreadyCancelled: true });
  }

  const audience = await getEventAudience(c.env.DB, eventId);

  await c.env.DB.prepare(`UPDATE events SET status = 'cancelled' WHERE id = ?`).bind(eventId).run();

  // After the write, not before: if the UPDATE fails nobody should have been
  // told their event was cancelled.
  await notifyUsers(c.env.DB, audience, {
    type: 'event_cancelled',
    title: existing.title as string,
    subtitle: 'was cancelled by the host',
    // Deliberately still linked. The event page 404s for a cancelled event,
    // but the id is what lets a later fix restore the link rather than leaving
    // an orphan notification.
    eventId,
    thumbnailUrl: (existing.image_url as string | null) ?? null,
  });

  return c.json({ ok: true, notified: audience.length });
});

/** A short update, not a second description. Matches the Figma counter. */
const MAX_ANNOUNCEMENT_LENGTH = 200;

// POST /events/:id/announcements -- the host posts an update.
// Body: { body: string, notify?: boolean }
eventRoutes.post('/:id/announcements', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const user = await getUserByEmail(c.env.DB, auth.email);
  if (!user) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'), 10);
  if (!Number.isFinite(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  const existing = await c.env.DB.prepare(
    `SELECT id, title, image_url, status, host_organization_id, created_by_user_id
       FROM events WHERE id = ?`,
  )
    .bind(eventId)
    .first();
  if (!existing) return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  if (existing.status === 'cancelled') {
    return c.json({ error: 'EVENT_CANCELLED' }, 409);
  }

  const allowed = await canEditEvent(
    c.env.DB,
    {
      host_organization_id: (existing.host_organization_id as number | null) ?? null,
      created_by_user_id: (existing.created_by_user_id as number | null) ?? null,
    },
    user.id,
  );
  if (!allowed) return c.json({ error: 'FORBIDDEN' }, 403);

  const parsed = await c.req.json().catch(() => null);
  if (!isRecord(parsed)) return c.json({ error: 'INVALID_BODY' }, 400);

  const raw = parsed.body;
  const body = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!body) return c.json({ error: 'EMPTY_ANNOUNCEMENT' }, 400);
  if (body.length > MAX_ANNOUNCEMENT_LENGTH) {
    return c.json({ error: 'ANNOUNCEMENT_TOO_LONG', max: MAX_ANNOUNCEMENT_LENGTH }, 400);
  }

  // Defaults to true: the toggle ships on, and a caller that omits the field
  // is asking for the normal case.
  const notify = parsed.notify === undefined ? true : parsed.notify === true;

  const inserted = await c.env.DB.prepare(
    `INSERT INTO event_announcements (event_id, author_user_id, body, notify, moderation_state)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(eventId, user.id, body, notify ? 1 : 0, initialState(c.env))
    .run();

  // The toggle is real, and this is what it controls: off, the announcement
  // still exists on the event; on, everyone attached to the event gets a
  // notification. Push delivery does not exist server-side yet — when it does
  // it reads this same flag, so the switch does not change meaning.
  //
  // While moderation is enforcing, it sends these once the check has passed.
  let notified = 0;
  if (notify && !isEnforcing(c.env)) {
    const audience = await getEventAudience(c.env.DB, eventId);
    await notifyUsers(c.env.DB, audience, {
      type: 'event_announcement',
      title: existing.title as string,
      subtitle: body,
      eventId,
      thumbnailUrl: (existing.image_url as string | null) ?? null,
    });
    notified = audience.length;
  }

  const moderation = await moderate(c, {
    contentType: 'announcement',
    contentId: Number(inserted.meta.last_row_id),
    trigger: 'create',
    authorUserId: user.id,
  });

  return c.json({
    announcement: {
      id: inserted.meta.last_row_id,
      event_id: eventId,
      body,
      notify,
    },
    notified,
    ...(moderation && { moderation }),
  });
});

// GET /events/:id/announcements -- newest first. Public: an announcement is
// part of the event, and someone deciding whether to go should see that the
// room moved before they RSVP.
eventRoutes.get('/:id/announcements', async (c) => {
  const eventId = parseInt(c.req.param('id'), 10);
  if (!Number.isFinite(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const viewerId = auth ? await getUserId(c.env.DB, auth.email) : null;

  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.body, a.created_at, u.first_name, u.last_name
       FROM event_announcements a
       JOIN users u ON u.id = a.author_user_id
      WHERE a.event_id = ?
        -- Held back by moderation: only its author still sees it (LOOP-402).
        AND (a.moderation_state IN ('visible', 'limited') OR a.author_user_id = ?)
      ORDER BY a.created_at DESC`,
  )
    .bind(eventId, viewerId ?? -1)
    .all();

  return c.json({ announcements: rows.results });
});

// GET /events -- list upcoming events with optional filters
eventRoutes.get('/', async (c) => {
  const limit = parseInt(c.req.query('limit') || '20');
  const offset = parseInt(c.req.query('offset') || '0');
  const category = c.req.query('category');
  const benefit = c.req.query('benefit');
  const theme = c.req.query('theme');
  const orgIdParam = c.req.query('orgId');
  const source = c.req.query('source');

  // Validate before use (LOOP-310). parseInt('abc') is NaN, and binding NaN
  // made the filter match nothing without saying why -- indistinguishable
  // from an org that has no events, which every org looked like anyway.
  let orgId: number | null = null;
  if (orgIdParam) {
    orgId = /^\d+$/.test(orgIdParam) ? Number(orgIdParam) : NaN;
    if (!Number.isSafeInteger(orgId) || orgId <= 0) {
      return c.json({ error: 'INVALID_ORG_ID' }, 400);
    }
  }

  // If the caller is signed in, also hide events they've already reported.
  // Anonymous callers only get the global threshold filter.
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;
  const visibility = buildVisibilityFilter(userId);

  let query = `
    SELECT e.*, o.profile_picture as org_profile_picture
    FROM events e
    LEFT JOIN organizations o ON e.host_organization_id = o.id
    WHERE e.status = 'active'
      AND e.is_archived = 0
      -- An org's own list may include events kept out of feeds (LOOP-402).
      AND ${orgId === null ? EVENT_IN_FEEDS : EVENT_NOT_HIDDEN}
      -- Nullable end_datetime: see the same filter in feed.worker.ts.
      AND COALESCE(e.end_datetime, e.start_datetime) > ${SQL_NOW_ISO}
      ${visibility.sql}
  `;
  const params: any[] = [...visibility.params];

  if (theme) {
    query += ` AND e.theme = ?`;
    params.push(theme);
  }

  if (orgId !== null) {
    query += ` AND e.host_organization_id = ?`;
    params.push(orgId);
  }

  if (source) {
    query += ` AND e.source = ?`;
    params.push(source);
  }

  if (category) {
    query += ` AND e.id IN (SELECT event_id FROM event_categories WHERE category_name = ?)`;
    params.push(category);
  }

  if (benefit) {
    query += ` AND e.id IN (SELECT event_id FROM event_benefits WHERE benefit_name = ?)`;
    params.push(benefit);
  }

  query += ` ORDER BY e.start_datetime ASC LIMIT ? OFFSET ?`;
  params.push(limit, offset);

  const events = await c.env.DB.prepare(query)
    .bind(...params)
    .all();

  // Attach categories and benefits to each event
  const enrichedEvents = [];
  for (const event of events.results) {
    const categories = await c.env.DB.prepare(
      'SELECT category_id, category_name FROM event_categories WHERE event_id = ?',
    )
      .bind(event.id)
      .all();

    const benefits = await c.env.DB.prepare(
      'SELECT benefit_name FROM event_benefits WHERE event_id = ?',
    )
      .bind(event.id)
      .all();

    enrichedEvents.push({
      ...event,
      categories: categories.results.map((c: any) => ({
        id: c.category_id,
        name: c.category_name,
      })),
      benefits: benefits.results.map((b: any) => b.benefit_name),
    });
  }

  return c.json({
    events: enrichedEvents,
    total: events.results.length,
    limit,
    offset,
  });
});

// GET /events/:id -- single event detail
eventRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');

  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;

  const event = await c.env.DB.prepare(
    `SELECT e.*, o.profile_picture as org_profile_picture, o.verified AS org_verified
     FROM events e
     LEFT JOIN organizations o ON e.host_organization_id = o.id
     WHERE e.id = ?`,
  )
    .bind(id)
    .first();

  if (!event) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // Whether the caller may edit this event, so the detail screen can offer the
  // pencil to its creator and the host org's admins/editors (LOOP-282). The
  // same canEditEvent PATCH enforces, so the affordance can't promise an edit
  // the server would 403. Presentation only -- PATCH re-checks on every call.
  const hostOrgId = event.host_organization_id as number | null;
  const canEdit =
    userId !== null
      ? await canEditEvent(
          c.env.DB,
          {
            host_organization_id: hostOrgId,
            created_by_user_id: (event.created_by_user_id as number | null) ?? null,
          },
          userId,
        )
      : false;

  // A draft (LOOP-360) is the org team's working copy. Anyone else -- a
  // deep link, a guessed id -- gets the same 404 as a missing event, so the
  // response doesn't even confirm the draft exists. The team gets it so the
  // console's preview and edit overlay can load it by id.
  //
  // A cancelled event (DELETE below, LOOP-277) gets the same treatment, for
  // the same people. Its audience was already told it is off, and the delete
  // modal promises "anyone who saved or RSVP'd will no longer see it" -- but
  // this route used to answer 200 to everyone, so the event_cancelled
  // notification (deliberately still linked to the id), an old share link or
  // a stale Saved card all opened the full event page with an RSVP button on
  // it. The creator and the org's admins/editors still get it: the row was
  // kept rather than hard-deleted so the host's record of it survives (DELETE
  // spells out why), and a 404 on their own event would read as "the app lost
  // it". PATCH still refuses to set a cancelled event back to active
  // (EVENT_CANCELLED) -- seeing it is not reviving it.
  if ((event.status === 'draft' || event.status === 'cancelled') && !canEdit) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // Hidden by moderation (LOOP-402): the people who can edit it still get it,
  // because editing it is how they fix it.
  if (isHiddenState(event.moderation_state) && !canEdit) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // Hide events the caller already reported, or that crossed the global
  // report threshold. Treat as not-found so the UI handles it cleanly.
  const reportCount = await c.env.DB.prepare(
    'SELECT COUNT(*) as c FROM event_reports WHERE event_id = ?',
  )
    .bind(id)
    .first();
  if (reportCount && (reportCount.c as number) >= REPORT_HIDE_THRESHOLD) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }
  if (userId !== null) {
    const reportedByMe = await c.env.DB.prepare(
      'SELECT 1 FROM event_reports WHERE event_id = ? AND user_id = ?',
    )
      .bind(id, userId)
      .first();
    if (reportedByMe) {
      return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
    }

    // Blocking (LOOP-180). The list endpoints filter this in SQL; a single
    // event is fetched by id with no WHERE to hang the filter off, so it is
    // checked here instead. Without it a blocked author's event is one deep
    // link away — from a notification, a share sheet, or the report screen —
    // and the feed filter would be decoration.
    const author = event.created_by_user_id as number | null;
    if (author !== null) {
      const block = await isBlockedBetween(c.env.DB, userId, author);
      if (block.blocked) return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
    }
  }

  const categories = await c.env.DB.prepare(
    'SELECT category_id, category_name FROM event_categories WHERE event_id = ?',
  )
    .bind(id)
    .all();

  const benefits = await c.env.DB.prepare(
    'SELECT benefit_name FROM event_benefits WHERE event_id = ?',
  )
    .bind(id)
    .all();

  // Classifier-assigned tags (Phase 2). Distinct tag names, shown as chips in
  // the app in place of the raw scraped categories.
  const tagRows = await c.env.DB.prepare(
    'SELECT DISTINCT tag FROM event_tags WHERE event_id = ? ORDER BY tag',
  )
    .bind(id)
    .all();

  // rsvp_status is the caller's answer (LOOP-360). is_rsvped stays "Going"
  // only, because every client that predates Maybe renders it as the Going
  // button's pressed state.
  const rsvpRow = userId
    ? await c.env.DB.prepare('SELECT status FROM event_rsvps WHERE user_id = ? AND event_id = ?')
        .bind(userId, id)
        .first<{ status: string | null }>()
    : null;
  const rsvpStatus: RsvpStatus | null = rsvpRow
    ? isRsvpStatus(rsvpRow.status)
      ? rsvpRow.status
      : 'going'
    : null;

  // Whether the caller follows the host org, so the detail screen's Follow
  // button can render its state without a second GET /orgs/:id/profile per
  // page view. Same table the follow endpoints and the org profile read.
  // Scraped events have no host org row and signed-out callers have no
  // identity; both are simply "not following".
  const isFollowingOrg =
    userId !== null && hostOrgId !== null
      ? !!(await c.env.DB.prepare('SELECT 1 FROM org_followers WHERE org_id = ? AND user_id = ?')
          .bind(hostOrgId, userId)
          .first())
      : false;

  // The door window and whether the caller is already in (LOOP-366), the
  // same pair GET /orgs/:orgId/profile/events puts on My Orgs' rows, so the
  // event page can offer "Show my check-in pass" while the door is open.
  // Only host-org events have a door; personal posts and scraped events
  // get null. Times, not just is_open, so the client re-decides on its own
  // clock like the Up next card does.
  const checkin =
    hostOrgId !== null
      ? checkinWindow(
          {
            start_datetime: (event.start_datetime as string | null) ?? null,
            end_datetime: (event.end_datetime as string | null) ?? null,
            checkin_opens_at: (event.checkin_opens_at as string | null) ?? null,
            checkin_closes_at: (event.checkin_closes_at as string | null) ?? null,
            checkin_paused_at: (event.checkin_paused_at as string | null) ?? null,
          },
          Date.now(),
        )
      : null;
  const viewerCheckedIn =
    userId !== null && checkin !== null
      ? !!(await c.env.DB.prepare(
          'SELECT 1 FROM event_attendance WHERE event_id = ? AND user_id = ?',
        )
          .bind(id, userId)
          .first())
      : false;

  return c.json({
    ...presentEventDates(event),
    // Only for whoever can edit it: a reader has no use for knowing an event is
    // being kept out of feeds (LOOP-402).
    moderation_state: undefined,
    moderation: canEdit ? await moderationFor(c.env.DB, 'event', Number(event.id)) : null,
    checkin,
    viewer_checked_in: viewerCheckedIn,
    // 0/1 in the row; a boolean on the wire, as on the org and user event lists.
    org_verified: Number(event.org_verified) === 1,
    is_following_org: isFollowingOrg,
    can_edit: canEdit,
    categories: categories.results.map((c: any) => ({
      id: c.category_id,
      name: c.category_name,
    })),
    benefits: benefits.results.map((b: any) => b.benefit_name),
    tags: tagRows.results.map((t: any) => t.tag as string),
    is_rsvped: rsvpStatus === 'going',
    rsvp_status: rsvpStatus,
  });
});

/**
 * Does this event exist for the public, i.e. is it anything but a draft?
 *
 * The interaction endpoints -- RSVP, save, view, report, attendees -- each
 * check existence before writing. A draft has to fail that check the same way
 * a missing id does (LOOP-360): an RSVP row on a draft would put it in the
 * RSVPer's Going tab and in the reminder cron's reach before the org has
 * published anything, and a distinct error would confirm the id exists.
 */
export async function isPublicEvent(db: D1Database, eventId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT status, moderation_state FROM events WHERE id = ?')
    .bind(eventId)
    .first<{ status: string | null; moderation_state: string }>();
  return !!row && row.status !== 'draft' && !isHiddenState(row.moderation_state);
}

// POST /events/:id/rsvp -- auth-gated, idempotent RSVP for an event.
//
// Body (optional): { status: 'going' | 'maybe' }, default 'going' (LOOP-360).
// No body at all is what every client before Maybe sends, and still means
// Going. Re-POSTing with the other status switches the RSVP and moves one
// count from rsvp_count to maybe_count (or back), so both stay distinct-user
// counts. rsvp_count is going-only, deliberately: the feed's popularity term
// and the headcount milestones were built on "people who said they're coming".
eventRoutes.post('/:id/rsvp', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  const payload = await c.req.json().catch(() => null);
  const rawStatus = isRecord(payload) ? payload.status : undefined;
  if (rawStatus !== undefined && rawStatus !== null && !isRsvpStatus(rawStatus)) {
    return c.json({ error: 'INVALID_RSVP_STATUS', valid: ['going', 'maybe'] }, 400);
  }
  const status: RsvpStatus = isRsvpStatus(rawStatus) ? rawStatus : 'going';

  if (!(await isPublicEvent(c.env.DB, eventId))) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // One batch, so the RSVP row and both counters commit together or not at all
  // (LOOP-353). A batch is a transaction, so racing requests can't both see the
  // same change and double-move a count. ORDER MATTERS:
  //   1. move the counters if this is a switch -- read from the row BEFORE 2
  //      changes it
  //   2. switch the row (`status <> ?` makes a repeat a no-op)
  //   3. insert it if there was none
  //   4. count it, only if 3 inserted (`changes()` is the statement just before)
  // Re-POSTing the same RSVP therefore moves nothing.
  const goingStep = status === 'going' ? 1 : -1;
  const [switched, , , added] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE events
          SET rsvp_count  = MAX(rsvp_count + ?, 0),
              maybe_count = MAX(maybe_count + ?, 0)
        WHERE id = ?
          AND EXISTS (SELECT 1 FROM event_rsvps
                       WHERE user_id = ? AND event_id = ? AND status <> ?)`,
    ).bind(goingStep, -goingStep, eventId, userId, eventId, status),
    c.env.DB.prepare(
      `UPDATE event_rsvps SET status = ? WHERE user_id = ? AND event_id = ? AND status <> ?`,
    ).bind(status, userId, eventId, status),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, ?)`,
    ).bind(userId, eventId, status),
    c.env.DB.prepare(
      `UPDATE events
          SET rsvp_count  = rsvp_count + ?,
              maybe_count = maybe_count + ?
        WHERE id = ? AND changes() > 0`,
    ).bind(status === 'going' ? 1 : 0, status === 'maybe' ? 1 : 0, eventId),
  ]);
  const nowGoing = status === 'going' && (switched.meta.changes > 0 || added.meta.changes > 0);

  if (nowGoing) {
    // Headcount milestones for the hosting org's officers (LOOP-345). Here,
    // where rsvp_count was just raised, and only when it was -- a repeat RSVP
    // changes nothing an officer needs to hear. Never fails the RSVP: the
    // RSVP is already recorded, and a 500 would make the app show it as not.
    try {
      await notifyHeadcountMilestone(c.env.DB, eventId);
    } catch (err) {
      console.error(`[events] headcount notification failed for event ${eventId}:`, err);
    }
  }

  return c.json({ ok: true, status });
});

// DELETE /events/:id/rsvp -- auth-gated, removes the caller's RSVP.
eventRoutes.delete('/:id/rsvp', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  // Which counter this RSVP sits in (LOOP-360): a Maybe leaving must not take
  // a Going with it. The counters are read off the row and moved BEFORE it is
  // deleted, in one batch (LOOP-353). No row means no update, so a repeat
  // DELETE can't drive a count negative.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE events
          SET rsvp_count = MAX(rsvp_count - (r.status IS NOT 'maybe'), 0),
              maybe_count = MAX(maybe_count - (r.status IS 'maybe'), 0)
         FROM (SELECT status FROM event_rsvps WHERE user_id = ? AND event_id = ?) AS r
        WHERE events.id = ?`,
    ).bind(userId, eventId, eventId),
    c.env.DB.prepare(`DELETE FROM event_rsvps WHERE user_id = ? AND event_id = ?`).bind(
      userId,
      eventId,
    ),
  ]);

  return c.json({ ok: true });
});

// Faces shown in the attendee stack on the event detail screen. The row only
// has space for a few; `count` carries the real total so the label stays
// accurate without shipping every attendee to the client.
const ATTENDEE_PREVIEW_LIMIT = 5;

// GET /events/:id/attendees -- auth-gated preview of who has RSVP'd, plus the
// total. Auth-gated because it names people: an attendee list is exactly the
// kind of thing that shouldn't be readable by anyone with an event URL.
//
// Counts from event_rsvps rather than events.rsvp_count so a drifted
// denormalized counter can't disagree with the faces beside it.
eventRoutes.get('/:id/attendees', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  const viewerId = await getUserId(c.env.DB, auth.email);

  if (!(await isPublicEvent(c.env.DB, eventId))) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // `count` is deliberately NOT block-filtered (LOOP-180). It is an aggregate
  // about the event — "23 going" — not a disclosure about any particular
  // person, and subtracting blocked attendees from it would tell the blocker
  // exactly when a blocked person RSVP'd by making the number move. The FACES
  // below are filtered, because those are the part that names someone.
  //
  // Going only (LOOP-360): the stack is labelled "N going", and a Maybe is
  // precisely someone who has not said that. maybe_count rides alongside.
  const totalRow = await c.env.DB.prepare(
    `SELECT SUM(CASE WHEN status = 'going' THEN 1 ELSE 0 END) AS count,
            SUM(CASE WHEN status = 'maybe' THEN 1 ELSE 0 END) AS maybe
       FROM event_rsvps WHERE event_id = ?`,
  )
    .bind(eventId)
    .first<{ count: number | null; maybe: number | null }>();

  const notBlocked = blockedUserFilter(viewerId, 'r.user_id');

  // Newest RSVPs first, so the faces change as an event fills up rather than
  // freezing on whoever happened to RSVP first.
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.first_name, u.last_name, u.avatar, u.avatar_config, u.profile_photo_url
       FROM event_rsvps r
       JOIN users u ON u.id = r.user_id
      WHERE r.event_id = ?
        AND r.status = 'going'
        ${notBlocked.sql}
      ORDER BY r.created_at DESC, u.id DESC
      LIMIT ?`,
  )
    .bind(eventId, ...notBlocked.params, ATTENDEE_PREVIEW_LIMIT)
    .all();

  return c.json({
    attendees: results.map((u: any) => ({
      id: u.id as number,
      first_name: (u.first_name as string) ?? '',
      last_name: (u.last_name as string) ?? '',
      avatar: (u.avatar as number | null) ?? null,
      avatar_config: parseStoredAvatarConfig(u.avatar_config),
      profile_photo_url: (u.profile_photo_url as string | null) ?? null,
    })),
    count: Number(totalRow?.count ?? 0),
    maybe_count: Number(totalRow?.maybe ?? 0),
  });
});

// POST /events/:id/view -- auth-gated, idempotent view signal. Deduped per
// user (one row per user/event), so view_count tracks distinct viewers.
eventRoutes.post('/:id/view', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  if (!(await isPublicEvent(c.env.DB, eventId))) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  // Where the viewer opened it from (LOOP-370): a JSON body { source } or
  // ?source=. Optional -- older clients post no body. An unrecognised hint is
  // recorded as 'other' rather than refused: a view is never worth a 400, and
  // a client sending a source this build doesn't know yet is still a view.
  // Only the FIRST view's source sticks (OR IGNORE on the per-user row), so
  // the Insights breakdown is first touch.
  const body = await c.req.json().catch(() => null);
  const rawSource =
    (isRecord(body) ? body.source : undefined) ?? c.req.query('source') ?? undefined;
  const source =
    rawSource === undefined || rawSource === null || rawSource === ''
      ? null
      : isViewSource(rawSource)
        ? rawSource
        : 'other';

  // Batched so the view and its count commit together (LOOP-353).
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO event_views (user_id, event_id, source) VALUES (?, ?, ?)`,
    ).bind(userId, eventId, source),
    c.env.DB.prepare(
      `UPDATE events SET view_count = view_count + 1 WHERE id = ? AND changes() > 0`,
    ).bind(eventId),
  ]);

  return c.json({ ok: true });
});

// POST /events/:id/coordinates -- backfill an event's coordinates.
// Body: { latitude: number, longitude: number }
//
// Scraped events store a location label but no coordinates; the first iOS
// client that resolves the label via MKLocalSearch posts the result back here
// so it's persisted for every later viewer and for feed ranking. Only fills
// when both columns are currently NULL, so a real coordinate is never
// overwritten and concurrent resolvers converge on the first write.
eventRoutes.post('/:id/coordinates', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const latitude = readNumberField(isRecord(body) ? body : {}, ['latitude', 'lat']);
  const longitude = readNumberField(isRecord(body) ? body : {}, ['longitude', 'lng', 'lon']);
  if (
    latitude == null ||
    longitude == null ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return c.json({ error: 'INVALID_COORDINATES' }, 400);
  }

  /**
   * THE SERVER'S OWN ANSWER WINS.
   *
   * This endpoint exists so a client that geocoded an unpinned event can save
   * the result. That client is Apple's geocoder, and it does not know UT
   * building codes -- it put "WAG 212" in Lake Travis, 20km from Waggener
   * Hall, and the row stayed wrong because nothing rechecks a coordinate once
   * it exists.
   *
   * So the location is resolved here first. When the building file has an
   * answer, that is what gets stored and the client's guess is discarded;
   * UT's published marker beats a postal geocoder reading a room number.
   * Otherwise the client's value is used, which is still better than no pin.
   */
  const row = await c.env.DB.prepare(
    `SELECT location_short, location_full FROM events WHERE id = ?`,
  )
    .bind(eventId)
    .first<{ location_short: string | null; location_full: string | null }>();

  const building = row ? resolveBuilding(row.location_full ?? row.location_short) : null;
  const finalLat = building ? building.latitude : latitude;
  const finalLng = building ? building.longitude : longitude;

  const updated = await c.env.DB.prepare(
    `UPDATE events SET latitude = ?, longitude = ?
     WHERE id = ? AND latitude IS NULL AND longitude IS NULL`,
  )
    .bind(finalLat, finalLng, eventId)
    .run();

  return c.json({
    ok: true,
    updated: updated.meta.changes > 0,
    source: building ? 'building' : 'client',
  });
});

/**
 * POST /events/backfill-coordinates -- resolve UT buildings for rows that
 * already exist.
 *
 * ingestEvents resolves buildings for events as they arrive, which fixes the
 * future and does nothing for the past: every event already in the table was
 * written before that code existed and still has NULL coordinates. The
 * six-hour scrape does re-upsert and would fill them in eventually, but
 * "eventually" is not a deploy verification step, and events no longer in
 * their source feed are never re-upserted at all and would stay pinless
 * forever.
 *
 * Guarded by CRON_SECRET rather than a user token: it is an operator action,
 * and the same secret already guards the scrape routes.
 *
 * `?dryRun=1` reports what WOULD resolve and writes nothing. Run that first --
 * it prints the unresolved locations, which is the list worth reading before
 * committing 200 rows to a coordinate.
 */
eventRoutes.post('/backfill-coordinates', async (c) => {
  if (!isCronAuthorized(c.req.header('Authorization'), c.env.CRON_SECRET)) {
    return c.json({ error: 'UNAUTHORIZED' }, 401);
  }

  const dryRun = c.req.query('dryRun') === '1';
  /**
   * Re-resolve rows that ALREADY have coordinates.
   *
   * Needed because a row with a wrong coordinate is invisible to the normal
   * pass, which only fills nulls. EventLocationMapModal has long geocoded
   * unpinned events through Apple and persisted the answer, and Apple does not
   * know "WAG 212" -- one such row put a Waggener Hall event 20km north-west of
   * campus, in Lake Travis. Once written, nothing corrected it.
   *
   * Only rows the resolver can actually answer are touched, and only where the
   * stored point disagrees by more than ~55m. UT's own building marker beats a
   * postal geocoder's guess at a room number.
   */
  const force = c.req.query('force') === '1';

  const { results } = await c.env.DB.prepare(
    force
      ? `SELECT id, location_short, location_full, venue_type, latitude, longitude
           FROM events
          WHERE COALESCE(location_full, location_short) IS NOT NULL`
      : `SELECT id, location_short, location_full, venue_type, latitude, longitude
           FROM events
          WHERE latitude IS NULL
            AND longitude IS NULL
            AND COALESCE(location_full, location_short) IS NOT NULL`,
  ).all<{
    id: number;
    location_short: string | null;
    location_full: string | null;
    venue_type: string | null;
    latitude: number | null;
    longitude: number | null;
  }>();

  // ~55m. Below this the stored point and the building marker are the same
  // place to any reader, and rewriting would only churn rows.
  const DISAGREEMENT_DEGREES = 0.0005;

  const updates: { id: number; latitude: number; longitude: number }[] = [];
  const unresolved = new Map<string, number>();
  let skippedOnline = 0;
  let corrected = 0;

  for (const row of results ?? []) {
    const location = row.location_full ?? row.location_short;
    if (row.venue_type === 'online' || isNonPhysicalLocation(location)) {
      skippedOnline++;
      continue;
    }
    const building = resolveBuilding(location);
    if (!building) {
      const key = (location ?? '').trim();
      unresolved.set(key, (unresolved.get(key) ?? 0) + 1);
      continue;
    }
    const hasPoint = row.latitude != null && row.longitude != null;
    if (hasPoint) {
      const moved =
        Math.abs(row.latitude! - building.latitude) > DISAGREEMENT_DEGREES ||
        Math.abs(row.longitude! - building.longitude) > DISAGREEMENT_DEGREES;
      if (!moved) continue;
      corrected++;
    }
    updates.push({ id: row.id, latitude: building.latitude, longitude: building.longitude });
  }

  if (!dryRun && updates.length > 0) {
    // Batched: one round trip per chunk rather than per event. D1 caps a batch,
    // and a few hundred statements at a time stays well inside it.
    const CHUNK = 100;
    for (let i = 0; i < updates.length; i += CHUNK) {
      await c.env.DB.batch(
        updates.slice(i, i + CHUNK).map((u) =>
          c.env.DB.prepare(
            force
              ? `UPDATE events SET latitude = ?, longitude = ? WHERE id = ?`
              : `UPDATE events SET latitude = ?, longitude = ?
                  WHERE id = ? AND latitude IS NULL AND longitude IS NULL`,
          ).bind(u.latitude, u.longitude, u.id),
        ),
      );
    }
  }

  // Most frequent first: the location appearing 40 times is the alias worth
  // adding, and the one-off typo is not.
  const topUnresolved = [...unresolved.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([location, count]) => ({ location, count }));

  return c.json({
    ok: true,
    dryRun,
    force,
    candidates: results?.length ?? 0,
    resolved: updates.length,
    // Of those, the ones that already had a point and were in the wrong place.
    corrected,
    skippedNonPhysical: skippedOnline,
    unresolvedDistinct: unresolved.size,
    topUnresolved,
  });
});

// POST /events/:id/report -- user reports an event for moderation.
// Body: { reasons: string[], description: string }
// At REPORT_HIDE_THRESHOLD reports, the event is hidden from every feed.
eventRoutes.post('/:id/report', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const eventId = parseInt(c.req.param('id'));
  if (!Number.isFinite(eventId)) {
    return c.json({ error: 'INVALID_EVENT_ID' }, 400);
  }

  const body = await c.req.json().catch(() => ({}));
  const reasons: unknown = (body as any).reasons;
  const description: unknown = (body as any).description;

  if (!Array.isArray(reasons) || reasons.length === 0) {
    return c.json({ error: 'MISSING_REASONS' }, 400);
  }
  if (typeof description !== 'string' || description.trim().length === 0) {
    return c.json({ error: 'MISSING_DESCRIPTION' }, 400);
  }
  const cleanReasons = reasons.filter(
    (r): r is string => typeof r === 'string' && REPORT_REASONS.has(r),
  );
  if (cleanReasons.length === 0) {
    return c.json({ error: 'INVALID_REASONS' }, 400);
  }

  // Confirm the event exists (and is not a draft, LOOP-360) before recording
  // the report.
  if (!(await isPublicEvent(c.env.DB, eventId))) {
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
  }

  try {
    await c.env.DB.prepare(
      `INSERT INTO event_reports (user_id, event_id, reasons, description)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(userId, eventId, JSON.stringify(cleanReasons), description.trim())
      .run();
  } catch (err) {
    // unique(user_id, event_id) -- ignore duplicate reports
    if (String(err).includes('UNIQUE')) {
      return c.json({ ok: true, alreadyReported: true });
    }
    throw err;
  }

  const reported = await c.env.DB.prepare('SELECT title FROM events WHERE id = ?')
    .bind(eventId)
    .first<{ title: string }>();
  await sendReportAlert(c.env, {
    target: 'event',
    targetId: eventId,
    reasons: cleanReasons,
    description: description.trim(),
    snapshot: reported?.title,
  });

  return c.json({ ok: true });
});

// POST /events/scrape/:name -- run one scraper. The 6-hourly cron dispatches
// here (see dispatchScrapers in worker.ts); people call it by hand for testing.
//
// EVERY path needs CRON_SECRET, the manual one included. Previously a caller
// whose header did not match fell through to the `manual` scrapers, so anyone
// on the internet could make the prod Worker scrape and write to D1. Body-less
// POSTs run the full scraper (what the cron sends); a JSON body selects the
// manual entry point so `{"dryRun":true}` etc. still work for operators.
eventRoutes.post('/scrape/:name', async (c) => {
  if (!isCronAuthorized(c.req.header('Authorization'), c.env.CRON_SECRET)) {
    return c.json({ error: 'UNAUTHORIZED' }, 401);
  }

  const scraperName = c.req.param('name');
  const hasBody = (c.req.header('Content-Type') ?? '').includes('application/json');

  if (!hasBody) {
    const scraper = SCRAPERS.find((s) => s.name === scraperName);
    if (!scraper) {
      return c.json({ error: 'SCRAPER_NOT_FOUND' }, 404);
    }
    try {
      await scraper.run(c.env);
      return c.json({ ok: true, name: scraperName });
    } catch (err) {
      console.error(`[scrape/${scraperName}] fatal:`, err);
      return c.json({ ok: false, name: scraperName, error: String(err) }, 500);
    }
  }

  const scraper = getManualScraper(scraperName);
  if (!scraper) {
    const available = SCRAPERS.filter((s) => s.manual).map((s) => s.name);
    return c.json({ error: 'UNKNOWN_SCRAPER', available }, 404);
  }

  const body = await c.req.json().catch(() => ({}));
  const result = await scraper(c.env, body as Record<string, unknown>);

  return c.json(result);
});

// POST /events/reclassify -- re-run LLM tagging for stored events.
//
// Examples:
//   POST /events/reclassify?id=456
//   POST /events/reclassify?afterId=0&limit=25
//
// Keep bulk calls small: each Worker invocation performs Workers AI calls plus
// D1 writes, so processing the entire event table at once can hit
// per-invocation limits.
//
// Operator-only (CRON_SECRET). It had no auth at all: anyone could rewrite
// every event's tags and spend the account's Workers AI quota doing it.
eventRoutes.post('/reclassify', async (c) => {
  if (!isCronAuthorized(c.req.header('Authorization'), c.env.CRON_SECRET)) {
    return c.json({ error: 'UNAUTHORIZED' }, 401);
  }

  const { writeEventTags } = await import('../lib/classifier');
  const { classifyEventsBatch } = await import('../lib/semanticTags');

  const rawId = c.req.query('id');
  let eventId: number | null = null;

  if (rawId !== undefined) {
    if (!/^\d+$/.test(rawId)) {
      return c.json({ error: 'INVALID_EVENT_ID' }, 400);
    }

    const parsed = Number(rawId);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return c.json({ error: 'INVALID_EVENT_ID' }, 400);
    }

    eventId = parsed;
  }

  const rawAfterId = Number(c.req.query('afterId') ?? 0);
  const afterId = Number.isFinite(rawAfterId) ? Math.max(0, Math.trunc(rawAfterId)) : 0;

  const rawLimit = Number(c.req.query('limit') ?? 25);
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.trunc(rawLimit))) : 25;

  let events: { id: number; title: string; description: string | null }[] = [];

  if (eventId !== null) {
    const row = await c.env.DB.prepare('SELECT id, title, description FROM events WHERE id = ?')
      .bind(eventId)
      .first<{ id: number; title: string; description: string | null }>();

    if (!row) {
      return c.json({ error: 'EVENT_NOT_FOUND' }, 404);
    }

    events = [row];
  } else {
    const rows = await c.env.DB.prepare(
      `SELECT id, title, description
       FROM events
       WHERE is_archived = 0
         AND id > ?
       ORDER BY id ASC
       LIMIT ?`,
    )
      .bind(afterId, limit)
      .all<{ id: number; title: string; description: string | null }>();

    events = rows.results;
  }

  if (events.length === 0) {
    return c.json({
      ok: true,
      processed: 0,
      errors: [],
      skippedEventIds: [],
      nextAfterId: null,
      done: true,
    });
  }

  const tagsByIndex = await classifyEventsBatch(
    c.env,
    events.map((event) => ({
      title: event.title,
      description: event.description,
    })),
  );

  let processed = 0;
  const errors: string[] = [];
  const skippedEventIds: number[] = [];

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const tags = tagsByIndex[i];

    // classifyEventsBatch falls back to keywords if Workers AI is unavailable
    // or fails. During a backfill, keep existing stored tags instead of
    // replacing them because of a transient AI failure.
    if (!tags.some((tag) => tag.source === 'semantic')) {
      skippedEventIds.push(event.id);
      continue;
    }

    try {
      await writeEventTags(c.env.DB, event.id, tags);
      processed++;
    } catch (err) {
      errors.push(`event ${event.id}: ${String(err)}`);
    }
  }

  const lastEventId = events[events.length - 1].id;
  const done = eventId !== null || events.length < limit;

  return c.json({
    ok: errors.length === 0,
    processed,
    errors,
    skippedEventIds,
    nextAfterId: eventId !== null || done ? null : lastEventId,
    done,
  });
});
