// Gantt: one row per item, grouped by category. Deliverables and tasks draw as
// bars from start to due; milestones (and rows with only a due date) as diamonds.
// Colors follow status; overdue rows get a red outline. Click anything to edit it.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDays, categoryLabel, CATEGORIES, daysBetween, healthOf, parseISO, shortDate, statusDef, todayISO, toISO,
  type ProfileLite, type ScheduleCategory, type ScheduleItem,
} from '../../lib/projectSchedule';
import { KindIcon, OwnerAvatars } from './ScheduleShared';

type Zoom = 'days' | 'weeks' | 'months';
const DAY_PX: Record<Zoom, number> = { days: 30, weeks: 12, months: 4 };
const ROW_H = 36;
const LABEL_W = 320;

interface Props {
  items: ScheduleItem[];
  profiles: ProfileLite[];
  groupByCategory: boolean;
  onSelect: (item: ScheduleItem) => void;
}

export function GanttView({ items, profiles, groupByCategory, onSelect }: Props) {
  const [zoom, setZoom] = useState<Zoom>('weeks');
  const scrollRef = useRef<HTMLDivElement>(null);
  const today = todayISO();
  const px = DAY_PX[zoom];

  const dated = useMemo(() => items.filter((i) => i.dueDate || i.startDate), [items]);
  const undated = useMemo(() => items.filter((i) => !i.dueDate && !i.startDate), [items]);

  // Range: a week before the first date to two weeks after the last, always
  // including today, snapped to the start of a month.
  const { from, days } = useMemo(() => {
    const dates = dated.flatMap((x) => [x.startDate, x.dueDate]).filter(Boolean) as string[];
    dates.push(today);
    const min = dates.reduce((a, b) => (a < b ? a : b));
    const max = dates.reduce((a, b) => (a > b ? a : b));
    const start = parseISO(addDays(min, -7));
    start.setDate(1);
    const end = parseISO(addDays(max, 21));
    const f = toISO(start);
    return { from: f, days: Math.max(daysBetween(f, toISO(end)), 60) };
  }, [dated, today]);

  const width = days * px;
  const x = (d: string) => daysBetween(from, d) * px;

  // Put today in view the first time and when the zoom changes.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = Math.max(0, x(today) - (el.clientWidth - LABEL_W) / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, from]);

  const groups = useMemo(() => {
    const sorted = [...dated].sort((a, b) =>
      (a.startDate ?? a.dueDate ?? '').localeCompare(b.startDate ?? b.dueDate ?? '')
      || (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
    if (!groupByCategory) return [{ key: 'all', label: '', rows: sorted }];
    const order: (ScheduleCategory | null)[] = [...CATEGORIES.map((c) => c.value), null];
    return order
      .map((c) => ({ key: c ?? 'none', label: categoryLabel(c), rows: sorted.filter((r) => r.category === c) }))
      .filter((g) => g.rows.length > 0);
  }, [dated, groupByCategory]);

  // Header ticks: months always; weeks (Mondays) unless zoomed out to months.
  const { months, ticks } = useMemo(() => {
    const ms: { left: number; w: number; label: string }[] = [];
    const ts: { left: number; label: string; weekend?: boolean }[] = [];
    const d = parseISO(from);
    for (let i = 0; i < days; i++) {
      const iso = toISO(d);
      if (d.getDate() === 1 || i === 0) {
        const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        const len = Math.min(daysBetween(iso, toISO(next)), days - i);
        ms.push({
          left: i * px, w: len * px,
          label: d.toLocaleDateString('en-US', { month: zoom === 'months' ? 'short' : 'long', year: 'numeric' }),
        });
      }
      if (zoom === 'days') ts.push({ left: i * px, label: String(d.getDate()), weekend: d.getDay() === 0 || d.getDay() === 6 });
      else if (zoom === 'weeks' && d.getDay() === 1) ts.push({ left: i * px, label: `${d.getMonth() + 1}/${d.getDate()}` });
      d.setDate(d.getDate() + 1);
    }
    return { months: ms, ticks: ts };
  }, [from, days, px, zoom]);

  const todayLeft = x(today) + px / 2;

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      <div className="flex items-center justify-between px-5 py-3 border-b border-border">
        <div className="text-xs text-fg-2">
          {dated.length} scheduled{undated.length > 0 && ` · ${undated.length} without dates (listed below)`}
        </div>
        <div className="flex items-center gap-3">
          <Legend />
          <div className="inline-flex border border-border rounded-lg overflow-hidden text-xs">
            {(['days', 'weeks', 'months'] as Zoom[]).map((z) => (
              <button
                key={z}
                onClick={() => setZoom(z)}
                className={`px-2.5 py-1.5 capitalize ${zoom === z ? 'bg-navy text-white' : 'text-fg-2 hover:bg-surface'} ${z !== 'days' ? 'border-l border-border' : ''}`}
              >
                {z}
              </button>
            ))}
          </div>
          <button
            className="btn-secondary text-xs py-1.5"
            onClick={() => {
              const el = scrollRef.current;
              if (el) el.scrollTo({ left: Math.max(0, x(today) - (el.clientWidth - LABEL_W) / 3), behavior: 'smooth' });
            }}
          >
            Today
          </button>
        </div>
      </div>

      {dated.length === 0 ? (
        <div className="px-6 py-12 text-center text-sm text-fg-2">Add start or due dates in the list to see the Gantt.</div>
      ) : (
        <div ref={scrollRef} className="overflow-x-auto">
          <div style={{ width: LABEL_W + width }} className="relative">
            {/* Header */}
            <div className="flex border-b border-border bg-surface/60">
              <div className="sticky left-0 z-20 bg-surface border-r border-border shrink-0 flex items-end px-4 pb-1.5 text-[11px] uppercase tracking-wider font-semibold text-fg-2" style={{ width: LABEL_W, height: zoom === 'months' ? 28 : 48 }}>
                Item
              </div>
              <div className="relative shrink-0" style={{ width, height: zoom === 'months' ? 28 : 48 }}>
                {months.map((m) => (
                  <div key={m.left} className="absolute top-0 h-6 border-l border-border px-1.5 text-[11px] font-semibold text-accent truncate leading-6" style={{ left: m.left, width: m.w }}>
                    {m.label}
                  </div>
                ))}
                {ticks.map((t) => (
                  <div
                    key={t.left}
                    className={`absolute top-6 h-6 text-[10px] leading-6 text-center ${t.weekend ? 'text-fg-3' : 'text-fg-2'}`}
                    style={{ left: t.left, width: zoom === 'days' ? px : 7 * px }}
                  >
                    {zoom === 'days' ? t.label : <span className="pl-1 block text-left border-l border-border/70">{t.label}</span>}
                  </div>
                ))}
              </div>
            </div>

            {/* Rows */}
            <div className="relative">
              {/* Grid lines, weekend shading and today, drawn once behind every row */}
              <div className="absolute inset-y-0 pointer-events-none" style={{ left: LABEL_W, width }}>
                {zoom === 'days' && ticks.filter((t) => t.weekend).map((t) => (
                  <div key={t.left} className="absolute inset-y-0 bg-surface/70" style={{ left: t.left, width: px }} />
                ))}
                {zoom === 'weeks' && ticks.map((t) => (
                  <div key={t.left} className="absolute inset-y-0 border-l border-border/50" style={{ left: t.left }} />
                ))}
                {months.map((m) => (
                  <div key={m.left} className="absolute inset-y-0 border-l border-border" style={{ left: m.left }} />
                ))}
                <div className="absolute inset-y-0 w-0.5 bg-orange z-10" style={{ left: todayLeft }} title={`Today, ${shortDate(today)}`} />
              </div>

              {groups.map((g) => (
                <div key={g.key}>
                  {g.label && (
                    <div className="flex border-b border-border bg-surface/40">
                      <div className="sticky left-0 z-10 bg-surface px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-fg-2 border-r border-border" style={{ width: LABEL_W }}>
                        {g.label} <span className="font-medium text-fg-3">({g.rows.length})</span>
                      </div>
                      <div style={{ width }} />
                    </div>
                  )}
                  {g.rows.map((item) => (
                    <GanttRow key={item.id} item={item} profiles={profiles} x={x} px={px} width={width} onSelect={onSelect} />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {undated.length > 0 && (
        <div className="border-t border-border px-5 py-3">
          <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-fg-2 mb-2">Not scheduled yet</div>
          <div className="flex flex-wrap gap-2">
            {undated.map((item) => (
              <button key={item.id} onClick={() => onSelect(item)} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border text-xs text-fg hover:border-accent">
                <KindIcon kind={item.kind} size={11} /> {item.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function GanttRow({ item, profiles, x, px, width, onSelect }: {
  item: ScheduleItem;
  profiles: ProfileLite[];
  x: (d: string) => number;
  px: number;
  width: number;
  onSelect: (item: ScheduleItem) => void;
}) {
  const s = statusDef(item.status);
  const overdue = healthOf(item) === 'overdue';
  const isBar = item.kind !== 'milestone' && !!item.startDate && !!item.dueDate;
  const point = item.dueDate ?? item.startDate!;
  const tip = `${item.title}\n${statusDef(item.status).label}${item.startDate && item.kind !== 'milestone' ? ` · ${shortDate(item.startDate)} → ` : ' · '}${shortDate(item.dueDate)}${overdue ? ' · overdue' : ''}`;

  let mark: React.ReactNode;
  if (isBar) {
    const left = x(item.startDate!);
    const w = Math.max((daysBetween(item.startDate!, item.dueDate!) + 1) * px, 6);
    const labelInside = w > item.title.length * 6.5 + 16;
    mark = (
      <>
        <button
          onClick={() => onSelect(item)}
          title={tip}
          className="absolute top-[8px] h-5 rounded-md text-[11px] font-semibold text-white px-2 truncate text-left hover:brightness-110"
          style={{
            left, width: w, background: s.bar,
            boxShadow: overdue ? '0 0 0 2px #EF4444' : undefined,
          }}
        >
          {labelInside ? item.title : ''}
        </button>
        {!labelInside && (
          <span className="absolute top-[10px] text-[11px] text-fg-2 whitespace-nowrap pointer-events-none" style={{ left: left + w + 6 }}>
            {item.title}
          </span>
        )}
      </>
    );
  } else {
    const left = x(point) + px / 2;
    mark = (
      <>
        <button
          onClick={() => onSelect(item)}
          title={tip}
          className="absolute top-[11px] w-3.5 h-3.5 -ml-[7px] rotate-45 rounded-[2px] hover:scale-125 transition-transform"
          style={{
            left,
            background: s.bar,
            outline: overdue ? '2px solid #EF4444' : undefined,
            outlineOffset: 1,
          }}
        />
        <span className="absolute top-[10px] text-[11px] text-fg-2 whitespace-nowrap pointer-events-none" style={{ left: left + 12 }}>
          {item.title}
        </span>
      </>
    );
  }

  return (
    <div className="flex border-b border-border-soft hover:bg-surface/30 group">
      <button
        onClick={() => onSelect(item)}
        className="sticky left-0 z-10 bg-surface-2 group-hover:bg-surface border-r border-border px-4 flex items-center gap-2 text-left shrink-0"
        style={{ width: LABEL_W, height: ROW_H }}
      >
        <KindIcon kind={item.kind} />
        <span className="text-[13px] text-fg truncate flex-1">{item.title}</span>
        <OwnerAvatars ids={item.ownerIds} external={item.externalOwner} profiles={profiles} max={2} compact />
      </button>
      <div className="relative shrink-0" style={{ width, height: ROW_H }}>{mark}</div>
    </div>
  );
}

function Legend() {
  const shown = ['not_started', 'in_progress', 'internal_review', 'issued', 'revise_resubmit', 'complete'] as const;
  return (
    <div className="hidden xl:flex items-center gap-2.5 text-[11px] text-fg-2">
      {shown.map((v) => {
        const s = statusDef(v);
        return (
          <span key={v} className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.bar }} />
            {v === 'complete' ? 'Done' : s.label}
          </span>
        );
      })}
    </div>
  );
}
