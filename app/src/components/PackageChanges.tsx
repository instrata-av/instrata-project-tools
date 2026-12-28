// "Changes since Rev N" on the submittal package landing page (Phase D,
// spec §3.3). Read-only view of utils/submittalChanges: what moved in the
// D-Tools BoM since the last package went out, grouped by change order.

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Clock, EyeOff, GitCompare, Info } from 'lucide-react';
import { reviewableItems, type CoGroup, type CoGroupKind, type CoLine, type NoCoLine, type PackageChanges } from '../utils/submittalChanges';

interface Props {
  changes: PackageChanges;
  canEdit: boolean;
  onToggleInclude: (coNumber: string, include: boolean) => void;
  /** Opens Review changes. */
  onReview: () => void;
}

const fmtMoney = (n: number) =>
  `${n < 0 ? '−' : '+'}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Order on the page: what needs action first.
const KIND_ORDER: CoGroupKind[] = ['external', 'internal', 'unmerged', 'pending', 'no_detail', 'no_impact', 'rejected'];

export function PackageChangesSection({ changes, canEdit, onToggleInclude, onReview }: Props) {
  const [showRejected, setShowRejected] = useState(false);
  const rev = `Rev ${changes.baseline.revNumber ?? 0}`;
  const groups = [...changes.groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  // A rejected CO whose lines are still in the Draft stays in view, so they
  // can be taken back out.
  const rejected = groups.filter((g) => g.kind === 'rejected' && !g.inDraft);
  const visible = groups.filter((g) => g.kind !== 'rejected' || g.inDraft);
  const draftRev = changes.draft ? `Rev ${changes.draft.revNumber ?? 0}` : undefined;
  const nextRev = `Rev ${Math.max(changes.baseline.revNumber ?? 0, changes.draft?.revNumber ?? 0) + (changes.draft ? 0 : 1)}`;
  const pending = groups.filter((g) => g.kind === 'pending');
  const approvedNew = groups.filter((g) => g.needsReview);
  const nothing = visible.length === 0 && changes.noCo.length === 0;
  const reviewable = reviewableItems(changes);
  const reviewCount = reviewable.cos.length + reviewable.noCo.length;

  return (
    <section className="mt-8">
      <div className="flex items-center gap-2 mb-1">
        <GitCompare size={18} className="text-accent" />
        <h3 className="text-[17px] font-bold text-accent m-0">
          {changes.baselineIsDraft ? `D-Tools changes not in ${rev} (draft)` : `Changes since ${rev}`}
        </h3>
        {canEdit && reviewCount > 0 && (
          <button className="btn-orange text-sm ml-auto" onClick={onReview}>
            Review changes ({reviewCount})
          </button>
        )}
      </div>
      <p className="text-[13px] text-fg-2 mt-0 mb-4">
        {changes.baselineIsDraft
          ? `Nothing has been submitted yet, so this compares the D-Tools BoM to the ${rev} draft.`
          : `Compares the D-Tools BoM to ${rev}, the last package submitted, and explains each difference by change order.`}
        {' '}Nothing here changes the package.
      </p>

      {changes.needsRepublish && (
        <Banner tone="warn" icon={<AlertTriangle size={16} />}>
          <strong>Approved in D-Tools but not in the synced quote.</strong> Republish the project in D-Tools and
          re-sync, so these change orders' lines reach the BoM.
        </Banner>
      )}
      {approvedNew.length > 0 && (
        <Banner tone="orange" icon={<Info size={16} />}>
          <strong>Approved changes need review.</strong>{' '}
          {approvedNew.map((g) => g.co.number).join(', ')} {approvedNew.length === 1 ? 'changes' : 'change'} the
          package since {rev}, so the next revision needs to take {approvedNew.length === 1 ? 'it' : 'them'} in.
          Use Review changes to add {approvedNew.length === 1 ? 'it' : 'them'} to the Draft.
        </Banner>
      )}
      {nothing && (
        <div className="rounded-xl border border-border bg-surface-2 px-5 py-4 text-sm text-fg-2 flex items-center gap-2">
          <CheckCircle2 size={16} className="text-green-600" /> Nothing has changed in D-Tools since {rev}.
        </div>
      )}

      <div className="flex flex-col gap-3">
        {visible.map((g) => (
          <CoGroupCard
            key={g.co.id}
            group={g}
            rev={rev}
            draftRev={draftRev}
            nextRev={nextRev}
            canEdit={canEdit}
            onToggleInclude={onToggleInclude}
            defaultOpen={g.needsReview || g.kind === 'unmerged'}
          />
        ))}
        {changes.noCo.length > 0 && <NoCoCard lines={changes.noCo} mode={changes.noCoMode} rev={rev} draftRev={draftRev} />}
      </div>

      {pending.length > 0 && (
        <p className="text-xs text-fg-2 mt-3 mb-0">
          Pending change orders stay out of the package unless you tick Include in package. Their lines then print
          tagged as pending until D-Tools approves them, and unticking takes them back out.
        </p>
      )}
      {rejected.length > 0 && (
        <div className="mt-3">
          <button className="text-xs text-fg-2 hover:text-accent" onClick={() => setShowRejected((v) => !v)}>
            {showRejected ? 'Hide' : 'Show'} {plural(rejected.length, 'rejected change order')}
          </button>
          {showRejected && (
            <div className="flex flex-col gap-3 mt-2">
              {rejected.map((g) => (
                <CoGroupCard key={g.co.id} group={g} rev={rev} nextRev={nextRev} canEdit={false} onToggleInclude={onToggleInclude} defaultOpen={false} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Banner({ tone, icon, children }: { tone: 'warn' | 'orange'; icon: React.ReactNode; children: React.ReactNode }) {
  const cls = tone === 'warn'
    ? 'border-amber-300 bg-amber-50 text-amber-900'
    : 'border-orange/40 bg-orange/5 text-fg';
  return (
    <div className={`mb-3 flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm ${cls}`}>
      <span className={`shrink-0 mt-0.5 ${tone === 'warn' ? 'text-amber-700' : 'text-orange'}`}>{icon}</span>
      <div>{children}</div>
    </div>
  );
}

const KIND_LABEL: Record<CoGroupKind, string> = {
  external: 'Approved · External',
  internal: 'Approved · Internal',
  unmerged: 'Approved · not in the synced quote',
  pending: 'Pending · not contracted',
  no_impact: 'No submittal impact',
  no_detail: 'No line detail yet',
  rejected: 'Rejected',
};

function Chip({ children, tone }: { children: React.ReactNode; tone: 'orange' | 'green' | 'gray' | 'amber' | 'navy' }) {
  const styles: Record<typeof tone, string> = {
    orange: 'bg-orange/10 text-orange-dark border-orange/30',
    green: 'bg-green-50 text-green-700 border-green-200',
    gray: 'bg-surface text-fg-2 border-border',
    amber: 'bg-amber-50 text-amber-800 border-amber-200',
    navy: 'bg-navy/5 text-accent border-navy/20',
  };
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${styles[tone]}`}>
      {children}
    </span>
  );
}

function CoGroupCard({ group, rev, draftRev, nextRev, canEdit, onToggleInclude, defaultOpen }: {
  group: CoGroup;
  rev: string;
  /** The open Draft, e.g. "Rev 1"; undefined when there isn't one. */
  draftRev?: string;
  /** Where ticking puts the lines: the Draft, or the revision it would start. */
  nextRev: string;
  canEdit: boolean;
  onToggleInclude: (coNumber: string, include: boolean) => void;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { co, kind, lines } = group;
  const isPending = kind === 'pending';
  const hidden = kind === 'internal' && !group.included;
  const newCount = lines.filter((l) => l.state === 'new' || l.state === 'partial').length;
  const expandable = lines.length > 0;

  let status: React.ReactNode = null;
  if (group.inDraft) {
    status = kind === 'rejected'
      ? <Chip tone="amber"><AlertTriangle size={10} /> Rejected, but in {draftRev} draft</Chip>
      : <Chip tone="green"><CheckCircle2 size={10} /> In {draftRev} draft</Chip>;
  } else if (kind === 'external' || kind === 'internal') {
    status = group.alreadyInRevision
      ? <Chip tone="green"><CheckCircle2 size={10} /> Already in {rev}</Chip>
      : hidden
        ? <Chip tone="gray"><EyeOff size={10} /> Hidden from the package</Chip>
        : <Chip tone="orange">Needs review · {plural(newCount, 'line')}</Chip>;
  } else if (kind === 'pending') {
    status = <Chip tone="gray">{plural(lines.length, 'line')}</Chip>;
  } else if (kind === 'unmerged') {
    status = <Chip tone="amber"><AlertTriangle size={10} /> Republish in D-Tools and re-sync · {plural(lines.length, 'line')}</Chip>;
  } else if (kind === 'no_impact') {
    status = <Chip tone="gray">Labor or fees only · nothing prints</Chip>;
  } else if (kind === 'no_detail') {
    status = <Chip tone="gray">Lines not published from D-Tools yet</Chip>;
  }

  return (
    <div
      className={`rounded-xl border bg-surface-2 shadow-sm overflow-hidden ${
        isPending ? 'border-orange/50 border-l-4 border-l-orange' : 'border-border'
      } ${kind === 'rejected' ? 'opacity-70' : ''}`}
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          className={`flex items-center gap-3 min-w-0 flex-1 text-left ${expandable ? '' : 'cursor-default'}`}
          onClick={() => expandable && setOpen((v) => !v)}
          aria-expanded={expandable ? open : undefined}
        >
          {expandable
            ? (open ? <ChevronDown size={16} className="text-fg-2 shrink-0" /> : <ChevronRight size={16} className="text-fg-2 shrink-0" />)
            : <span className="w-4 shrink-0" />}
          <span className="font-mono text-sm font-semibold text-accent shrink-0">{co.number}</span>
          <span className="text-sm text-fg truncate">{co.title || co.description}</span>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          <Chip tone={isPending ? 'orange' : kind === 'rejected' ? 'gray' : 'navy'}>
            {isPending && <Clock size={10} />}{KIND_LABEL[kind]}
          </Chip>
          {status}
          <span className="text-xs font-mono text-fg-2 w-20 text-right">{fmtMoney(co.amount)}</span>
        </div>
      </div>

      {(group.canInclude || group.includeBlocked) && (
        <div className="flex items-center gap-3 px-4 pb-3 -mt-1 text-xs text-fg-2">
          <label className={`inline-flex items-center gap-2 ${canEdit && group.canInclude ? 'cursor-pointer' : 'opacity-60'}`}>
            <input
              type="checkbox"
              className="accent-orange"
              checked={group.inDraft}
              disabled={!canEdit || !group.canInclude}
              onChange={(e) => onToggleInclude(co.number, e.target.checked)}
            />
            <span className="font-medium text-fg">Include in package</span>
          </label>
          <span>{includeText(group, draftRev, nextRev)}</span>
        </div>
      )}

      {isPending && open && (
        <div className="mx-4 mb-2 rounded-md bg-orange/10 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-orange-dark">
          Pending — not contracted{group.inDraft ? ` · in the package, tagged ${co.number} · Pending` : ' · not part of the package'}
        </div>
      )}

      {open && expandable && (
        <div className="border-t border-border overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-fg-2">
                <th className="px-4 py-2 font-semibold">Change</th>
                <th className="px-4 py-2 font-semibold text-right">Qty</th>
                <th className="px-4 py-2 font-semibold">Manufacturer</th>
                <th className="px-4 py-2 font-semibold">Model</th>
                <th className="px-4 py-2 font-semibold">Description</th>
                <th className="px-4 py-2 font-semibold">Room</th>
                {(kind === 'external' || kind === 'internal') && <th className="px-4 py-2 font-semibold">Since {rev}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.map((l) => <CoLineRow key={l.item.id} line={l} rev={rev} showState={kind === 'external' || kind === 'internal'} />)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CoLineRow({ line, rev, showState }: { line: CoLine; rev: string; showState: boolean }) {
  const { item, state, attributed } = line;
  const removed = item.changeType === 'Removed';
  const changeLabel = item.changeType === 'Other' ? 'Changed' : item.changeType;
  return (
    <tr className={state === 'in_revision' ? 'text-fg-2' : ''}>
      <td className="px-4 py-2">
        <span className={`text-[11px] font-semibold uppercase ${removed ? 'text-red-600' : item.changeType === 'Added' ? 'text-green-700' : 'text-fg-2'}`}>
          {changeLabel}
        </span>
      </td>
      <td className="px-4 py-2 text-right font-mono">{removed ? '−' : item.changeType === 'Added' ? '+' : ''}{fmtQty(item.qty)}</td>
      <td className="px-4 py-2">{item.manufacturer}</td>
      <td className={`px-4 py-2 font-mono ${removed ? 'line-through decoration-red-400' : ''}`}>{item.model}</td>
      <td className="px-4 py-2 max-w-[320px] truncate" title={item.description}>{item.description}</td>
      <td className="px-4 py-2 text-fg-2">{item.location || '—'}</td>
      {showState && (
        <td className="px-4 py-2">
          {state === 'new' && <Chip tone="orange">New</Chip>}
          {state === 'partial' && <Chip tone="amber">Partly new: {attributed > 0 ? '+' : '−'}{fmtQty(Math.abs(attributed))} of {fmtQty(item.qty)}</Chip>}
          {state === 'in_revision' && <Chip tone="green">In {rev}</Chip>}
          {state === 'listed' && <span className="text-xs text-fg-2">Price only</span>}
        </td>
      )}
    </tr>
  );
}

function NoCoCard({ lines, mode, rev, draftRev }: { lines: NoCoLine[]; mode: PackageChanges['noCoMode']; rev: string; draftRev?: string }) {
  const [open, setOpen] = useState(true);
  const warning = mode === 'warning';
  return (
    <div className={`rounded-xl border bg-surface-2 shadow-sm overflow-hidden ${warning ? 'border-amber-300' : 'border-border'}`}>
      <button className="w-full flex items-center gap-3 px-4 py-3 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? <ChevronDown size={16} className="text-fg-2 shrink-0" /> : <ChevronRight size={16} className="text-fg-2 shrink-0" />}
        {warning && <AlertTriangle size={15} className="text-amber-700 shrink-0" />}
        <span className="text-sm font-semibold text-accent">
          {warning ? 'Changed in D-Tools without a change order' : 'Changed with no change order'}
        </span>
        <span className="ml-auto"><Chip tone={warning ? 'amber' : 'gray'}>{plural(lines.length, 'line')}</Chip></span>
      </button>
      {open && (
        <>
          <p className="px-4 pb-2 -mt-1 text-xs text-fg-2 m-0">
            {warning
              ? `On a contracted project every change should come through a change order. These BoM changes since ${rev} don't match one, so someone should check them before they go into the next revision.`
              : `BoM changes since ${rev} that no change order explains. Normal while a quote is still moving.`}
          </p>
          <div className="border-t border-border overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-fg-2">
                  <th className="px-4 py-2 font-semibold">Change</th>
                  <th className="px-4 py-2 font-semibold">Manufacturer</th>
                  <th className="px-4 py-2 font-semibold">Model</th>
                  <th className="px-4 py-2 font-semibold">Description</th>
                  <th className="px-4 py-2 font-semibold">Rooms</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {l.change === 'added' && <span className="text-[11px] font-semibold uppercase text-green-700">Added · {fmtQty(l.after)}</span>}
                      {l.change === 'removed' && <span className="text-[11px] font-semibold uppercase text-red-600">Removed · was {fmtQty(l.before)}</span>}
                      {l.change === 'qty' && <span className="text-[11px] font-semibold uppercase text-fg">Qty {fmtQty(l.before)} → {fmtQty(l.after)}</span>}
                      {l.change === 'rooms' && <span className="text-[11px] font-semibold uppercase text-fg">Rooms changed</span>}
                      {l.inDraft && <div className="mt-1"><Chip tone="green"><CheckCircle2 size={10} /> In {draftRev} draft</Chip></div>}
                    </td>
                    <td className="px-4 py-2">{l.manufacturer}</td>
                    <td className={`px-4 py-2 font-mono ${l.change === 'removed' ? 'line-through decoration-red-400' : ''}`}>{l.model}</td>
                    <td className="px-4 py-2 max-w-[320px] truncate" title={l.description}>{l.description}</td>
                    <td className="px-4 py-2 text-fg-2 text-xs">
                      {l.rooms.map((r) => `${r.room || 'No room'} (${fmtQty(r.qty)})`).join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/** The line beside Include in package: what ticking or unticking does. */
function includeText(group: CoGroup, draftRev: string | undefined, nextRev: string): string {
  const { co, kind } = group;
  if (group.includeBlocked) return group.includeBlocked;
  if (group.inDraft) {
    if (kind === 'rejected') return `Rejected in D-Tools. Untick to take its lines back out of ${draftRev}.`;
    return `Its lines are in ${draftRev}${kind === 'pending' ? `, tagged ${co.number} · Pending until D-Tools approves it` : `, tagged ${co.number}`}. Untick to take them back out.`;
  }
  const where = draftRev ? `${draftRev} (draft)` : `a new ${nextRev} draft`;
  if (kind === 'pending') return `Not contracted yet. Tick to add its lines to ${where} ahead of approval, tagged ${co.number} · Pending.`;
  if (kind === 'internal') return `An internal change: its lines stay out of the package unless you tick this, which adds them to ${where}.`;
  if (kind === 'unmerged') return `Tick to add its lines to ${where} now, before D-Tools is republished.`;
  return `Tick to add its lines to ${where}, tagged ${co.number}.`;
}
