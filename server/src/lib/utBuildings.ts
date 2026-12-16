// Turns the building codes UT students actually write into coordinates.
//
// THE PROBLEM. Ten of the twelve scrapers set `latitude: null` outright --
// only HornsLink and Pharmacy get coordinates from their feed. Everything
// else arrives with a location string and nothing else, so the Explore map
// had almost nothing to pin. And those strings are written for students:
// "GSB 2.126", "utc 2.102", "Welch 2.224". Nobody publishes a latitude next
// to a room number.
//
// data/ut-buildings.json is the single source of truth -- 204 buildings from
// UT's own Building Information pages, with coordinates taken from the marker
// on each building's official page. Coordinates appear nowhere else in this
// repo; when UT moves a building, that file is the only edit.

import buildingData from '../data/ut-buildings.json';

export interface UtBuilding {
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}

interface RawBuilding {
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}

/**
 * Campus bounds, as a last line of defence.
 *
 * Every entry in the file is inside these already. The check is here to catch
 * the failure that would otherwise reach the map silently: a latitude and
 * longitude swapped somewhere between here and the marker. Reversed UT
 * coordinates put a pin at 30°N 97°E, which is in western China, and a map
 * that flies to China is much harder to trace back than a building that
 * simply refuses to resolve.
 */
const CAMPUS_BOUNDS = { minLat: 29.5, maxLat: 31, minLng: -98.5, maxLng: -96.5 };

function isPlausible(b: RawBuilding): boolean {
  return (
    Number.isFinite(b.latitude) &&
    Number.isFinite(b.longitude) &&
    b.latitude >= CAMPUS_BOUNDS.minLat &&
    b.latitude <= CAMPUS_BOUNDS.maxLat &&
    b.longitude >= CAMPUS_BOUNDS.minLng &&
    b.longitude <= CAMPUS_BOUNDS.maxLng
  );
}

/**
 * Names students use that are not the official code.
 *
 * Kept OUT of the JSON on purpose: that file is regenerated from UT's own
 * data, and anything hand-added to it would be lost on the next regeneration.
 * This table is the place for local knowledge.
 *
 * SAC is the one that matters most. The building is officially WCP -- William
 * C. Powers, Jr. Student Activity Center -- and "SAC" appears nowhere in UT's
 * data, but it is what every student and half the event listings call it.
 */
export const LOCATION_ALIASES: Record<string, string> = {
  SAC: 'WCP',
  'STUDENT ACTIVITY CENTER': 'WCP',
  'UT TOWER': 'MAI',
  TOWER: 'MAI',
  'MAIN BUILDING': 'MAI',
  'THE TOWER': 'MAI',
  // Reliably written out rather than coded, and long enough to be unambiguous.
  'GREGORY GYM': 'GRE',
  'GREGORY GYMNASIUM': 'GRE',
  'PERRY CASTANEDA LIBRARY': 'PCL',
  'JESTER CENTER': 'JES',
  // From the production dry run. UNB is "UNION BUILDING" in UT's data and
  // "Texas Union" everywhere else, and it was the single most common miss.
  'TEXAS UNION': 'UNB',
  // The Benson is a collection inside Sid Richardson Hall, so it has no code
  // of its own and no listing ever writes SRH.
  'BENSON LATIN AMERICAN COLLECTION': 'SRH',
  'BENSON COLLECTION': 'SRH',
  // The LBJ School of Public Affairs is IN Sid Richardson Hall, and so is its
  // Bass Lecture Hall. "LBJ" on its own is a real code, though: the LBJ
  // Presidential Library next door. So every School location ("LBJ School of
  // Public Affairs, SRH 3.122", "LBJ Bass Lecture Hall") used to resolve on its
  // leading LBJ token and pin to the Library, even "Bass Lecture Hall, LBJ
  // School of Public Affairs (Sid Richardson Hall)", which says SRH outright.
  // From lbj.utexas.edu's own listings (LOOP-275).
  'LBJ SCHOOL': 'SRH',
  'BASS LECTURE HALL': 'SRH',
  // The Library's auditorium, which listings write out and never code.
  'LADY BIRD JOHNSON AUDITORIUM': 'LBJ',
  // Athletics venues as Texas Athletics' own schedule names them
  // (scrapers/texasAthletics.ts). UT's data spells them "DARRELL K ROYAL TX
  // MEMORIAL STADIUM", "MIKE A.MYERS TRACK & SOCCER STADIUM" and so on, which
  // no listing ever matches. Moody Center, Gregory Gym, Disch-Falk and the
  // Texas Tennis Center already resolve on their official names.
  'DKR-TEXAS MEMORIAL STADIUM': 'STD',
  'DARRELL K ROYAL-TEXAS MEMORIAL STADIUM': 'STD',
  'MIKE A. MYERS STADIUM': 'MMS',
  'RED & CHARLINE MCCOMBS FIELD': 'SBS',
  'TEXAS SWIMMING CENTER': 'TSC',
};

/**
 * Codes that are also ordinary English words.
 *
 * AND is Andrews Residence Hall. Without this list, "Jester and Gregory Gym"
 * resolves to Andrews, and it does so confidently. ART, BIO, GAR, PAR, SEA
 * and WIN have the same problem in milder form.
 *
 * These still resolve -- they are real buildings and "ART 1.102" has to work
 * -- but only when the code LEADS the location string, which is how a room
 * reference is written and is not how a conjunction appears.
 */
const AMBIGUOUS_CODES = new Set(['AND', 'ART', 'BIO', 'GAR', 'PAR', 'SEA', 'WIN', 'TOWER']);

/**
 * Locations that are not places. These resolve to null and, unlike a building
 * we simply failed to recognise, are never logged -- an online event with no
 * pin is correct behaviour, not a gap in the data.
 */
const NON_PHYSICAL = [
  'ONLINE',
  'ZOOM',
  'TEAMS',
  'MICROSOFT TEAMS',
  'WEBEX',
  'GOOGLE MEET',
  'VIRTUAL',
  'TBA',
  'TBD',
  'OFF CAMPUS',
  'OFF-CAMPUS',
  'UNKNOWN',
  'N/A',
  'REMOTE',
  'LIVESTREAM',
  'LIVE STREAM',
];

const RAW: Record<string, RawBuilding> = buildingData.buildings as Record<string, RawBuilding>;

function toBuilding(raw: RawBuilding): UtBuilding {
  return {
    code: raw.code,
    name: raw.name,
    address: raw.address,
    latitude: raw.latitude,
    longitude: raw.longitude,
  };
}

const BY_CODE = new Map<string, UtBuilding>();
for (const raw of Object.values(RAW)) {
  if (isPlausible(raw)) BY_CODE.set(raw.code.toUpperCase(), toBuilding(raw));
}

/**
 * Uppercase, punctuation to spaces, whitespace collapsed.
 *
 * Ampersands, periods and apostrophes are DELETED rather than spaced, because
 * they sit inside words. "AT&T" spaced becomes "AT T" and the ATT code token
 * never appears -- which is how the AT&T Conference Center went unresolved
 * against a file that contains it. Deleting gives "ATT". Room numbers survive
 * either way: "GSB 2.126" becomes "GSB 2126" and the code is still its own
 * token.
 */
function normalize(value: string): string {
  return value
    .toUpperCase()
    .replace(/[&.'\u2019]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Official names, longest first.
 *
 * Longest-first matters: "ART BUILDING AND MUSEUM" and "ART" would both match
 * a location containing the former, and the longer name is the more specific
 * claim. Sorting once here beats deciding per lookup.
 */
const BY_NAME: { key: string; building: UtBuilding }[] = [];
for (const building of BY_CODE.values()) {
  const key = normalize(building.name).replace(/\s+(BLDG|BUILDING)$/, '');
  // Short names are too loose to match inside a sentence. "2400 NUECES"
  // normalises to seven characters and would fire on any address containing
  // that number.
  if (key.length >= 9) BY_NAME.push({ key, building });
}
BY_NAME.sort((a, b) => b.key.length - a.key.length);

/**
 * Official names carry donors; students do not.
 *
 * BEL is "L. THEO BELLMONT HALL" in UT's data and "Bellmont Hall" in every
 * event listing, so full-name matching misses it. Same for SRH ("SID
 * RICHARDSON HALL" vs "Benson ... Sid Richardson"), PCL, WEL and a dozen more.
 *
 * So each name also gets indexed by its last two words -- the distinguishing
 * word plus the building type -- under three guards, because a loose key here
 * mislabels events rather than merely missing them:
 *
 *   the last word is a building type   HALL, CENTER, LIBRARY...
 *   the word before it is >= 5 chars   drops "AND MUSEUM", "CONF CENTER"
 *   and appears in no OTHER name       drops "CONFERENCE CENTER", which would
 *                                      have sent a Pickle-campus event to
 *                                      Thompson, and "RESIDENCE HALL", which
 *                                      is thirteen different dorms
 *
 * That leaves 18 keys, all of them a surname plus a type.
 */
const BUILDING_TYPE_WORDS = new Set([
  'HALL',
  'CENTER',
  'LIBRARY',
  'COMPLEX',
  'AUDITORIUM',
  'GYMNASIUM',
  'MUSEUM',
  'LABORATORIES',
  'LABS',
  'THEATRE',
  'STADIUM',
  'PAVILION',
]);

const wordUse = new Map<string, number>();
for (const building of BY_CODE.values()) {
  for (const word of new Set(normalize(building.name).split(' '))) {
    wordUse.set(word, (wordUse.get(word) ?? 0) + 1);
  }
}

const SHORT_NAMES = new Map<string, UtBuilding | null>();
for (const building of BY_CODE.values()) {
  const words = normalize(building.name)
    .replace(/\s+(BLDG|BUILDING)$/, '')
    .split(' ');
  if (words.length < 3) continue;
  const type = words[words.length - 1];
  const distinguishing = words[words.length - 2];
  if (!BUILDING_TYPE_WORDS.has(type)) continue;
  if (distinguishing.length < 5) continue;
  if ((wordUse.get(distinguishing) ?? 0) !== 1) continue;
  const key = `${distinguishing} ${type}`;
  // null marks a collision, so a key two buildings claim is used by neither.
  SHORT_NAMES.set(key, SHORT_NAMES.has(key) ? null : building);
}

/**
 * "Gearing 114" -- a surname and a room number, with no building type at all.
 *
 * The short-name index above needs the type word: "Bellmont Hall 962" resolves,
 * "Gearing 114" does not, and listings write both. So each distinctive word in
 * a building's name is also indexed on its own.
 *
 * ON ITS OWN THAT IS DANGEROUS, and word-uniqueness is not enough to make it
 * safe. Exactly one building name contains "CAMPUS" (East Campus Garage), so
 * uniqueness admits it -- and "UT Austin campus" would then pin to a car park.
 * The same goes for COLLEGE, BIOLOGY, DINING, ENERGY and a dozen more that are
 * rare in this file and common in the world.
 *
 * The guard is therefore positional: the word must LEAD the string and be
 * followed immediately by something starting with a digit. "Gearing 114" and
 * "Welch 2.224" are building-and-room references and read as nothing else.
 *
 * The digit test alone was not enough. Addresses put numbers after words too,
 * and "Patton Center for Marine Science Education 855 E. Cotter Ave. Port
 * Aransas" matched on EDUCATION -- unique to the Engineering Education and
 * Research Center -- and pinned a marine lab 200 miles away to EER. Requiring
 * the first position is what separates a room reference from a street address.
 */
const SURNAME_TOKENS = new Map<string, UtBuilding | null>();
for (const building of BY_CODE.values()) {
  for (const word of new Set(normalize(building.name).split(' '))) {
    if (word.length < 5) continue;
    if (BUILDING_TYPE_WORDS.has(word) || word === 'BLDG') continue;
    if ((wordUse.get(word) ?? 0) !== 1) continue;
    SURNAME_TOKENS.set(word, SURNAME_TOKENS.has(word) ? null : building);
  }
}

/**
 * Aliases split by shape, because one word and several behave differently.
 *
 * A multi-word alias is safe to look for anywhere in a string -- "Student
 * Activity Center" means one thing. A single word is not: TOWER matched inside
 * '"HQ" Room, Floor 1 North Tower, EER Building' and sent an engineering
 * lecture to the top of the UT Tower. Single words therefore go through the
 * same token path as codes, where the ambiguity rule applies to them.
 */
const ALIAS_EXACT = new Map<string, UtBuilding>();
const ALIAS_TOKENS = new Map<string, UtBuilding>();
const ALIAS_PHRASES: { key: string; building: UtBuilding }[] = [];
for (const [alias, code] of Object.entries(LOCATION_ALIASES)) {
  const building = BY_CODE.get(code.toUpperCase());
  if (!building) continue;
  const key = normalize(alias);
  ALIAS_EXACT.set(key, building);
  if (key.includes(' ')) ALIAS_PHRASES.push({ key, building });
  else ALIAS_TOKENS.set(key, building);
}
// Longest first, so "STUDENT ACTIVITY CENTER" wins over a shorter overlap.
ALIAS_PHRASES.sort((a, b) => b.key.length - a.key.length);

/** True for "Online", "Zoom", "TBA" and friends -- absent, not unrecognised. */
export function isNonPhysicalLocation(location: string | null | undefined): boolean {
  if (!location || !location.trim()) return true;
  const normalized = normalize(location);
  return NON_PHYSICAL.some(
    (term) =>
      normalized === term || normalized.startsWith(`${term} `) || normalized.includes(` ${term} `),
  );
}

/**
 * Resolve a scraped location string to a UT building, or null.
 *
 * Order, most confident first:
 *   1. the whole string is an alias  ("Student Activity Center")
 *   2. the whole string is a code    ("GSB", "utc")
 *   3. an alias appears in the string
 *   4. a code appears as its own word ("GSB 2.126", "Welch Hall (WEL)"),
 *      preferring one with a room number after it
 *   5. an official building name appears in the string
 *
 * Codes are matched as WORDS, never as substrings. Substring matching finds
 * "ART" inside "PARTY" and "BEN" inside "BENCH", and there are 204 codes to
 * collide with.
 */
export function resolveBuilding(location: string | null | undefined): UtBuilding | null {
  if (!location) return null;
  const normalized = normalize(location);
  if (!normalized) return null;

  const exactAlias = ALIAS_EXACT.get(normalized);
  if (exactAlias) return exactAlias;

  const exactCode = BY_CODE.get(normalized);
  if (exactCode) return exactCode;

  for (const { key, building } of ALIAS_PHRASES) {
    if (normalized.includes(key)) return building;
  }

  // When a string holds two codes, the one followed by a room number wins:
  // "LBJ - SRH 3.122" is room 3.122 of SRH, and the leading LBJ is the LBJ
  // School naming itself, not the LBJ Library. This is the same room-reference
  // reading the surname index below relies on. Without a room anywhere, the
  // first code still wins, as before.
  const tokens = normalized.split(' ');
  let firstCode: UtBuilding | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const building = BY_CODE.get(token) ?? ALIAS_TOKENS.get(token);
    if (!building) continue;
    // An ambiguous code only counts when it leads, which is how a room
    // reference reads. Anywhere else it is probably just the English word.
    if (AMBIGUOUS_CODES.has(token) && i !== 0) continue;
    if (/^\d/.test(tokens[i + 1] ?? '')) return building;
    firstCode ??= building;
  }
  if (firstCode) return firstCode;

  for (const { key, building } of BY_NAME) {
    if (normalized.includes(key)) return building;
  }

  for (const [key, building] of SHORT_NAMES) {
    if (building && normalized.includes(key)) return building;
  }

  if (tokens.length >= 2 && /^\d/.test(tokens[1])) {
    const building = SURNAME_TOKENS.get(tokens[0]);
    if (building) return building;
  }

  return null;
}

/**
 * Exactly one building by its code ("gdc" -> GDC), or null. For a value the
 * user PICKED (users.home_building, LOOP-340): no alias or room parsing,
 * because a picker only ever sends a code from listBuildings().
 */
export function buildingByCode(code: string | null | undefined): UtBuilding | null {
  if (!code) return null;
  return BY_CODE.get(code.trim().toUpperCase()) ?? null;
}

/** Every building, by code, for Edit Profile's home-building picker (LOOP-340). */
export function listBuildings(): UtBuilding[] {
  return [...BY_CODE.values()].sort((a, b) => a.code.localeCompare(b.code));
}
