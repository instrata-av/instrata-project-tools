// Shown when a BoM scrub is sent but the project has no pre-sales engineer, so
// nobody would be notified.
//   Continue: send anyway; the run waits on Pre-sales review for an admin (manager).
//   Assign:   add someone to the project as pre-sales engineer, then send (they're notified).
//   Cancel:   back to the Scrub tab.
import { useEffect, useState } from 'react';
import { UserX, Loader2 } from 'lucide-react';
import { Modal } from '../Modal';
import { PRE_SALES_ENGINEER, assignToProject, fetchAssignableUsers } from '../../lib/projectRoles';

export function NoPresalesDialog({ projectId, onContinue, onAssigned, onCancel }: {
  projectId: string;
  onContinue: () => void;
  onAssigned: () => void;
  onCancel: () => void;
}) {
  const [assigning, setAssigning] = useState(false);
  const [users, setUsers] = useState<{ id: string; name: string; email: string }[] | null>(null);
  const [userId, setUserId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!assigning || users) return;
    let live = true;
    fetchAssignableUsers()
      .then((u) => { if (live) setUsers(u); })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [assigning, users]);

  const assign = async () => {
    if (!userId) return;
    setBusy(true); setErr(null);
    try { await assignToProject(projectId, userId, PRE_SALES_ENGINEER); onAssigned(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onCancel} title="No pre-sales engineer assigned">
      <div className="flex gap-3">
        <UserX size={22} className="text-status-warn-fg shrink-0 mt-0.5" />
        <p className="text-sm text-fg m-0">
          This project has no pre-sales engineer, so <strong>nobody will be notified</strong> to review this scrub.
          You can send it anyway, and it will wait on the Pre-sales review tab for someone else (an admin or manager) to review.
          Or assign a pre-sales engineer now, and they'll be notified.
        </p>
      </div>

      {assigning && (
        <div className="mt-4 rounded-lg border border-border p-3">
          <label className="text-xs font-semibold text-fg-2 block mb-1.5">Pre-sales engineer</label>
          {users === null && !err ? (
            <div className="flex items-center gap-2 text-sm text-fg-2"><Loader2 size={14} className="animate-spin" /> Loading people…</div>
          ) : (
            <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)} autoFocus>
              <option value="">Pick someone…</option>
              {(users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.name !== u.email ? ` (${u.email})` : ''}</option>)}
            </select>
          )}
          <p className="text-xs text-fg-3 mt-1.5 mb-0">They're added to the project team with the Pre-sales engineer role.</p>
        </div>
      )}
      {err && <p className="text-sm text-status-danger-fg mt-3 mb-0">{err}</p>}

      <div className="flex justify-end gap-2 mt-5">
        <button className="btn-secondary text-sm" onClick={onCancel} disabled={busy}>Cancel</button>
        {assigning ? (
          <button className="btn-primary text-sm disabled:opacity-50" onClick={assign} disabled={!userId || busy}>
            {busy && <Loader2 size={14} className="animate-spin" />} Assign and send
          </button>
        ) : (
          <>
            <button className="btn-secondary text-sm" onClick={() => setAssigning(true)}>Assign</button>
            <button className="btn-primary text-sm" onClick={onContinue}>Continue</button>
          </>
        )}
      </div>
    </Modal>
  );
}
