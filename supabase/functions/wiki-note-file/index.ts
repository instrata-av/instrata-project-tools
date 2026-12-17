// wiki-note-file: Claude files a project note into the project wiki.
// Spec: Product Spec/wiki-notes-spec.md §4.
//
// POST { note_id, replace? }  (user JWT)
//   1. Loads the note and the wiki context AS THE CALLER (RLS applies).
//   2. One Claude call returns a filing plan (structured output).
//   3. The plan is checked against the context (filing.ts) and written by
//      apply_note_filing() in one transaction, again as the caller.
// replace = true re-files: the note's earlier changes are undone first, in the
// same transaction. Any failure leaves the note saved with filing_status
// 'failed' and the message, so the UI can offer Retry.
//
// Secrets: ANTHROPIC_API_KEY. SUPABASE_URL / SUPABASE_ANON_KEY are provided by
// the platform. No service-role access: everything runs as the signed-in user.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk@1.22.0';
import { encodeBase64 } from 'https://deno.land/std@0.224.0/encoding/base64.ts';
import {
  FILING_MODEL, PLAN_SCHEMA, SYSTEM_PROMPT, buildUserMessage, sanitizePlan, countChanges, type FilingContext,
} from './filing.ts';

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });

const MAX_PHOTOS = 10;

interface PhotoBlock { label: string; mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }

/** The note's photos (phone-sized copies in note-photos), read as the user. Unreadable ones are skipped. */
async function loadPhotos(supa: SupabaseClient, noteId: string): Promise<PhotoBlock[]> {
  const { data, error } = await supa
    .from('project_note_photos')
    .select('storage_path, filename')
    .eq('note_id', noteId)
    .order('sort_order')
    .order('created_at')
    .limit(MAX_PHOTOS);
  if (error || !data) return []; // table missing on a half-migrated database: file from text alone
  const out: PhotoBlock[] = [];
  for (const p of data) {
    const { data: blob, error: dlErr } = await supa.storage.from('note-photos').download(p.storage_path);
    if (dlErr || !blob) { console.log(`wiki-note-file ${noteId}: photo ${p.storage_path} unreadable`); continue; }
    const type = blob.type === 'image/png' || blob.type === 'image/webp' ? blob.type : 'image/jpeg';
    out.push({ label: p.filename || `photo ${out.length + 1}`, mediaType: type, data: encodeBase64(new Uint8Array(await blob.arrayBuffer())) });
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface NoteRow {
  id: string;
  project_id: string;
  text: string;
  title: string | null;
  body_md: string | null;
  note_kind: 'meeting' | 'site_visit' | 'thought';
  attendees: string | null;
  noted_at: string;
  noted_by: string | null;
}

type EarlierFiling = { action: string; target_id: string | null; undo_payload: { field?: string; value?: string } | null };

/**
 * On a re-file, apply_note_filing undoes this note's earlier changes before
 * applying the new plan, so Claude must see the wiki as it will be after that
 * undo: without the rooms, decisions, questions and action items this note
 * added, with questions it answered open again, and with context fields it
 * filled blank. Otherwise Claude points at rooms that are about to be deleted
 * (and the plan fails) or skips context fields that are about to be cleared.
 */
async function loadEarlierFilings(supa: SupabaseClient, noteId: string): Promise<EarlierFiling[]> {
  const { data, error } = await supa
    .from('project_note_filings')
    .select('action, target_id, undo_payload')
    .eq('note_id', noteId)
    .eq('status', 'applied');
  if (error) throw new Error(`Couldn't read this note's earlier filing: ${error.message}`);
  return (data ?? []) as EarlierFiling[];
}

async function loadContext(
  supa: SupabaseClient, note: NoteRow, author: string, photos: PhotoBlock[], replace: boolean,
): Promise<FilingContext> {
  const pid = note.project_id;
  const earlier = replace ? await loadEarlierFilings(supa, note.id) : [];
  const ids = (action: string) => new Set(earlier.filter((f) => f.action === action && f.target_id).map((f) => f.target_id as string));
  const createdRooms = ids('room_created');
  const raisedQs = ids('question_raised');
  const answeredQs = [...ids('question_answered')];
  const addedDecisions = ids('decision_added');
  const addedActions = ids('action_item_added');
  const [project, wiki, rooms, questions, reopened, decisions, actions, members] = await Promise.all([
    supa.from('projects').select('name, number, client').eq('id', pid).single(),
    supa.from('project_wiki').select('summary, scope_summary, design_basis').eq('project_id', pid).maybeSingle(),
    supa.from('wiki_rooms').select('id, room_number, room_name, headline, entry_kind').eq('project_id', pid)
      .order('sort_order').order('room_number').limit(400),
    supa.from('wiki_questions').select('id, question, room_id').eq('project_id', pid).eq('status', 'open')
      .order('raised_at').limit(150),
    answeredQs.length
      ? supa.from('wiki_questions').select('id, question, room_id').in('id', answeredQs)
      : Promise.resolve({ data: [] as { id: string; question: string; room_id: string | null }[], error: null }),
    supa.from('wiki_decisions').select('id, title, room_id').eq('project_id', pid)
      .order('created_at', { ascending: false }).limit(40 + addedDecisions.size),
    supa.from('wiki_action_items').select('id, text, owner_name').eq('project_id', pid).eq('done', false)
      .order('created_at', { ascending: false }).limit(60 + addedActions.size),
    supa.from('project_members').select('profiles(full_name, email)').eq('project_id', pid),
  ]);
  const err = [project, rooms, questions, reopened, decisions].find((r) => r.error)?.error;
  if (err) throw new Error(`Couldn't read the wiki: ${err.message}`);

  type MemberRow = { profiles: { full_name?: string | null; email?: string | null } | null };
  const team = ((members.data ?? []) as unknown as MemberRow[])
    .map((m) => m.profiles?.full_name || m.profiles?.email || '')
    .filter(Boolean);

  // Context fields this note filled read as blank (undo clears them while unchanged).
  const wikiRow: Record<string, string | null> | null = wiki.data ? { ...wiki.data } : null;
  for (const f of earlier) {
    const field = f.undo_payload?.field;
    if (f.action === 'context_filled' && wikiRow && field && field in wikiRow && wikiRow[field] === f.undo_payload?.value) {
      wikiRow[field] = null;
    }
  }
  const openQs = [
    ...(questions.data ?? []).filter((q) => !raisedQs.has(q.id)),
    ...(reopened.data ?? []).filter((q) => !raisedQs.has(q.id)),
  ];

  return {
    project: { name: project.data?.name ?? '', number: project.data?.number || null, client: project.data?.client || null },
    wiki: wikiRow ? { summary: wikiRow.summary, scope: wikiRow.scope_summary, designBasis: wikiRow.design_basis } : null,
    rooms: (rooms.data ?? [])
      .filter((r) => !createdRooms.has(r.id))
      .map((r) => ({ id: r.id, number: r.room_number, name: r.room_name, headline: r.headline ?? '', kind: r.entry_kind ?? 'room' })),
    openQuestions: openQs
      .filter((q) => !q.room_id || !createdRooms.has(q.room_id))
      .map((q) => ({ id: q.id, question: q.question, roomId: q.room_id })),
    recentDecisions: (decisions.data ?? []).filter((d) => !addedDecisions.has(d.id)).slice(0, 40)
      .map((d) => ({ title: d.title, roomId: d.room_id })),
    // wiki_action_items may not exist yet on a half-migrated database: treat as none.
    openActions: actions.error ? [] : (actions.data ?? []).filter((a) => !addedActions.has(a.id)).slice(0, 60)
      .map((a) => ({ text: a.text, owner: a.owner_name })),
    team,
    photos: photos.map((p) => ({ label: p.label })),
    note: {
      title: note.title,
      kind: note.note_kind ?? 'thought',
      notedAt: note.noted_at,
      attendees: note.attendees,
      author,
      bodyMd: (note.body_md && note.body_md.trim()) || note.text,
    },
  };
}

async function askClaude(ctx: FilingContext, photos: PhotoBlock[]): Promise<{ raw: unknown; model: string }> {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY, timeout: 150_000, maxRetries: 1 });
  const res = await anthropic.beta.messages.create({
    model: FILING_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM_PROMPT,
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: PLAN_SCHEMA as unknown as Record<string, unknown> },
    },
    messages: [{
      role: 'user',
      content: [
        ...photos.flatMap((p, i) => [
          { type: 'text' as const, text: `Photo ${i + 1} (${p.label}):` },
          { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mediaType, data: p.data } },
        ]),
        { type: 'text' as const, text: buildUserMessage(ctx) },
      ],
    }],
  });
  if (res.stop_reason === 'refusal') {
    throw new Error('Claude declined to file this note. It is saved; file what matters by hand.');
  }
  if (res.stop_reason === 'max_tokens') {
    throw new Error('The note was too long to file in one pass. Try splitting it into two notes.');
  }
  const text = res.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim();
  try {
    return { raw: JSON.parse(text), model: res.model };
  } catch {
    throw new Error('Claude returned an unreadable filing plan. Retry.');
  }
}

function message(e: unknown): string {
  if (e instanceof Anthropic.RateLimitError) return 'Claude is busy right now (rate limit). Retry in a minute.';
  if (e instanceof Anthropic.AuthenticationError) return 'The Claude API key is missing or invalid (ANTHROPIC_API_KEY).';
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'Claude took too long to answer. Retry.';
  if (e instanceof Anthropic.APIError) return `Claude API error ${e.status ?? ''}: ${e.message}`.trim();
  return e instanceof Error ? e.message : String(e);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405);

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return json({ error: 'Missing authorization' }, 401);
  const supa = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user }, error: authError } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
  if (authError || !user) return json({ error: 'Not signed in' }, 401);

  let body: { note_id?: string; replace?: boolean };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Body must be JSON' }, 400);
  }
  const noteId = String(body.note_id ?? '');
  if (!UUID.test(noteId)) return json({ error: 'note_id required' }, 400);

  const { data: note, error: noteErr } = await supa
    .from('project_notes')
    .select('id, project_id, text, title, body_md, note_kind, attendees, noted_at, noted_by')
    .eq('id', noteId)
    .maybeSingle();
  if (noteErr) return json({ error: `Couldn't read the note: ${noteErr.message}` });
  if (!note) return json({ error: 'Note not found' }, 404);
  const n = note as NoteRow;

  const { data: me } = await supa.from('profiles').select('full_name, email, role').eq('id', user.id).single();
  if (n.noted_by !== user.id && me?.role !== 'admin') {
    return json({ error: 'Only the note\'s author or an admin can file it.' }, 403);
  }
  let author = me?.full_name || me?.email || 'Someone';
  if (n.noted_by && n.noted_by !== user.id) {
    const { data: a } = await supa.from('profiles').select('full_name, email').eq('id', n.noted_by).maybeSingle();
    author = a?.full_name || a?.email || 'Someone';
  }

  const fail = async (msg: string) => {
    await supa.from('project_notes')
      .update({ filing_status: 'failed', filing_error: msg.slice(0, 1000) })
      .eq('id', n.id);
    return json({ error: msg });
  };

  if (!ANTHROPIC_API_KEY) return fail('Filing is not set up yet: ANTHROPIC_API_KEY is missing on the server.');

  await supa.from('project_notes').update({ filing_status: 'pending', filing_error: null }).eq('id', n.id);

  try {
    const photos = await loadPhotos(supa, n.id);
    const ctx = await loadContext(supa, n, author, photos, body.replace === true);
    const { raw, model } = await askClaude(ctx, photos);
    const { plan, dropped } = sanitizePlan(raw, ctx);
    if (dropped.length) console.log(`wiki-note-file ${n.id}: dropped ${dropped.join('; ')}`);
    const { data, error } = await supa.rpc('apply_note_filing', {
      p_note_id: n.id,
      p_plan: plan,
      p_model: model,
      p_replace: body.replace === true,
    });
    if (error) return await fail(error.message);
    return json({ ok: true, changes: countChanges(plan), result: data });
  } catch (e) {
    console.error('wiki-note-file', n.id, e);
    return await fail(message(e));
  }
});
