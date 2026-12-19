// Whether an event happens somewhere physical or on a link.
//
// The column arrived with LOOP-260 and the server made it a hard requirement,
// but the create wizard had no control for it and sent no such field — so every
// post from the app failed with a 400 naming a field the user could not see.
// The server now defaults a missing value to 'in_person'; this module is the
// other half, so the user actually chooses.
//
// Lives in shared/ rather than the app, for the same reason eventBenefits.ts
// does: the server validates against these exact strings, and a vocabulary
// defined twice drifts.

export const VENUE_TYPES = ['in_person', 'online'] as const;

export type VenueType = (typeof VENUE_TYPES)[number];

/**
 * Most campus events are somewhere you walk to, and it is the answer that makes
 * the location field mean what it looks like it means. Matches the server's
 * fallback, so a client that forgets to send the field and one that sends the
 * default produce the same row.
 */
export const DEFAULT_VENUE_TYPE: VenueType = 'in_person';

/**
 * What each option is called in the UI. The stored values are never shown.
 *
 * "In person" / "Online" since LOOP-397, the words on the refreshed create
 * wizard's Where chips. "Online" also matches the stored value, so the label
 * an officer picks and the one the preview echoes back are the same word.
 */
export const VENUE_TYPE_LABELS: Record<VenueType, string> = {
  in_person: 'In person',
  online: 'Online',
};

/**
 * Placeholder for the location field, which means something different for each
 * venue type — a room number or a meeting link. Asking "Location" and hinting
 * "GDC 2.216" to someone hosting a Zoom is how you get a room number typed into
 * a field that needed a URL.
 */
export const LOCATION_PLACEHOLDER: Record<VenueType, string> = {
  in_person: 'GDC 2.216, Gregory Gym, etc...',
  online: 'Zoom or Teams link...',
};

/**
 * An online event has no place to go: its "location" is a meeting link, so
 * nothing that treats location as a place — the address row, the map card,
 * geocoding it, walking time — applies. Takes `unknown` because the value comes
 * off an API row that may predate the column or be missing from a list payload;
 * anything other than 'online' is treated as in person, the same default the
 * server uses.
 */
export function isOnlineVenue(value: unknown): boolean {
  return value === 'online';
}

export function isVenueType(value: unknown): value is VenueType {
  return typeof value === 'string' && (VENUE_TYPES as readonly string[]).includes(value);
}
