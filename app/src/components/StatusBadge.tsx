// Background + foreground hex pairs so we can render the optional dot in the
// same color as the text. Inline styles avoid Tailwind purging dynamic classes.
const colorMap: Record<string, [string, string]> = {
  // Document statuses
  Draft: ['var(--color-status-neutral-bg)', 'var(--color-status-neutral-fg)'],
  Submitted: ['var(--color-status-info-bg)', 'var(--color-status-info-fg)'],
  Open: ['var(--color-status-info-bg)', 'var(--color-status-info-fg)'],
  Approved: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  Complete: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  Closed: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  'Revise & Resubmit': ['var(--color-status-warn-bg)', 'var(--color-status-warn-fg)'],
  Answered: ['color-mix(in srgb, var(--color-accent) 10%, transparent)', 'var(--color-accent)'],
  Void: ['var(--color-gray-50, #F9FAFB)', 'var(--color-gray-400, #9CA3AF)'],
  Overdue: ['var(--color-status-danger-bg)', 'var(--color-status-danger-fg)'],
  Critical: ['var(--color-status-danger-bg)', 'var(--color-status-danger-fg)'],
  'N/A': ['var(--color-status-neutral-bg)', 'var(--color-gray-500, #6B7280)'],
  Standard: ['var(--color-status-neutral-bg)', 'var(--color-status-neutral-fg)'],

  // Monday.com pre-sales pipeline statuses
  'Not Started': ['var(--color-status-neutral-bg)', 'var(--color-status-neutral-fg)'],
  'In Progress': ['color-mix(in srgb, var(--color-orange) 10%, transparent)', 'var(--color-orange-dark)'],
  'On Hold': ['var(--color-status-warn-bg)', 'var(--color-amber-800, #92400E)'],
  Review: ['var(--color-status-info-bg)', 'var(--color-status-info-fg)'],
  'Follow Up': ['var(--color-status-warn-bg)', 'var(--color-status-warn-fg)'],
  Won: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  Lost: ['var(--color-status-danger-bg)', 'var(--color-status-danger-fg)'],
  'Declined to Bid': ['var(--color-status-neutral-bg)', 'var(--color-gray-500, #6B7280)'],
  Rebid: ['color-mix(in srgb, var(--color-accent) 10%, transparent)', 'var(--color-accent)'],

  // Monday.com post-sales pipeline statuses (Won/Not Started/In Progress reuse the above)
  Install: ['color-mix(in srgb, var(--color-blue) 12%, transparent)', 'var(--color-blue)'],
  'Close Out': ['color-mix(in srgb, var(--color-accent) 12%, transparent)', 'var(--color-accent)'],
  Completed: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],

  // Legacy ProjectStatus values (kept while old projects exist)
  Active: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  'In Review': ['var(--color-status-info-bg)', 'var(--color-status-info-fg)'],
  'Pending Closeout': ['var(--color-status-warn-bg)', 'var(--color-status-warn-fg)'],

  // Phase tags
  'Pre-Sales': ['color-mix(in srgb, var(--color-blue) 10%, transparent)', 'var(--color-blue)'],
  'Post-Sales': ['color-mix(in srgb, var(--color-accent) 10%, transparent)', 'var(--color-accent)'],

  // Auto-Review
  Recommended: ['var(--color-status-success-bg)', 'var(--color-status-success-fg)'],
  Flagged: ['var(--color-status-danger-bg)', 'var(--color-status-danger-fg)'],
  'Ready for Review': ['var(--color-status-info-bg)', 'var(--color-status-info-fg)'],
};

export function StatusBadge({ status, dot }: { status: string; dot?: boolean }) {
  const [bg, fg] = colorMap[status] ?? colorMap.Draft;
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap"
      style={{ background: bg, color: fg }}
    >
      {dot && <span className="w-1.5 h-1.5 rounded-full" style={{ background: fg }} />}
      {status}
    </span>
  );
}
