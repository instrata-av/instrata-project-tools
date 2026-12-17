// Open action items on the project wiki (Wiki Notes, spec §5.2): pulled out of
// notes by Claude, or added by hand. Members tick them off.
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Plus, Sparkles } from 'lucide-react';
import { fetchActionItems, setActionItemDone, addActionItem, dueLabel, todayEastern, type ActionItem } from '../../lib/projectNotes';
import { isSupabaseConfigured } from '../../lib/supabase';

export function ActionItemsCard({
  projectId,
  userId,
  canEdit,
  refreshKey,
}: {
  projectId: string;
  userId: string | null;
  canEdit: boolean;
  /** Bump to reload (after Claude files a note or an undo). */
  refreshKey: number;
}) {
  const [items, setItems] = useState<ActionItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const live = isSupabaseConfigured();
  const today = todayEastern();

  const load = useCallback(() => {
    fetchActionItems(projectId)
      .then((a) => { setItems(a); setErr(null); })
      .catch((e: unknown) => { setItems([]); setErr(e instanceof Error ? e.message : String(e)); });
  }, [projectId]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const complete = async (a: ActionItem) => {
    setBusy(a.id);
    try {
      await setActionItemDone(a.id, true, userId);
      setItems((cur) => (cur ?? []).filter((x) => x.id !== a.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy('new');
    try {
      await addActionItem(projectId, text, owner || null, due || null);
      setText(''); setOwner(''); setDue(''); setAdding(false);
      load();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="bg-surface-2 border border-border rounded-xl shadow-sm">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
        <h2 className="text-base font-semibold text-accent m-0">Action items</h2>
        <div className="flex items-center gap-2">
          {items && items.length > 0 && <span className="text-xs text-fg-3">{items.length} open</span>}
          {live && canEdit && !adding && (
            <button type="button" onClick={() => setAdding(true)} className="p-1 rounded text-fg-3 hover:text-accent hover:bg-surface" aria-label="Add an action item">
              <Plus size={14} />
            </button>
          )}
        </div>
      </div>

      {adding && (
        <form onSubmit={add} className="px-5 py-3 border-b border-border-soft space-y-2">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
            autoFocus
            placeholder="What needs doing"
            aria-label="Action item"
            className="w-full text-sm border border-border rounded-lg px-2.5 py-1.5 outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <input value={owner} onChange={(e) => setOwner(e.target.value)} maxLength={120} placeholder="Owner" aria-label="Owner"
              className="flex-1 min-w-0 text-xs border border-border rounded-lg px-2.5 py-1.5 outline-none focus:border-accent" />
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date"
              className="text-xs border border-border rounded-lg px-2 py-1.5" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="text-xs px-2.5 py-1 rounded-lg text-fg-2 hover:bg-surface">Cancel</button>
            <button type="submit" disabled={!text.trim() || busy === 'new'} className="text-xs font-medium px-2.5 py-1 rounded-lg bg-navy text-white disabled:opacity-40">
              {busy === 'new' ? <Loader2 size={12} className="animate-spin" /> : 'Add'}
            </button>
          </div>
        </form>
      )}

      {err && <div className="px-5 py-2 text-xs text-red-700">{err}</div>}

      {items === null ? (
        <div className="p-5 text-sm text-fg-2 inline-flex items-center gap-1.5"><Loader2 size={14} className="animate-spin" /> Loading…</div>
      ) : items.length === 0 ? (
        <div className="p-5 text-sm text-fg-3 italic">No open action items. Claude pulls them out of notes.</div>
      ) : (
        <ul className="m-0 px-5 py-3 list-none space-y-2 max-h-80 overflow-y-auto">
          {items.map((a) => {
            const overdue = !!a.dueDate && a.dueDate < today;
            return (
              <li key={a.id} className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={false}
                  disabled={!live || !canEdit || busy === a.id}
                  onChange={() => void complete(a)}
                  aria-label={`Mark done: ${a.text}`}
                  className="mt-1 accent-[var(--color-accent)] flex-shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-fg leading-snug">{a.text}</div>
                  <div className="text-[11px] text-fg-3 flex items-center gap-1.5 flex-wrap">
                    {a.ownerName && <span className="font-medium text-fg-2">{a.ownerName}</span>}
                    {a.dueDate && <span className={overdue ? 'text-red-700 font-medium' : ''}>{a.ownerName ? '· ' : ''}due {dueLabel(a.dueDate)}</span>}
                    {a.origin !== 'human' && <span className="inline-flex items-center gap-0.5" title="Pulled from a note by Claude"><Sparkles size={9} /></span>}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
