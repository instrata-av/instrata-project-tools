# Submittal Packages: Revisions, Change Orders and Highlighting
## Instrata Project Tools — Feature Plan

**Version:** 0.4 (Phases E and G re-planned, Dec 28 2026)
**Status:** Phases A–D live (PR #12, Dec 23). Phase E and G planned in §10; Phase F dropped.
**Branch:** `feature/submittal-builder` (A–D, merged); `feature/submittal-builder-eg` (E, G)
**Module:** Post-Sales / Submittal Builder
**Depends on:** D-Tools sync (`dtools-project-lookup`), Change Orders (`change_orders`, `change_order_items`), Cutsheet Repository

---

## 1. Summary

Today a project can have any number of independent submittal documents. This plan replaces that with **one submittal package per project, tracked as revisions** (Rev 0, Rev 1, …). Each revision has a status. Once a revision is submitted it is frozen, and changes go into the next revision.

**Rev 0 is the base bid package.** While it's an unsubmitted Draft and the project has no change orders, it simply follows the D-Tools BoM; pre-sales churn needs no revisions. Rev 0 stops following the BoM in two cases: when it's submitted, or when change orders show up in a D-Tools sync. From then on, change orders are handled by status.

The package also watches the D-Tools quote. When change orders arrive, the submittal landing page shows what has changed since the last package went out:

- **Pending** changes are not contracted. They're kept separate and never mixed into the package. Their cutsheets can still go to the client as a watermarked **"Pending — Not Contracted"** packet, so a rushed CO doesn't wait on D-Tools approval.
- **Approved External** changes always require a new revision.
- **Approved Internal** changes stay hidden until someone chooses **Include in package**.

If a project's first package is built after change orders were already approved, those COs go straight into Rev 0, with their lines flagged. There's no forced base-bid, CO1, CO2 sequence.

Each new revision shows exactly what changed. The printed BoM flags every line a change order touched, with the CO number.

Cutsheet highlighting moves out of the repository files and into the submittal itself. The repository keeps clean manufacturer sheets only. That makes shared family sheets possible, like one Samsung QB sheet for the 43", 55", 65" and 75", without the repository drifting.

---

## 2. Facts this plan is built on (from the current code)

| Fact | Why it matters |
|---|---|
| Connecting D-Tools copies the whole BoM into Project Tools (`project_bom_items`). The submittal page reads that local copy, which is why "Pull BoM" is instant and the exclusions show before you click it. | Rev 0 can be built the moment the tool opens. No D-Tools call is needed. |
| Every D-Tools sync **deletes and re-inserts** the BoM, so BoM row IDs change on every sync. | Submittal lines must never point at BoM rows by ID. They are snapshots, matched to the BoM by manufacturer + model (+ owner-furnished, + room). This is what populate already does. |
| Every sync also **deletes and re-inserts** `change_orders` and their items, so CO row IDs change too. The stable identity is the **CO number** (`AVCO-3`, `AVCOI-2`). | Everything in the submittal that refers to a CO stores the CO number, not its row ID. |
| An **approved** CO is merged into the D-Tools project, so its effect shows up in the BoM after a re-sync. BoM rows do **not** record which CO they came from. | "What did AVCO-3 add?" comes from matching the BoM change against `change_order_items` (Added / Removed lines with manufacturer, model, qty, room). |
| A **pending** CO's lines exist only in `change_order_items`, never in the BoM. | Pending work is built from CO lines, kept apart from the package. |
| An approved CO can be in D-Tools but not yet merged into the synced quote ("Awaiting DTools Republish"; the Project Quote already detects this). | The landing page must say so, rather than silently show nothing changed. |
| Internal vs External is already synced: `change_orders.category`. Numbering follows it (`AVCOI-n` = Internal, `AVCO-n` = External). | It drives whether a new revision is required. |
| Repository audit (Dec 18): 608 files — 492 clean, 111 with live highlight markups (strippable), 5 unreadable. Bluebeam doesn't stamp the file, so flattened markups can't be detected automatically. | Cleanup is a one-time scripted pass, not an ongoing project. |

---

## 3. The flow, start to end

### 3.1 Opening the tool

The Submittals tab opens a **package landing page** instead of a list of documents.

- **D-Tools already connected:** the landing page shows the revision list. On first open, Rev 0 is created automatically as a Draft:
  - every BoM line, with labor and house manufacturers already in Excluded items;
  - repository cutsheets attached;
  - automatic highlights placed (§6.4).

  Opening Rev 0 shows the full product list ready to review, much like today. If the project already has change orders at this point, see §3.6.

  The first open is the only trigger. Nothing is created when the project reaches "confirmed to win" in Salesforce or Monday.
- **Not connected:** the landing page shows **Connect D-Tools project**. This is the same connect used on the BoM page (`DToolsImportPicker` → `linkDToolsAndSyncBoM`). It links D-Tools for the **whole project** (Project Quote, BoM and change orders), not just submittals. When the sync finishes, Rev 0 is scaffolded as above.

### 3.2 Revision lifecycle

```
Draft ──Submit──▶ Submitted ──client response──▶ Approved
  ▲                    │                           │
  │                    └──▶ Revise & Resubmit       │
  │                                │                │
  └──────────── Revise (creates Rev N+1 Draft) ◀────┘
```

- **Only one Draft at a time.** Any revision can be the source of the next one.
- **A Draft Rev 0 with no change orders follows the BoM.** Each D-Tools sync updates it, matching lines by manufacturer + model + owner-furnished:
  - new BoM lines are added (with repository cutsheets and auto-highlights);
  - quantity and room changes are applied;
  - lines gone from the BoM drop out, with a one-line notice on the landing page.

  Your own work on lines that remain is kept: cutsheets, highlights, notes, RFIs, removed items and custom order. No revision is created, because nothing has gone to the client yet. Pre-sales churn is expected and needs no tracking.
- **Rev 0 stops following the BoM** when it's submitted, or when the first change order appears in a sync. From then on Rev 0 is the base bid package, and every change is handled through §3.3.
- **Submit freezes the revision.** These become read-only: lines, cutsheets, highlights, notes, order and Excluded items. The PDF for that revision is saved as sent, so "what did we send on Dec 3?" always has an exact answer.
- **The client's response stays editable on a frozen revision:** per-item Approve / Revise and the package status (Approved / Revise & Resubmit).
- **Revise copies the revision into a new Draft:** lines, cutsheet links, highlights, notes, Excluded items, removed items and custom order. Items the client marked *Revise* are flagged at the top of the new Draft.
- **RFIs follow the line.** An RFI raised on a line keeps pointing at that product in the newest revision, the same way it follows a repopulate today.

### 3.3 Changes since the last package

The landing page has a **Changes since Rev N** section. It compares the current D-Tools BoM to the latest submitted revision and explains each difference. Changes are grouped by CO; anything that doesn't match a CO is grouped as "no change order".

| Group | Meaning | What you can do |
|---|---|---|
| **Pending — not contracted** | CO is Pending in D-Tools. | Prepare cutsheets for its lines in a separate workspace, and send the client a watermarked pending packet if the CO is rushed (§3.4). Nothing enters the package. |
| **Approved — External** | CO approved, client-facing. | **Requires a new revision.** The landing page shows "Approved changes need review", and the package can't be marked current until they're in a revision. |
| **Approved — Internal** | CO approved, internal only. | Listed here with an **Include in package** toggle, off by default. While off, its lines stay **hidden from the builder and the PDF**, and no revision is required. Turning it on makes it behave like an External CO. |
| **No submittal impact** | Approved or pending CO with no product lines (labor only, fees). | Listed with a "No submittal impact" label for completeness. Nothing to review, and nothing prints. |
| **Approved but not in the synced quote** | CO approved, but D-Tools hasn't republished, so its lines aren't in the BoM yet. | Warning: "Republish in D-Tools and re-sync." The same remedy the Project Quote shows. |
| **Changed with no change order** | BoM differences no CO explains. | Depends on the project's phase (below). |
| **Rejected** | CO rejected. | Hidden by default. Any work prepared for it in the pending workspace is discarded after a confirm. |

#### Changes with no change order

- **Pre-sales project, Rev 0 still a Draft with no COs:** no group at all. The Draft just follows the BoM (§3.2).
- **Pre-sales project, after Rev 0 is submitted:** listed under "Changed with no change order", and you can pull them into the next revision like any other change. This is normal while the quote is still moving.
- **Post-sales project:** listed with a warning, **"Changed in D-Tools without a change order"**. On a contracted project every change should arrive as a CO, so this usually means an edit went around the CO process and someone should check it. You can still pull the change into the next revision once it's understood.

The phase comes from the project's existing Pre-Sales / Post-Sales flag.

**Built (Phase D, Dec 23):** the landing page shows **Changes since Rev N** below the revision list (`utils/submittalChanges.ts`, `PackageChanges`). Read-only; nothing in it changes the package.
- **Compared against** the newest submitted revision. If nothing has been submitted, it compares against the Draft ("D-Tools changes not in Rev N (draft)"); a Draft Rev 0 that still follows the BoM with no COs shows no section.
- **Counted lines:** BoM products only (labor and house manufacturers left out, as in populate). A line the user removed from the revision still counts as in it, since removing it was a package decision. Lines added by hand that the BoM never had are left out.
- **Matching** is by manufacturer + model (owner-furnished copies share the key, since CO lines don't say which copy). Approved COs are taken in number order. Each is credited only with as much as the BoM actually moved (qty split); a CO whose effect isn't in the difference shows as **Already in Rev N**. Whatever no CO explains lands in the no-CO group, as Added, Removed, `Qty 4 → 6` or Rooms changed.
- **Not built yet:** the `included_co_numbers` column (the match works out which COs a revision already holds instead), flags for ambiguous room placement (Phase E places lines), and hiding Internal CO lines from the builder and PDF (Phase E, when CO lines first enter a revision).
- **Include in package** for approved Internal COs is stored in `submittal_co_settings` (project + CO number; migration `add_submittal_co_settings.sql`).
- A CO with no published line detail shows "Lines not published from D-Tools yet". That's different from "No submittal impact", which means labor or fees only.

**Changed Dec 23: any change order can go into the package ahead of time.** The earlier rule kept pending COs out of the package entirely. Projects like Rutgers need pending External COs in the package before D-Tools approval, so **Include in package** is now on every CO with product lines: pending or approved, Internal or External. Decided:
- **Ticking puts the CO's lines into the open Draft right away** (starting the next revision if every revision is submitted). Unticking takes exactly those changes back out.
- **Added lines** raise the matching line's quantity and room counts, or come in as a new line (repository cutsheets attached as usual).
- **Removed lines** lower the quantity and room counts; if nothing is left, the line moves to Excluded items as "Removed by AVCO-2", easy to restore.
- **Tags:** the line shows `Added · AVCO-1 · Pending` (or `+2 · AVCO-3`) in the builder and prints `Added - AVCO-1 - Pending (not contracted)` under it in the PDF's BoM by Room. The tag drops "Pending" once D-Tools approves the CO; a rejected CO's lines show a warning and can be unticked.
- Each line records what each CO did to it in `submittal_items.co_marks` (migration `add_submittal_item_co_marks.sql`, frozen with the revision like other content). Change detection uses the marks: lines from a CO that isn't in the BoM yet don't count as "changed without a CO", and an approved CO already in the Draft doesn't need review.
- Matching is by manufacturer + model; the Instrata-supplied line is used before an owner-furnished copy. A CO line removing something the Draft doesn't have is skipped with a note.
- The pending workspace and watermarked pending packet (§3.4, Phase F) are still possible but no longer the only way to get pending work to the client.

#### Building the next revision from approved changes

**Review changes** opens a side-by-side review, then builds the next revision:

- **Added lines** come in with their cutsheet, highlights and notes. If the lines were prepared while pending, that prep comes too. They're tagged `Added · AVCO-3`.
- **Removed lines** are marked `Removed · AVCO-3`, not deleted. They print once, struck through, in the revision that removes them. After that they drop off.
- **Quantity / room changes** are tagged `Qty 4 → 6 · AVCO-3` on the line.
- **Everything unchanged** is copied over as-is.

If the current revision is still a **Draft** when an approved change arrives, the change goes into that Draft (tagged the same way) instead of starting a new revision.

### 3.4 Pending change order workspace

Pending COs get their own area, styled so it can't be mistaken for contracted work:

- an orange **"Pending — not contracted"** banner on every screen;
- the CO number and its D-Tools status shown throughout;
- none of it ever appears in a package PDF or revision.

You can:
- attach and highlight cutsheets for the CO's added lines;
- add notes and raise RFIs;
- **send a pending packet** (below).

When the CO is approved, this prep carries into the next revision automatically (§3.3). If it's rejected, the prep is discarded after a confirm.

#### Pending packet

For a rushed CO, so the client can review cutsheets before D-Tools approval comes through.

- **Contents:** only that CO's added lines, grouped by room, with their cutsheets and highlights.
- **Marking:** a cover titled with the CO number and name, and a **"PENDING — NOT CONTRACTED"** watermark on every page, cutsheets included.
- **No revision:** sending one doesn't create a revision or touch the package. The workspace logs each packet sent (date, who), and re-sending after edits is allowed.
- **On approval:** the CO's lines go into the next revision as normal. The revision's cover notes which pending packet it replaces, so the client sees the formal version supersede the preview.

### 3.5 What the printed package shows

- **Cover:** revision number, date, status, and the COs included in this revision.
- **Revision history page:** every revision with its date, status and the COs it included.
- **BoM by Room:** CO-touched lines are flagged inline in their room:
  - a small orange tag such as `AVCO-3 · Added`;
  - removed lines struck through with `Removed · AVCO-3`;
  - quantity changes as `was 4`.
- **Internal CO lines** don't print unless that CO's **Include in package** is on.
- **Cutsheets** print once per file, with all highlights for the lines that use it (§6).
- **Pending packets** are separate documents (§3.4), never part of a revision.

### 3.6 First package on a project that already has change orders

Sometimes the first package is built after change orders were already approved in D-Tools. Then **Rev 0 includes them directly**, with no base-bid revision followed by CO1, CO2 and so on.

- **Approved External COs:** their lines are already in the synced BoM, so they're in Rev 0, tagged `Added · AVCO-n` (or `was 4` for quantity changes). The client can see what came from a CO.
- **Lines an approved CO removed:** shown once in Rev 0, struck through as `Removed · AVCO-n`, so the client sees the full effect of the CO. They drop off in later revisions.
- **Approved Internal COs:** their lines are held back from Rev 0 until **Include in package** is turned on, the same as later (§3.3).
- **Pending COs:** go to the pending workspace (§3.4).
- **Approved but not yet in the synced quote:** the landing page shows the "Republish in D-Tools and re-sync" warning before you submit Rev 0.
- **Rev 0's cover** says "Includes AVCO-1, AVCO-2". Its `included_co_numbers` records them, so later change detection compares against Rev 0 *with* those COs.

### 3.7 How CO lines are identified

The BoM doesn't record which CO a line came from, so every CO tag comes from matching the BoM against the CO's own lines (`change_order_items`). The match is on manufacturer + model + owner-furnished, and room when the CO line has one.

- **Qty split:** when the same model appears in both the base bid and a CO, only the CO's quantity is attributed to the CO. For example, the base has 4 and the CO adds 2, so the line shows 6 with `+2 · AVCO-3`.
- **Holding back Internal CO quantities:** an Internal CO that isn't included has its quantity held back the same way. With 4 in the base and 2 from the CO, the builder and PDF show 4 until the CO is included.
- **Ambiguous matches:** if a line can't be matched with confidence (a CO line with no room on a model used in several rooms), it's flagged for a person to place rather than guessed.

---

## 4. Data model (proposed)

Keep `submittals` as the **revision** table rather than inventing a parallel one. That keeps existing submittal links, the PDF export, MCP tools and RFIs working.

**Built in Phase A** (`add_submittal_revisions.sql`). There's no separate package table: a project's revisions are its `submittals` rows, and the current revision is the highest `rev_number`. Package-level settings that come later (the CO include toggles) are keyed by project.

**`submittals`** — each row is a revision
- `rev_number int` (0, 1, 2…; unique per project). Assigned by an insert trigger when a client doesn't send one. The existing `revision` text stays as the cover label.
- `based_on_id` — the revision it was copied from
- `submitted_at` — set by trigger when it leaves Draft
- `sent_file_url` — link to the PDF as sent: the first export after it froze, auto-filed to the project's SharePoint folder
- `follows_bom boolean` — true only for a Draft Rev 0 on a project with no COs (§3.2); turned off by trigger when it leaves Draft
- `included_co_numbers text[]`, `bom_synced_at` — Phase D/E, not yet added
- at most one Draft per project, enforced in the app (legacy data may have several)

**Freeze guard (triggers):**
- **Leaving Draft is one-way.** A revision that left Draft can't return to Draft, and its header can't change.
- **Lines of a frozen revision can't change.** No inserts, deletes or content edits. Still allowed:
  - per-item approval;
  - cutsheet link columns, because the cutsheet function promotes staged uploads.
- **A frozen revision can't be deleted.** Cascades from a deleted project are still allowed.

**`submittal_items`** — added in Phase A:
- `from_bom boolean` — the line came from the BoM (populate / BoM follow); BoM follow only touches these
- `carried_from_item_id` — the same line in the previous revision. RFIs stay linked to the line they were raised on and are found through this chain, so later revisions inherit them and earlier ones never see later RFIs.

**`submittal_items`** — still to add (Phase D/E):
- `co_marks jsonb` — one entry per CO that touched the line, e.g. `[{"co": "AVCO-3", "change": "added", "qty": 2}]`. A list, because one line can be touched by several COs, and base-bid and CO quantities can share a line (§3.7).
- `prev_qty numeric` — the quantity in the previous revision, for `was 4`

**`submittal_co_settings`** (new) — per package, per CO number
- `include_in_package boolean` — the Internal CO toggle
- `reviewed_in_revision_id`

**`submittal_pending_items`** (new) — the pending-CO workspace
- package
- CO number
- manufacturer, model, room
- cutsheet links, highlights, notes

These carry into a revision when the CO is approved.

**`submittal_pending_packets`** (new) — log of pending packets sent (§3.4)
- package, CO number
- sent by, sent at
- `pdf_path` — the packet as sent

**`submittal_items.cutsheet_highlights jsonb`** — the highlight layer (§6), built in Phase C as a column on the line rather than a separate table, so Revise, the freeze guard and the MCP tools pick it up with the rest of the line:
- `fileRef` — the file the boxes were drawn on (its SharePoint item id; `file:` / `inline:` for legacy and demo uploads)
- `boxes` — `{ page, x, y, w, h, source }`, 0–1 coordinates of the page's crop box; `source` is `manual` / `auto` / `imported`

The RFI links (`submittal_item_id`), soft-remove and custom order from the earlier work on this branch carry straight over.

---

## 5. Existing data

Some projects have more than one submittal today. **Decided:**
- every existing submittal becomes one revision of that project's package, ordered by creation date (oldest = Rev 0);
- the newest becomes current;
- revisions already Submitted, Approved or Revise & Resubmit are frozen as they stand;
- existing packages don't follow the BoM (`follows_bom` off), since they predate this rule.

---

## 6. Highlighting inside the submittal

### 6.1 Principle

The repository holds **clean manufacturer sheets only**. Highlights belong to a submittal line (and are copied forward with revisions). They're drawn onto a copy of the sheet only when a package PDF is built. Because of that, many models can share one repository file without the repository drifting.

### 6.2 Marking up

- An in-app cutsheet viewer (`pdfjs-dist`) opens from the line's Cutsheet cell.
- Drag to draw a highlight box. Click a box to remove it.
- Boxes are stored per page in 0–1 coordinates, so they survive zoom and page size.
- Each line's highlights remember the file they were drawn on. If the line's cutsheet changes, the line shows **"Check highlights"** instead of silently drawing boxes in the wrong place. Those highlights don't print until someone keeps or clears them in the viewer, and Export warns first.
  - *Built differently from the first draft:* the file is identified by its SharePoint item id, not its eTag. The eTag changes when the markup strip rewrites a file, even though nothing on the page moves, so it would flag all 111 cleaned sheets. The item id survives approval (the staged file is moved, not copied) and the strip (overwritten in place), and changes when a line is pointed at another file (duplicate, new upload, another repository row). Not caught: someone replacing a repository file directly in SharePoint.

### 6.3 Shared cutsheets

Re-planned Dec 28; see §10.3–10.5: combine lines on one cutsheet, print each file once, repository "Also covers models".

### 6.4 Automatic highlights — dropped (Dec 28)

Dropped. Automatic highlights would make everyone review every sheet, and wrong ones are a pain to fix. Replaced by **search to highlight** (§10.2): you search the sheet, check what it found, then highlight the matches yourself.

### 6.5 Uploads and repository cleanup

- **New uploads:** live markups in an uploaded file are converted into that line's highlight layer, then stripped. Only the clean file goes to the repository.
- **One-time cleanup**, from the Dec 18 audit:
  - strip live markups from the 111 files (originals kept in a SharePoint `/Archive/` folder);
  - check the 5 unreadable files by hand;
  - move the misfiled Planar "Maricopa County Dunlap TI Package" out of the repository;
  - manufacturer spellings (`Samsung` / `Samsung Pro AV`, `Netgear` / `NETGEAR`, `RP Visual Solutions` / `RPVisual Solutions`, `Yamaha` / `Yamaha Pro Audio`).

**Decided (Dec 22):**
- **Manufacturer names stay as they are.** Matching becomes tolerant instead. Renaming would break auto-attach for whichever spelling D-Tools uses. The rule, in tiers:
  1. exact match, as before;
  2. the same model, where the manufacturers are equal once spacing and punctuation are ignored, or one is a whole-word prefix of the other (`Samsung` matches `Samsung Pro AV`);
  3. the same, with model punctuation ignored too.

  Tiers 2 and 3 only count when exactly one repository row fits. The same rule guards uploads and approvals against near-duplicate entries.
- **The strip is built and dry-run tested in Phase B, but it runs on the real files when Phase C goes live.** Stripping earlier would leave those sheets with no highlights at all until then.

**Built (Phase B):**
- On the Repository Markup Audit page:
  - **Dry run** strips each file in the browser and checks the cleaned copy (same pages, no markups left) without uploading anything.
  - **Strip** uploads each cleaned copy. The edge function (`replaceRepositoryFile`) copies the original to `/Cutsheets/Archive/{Manufacturer}/` and then overwrites the file in place, keeping the same link. The row records `markups_stripped_at` and `archived_original_path`.
  - **Retire** (`retireRepositoryEntry`) moves a non-cutsheet file to `/Cutsheets/Archive/Retired/` and deletes its repository row.
- Strip-and-convert on new uploads moves to Phase C, because converting markups needs the highlight layer to exist.

**Built (Phase C, Dec 22):**
- **Viewer** (`CutsheetHighlighter`, pdf.js loaded on first open): Highlight button in each line's Cutsheet cell, with the count. Drag to draw, click to remove, zoom, Clear all. Saves as you go. Read-only on submitted revisions.
- **Export** draws each line's boxes onto its copy of the sheet (yellow, multiply). Lines printed together (OFE and supplied copies of one part) combine their highlights on the one copy.
- **Revise** copies highlights with the line; the freeze guard treats them as content.
- **Uploads:** markups in an uploaded file become that line's highlights (`imported`), then the clean copy is uploaded. Highlights, underlines and strike-outs convert per marked line; boxes, clouds and ink convert to their outline. Notes and text boxes can't convert and are removed with a message. When the upload matches an existing repository file, the converted highlights are kept but flagged for a check, since they were drawn on the uploaded copy.
- **Go-live strip** (Repository Markup Audit): before each file is stripped, its markups are copied into the highlights of open Draft lines that use it and have none of their own, so those packages print as before. The dry run reports how many lines would get them. If the replace fails, the copy is undone. Submitted revisions keep their PDF as sent.
- **Not yet:** automatic model-number highlights (`auto`) are Phase G.

---

## 7. Build phases

Each phase ships on its own and leaves the tool working.

| Phase | Scope | Depends on |
|---|---|---|
| **A. Packages and revisions** | One package per project; landing page with revision list; auto-scaffold Rev 0 on first open; Connect D-Tools from the landing page; Draft Rev 0 follows the BoM on each sync; Submit freezes; Revise → next Draft; frozen PDF kept; revision history page; migrate existing submittals (one rev each); update the MCP submittal tools. | — |
| **B. Repository cleanup** | Strip tool with dry run and archive-first replace (run on the real files when C goes live); retire misfiled entries; tolerant manufacturer/model matching instead of renaming. The 5 unreadable files are a manual check. | Audit (done) |
| **C. Highlight layer** | Viewer, manual highlights, stored per line, drawn in at export, copied on revise, file-version check; strip-and-convert on new uploads; run the Phase B strip on the 111 files at go-live. | A, B |
| **D. Change detection** | "Changes since Rev N" section; BoM-vs-revision diff matched to COs, incl. qty splits (§3.7); pending / external / internal / no-impact / unmerged / no-CO groups; the phase-dependent no-CO rule; Internal "Include in package" (hidden until on). | A |
| **E. CO revisions and printing** | Review changes → add approved COs and no-CO changes to the Draft in one step; removed lines struck through and "was 4" in the revision that changes them; COs on the cover and revision history; first package with approved COs already in place; Submit warns about unreviewed changes. Detail in §10.1. | D |
| ~~**F. Pending CO workspace**~~ | **Dropped (Dec 28).** Include in package on pending COs (built Dec 23) already gets pending work to the client, tagged as pending. | — |
| **G. Shared cutsheets and search highlighting** | Search to highlight (no automatic highlights); combine lines on one cutsheet; print each file once with every line's highlights; contents grouping; repository "Also covers models". Detail in §10.2–10.5. | C |

Order: **A → B → C → D** (live) **→ E → G**. Within G, search to highlight (§10.2) doesn't depend on anything else and could ship first.

---

## 8. Decisions and open questions

### Decided (Dec 22 2026)

| # | Question | Decision |
|---|---|---|
| 1 | Existing submittals | Each becomes one revision of the project's package (§5). |
| 2 | When Rev 0 is created | The first time someone opens the tool. No trigger on "confirmed to win". |
| 3 | Internal COs not included | Hidden from the builder and PDF until **Include in package** is on. |
| 4 | Removed lines in the printed BoM | Struck through in the revision that removes them. |
| 5 | Pending COs and the client | Yes: a watermarked "Pending — Not Contracted" packet, so rushed COs don't wait on D-Tools approval (§3.4). |
| 6 | Changes with no change order | A Draft Rev 0 with no COs follows the BoM. Rev 0 locks when it's submitted or COs appear. After that, no-CO changes are normal on pre-sales projects and a warning on post-sales ones (§3.2, §3.3). Approved COs already in place when the first package is built go straight into Rev 0 (§3.6). |
| 7 | Labor-only COs | Listed as "No submittal impact"; nothing prints. |
| 8 | Lines removed by a CO before the first package | Shown in Rev 0, struck through as `Removed · AVCO-n`, so the client sees the CO's full effect (§3.6). |

**Changed since:**
- **#5 (Dec 23 / Dec 28):** pending COs reach the client through Include in package, tagged as pending; the separate pending packet (Phase F) is dropped.
- **Automatic highlights (Dec 28):** dropped in favour of search to highlight (§10.2).

Open questions for Phases E and G are in §10.6.

---

## 9. Out of scope

- Purchasing. It is out of the production build. Its pre-launch checks (spec `02-purchasing-equipment-status.md` §11) should add: purchasing must follow the **current** revision's lines.
- Sending packages to the client from Project Tools (email / portal). The PDF is still downloaded and sent as today.
- Editing change orders. They stay read-only from D-Tools.

---

## 10. Next round: Phase E and Phase G (planned Dec 28 2026)

Decided Dec 28: build **Phase E**, skip **Phase F**, then build **Phase G** with search to highlight in place of automatic highlights. Nothing here is built yet.

### 10.1 Phase E: building revisions from changes

**E1. Review changes.** A **Review changes** panel on the landing page, beside "Changes since Rev N", lists everything the next revision could take in, each with a checkbox:

| Row | Ticked by default |
|---|---|
| Approved External CO not yet in the package | Yes |
| Approved Internal CO not yet included | No (unchanged rule: Internal stays out until included) |
| Pending CO (already offered by Include in package) | No |
| Each "changed with no change order" line | Yes on pre-sales projects; **no** on post-sales, where these carry the "without a change order" warning |

**Add to Rev N** applies everything ticked in one step, using the same rules as Include in package: add / raise / lower, a line moves to Excluded items when nothing is left, and every change is tagged on the line. If every revision is submitted, it first starts the next revision. Include in package stays as the one-CO-at-a-time shortcut on each CO card.

No-CO changes get a mark too, so they can be undone and printed like CO changes. The mark records the change itself (`co: "BoM"`) rather than a CO number. In the builder they're tagged `BoM change`.

**E2. Removed lines print struck through, once.** A line a CO (or a BoM change) removed in this revision:
- stays in Excluded items in the builder, as today ("Removed by AVCO-2");
- prints in its room in the PDF's BoM by Room, struck through, with `Removed · AVCO-2`;
- only in the revision that removed it. The next revision carries it as excluded and doesn't print it.

BoM-change marks (`co: "BoM"`) are skipped here and in E3/E4: nothing about them prints (§10.6 #1).

This needs each mark to record the revision it was applied in (`co_marks[].rev`, no migration: it's inside the jsonb).

**E3. "was 4".** When a change raised or lowered a quantity in this revision, the PDF's Qty column shows `6 (was 4)` for that room. Later revisions show just `6`, keeping the CO tag.

**E4. COs on the cover and history page.**
- The cover lists the COs applied in this revision: "Includes AVCO-1 (pending), AVCO-3".
- The revision history lists, for each revision, the COs applied in it.
- Both come from the line marks (`rev` = that revision). There's no separate `included_co_numbers` column.

**E5. First package with approved COs already in place (§3.6).** When Rev 0 is set up from a BoM that already contains approved COs:
- **approved External COs:** their lines are tagged (`Added · AVCO-1`, `+2 · AVCO-1`) without changing quantities, since the BoM already includes them. Their removed lines are added as excluded lines that print struck through in Rev 0.
- **approved Internal COs:** their quantities are held back (taken out of Rev 0) until someone ticks Include in package, which then adds them like any other CO.
- **pending COs:** untouched, available through Include in package.

**E6. Submit check.** Submitting a Draft while approved External changes still need review shows a warning that names them. You can still submit.

**Built (Dec 28):**
- **Review changes:** a button on "Changes since Rev N" opens `ReviewChangesModal` with the default ticks above, and **Add N changes to Rev X**.
  - COs go in through the same path as Include in package.
  - No-CO lines bring the Draft's line in line with the BoM (`planApplyBomChanges`), marked `co: "BoM"`, tagged `BoM change` in the builder. Once taken in, they show "In Rev N draft".
- **Marks record the revision** they were applied in (`rev`). Revise stamps older marks, so a new revision never reprints the last one's strike-throughs.
- **PDF:**
  - removed lines print struck through, in grey, with `Removed - AVCO-2`, only in the revision that removed them, and they're left out of the room totals;
  - quantity changes print `8 (was 12)` in that revision;
  - BoM changes print with no tag;
  - the cover says "Includes AVCO-1 (pending), …";
  - each revision history row lists the COs applied in it.
- **Rev 0 with approved COs** (`planTagRev0` inside `createRev0`): External lines are tagged without changing quantities, removed products become struck-through excluded lines, and Internal CO quantities are held back until included. Change detection treats a CO-removed line as gone, so the CO doesn't come back for review.
- **Submit** warns when approved External COs aren't in the revision.
- Tested in demo mode and with script checks; not yet on a live project with approved COs.

### 10.2 Phase G: search to highlight

Manual drag-to-highlight stays. The viewer gets a **search bar**:

- **Suggestions** under the box: the line's model number, the models of other lines sharing the sheet (§10.3), and the model with its punctuation stripped. You can also type anything (a slightly different model, a color, a feature).
- **Matching** ignores case, and by default ignores spaces, hyphens, slashes and dots, so `M4250-40G8XF-PoE+` finds `M4250-40G8XF-POE+` and `M4250 40G8XF POE+`. An **Exact** toggle turns that off.
- **Results:** "12 found", with **Previous / Next** (Enter / Shift+Enter). Each jump scrolls to that page and outlines the current match. Every match shows as a dashed outline until highlighted.
- **Keep or skip** each match while browsing. **Highlight this** highlights just the current one; **Highlight all** highlights every match you haven't skipped. Matches that are already highlighted aren't duplicated.
- The boxes come from the sheet's text positions (pdf.js text layer), one box per line of text a match covers. They're ordinary highlights afterwards: click to remove, printed like any other.
- **Scanned sheets** with no text layer say "This sheet has no searchable text; draw highlights by hand."
- **Long sheets** (the 100-page Netgear M4250 family): pages render only as they scroll into view, and the text is read once per open, with progress shown ("Searching 100 pages…").

Your flow: search `M4250-40G8XF-POE+` → "12 found" → step through them → **Highlight all**. Then combine the accessory line with the same sheet (§10.3), search its part number on the same sheet, and highlight those too.

**Built (Dec 28)** in `CutsheetHighlighter` and `utils/pdfSearch.ts`:
- search bar with suggestions, an Exact toggle, "N found" with Previous / Next (Enter / Shift+Enter);
- Skip / Keep, Highlight this and Highlight all (N), with no duplicate highlights;
- a results list down the side with each match in context and its page, Highlighted / Skipped status, and a click to jump to it.

Boxes are placed by measuring the text's width, so a match inside a longer line lands on the right words. Rotated text gets a rotated box. Pages draw only near the view and free their memory when scrolled away. Search-made boxes are saved as `source: "search"`. Suggestions from other lines on a shared sheet come with §10.3.

### 10.3 Phase G: combine lines on one cutsheet

- **Use another line's cutsheet** on a line opens a searchable list of the lines in this revision that have a cutsheet. Picking one gives the line the same file. The repository isn't changed (unless you also tick §10.5's checkbox).
- **Lines on the same file are a group.** That includes lines that auto-attached the same repository file (for example through Also covers). The Cutsheet cell shows "Shared with M4250-40G8XF-POE+ +1".
- **Each line keeps its own highlights.** In the viewer for a shared file, a picker chooses which line you're highlighting for. The other lines' highlights show in a lighter tint, so you see the whole sheet's picture. Search suggestions include every line's model. Removing a line from the package removes its highlights from the print.
- **Use its own cutsheet** takes a line back out of the group (back to auto-attach or upload).

### 10.4 Phase G: print each file once

- The PDF prints each cutsheet **file** once, with every group line's highlights on that one copy. Today it dedupes by manufacturer + model only.
- **Contents grouping:** the table of contents lists the file once against all its lines, e.g. `Netgear M4250-40G8XF-POE+ / APS1000W` (manufacturer once when they share one).
- Highlights still print only if drawn on that exact file ("Check highlights" rule unchanged).

### 10.5 Phase G: repository "Also covers models"

- New `cutsheet_repository.also_covers text[]`: the other models (same manufacturer) a family sheet covers.
- **Edited by admins** on Cutsheet Review, on repository entries and when approving a staged upload.
- **Auto-attach** finds a sheet by its main model first, then by Also covers, using the same tolerant matching (in `sharepoint-cutsheet` lookups and the in-app attach). It needs a function deploy.
- **From the submittal:** when an admin uses another line's cutsheet, a checkbox offers "Also add QB55C to this sheet's Also covers", so the next project attaches it automatically.
- **Duplicate check:** approving a staged upload whose model is already in another entry's Also covers is flagged as a possible duplicate.

**Built (Dec 28), §10.3–10.5:**
- **Combining lines:** each line's Cutsheet cell has a link button for **Use another line's cutsheet**. It opens `ShareCutsheetModal`, a searchable list with one row per file. The line gets the same file link. Lines on one file show "Shared with …". Detach (×) takes a line back out.
  - Detach now clears the link in the database too. Before, cleared cutsheet fields were skipped on save, so a detach came back after a reload.
- **Viewer:** on a shared file, "Highlighting for [line ▾] · shared by N lines". The other lines' highlights show light blue, search suggestions cover every line's model, and each line's highlights save to that line.
- **Print once:** the export groups cutsheets by file (`cutsheetLinkKey`: repository row, staged upload or legacy file), prints each file once with every line's highlights, and the contents lists `Mfr ModelA / ModelB` (trimmed to fit).
- **Also covers:** migration `add_cutsheet_also_covers.sql` adds `cutsheet_repository.also_covers text[]`.
  - `sharepoint-cutsheet` matching gains a tier 4 (exact, then punctuation-blind; a single row only). Lookups, upload dedupe and approval dedupe all use it.
  - Admins edit it in the approval form ("Also covers models") and in a "Family sheets · Also covers" list on Cutsheet Review.
  - Use another line's cutsheet offers admins "Also add {model} to this sheet's Also covers" when the sheet is a repository file.
  - Needs the migration, then a function deploy.

### 10.6 Decided (Dec 28)

1. **No-CO changes never appear in the PDF** (changed Dec 28). They're quote revisions that happen before the client approves anything, so the PDF carries no strike-through, `was 4` or tag for them: a removed line simply doesn't print, and a changed quantity prints as the new number. The builder still tags them `BoM change` so the team sees what shifted. Only change orders (client approval is the gate) are recorded for the client.
2. **Search matching is loose by default** (ignores case, spaces, hyphens, slashes, dots), with an **Exact** toggle.
3. **Shared sheets:** a line picker in the viewer; **each line owns its highlights**.
4. **Also covers** is edited by **admins only**.
5. **Order:** search to highlight (§10.2) first, then Phase E, then the rest of Phase G.
