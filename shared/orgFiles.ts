/**
 * Org files library (LOOP-364), shared by the client and the Worker. Frame:
 * Files 10463:42321, plus the Files section on the org page.
 *
 * AUDIENCE is who may see a file in the list AND download it -- the Worker
 * re-checks it on every download, so a file id is never a capability:
 *   public    anyone who can see the org page
 *   members   the org's members (an active org_memberships row) and officers
 *   officers  the officer team (org_members, admin | editor) only
 *
 * Dependency-free so both sides can import it.
 */

export const FILE_AUDIENCES = ['public', 'members', 'officers'] as const;
export type FileAudience = (typeof FILE_AUDIENCES)[number];
export const isFileAudience = (v: unknown): v is FileAudience =>
  (FILE_AUDIENCES as readonly unknown[]).includes(v);

/** The Files screen's filter chips. 'form' is only ever chosen by the uploader. */
export const FILE_KINDS = ['slides', 'pdf', 'form', 'other'] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const isFileKind = (v: unknown): v is FileKind =>
  (FILE_KINDS as readonly unknown[]).includes(v);

export const MAX_ORG_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_ORG_FILE_NAME = 120;

/**
 * Accepted MIME types and the extension each is recognised by. The extension
 * column exists because phones are bad at MIME types: iOS hands a Keynote file
 * over as application/octet-stream, and some Android pickers do the same for
 * Office files. When the declared type is missing or octet-stream, the Worker
 * takes the type from the filename's extension -- and only if that extension
 * is in this table, so the allowlist still holds.
 */
export const ORG_FILE_TYPES: readonly { mime: string; ext: readonly string[]; kind: FileKind }[] = [
  { mime: 'application/pdf', ext: ['pdf'], kind: 'pdf' },
  { mime: 'application/vnd.ms-powerpoint', ext: ['ppt'], kind: 'slides' },
  {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ext: ['pptx'],
    kind: 'slides',
  },
  { mime: 'application/vnd.apple.keynote', ext: ['key'], kind: 'slides' },
  { mime: 'application/x-iwork-keynote-sffkey', ext: [], kind: 'slides' },
  { mime: 'application/msword', ext: ['doc'], kind: 'other' },
  {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: ['docx'],
    kind: 'other',
  },
  { mime: 'application/vnd.ms-excel', ext: ['xls'], kind: 'other' },
  {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: ['xlsx'],
    kind: 'other',
  },
  { mime: 'text/csv', ext: ['csv'], kind: 'other' },
  { mime: 'image/png', ext: ['png'], kind: 'other' },
  { mime: 'image/jpeg', ext: ['jpg', 'jpeg'], kind: 'other' },
];

/**
 * The allowlisted MIME type for an upload, or null when it isn't allowed. See
 * ORG_FILE_TYPES for why the filename is consulted.
 */
export function resolveOrgFileMime(declared: string | null | undefined, filename: string | null) {
  const type = (declared ?? '').split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream') {
    return ORG_FILE_TYPES.some((t) => t.mime === type) ? type : null;
  }
  const ext = filename?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  if (!ext) return null;
  return ORG_FILE_TYPES.find((t) => t.ext.includes(ext))?.mime ?? null;
}

/** The chip a file lands under when the uploader didn't pick one. */
export function defaultFileKind(mime: string): FileKind {
  return ORG_FILE_TYPES.find((t) => t.mime === mime)?.kind ?? 'other';
}

/**
 * The audiences a viewer may see. Officers see everything, members see
 * public + members, everyone else public only.
 */
export function visibleAudiences(viewer: 'officer' | 'member' | 'public'): FileAudience[] {
  if (viewer === 'officer') return ['public', 'members', 'officers'];
  if (viewer === 'member') return ['public', 'members'];
  return ['public'];
}

/**
 * A display name: trimmed, path separators and control characters removed
 * (it ends up in a Content-Disposition header), capped. Null when nothing is
 * left.
 */
export function cleanFileName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ORG_FILE_NAME)
    .trim();
  return cleaned || null;
}
