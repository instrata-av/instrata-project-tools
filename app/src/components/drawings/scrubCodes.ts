// Scrub codes (spec §6.1) and how they look (chips: ScrubChip.tsx). D-9: the codes and colors are a
// beta draft to vet with the post-sales engineering manager. Change labels,
// help text or colors here; the log, report, review tab and PDF all read this.
import type { ScrubCode } from '../../lib/drawings';
import type { ScrubCategory } from '../../lib/drawingScrub';

export interface CodeInfo {
  label: string;
  help: string;
  /** Tailwind classes for the chip (status tokens, so dark mode works). */
  chip: string;
  /** PDF colors [r, g, b] 0–1 for the chip background and text. */
  pdf: { bg: [number, number, number]; fg: [number, number, number] };
  /** Engineers pick it in the log; the others are computed by the scrub. */
  engineerSet: boolean;
}

const GREEN = { chip: 'bg-status-success-bg text-status-success-fg', pdf: { bg: [0.86, 0.99, 0.91], fg: [0.08, 0.5, 0.24] } } as const;
const AMBER = { chip: 'bg-status-warn-bg text-status-warn-fg', pdf: { bg: [1, 0.98, 0.76], fg: [0.63, 0.38, 0.03] } } as const;
const RED = { chip: 'bg-status-danger-bg text-status-danger-fg', pdf: { bg: [1, 0.89, 0.89], fg: [0.73, 0.11, 0.11] } } as const;
const GREY = { chip: 'bg-status-neutral-bg text-status-neutral-fg', pdf: { bg: [0.95, 0.96, 0.96], fg: [0.29, 0.33, 0.39] } } as const;
const BLUE = { chip: 'bg-status-info-bg text-status-info-fg', pdf: { bg: [0.86, 0.92, 1], fg: [0.11, 0.31, 0.85] } } as const;

const c = (color: { chip: string; pdf: { bg: readonly number[]; fg: readonly number[] } }) =>
  ({ chip: color.chip, pdf: { bg: [...color.pdf.bg] as [number, number, number], fg: [...color.pdf.fg] as [number, number, number] } });

export const SCRUB_CODES: Record<ScrubCode, CodeInfo> = {
  VAL:  { label: 'Validated', help: 'In the D-Tools BoM, current, quantity matches', ...c(GREEN), engineerSet: false },
  ADD:  { label: 'Added', help: 'Added by post-sales; not in D-Tools', ...c(AMBER), engineerSet: true },
  REP:  { label: 'Replaced', help: 'Replaces a D-Tools item (discontinued, wrong, better fit)', ...c(AMBER), engineerSet: true },
  REM:  { label: 'Removed', help: 'In D-Tools, not on the drawings, set complete', ...c(RED), engineerSet: false },
  QTY:  { label: 'Quantity', help: 'On both, quantity differs', ...c(AMBER), engineerSet: false },
  OFE:  { label: 'Owner furnished', help: 'Owner furnished equipment', ...c(GREY), engineerSet: true },
  MISC: { label: 'Misc', help: 'Itemized miscellaneous material', ...c(BLUE), engineerSet: true },
  BBO:  { label: 'By others', help: 'Not ours to supply', ...c(GREY), engineerSet: true },
};

/** Codes an engineer can pick on a log row (blank = let the scrub decide). */
export const ENGINEER_CODES = (Object.keys(SCRUB_CODES) as ScrubCode[]).filter((k) => SCRUB_CODES[k].engineerSet);

export const CATEGORY_INFO: Record<ScrubCategory, { label: string; chip: string }> = {
  changed:        { label: 'Changed',            chip: 'bg-status-warn-bg text-status-warn-fg' },
  pending:        { label: 'Pending',            chip: 'bg-status-info-bg text-status-info-fg' },
  validated:      { label: 'Validated',          chip: 'bg-status-success-bg text-status-success-fg' },
  not_drawn_keep: { label: 'Excluded',           chip: 'bg-status-neutral-bg text-status-neutral-fg' },
};

export const PENDING_REASON: Record<string, string> = {
  not_validated: 'Not validated by the engineer yet',
  sheets_not_done: 'Not on the drawings, and sheets are still in progress',
  discontinued: 'Discontinued: replace it or add a keep note',
  not_placed: 'Misc group not placed in a typical or room yet',
};

/** Why a line is left out of the comparison. */
export const EXCLUDED_REASON: Record<string, string> = {
  shipping: 'S&H', services: 'Technical Services', keep: 'Kept, not drawn', location: 'Excluded location',
  misc: 'Misc allocation (not itemized in CAD)', discount: 'Discount',
};
