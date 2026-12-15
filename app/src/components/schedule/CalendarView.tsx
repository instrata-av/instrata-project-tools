// Month calendar: each item sits on its due date (milestones on their date), with
// an outlined "starts" chip on its start date. Click a chip to edit the item.
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { healthOf, parseISO, statusDef, todayISO, toISO, type ScheduleItem } from '../../lib/projectSchedule';

const MAX_PER_DAY = 4;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface Entry { item: ScheduleItem; kind: 'due' | 'start' }

export function CalendarView({ items, showStarts, onSelect }: {
  items: ScheduleItem[];
  showStarts: boolean;
  onSelect: (item: ScheduleItem) => void;
}) {
  const today = todayISO();
  const [month, setMonth] = useState(() => {
    const d = parseISO(today);
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const byDay = useMemo(() => {
    const m = new Map<string, Entry[]>();
    const add = (d: string, e: Entry) => m.set(d, [...(m.get(d) ?? []), e]);
    for (const item of items) {
      if (item.dueDate) add(item.dueDate, { item, kind: 'due' });
      if (showStarts && item.kind !== 'milestone' && item.startDate && item.startDate !== item.dueDate) {
        add(item.startDate, { item, kind: 'start' });
      }
    }
    return m;
  }, [items, showStarts]);

  const cells = useMemo(() => {
    const first = new Date(month);
    first.setDate(1 - first.getDay());
    const out: string[] = [];
    const d = new Date(first);
    // Six rows covers every month layout.
    for (let i = 0; i < 42; i++) { out.push(toISO(d)); d.setDate(d.getDate() + 1); }
    // Drop a trailing week that's entirely next month.
    const lastRowStart = parseISO(out[35]);
    if (lastRowStart.getMonth() !== month.getMonth()) out.splice(35, 7);
    return out;
  }, [month]);

  const shift = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const monthItems = items.filter((i) => i.dueDate && parseISO(i.dueDate).getMonth() === month.getMonth() && parseISO(i.dueDate).getFullYear() === month.getFullYear());

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <button className="p-1.5 rounded-md hover:bg-surface text-fg-2" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} /></button>
          <div className="text-base font-semibold text-accent w-[170px] text-center">
            {month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </div>
          <button className="p-1.5 rounded-md hover:bg-surface text-fg-2" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} /></button>
          <button className="btn-secondary text-xs py-1.5 ml-1" onClick={() => { const d = parseISO(today); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>
            Today
          </button>
        </div>
        <div className="text-xs text-fg-2">{monthItems.length} due this month</div>
      </div>
      <div className="grid grid-cols-7 border-b border-border bg-surface/60">
        {WEEKDAYS.map((w) => (
          <div key={w} className="px-2 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-fg-2">{w}</div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((iso, i) => (
          <DayCell
            key={iso}
            iso={iso}
            inMonth={parseISO(iso).getMonth() === month.getMonth()}
            isToday={iso === today}
            entries={byDay.get(iso) ?? []}
            lastCol={i % 7 === 6}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
}

function DayCell({ iso, inMonth, isToday, entries, lastCol, onSelect }: {
  iso: string; inMonth: boolean; isToday: boolean; entries: Entry[]; lastCol: boolean;
  onSelect: (item: ScheduleItem) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const d = parseISO(iso);
  const weekend = d.getDay() === 0 || d.getDay() === 6;
  // Due before starts; milestones first among dues.
  const sorted = [...entries].sort((a, b) =>
    (a.kind === b.kind ? 0 : a.kind === 'due' ? -1 : 1)
    || (a.item.kind === 'milestone' ? -1 : 0) - (b.item.kind === 'milestone' ? -1 : 0));
  const shown = expanded ? sorted : sorted.slice(0, MAX_PER_DAY);
  const hidden = sorted.length - shown.length;

  return (
    <div
      className={`min-h-[118px] border-b border-border p-1.5 ${lastCol ? '' : 'border-r'} ${!inMonth ? 'bg-surface/50' : weekend ? 'bg-surface/25' : ''}`}
    >
      <div className="flex justify-end mb-1">
        <span
          className={`text-[11px] font-semibold w-6 h-6 rounded-full flex items-center justify-center ${
            isToday ? 'bg-orange text-white' : inMonth ? 'text-fg' : 'text-fg-3'
          }`}
        >
          {d.getDate()}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {shown.map(({ item, kind }) => {
          const s = statusDef(item.status);
          const overdue = kind === 'due' && healthOf(item) === 'overdue';
          return (
            <button
              key={`${item.id}-${kind}`}
              onClick={() => onSelect(item)}
              title={`${kind === 'start' ? 'Starts: ' : ''}${item.title} · ${s.label}${overdue ? ' · overdue' : ''}`}
              className="text-left text-[11px] leading-tight px-1.5 py-1 rounded truncate font-medium hover:brightness-95"
              style={kind === 'start'
                ? { border: `1px dashed ${s.bar}`, color: s.fg, background: 'var(--color-surface-2)' }
                : { background: s.bg, color: s.fg, boxShadow: overdue ? 'inset 3px 0 0 #EF4444' : `inset 3px 0 0 ${s.bar}` }}
            >
              {item.kind === 'milestone' && kind === 'due' ? '◆ ' : kind === 'start' ? '▸ ' : ''}{item.title}
            </button>
          );
        })}
        {hidden > 0 && (
          <button className="text-[11px] text-accent font-semibold text-left px-1.5" onClick={() => setExpanded(true)}>
            +{hidden} more
          </button>
        )}
        {expanded && sorted.length > MAX_PER_DAY && (
          <button className="text-[11px] text-fg-2 text-left px-1.5" onClick={() => setExpanded(false)}>Show less</button>
        )}
      </div>
    </div>
  );
}
