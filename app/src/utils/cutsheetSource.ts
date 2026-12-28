// Resolves a submittal item's cutsheet bytes regardless of source —
// SharePoint repository, SharePoint staging, or legacy Supabase storage.
//
// PDF export and any other consumer that needs the file bytes should go
// through fetchCutsheetBytes() so the multiple sources stay encapsulated.
// Records usage to cutsheet_project_usage when a repository cutsheet is
// fetched, fire-and-forget — analytics shouldn't block the export.

import { supabase } from '../lib/supabase';
import { isUrl, fetchFileBytes } from '../lib/storage';
import type { SubmittalItem } from '../types';

/** True when the item has any kind of cutsheet attached. Replaces the
 *  previous `!!item.cutSheetData` checks scattered in the codebase. */
export function hasCutsheet(item: Pick<SubmittalItem, 'cutSheetData' | 'cutsheetRepositoryId' | 'cutsheetStagingId'>): boolean {
  return !!(item.cutSheetData || item.cutsheetRepositoryId || item.cutsheetStagingId);
}

export async function getSharepointDownloadUrl(sharepointItemId: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke<{ downloadUrl: string }>(
    'sharepoint-cutsheet',
    { body: { op: 'getDownloadUrl', sharepointItemId } },
  );
  if (error) throw error;
  if (!data?.downloadUrl) throw new Error('SharePoint download URL missing');
  return data.downloadUrl;
}

/** Insert a cutsheet_project_usage row. Fire-and-forget — failures are
 *  logged and swallowed so analytics writes never break the caller. */
function recordUsage(opts: { cutsheetId: string; projectId: string; usedIn: string }): void {
  void (async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { error } = await supabase.from('cutsheet_project_usage').insert({
        cutsheet_id: opts.cutsheetId,
        project_id: opts.projectId,
        used_in: opts.usedIn,
        used_by_user_id: user?.id ?? null,
      });
      if (error) console.warn('[cutsheetSource] usage insert failed:', error.message);
    } catch (err) {
      console.warn('[cutsheetSource] usage tracking exception:', err);
    }
  })();
}

/** The legacy/demo half of a file reference: a storage URL, or a short
 *  fingerprint of an inline base64 upload (demo mode). */
function legacyFileRef(cutSheetData: string): string {
  if (isUrl(cutSheetData)) return `file:${cutSheetData}`;
  // FNV-1a over the whole string: cheap, and stable across reloads.
  let h = 0x811c9dc5;
  for (let i = 0; i < cutSheetData.length; i++) {
    h ^= cutSheetData.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `inline:${cutSheetData.length}:${(h >>> 0).toString(16)}`;
}

type CutsheetSourceFields = Pick<SubmittalItem, 'cutSheetData' | 'cutsheetRepositoryId' | 'cutsheetStagingId'>;

/**
 * Which file a line's cutsheet is right now, as a highlight fileRef: the
 * SharePoint item id for repository and staged files (approving a staged
 * upload moves it but keeps the id), `file:`/`inline:` for legacy uploads.
 * Looks up every line in two queries. Lines with no cutsheet are left out.
 */
export async function currentFileRefs(items: (CutsheetSourceFields & { id: string })[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const repoIds = [...new Set(items.map((i) => i.cutsheetRepositoryId).filter((x): x is string => !!x))];
  const stagingIds = [...new Set(items
    .filter((i) => !i.cutsheetRepositoryId && i.cutsheetStagingId)
    .map((i) => i.cutsheetStagingId!))];
  const [repo, staging] = await Promise.all([
    repoIds.length
      ? supabase.from('cutsheet_repository').select('id, sharepoint_item_id').in('id', repoIds)
      : Promise.resolve({ data: [] as { id: string; sharepoint_item_id: string }[], error: null }),
    stagingIds.length
      ? supabase.from('cutsheet_staging').select('id, sharepoint_item_id').in('id', stagingIds)
      : Promise.resolve({ data: [] as { id: string; sharepoint_item_id: string }[], error: null }),
  ]);
  if (repo.error) throw new Error(`Repository lookup failed: ${repo.error.message}`);
  if (staging.error) throw new Error(`Staging lookup failed: ${staging.error.message}`);
  const repoMap = new Map((repo.data ?? []).map((r) => [r.id, r.sharepoint_item_id]));
  const stagingMap = new Map((staging.data ?? []).map((r) => [r.id, r.sharepoint_item_id]));
  for (const i of items) {
    const ref = i.cutsheetRepositoryId ? repoMap.get(i.cutsheetRepositoryId)
      : i.cutsheetStagingId ? stagingMap.get(i.cutsheetStagingId)
      : i.cutSheetData ? legacyFileRef(i.cutSheetData)
      : undefined;
    if (ref) out.set(i.id, ref);
  }
  return out;
}

/**
 * Fetch the cutsheet for a submittal item from its current source, with the
 * fileRef that identifies that file (see currentFileRefs).
 * Order of precedence:
 *   1. cutsheetRepositoryId — approved canonical cutsheet (also records usage)
 *   2. cutsheetStagingId    — pending review, staged in SharePoint
 *   3. cutSheetData         — legacy Supabase storage URL or base64 blob
 *
 * @param projectId Used by the usage analytics insert when the source is repo.
 * @param usedIn   Tag for the usage row, e.g. 'submittal' / 'om_manual'.
 */
export async function fetchCutsheetSource(
  item: CutsheetSourceFields,
  projectId: string,
  usedIn = 'submittal',
): Promise<{ bytes: Uint8Array; fileRef: string }> {
  // 1. Approved repository cutsheet
  if (item.cutsheetRepositoryId) {
    const { data: row, error } = await supabase
      .from('cutsheet_repository')
      .select('sharepoint_item_id')
      .eq('id', item.cutsheetRepositoryId)
      .maybeSingle();
    if (error) throw new Error(`Repository row lookup failed: ${error.message}`);
    if (!row?.sharepoint_item_id) throw new Error('Repository row missing SharePoint item id');

    const url = await getSharepointDownloadUrl(row.sharepoint_item_id);
    const bytes = await fetchFileBytes(url);
    recordUsage({ cutsheetId: item.cutsheetRepositoryId, projectId, usedIn });
    return { bytes, fileRef: row.sharepoint_item_id };
  }

  // 2. Pending staged cutsheet — engineer can still ship the submittal while
  //    admin review is in flight.
  if (item.cutsheetStagingId) {
    const { data: row, error } = await supabase
      .from('cutsheet_staging')
      .select('sharepoint_item_id')
      .eq('id', item.cutsheetStagingId)
      .maybeSingle();
    if (error) throw new Error(`Staging row lookup failed: ${error.message}`);
    if (!row?.sharepoint_item_id) throw new Error('Staging row missing SharePoint item id');

    const url = await getSharepointDownloadUrl(row.sharepoint_item_id);
    return { bytes: await fetchFileBytes(url), fileRef: row.sharepoint_item_id };
  }

  // 3. Legacy Supabase storage (URL) or in-memory base64 (demo mode)
  if (item.cutSheetData) {
    const fileRef = legacyFileRef(item.cutSheetData);
    if (isUrl(item.cutSheetData)) return { bytes: await fetchFileBytes(item.cutSheetData), fileRef };
    return { bytes: Uint8Array.from(atob(item.cutSheetData), (c) => c.charCodeAt(0)), fileRef };
  }

  throw new Error('No cutsheet source on item');
}

/** Just the bytes; see fetchCutsheetSource. */
export async function fetchCutsheetBytes(
  item: CutsheetSourceFields,
  projectId: string,
  usedIn = 'submittal',
): Promise<Uint8Array> {
  return (await fetchCutsheetSource(item, projectId, usedIn)).bytes;
}

/**
 * Which file a line's cutsheet link points at, without a lookup: lines with
 * the same key share one file (one repository row, one staged upload, one
 * legacy upload). Used to group lines on a shared sheet and print it once.
 */
export function cutsheetLinkKey(item: CutsheetSourceFields): string | undefined {
  if (item.cutsheetRepositoryId) return `repo:${item.cutsheetRepositoryId}`;
  if (item.cutsheetStagingId) return `staging:${item.cutsheetStagingId}`;
  if (item.cutSheetData) return legacyFileRef(item.cutSheetData);
  return undefined;
}
