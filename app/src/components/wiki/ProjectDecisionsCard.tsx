// Every decision on the project, on the wiki page (Wiki Notes spec §10, D-12):
// project-level ones and per-room ones, newest first. Room-specific decisions link
// to their room; members can add a project-level decision, edit or delete.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  fetchProjectDecisions, addDecision, updateDecision, deleteDecision, fmtDate, type WikiDecision,
} from '../../lib/projectWiki';
import { DecisionKindChip, OriginTag, MarkdownText } from './wikiUi';
import { DecisionForm } from './DecisionForm';
import { isSupabaseConfigured } from '../../lib/supabase';

type Filter = 'all' | 'project' | 'rooms';

export function ProjectDecisionsCard({
  projectId,
  canEdit,
  refreshKey,
  onOpenRoom,
  onChanged,
}: {
  projectId: string;
  canEdit: boolean;
  /** Bump to reload (after Claude files a note, or an undo). */
  refreshKey: number;
  onOpenRoom: (roomId: string) => void;
  /** A decision changed here: room counts elsewhere on the page are stale. */
  onChanged: () => void;
}) {
  const [decisions, setDecisions] = useState<WikiDecision[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const live = isSupabaseConfigured();

  const load = useCallback(() => {
    fetchProjectDecisions(projectId)
      .then((d) => { setDecisions([...d].reverse()); setErr(null); })
      .catch((e: unknown) => { setDecisions([]); setErr(e instanceof Error ? e.message : String(e)); });
  }, [projectId]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const shown = useMemo(() => {
    const list = (decisions ?? []).filter((d) => (filter === 'all' ? true : filter === 'project' ? !d.roomId : !!d.roomId));
    return all ? list : list.slice(0, 8);
  }, [decisions, filter, all]);
  const counts = useMemo(() => ({
    all: decisions?.length ?? 0,
    project: (decisions ?? []).filter((d) => !d.roomId).length,
    rooms: (decisions ?? []).filter((d) => !!d.roomId).length,
  }), [decisions]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-accent m-0">Decisions</h3>
          <p className="text-[11px] text-fg-3 m-0 mt-0.5">What was decided and why, across the project. Room decisions also show in their room.</p>
        </div>
        {live && canEdit && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-lg border border-border hover:bg-surface flex-shrink-0">
            <Plus size={12} /> Project decision
          </button>
        )}
      </div>

      {adding && (
        <div className="px-5 py-4 border-b border-border-soft bg-surface/40">
          <DecisionForm
            onCancel={() => setAdding(false)}
            onSubmit={(d) => { setAdding(false); void run(() => addDecision(projectId, null, d)); }}
          />
        </div>
      )}

      {decisions && decisions.length > 0 && (
        <div className="px-5 pt-3 flex gap-1.5">
          {([
            { key: 'all', label: `All · ${counts.all}` },
            { key: 'project', label: `Project-level · ${counts.project}` },
            { key: 'rooms', label: `Rooms · ${counts.rooms}` },
          ] as { key: Filter; label: string }[]).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`text-[11px] font-medium px-2.5 py-1 rounded-full border ${filter === f.key ? 'bg-navy text-white border-navy' : 'border-border text-fg-2 hover:bg-surface'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {err && <div className="px-5 py-2 text-xs text-red-700">{err}</div>}

      {decisions === null ? (
        <div className="px-5 py-4 text-sm text-fg-2 inline-flex items-center gap-1.5"><Loader2 size={14} className="animate-spin" /> Loading…</div>
      ) : decisions.length === 0 ? (
        <p className="px-5 py-4 text-sm text-fg-3 italic m-0">No decisions yet. Claude logs them from notes, or add one here or in a room.</p>
      ) : (
        <ul className="m-0 px-5 py-2 list-none divide-y divide-border-soft">
          {shown.map((d) => {
            const isOpen = open === d.id;
            const Chevron = isOpen ? ChevronDown : ChevronRight;
            return (
              <li key={d.id} className="py-2.5">
                {editing === d.id ? (
                  <DecisionForm
                    initial={d}
                    onCancel={() => setEditing(null)}
                    onSubmit={(patch) => { setEditing(null); void run(() => updateDecision(d.id, patch, d.origin)); }}
                  />
                ) : (
                  <>
                    <div className="flex items-start gap-2">
                      <button type="button" onClick={() => setOpen(isOpen ? null : d.id)} className="flex-1 min-w-0 text-left group" aria-expanded={isOpen}>
                        <div className="flex items-start gap-1.5">
                          <Chevron size={14} className="text-fg-3 mt-0.5 flex-shrink-0" />
                          <span className="text-sm font-semibold text-fg leading-snug group-hover:text-accent">{d.title}</span>
                        </div>
                      </button>
                      {d.roomId ? (
                        <button type="button" onClick={() => onOpenRoom(d.roomId!)} className="text-[11px] font-medium text-accent hover:underline flex-shrink-0 max-w-[40%] truncate" title="Open this room">
                          {d.roomLabel ?? 'Room'}
                        </button>
                      ) : (
                        <span className="text-[11px] text-fg-3 flex-shrink-0">Project-level</span>
                      )}
                    </div>
                    <div className="ml-5 mt-1 flex items-center gap-2 flex-wrap">
                      <DecisionKindChip kind={d.kind} />
                      <OriginTag origin={d.origin} />
                      <span className="text-[11px] text-fg-3">{fmtDate(d.createdAt)}</span>
                      {live && canEdit && (
                        <span className="ml-auto inline-flex gap-1">
                          <button type="button" onClick={() => setEditing(d.id)} className="p-1 rounded hover:bg-surface text-fg-3" aria-label="Edit decision"><Pencil size={12} /></button>
                          <button
                            type="button"
                            onClick={() => { if (window.confirm('Delete this decision?')) void run(() => deleteDecision(d.id)); }}
                            className="p-1 rounded hover:bg-red-50 text-fg-3 hover:text-red-600"
                            aria-label="Delete decision"
                          >
                            <Trash2 size={12} />
                          </button>
                        </span>
                      )}
                    </div>
                    {isOpen && (
                      <div className="ml-5 mt-2">
                        <MarkdownText text={d.rationale} className="text-sm" />
                        {d.sourceRef && <div className="text-xs text-fg-2 mt-1.5">Source: <span className="font-mono">{d.sourceRef}</span></div>}
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {decisions && (filter === 'all' ? counts.all : filter === 'project' ? counts.project : counts.rooms) > 8 && (
        <div className="px-5 pb-3">
          <button type="button" onClick={() => setAll((a) => !a)} className="text-xs font-medium text-accent hover:underline">
            {all ? 'Show fewer' : 'Show all'}
          </button>
        </div>
      )}
    </div>
  );
}
