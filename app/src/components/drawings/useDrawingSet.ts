// State for one drawing set on the Drawings page: loads it, applies each saved
// edit to local state (no full reload per keystroke), and reloads after deletes,
// which cascade on the server.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  dwDelete, dwInsert, dwUpdate, emptySetData, loadDrawingSet,
  type DrawingPermissions, type DrawingSet, type DrawingSetData, type DwTable,
} from '../../lib/drawings';

const KEY: Record<Exclude<DwTable, 'dw_sets'>, keyof DrawingSetData> = {
  dw_sheets: 'sheets',
  dw_revisions: 'revisions',
  dw_revision_sheets: 'revisionSheets',
  dw_typicals: 'typicals',
  dw_rooms: 'rooms',
  dw_room_sheets: 'roomSheets',
  dw_refs: 'refs',
  dw_ref_items: 'items',
  dw_placements: 'placements',
  dw_placement_sheets: 'placementSheets',
  dw_dtools_line_marks: 'marks',
  dw_location_map: 'locationMap',
};
type ChildTable = keyof typeof KEY;
type Row = Record<string, unknown>;

export function useDrawingSet(setId: string | null) {
  const [data, setData] = useState<DrawingSetData>(emptySetData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(setId);
  current.current = setId;

  const reload = useCallback(async () => {
    if (!setId) { setData(emptySetData()); return; }
    setLoading(true);
    try {
      const d = await loadDrawingSet(setId);
      if (current.current === setId) setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [setId]);

  useEffect(() => { void reload(); }, [reload]);

  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    try { return await fn(); } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }, []);

  const insert = useCallback(<T extends { id: string }>(table: ChildTable, rows: Row | Row[]) =>
    run(async () => {
      const saved = await dwInsert<T>(table, rows);
      setData((d) => ({ ...d, [KEY[table]]: [...(d[KEY[table]] as unknown as T[]), ...saved] }));
      return saved;
    }), [run]);

  const update = useCallback(<T extends { id: string }>(table: ChildTable, id: string, patch: Row) =>
    run(async () => {
      const saved = await dwUpdate<T>(table, id, patch);
      setData((d) => ({ ...d, [KEY[table]]: (d[KEY[table]] as unknown as T[]).map((r) => (r.id === id ? saved : r)) }));
      return saved;
    }), [run]);

  const remove = useCallback((table: ChildTable, ids: string | string[]) =>
    run(async () => {
      await dwDelete(table, ids);
      await reload();
      return true;
    }), [run, reload]);

  return { data, loading, error, setError, reload, insert, update, remove, run };
}

export type DrawingSetState = ReturnType<typeof useDrawingSet>;

export interface DrawingsContextValue extends DrawingSetState {
  projectId: string;
  set: DrawingSet;
  perms: DrawingPermissions;
  dtoolsLinked: boolean;
  /** Save fields on the set itself (status, setup state) and update the page's copy. */
  patchSet: (patch: Partial<Pick<DrawingSet, 'status' | 'setup' | 'generatedAt' | 'completeAt' | 'completeBy'>>) => Promise<DrawingSet | undefined>;
}

export const DrawingsContext = createContext<DrawingsContextValue | null>(null);

export function useDrawings(): DrawingsContextValue {
  const ctx = useContext(DrawingsContext);
  if (!ctx) throw new Error('useDrawings must be used inside DrawingsContext');
  return ctx;
}
