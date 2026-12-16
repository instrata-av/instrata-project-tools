# Drawings + BoM Scrub
## Instrata Project Tools — Feature Specification

**Version:** 0.2: CAD-first rewrite (draft for review)
**Status:** Direction change. v0.1 (a drawing log typed into Project Tools) was built as a proof of concept on `feature/drawings-bom-scrub` (PR #4, not merged) and reviewed with the post-sales engineering manager on 2026-12-16. v0.2 replaces the typed log with a **snapshot read from the CAD drawing**. Decisions in §11 are open. v0.1 is in git history (commit `a17f29a`).
**Date:** 2026-12-16
**Module:** Post-Sales
**Depends on:** live D-Tools read (`dtools()` / `GET /SI/Subscribe/Projects`), catalog match (`catalog_match`), `product_catalog.discontinued`, SharePoint project files, project team roles, the scrub engine built in v0.1 (`supabase/functions/drawing-scrub/compare.ts`)

**References reviewed:**
- `12186 Rutgers University - Cooper Street - Arch E.dwg` (16 sheets, AutoCAD 2018 format): the feasibility test in §3
- D-Tools BoM of *Rutgers Univ - Cooper Street* (24-1662), 165 lines, linked in Project Tools
- `GRA13-001 - Lego - AV - INSTALL Rev0.pdf`, Rutgers and Wilson Warbirds wire lists (v0.1 findings, still valid)
- D-Tools SI API: `Publish/Projects/NewChangeOrder`, `Publish/Projects/Update`, `ProjectItem`

---

## 1. Goal

Post-sales engineers validate the BoM **while they draw, without leaving CAD**. When the set is done, pre-sales reviews only what changed.

### What we heard (2026-12-16)

The post-sales engineering manager reviewed the v0.1 proof of concept:

- **Typing the drawing into a second tool is a chore.** Engineers want to stay focused on the drawing.
- **Two places that both own the tags drift apart.** If an engineer forgets a reference and renumbers in CAD, the numbers in Project Tools no longer match the set, and someone has to chase the conflicts.
- **Scrub notes are still needed**: the codes for what changed and why are what make the pre-sales review fast.

### The principle

**CAD owns the drawing. Project Tools reads it and never numbers a tag.**

The drawing already holds what the v0.1 log asked engineers to type: tag symbols with reference and room, the equipment schedule, the pre-made cable schedule, the sheet index and the revisions. Project Tools takes a **snapshot** of the drawing whenever the engineer wants one, works out the drawing's BoM, compares it with the live D-Tools project, and collects notes only where they differ.

### Non-goals

- Drawing in, or writing to, the DWG. Project Tools only reads it.
- Assigning, suggesting or renumbering reference tags.
- Changing D-Tools directly beyond the Phase 2 Internal change order (same rule as v0.1).
- Replacing how engineers lay out sheets, details or schedules, beyond the few conventions in §5.

---

## 2. The engineer's workflow

1. **Draw as usual** in AutoCAD LT, keeping the equipment schedule, pre-made cable schedule and rack schedules current. These are deliverables, so this isn't extra work.
2. **Take a snapshot** whenever they want a check (mid-design or at the end). The route is decision D-1; the target is "save the DWG to the project's SharePoint Drawings folder" with nothing else to do.
3. **Read the scrub** in Project Tools:
   - **CAD checks** first: a tag missing from the schedule, a schedule line with no model number, and similar (§6.2).
   - **Changes since the last snapshot**: a tag renumbered, a reference added or removed.
   - **The scrub against D-Tools**: Validated / Changed / Pending, with the v0.1 codes (§7).
4. **Annotate only the Changed lines**: pick a reason (replaced because discontinued, OFE, by others, keep, not drawn…) and add a note. Notes are keyed by product, not by tag, so a renumber in CAD never loses them (§7.3).
5. **Send to pre-sales.** Review, decisions and the Phase 2 change order work as in v0.1.

An engineer who wants to stay entirely in CAD can put the reason in the schedule's **Remarks** column with an agreed prefix (§5, convention 6). Project Tools reads it and fills the note in.

---

## 3. Feasibility: the Rutgers Cooper Street test (2026-12-16)

### 3.1 Reading the DWG

- **Conversion.** AutoCAD LT 2027's headless console converted a copy of the DWG to DXF with no user interaction:
  - command: `accoreconsole.exe /i <dwg> /s <script>`, with the script running `FILEDIA 0` then `_.DXFOUT`
  - it took about 10 seconds and produced a 69 MB DXF
  - the console doesn't exit on its own afterwards and has to be stopped
- **Reading.** The Python library `ezdxf` read the DXF.
  - Dynamic blocks show up under anonymous names (`*U123`). Their real names come from the block record's `AcDbBlockRepBTag` XDATA.

### 3.2 What the drawing holds

| Data | Where in the DWG | Example |
|---|---|---|
| Equipment tags | Blocks `Plan Equipment Ref Wall-mount` and `Plan Equipment Reference` (attributes `ELEV_ID`, `SHEET`); `Plan Equipment Ref Ceiling Speaker` (`TYPE`, `ID`, `TAP_SETTING`) | `TV3` / `211.1`; `SP1` / `100.1` / `7.5w` |
| Equipment schedule | AutoCAD table on AV001 | REFERENCE / DESCRIPTION / EQUIPMENT / MOUNTING / LOCATION / REMARKS |
| Pre-made cable and adapter schedule | AutoCAD table on AV001 | REFERENCE / MANUFACTURER / MODEL-PART / TYPE / LENGTH / QTY / LOCATION / NOTES |
| Pre-made cable symbols | Block `Cable_Pre-Made` (`PRE-MADE_CABLE_TYPE`, `WIRE_NUM`, `FROM`, `TO`, `SIGNAL_TYPE`, `MAKE`, `PART_NUM`, `LENGTH`…) | 157 symbols; C1 ×67, H1 ×43 |
| Rack accessories | AutoCAD table on AV301 | REFERENCE / MANUFACTURER / MODEL-PART / QTY |
| Sheet index | AutoCAD table on AV001; one layout per sheet | 16 sheets, AV001–AV406 |
| Revisions | AutoCAD table on AV001 | "1.0 PRELIM - Changed Q-Sys Core 610 (EOL) to…" |
| Detail titles | Block `Detail Title 2` (`SHEET_NUM`, `DETAIL_NUM`, `DETAIL_TITLE`) | AV101 / 1 / Equipment Plan - 1st Floor |
| Elevation callouts | Block `Elev Callout` (`ID`, `SHEET`) | 3 / AV201 |
| Spots inside rooms | Block `Location Boundry Box` (`LOCATION_NAME`) | BEHIND DISPLAY, IT ROOM 214 |

**Reading the tags.**
- **The tag ID is the room and the instance.** `211.1` is room 211, instance 1. Counting unique IDs per reference gives quantities per room, with no data entry.
- **The same device can be drawn twice.** It appears on the equipment plan and again on the ceiling plan, under the same ID. Counting **unique IDs** handles this, and the duplicates show which sheets the device is on.
- **Legend samples are placeholders.** The AV001 legend carries sample tags (`XXX.Y`, `ID0`, `SP0`), which are skipped.

### 3.3 Drawing BoM vs D-Tools

The drawing BoM is unique tag IDs × the products in each reference's schedule row. Matching against D-Tools was rough (by model number), so these counts are indicative.

- **Exact matches (9 products):** QSC AD-P6T ×18, C2G 41043 ×16, Bose DM5SE ×4, Samsung QE98C ×3, RP Visual RPWM-32B-XM-UNV ×3, Extron SF 10C SUB ×1 (matched by part number 42-289-04), Listen LS-91-D, Shure MXWAPT4, Shure MXWAPT8.
- **Differences, most of them real scrub findings:**
  - **Cisco Bar Pro, 1 vs 4.** VC2 is tagged in rooms 113, 114 and 116 but has no row in the equipment schedule. With that row added, it matches.
  - **Bose MSA 12X ×4 drawn, not in D-Tools.** D-Tools carries Biamp ENT-LF-CTO ×4. This looks like a replacement (REP).
  - **QSC unDX210+ ×7 drawn, D-Tools QSC unDX2IO+ ×6.** A model typo plus one extra.
  - **Samsung QB55C 21 vs 17, QB85C 6 vs 9.** Display sizes probably changed in some rooms. The mount (Chief LSTU 26 vs 22, TS525TU 1 vs 4) and controller (MLC Plus 200 16 vs 21) counts follow.
  - **Sound masking: 36 emitters drawn as "Biamp Cambridge Qt X".** D-Tools has QT X 300 + 5 × E-A-W-16-4 (4-packs). The schedule names the system, not the parts.
- **Not covered by tags: about 45 D-Tools product lines**, plus about 30 S&H / misc / discount lines the scrub already excludes.
  - **Rack and head-end gear:** Core 610, amplifiers, encoders/decoders, UPS, power, rack parts.
  - **Accessories:** mic stands, batteries, chargers.
  - **Licenses.**
  - The rack elevations show this equipment, but not as tagged blocks or in a table (§5, convention 4).
- **Pre-made cables don't agree.** Symbols drawn vs schedule QTY: C1 67 vs 100, H1 43 vs 51, R1 9 vs 20, A1 17 vs 20, A2 6 vs 3; P1 ×4 is drawn but missing from the schedule. Part of the gap is "As-Needed" quantity.

**Conclusion.**
- **Room equipment already scaffolds itself** from the drawing with zero data entry.
- **The scrub is useful even on a delivered set.** It caught a missing schedule row, a likely replacement, a model typo and display swaps.
- **Two things are needed to cover the whole BoM:** a handful of conventions (§5), and a rule for rack gear.

---

## 4. Concepts

| Term | Meaning |
|---|---|
| **Drawing set** | One set for a project (e.g. "AV - INSTALL"). May span more than one DWG file (D-6). |
| **Snapshot** | One read of the set's DWG file(s): every tag, schedule, sheet and revision at that moment, plus the drawing BoM worked out from them. Snapshots are kept, so each one can be compared with the previous one. |
| **Reference** | A row in the equipment (or pre-made, or rack) schedule: TV3 = Samsung QB55C + C2G 41043 + Extron MLC Plus 200, on a Chief LSTU. Defined in CAD only. |
| **Tag instance** | One tag symbol: reference + ID (`TV3` / `211.1`). Unique per room and instance; drawn more than once when it appears on more than one sheet. |
| **Drawing BoM** | Per product: Σ over references (unique tag IDs × qty of that product in the reference) + rack/accessory schedule quantities + pre-made schedule quantities. |
| **Line note** | An engineer's reason and note for a product line in the scrub, keyed by product (manufacturer + model / catalog id) and code, never by tag. |

Typicals: a typical's equipment is tagged once on the typical detail (`MR1.1`), and the room schedule gives how many rooms use it. How typical projects tag in CAD is still to confirm on a LEGO-style DWG (D-5).

---

## 5. The CAD conventions (to vet with the post-sales engineering manager)

Most of this is how the Rutgers set is already drawn. The goal is the smallest set of rules that makes a snapshot complete.

1. **Every tagged reference has a row in the equipment schedule.** (Rutgers: VC2 didn't.) A snapshot flags tags with no row.
2. **The Equipment column lists real models**, comma-separated, quantity as `(2) Model`.
   - "Cisco Bar Pro" and "Biamp Cambridge Qt X" can't be matched; "Cisco CS-BARPRO-K9" can.
   - Spelling of the manufacturer doesn't matter ("Samusung" still matched on model QB55C).
   - Non-product text in Equipment (`(2) AV LAN Network Ports`) is ignored, or moved to Remarks.
3. **Mounts are products too.** Either a model in Mounting ("Chief LSTU") with the description elsewhere, or a separate Mount Model column. Today Mounting mixes "Chief LSTU" with "Wall-mounted, Included in Package".
4. **Rack and head-end gear needs one of these** (D-3):
   - (a) a **rack equipment schedule** table, like the rack accessory schedule, with REFERENCE / MANUFACTURER / MODEL / QTY / RACK; or
   - (b) rack elevation blocks carrying `MFR` and `MODEL` attributes.

   Recommendation: (a). One table per set is less work than attributes on every block, and AV301 already has the accessory version.
5. **Tags use the existing blocks and attributes** (`Plan Equipment Ref*`: `ELEV_ID` + `SHEET`/`ID`). New tag block types get added to the reader's list (§8.1), not invented per project.
6. **Optional reason prefixes in Remarks**, for engineers who want to stay in CAD:
   - `REP: replaces <model> (discontinued)`
   - `OFE`
   - `BBO`
   - `KEEP: <reason>`

   Project Tools reads these into the line notes; anything else in Remarks is shown as a plain note.

---

## 6. Snapshot

### 6.1 Getting the DWG in (D-1)

| Route | Engineer effort | Notes |
|---|---|---|
| **A. SharePoint pickup** (target) | Save the DWG to the project's Drawings folder, then press **Snapshot** in Project Tools (or it runs on save) | A worker downloads the DWG through the existing SharePoint access, converts it to DXF and reads it. The conversion engine is the open question: ODA File Converter on the Fly worker, or Autodesk's cloud translation (APS Model Derivative). Licensing and cost to verify. |
| **B. Upload a DWG** | Drag the DWG onto the Snapshot button | Same worker as A, without SharePoint. |
| **C. Upload a DXF** | Save As DXF in LT, then drag it in | No conversion engine needed. Works today with LT. Most friction. |
| **D. One-click LT command** | Run `PTSNAPSHOT` in LT | An AutoLISP routine that runs `DXFOUT` and drops the file in a watched folder. AutoLISP in LT 2027 to confirm. |

**Recommendation:** build the reader (§6.2) once, on the existing Python Fly worker (the Lead Finder worker pattern, `leadfinder-worker/`), taking a DXF. Then ship **C** first, since it needs nothing new, and add **A/B** as soon as the DWG→DXF engine is settled.

### 6.2 What a snapshot reads and checks

**Reads:**
- tag instances, with reference, ID, block type and attributes
- the equipment, pre-made and rack schedules (AutoCAD tables, found by title)
- the drawing index and revisions
- detail titles and elevation callouts
- pre-made cable symbols

Placeholders (`XXX.Y`, `ID0`, `SP0`, `00`) are skipped.

**Works out:** the drawing BoM (§4), with quantities per room (from the ID) and per reference.

**CAD checks:** listed before the scrub, so engineers can fix them in CAD:
- a tag whose reference isn't in the schedule (Rutgers: VC2)
- a schedule reference never tagged
- a schedule product with no model number, or one that matches nothing in the catalog
- the same ID used twice for different references
- a pre-made type drawn but not scheduled (Rutgers: P1), and symbol count vs schedule QTY (shown, not an error, because of "As-Needed")
- a discontinued product in any schedule (red, as in v0.1)

**Diff vs the previous snapshot:**
- references added or removed
- tags renumbered: the same products and the same IDs under a new reference
- quantity changes per reference

Line notes follow products through all of these.

### 6.3 Rooms and D-Tools locations

Tag IDs give room numbers (`211`). D-Tools gives locations (`Huddle Room (Typical of 6)`).
- **Project-level totals need no mapping** (v0.1 D-4).
- **A per-location breakdown needs rooms mapped to D-Tools locations.** v0.1's location step (D-Tools location tree, level roles, ✓ / ✗, excluded locations) is reused as an optional one-time mapping, matching room names from the snapshot where possible.
- **Excluded locations** (labor, technical services) stay excluded either way.

---

## 7. Scrub

### 7.1 Codes (unchanged from v0.1, agreed for beta 2026-12-15)

| Code | Meaning | Set by | Goes to pre-sales? | D-Tools (Phase 2) |
|---|---|---|---|---|
| `VAL` | In D-Tools, current, quantity matches | Computed | No | None |
| `ADD` | On the drawings, not in D-Tools | Computed | Yes | CO item, Added |
| `REP` | Replaces a D-Tools item (discontinued, wrong, better fit) | Engineer note or `REP:` remark | Yes | CO add + CO delete |
| `REM` | In D-Tools, not on the drawings, set complete | Computed, engineer confirms | Yes | CO item, Deleted |
| `QTY` | On both, quantity differs | Computed | Yes | CO add or delete of the difference |
| `OFE` | Owner furnished | Engineer note, `OFE` remark, or D-Tools `IsOfe` | Only if they disagree | None |
| `MISC` | Itemized misc material against a D-Tools misc allocation | Engineer | Yes when not in D-Tools | CO item, Added |
| `BBO` | By others | Engineer note or `BBO` remark | Only if D-Tools carries it | None, or CO delete |

### 7.2 Comparison (reused from v0.1 `compare.ts`)

- **Input.** The engine is fed the snapshot's drawing BoM instead of the typed log. An adapter turns references, tag counts and schedule quantities into the engine's input.
- **Kept as-is from v0.1:**
  - catalog matching: model, then part number, then description within the manufacturer
  - exclusions: labor summarized; S&H and Technical Services by rule; "keep, not drawn" marks; excluded locations
  - Pending vs REM: an undrawn D-Tools line is Pending until the engineer marks the set complete
  - OFE handling, misc allocations in $, discontinued items blocking Send, decisions carried forward by line key
- **Changed: there's no per-item "validate" checkbox.** A snapshot is the engineer's statement of what's drawn. Lines go Pending only for an unresolved CAD check or an incomplete set.
- **Changed: "set complete" replaces "every sheet done".** It's a single switch on the set, set by the engineer before Send.

### 7.3 Line notes

- **Keyed by product.** Each note is keyed by `manufacturer|model` (or catalog id) and code. It holds:
  - the reason (discontinued / wrong item / better fit / other)
  - the replaced item, for REP
  - a free-text note
  - who wrote it and when
- **Re-snapshots never touch notes.** A renumber in CAD doesn't affect them. A note whose line disappears is kept and shown as "no longer in the scrub" until cleared.
- **Remarks prefixes** (§5, convention 6) pre-fill notes. A note typed in Project Tools wins over one read from Remarks.
- **The wiki (later).** Approved changes are written to the project wiki as decisions (as in v0.1), so the history of when and why a product changed lives with the project.

### 7.4 Report, send, review

Unchanged from v0.1:
- the report has Changed / Pending / Validated / Not drawn, plus a PDF
- send rules use project roles: the post-sales engineer sends, with Continue / Assign / Cancel when there's no pre-sales engineer
- pre-sales review gives approve / reject / needs info, and rejected or needs-info lines notify the post-sales engineers
- the warning when D-Tools isn't Approved

New: the report header shows the snapshot used (date, file, CAD check count).

---

## 8. Build

### 8.1 Components

| Area | Change |
|---|---|
| `leadfinder-worker`-style Python worker (Fly) | New **drawing reader**: DXF in → snapshot JSON out (`ezdxf`). The tag block names, attribute names and schedule titles live in one config so new block types are a config change. Later: DWG→DXF conversion (D-1). |
| `supabase/functions/drawing-scrub` | Reads the latest snapshot instead of the typed log; adapter into `compare.ts`; CAD checks; snapshot diff. Still GET-only to D-Tools. |
| `app/src/pages/DrawingsPage.tsx` | Tabs become **Snapshot** (upload / take, CAD checks, diff, history), **Scrub** (report + line notes), **Pre-sales review**, and optional **Locations** (the v0.1 location mapping). |
| `app/src/components/drawings/` | Retire: `LogTab`, `LogGrid`, `PlacementEditor`, `BomLinesModal` (as a reference builder), `RoomsTypicalsTab`, `SheetsRevisionsTab`, `SetupWizard` steps 2–4. Keep and adapt: `SetupLocationsStep`, `ScrubTab`, `ScrubReport`, `PreSalesReviewTab`, `NoPresalesDialog`, scrub chips. |
| Phase 2 `dtools-scrub-co` | Unchanged (§9). |

### 8.2 Data

**Keep:**
- `dw_sets`, which gains `complete_at` / `complete_by` (the "set complete" switch)
- `dw_location_map`
- `dw_dtools_line_marks`
- `dw_scrub_runs`, which gains `snapshot_id`
- `dw_scrub_decisions`
- project roles and the `dw_can_*` helpers

**New:**
- **`dw_snapshots`**:
  - `id`, `project_id`, `set_id`
  - `taken_at`, `taken_by`
  - `source` (`dxf_upload` / `dwg_upload` / `sharepoint`) and `files` (names, sizes, SharePoint ids)
  - `extract` (jsonb: tags, schedules, sheets, revisions)
  - `drawing_bom` (jsonb), `checks` (jsonb), `diff` (jsonb vs the previous snapshot)
  - `stats`
- **`dw_line_notes`**:
  - `id`, `project_id`, `set_id`
  - `line_key` (`MANUFACTURER|MODEL|CODE`), `reason`, `replaces_item_key`, `note`
  - `source` (`app` / `cad_remarks`)
  - stamps
  - unique `(set_id, line_key)`

**Retire** (after the CAD-first build ships; no data worth keeping, test sets only):
- `dw_sheets`, `dw_revisions`, `dw_revision_sheets` (sheets and revisions come from the snapshot)
- `dw_rooms`, `dw_room_sheets`, `dw_typicals`, unless typical projects need them as the mapping target (D-5)
- `dw_refs`, `dw_ref_items`, `dw_placements`, `dw_placement_sheets`

Rules carried over: never a foreign key to `project_bom_items`; no `profiles` foreign keys on tables that also reference `project_members`.

---

## 9. Phases

**Phase 0: feasibility.** Done 2026-12-16 (§3).

**Phase 1: Snapshot + scrub (beta).**
- the reader on the worker, taking a DXF upload (route C)
- `dw_snapshots`, `dw_line_notes`
- CAD checks and snapshot diff
- `drawing-scrub` fed from the snapshot
- Snapshot, Scrub and Pre-sales review tabs
- the set-complete switch
- Remarks prefixes

Beta on one live project with one engineer. Nothing is written to D-Tools.

**Phase 1b: No-friction snapshot.**
- DWG→DXF conversion on the worker (route B), then SharePoint pickup (route A)
- optionally the `PTSNAPSHOT` LT command (route D)

**Phase 2: Internal change order in D-Tools.** Unchanged from v0.1, including the **approved-only guard**:
- `dtools-scrub-co` re-reads `Project.Approved` live right before publishing and refuses unless it's true (fail closed)
- removals are never published outside a change order

Waits on the sandbox test (§12).

**Phase 3: Wire list from CAD.**
- **Source.** The `Cable_Pre-Made` blocks already carry `FROM` / `TO` / `WIRE_NUM` / `SIGNAL_TYPE` / `LENGTH` (mostly empty on Rutgers). Where engineers fill them in, the snapshot produces the wire list and the pre-made counts. This replaces v0.1's plan to import the Excel wire list.
- **Checks:** signal types against the legend, duplicate wire numbers per room, cable types missing from the pre-made schedule.

**Phase 4: CAD block generator.** Unchanged from v0.1 (port templates, DXF blocks for products missing from the block library); depends on D-11.

---

## 10. What happens to the v0.1 build (PR #4)

- **Don't merge PR #4 as it is.** Its main screens (typed log, wizard steps 2–4) are what v0.2 replaces.
- **Build v0.2 on the same branch**, keeping the parts in §8.1:
  - the scrub engine and its fixtures (62 checks)
  - roles and send / review
  - the location mapping
  - the approved-only warning
  - the report and PDF

  Then merge when Phase 1 is ready for beta.
- **The production database already has the v0.1 tables** (all migrations applied; test data deleted). They stay until Phase 1 ships, then the retired ones are dropped in one migration.

---

## 11. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| D-1 | How does a snapshot get the drawing (§6.1)? | Ship DXF upload first (works today); move to DWG upload / SharePoint pickup once the conversion engine is chosen. **Verify:** ODA File Converter licensing for commercial server use, and APS translation cost per file. |
| D-2 | The CAD conventions (§5) | **Vet with the post-sales engineering manager.** Smallest set that makes a snapshot complete; most are how Rutgers is drawn already. |
| D-3 | Rack and head-end gear | A rack equipment schedule table per set (§5, convention 4a). Anything left over gets a one-click "keep, not drawn". |
| D-4 | Where notes live | Project Tools, keyed by product (§7.3), with optional Remarks prefixes read from CAD. |
| D-5 | How typical projects are tagged (`MR1.1` on the typical detail + room schedule count?) | Confirm on a LEGO-style DWG before Phase 1 ships; the Rutgers set is room-by-room. |
| D-6 | One DWG per set, or several (per sheet, xrefs)? | A snapshot accepts several files and merges them; xrefs are read only if bound. **Ask the post-sales team how sets are split.** |
| D-7 | Which sheets a tag appears on | Later. Tags live in model space, so it needs viewport math; duplicates across plan and RCP already hint at it. |
| D-8 | Pre-made cables: symbol count or schedule QTY? | Schedule QTY is what's compared with D-Tools (it includes "As-Needed"). Symbol counts are shown as a check. |
| D-9 | "Set complete" instead of per-sheet status | One switch on the set, set by the engineer before Send; a D-Tools line not on the drawings stays Pending until then. |
| D-10 | Merge PR #4 now or after Phase 1? | After Phase 1 (§10). |
| v0.1 D-1–D-3, D-6, D-11 | Change order review in SI; one CO per set; CO note custom field; catalog successor field; block library location | Unchanged; see v0.1 in git history (commit `a17f29a`). |

---

## 12. Verify before building

1. **Typical project tagging (D-5):** one LEGO-style DWG with typicals.
2. **How sets are split across DWG files (D-6):** ask the post-sales team.
3. **DWG→DXF engine (D-1):** ODA File Converter license terms for a server; APS Model Derivative pricing and whether it exposes block attributes and table cells.
4. **AutoLISP in LT 2027** (route D): `DXFOUT` from a LISP command, if that route is wanted.
5. **D-Tools sandbox test for Phase 2.** Unchanged from v0.1:
   - create an Internal CO
   - add an item to it
   - publish a removal with `OriginalApprovedItemId`
   - check that re-sending updates rather than duplicates
   - check the CO note field
   - check the CO is read back into Project Tools
   - record the error D-Tools gives on an unapproved project
   - confirm `Project.Approved` flips when the project is approved in SI

---

## 13. Risks

- **Conventions drift between engineers.** Mitigation:
  - CAD checks run on every snapshot and name the exact problem (tag without a schedule row, product without a model)
  - the reader's block and column names live in one config
- **Schedules that aren't AutoCAD tables** (lines and text, or an Excel data link). Mitigation:
  - Rutgers uses tables; check older sets
  - a data link to Excel could be read from the linked workbook instead
- **Matching misses.** "Extron SF 10C SUB" in CAD vs part number 42-289-04 in D-Tools. Mitigation: catalog match on model, part and description (already in v0.1), plus a per-project "same as" link.
- **DWG conversion dependency** (D-1). Mitigation: DXF upload works without it.
- **Projects not linked to D-Tools in Project Tools.** Rutgers has two project rows: *Cooper St Gateway* (12186, not linked) and *Rutgers Univ - Cooper Street* (24-1662, linked). The snapshot screen should say so plainly and offer to link.
- **D-Tools not marked Approved** before Phase 2 publishing: the approved-only guard (§9).

---

## 14. Rough effort

| Phase | Scope | Estimate |
|---|---|---|
| 1 | Reader on the worker, snapshots, CAD checks, diff, scrub adapter, line notes, new tabs, set complete | 1.5–2 weeks (scrub, review and roles reused) |
| 1b | DWG conversion, SharePoint pickup | 3–5 days after D-1 |
| 2 | Change order push | 1 week after the sandbox test |
| 3 | Wire list from CAD | 1 week |
| 4 | Block generator | 2–3 weeks; depends on D-11 |
