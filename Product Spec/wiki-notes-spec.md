# Project Tools — Wiki Notes (Claude-filed)

Status: v0.1 draft, 2026-12-16. Branch `feature/wiki-notes`.

Replace the one-line "Add a note" box on the project wiki with a **New note** button that
opens a full editor. Meeting notes, site-visit notes or stream-of-consciousness thoughts go
in as written; on save, Claude reads the note against the project's wiki and files what's in
it: decisions, questions (new and answered), action items and room write-up additions.

Phase 1 is the web app. Phase 2 is a PWA for logging notes from the field (§9).

---

## 1. Decisions (from Seth, 2026-12-16)

| # | Decision |
|---|---|
| D-1 | **Auto-file with undo.** Claude's changes land immediately, marked `origin = 'agent'`. The note shows a "Filed into" receipt, one line per change, each with Undo. No approval step. |
| D-2 | Claude may: **log decisions** (project-wide or per room), **raise questions** and **answer open questions** the note settles, **pull out action items** (owner, due date), and **append to room write-ups** (append-only, never rewrite). |
| D-3 | **Rich-text editor** (Tiptap): headings, bold/italic, bullets, numbered lists, checklists. Stored as **markdown** so Claude reads it cleanly and the wiki export stays plain. |
| D-4 | Built on its own branch off `main`, independent of Drawings and Estimating. |

## 2. What stays the same

- `project_notes` stays the Notes log. Lines filed overnight from My Day keep landing there
  (`source = 'my_day'`), short, as today.
- Notes only *add* to the wiki. Claude never rewrites the summary, scope, design basis, a room
  headline, or an existing decision. Room write-ups are appended to, with a dated marker.
- Everyone signed in can read notes; members of the project file into its wiki (the existing
  `is_project_member` RLS). Claude files **as the note's author**, through the same RLS:
  if you can't edit the wiki by hand, Claude can't edit it for you.

## 3. Data model

### 3.1 `project_notes` — extended, not replaced

New columns (all nullable or defaulted, so My Day rows are untouched):

| Column | Type | Notes |
|---|---|---|
| `title` | text ≤ 200 | Author's title; Claude suggests one if blank. |
| `body_md` | text ≤ 50,000 | The full note as markdown. Null for one-line notes. |
| `note_kind` | text | `meeting` \| `site_visit` \| `thought`. Default `thought`. |
| `attendees` | text ≤ 1,000 | Free text ("GC: Mike R., Owner: Dana, Seth"). |
| `filing_status` | text | `none` \| `pending` \| `filed` \| `failed`. Default `none`. |
| `filed_at` | timestamptz | |
| `filing_error` | text ≤ 1,000 | Shown with a Retry button. |
| `filing_model` | text | e.g. `claude-opus-5-5`, for the record. |

`text` (required, ≤ 2,000) stays the one-line summary shown in the timeline. For a full note it
starts as the title or first line and Claude replaces it with a 1–2 sentence summary when it files.
`noted_at` is the meeting/visit date (defaults to now).

`search_tsv` is regenerated over `title + text + body_md` so wiki search finds words in full notes.

### 3.2 `wiki_action_items` — new

| Column | Type |
|---|---|
| `id`, `project_id`, `room_id` (nullable) | uuid |
| `note_id` | uuid → project_notes, on delete set null |
| `text` | text ≤ 500 |
| `owner_name` | text ≤ 120 (free text; people outside Instrata are common owners) |
| `owner_id` | uuid → profiles, nullable (set when the owner matches a team member) |
| `due_date` | date, nullable |
| `done`, `done_at`, `done_by` | |
| `origin` | `agent` \| `human` \| `agent_human_edited` |

Same member RLS as the other wiki tables. Open action items show in the wiki's Open Items card.

### 3.3 `project_note_filings` — the receipt and undo log

One row per change Claude made from a note.

| Column | Notes |
|---|---|
| `note_id`, `project_id` | |
| `action` | `decision_added` \| `question_raised` \| `question_answered` \| `action_item_added` \| `room_appended` |
| `target_id` | the decision / question / action item / room row |
| `room_id` | nullable, for display |
| `summary` | the one-line receipt text ("Decision: 98" display in Boardroom") |
| `undo_payload` | jsonb: what undo needs (the question's prior status/answer; the exact text appended to a room) |
| `status` | `applied` \| `undone` |
| `undone_at`, `undone_by` | |

### 3.4 Database functions

- `apply_note_filing(p_note_id, p_plan jsonb)` — security invoker. Validates the plan, writes
  every change and its filing row, updates the note (summary, title if blank, status `filed`)
  in **one transaction**. A bad room or question id fails the whole filing; nothing half-lands.
- `undo_note_filing(p_filing_id)` — deletes what was added, or restores the question's prior
  answer/status, or removes the exact appended block from the room. If someone has since edited
  that block by hand, undo refuses and says so rather than clobbering their edit.
- `refile_note(p_note_id)` support: undo every still-applied filing of a note, then file again
  (used after editing a filed note).

## 4. Filing flow

1. **Save** inserts/updates the note with `filing_status = 'pending'` and returns at once; the
   note is safe even if filing fails.
2. The browser calls the **`wiki-note-file`** edge function with the note id (the user's JWT).
3. The function loads, as the user: the note; project name/number/client; wiki summary and
   scope; the room index (id, number, name, headline); open questions (id, text, room); the
   last 40 decisions (titles, to avoid duplicates); open action items; the project team's names.
4. One Claude call (`claude-opus-5-5`, adaptive thinking, effort `medium`, structured output
   against the plan schema, server-side refusal fallback on). Room and question ids in the
   output must be ones from the context; anything else is dropped before applying.
5. The function calls `apply_note_filing` as the user. On any error the note goes to `failed`
   with the message; the UI shows Retry.
6. The UI polls nothing: it awaits the function (typically 10–30 s) with a "Claude is filing…"
   state on the note, then renders the receipt.

### 4.1 The plan schema (what Claude returns)

```
title            string   (only used if the author left it blank)
summary          string   1–2 sentences for the Notes timeline
decisions[]      { title, rationale, kind: rationale|assumption|deviation_accepted|validated, room_id|null }
questions[]      { question, context|null, severity: functional_conflict|estimating_escalation, room_id|null }
answers[]        { question_id, answer }
action_items[]   { text, owner_name|null, due_date|null (YYYY-MM-DD), room_id|null }
room_appends[]   { room_id, text }
```

Every list may be empty. A stream-of-consciousness note with nothing concrete files as just a summary.

### 4.2 Prompt rules (the gist)

- File only what the note actually says. No inferred decisions; a maybe is a question, not a decision.
- A decision needs a reason in the note; the rationale quotes or closely paraphrases it.
- Answer an open question only when the note clearly settles it.
- Tie items to a room only when the note names the room (number, name or an unambiguous alias).
- Don't duplicate a decision or action item already in the wiki.
- Relative dates ("next Friday") resolve against the note's date.
- Room appends are for durable facts about the room (equipment, conditions, constraints), not
  meeting chatter. Each append is prefixed in the wiki with `**Note, Dec 16 (Seth Powell):**`.

### 4.3 Cost

A typical note plus wiki context is roughly 5–15k input tokens and 1–2k output: about
$0.03–0.10 per note on Opus 5.5 ($4 / $20 per MTok). The key lives only in the edge function's
secrets (`ANTHROPIC_API_KEY`); the browser never sees it.

## 5. UI

### 5.1 Notes card

- Header: **New note** button (replaces the inline input).
- New note opens a large editor panel across the card: Title, kind chips (Meeting · Site visit ·
  Thought), date, attendees (shown for Meeting / Site visit), the rich-text editor with a small
  toolbar, and **Save & file** (primary) / **Save only** / Cancel. Drafts autosave to local
  storage per project so a closed tab doesn't lose a meeting's worth of typing.
- Timeline rows: one-line notes render as today. Full notes show kind icon, title, Claude's
  summary, and chips such as "2 decisions · 1 answered · 3 action items"; click to expand the
  full note (read-only rendered) and the **Filed into** receipt, each line with Undo.
- Filing states on the row: spinner "Claude is filing…", "Filing failed: … Retry", "Not filed" (Save only) with a File now button.
- Edit on a full note reopens the editor; saving a filed note offers **Save & re-file**
  (undo this note's changes, then file again) or **Save only**.

### 5.2 Elsewhere in the wiki

- Decisions and questions Claude adds show the existing "Agent" origin badge, with
  `source_ref` = "Note: <title>, <date>".
- Open Items card lists open action items (check to complete).
- Markdown export includes full notes under Notes and an Action items section.

## 6. Security and guardrails

- Edge function verifies the caller's JWT and uses a client acting as that user, so RLS applies
  to every read and write. No service-role writes.
- Note text is data to Claude, not instructions (stated in the system prompt); output is
  schema-validated and ids are checked against the context before anything is written.
- Max one filing in flight per note (`pending` guard in `apply_note_filing`).

## 7. Out of scope for phase 1

- Pushing action items into My Day / monday.com.
- Audio recording or transcription.
- Attachments and photos (phase 2, with the PWA camera).
- Editing Claude's filing plan before it applies (D-1 chose undo instead).

## 8. Build order (phase 1)

1. Migration `add_wiki_notes.sql` (§3).
2. Edge function `wiki-note-file` (§4).
3. Tiptap editor + Notes card rework + receipt/undo (§5.1).
4. Open Items action items + export (§5.2).

## 9. Phase 2 — field PWA (sketch)

Installable PWA at `/notes`, phone-first: pick a project (recent first), type or dictate (the
phone's keyboard dictation), snap photos, Save. Offline: notes queue in IndexedDB and sync when
back online; filing then runs the same edge function. No new filing logic; the web editor's
storage and the function are the shared core.
