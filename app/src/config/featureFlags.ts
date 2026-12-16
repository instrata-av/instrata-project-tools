/** Features gated off for the v1 team rollout. The full-suite branch is the
 *  long-term home of these tools; flip to true (or merge from full-suite)
 *  when a feature is ready to ship. Gates cover routes (App.tsx), sidebar
 *  nav (Layout.tsx), overview tool cards (ProjectOverview.tsx), and
 *  dashboard widgets (Dashboard.tsx, AdminDashboardSection.tsx). */
export const FEATURES = {
  autoReview:  true,
  bidLeveling: false,
  ownerManual: false,
  schedule:    true,  // schedule & milestones (project_schedule_items)
  operations:  false, // purchasing, inventory
  drawings:    false, // post-sales Drawings + BoM Scrub (beta; admins always see it)
  estimating:  false, // pre-sales Estimating (beta; admins always see it)
} as const;
