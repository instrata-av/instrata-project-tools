// Scrub code and category chips. Labels and colors live in scrubCodes.ts (D-9).
import type { ScrubCode } from '../../lib/drawings';
import type { ScrubCategory } from '../../lib/drawingScrub';
import { CATEGORY_INFO, SCRUB_CODES } from './scrubCodes';

export function ScrubChip({ code, title }: { code: ScrubCode | null | undefined; title?: string }) {
  if (!code) return <span className="text-fg-3 text-xs">—</span>;
  const info = SCRUB_CODES[code];
  return (
    <span title={title ?? `${info.label}: ${info.help}`}
      className={`inline-block text-[10px] font-bold tracking-wide px-1.5 py-0.5 rounded ${info.chip}`}>
      {code}
    </span>
  );
}

export function CategoryChip({ category }: { category: ScrubCategory }) {
  const info = CATEGORY_INFO[category];
  return <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full ${info.chip}`}>{info.label}</span>;
}
