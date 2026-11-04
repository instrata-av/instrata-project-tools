/**
 * People sync across the job boards (Seth 2026-11-04). Each person column has a
 * home board; its value is copied to the same column on the other boards, the
 * items matched by Project ID. The home board wins: an edit on a copy is put back.
 *
 *   Programmer           Programming → Post-Sales
 *   Post-Sales Engineer  Post-Sales  → Programming
 *   Pre-Sales Engineer   Pre-Sales   → Post-Sales, Programming
 *
 * A blank home never clears a copy unless a person just cleared the home column,
 * so a backfill or a put-back can't wipe names typed before this sync existed.
 * A Project ID on two items of one board is ambiguous: those copies are skipped.
 *
 * Pure — tested by test/people.test.mts.
 */
import { samePeople, type PersonRef } from '../monday/encode.ts';

export type PeopleBoardKey = 'presales' | 'postsales' | 'programming';
export const PEOPLE_BOARDS: PeopleBoardKey[] = ['presales', 'postsales', 'programming'];

export interface PeopleRule {
  home: string;
  copies: string[];
}

export const PEOPLE_RULES: PeopleRule[] = [
  { home: 'programming.programmer', copies: ['postsales.programmer'] },
  { home: 'postsales.postsales_engineer', copies: ['programming.postsales_engineer'] },
  { home: 'presales.presales_engineer', copies: ['postsales.presales_engineer', 'programming.presales_engineer'] },
];

/** Every people column the sync reads, by board. */
export function peopleKeysOn(board: PeopleBoardKey): string[] {
  return PEOPLE_RULES.flatMap((r) => [r.home, ...r.copies]).filter((k) => boardOf(k) === board);
}

export const boardOf = (semanticKey: string): PeopleBoardKey => semanticKey.split('.')[0] as PeopleBoardKey;

export interface PeopleItem {
  id: string;
  name: string;
  boardKey: PeopleBoardKey;
  /** semantic key → the people in that column, and the names monday shows. */
  people: Record<string, { refs: PersonRef[]; text: string }>;
}

export interface PeopleWrite {
  boardKey: PeopleBoardKey;
  itemId: string;
  itemName: string;
  semanticKey: string;
  refs: PersonRef[];
  from: string;
  to: string;
}

export interface PeopleSkip {
  projectId: string;
  semanticKey: string;
  reason: 'duplicate_project_id' | 'blank_home' | 'unassignable';
  detail: string;
}

/**
 * `unassignable`: person ids monday refuses to assign (deactivated accounts, e.g.
 * Dustin Fatherley 60158768, still shown on old Pre-Sales items). They are left
 * out of every copy, and a home holding only them counts as blank.
 */
export function planPeople(
  projectId: string,
  items: PeopleItem[],
  opts: { clearedHome?: string[]; unassignable?: ReadonlySet<string> } = {},
): { writes: PeopleWrite[]; skips: PeopleSkip[] } {
  const bad = opts.unassignable;
  const usable = (refs: PersonRef[]) => (bad && bad.size > 0 ? refs.filter((r) => r.kind !== 'person' || !bad.has(r.id)) : refs);
  const writes: PeopleWrite[] = [];
  const skips: PeopleSkip[] = [];
  const on = (b: PeopleBoardKey) => items.filter((i) => i.boardKey === b);
  const names = (xs: PeopleItem[]) => xs.map((i) => `"${i.name}" (${i.id})`).join(', ');

  for (const rule of PEOPLE_RULES) {
    const homes = on(boardOf(rule.home));
    if (homes.length === 0) continue;
    if (homes.length > 1) {
      skips.push({ projectId, semanticKey: rule.home, reason: 'duplicate_project_id', detail: `${homes.length} ${boardOf(rule.home)} items: ${names(homes)}` });
      continue;
    }
    const homeRaw = homes[0].people[rule.home] ?? { refs: [], text: '' };
    const home = { refs: usable(homeRaw.refs), text: homeRaw.text };
    const dropped = homeRaw.refs.length - home.refs.length;
    for (const copyKey of rule.copies) {
      const targets = on(boardOf(copyKey));
      if (targets.length === 0) continue;
      if (targets.length > 1) {
        skips.push({ projectId, semanticKey: copyKey, reason: 'duplicate_project_id', detail: `${targets.length} ${boardOf(copyKey)} items: ${names(targets)}` });
        continue;
      }
      const t = targets[0];
      const cur = t.people[copyKey] ?? { refs: [], text: '' };
      if (samePeople(usable(cur.refs), home.refs)) continue;
      if (home.refs.length === 0 && dropped > 0) {
        skips.push({ projectId, semanticKey: copyKey, reason: 'unassignable', detail: `"${t.name}" keeps ${cur.text || 'its value'}; ${rule.home} only holds people monday can't assign (${homeRaw.text})` });
        continue;
      }
      if (home.refs.length === 0 && !opts.clearedHome?.includes(rule.home)) {
        skips.push({ projectId, semanticKey: copyKey, reason: 'blank_home', detail: `"${t.name}" keeps ${cur.text || 'its value'}; ${rule.home} is blank` });
        continue;
      }
      const to = dropped > 0 ? `${home.text} (less ${dropped} monday can't assign)` : home.text;
      writes.push({ boardKey: t.boardKey, itemId: t.id, itemName: t.name, semanticKey: copyKey, refs: home.refs, from: cur.text, to });
    }
  }
  return { writes, skips };
}
