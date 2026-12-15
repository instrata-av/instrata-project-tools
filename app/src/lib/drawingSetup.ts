// Drawings setup wizard (round 3, spec §7.0): pure helpers for mapping D-Tools
// locations to drawing locations (typicals) and for what Generate writes.
//
// A D-Tools location FullName is a path: base location + up to 5 sublocations
// ("Bldg A\Large Conference\Display"). Each level gets a role:
//   building  part of the building label ("Bldg A", or "Bldg A · Level 2")
//   room      the drawing location itself (exactly one level)
//   inside    a spot inside the room (Display, Rack…): folds into the room
//   ignore    left out of the labels
// Locations whose path up to the room level is the same fold into one drawing
// location, keyed by that path (the "canonical" location, which is also the
// typical's dtools_location, so the scrub can match quantities per location).
import type { SegmentRole } from './drawings';

export const SEGMENT_SEP = '\\';

/** Path levels of a D-Tools FullName ("A\B\C" or "A > B > C"). */
export function splitPath(full: string): string[] {
  return full.split(/\\|>/).map((p) => p.trim()).filter(Boolean);
}

/** Names that mean a spot inside a room rather than a room. Edit here. */
const INSIDE_ROOM = /^(display|displays|screen|rack|racks|equipment rack|av rack|credenza|ceiling|table|tables|conference table|wall|front wall|rear wall|back wall|lectern|podium|floor ?box|floor|head ?end|stage|desk|cabinet|closet|millwork|camera|cameras|speakers?|audio|video|control|network|furniture|front of room|rear of room|back of room|technology|tech|av|a\/v)(\s*\d+)?$/i;
const COUNT_EXACT = /\(\s*typical\s+of\s+(\d+)\s*\)/i;
const COUNT_GUESS = [
  /\(\s*typ(?:ical|\.)?\s*(?:of\s*)?(?:[x×]\s*)?(\d+)\s*\)/i,  // (Typ. 5), (Typical 5), (Typ of 5)
  /\btyp(?:ical|\.)?\s*(?:of\s*)?(?:[x×]\s*)?(\d+)\b/i,         // Typ 5, Typical x5
  /\(\s*[x×]\s*(\d+)\s*\)/i,                                    // (x5)
  /\s[x×]\s*(\d+)\s*$/i,                                        // … x5
  /\(\s*(\d+)\s*\)\s*$/,                                        // … (5)
];

const looksInside = (segment: string) => INSIDE_ROOM.test(segment.trim()) && !COUNT_EXACT.test(segment);

/**
 * Guessed roles: the room is the last level that isn't a spot inside a room
 * (or the level that spells out "Typical of N"); levels above are building,
 * levels below are inside the room.
 */
export function guessRoles(full: string): SegmentRole[] {
  const segs = splitPath(full);
  if (segs.length === 0) return [];
  let room = segs.findIndex((s) => COUNT_EXACT.test(s));
  if (room < 0) {
    room = segs.length - 1;
    while (room > 0 && looksInside(segs[room])) room--;
  }
  return segs.map((_, i) => (i < room ? 'building' : i === room ? 'room' : 'inside'));
}

/** Roles made consistent with the path: one room, building/ignore above, inside below. */
export function normalizeRoles(full: string, roles: SegmentRole[] | null | undefined): SegmentRole[] {
  const segs = splitPath(full);
  const r = segs.map((_, i) => roles?.[i] ?? null);
  const room = r.indexOf('room');
  if (room < 0) return guessRoles(full);
  return segs.map((_, i) => (i < room ? (r[i] === 'ignore' ? 'ignore' : 'building') : i === room ? 'room' : 'inside'));
}

/** Set level `index` to `role` and fix the others around it. */
export function setRole(full: string, roles: SegmentRole[], index: number, role: SegmentRole): SegmentRole[] {
  const segs = splitPath(full);
  const cur = normalizeRoles(full, roles);
  if (role === 'room') {
    return segs.map((_, i) => (i < index ? (cur[i] === 'ignore' ? 'ignore' : 'building') : i === index ? 'room' : 'inside'));
  }
  const next = [...cur];
  next[index] = role;
  return normalizeRoles(full, next);
}

/** The drawing location a D-Tools location folds into: its path up to the room level. */
export function canonicalLocation(full: string, roles: SegmentRole[]): string {
  const segs = splitPath(full);
  const r = normalizeRoles(full, roles);
  const room = r.indexOf('room');
  return segs.slice(0, room + 1).join(SEGMENT_SEP);
}

/** "Large Conference Room (Typical of 5)" → name, count 5, exact. */
export function parseRoomName(segment: string): { name: string; count: number; exact: boolean; guessed: boolean } {
  const s = segment.trim();
  const m = COUNT_EXACT.exec(s);
  if (m) return { name: s.replace(COUNT_EXACT, '').trim() || s, count: Math.max(1, parseInt(m[1], 10)), exact: true, guessed: false };
  for (const re of COUNT_GUESS) {
    const g = re.exec(s);
    if (g) return { name: s.replace(re, '').replace(/[\s,-]+$/, '').trim() || s, count: Math.max(1, parseInt(g[1], 10)), exact: false, guessed: true };
  }
  return { name: s, count: 1, exact: false, guessed: false };
}

/** What a canonical location (path up to the room) says about its drawing location. */
export function describeLocation(full: string, roles: SegmentRole[]) {
  const segs = splitPath(full);
  const r = normalizeRoles(full, roles);
  const room = r.indexOf('room');
  const parsed = parseRoomName(segs[room] ?? full);
  const building = segs.filter((_, i) => i < room && r[i] === 'building').join(' · ') || null;
  return { ...parsed, building };
}

const SMALL_WORDS = new Set(['and', 'of', 'the', 'w', 'with', 'a', 'an', 'for', 'to', 'in', 'at', 'on']);
const initials = (s: string) =>
  (s.match(/[A-Za-z0-9]+/g) ?? []).filter((w) => !SMALL_WORDS.has(w.toLowerCase()))
    .map((w) => (/^\d+$/.test(w) ? w : w[0])).join('').toUpperCase();

/** "Large Conference Room" → LCR; building initials and then a number when taken. Adds to `taken`. */
export function prefixFor(name: string, building: string | null, taken: Set<string>): string {
  const base = initials(name).slice(0, 8) || 'LOC';
  const tries = [base, building ? `${initials(building).slice(0, 4)}-${base}` : null].filter(Boolean) as string[];
  let code = tries.find((t) => !taken.has(t.toUpperCase()));
  for (let i = 2; !code; i++) if (!taken.has(`${base}${i}`)) code = `${base}${i}`;
  taken.add(code.toUpperCase());
  return code;
}

/**
 * Rooms Generate should add for a typical of `count` with prefix `code`:
 * LCR1…LCRn (typical of 1: one room named after the location, no number).
 * Existing room numbers are kept; only the shortfall is added.
 */
export function roomsToAdd(code: string, name: string, count: number, existing: { roomNumber: string | null }[]): { roomNumber: string | null; roomName: string }[] {
  const n = Math.max(1, count);
  if (existing.length >= n) return [];
  if (n === 1) return [{ roomNumber: null, roomName: name }];
  const have = new Set(existing.map((r) => (r.roomNumber ?? '').toUpperCase()));
  const out: { roomNumber: string | null; roomName: string }[] = [];
  for (let i = 1; out.length < n - existing.length && i < n * 3 + 10; i++) {
    const num = `${code}${i}`;
    if (!have.has(num.toUpperCase())) out.push({ roomNumber: num, roomName: name });
  }
  return out;
}

export const ROLE_LABEL: Record<SegmentRole, string> = {
  building: 'Building', room: 'Room', inside: 'Inside room', ignore: 'None',
};
