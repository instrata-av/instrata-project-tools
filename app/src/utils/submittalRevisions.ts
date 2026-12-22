// A project has ONE submittal package, tracked as revisions (each Submittal
// row is a revision; see Product Spec/submittal-revisions-spec.md). Older
// revisions keep the status they were left at, so anything that counts or
// summarizes submittals should look at each project's current revision only.

import type { Submittal } from '../types';

/** Each project's current (highest-numbered) revision. */
export function currentRevisions(submittals: Submittal[]): Submittal[] {
  const byProject = new Map<string, Submittal>();
  for (const s of submittals) {
    const cur = byProject.get(s.projectId);
    if (!cur || (s.revNumber ?? 0) > (cur.revNumber ?? 0)) byProject.set(s.projectId, s);
  }
  return [...byProject.values()];
}
