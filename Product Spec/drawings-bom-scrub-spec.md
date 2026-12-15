# Drawings + BoM Scrub
## Instrata Project Tools — Feature Specification

**Version:** 0.1 (draft for review)
**Status:** Planning. No code written. Decisions in §10 are open. The drawing log layout in §7 is a proposal to vet with the post-sales engineering manager, then tune in beta.
**Date:** 2026-12-15
**Module:** Post-Sales
**Depends on:** D-Tools sync (`supabase/functions/dtools-project-lookup`), Auto-Review catalog check (`supabase/functions/dtools-review-notes`, `catalog_match` RPC), product catalog (`product_catalog.discontinued`), project wiki (`wiki_rooms`, `wiki_decisions`), Project Files / SharePoint (`sharepoint-project-files`), cutsheet repository (Phase 5 only)

**References reviewed:**
- `GRA13-001 - Lego - AV - INSTALL Rev0.pdf` (42 sheets; text layer only, graphics not reviewed)
- `12186 - Rutgers University - System Wiring.xlsx`
- `25il-128- Wilson Warbirds Stadium - AV - Production - System Wiring.xlsx`
- D-Tools SI API docs: `Publish/Projects/NewChangeOrder`, `Publish/Projects/Update`, `ProjectItem`, `UpdateProject` (read 2026-12-15)

---

## 1. Goal

Post-sales engineers validate equipment **while they draw**, in one consistent place, so that a truly validated final BoM costs pre-sales only a review of what changed.

Today each engineer keeps a private spreadsheet while drawing. It typically lists the materials they've added, color-coded for "in the BoM" or "not", which symbol each item belongs to, and which sheets it appears on. Every engineer's sheet is different, nothing is shared, and pre-sales ends up re-checking the whole BoM.

This feature replaces that spreadsheet with a **drawing log** in Project Tools:

1. As an engineer works through a room, they log each symbol (TV1, MNT1, BB1…), the products behind it, the rooms or typicals it's placed in and the sheets it appears on. Products come from the catalog, so a discontinued product is flagged the moment it's picked, and the engineer records the replacement.
2. When the drawing set is done, one button produces a **BoM scrub report**: Validated, Changed and Pending, from drawing quantities against the live D-Tools project.
3. Only the Changed lines go back to pre-sales. Lee's target process: net-new, replaced, removed and re-quantified items surface in D-Tools as an **Internal change order** with notes, so pre-sales only has to validate.

The same data then prints the schedule tables the CAD set needs (sheet index, revisions, room schedule, equipment schedule, pre-made cable and adapter schedule) and checks the Excel wire list.

### Non-goals

- Drawing anything in CAD, or reading DWG files. AutoCAD LT stays the drawing tool; Project Tools is the record of what's on the drawings.
- Changing D-Tools prices, costs or the approved BoM directly. Writes stay limited to an Internal change order and a notes custom field (same rule as Auto-Review).
- Replacing the Excel wire list editor in v1. The wire list is imported and checked (Phase 4), not authored in the app.
- Changing who edits D-Tools. Pre-sales engineers remain the only ones who change D-Tools, even though all engineers have access.

---

## 2. What already exists

| Piece | Where | What we reuse |
|---|---|---|
| Live D-Tools project read | `dtools()` helper, `supabase/functions/dtools-review-notes/index.ts:70`; `GET /SI/Subscribe/Projects?id=` | Un-grouped project lines with `SIItemId`, manufacturer, model, qty, location, system, `IsOfe`. The scrub compares against this, not the BoM table (see §3.4). |
| D-Tools write-back pattern | `dtools-review-notes`: `POST /SI/Publish/Projects/Update` with `UpdateProjectItemFieldIds [100+N]`; `[AR…]` note prefix; `dtools_review_note_pushes` with message id and status | Same pattern for scrub notes and the change order push: owned-note prefix, message tracking, never overwrite a note a person typed. |
| Catalog match | `catalog_match(keys text[])` RPC (`add_dtools_review_approvals.sql:57`) | Case-insensitive model → part → description-within-manufacturer matching. The scrub uses it to line drawing items up with D-Tools lines. |
| Discontinued flag | `product_catalog.discontinued`, `discontinued_at/by` (`add_vendor_price_lists.sql:187`); a trigger keeps a D-Tools sync from un-discontinuing | EOL detection while logging. There is **no successor/replacement field** yet (§10 D-6). |
| Change orders (read) | `change_orders`, `change_order_items` (`add_change_orders.sql`, `add_change_order_items.sql`), synced from D-Tools with Internal/External category and Added/Removed/Adjusted change type | Reading back the status of the scrub change order after pre-sales acts on it in SI. |
| Wiki rooms | `wiki_rooms` (`room_number`, `room_name`, `floor`, `dtools_location`, `room_type`, `typical_of_count`) | Seed for the drawing set's room list, and the place accepted changes are recorded (`wiki_decisions`). |
| Wiki decisions | `wiki_decisions` (kind `deviation_accepted`, `source_ref` = sheet / doc) | One decision per accepted scrub change, so the wiki carries the history. |
| Review snapshots | `dtools_review_note_pushes.snapshot`, `CatalogCheckHistory.tsx` | Model for saving each scrub run as a snapshot with New / Still open / Cleared per line. |
| Product picker | `app/src/components/LocationProductPicker.tsx` | Catalog search when adding a product to a reference. |
| Excel export | `exceljs` (already a dependency), `app/src/utils/exportBoMExcel.ts` | Schedule workbook and wire list export. |
| Project files | `project_files` (`category = 'drawings'`), SharePoint "Drawings" folder | Where exported schedule workbooks are saved, at a fixed path so AutoCAD Data Link keeps working. |
| Post-sales nav | `postsalesTools` in `app/src/components/Layout.tsx:30`, `postItems` in `ProjectOverview.tsx:244`, routes in `App.tsx:122` | Where the new tool is added. |

---

## 3. Findings

### 3.1 How our drawings are organized (LEGO, GRA13-001)

The set already follows a strict data model. The tool copies it rather than inventing one.

| Element | Where in the LEGO set | What it means for the tool |
|---|---|---|
| **Equipment reference tag** | Symbol legend, AV001: two-part tag, top = "equipment configuration indicated in the Equipment Schedule" (TV1, IS1, RK1, SP1, CM1…), bottom = equipment identifier `XXX.Y` | A reference is a **configuration**, not a single product: IS1 = display + RP Visual RPWM-16BF-XMS-UNV mount + back box. The identifier `room.N` is the per-instance ID. |
| **Typicals** | Equipment schedule rows MR1–MR5, PO1, HS1, HS2; elevations labeled "Typical" | Define the contents once, apply to many rooms. |
| **Room schedule** | AV002: Building / Room Number / Room Name / System Type / Plan / RCP / Schematic / Remarks; sheet refs written "01 - AV115"; about 150 rooms | Rooms map to a typical (system type) and to detail-number-on-sheet references. |
| **Equipment schedule** | AV002: Reference / Description / Equipment / Location / Remarks (OFE marked in Remarks) | Generated from references + products + placements. |
| **Pre-made cable and adapter schedule** | AV002: Reference / Manufacturer / Model-Part / Type / Length / Qty / Location / Notes (C1, H1, H2, M1, U1, U2) | Same shape as equipment references, plus length. |
| **Revisions** | Revision block: Rev / Description (1, 1.1, 2, 3) | Revision list per set, plus which sheets each revision touched. |
| **Sheet index** | AV001: Sheet Number / Sheet Title | Generated from the sheet list. In the text layer AV176 appears three times and numbers look shifted against titles. That may be extraction, but a generated index can't drift. |
| **Signal type legend** | AV001: V1…V5, HDMI, CATX, HDBT, BMA, BSA, SPKR, Hi-Z, LAN, NET, DAN, COM, IR, USB, RF, DC… | The pick list for signal types in the wire list (Phase 4). |

Not every project uses typicals. Room-by-room projects are modeled as a **typical of 1** per room, so one model covers both.

### 3.2 Wire lists (Rutgers 12186, Wilson Warbirds 25il-128)

Cable pull schedules are delivered as Excel, not in CAD. Both workbooks share one layout:

`WIRE # | FROM: DEVICE | FROM: LOCATION | VIA | TO: DEVICE | TO: LOCATION | SIGNAL TYPE | CABLE TYPE | REMARKS`

- **Tabs** are per system or area (Wilson: Production, 201 - Ballpark, 009 - GM Office, Suite System, Teleconference System, PA - Rack, PA - Field) or one MAIN tab with room section header rows (Rutgers: "DEAN'S OFFICE - 102H", "PARLOR - 117").
- **Device names use the drawing identifier**: "Flat Panel Display 201.1", "Audio Amplifier 116.1, Ch A", "Loudspeaker Type 10 2A1A.4". This is the join key between the wire list and the drawing log.
- **Typical tabs** use `XXX.1` placeholders (Suite System, Teleconference System).
- **Wire numbers** are a signal prefix plus a number (`A 1001`, `HDMI 1001`, `CATX 1002`, `SPK 2A1A.1`, `AMP 116.1A`). Rutgers restarts numbering in each room, so a wire number is unique only within its room or section.
- **Cable type references the pre-made schedule**: "Pre-Made Type H1", "Pre-Made Type U8" (Wilson, in Cable Type) or "Premade Type H1" (Rutgers, in Remarks). Counting rows by type gives pre-made cable quantities.
- **Signal types drift**: Wilson uses legend codes (BMA, HDBT, SLA); Rutgers writes "ETHERNET", "RS-232".
- **No length column** in either, so bulk cable footage can't come from the wire list as it is.
- **Speaker runs daisy-chain** (loudspeaker → loudspeaker rows under one amplifier channel).
- Both have an empty **ODBC** tab (purpose unknown; §10 D-10).

### 3.3 D-Tools change orders (API docs, read 2026-12-15)

| Capability | Endpoint / field | Status |
|---|---|---|
| Create or update an **Internal** change order | `POST /SI/Publish/Projects/NewChangeOrder` with `TypeId: 1`, `Name` (≤150), `Notes` (≤2000), `COCustomField1–65` (BETA) | Documented. |
| Re-run updates the same CO instead of creating another | `IntegrationChangeOrderId` (≤100 chars): updates the CO with that id, creates one if none | Documented. |
| Track the publish | Response `MessageId` → `GET /SI/Message/PublishedMessageStatus` | Documented; already used by Auto-Review. |
| Add new items flagged as CO adds or deletes | `Publish/Projects/Update` → `NewProjectItems[]` with `COChangeTypeId` (1 = Added on Change Order, 2 = Deleted on Change Order) | Documented. |
| Replacement / quantity reduction of an approved item | `ProjectItem.OriginalApprovedItemId` ("the Original SI Item Id of an approved replaced item or an approved item whose quantity is reduced") | Documented. |
| **Tie a new item to a specific change order** | Not found on `ProjectItem` or `UpdateProject` | **Unknown. Must be tested (§12).** |
| Pre-sales review gate | Published changes land in SI's "Update from Integration" screen, where an SI user reviews and applies them (`dtools-price-pushback-feasibility.md`) | Known behavior; fits Lee's process. |

`NewChangeOrder` creates the change order **header only**; it has no item collection. Whether items published through `Update` can be attached to that header is the one open question that decides how Phase 2 works.

### 3.4 The BoM table can't hold scrub state

`project_bom_items` is a grouped summary (one row per `manufacturer||model||unitCost`), fully deleted and re-inserted on every D-Tools sync (`dtools-project-lookup/index.ts:204-208`). Row ids change each sync, there is no `SIItemId`, and `wiki_room_bom_lines` links cascade-delete on every re-sync.

So the drawing log **never foreign-keys to `project_bom_items`**. It matches by catalog product and manufacturer/model, and the scrub reads the live D-Tools project at run time, keyed by `SIItemId`, the same way the catalog check does.

---

## 4. Concepts

| Term | Meaning |
|---|---|
| **Drawing set** | One set of drawings for a project (e.g. "AV - INSTALL"). A project usually has one; more are allowed. |
| **Sheet** | A drawing sheet (AV101) with a type (plan, RCP, elevation, rack, schematic, schedule, detail, cover) and a work status. |
| **Typical** | A system type (MR2 "Medium Meeting Room w/ Wall Box"). A room-by-room project has one typical per room (typical of 1). |
| **Room** | A space on the room schedule, assigned to a typical, with its plan / RCP / schematic sheet refs. Optionally mapped to a D-Tools location. |
| **Reference** | A tagged configuration on the drawings (TV1, IS1, RK1, H1). Kinds: `equipment`, `premade_cable`, `adapter`, `misc` (misc has no symbol tag). |
| **Reference item** | One product inside a reference, with quantity per instance, a role (display, mount, back box…), OFE / by-others flags and a scrub code. |
| **Placement** | Where a reference appears: in a typical (applies to every room of that typical) or in one room, with a count and the sheets it shows on. |
| **Scrub run** | One generated scrub report: a snapshot of the D-Tools lines, the drawing quantities, and every line's result. |

Drawing quantity for a product =
Σ over its placements of `qty_per_instance × placement.count × (rooms in the typical, or 1 for a room placement)`.

---

## 5. Data model

All new tables use the `dw_` prefix, carry `project_id` for RLS (project members read; post-sales and admins write; pre-sales writes review decisions), and have `created_at/by`, `updated_at/by`.

### 5.1 Drawing log

**`dw_sets`**: `id`, `project_id`, `name`, `status` (`in_progress` / `scrub_sent` / `final`), `notes`.

**`dw_sheets`**: `id`, `set_id`, `number` (AV101), `title`, `sheet_type` (`cover`/`schedule`/`plan`/`rcp`/`elevation`/`rack`/`schematic`/`detail`/`other`), `sort_order`, `work_status` (`not_started`/`in_progress`/`done`), `done_by`, `done_at`. Unique `(set_id, number)`.

**`dw_revisions`**: `id`, `set_id`, `rev_label` (text: "0", "1.1"), `rev_date`, `description`, `issued_for` (IFR / IFC / Record…), `sort_order`.

**`dw_revision_sheets`**: `revision_id`, `sheet_id`. Which sheets a revision touched; the sheet index shows each sheet's latest revision.

**`dw_typicals`**: `id`, `set_id`, `code` (MR2), `name`, `is_single` (typical of 1), `notes`, `sort_order`. Unique `(set_id, code)`.

**`dw_rooms`**: `id`, `set_id`, `building`, `room_number`, `room_name`, `typical_id`, `dtools_location` (nullable; the D-Tools location FullName), `wiki_room_id` (nullable → `wiki_rooms`), `remarks`, `sort_order`.

**`dw_room_sheets`**: `room_id`, `sheet_id`, `role` (`plan`/`rcp`/`schematic`/`elevation`/`rack`), `detail_number` ("01"). Renders as "01 - AV115".

**`dw_refs`**: `id`, `set_id`, `kind` (`equipment`/`premade_cable`/`adapter`/`misc`), `tag` (TV1; null for misc), `description`, `device_label` (the wire-list device name, e.g. "Flat Panel Display"), `location_note` (equipment schedule Location column, e.g. "Ceiling suspended"), `remarks`, `sort_order`. Unique `(set_id, tag)` where tag is not null.

**`dw_ref_items`**:
- identity: `id`, `ref_id`, `catalog_product_id` (nullable), `manufacturer`, `model`, `description`, `role` (free text with suggestions: display, mount, back box, camera, plate…)
- quantity: `qty_per_instance` (numeric), `length` (cables/adapters, text such as `12'` or `2m`)
- flags: `is_ofe`, `by_others`
- scrub: `scrub_code` (§6.1), `replaces_item_key` (for REP: the D-Tools manufacturer + model being replaced), `replaces_reason` (`discontinued`/`wrong_item`/`better_fit`/`other`), `validated_by`, `validated_at`, `catalog_status` at validation (`current`/`discontinued`/`not_in_catalog`)
- `notes` (becomes the D-Tools line note)

**`dw_placements`**: `id`, `ref_id`, `typical_id` **or** `room_id` (exactly one), `count`, `notes`.

**`dw_placement_sheets`**: `placement_id`, `sheet_id`. The sheets this placement appears on.

**`dw_dtools_line_marks`**: `id`, `set_id`, `manufacturer`, `model`, `mark` (`not_drawn_keep`), `note`. For D-Tools lines that legitimately never appear on drawings (licenses, spares, programming, bulk cable). Keyed by manufacturer/model, not `SIItemId`, so marks survive D-Tools edits.

### 5.2 Scrub

**`dw_scrub_runs`**: `id`, `set_id`, `run_number`, `run_at`, `run_by`, `status` (`draft`/`sent`/`in_review`/`complete`), `dtools_snapshot` (jsonb: the un-grouped D-Tools lines used), `result` (jsonb: every compared line with category, quantities, sheets, notes), `counts` (jsonb), `co_integration_id`, `co_message_id`, `co_status` (`pending`/`imported`/`failed`), `co_pushed_at`, `co_pushed_by`.

**`dw_scrub_decisions`**: `id`, `set_id`, `line_key` (normalized `manufacturer|model|code`), `run_id` (where it was decided), `decision` (`approved`/`rejected`/`needs_info`), `note`, `decided_by`, `decided_at`. Decisions carry forward by `line_key` to later runs, so an approved change isn't re-asked unless its quantity changes.

### 5.3 Later phases

**`dw_wire_imports`** (Phase 4): `id`, `set_id`, `project_file_id`, `imported_at/by`, `row_count`, `issues` (jsonb).
**`dw_wires`** (Phase 4): `import_id`, `tab`, `section`, `wire_no`, `from_device`, `from_location`, `via`, `to_device`, `to_location`, `signal_type`, `cable_type`, `premade_tag` (parsed from Cable Type or Remarks), `remarks`, `row_number`.
**`product_ports`** and **`cad_blocks`** (Phase 5): §8 Phase 5.

---

## 6. Scrub rules

### 6.1 Scrub codes

Initial list, agreed for beta (2026-12-15); expect tuning.

| Code | Meaning | Set by | Goes to pre-sales? | D-Tools (Phase 2) |
|---|---|---|---|---|
| `VAL` | In the D-Tools BoM, current, quantity matches | Computed | No | None |
| `ADD` | Added by post-sales; not in D-Tools | Engineer | Yes | CO item, Added |
| `REP` | Replaces a D-Tools item (discontinued, wrong, better fit) | Engineer | Yes | CO add + CO delete (`OriginalApprovedItemId` if approved) |
| `REM` | In D-Tools, not on the drawings, set complete | Computed, engineer confirms | Yes | CO item, Deleted |
| `QTY` | On both, quantity differs | Computed | Yes | CO add or delete of the difference |
| `OFE` | Owner furnished | Engineer | Only if it disagrees with D-Tools `IsOfe` | None |
| `MISC` | Itemized miscellaneous material | Engineer (misc refs) | Yes when not already in D-Tools | CO item, Added |
| `BBO` | By others (not ours to supply) | Engineer | Only if D-Tools carries it | None, or CO delete if D-Tools has it |

### 6.2 Comparison

1. **Read** the live D-Tools project (un-grouped lines). Drop labor items, calculated items and lines marked `not_drawn_keep`.
2. **Match** each drawing item to D-Tools lines with `catalog_match` keys (manufacturer + model, then part number, then description within manufacturer).
3. **Compare at project level by default**: total drawing quantity vs total D-Tools quantity per product. D-Tools locations and drawing rooms often don't line up one-to-one (a typical may be one D-Tools location with a multiplied quantity). When every room in a set has a `dtools_location`, the report also shows a per-location breakdown (§10 D-4).
4. **Classify** each product:
   - **Validated**: matched, quantities equal, catalog current, engineer has validated the item.
   - **Changed**: ADD, REP, REM, QTY, MISC (not in D-Tools), and OFE/BBO disagreements.
   - **Pending**: a drawing item not yet validated by the engineer, **or** a D-Tools line not on the drawings while any sheet is still `not_started`/`in_progress`. A D-Tools line only becomes REM once all sheets are `done` (or the engineer confirms REM by hand).
5. **Discontinued anywhere** (drawing item or D-Tools line) is shown in red at the top of the report. It must be resolved with REP or a "keep" note (e.g. stock on hand) before the run can be sent.

### 6.3 Report sections

- **Header**: project, set, run number, date, engineer, sheets done X of Y, counts per category.
- **Changed**, grouped by code. Each line: reference tag(s), manufacturer, model, description, D-Tools qty → drawing qty, sheets, rooms/typicals, replaces (for REP), engineer note, decision (approve / reject / needs info) and pre-sales note.
- **Pending**, with why (not validated / sheets not done).
- **Validated**, collapsed by default.
- **Not drawn, kept** (the `not_drawn_keep` lines), so pre-sales can see what was excluded.
- **PDF export** of the run, following `exportCatalogCheckPDF.ts`.

---

## 7. Screens

New post-sales tool **Drawings** at `projects/:projectId/drawings`, behind `FEATURES.drawings`. Added to `postsalesTools`, the overview `postItems` and `App.tsx` routes, with `<PhaseRibbon phase="Post-Sales">`.

### 7.0 Setup wizard (round 3, Seth 2026-12-15)

Pressing **Start** opens a four-step wizard. The set stays in a `setup` state, and the main tabs stay hidden, until **Generate**. The wizard can be closed and resumed. **D-Tools is the only source of locations**: the project wiki pull is removed from every Drawings screen. The wiki comes back later as the place scrub notes are written to (when and why a product changed).

**Step 1: Locations.** The wizard reads the D-Tools location tree (base location + up to 5 sublocations) and lists every location that holds lines.
- Each path level gets a role: **Building**, **Room**, **Inside room** (folds into the room above it), or **Ignore**. Exactly one level is the Room. Levels above it are Building or Ignore. Levels below it are Inside room or Ignore. There is no separate Floor role: extra levels above the room join the building label ("Bldg A · Level 2").
- The app guesses the roles. A level named like a spot in a room (Display, Rack, Ceiling, Table, Credenza, Lectern, Wall, Floor box, Head end…) is guessed Inside room, so `Large Conference\Display` and `Large Conference\Rack` fold into one **Large Conference** location.
- D-Tools locations that fold together form one **drawing location**, which becomes one typical. Each has a prefix (LCR, editable), a name, a building and a **Typical of N**. N is read from the name when it is spelled out ("(Typical of 5)"); other forms ("Typ. 5", "(x5)") are a guess marked *verify*; with nothing, N = 1.
- **✓ / ✗ on every drawing location.** ✓ validates it and creates its typical. ✗ moves it to **Excluded locations** (Labor and Services, Technical Services…); its lines drop out of the BoM steps and the scrub (excluded reason `location`) and it can be restored at any time. Nothing is pre-checked; a "Verify all spelled-out matches" button checks the exact ones. **Next** needs a ✓ or ✗ on every location.
- **Add location** needs a D-Tools target: an existing D-Tools location (sublocations included) or a new path of up to 5 levels, saved for the Phase 2 push (`dw_typicals.dtools_is_new`) so new items don't land unassigned.
- **Rooms are generated, never entered here.** Typical of 5 with prefix LCR → typical `LCR` and rooms `LCR1`–`LCR5` (Typical of 1 → one room named after the location). Rooms & Typicals groups rooms under their typical, where engineers type the real room numbers and names.

**Step 2: BoM.** The BoM lines module (create references from lines, tag prefixes, keep / remove, excluded list), without placing: placements are written at Generate.

**Step 3: Misc.** Each D-Tools misc line, with its location mapped automatically through step 1 (changeable). ✓ makes a misc group in that location at Generate. ✗ keeps it out of the scrub for that location only (a location-scoped `not_drawn_keep` mark).

**Step 4: Verify / Generate.** One block per drawing location: the rooms to create, each reference with the quantity it will be placed with next to the D-Tools quantity there, the misc groups, and the D-Tools lines in that location that were not turned into references. **Generate** writes the rooms, placements (D-Tools qty per location ÷ the typical's rooms, exact shares allowed) and misc groups, sets the set to `in_progress` and opens the Log.

**Re-running setup.** A **Setup** button reopens the wizard after Generate. D-Tools locations that are new since the last run show up as unverified and must be ✓ / ✗ before Generate. Generate only adds (missing rooms when N grew, placements for references that have none, new misc groups); it never deletes what is already placed.

**Why it matters for the scrub:** every placement now maps to a D-Tools location by construction, so the per-location breakdown (D-4) is always available.

**Data (`add_drawings_setup_wizard.sql`):**
- `dw_sets.status` gains `setup`; `dw_sets.setup` (jsonb: wizard step, misc ✓ / ✗, last generated) and `generated_at`.
- `dw_location_map`: one row per D-Tools location in the set: `dtools_location` (FullName), `segment_roles` (text[]), `status` (`pending` / `verified` / `excluded`), `typical_id`. The scrub reads it to fold lines into their drawing location and to exclude ✗'d locations.
- `dw_typicals.dtools_is_new`: the D-Tools target is a path that doesn't exist in D-Tools yet.
- `dw_dtools_line_marks.location`: a mark that applies only in one D-Tools location (misc ✗).

### 7.1 Log (default tab) — proposed layout to vet

The replacement for the engineer's spreadsheet.

- **Left rail**: sheet list with status dots (not started / in progress / done). Clicking a sheet filters the grid to what's on it. A "Mark sheet done" button.
- **Main grid**, one row per reference item, grouped under its reference:

  | Ref | Description | Manufacturer | Model | Qty each | Placed in | Sheets | Catalog | Code | Notes |
  |---|---|---|---|---|---|---|---|---|---|
  | TV1 | Flat Panel Display, 85" | Sony | FW-85BZ40H | 1 | MR1 ×12 | AV115, AV402 | current | VAL | |
  | TV1 | Display mount | RP Visual Solutions | RPWM-32MAXBF-XMS-UNV | 1 | MR1 ×12 | AV402 | current | VAL | |
  | BB1 | Back box | (picked) | (picked) | 1 | MR1 ×12 | AV402 | current | REP | replaces discontinued X |

  The engineer's color codes become **scrub-code chips** (VAL green, ADD/REP/QTY amber, REM red, OFE/BBO grey, MISC blue). "Placed in" summarizes placements (typical × room count, or room numbers).
- **Adding a product**: catalog search (`LocationProductPicker`). If the product is discontinued, the row turns red and a **Replacement** sub-row opens: pick the substitute, choose a reason, and both rows are coded REP.
- **"BoM lines not on drawings yet" side panel**: the live D-Tools lines not yet matched to any reference. The engineer can assign one to a reference (it becomes a VAL candidate), mark it "not drawn, keep" (license, spare), or leave it pending. This is the "already in the BoM" half of today's color coding.
- **Validate**: checking a row records `validated_by/at` and the catalog status at that moment.
- **Keyboard-first**: tab between cells, Enter adds a row under the same reference, paste rows from Excel into the grid.
- **Filters**: by sheet, typical, room, code, "not validated".
- **Misc materials**: a "Misc" group at the bottom (misc refs with no tag), placed per room, per typical or project-wide.

### 7.2 Rooms & Typicals

- Typicals list (code, name, room count).
- Room schedule grid: building, room number, room name, typical, plan / RCP / schematic refs ("01 - AV115"), D-Tools location, remarks.
- Typicals and rooms come from the setup wizard (§7.0); rooms are grouped under their typical to fill in real room numbers and names. Paste from Excel still works. (The `wiki_rooms` seed was removed in round 3.)
- "Typical of 1" toggle for room-by-room projects: creates one single typical per room automatically.

### 7.3 Sheets & Revisions

- Sheet list (number, title, type, status, latest revision); paste a sheet index from Excel to seed it.
- Revision list (rev, date, description, issued for, sheets touched).

### 7.4 Scrub

- **Generate scrub report** (allowed anytime; Pending shrinks as sheets are marked done).
- Run history (like `CatalogCheckHistory`): per run, New / Still open / Resolved per line.
- **Send to pre-sales**: notifies the project's pre-sales engineer (existing `NotificationBell`) and, in Phase 2, publishes the Internal change order.
- PDF export.

### 7.5 Pre-sales review

- Opens on the Changed section only.
- Per line: approve / reject / needs info, with a note. Rejected and needs-info lines go back to the post-sales engineer.
- In Phase 2 the action happens in SI on the change order; this view then shows the status read back from synced `change_order_items` (§8 Phase 2).

### 7.6 Exports (Phase 3)

Buttons for the schedule workbook and the wire list (§8 Phase 3).

### 7.7 Wiki

A **BoM Scrub** card on `ProjectWiki.tsx` showing the latest run's counts, status and a link to the report. Each approved change also writes a `wiki_decisions` row (kind `deviation_accepted`, `source_ref` = sheet numbers, detail = the scrub line and notes), so wiki search finds it.

---

## 8. Phases

### Phase 1: Drawing log + scrub report (beta)

- Migrations for §5.1 and §5.2.
- Edge function **`drawing-scrub`**: reads the live D-Tools project with the existing helper, runs `catalog_match`, computes §6.2, saves `dw_scrub_runs`.
- Screens §7.1–7.5 and the wiki card §7.7. Pre-sales review happens **in Project Tools**; nothing is written to D-Tools yet.
- PDF export of a run.

**Why no D-Tools writes in Phase 1:** beta proves the report is right (matching, Pending vs REM, not-drawn lines) before it creates change orders in SI.

### Phase 2: Internal change order in D-Tools

Depends on the sandbox test in §12.

**Approved-only guard (Seth, 2026-12-15).** D-Tools only allows change orders on an **Approved** project. On a project that isn't approved (Budgetary, Quoted…), a published deletion removes the line **immediately**, with no revision and no one reviewing it. On an approved project, a pending change order shows the line struck through until a person approves the CO in SI. Approval is usually set well before the scrub, but it can be forgotten or skipped. So:
- `dtools-scrub-co` re-reads the live project (`GET /SI/Subscribe/Projects`) immediately before publishing and refuses unless `Project.Approved === true`. A missing or unreadable field counts as not approved (fail closed). It never trusts the run's snapshot or our `projects.phase`.
- The refusal is shown on the Scrub tab: "D-Tools project isn't Approved. Mark it Approved in D-Tools, then push again." Nothing is sent, not even the CO header.
- The scrub run records the D-Tools approval state it saw (`result.meta.dtoolsApproved`, built in Phase 1), and the Scrub tab warns before **Send to pre-sales** when it's false, so the gap is caught early.
- No path ever publishes a removal (`COChangeTypeId: 2`, or a quantity reduction) outside a change order, including the fallback below.

- Edge function **`dtools-scrub-co`**:
  1. `NewChangeOrder` with `TypeId: 1` (Internal), `IntegrationChangeOrderId = scrub-{set_id}` (one CO per set, updated on each run), `Name = "BoM Scrub — {set name} — Run {n}"`, `Notes` = summary counts + link to the run in Project Tools.
  2. `Publish/Projects/Update` with `NewProjectItems` for ADD / REP-add / QTY-up / MISC (`COChangeTypeId: 1`) and deletes for REM / REP-remove / QTY-down (`COChangeTypeId: 2`, `OriginalApprovedItemId` where the item is approved), each carrying the scrub note in a line custom field (`[SCRUB] TV1 · AV115, AV402 · MR1 ×12 · replaces X (discontinued) · note`).
  3. Save `co_message_id`; poll `PublishedMessageStatus` on page load, as Auto-Review does.
- Pre-sales reviews the change order in SI ("Update from Integration", then the CO). The pre-sales review screen becomes read-mostly and shows status from the synced `change_orders` / `change_order_items`.
- **Fallback if items can't be attached to the CO:** publish the CO header with the full line list in `Notes` (2,000 chars, truncated with a link) and push only the **new** items through `Update` flagged in the scrub custom field; pre-sales moves them into the CO in SI. Removals and quantity reductions are listed in the CO notes only and never published as deletions, since outside a CO they apply immediately. The approved-only guard applies here too.

### Phase 3: Exports for CAD and Excel

- **Schedule workbook** (`exceljs`), one tab per table, each table a **named range** (`SHEET_INDEX`, `REVISIONS`, `ROOM_SCHEDULE`, `EQUIPMENT_SCHEDULE`, `PREMADE_SCHEDULE`) so an AutoCAD **Data Link** survives re-exports. Columns match the LEGO set (§3.1). Font, column widths and header style set to fit the title block.
- Saved to the project's SharePoint Drawings folder under a **fixed filename** (`{project number} - Drawing Schedules.xlsx`), overwritten on each export, so the Data Link path stays valid. In AutoCAD LT: insert table → from data link → named range; after a re-export, update the data link.
- **Wire list export** in the current layout (§3.2) once Phase 4 data exists.

### Phase 4: Wire list import and cross-check

- Import a wire list in the standard layout: detect header rows, tabs, room/section header rows, `XXX.1` typical tabs.
- Checks:
  - devices not matching a drawing instance (`device_label` + `room.N`),
  - "Pre-Made Type X" values missing from the pre-made schedule,
  - signal types not in the legend list (suggest the code: "ETHERNET" → NET/LAN, "RS-232" → COM),
  - duplicate wire numbers within a room/section.
- **Pre-made quantities**: counts per pre-made type feed the scrub (drawing qty of H1 = wire rows of type H1, expanded across typical rooms), replacing hand counts.
- Optional later: a length column, then bulk cable footage per cable type into the scrub.

### Phase 5: CAD block generator

- **Index the shared block library** (location and naming §10 D-11): which catalog products already have a block.
- On a project, list products with **no block**.
- **Port template** per product (`product_ports`: name, signal type, direction, connector, group): an AI draft from the product's cut sheet in the cutsheet repository, corrected by an engineer once, stored on the catalog so it's reused company-wide. Ports also let the wire list check device ports later.
- **Generate a DXF block** in the library's style (layers, text style, attribute tags such as TAG / MFR / MODEL) from the port template; the engineer reviews and saves it to the library; `cad_blocks` records it.
- AutoCAD LT 2027 can insert a DXF as a block. LT has no .NET API; AutoLISP has been available in LT since 2024 (verify on 2027) if a helper routine is wanted.

---

## 9. Components touched

| Area | Change |
|---|---|
| `supabase/migrations/` | `add_drawings_log.sql` (§5.1), `add_drawing_scrub.sql` (§5.2); later `add_drawing_wires.sql`, `add_product_ports.sql` |
| `supabase/functions/drawing-scrub/` | New: live D-Tools read + comparison + run snapshot |
| `supabase/functions/dtools-scrub-co/` | New (Phase 2): change order + item publish, message tracking |
| `app/src/pages/DrawingsPage.tsx` | New page with tabs §7.1–7.6 |
| `app/src/components/drawings/` | Log grid, side panel, rooms/typicals, sheets/revisions, scrub view, review view |
| `app/src/lib/drawings.ts` | Data access |
| `app/src/utils/exportScrubPDF.ts`, `exportDrawingSchedules.ts`, `exportWireList.ts` | Exports |
| `app/src/components/wiki/` | BoM Scrub card |
| `Layout.tsx`, `ProjectOverview.tsx`, `App.tsx`, `config/featureFlags.ts` | Nav, overview tile, route, `FEATURES.drawings` |
| `mcp-server/` (optional, later) | `get_drawing_log`, `get_scrub_report` so agents can read the log |

---

## 10. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| D-1 | Where does pre-sales review happen once Phase 2 is live: in SI on the change order, in Project Tools, or both? | **SI is where they act** (Lee's process), Project Tools shows status read back from synced change orders. Phase 1 uses Project Tools review only. **Confirm with Lee.** |
| D-2 | One change order per set, updated on each run, or a new change order per run? | One per set (`IntegrationChangeOrderId = scrub-{set_id}`), so pre-sales has one place to look. Once pre-sales locks or approves it, the next run opens a new one. |
| D-3 | Which line custom field carries the scrub note? CF14 is Auto-Review's. | A separate text field (e.g. "Scrub Note"), so the two tools never overwrite each other. **Seth to pick the field number in SI.** |
| D-4 | Comparison grain: project totals or per D-Tools location? | Project totals by default; per-location breakdown when every room is mapped to a D-Tools location. |
| D-5 | Who can edit the log and send the scrub? | Post-sales engineers and admins edit and send; pre-sales engineers review; everyone on the project reads. |
| D-6 | Add a successor field to the catalog (`product_catalog.successor_product_id`)? | Yes, later: when an engineer picks a replacement for a discontinued product, offer "save as the catalog replacement" so the next project gets the suggestion. Ties into the parked discontinued-products overview work. |
| D-7 | Can the log be seeded from D-Tools, not just the side panel? | Offer "seed references from D-Tools" that creates untagged references per D-Tools location/system, for engineers who prefer to start from the BoM. Not in the first beta build. |
| D-8 | Is the scrub run allowed before every sheet is done? | Yes; Pending covers the gap. Sending to pre-sales requires every discontinued item resolved, and warns if sheets aren't all done. |
| D-9 | Draft log layout (§7.1) and code colors. | **Vet with the post-sales engineering manager** before build; tune in beta. |
| D-10 | What is the empty "ODBC" tab in the wire list workbooks for? | Ask the post-sales team; if it was a D-Tools data link, Phase 4 may replace it. |
| D-11 | Where does the shared block library live, and how are blocks named? | Needed before Phase 5: a folder path and a few sample blocks to copy the style from. |
| D-12 | Revision tracking: do revisions also need a "what changed" log per sheet (clouded items), or just the revision block? | Revision block + sheets touched for v1. |

---

## 11. Risks

- **Matching misses.** A drawing product and a D-Tools line may name the same product differently (model vs SKU, as with Biamp). `catalog_match` handles model → part → description; unmatched items show as ADD + REM pairs, which pre-sales would catch, but they'd be noise. Mitigation: a "same as" link the engineer can set between a drawing item and a D-Tools line, saved per project.
- **Typical/location mismatch** between the drawings and D-Tools. Mitigation: project-level totals by default (D-4).
- **D-Tools CO item attachment unknown** (§3.3). Mitigation: sandbox test first; documented fallback in Phase 2.
- **Adoption.** If logging feels slower than the private spreadsheet, engineers won't use it. Mitigation: keyboard-first grid, paste from Excel, the side panel doing the BoM cross-check for them, and a beta with one engineer on a live project.
- **Published changes require a check-in in SI** before they show (`dtools-review-notes/index.ts:9-12`). Pre-sales needs to know to open the project's "Update from Integration" screen.
- **Approved / locked projects**: `Update` behavior on approved projects is untested (open item in `dtools-price-pushback-feasibility.md`). Post-sales projects are usually approved, which is exactly why the CO route matters.
- **Project not marked Approved in D-Tools** (forgotten or skipped): deletions would apply immediately with no revision. Mitigation: the approved-only guard in Phase 2 (fail closed, live check right before publishing) and an early warning on the Scrub tab.

---

## 12. Verify before building

D-Tools sandbox test, on **Test Review Flow** (projects.id `610f09f5-b4ad-48d6-b6e4-e4deb9d7c601`, linked to D-Tools). Each publish needs Seth's OK.

1. `NewChangeOrder` with `TypeId: 1`, a test `IntegrationChangeOrderId`, name and notes. Confirm an Internal CO appears in SI after check-in.
2. `Update` with one `NewProjectItems` entry, `COChangeTypeId: 1`, on an **approved** test project. Find out where it lands: on the project, on the open CO, or in "Update from Integration" for a person to place.
3. Look for an undocumented link field (e.g. a CO id on the item) in the Swagger/Scalar reference (`/SI/swagger`, `/SI/help`); if none, ask D-Tools support how integrations add items to a specific change order.
4. `COChangeTypeId: 2` with `OriginalApprovedItemId` for a removal. Confirm SI shows it as a deletion on the CO.
5. Re-send step 1 with the same `IntegrationChangeOrderId`. Confirm it updates, not duplicates.
6. Confirm the scrub note custom field (D-3) shows on CO lines in SI.
7. Confirm our sync reads the CO back into `change_orders` / `change_order_items` with Internal category and Added/Removed types.
8. On a project that is **not** Approved (e.g. Test Review Flow, currently Budgetary): send `NewChangeOrder` and record the exact error D-Tools returns, so the guard's message can match it. Do **not** send any removal there: per Seth, it would delete the line immediately.
9. Confirm `Project.Approved` in the `Subscribe/Projects` payload flips when the project is marked Approved in SI (after check-in), so the guard reads the real state.

Also before Phase 1:
- Vet §7.1 with the post-sales engineering manager.
- Pick one live project and one engineer for beta.

---

## 13. Beta checklist (for the post-sales engineering manager)

- [ ] Does the log grid have the columns your engineers actually track? What's missing, what's never used?
- [ ] Do the scrub codes cover every case you hit? Any to add, merge or rename?
- [ ] Is "typical of 1" natural for room-by-room projects?
- [ ] Is the "BoM lines not on drawings yet" panel how you'd want to work through the BoM?
- [ ] Are Validated / Changed / Pending the right buckets for pre-sales?
- [ ] Do the exported schedules drop into the title block without reformatting?
- [ ] After one full project: time spent logging vs time pre-sales saved on final BoM validation.

---

## 14. Rough effort

| Phase | Scope | Estimate |
|---|---|---|
| 1 | Data model, log, rooms/typicals, sheets/revisions, scrub function, report, pre-sales review, wiki card, PDF | 2–3 weeks |
| 2 | Sandbox test, change order publish, status read-back | 1 week after the test answers §3.3 |
| 3 | Schedule workbook with named ranges, SharePoint save, wire list export | 3–4 days |
| 4 | Wire list import, checks, pre-made quantity rollup | 1 week |
| 5 | Library index, port templates with AI draft, DXF generator | 2–3 weeks; depends on D-11 |
