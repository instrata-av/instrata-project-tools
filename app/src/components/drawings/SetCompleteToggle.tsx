// v0.2 "set complete" (spec §7.2, D-9): one switch on the set, set by the
// engineer before Send. Until then a D-Tools line not on the drawings stays
// Pending; once complete it's REM (removed).
import { useState } from 'react';
import { CheckSquare, Square, Loader2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useDrawings } from './useDrawingSet';

export function SetCompleteToggle({ onChanged }: { onChanged?: () => void }) {
  const { set, perms, patchSet } = useDrawings();
  const { user } = useAuth();
  const me = user?.id ?? null;
  const [busy, setBusy] = useState(false);
  const complete = !!set.completeAt;
  const toggle = async () => {
    if (!complete && !window.confirm('Mark the set complete? D-Tools lines that aren\'t on the drawings will show as removed (REM) instead of Pending.')) return;
    setBusy(true);
    try {
      await patchSet(complete ? { completeAt: null, completeBy: null } : { completeAt: new Date().toISOString(), completeBy: me });
      onChanged?.();
    } finally { setBusy(false); }
  };
  return (
    <button className={`text-sm flex items-center gap-1.5 px-3 py-2 rounded-lg border ${complete
      ? 'border-status-success-fg/40 bg-status-success-bg text-status-success-fg' : 'border-border text-fg-2 hover:text-accent hover:border-accent'} disabled:opacity-50`}
      onClick={toggle} disabled={busy || !perms.canEdit}
      title={complete ? `Marked complete ${new Date(set.completeAt!).toLocaleString()}. Click to reopen.` : 'Mark the drawing set complete'}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : complete ? <CheckSquare size={15} /> : <Square size={15} />}
      {complete ? 'Set complete' : 'Mark set complete'}
    </button>
  );
}
