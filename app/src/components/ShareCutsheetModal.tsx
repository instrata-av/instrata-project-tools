// "Use another line's cutsheet" (spec §10.3): give a line the same cutsheet
// file as another line in this revision, e.g. an accessory printed on its
// switch family's sheet. The repository isn't changed, unless an admin also
// adds the model to that sheet's Also covers list (§10.5).

import { useState } from 'react';
import { Search, FolderCheck, Clock, FileText } from 'lucide-react';
import { Modal } from './Modal';
import type { SubmittalItem } from '../types';

export function ShareCutsheetModal({ item, candidates, isAdmin, onPick, onClose }: {
  item: SubmittalItem;
  /** Lines with a cutsheet that isn't already this line's file. */
  candidates: SubmittalItem[];
  isAdmin: boolean;
  onPick: (fromItemId: string, addToAlsoCovers: boolean) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [alsoCovers, setAlsoCovers] = useState(true);
  const needle = q.trim().toLowerCase();
  const shown = candidates.filter((c) =>
    !needle || `${c.manufacturer} ${c.model} ${c.description} ${c.cutSheetName ?? ''}`.toLowerCase().includes(needle));
  const pickedLine = candidates.find((c) => c.id === picked);
  const repoSheet = !!pickedLine?.cutsheetRepositoryId;

  return (
    <Modal open onClose={onClose} title="Use another line's cutsheet" wide>
      <p className="text-sm text-fg-2 mt-0">
        <span className="font-mono text-accent">{item.manufacturer} {item.model}</span> will print on the same
        sheet as the line you pick, once, with both lines' highlights. Each line keeps its own highlights.
        {item.cutsheetRepositoryId || item.cutsheetStagingId || item.cutSheetData ? ' This replaces its current cutsheet.' : ''}
      </p>
      <div className="flex items-center gap-2 border border-border rounded-lg px-2.5 py-1.5 mb-3 focus-within:border-accent">
        <Search size={14} className="text-text-secondary" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search lines by manufacturer, model or file"
          className="flex-1 bg-transparent text-sm outline-none"
        />
      </div>
      <ul className="max-h-[42vh] overflow-y-auto divide-y divide-border border border-border rounded-lg">
        {shown.length === 0 && <li className="px-3 py-4 text-sm text-fg-2">No other lines with a cutsheet match.</li>}
        {shown.map((c) => (
          <li key={c.id}>
            <label className={`flex items-center gap-3 px-3 py-2 cursor-pointer ${picked === c.id ? 'bg-orange/10' : 'hover:bg-surface'}`}>
              <input type="radio" name="share-from" className="accent-orange" checked={picked === c.id} onChange={() => setPicked(c.id)} />
              <span className="text-sm text-fg-2 w-36 truncate">{c.manufacturer}</span>
              <span className="text-sm font-mono w-44 truncate">{c.model}</span>
              <span className="text-xs text-fg-2 flex items-center gap-1 truncate flex-1">
                {c.cutsheetRepositoryId ? <FolderCheck size={11} /> : c.cutsheetStagingId ? <Clock size={11} /> : <FileText size={11} />}
                <span className="truncate">{c.cutSheetName || c.cutSheetPath || 'Uploaded PDF'}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {isAdmin && repoSheet && (
        <label className="flex items-start gap-2 mt-3 text-sm cursor-pointer">
          <input type="checkbox" className="accent-orange mt-0.5" checked={alsoCovers} onChange={(e) => setAlsoCovers(e.target.checked)} />
          <span>
            Also add <span className="font-mono">{item.model}</span> to this sheet's <strong>Also covers</strong> in the
            repository, so the next project attaches it automatically.
          </span>
        </label>
      )}
      <div className="flex justify-end gap-2 pt-4">
        <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
        <button className="btn-primary text-sm" disabled={!picked} onClick={() => picked && onPick(picked, isAdmin && repoSheet && alsoCovers)}>
          Use this cutsheet
        </button>
      </div>
    </Modal>
  );
}
