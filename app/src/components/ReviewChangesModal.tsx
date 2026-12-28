// Review changes (spec §10.1 E1): everything the next revision could take
// in, with a checkbox each, and one button that adds the ticked ones to the
// open Draft (starting the next revision when every revision is submitted).

import { useState } from 'react';
import { AlertTriangle, Clock } from 'lucide-react';
import { Modal } from './Modal';
import { reviewableItems, type CoGroup, type NoCoLine, type PackageChanges } from '../utils/submittalChanges';
import type { BomTarget } from '../utils/coApply';

export interface ReviewSelection {
  coNumbers: string[];
  bomTargets: BomTarget[];
}

/** Ticked by default: approved External COs; no-CO lines unless they carry
 *  the post-sales "without a change order" warning. */
const coDefault = (g: CoGroup) => g.kind === 'external' && g.needsReview;

const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

export function ReviewChangesModal({ changes, onApply, onClose }: {
  changes: PackageChanges;
  onApply: (sel: ReviewSelection) => void;
  onClose: () => void;
}) {
  const { cos, noCo } = reviewableItems(changes);
  const warning = changes.noCoMode === 'warning';
  const [coOn, setCoOn] = useState<Set<string>>(() => new Set(cos.filter(coDefault).map((g) => g.co.number)));
  const [noCoOn, setNoCoOn] = useState<Set<string>>(() => new Set(warning ? [] : noCo.map((n) => n.key)));
  const target = changes.draft
    ? `Rev ${changes.draft.revNumber ?? 0}`
    : `a new Rev ${(changes.baseline.revNumber ?? 0) + 1}`;
  const count = coOn.size + noCoOn.size;

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => {
    const n = new Set(set);
    if (n.has(key)) n.delete(key); else n.add(key);
    setter(n);
  };

  const apply = () => onApply({
    coNumbers: cos.filter((g) => coOn.has(g.co.number)).map((g) => g.co.number),
    bomTargets: noCo.filter((n) => noCoOn.has(n.key)).map((n: NoCoLine) => ({
      manufacturer: n.manufacturer, model: n.model, description: n.description, qty: n.after, rooms: n.bomRooms,
    })),
  });

  return (
    <Modal open onClose={onClose} title="Review changes" wide>
      <p className="text-sm text-fg-2 mt-0">
        Tick what {target} should take in. Each change is tagged on its line and can be taken back out from the
        package page.
      </p>

      {cos.length > 0 && (
        <div className="mb-5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-2 mb-2">Change orders</div>
          <ul className="divide-y divide-border border border-border rounded-lg">
            {cos.map((g) => (
              <li key={g.co.id} className="flex items-center gap-3 px-3 py-2">
                <input
                  type="checkbox"
                  className="accent-orange"
                  checked={coOn.has(g.co.number)}
                  onChange={() => toggle(coOn, setCoOn, g.co.number)}
                  aria-label={`Include ${g.co.number}`}
                />
                <span className="font-mono text-sm font-semibold text-accent">{g.co.number}</span>
                <span className="text-sm text-fg truncate flex-1">{g.co.title || g.co.description}</span>
                <span className="text-xs text-fg-2 whitespace-nowrap">
                  {g.kind === 'pending' && <span className="inline-flex items-center gap-1 text-orange-dark"><Clock size={11} /> Pending</span>}
                  {g.kind === 'external' && 'Approved · External'}
                  {g.kind === 'internal' && 'Approved · Internal'}
                  {g.kind === 'unmerged' && 'Approved · not republished'}
                  {' · '}{g.lines.length} line{g.lines.length === 1 ? '' : 's'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {noCo.length > 0 && (
        <div className="mb-5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-2 mb-2 flex items-center gap-1.5">
            {warning && <AlertTriangle size={12} className="text-amber-700" />}
            {warning ? 'Changed in D-Tools without a change order' : 'Changed with no change order'}
          </div>
          {warning && (
            <p className="text-xs text-fg-2 mt-0 mb-2">
              Not ticked by default: on a contracted project these should have come through a change order. Tick the
              ones you've checked.
            </p>
          )}
          <ul className="divide-y divide-border border border-border rounded-lg">
            {noCo.map((n) => (
              <li key={n.key} className="flex items-center gap-3 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-orange"
                  checked={noCoOn.has(n.key)}
                  onChange={() => toggle(noCoOn, setNoCoOn, n.key)}
                  aria-label={`Take in ${n.manufacturer} ${n.model}`}
                />
                <span className="text-[11px] font-semibold uppercase w-28 shrink-0">
                  {n.change === 'added' && <span className="text-green-700">Added · {fmtQty(n.after)}</span>}
                  {n.change === 'removed' && <span className="text-red-600">Removed</span>}
                  {n.change === 'qty' && <span>Qty {fmtQty(n.before)} → {fmtQty(n.after)}</span>}
                  {n.change === 'rooms' && <span>Rooms changed</span>}
                </span>
                <span className="text-fg-2 truncate">{n.manufacturer}</span>
                <span className="font-mono truncate">{n.model}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex justify-end gap-2 pt-2">
        <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
        <button className="btn-primary text-sm" disabled={count === 0} onClick={apply}>
          Add {count} change{count === 1 ? '' : 's'} to {target}
        </button>
      </div>
    </Modal>
  );
}
