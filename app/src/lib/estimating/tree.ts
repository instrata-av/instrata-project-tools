// Location tree helpers for the estimate (room locations only; the system
// locations Labor and Services / Technical Services are not part of the tree).
import type { EstLocation } from './data';

/** Base location plus up to 5 sublocation levels (D-Tools and Drawings use the same rule). */
export const MAX_DEPTH = 5;

export interface TreeNode { loc: EstLocation; children: TreeNode[] }

export function buildTree(locations: EstLocation[]): TreeNode[] {
  const rooms = locations.filter((l) => l.kind === 'room');
  const byParent = new Map<string | null, EstLocation[]>();
  for (const l of rooms) byParent.set(l.parentId, [...(byParent.get(l.parentId) ?? []), l]);
  const sort = (a: EstLocation, b: EstLocation) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt);
  const walk = (pid: string | null, guard = 0): TreeNode[] =>
    guard > MAX_DEPTH + 1 ? [] : (byParent.get(pid) ?? []).sort(sort).map((loc) => ({ loc, children: walk(loc.id, guard + 1) }));
  return walk(null);
}

/** Depth-first order of room locations, with their depth (for grouped lists). */
export function flattenTree(nodes: TreeNode[], depth = 0): { loc: EstLocation; depth: number; hasChildren: boolean }[] {
  return nodes.flatMap((n) => [{ loc: n.loc, depth, hasChildren: n.children.length > 0 }, ...flattenTree(n.children, depth + 1)]);
}

/** "Building A › 2nd Floor › 236" for a location. */
export function locationPath(loc: EstLocation, byId: Map<string, EstLocation>): string {
  const parts: string[] = [];
  let cur: EstLocation | undefined = loc;
  let guard = 0;
  while (cur && guard++ < 10) { parts.unshift(cur.name); cur = cur.parentId ? byId.get(cur.parentId) : undefined; }
  return parts.join(' › ');
}
