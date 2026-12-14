# Salesforce Intake → Project Tools → Auto-Triage
## Instrata Project Tools — Feature Specification

**Version:** 0.1 (draft for review)
**Status:** Planning. No code written. Decisions in §8 are open.
**Date:** 2026-12-14
**Module:** Pre-Sales intake
**Depends on:** Salesforce ↔ monday sync engine (`sync-engine/`), Project Files (`04-project-files.md`, `sharepoint-project-files`), Lead Finder triage runner (`leadfinder-worker/leadfinder/triage.py`, DECISIONS D-20), company Fly account (see the accounts migration)

---

## 1. Goal

A project should exist in Project Tools the moment its opportunity arrives from Salesforce, before anyone opens it. When the salesperson has attached files in Salesforce:

1. Project Tools copies them into the project's SharePoint folder.
2. The av-triage skill runs in the background.

The first time an engineer, Hope or leadership opens the project, it should already have:

- its folder structure,
- its files, filed,
- a triage report waiting.

Today the sync engine creates the item on the monday **Pre-Qualification** (or **Triage**) board. A Project Tools project appears only later, from the Pre-Sales board's `monday-webhook`. This spec reverses that order. Project Tools becomes the first place a project exists, and monday is still created and synced as it is now.

### Non-goals

- Changing who moves items between monday boards or statuses. People still do that (sync decision 28 holds; the engine never changes monday status from Salesforce).
- Writing anything back to Salesforce files.
- Running the bid pipeline (`avss-bid-pipeline`). Triage is Stage 0 only.
- BuildingConnected / SAM documents. Lead Finder keeps its own document flow; this spec only shares its triage runner.

---

## 2. What already exists

| Piece | Where | What we reuse |
|---|---|---|
| Opportunity trigger | `sync-engine/src/ingress/routes.ts` (`POST /webhooks/salesforce`, from a Salesforce Flow) + hourly sweep (`sweepQueries`) | The moment a project "shows up", plus a backstop sweep. Persist-then-process inbox. |
| Salesforce API access | `sync-engine/src/salesforce/client.ts` | OAuth client credentials (connected app, run-as integration user), SOQL and REST. |
| Intake creation rules | Sync decisions 9, 15–19 (R1–R7, EC1–EC2) | Where and when an opportunity becomes a monday item: Pre-Qual (Lead / Qualified Opportunity) or Triage (Engineering+). |
| Project ID | `generate_project_code()` → `INST-YYYY-NNNN`, `projects.project_code` UNIQUE | Stable identity across boards and phases. |
| SharePoint project folders | `supabase/functions/sharepoint-project-files` | Folders are created lazily and named `{number} - {name}`, falling back to `project_code` when the number is empty (index.ts:265). The function uploads files, keeps the `project_files` index, and reconciles it (`sync`). Folders are tracked by Graph item id, so a rename is safe. |
| Unattended triage | `leadfinder-worker/leadfinder/triage.py` (D-20) | Runs the av-triage skill on Claude Managed Agents. Sandbox with no network, dollar cap per run, resumable by session id. Parses the rating and size tier, and writes `triage-report.md` (with -vN versioning) plus the standard output tree. |
| Project wiki | `project_wiki`, `wiki_*` tables, MCP `wikiTools.ts` | A home for triage output inside Project Tools. |
| Hope's Queue | sync engine `task` table → monday Hope's Queue | Already has a **Triage** task type. Use it to announce a finished triage or a failed one. |

---

## 3. Findings

### 3.1 Salesforce files (checked read-only against production, 2026-12-14)

AV opportunities created in the last 180 days:

| Measure | Value |
|---|---|
| AV opportunities | 275 |
| With at least one file | **85 (31%)**, about 14 a month |
| Files | 243 |
| Files per opportunity | median 2, max 16 |
| Size per opportunity | median 2.5 MB, p90 ~90 MB, max 403 MB |
| Largest single file | 370 MB (6 files over 100 MB, mostly zips) |
| Total | 2.37 GB (about 5 GB a year) |
| Types | 137 pdf, 30 jpg + 9 jpeg, 22 msg (Outlook emails), 18 docx, 17 xlsx, 6 zip, 3 dwg, 1 png |
| Uploaders | 17 people; the top 5 added 68% of the files |
| AV opportunities with more than one AV line item | **0**. One opportunity is one monday item is one project in practice (`sf_link` is keyed per line item, so the model still allows more). |

**Retrieval path.** It's the standard REST API, and the sync engine's connected app can already call it:

1. `SELECT ContentDocumentId, ContentDocument.Title, ContentDocument.FileExtension, ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate, ContentDocument.CreatedBy.Name FROM ContentDocumentLink WHERE LinkedEntityId IN (…opportunity ids…)`
   - ContentDocumentLink must be filtered by `LinkedEntityId` or `ContentDocumentId`.
   - A semi-join on Opportunity works, as shown in the query above.
2. `GET /services/data/v66.0/sobjects/ContentVersion/{versionId}/VersionData` streams the bytes.

**Attaching a file does not change the Opportunity's `SystemModstamp`.** So the existing Flow webhook won't fire for it. New files have to be found by polling (§5.2).

Not every attachment is a bid document. Some are emails, site photos and spreadsheets (possibly our own estimate exports). Triage copes with that: a package of photos and emails simply rates RED.

### 3.2 Triage cost

Lead Finder's local test runs of the same skill cost **$0.46–$2.01** each (`_leadfinder.json` `cost_usd`). At about 14 projects with files a month, plus re-runs for addenda, expect roughly **$15–40 a month** in API cost. The per-run cap stays at $10 (`TRIAGE_BUDGET_USD`).

---

## 4. Target flow

```
Salesforce Flow / hourly sweep
        │  opportunity id
        ▼
sync engine (existing)
  ├─ creates monday intake item (R1/R2, unchanged)
  ├─ NEW: upserts the Project Tools project (Phase 1)
  └─ NEW: polls the opportunity's files; enqueues intake_job 'sf_files' (Phase 2)
        │
        ▼
pipeline worker (Lead Finder worker, extended; company Fly, 2 GB + 20 GB volume)
  ├─ 'sf_files': stream SF → local disk → SharePoint upload session → project_files row
  │              then enqueue 'triage' after a quiet period
  ├─ 'triage':   reuse triage.py → report to SharePoint Wiki/ + project_triage_run row
  │              (+ Phase 4: file manifest → move files into category folders)
  └─ outcome → Hope's Queue task (Triage ready / Triage failed)
        │
        ▼
Project Tools UI: Pre-Qualification projects (restricted), Files tab, Triage card
```

**Why one worker does both the transfer and the triage.** The worker already holds a local copy of the files after the transfer. It can feed that copy straight into the triage session with no second download, and only one process needs Graph and Anthropic credentials. The sync engine stays thin: it detects files and enqueues jobs, and never moves bytes. Supabase edge functions are ruled out for the transfer because of their memory and wall-clock limits against 370 MB files.

---

## 5. Phases

Each phase ships on its own and is useful without the next one.

### Phase 1: Project at intake

**Behavior**

- When the engine creates (or links) an intake item for an opportunity, it also upserts a `projects` row.
  - The key is `sf_opportunity_id`.
  - If the row is new, the engine gets a `project_code` from `generate_project_code()`.
  - The engine writes the code to the monday item's Project ID column. The intake boards are copies of Pre-Sales with the same column ids; to verify, see §10.
- Fields that come from Salesforce:
  - `name`
  - `client` (Account name)
  - `business_unit`
  - rep (`Sales_Rep__r.Name`)
  - due date (`Estimate_Due_Date_Time__c`)
  - stage
- `number` stays empty in Pre-Qualification and is set at Engineering (decision D-3).
- Phase:
  - New value `Pre-Qualification`, for items on the Pre-Qual or Triage boards.
  - When the engine moves the item to the Pre-Sales Summary (R7, or R5 / early loss), phase becomes `Pre-Sales`.
  - `monday-webhook` keeps handling Post-Sales as it does now.
- **No duplicate projects.** `move_item_to_board` keeps the monday item id. So `monday_presales_item_id` is set to the intake item id when the project is created. `monday-webhook`'s Pre-Sales `create_pulse` / status handlers then find the existing row and don't create a second one. They should also match on the Project ID column before generating a new code.
- Salesforce edits to the name, rep or due date keep flowing to the project the same way they flow to monday today. Salesforce wins for these intake fields until the project reaches Pre-Sales. From then on, current behavior applies.

**Data changes** (migration, run by hand like every other)

- `projects.sf_opportunity_id text unique`, `projects.sf_stage text`, `projects.estimate_due_at timestamptz`, `projects.sales_rep text`. The last two may already map to existing fields; check during the build.
- Widen the `projects.phase` CHECK to `('Pre-Qualification','Pre-Sales','Post-Sales')`.
- A SECURITY DEFINER RPC `intake_upsert_project(...)` that the `sync_engine` role may execute. Today the engine has read-only access to `projects`; this keeps it that way, apart from one narrow, audited write path. The RPC writes `event_log`.
- Visibility (decision D-1): a helper `can_view_project(project_id)`.
  - It returns false for `Pre-Qualification` projects unless the user is an admin, an ops coordinator, or on a new `profiles.can_view_intake` flag (leadership).
  - Apply it to the `projects` SELECT policy and to the child tables that would leak intake work: `project_files`, `project_wiki`, `wiki_*`, and the new tables below.

**UI**

- Sidebar group "Pre-Qualification", shown only to those who can see it.
- Project header shows the Salesforce stage, the rep, the estimate due date, and a link to the opportunity.

**Backfill.** A one-shot engine command creates projects for the open items already on Pre-Qual and Triage, using `sf_link`.

**Done when**

- A new AV opportunity in Lead stage produces a Pre-Qual monday item and a Project Tools project with the same `INST-` code.
- An engineer can't see that project.
- R3 → R7 carries the same project row through to Pre-Sales with no duplicate.

### Phase 2: Salesforce files into SharePoint

**Detection** (sync engine)

- On every processed opportunity event, and on the hourly sweep, query ContentDocumentLink for tracked opportunities.
  - Tracked means a project with phase Pre-Qualification or Pre-Sales, not closed, active in the last N days.
  - Query in batches of opportunity ids.
- Compare the results with `project_sf_files`. Each new `ContentVersion` id becomes a pending row, plus one `intake_job` of kind `sf_files` per project (deduplicated while a job is pending).

**Transfer** (pipeline worker, job `sf_files`)

1. Stream `VersionData` to the volume: `/data/intake/<project_code>/sf/<ContentDocumentId>/<filename>`.
2. `ensureProjectFolder`, with category **Bid Documents** (decision D-4) → upload to SharePoint.
   - Use a Graph **upload session** for anything over 4 MB, in chunks of about 10 MB. The edge function's current single PUT caps at 250 MB, so the worker can't reuse it for large files.
   - Use `conflictBehavior=rename`.
3. Insert a `project_files` row with `source = 'salesforce'` (new CHECK value) and `category = 'bid_documents'` (new category), then link it from `project_sf_files.project_file_id`.
4. Mark the row `copied`. On error, retry with backoff 3 times, then mark it `failed` and raise a Hope's Queue **Sync Problem** task.
5. A new **version** of an existing Salesforce file is copied as a new file. The old one is kept, and the triage re-runs.

**Folder naming**

- While `number` is empty, the folder is `{project_code} - {name}`. This fallback already exists.
- When `number` is set (D-3), a new `renameProjectFolder` op renames it to `{number} - {name}`. Graph PATCH `name` keeps the item id, so nothing in the index breaks.

**Folder creation rule (D-5).** Create the SharePoint folder only when the first file arrives, or when the project reaches Engineering, whichever comes first. That's about 46 AV opportunities a month, and many are never bid; this keeps SharePoint free of empty folders for them.

**New table `project_sf_files`**

| Column | Notes |
|---|---|
| `id` | uuid PK |
| `project_id` | → projects, cascade |
| `sf_content_document_id`, `sf_content_version_id` | UNIQUE (`project_id`, `sf_content_version_id`) |
| `filename`, `extension`, `size_bytes` | From Salesforce |
| `sf_created_by`, `sf_created_at` | Who attached it and when |
| `status` | `pending` / `copied` / `skipped` / `failed` |
| `error`, `attempts` | |
| `project_file_id` | → project_files, set when copied |

**New table `intake_job`**

- Columns: `kind` (`sf_files` / `triage`), `project_id`, `status`, `not_before`, `attempts`, `lease_until`, `payload`, `result`.
- Same claim pattern as `lf_job`: `FOR UPDATE SKIP LOCKED`.
- Writable by `sync_engine` (insert) and by the worker; readable by sync viewers.

**Done when**

- A file attached to a Pre-Qual opportunity shows up on the project's Files tab under Bid Documents within about 1 hour (sweep cadence) and in SharePoint.
- A 370 MB zip transfers.
- Re-sweeps never duplicate files.

### Phase 3: Automatic triage

**Trigger.** A `triage` job runs when all of these hold:

- the project has at least 1 `copied` file,
- no file has been copied in the last **45 minutes** (quiet period, setting `intake_triage_quiet_minutes`), because reps attach in batches,
- either there's no completed triage yet, or files have been copied since the last one,
- the project is in an allowed stage (D-6),
- this month's spend is under the monthly cap (setting `intake_triage_monthly_cap_usd`).

**Run** (reuses `triage.py`)

- Generalize the runner from "lead" to "subject" so it accepts a project:
  - **Input:** the local copies under `/data/intake/<project_code>/`, plus any other files already indexed in the project's input categories, downloaded via Graph. Zips are unpacked the same way `documents.py` does it.
  - **Facts:** passed in the request, as Lead Finder does: Salesforce due date, rep, business unit, account, and stage. The request states that the files came from Salesforce attachments and may be a partial package.
  - **Agent, skill and sandbox:** unchanged. Same agent and skill version, no network, $10 cap per run, polled and resumable.
- System prompt addition: "These documents were attached in Salesforce by a salesperson and may not be the full bid package; say so in RISKS AND NOTES if key documents (drawings, specs, schedule) look missing."

**Output**

- Upload `triage-report.md` (then `-v2`, …) to the project's SharePoint `Wiki/` folder and index it in `project_files` (category per D-4, `source = 'generated'`, `doc_type = 'triage_report'`).
- **New table `project_triage_run`** records the rating, size tier, bid due, RFI due, summary, cost, Managed Agents session id, report file id, input file count, version and status.
- Show a **Triage card** on the project overview: the rating badge, the key dates, the summary, and buttons to open the full report and to re-run.
- Set `project_wiki.summary` from the triage summary, but only if the wiki is empty. The wiki `origin` becomes `agent`.
- Raise a Hope's Queue **Triage** task, "Triage ready: GREEN/YELLOW/RED", that links to the project. Hope's Bid/No-Bid step (R4) is where it gets read.

**Failure.** Retry once. If it still fails (budget reached, sandbox error), the card shows the failure and Hope gets a Triage task "Triage failed: run by hand".

**Done when**

- Attaching a spec book and drawings to a Lead opportunity yields, with no human action, a project with the files under Bid Documents and a triage report in `Wiki/`.
- The Triage card shows the rating.
- Hope's Queue has the task.
- Adding an addendum later produces `triage-report-v2.md`.

### Phase 4: Auto-organizing files

The av-triage skill never moves input files, by design, and that stays true. Organizing is a separate step done by the host from a manifest:

- Extend the triage system prompt (not the skill) to write a second output, `/mnt/session/outputs/file-manifest.json`. It holds one entry per input file: `{path, category, confidence, reason}`. The categories come from the agreed folder standard (D-4).
- The worker moves each SharePoint file whose confidence is ≥ 0.8 into its category folder, using Graph PATCH `parentReference`, and updates `project_files.category`. Anything below that threshold stays in Bid Documents. Zips stay whole; their unpacked contents are not uploaded.
- Moves are logged, and an "Undo organize" action restores the original locations.

**Done when:** on 5 real packages, at least 90% of the files land in the folder a person would have picked, and nothing is lost.

---

## 6. Components touched

| Component | Phase | Change |
|---|---|---|
| `supabase/migrations/` | 1–3 | Project columns and phase CHECK, `can_view_project` + policies, `intake_upsert_project` RPC, `project_sf_files`, `intake_job`, `project_triage_run`, new `project_files` source and category values, settings rows |
| `sync-engine/` | 1, 2 | Project upsert on intake create/link, Project ID write on intake boards, phase moves, file polling + job enqueue, backfill command |
| `supabase/functions/monday-webhook` | 1 | Match existing rows by `monday_presales_item_id` / Project ID before creating |
| `supabase/functions/sharepoint-project-files` | 2 | `renameProjectFolder` op; Bid Documents (+ Wiki) categories |
| `leadfinder-worker/` (pipeline worker) | 2–4 | `intake_job` runner, Salesforce file download, Graph upload sessions, triage runner generalized from lead to project, manifest + moves |
| `app/` | 1, 3 | Pre-Qualification sidebar group, Salesforce header fields, Triage card |
| `mcp-server/` | 3 | Expose the triage run on `get_project`, respecting the visibility rule |

Fly: the worker moves from 256 MB with no volume to the planned **2 GB machine + 20 GB volume** (company account budget, about $40 a month). New worker secrets:

- the Salesforce connected-app credentials (the same app as the sync engine),
- the Graph app credentials (the same app registration as the edge functions),
- `ANTHROPIC_API_KEY`.

---

## 7. Volume and cost

| Item | Estimate |
|---|---|
| New intake projects | ~46 a month |
| Projects with Salesforce files | ~14 a month |
| SharePoint storage added | ~5 GB a year |
| Triage API cost | ~$15–40 a month (runs $0.46–$2.01 seen; $10 cap per run) |
| Fly | Within the planned ~$40 a month company budget |
| Salesforce API calls | A few hundred a day at most; negligible against org limits |

---

## 8. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| D-1 | Who can see Pre-Qualification projects in Project Tools? Engineers were removed from the intake boards (sync decision 19) because they picked up work before triage. | Admins, ops coordinators (Hope) and a leadership flag only. Engineers see the project once it reaches Pre-Sales. **Confirm with Lee.** |
| D-2 | Does the project appear for every AV opportunity, or only Qualified+? | Every AV opportunity the engine creates on monday (R1/R2), so Project Tools and monday stay one-to-one. |
| D-3 | Where does the job number come from at Engineering? Is it Salesforce's quote number (`Estimate_Number__c`, assigned at Engineering) or something else? | If it's the quote number, the engine fills `projects.number` from it and the folder is renamed. Confirm with Seth. |
| D-4 | One folder standard. The Files tab uses Contracts / Drawings / Submittals / Meeting Notes / Photos / Closeout / General; the triage tree uses Wiki/Rooms, Specifications/Sections, Drawings/External + Internal, Estimate, Scope of Work, RFI Log, Proposal, Submittals, As-Builts. | Merge into one tree used by both: add Bid Documents, Specifications, Wiki, Estimate, Proposal, RFI Log to the Files tab categories, and map the triage tree onto them. Draft the merged list before Phase 2. |
| D-5 | When to create the SharePoint folder. | On the first file, or on reaching Engineering. |
| D-6 | Which stages trigger triage? | Any intake stage, once files exist. Cost is small, and the point is to have the report ready before Bid/No-Bid. Never after Closed Lost / Declined. |
| D-7 | What happens to the project and folder for Lost / Declined / Canceled while still in intake? | Keep both, with status Lost / Declined (same as monday R5). No deletes. |
| D-8 | Does the triage report also go to the monday item (an update or a file)? | No at first: a Hope's Queue task links to Project Tools. Revisit after Phase 3. |

---

## 9. Risks

- **Partial packages.** Salesforce attachments are often not the whole bid set, so triage may rate RED or YELLOW for missing documents rather than real scope problems. The report says the files came from Salesforce. Files dropped into the SharePoint folder later trigger a re-run (Phase 3 counts any new input-category file, not only Salesforce ones; confirm during the build).
- **Prompt injection in bid documents.** The sandbox has no network and no credentials, so injected instructions have nowhere to go. The report is rendered as untrusted markdown (no raw HTML) in the app.
- **Leaking intake work to engineers.** Many child tables are open-read today (`open_project_view_access.sql`). If any one of them is missed, the restriction in D-1 fails, so Phase 1 needs an RLS test that lists each table.
- **Duplicate projects** during the cut-over between `monday-webhook` and the engine. The backfill and matching on Project ID cover this; run a duplicate check SQL daily for the first two weeks, the same way as the sync rollout.
- **Large files.** Covered by streaming to disk and chunked uploads. Set a hard 2 GB per-file cap; above it, mark the file `skipped` and raise a Hope task.
- **Sensitive files.** Some attachments may be contracts or pricing. The SharePoint ProjectFiles site is company-browsable (spec 04, principle 4). Decide whether to skip certain names or types (for example `*margin*`, our own estimate exports); this could be a D-9.

---

## 10. Verify before building

1. **Integration user access.** Can the sync engine's run-as user read ContentDocumentLink and VersionData on every AV opportunity? Files follow the record's sharing, and the check above ran as Seth.
2. Do the prod Pre-Qualification and Triage boards have the Pre-Sales Project ID column (same id)?
3. **Today's behavior.** Does an intake item moved to Pre-Sales get a `projects` row and an INST code now? `monday-webhook` handles `create_pulse` and status changes only, not board moves. If moved items only get a row on their first status change, Phase 1 also fixes an existing gap.
4. Can the Graph app registration write to the ProjectFiles site with upload sessions? It already uses simple PUT there, so this is likely.
5. Managed Agents Files API per-file size limit versus our largest unpacked files.
6. Is a Salesforce Flow on ContentVersion insert possible (faster than the hourly sweep)? It's optional; the sweep is enough for v1.

---

## 11. Rough effort

| Phase | Size | Mostly |
|---|---|---|
| 1 Project at intake | Medium | Engine and webhook changes; the RLS visibility work is the largest part |
| 2 Files → SharePoint | Medium | New worker job, chunked uploads, polling |
| 3 Auto-triage | Small–Medium | Generalizing existing `triage.py`; Triage card |
| 4 Auto-organize | Medium | New, needs tuning on real packages |
