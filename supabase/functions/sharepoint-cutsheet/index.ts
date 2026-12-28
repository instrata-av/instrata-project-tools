// SharePoint cutsheet repository — app-only Microsoft Graph integration.
//
// One edge function dispatches every cutsheet operation via an `op` field in
// the POST body. App-only auth (client credentials flow) means every user
// hits SharePoint as the same registered application, regardless of their
// own SharePoint permissions — appropriate for a shared catalog.
//
// Required env vars (Supabase function secrets):
//   GRAPH_TENANT_ID         — Azure AD tenant ID
//   GRAPH_CLIENT_ID         — App registration ID
//   GRAPH_CLIENT_SECRET     — App secret
//
// After the first `bootstrap` call, the resolved IDs should be set as:
//   SHAREPOINT_SITE_ID                — Graph site ID
//   SHAREPOINT_DRIVE_ID               — Cutsheets library drive ID
//   SHAREPOINT_STAGING_FOLDER_ID      — /Cutsheets/Staging item ID
//   SHAREPOINT_REPOSITORY_FOLDER_ID   — /Cutsheets/Repository item ID
//
// All subsequent ops read those IDs directly and skip the resolve step.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const TENANT_ID     = Deno.env.get('GRAPH_TENANT_ID') ?? '';
const CLIENT_ID     = Deno.env.get('GRAPH_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('GRAPH_CLIENT_SECRET') ?? '';
const GRAPH_BASE    = 'https://graph.microsoft.com/v1.0';
const TOKEN_URL     = `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`;

// Resolved-once IDs. Set in Supabase function secrets after running bootstrap.
const SITE_ID                  = Deno.env.get('SHAREPOINT_SITE_ID') ?? '';
const DRIVE_ID                 = Deno.env.get('SHAREPOINT_DRIVE_ID') ?? '';
const STAGING_FOLDER_ID        = Deno.env.get('SHAREPOINT_STAGING_FOLDER_ID') ?? '';
const REPOSITORY_FOLDER_ID     = Deno.env.get('SHAREPOINT_REPOSITORY_FOLDER_ID') ?? '';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(), 'Content-Type': 'application/json' },
  });
}

// ─── Token cache ──────────────────────────────────────────────────────────────
// App-only access tokens last ~1h. Cache in module scope so repeat invocations
// in the same warm container reuse the token until ~5min before expiry.
let cachedToken: { token: string; expiresAt: number } | null = null;

async function getAppToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt - Date.now() > 5 * 60 * 1000) {
    return cachedToken.token;
  }
  if (!TENANT_ID || !CLIENT_ID || !CLIENT_SECRET) {
    throw new Error('Graph credentials missing — set GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET');
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Token request failed: ${data.error_description ?? data.error ?? res.status}`);
  }
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return cachedToken.token;
}

async function graphFetch(path: string, init?: RequestInit): Promise<Response> {
  const token = await getAppToken();
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (!headers.has('Content-Type') && init?.body && typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(`${GRAPH_BASE}${path}`, { ...init, headers });
}

async function graphJson<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await graphFetch(path, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Graph ${res.status} ${path}: ${text.slice(0, 500)}`);
  }
  return text ? JSON.parse(text) : ({} as T);
}

// ─── Operations ───────────────────────────────────────────────────────────────

interface BootstrapInput {
  siteUrl: string;       // e.g. https://kaneinfrastructureservices.sharepoint.com/sites/CutsheetRepository
  libraryName: string;   // e.g. Cutsheets
  stagingFolder?: string;    // default 'Staging'
  repositoryFolder?: string; // default 'Repository'
}

/**
 * Resolve SharePoint URL → Graph IDs. Returns the IDs the caller should set
 * as Supabase function env vars. This is run once at setup time, never in
 * the hot path.
 */
async function bootstrap(input: BootstrapInput) {
  const { siteUrl, libraryName, stagingFolder = 'Staging', repositoryFolder = 'Repository' } = input;
  const url = new URL(siteUrl);
  const hostname = url.hostname;
  // /sites/foo → "sites/foo" (strip leading slash)
  const sitePath = url.pathname.replace(/^\/+/, '');

  // Site lookup — needs Sites.Read.All
  const site = await graphJson<{ id: string; displayName: string; webUrl: string }>(
    `/sites/${hostname}:/${sitePath}`,
  );

  // List drives in the site, find the one whose name matches the library
  const drives = await graphJson<{ value: { id: string; name: string; webUrl: string }[] }>(
    `/sites/${site.id}/drives`,
  );
  const drive = drives.value.find((d) => d.name.toLowerCase() === libraryName.toLowerCase());
  if (!drive) {
    return {
      site,
      drives: drives.value,
      error: `Drive "${libraryName}" not found in site. Available: ${drives.value.map((d) => d.name).join(', ')}`,
    };
  }

  // Resolve folder IDs by name from the drive root
  const root = await graphJson<{ value: { id: string; name: string; folder?: unknown }[] }>(
    `/drives/${drive.id}/root/children`,
  );
  const findFolder = (name: string) => root.value.find(
    (i) => !!i.folder && i.name.toLowerCase() === name.toLowerCase(),
  );
  const staging = findFolder(stagingFolder);
  const repository = findFolder(repositoryFolder);

  return {
    site: { id: site.id, displayName: site.displayName, webUrl: site.webUrl },
    drive: { id: drive.id, name: drive.name, webUrl: drive.webUrl },
    folders: {
      staging: staging ? { id: staging.id, name: staging.name } : null,
      repository: repository ? { id: repository.id, name: repository.name } : null,
    },
    rootChildren: root.value.map((i) => ({ name: i.name, isFolder: !!i.folder })),
    envVarsToSet: {
      SHAREPOINT_SITE_ID: site.id,
      SHAREPOINT_DRIVE_ID: drive.id,
      SHAREPOINT_STAGING_FOLDER_ID: staging?.id ?? null,
      SHAREPOINT_REPOSITORY_FOLDER_ID: repository?.id ?? null,
    },
  };
}

interface LookupInput {
  manufacturer: string;
  model: string;
  /** When true, also resolves a fresh download URL from Graph. Skip for cheap "exists?" checks. */
  withDownloadUrl?: boolean;
}

/**
 * Find a cutsheet in the repository for the given manufacturer + model.
 * Case- and whitespace-insensitive. Returns the repo record (and a fresh
 * download URL when requested) or null.
 */
// ─── Repository matching ──────────────────────────────────────────────────────
// Manufacturer spellings drift between D-Tools and the repository ("Samsung"
// vs "Samsung Pro AV", "RP Visual Solutions" vs "RPVisual Solutions"), and
// so does model punctuation ("CONTROL 26CT" vs "Control 26C/T"). Rather than
// rename rows (which breaks whichever spelling D-Tools uses), matching is
// tolerant, in tiers:
//   1. exact manufacturer + model, case-insensitive (the old rule);
//   2. same model, manufacturers compatible: equal once spacing/punctuation
//      is ignored, or one is a word-prefix of the other ("Samsung" ⊂
//      "Samsung Pro AV");
//   3. same as 2, with model punctuation ignored too;
//   4. the model is in a family sheet's also_covers list (spec §10.5),
//      compatible manufacturer, then the same with punctuation ignored.
// Tiers 2-4 only match when exactly one repository row fits.

type RepoMatchRow = { manufacturer: string; model_number: string; also_covers?: string[] | null };

const lc = (s: string) => s.trim().toLowerCase();
const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function manufacturersCompatible(a: string, b: string): boolean {
  if (alnum(a) === alnum(b)) return true;
  const wa = words(a);
  const wb = words(b);
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (short.length === 0 || short.join('').length < 3) return false;
  return short.every((w, i) => long[i] === w);
}

function findRepositoryMatch<T extends RepoMatchRow>(rows: T[], manufacturer: string, model: string): T | undefined {
  const m = lc(manufacturer);
  const md = lc(model);
  if (!m || !md) return undefined;
  const exact = rows.find((r) => lc(r.manufacturer) === m && lc(r.model_number) === md);
  if (exact) return exact;
  const tier2 = rows.filter((r) => lc(r.model_number) === md && manufacturersCompatible(r.manufacturer, manufacturer));
  if (tier2.length === 1) return tier2[0];
  if (tier2.length > 1) return undefined;
  const mdA = alnum(model);
  if (mdA.length < 3) return undefined;
  const tier3 = rows.filter((r) => alnum(r.model_number) === mdA && manufacturersCompatible(r.manufacturer, manufacturer));
  if (tier3.length === 1) return tier3[0];
  if (tier3.length > 1) return undefined;
  // Family sheets: the model is listed in another row's also_covers.
  const covers = (r: T, same: (c: string) => boolean) =>
    (r.also_covers ?? []).some(same) && manufacturersCompatible(r.manufacturer, manufacturer);
  const tier4 = rows.filter((r) => covers(r, (c) => lc(c) === md));
  if (tier4.length === 1) return tier4[0];
  if (tier4.length > 1) return undefined;
  const tier4b = rows.filter((r) => covers(r, (c) => alnum(c) === mdA));
  return tier4b.length === 1 ? tier4b[0] : undefined;
}

async function lookup(input: LookupInput, supabase: ReturnType<typeof createClient>) {
  const mfr = input.manufacturer.trim();
  const model = input.model.trim();
  if (!mfr || !model) return { found: false, reason: 'manufacturer and model required' };

  const { data: rows, error } = await supabase.from('cutsheet_repository').select('*');
  if (error) throw new Error(`Repository query failed: ${error.message}`);
  const data = findRepositoryMatch(rows ?? [], mfr, model);
  if (!data) return { found: false };

  if (!input.withDownloadUrl) {
    return { found: true, repository: data };
  }

  const downloadUrl = await getDownloadUrlFor(data.sharepoint_item_id);
  return { found: true, repository: data, downloadUrl };
}

/**
 * Batch variant — pass a list of {manufacturer, model} and get back a map of
 * matches keyed by "lower(mfr)|||lower(model)". Used by the populate-from-BoM
 * flow which checks dozens of items at once.
 */
async function lookupBatch(
  pairs: { manufacturer: string; model: string }[],
  supabase: ReturnType<typeof createClient>,
) {
  const matches: Record<string, { id: string; sharepoint_item_id: string; sharepoint_path: string; manufacturer: string; model_number: string }> = {};
  if (pairs.length === 0) return { matches };

  // Pull the entire repository (small table) and filter in-memory. Cleaner
  // than building a giant OR clause and the table will stay small (hundreds,
  // not millions, of rows).
  const { data, error } = await supabase
    .from('cutsheet_repository')
    .select('id, manufacturer, model_number, also_covers, sharepoint_item_id, sharepoint_path');
  if (error) throw new Error(`Batch lookup failed: ${error.message}`);

  // Keyed by the caller's own pair (lowercased), whatever tier matched.
  for (const pair of pairs) {
    const key = `${pair.manufacturer.trim().toLowerCase()}|||${pair.model.trim().toLowerCase()}`;
    const hit = findRepositoryMatch(data ?? [], pair.manufacturer, pair.model);
    if (hit) matches[key] = hit;
  }
  return { matches };
}

/**
 * Get a fresh, short-lived (~1h) pre-authenticated download URL for a
 * SharePoint item. Safe to embed in <iframe>/<embed> or hand to the browser
 * for direct download — no proxying through this server required.
 */
async function getDownloadUrlFor(itemId: string): Promise<string> {
  const item = await graphJson<{ '@microsoft.graph.downloadUrl'?: string }>(
    `/drives/${DRIVE_ID}/items/${itemId}?select=@microsoft.graph.downloadUrl`,
  );
  const url = item['@microsoft.graph.downloadUrl'];
  if (!url) throw new Error('Graph response missing download URL');
  return url;
}

interface UploadStagingInput {
  /** Path within the cutsheet-temp Supabase Storage bucket. Preferred over
   *  fileBase64 — bypasses the edge function body-size limit entirely. The
   *  function downloads the file, uploads to SharePoint, then deletes it. */
  storagePath?: string;
  /** PDF bytes encoded as base64 (no data: prefix). Legacy fallback — capped
   *  at ~5MB by the Supabase function body limit. */
  fileBase64?: string;
  filename: string;
  manufacturer: string;
  model: string;
  /** Internal project id (uuid as text). Stored on the staging row for
   *  later traceability. */
  projectId?: string;
  /** Where the upload originated — submittal_builder, etc. */
  sourceContext?: string;
  /** Auth uid of the uploader. Required for RLS on the staging insert. */
  uploadedByUserId?: string;
}

interface UploadStagingResult {
  /** When set, the file already exists in the approved repository — caller
   *  should use this instead of treating the upload as new. */
  matched?: { repositoryId: string; sharepointPath: string };
  /** When set, the file was uploaded to /Staging/ and a pending row was
   *  created. Caller should attach the staging id to the submittal item. */
  staged?: {
    stagingId: string;
    sharepointItemId: string;
    sharepointPath: string;
  };
}

/**
 * Receive a PDF, deduplicate against the approved repository, otherwise
 * upload to SharePoint /Staging/ and write a pending cutsheet_staging row.
 * Returns either a matched-repository pointer or a staged-record pointer.
 */
async function uploadStaging(
  input: UploadStagingInput,
  supabase: ReturnType<typeof createClient>,
): Promise<UploadStagingResult> {
  if (!STAGING_FOLDER_ID) {
    throw new Error('SHAREPOINT_STAGING_FOLDER_ID env var not set');
  }
  if (!input.storagePath && !input.fileBase64) {
    throw new Error('storagePath or fileBase64 required');
  }
  if (!input.filename) {
    throw new Error('filename required');
  }
  const mfr = input.manufacturer.trim();
  const model = input.model.trim();

  // 1. Dedupe against the approved repository first. If the cutsheet
  //    already exists, skip the upload and tell the caller to attach the
  //    repo record instead.
  if (mfr && model) {
    const { data: repoRows } = await supabase
      .from('cutsheet_repository')
      .select('id, sharepoint_path, manufacturer, model_number, also_covers');
    const existing = findRepositoryMatch(repoRows ?? [], mfr, model);
    if (existing) {
      // Clean up the temp file even on early-return dedup hits.
      if (input.storagePath) {
        await supabase.storage.from('cutsheet-temp').remove([input.storagePath])
          .catch((e: unknown) => console.warn('[uploadStaging] temp cleanup failed:', e));
      }
      return { matched: { repositoryId: existing.id, sharepointPath: existing.sharepoint_path } };
    }
  }

  // 2. Resolve file bytes: prefer storagePath (no body-size limit) over
  //    legacy fileBase64 encoding.
  let binary: Uint8Array;
  if (input.storagePath) {
    const { data, error: dlErr } = await supabase.storage
      .from('cutsheet-temp')
      .download(input.storagePath);
    if (dlErr || !data) {
      throw new Error(`Temp storage download failed: ${dlErr?.message ?? 'no data'}`);
    }
    binary = new Uint8Array(await data.arrayBuffer());
  } else {
    binary = Uint8Array.from(atob(input.fileBase64!), (c) => c.charCodeAt(0));
  }

  // 3. Upload PDF to SharePoint /Staging/. Prefix with a short timestamp so
  //    two users uploading "datasheet.pdf" don't collide.
  const safeName = input.filename.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  const uniquePrefix = Date.now().toString(36);
  const stagedFilename = `${uniquePrefix}_${safeName}`;

  try {
  const uploadRes = await graphFetch(
    `/drives/${DRIVE_ID}/items/${STAGING_FOLDER_ID}:/${encodeURIComponent(stagedFilename)}:/content`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: binary,
    },
  );
  const uploadText = await uploadRes.text();
  if (!uploadRes.ok) {
    throw new Error(`SharePoint upload failed (${uploadRes.status}): ${uploadText.slice(0, 500)}`);
  }
  const uploaded = JSON.parse(uploadText) as {
    id: string;
    name: string;
    size?: number;
    parentReference?: { path?: string };
  };

  const sharepointPath = `${uploaded.parentReference?.path ?? ''}/${uploaded.name}`
    .replace(/^\/drives\/[^/]+\/root:/, '');

  // 3. Write the staging row.
  const { data: stagingRow, error } = await supabase
    .from('cutsheet_staging')
    .insert({
      manufacturer: mfr || null,
      model_number: model || null,
      sharepoint_item_id: uploaded.id,
      sharepoint_path: sharepointPath,
      file_size_bytes: uploaded.size ?? binary.byteLength,
      original_filename: input.filename,
      uploaded_by_user_id: input.uploadedByUserId ?? null,
      source_project_id: input.projectId ?? null,
      source_context: input.sourceContext ?? 'submittal_builder',
      status: 'pending',
    })
    .select('id')
    .single();
  if (error || !stagingRow) {
    // Roll back the SharePoint upload so we don't leak orphan files.
    try {
      await graphFetch(`/drives/${DRIVE_ID}/items/${uploaded.id}`, { method: 'DELETE' });
    } catch (cleanupErr) {
      console.error('[uploadStaging] failed to roll back SharePoint upload:', cleanupErr);
    }
    throw new Error(`Staging row insert failed: ${error?.message ?? 'unknown'}`);
  }

  return {
    staged: {
      stagingId: stagingRow.id,
      sharepointItemId: uploaded.id,
      sharepointPath,
    },
  };
  } finally {
    // Always delete the temp Storage file whether the upload succeeded or failed.
    if (input.storagePath) {
      await supabase.storage.from('cutsheet-temp').remove([input.storagePath])
        .catch((e: unknown) => console.warn('[uploadStaging] temp cleanup failed:', e));
    }
  }
}

interface ListStagingInput {
  status?: 'pending' | 'approved' | 'rejected' | 'duplicate';
  /** When true (default), include a fresh download URL per item. Set to
   *  false for cheap count queries. */
  withDownloadUrls?: boolean;
}

/**
 * Return staging rows (default: all pending) augmented with a fresh
 * downloadUrl per row for inline PDF preview. RLS already restricts SELECTs
 * on cutsheet_staging to admins (or the original uploader for their own).
 */
async function listStaging(input: ListStagingInput, supabase: ReturnType<typeof createClient>) {
  const status = input.status ?? 'pending';
  const includeUrls = input.withDownloadUrls !== false;

  const { data, error } = await supabase
    .from('cutsheet_staging')
    .select('*')
    .eq('status', status)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`Staging list failed: ${error.message}`);

  if (!includeUrls || (data ?? []).length === 0) {
    return { items: data ?? [] };
  }

  // Fetch download URLs in parallel — Graph rate-limits but a few-dozen
  // concurrent reads on a single tenant is fine.
  const items = await Promise.all((data ?? []).map(async (row) => {
    try {
      const downloadUrl = await getDownloadUrlFor(row.sharepoint_item_id);
      return { ...row, downloadUrl };
    } catch (err) {
      console.warn(`[listStaging] download URL for ${row.id} failed:`, err);
      return { ...row, downloadUrl: null };
    }
  }));
  return { items };
}

interface ApproveStagingInput {
  stagingId: string;
  /** Corrected metadata. If omitted, we use the staging row's existing
   *  values (which the uploader may have set during the upload). */
  manufacturer?: string;
  model?: string;
  category?: string;
  displayName?: string;
  /** Auth uid of the admin approving — used for the approved_by_user_id
   *  audit field. */
  reviewedByUserId?: string;
}

/** Sanitize a string so it's safe as a filename/folder name in SharePoint. */
function fsSafe(s: string): string {
  return s.replace(/[\\\/:*?"<>|]+/g, '-').trim().slice(0, 120);
}

/**
 * Find or create a manufacturer subfolder inside /Repository/. Returns the
 * Graph item id of the folder.
 */
async function ensureManufacturerFolder(manufacturer: string): Promise<string> {
  if (!REPOSITORY_FOLDER_ID) throw new Error('SHAREPOINT_REPOSITORY_FOLDER_ID env var not set');
  const folderName = fsSafe(manufacturer);
  if (!folderName) throw new Error('manufacturer required');

  // Try a direct lookup by path — cheaper than listing children.
  const lookup = await graphFetch(
    `/drives/${DRIVE_ID}/items/${REPOSITORY_FOLDER_ID}:/${encodeURIComponent(folderName)}`,
  );
  if (lookup.ok) {
    const json = await lookup.json();
    return json.id as string;
  }
  if (lookup.status !== 404) {
    const text = await lookup.text();
    throw new Error(`Folder lookup failed (${lookup.status}): ${text.slice(0, 300)}`);
  }

  // Create it.
  const createRes = await graphFetch(
    `/drives/${DRIVE_ID}/items/${REPOSITORY_FOLDER_ID}/children`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: folderName,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'fail',
      }),
    },
  );
  const createText = await createRes.text();
  if (!createRes.ok) {
    throw new Error(`Folder create failed (${createRes.status}): ${createText.slice(0, 300)}`);
  }
  const created = JSON.parse(createText);
  return created.id as string;
}

/**
 * Move the staged file into /Repository/{Manufacturer}/{Model}.pdf, write
 * the canonical cutsheet_repository row, mark the staging row approved, and
 * promote any submittal_items that linked to the staging record so they
 * point at the new repo row instead.
 */
async function approveStaging(input: ApproveStagingInput, supabase: ReturnType<typeof createClient>) {
  if (!input.stagingId) throw new Error('stagingId required');
  if (!REPOSITORY_FOLDER_ID) throw new Error('SHAREPOINT_REPOSITORY_FOLDER_ID env var not set');

  // 1. Load the staging row.
  const { data: staging, error: stagingErr } = await supabase
    .from('cutsheet_staging')
    .select('*')
    .eq('id', input.stagingId)
    .maybeSingle();
  if (stagingErr || !staging) throw new Error('Staging row not found');
  if (staging.status !== 'pending') throw new Error(`Staging row is ${staging.status}, not pending`);

  // 2. Resolve final metadata (admin-corrected values win over staging values).
  const manufacturer = (input.manufacturer ?? staging.manufacturer ?? '').trim();
  const model = (input.model ?? staging.model_number ?? '').trim();
  const category = (input.category ?? staging.category ?? null) || null;
  const displayName = (input.displayName ?? staging.display_name ?? null) || null;

  if (!manufacturer || !model) {
    throw new Error('manufacturer and model required to approve');
  }

  // 3. Dedupe — if approved repo already has this (mfr, model), refuse.
  //    Admin should mark the staging row as a duplicate via reject instead.
  const { data: repoRows } = await supabase
    .from('cutsheet_repository')
    .select('id, sharepoint_path, manufacturer, model_number, also_covers');
  const dupe = findRepositoryMatch(repoRows ?? [], manufacturer, model);
  if (dupe) {
    return { error: 'duplicate', existing: { id: dupe.id, sharepoint_path: dupe.sharepoint_path } };
  }

  // 4. Ensure /Repository/{Manufacturer}/ exists, then move the staged file.
  const mfrFolderId = await ensureManufacturerFolder(manufacturer);
  const safeFilename = `${fsSafe(model)}.pdf`;

  const moveRes = await graphFetch(`/drives/${DRIVE_ID}/items/${staging.sharepoint_item_id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      parentReference: { id: mfrFolderId },
      name: safeFilename,
    }),
  });
  const moveText = await moveRes.text();
  if (!moveRes.ok) {
    throw new Error(`SharePoint move failed (${moveRes.status}): ${moveText.slice(0, 300)}`);
  }
  const moved = JSON.parse(moveText) as {
    id: string;
    name: string;
    parentReference?: { path?: string };
    size?: number;
  };
  const finalPath = `${moved.parentReference?.path ?? ''}/${moved.name}`
    .replace(/^\/drives\/[^/]+\/root:/, '');

  // 5. Insert the canonical repository row.
  const { data: repoRow, error: repoErr } = await supabase
    .from('cutsheet_repository')
    .insert({
      manufacturer,
      model_number: model,
      display_name: displayName,
      category,
      sharepoint_item_id: moved.id,
      sharepoint_path: finalPath,
      file_size_bytes: moved.size ?? staging.file_size_bytes ?? null,
      uploaded_by_user_id: staging.uploaded_by_user_id,
      approved_by_user_id: input.reviewedByUserId ?? null,
      source_project_id: staging.source_project_id,
      approved_at: new Date().toISOString(),
    })
    .select('id, sharepoint_path')
    .single();
  if (repoErr || !repoRow) {
    // Roll the move back so the file isn't orphaned in /Repository/.
    try {
      await graphFetch(`/drives/${DRIVE_ID}/items/${moved.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ parentReference: { id: STAGING_FOLDER_ID } }),
      });
    } catch (rollbackErr) {
      console.error('[approveStaging] rollback failed:', rollbackErr);
    }
    throw new Error(`Repository insert failed: ${repoErr?.message ?? 'unknown'}`);
  }

  // 6. Mark the staging row approved.
  await supabase.from('cutsheet_staging').update({
    status: 'approved',
    reviewed_by_user_id: input.reviewedByUserId ?? null,
    reviewed_at: new Date().toISOString(),
    duplicate_of: null,
  }).eq('id', input.stagingId);

  // 7. Promote any submittal_items that pointed at the staging row to the
  //    new repository row. Keeps the existing in-flight submittals seamless.
  await supabase.from('submittal_items')
    .update({ cutsheet_repository_id: repoRow.id, cutsheet_staging_id: null })
    .eq('cutsheet_staging_id', input.stagingId);

  return {
    repository: { id: repoRow.id, sharepoint_path: repoRow.sharepoint_path },
  };
}

interface MarkDuplicateInput {
  stagingId: string;
  existingRepositoryId: string;
  reason?: string;
  reviewedByUserId?: string;
}

/**
 * Admin says "this staged file is the same product as an already-approved
 * repository row". We delete the SharePoint /Staging/ file, mark the staging
 * row as duplicate (with a back-pointer), and promote any submittal items
 * that were waiting on the staging file so they pick up the existing repo
 * cutsheet instead — no work lost for the engineer.
 */
async function markStagingDuplicate(input: MarkDuplicateInput, supabase: ReturnType<typeof createClient>) {
  if (!input.stagingId) throw new Error('stagingId required');
  if (!input.existingRepositoryId) throw new Error('existingRepositoryId required');

  const { data: staging, error: stagingErr } = await supabase
    .from('cutsheet_staging')
    .select('*')
    .eq('id', input.stagingId)
    .maybeSingle();
  if (stagingErr || !staging) throw new Error('Staging row not found');
  if (staging.status !== 'pending') throw new Error(`Staging row is ${staging.status}, not pending`);

  // Confirm the target repo row actually exists before we mutate anything.
  const { data: target } = await supabase
    .from('cutsheet_repository')
    .select('id, sharepoint_path')
    .eq('id', input.existingRepositoryId)
    .maybeSingle();
  if (!target) throw new Error('Target repository row not found');

  // Drop the SharePoint /Staging/ file — we already have the canonical
  // copy in /Repository/. 404 is tolerated.
  const delRes = await graphFetch(`/drives/${DRIVE_ID}/items/${staging.sharepoint_item_id}`, {
    method: 'DELETE',
  });
  if (!delRes.ok && delRes.status !== 404) {
    const text = await delRes.text();
    throw new Error(`SharePoint delete failed (${delRes.status}): ${text.slice(0, 300)}`);
  }

  await supabase.from('cutsheet_staging').update({
    status: 'duplicate',
    duplicate_of: input.existingRepositoryId,
    reviewed_by_user_id: input.reviewedByUserId ?? null,
    reviewed_at: new Date().toISOString(),
    review_notes: input.reason ?? null,
  }).eq('id', input.stagingId);

  // Re-point any submittal items that were waiting on the staged file at
  // the canonical repo row. The engineer's submittal seamlessly upgrades
  // from "Pending review" to "Repository".
  await supabase.from('submittal_items')
    .update({ cutsheet_repository_id: input.existingRepositoryId, cutsheet_staging_id: null })
    .eq('cutsheet_staging_id', input.stagingId);

  return { existing: target };
}

interface RejectStagingInput {
  stagingId: string;
  reason?: string;
  reviewedByUserId?: string;
}

/**
 * Delete the SharePoint file and mark the staging row rejected. Any submittal
 * items that linked to it have their cutsheet_staging_id cleared so the
 * uploader can re-upload (or use a different file).
 */
async function rejectStaging(input: RejectStagingInput, supabase: ReturnType<typeof createClient>) {
  if (!input.stagingId) throw new Error('stagingId required');

  const { data: staging, error: stagingErr } = await supabase
    .from('cutsheet_staging')
    .select('*')
    .eq('id', input.stagingId)
    .maybeSingle();
  if (stagingErr || !staging) throw new Error('Staging row not found');
  if (staging.status !== 'pending') throw new Error(`Staging row is ${staging.status}, not pending`);

  // Delete the SharePoint file. Tolerate 404 (file already gone) — the DB
  // status update is the more important record.
  const delRes = await graphFetch(`/drives/${DRIVE_ID}/items/${staging.sharepoint_item_id}`, {
    method: 'DELETE',
  });
  if (!delRes.ok && delRes.status !== 404) {
    const text = await delRes.text();
    throw new Error(`SharePoint delete failed (${delRes.status}): ${text.slice(0, 300)}`);
  }

  await supabase.from('cutsheet_staging').update({
    status: 'rejected',
    reviewed_by_user_id: input.reviewedByUserId ?? null,
    reviewed_at: new Date().toISOString(),
    review_notes: input.reason ?? null,
  }).eq('id', input.stagingId);

  // Detach any submittal items so the uploader knows the cutsheet was rejected.
  await supabase.from('submittal_items')
    .update({ cutsheet_staging_id: null, cut_sheet_name: null })
    .eq('cutsheet_staging_id', input.stagingId);

  return { rejected: true };
}

// ─── Repository cleanup (admin) ───────────────────────────────────────────────
// Phase B of Product Spec/submittal-revisions-spec.md: the repository holds
// clean manufacturer sheets only. Originals are always kept, in
// /Cutsheets/Archive/ (a sibling of /Repository/), before anything changes.

/** Find or create a child folder by name; returns its Graph item id. */
async function ensureChildFolder(parentId: string, name: string): Promise<string> {
  const folderName = fsSafe(name);
  if (!folderName) throw new Error('folder name required');
  const lookupRes = await graphFetch(`/drives/${DRIVE_ID}/items/${parentId}:/${encodeURIComponent(folderName)}`);
  if (lookupRes.ok) return (await lookupRes.json()).id as string;
  if (lookupRes.status !== 404) {
    throw new Error(`Folder lookup failed (${lookupRes.status}): ${(await lookupRes.text()).slice(0, 300)}`);
  }
  const created = await graphJson<{ id: string }>(`/drives/${DRIVE_ID}/items/${parentId}/children`, {
    method: 'POST',
    body: JSON.stringify({ name: folderName, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
  });
  return created.id;
}

/** /Cutsheets/Archive/{sub}/ — next to /Repository/. */
async function ensureArchiveFolder(sub: string): Promise<string> {
  if (!REPOSITORY_FOLDER_ID) throw new Error('SHAREPOINT_REPOSITORY_FOLDER_ID env var not set');
  const repo = await graphJson<{ parentReference?: { id?: string } }>(
    `/drives/${DRIVE_ID}/items/${REPOSITORY_FOLDER_ID}?$select=parentReference`,
  );
  const libraryRootId = repo.parentReference?.id;
  if (!libraryRootId) throw new Error('Could not resolve the folder above /Repository/');
  const archiveId = await ensureChildFolder(libraryRootId, 'Archive');
  return ensureChildFolder(archiveId, sub);
}

function itemPath(item: { name: string; parentReference?: { path?: string } }): string {
  return `${item.parentReference?.path ?? ''}/${item.name}`.replace(/^\/drives\/[^/]+\/root:/, '');
}

interface ReplaceRepositoryFileInput {
  repositoryId: string;
  /** Cleaned PDF, uploaded by the caller to the cutsheet-temp bucket. */
  storagePath: string;
  /** Markups removed, for the record. */
  removedCount?: number;
}

/**
 * Replace a repository file's content with a cleaned copy. The original is
 * copied to /Archive/{Manufacturer}/{Model} - original {date}.pdf first; the
 * file keeps its SharePoint item id and path, so every link keeps working
 * (SharePoint also keeps the previous version in its version history).
 */
async function replaceRepositoryFile(input: ReplaceRepositoryFileInput, supabase: ReturnType<typeof createClient>) {
  if (!input.repositoryId || !input.storagePath) throw new Error('repositoryId and storagePath required');
  const { data: row, error } = await supabase
    .from('cutsheet_repository')
    .select('id, manufacturer, model_number, sharepoint_item_id')
    .eq('id', input.repositoryId)
    .maybeSingle();
  if (error || !row) throw new Error('Repository row not found');

  // 1. Archive the original (download + upload, synchronous).
  const originalRes = await fetch(await getDownloadUrlFor(row.sharepoint_item_id));
  if (!originalRes.ok) throw new Error(`Original download failed (${originalRes.status})`);
  const original = new Uint8Array(await originalRes.arrayBuffer());
  const archiveFolderId = await ensureArchiveFolder(row.manufacturer);
  const stamp = new Date().toISOString().slice(0, 10);
  const archiveName = `${fsSafe(row.model_number)} - original ${stamp}.pdf`;
  const archived = await graphJson<{ id: string; name: string; parentReference?: { path?: string } }>(
    `/drives/${DRIVE_ID}/items/${archiveFolderId}:/${encodeURIComponent(archiveName)}:/content?@microsoft.graph.conflictBehavior=rename`,
    { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: original },
  );

  // 2. Overwrite the repository file in place with the cleaned copy.
  const { data: cleanedBlob, error: dlErr } = await supabase.storage.from('cutsheet-temp').download(input.storagePath);
  if (dlErr || !cleanedBlob) throw new Error(`Temp storage download failed: ${dlErr?.message ?? 'no data'}`);
  const cleaned = new Uint8Array(await cleanedBlob.arrayBuffer());
  const replaced = await graphJson<{ size?: number }>(
    `/drives/${DRIVE_ID}/items/${row.sharepoint_item_id}/content`,
    { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: cleaned },
  );

  // 3. Record it; clean up the temp copy.
  const archivedPath = itemPath(archived);
  await supabase.from('cutsheet_repository').update({
    file_size_bytes: replaced.size ?? cleaned.length,
    markups_stripped_at: new Date().toISOString(),
    markups_stripped_count: input.removedCount ?? null,
    archived_original_path: archivedPath,
  }).eq('id', row.id);
  await supabase.storage.from('cutsheet-temp').remove([input.storagePath])
    .catch((e: unknown) => console.warn('[replaceRepositoryFile] temp cleanup failed:', e));

  return { repositoryId: row.id, archivedOriginalPath: archivedPath, sizeBytes: replaced.size ?? cleaned.length };
}

interface RetireRepositoryEntryInput {
  repositoryId: string;
  reason?: string;
}

/**
 * Take a file that isn't a manufacturer cutsheet (e.g. a project package
 * filed by mistake) out of the repository: move it to /Archive/Retired/ and
 * delete its repository row. Submittal lines that used it lose the link
 * (FK on delete set null); usage rows go with it.
 */
async function retireRepositoryEntry(input: RetireRepositoryEntryInput, supabase: ReturnType<typeof createClient>) {
  if (!input.repositoryId) throw new Error('repositoryId required');
  const { data: row, error } = await supabase
    .from('cutsheet_repository')
    .select('id, manufacturer, model_number, sharepoint_item_id')
    .eq('id', input.repositoryId)
    .maybeSingle();
  if (error || !row) throw new Error('Repository row not found');

  const { count: linkedLines } = await supabase
    .from('submittal_items')
    .select('id', { count: 'exact', head: true })
    .eq('cutsheet_repository_id', row.id);

  const retiredFolderId = await ensureArchiveFolder('Retired');
  const stamp = new Date().toISOString().slice(0, 10);
  const moved = await graphJson<{ name: string; parentReference?: { path?: string } }>(
    `/drives/${DRIVE_ID}/items/${row.sharepoint_item_id}?@microsoft.graph.conflictBehavior=rename`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        parentReference: { id: retiredFolderId },
        name: `${fsSafe(row.manufacturer)} - ${fsSafe(row.model_number)} - retired ${stamp}.pdf`,
      }),
    },
  );
  const { error: delErr } = await supabase.from('cutsheet_repository').delete().eq('id', row.id);
  if (delErr) throw new Error(`File moved to ${itemPath(moved)} but the repository row wasn't deleted: ${delErr.message}`);
  console.log(`[retireRepositoryEntry] ${row.manufacturer} ${row.model_number} retired (${input.reason ?? 'no reason'}), ${linkedLines ?? 0} submittal lines unlinked`);
  return { retiredPath: itemPath(moved), unlinkedSubmittalLines: linkedLines ?? 0 };
}

// ─── Handler ──────────────────────────────────────────────────────────────────

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  let body: any;
  try { body = await req.json(); }
  catch { return jsonResponse({ error: 'Invalid JSON' }, 400); }

  const op = String(body?.op ?? '');
  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

  // ── Authorization ─────────────────────────────────────────────────────────
  // Every op runs with the service-role key (RLS bypassed) and app-only Graph
  // credentials, so authorization MUST be enforced in-code. Require a real
  // authenticated user (rejects the public anon key); gate the admin-only
  // review/setup ops on profile.role === 'admin'. The read/upload ops stay
  // open to any authenticated user (submittal building, repository viewing),
  // matching the org-wide cutsheet read model.
  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!jwt) return jsonResponse({ error: 'Missing Authorization header' }, 401);
  const { data: { user }, error: authErr } = await supabase.auth.getUser(jwt);
  if (authErr || !user) return jsonResponse({ error: 'Invalid or anonymous token' }, 401);

  const { data: profile } = await supabase
    .from('profiles').select('role').eq('id', user.id).maybeSingle();
  const isAdmin = profile?.role === 'admin';

  // bootstrap resolves tenant IDs; listStaging exposes every uploader's pending
  // queue; approve/reject/markDuplicate move or delete SharePoint files and
  // mutate the canonical repository — all admin-only.
  const ADMIN_OPS = new Set([
    'bootstrap', 'listStaging', 'approveStaging', 'rejectStaging', 'markStagingDuplicate',
    'replaceRepositoryFile', 'retireRepositoryEntry',
  ]);
  if (ADMIN_OPS.has(op) && !isAdmin) {
    return jsonResponse({ error: 'Admin role required' }, 403);
  }

  // Bind identity audit fields to the verified caller — never trust the body,
  // which would let a caller attribute uploads/reviews to another user.
  body.uploadedByUserId = user.id;
  body.reviewedByUserId = user.id;

  try {
    switch (op) {
      case 'bootstrap': {
        if (!body.siteUrl || !body.libraryName) {
          return jsonResponse({ error: 'siteUrl and libraryName required' }, 400);
        }
        return jsonResponse(await bootstrap(body));
      }
      case 'lookup': {
        return jsonResponse(await lookup(body, supabase));
      }
      case 'lookupBatch': {
        if (!Array.isArray(body.pairs)) {
          return jsonResponse({ error: 'pairs (array) required' }, 400);
        }
        return jsonResponse(await lookupBatch(body.pairs, supabase));
      }
      case 'getDownloadUrl': {
        if (!body.sharepointItemId) {
          return jsonResponse({ error: 'sharepointItemId required' }, 400);
        }
        const url = await getDownloadUrlFor(String(body.sharepointItemId));
        return jsonResponse({ downloadUrl: url });
      }
      case 'uploadStaging': {
        return jsonResponse(await uploadStaging(body, supabase));
      }
      case 'listStaging': {
        return jsonResponse(await listStaging(body, supabase));
      }
      case 'approveStaging': {
        return jsonResponse(await approveStaging(body, supabase));
      }
      case 'rejectStaging': {
        return jsonResponse(await rejectStaging(body, supabase));
      }
      case 'markStagingDuplicate': {
        return jsonResponse(await markStagingDuplicate(body, supabase));
      }
      case 'replaceRepositoryFile': {
        return jsonResponse(await replaceRepositoryFile(body, supabase));
      }
      case 'retireRepositoryEntry': {
        return jsonResponse(await retireRepositoryEntry(body, supabase));
      }
      default:
        return jsonResponse({ error: `Unknown op: ${op}` }, 400);
    }
  } catch (err) {
    console.error('[sharepoint-cutsheet] op failed:', op, err);
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
