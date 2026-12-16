# Estimating (pre-sales) — Plan and Data Spec

**Status:** DRAFT for Seth's review, 2026-12-15. No code yet.
**Branch:** `feature/estimating` (cut from `feature/drawings-bom-scrub` at `a17f29a`).
**Goal:** the team can quote inside Project Tools, push the estimate to D-Tools, and keep the two in sync both ways, so the IC can estimate in either tool. Estimating later becomes the permanent home of the Project Quote section. **The Project Quote section on Project Overview stays untouched for now.**

---

## 1. What we reuse

| Need | Existing piece | Notes |
|---|---|---|
| Wizard → module pattern | `DrawingsPage.tsx`, `SetupWizard.tsx`, `dw_sets.setup` jsonb, `status='setup'` | Same shape: a `setup` state persists the step; "Generate" flips status and opens the tabs. Tab held in `?tab=` like Drawings. |
| Tool tile | `ProjectOverview.tsx` `preItems` (Pre-Sales group, with Auto-Review, Bid Leveling and RFIs) → `handleOpenTool` → route in `App.tsx` | New tile **Estimating**, route `projects/:id/estimating`, flag `FEATURES.estimating` (admin preview first, like Drawings). |
| Inline catalog search | `components/drawings/CatalogProductSearch.tsx` → RPC `search_catalog` (trigram index, 250 ms debounce) | The RPC already returns cost, unit_price, priced_from, price_date, part_number and preferred vendor. Move the component to `components/shared/` and reuse it. |
| Location paths | `lib/drawingSetup.ts` (base + up to 5 sublocations, `\` separator, "Typical of N" parser) | Reuse the path helpers so Drawings and Estimating name locations the same way D-Tools does. |
| Roles | `project_member_roles` (`pre_sales_engineer`), `has_project_role()` | The pre-sales engineer comes from here. There is no salesperson role (see §8). |
| Pure calc module + fixture tests | `drawing-scrub/compare.ts` + `scripts/drawing-scrub-fixtures` | Same approach for `lib/estimating/calc.ts`, shared by the UI, the CSV export and the push function. |
| D-Tools reads | `dtools-project-lookup` (unaggregated `?id=` gives `SIItemId`, `ItemLaborTypes`, `Locations[]`) and `transform.ts` | Reuse for "Sync from D-Tools estimate". |
| D-Tools writes | `dtools-review-notes` (`Publish/Projects/Update`, message status polling, field whitelist) | Proven for updates. Creating projects and adding items has **not** been tested yet (§10). |
| Review queue | `review_runs` / `ReviewQueue.tsx` (manager queue) | Estimate approvals surface here in Phase 6. |
| Uploads | `lib/rfiAttachments.ts` pattern (private bucket + signed URLs) | For the required custom-product quote file. |

---

## 2. User flow

### 2.1 Entry
Project Overview → Pre-Sales → **Estimating** tile. With no estimate yet the page shows two buttons:

- **Start a new estimate** → wizard (§2.2).
- **Sync from D-Tools estimate** → pick the linked D-Tools project (or search D-Tools projects, reusing `dtools-list-projects`). The app reads it and builds the estimate: header, locations, every line with its `SIItemId`, labor, calculated items, travel and warranty. It skips the wizard and lands on the Equipment tab. This is also how an estimate started in D-Tools comes into the app.

### 2.2 Wizard step 1: Project information

| Field | Required | Prefill order (first non-empty wins) |
|---|---|---|
| Client name | Yes | SF Opportunity → Account.Name · `projects.client` · D-Tools `Client` |
| Project name | Yes | SF Opportunity.Name · `projects.name` |
| Estimate number | Yes | SF `Estimate_Number__c` · `projects.number` |
| Salesperson | Yes | SF `Sales_Rep__r` (name + email) · D-Tools `SalesRep` |
| Pre-sales engineer | Yes | `project_member_roles` pre_sales_engineer · SF OLI `Estimator__c` · D-Tools `Designer` |
| Site address | Yes | D-Tools `SiteAddress` (if linked) · SF Account.ShippingAddress · `projects.address` (free text, parsed) · manual. **SF has no job-site field** (§8.1) |
| Billing address | Yes | SF Account.BillingAddress · D-Tools `BillingAddress` |
| Business unit | Yes | SF `Business_Unit__c` (region) · D-Tools CF27 · `projects.business_unit`. Plus **Branch** (office), from SF `Branch__c` (§8.1) |
| Client contact | No | SF `Account_Contact__r` (Contact: name / email / phone) · `Contract_Contact__r` · D-Tools `Contacts[]` |

- Each field shows a small source chip (SF / Project / D-Tools / Manual). A **Refresh from Salesforce** button re-pulls; it never overwrites a field the user typed without asking.
- Addresses are stored structured (street1, street2, city, state, zip, country), in the same shape as D-Tools `SiteAddress`. The ZIP drives GSA lookups and D-Tools tax.
- Choosing the pre-sales engineer here also writes the `pre_sales_engineer` role on the project if it is empty.

### 2.3 Wizard step 2: Locations
- A tree editor: base location plus up to **5 sublocation levels** (e.g. `Building A \ 2nd Floor \ 236 - Md Conference`).
- Each location has a **Typical of** toggle and count N (default 1). Equipment in a typical is entered **per room**, and totals multiply by N (see **D-4**).
- Note on the step: *"Locations can be changed at any time from the Locations tab."*
- Buttons: **Back · Skip · Generate estimate**. Skip creates no rooms; equipment can still go into a default "Room" location until locations exist.
- Two system locations are always created and hidden from the tree: **Labor and Services** (project labor, warranty) and **Technical Services** (travel). This matches the business-unit templates, where real projects carry Premier Protect, Subcontractor and Equipment Rental in Labor and Services and the travel lines in Technical Services.

### 2.4 Generate estimate
- Creates the estimate.
- Seeds each location's four labor rows (Bench, Cabling, Commissioning, Programming at 0), its Misc and S&H calculated items, the two warranty lines, and the project labor placeholders.
- Opens the Equipment tab.

---

## 3. The module

**Header** (sticky): ProjectHeader + PhaseRibbon "Pre-Sales · Estimating", then a totals strip showing Equipment, Labor, Calculated, Travel, Project labor, Warranty, **Total cost / price / margin / hours**. It also shows a D-Tools sync badge: Not linked · In sync · Local changes · D-Tools changed · Conflict.

**Tabs:** Equipment · Labor · Locations · Calculated Items · Travel · Project Labor · Warranty. (A Sync / History tab arrives in Phase 4.)

### 3.1 Equipment
- Grouped location by location, using the frozen-column grid style from `LogGrid`. Each group has a subtotal; typicals show "per room × N".
- **Columns:** Manufacturer · Model · Part # · Description · Qty · Unit cost · Margin % · Unit price · Ext. price · Priced from · Priced date · OFE · Excl. calc · Optional · Labor (summary chip, edited on the Labor tab) · Attachment.
- **Add line:** the inline catalog search in the Model cell. Picking a product fills manufacturer, model, part #, description, unit cost, unit price (or margin from the BU default), priced from and priced date from `search_catalog`. The vendor price list rows (`product_vendor_pricing`) can be shown in a popover to choose a cheaper source.
- **Custom product** (not found in the catalog): one click turns the line into a custom line. Then manufacturer, model, unit cost, margin, unit price, priced from and priced date are all **required**, and a **PDF quote or a portal screenshot** (PDF / PNG / JPG) must be uploaded. The line shows "Needs manager approval" until approved (§9).
- **Margin ⇄ price:** editing either one recomputes the other: price = cost ÷ (1 − margin).
- **Flags:**
  - **OFE:** cost and price forced to $0. Install labor still applies.
  - **Exclude from calculations:** the line counts in totals but not in the Misc, S&H or Premier Protect bases.
  - **Optional:** shown in the quote if wanted, but left out of location and project subtotals and out of the calculated bases.

### 3.2 Labor
**Section A: item labor.** One row per equipment line (grouped by location):
- Each row lists one or more labor entries: labor type, a labor summary (short text), and time per unit.
- Time is entered as `1h 30m`, `90m` or `1.5` (hours). There are no seconds; minutes are the smallest unit.
- Every equipment line must have labor quoted. A line with no labor fails validation unless it is explicitly marked "No labor" (e.g. OFE accessories), which is a visible choice.
- A **ⓘ** icon on each row opens the **labor guidelines** table: the install table from the bid pipeline rules (§1 of `labor-estimating-rules.md`, e.g. display <85" 6 h, ≥85" 10 h, mount 2 h, ceiling speaker 1 h, small rack 4 h, VC system 4 h…).

**Section B: location labor.** For each location, rows for **Bench Testing, Commissioning, Programming, Cabling**:
- Each is adjustable in hours and minutes, defaults to 0, and is always present (a zero row means "evaluated, none needed", the same rule the pipeline uses).
- A **Show equipment summary** toggle lists the location's equipment (qty, mfr and model, grouped by kind) so the engineer can decide.
- Each row has a ⓘ tip with the matching guideline:
  - Bench: 1 h per 2 smart devices, 4 h / 8 h per small / large rack, 0.25 h per display.
  - Commissioning: room-class table.
  - Programming: UI pages × 4, plus config 4 h / 8 h, plus DSP 4 h / 8 h.
  - Cabling: per display, camera, speaker and mic, plus field-terminated runs × 2 and rack × 2.
- Rule-driven suggestions come later. For now the guidelines are tips only.

**Labor rates.** Cost and price per labor type, **per region**, seeded from Settings and copied onto the estimate at Generate. A **Labor rates** panel (button in the Labor tab header) shows the estimate's rates and lets the engineer edit any rate. An edited rate shows an orange dot next to the region value. It passes auto-review but **needs manager approval** to go to the client (D-9), and **Reset to region rates** undoes it. A rate change reprices every labor line of that type on the estimate. Real projects show different rates by BU and template (e.g. Travel Hours $50.05/$95 vs $55/$100; Mobilization $50.05/$95 vs the rules' $51.55/$97.85), so the existing `labor_rates` table (price only, no BU) is not enough. Details in §5.

### 3.3 Locations
The same tree editor as the wizard, plus:
- rename, move, reorder and delete (delete is blocked while the location holds lines, with an option to move them first)
- change the Typical count
- add new locations

Renaming a linked location is pushed to D-Tools on the next sync.

### 3.4 Calculated Items
One row per location for each item, editable here, with a **Reset to default** button.

| Item | Default cost | Default price |
|---|---|---|
| Misc (MHCC) | 5% × location equipment cost | cost ÷ (1 − 30%) |
| Shipping & Handling | 5% × location product price | 6.5% × location product price (≈ 23.08% margin) |

- While an item stays at its default it passes auto-review. Any change sets `is_modified` and requires manager approval.
- The defaults live in settings (`review_config` keys), not in code.
- Exact base definitions are in §4 (**D-6**: equipment only).

### 3.5 Travel (calculator)
Detailed in §7. It produces the standard D-Tools travel lines in Technical Services: Airfare, Hotel, Per Diem, Rental Car, Mileage, Travel Hours.

### 3.6 Project Labor
Lines in Labor and Services:
- **Engineering, Mobilization, Training:** hours × BU rate. The ⓘ tips show the engineering and mobilization tiers by project value and the training rule (2 / 4 / 8 h by number of room types).
- **Equipment Rental, Subcontractor:** fixed cost plus margin (or price). Optional quote attachment.
- **Add other** (Permits, etc.).

These match the exact `Model` strings the GM Form already keys on (`gm_model_*` settings), so the GM Form keeps working once the estimate is in D-Tools.

### 3.7 Warranty
- **Workmanship warranty:** always included and cannot be removed. A $0 line ("built into final price").
- **Premier Protect:**
  - On by default: cost = 5.75% × total product price, price = 19.17% × total product price (70% margin). This matches the real projects checked (TestProject 510.90 / 1,703.30).
  - Can be switched off ("Not included"), which records who and when. Switching it off needs manager approval (**D-8**).

---

## 4. Calculation rules (`lib/estimating/calc.ts`, pure, fixture-tested)

Definitions per location *L* (a typical multiplies line quantities by N):
- `extCost(line) = qty × N × unit_cost`; `extPrice` likewise.
- **Product lines** are equipment and custom lines, **not** OFE (already $0) and **not** Optional.
- `equipCost(L)` = Σ extCost over L's product lines where `exclude_from_calcs = false`. `equipPrice(L)` likewise.
- Misc: cost = `misc_cost_pct × equipCost(L)`; price = cost ÷ (1 − `misc_margin`).
- S&H: cost = `sh_cost_pct × equipPrice(L)`; price = `sh_price_pct × equipPrice(L)`.
- Premier Protect: base = Σ over all locations of `equipPrice(L)`, with Misc and S&H **not** included (**D-6**, answered). Cost = 5.75% × base; price = 19.17% × base.
- Location subtotal = product lines + location labor + Misc + S&H. Optional lines are **excluded** and shown separately as "Optional (not in total)".
- Labor line: hours × rate. Item labor = Σ(entry hours × qty × N) × rate for its type.
- Rounding: money is stored to 4 decimals (D-Tools stores e.g. 2571.4286) and displayed to 2. Margin is derived, not stored.
- **D-Tools labor adjustment:** D-Tools applies a project-level labor adjustment (TestProject: 2 h × 2 qty = 4 h shows `TotalHours` 4.12, i.e. 3%). The calculation needs a `labor_adjustment_pct` per BU template so totals tie to D-Tools (**D-9**).

The same module computes the rows for the CSV export and the push payload, so the UI, the export and D-Tools can't drift apart.

---

## 5. Data spec

Prefix `est_`. Every table has `project_id`, RLS through `est_can_view(project_id)` (project member or admin) and `est_can_edit(project_id)` (`has_project_role(project_id,'pre_sales_engineer')` or admin; **D-10**), plus the `created_at/by` and `updated_at/by` stamps used by the `dw_` triggers. **No foreign keys to `project_bom_items`** (it is rebuilt on every sync), and **no profile FKs next to `project_members` FKs** (PGRST201).

### 5.1 `est_estimates`
One row per estimate, with room for revisions later.

| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| project_id | uuid → projects | One live estimate per project (D-2): unique index on `project_id` where not archived |
| revision | int default 0 | Later: a revision = a frozen copy. D-Tools has a `Revision` field |
| status | text | `setup` · `draft` · (later) `in_review` · `approved` · `sent` · `won` · `lost` |
| setup | jsonb | Wizard step and draft values (same as `dw_sets.setup`) |
| client_name, project_name, estimate_number | text | Required |
| salesperson_name, salesperson_email, salesperson_sf_user_id | text | No app login needed |
| presales_engineer_id | uuid | profile id (no FK, per the PGRST201 rule) |
| site_address, billing_address | jsonb | `{street1, street2, city, state, zip, country}` |
| business_unit | text | Region (Southeast / Southwest / Northeast / Mid-Atlantic / Louisiana), from SF `Business_Unit__c`. Decides the D-Tools template and labor rates |
| branch | text | Office, from SF `Branch__c`. Travel origin and the 50-mile check |
| client_contact | jsonb | `{name, email, phone, sf_contact_id}`, optional |
| field_sources | jsonb | `{client_name:'sf', …}` for the source chips |
| sf_opportunity_id | text | Shared with intake auto-triage (§8) |
| rates | jsonb | Labor rates and calc defaults in use on this estimate: `{labor:{Install:{cost,price,seed_cost,seed_price}…}, labor_adjustment_pct, calc:{…}}`. Seeded from Settings at Generate; `seed_*` kept so an edit is detectable (needs approval) and "Reset to region rates" works |
| dtools_project_id | text | SI project GUID once linked |
| dtools_location_root | text | Optional parent path if the estimate lives under a location |
| dtools_linked_at, dtools_last_pull_at, dtools_last_push_at | timestamptz | |
| dtools_approved | bool | Last seen `Project.Approved`; when true, the estimate locks (§6.5) |
| generated_at | timestamptz | |

### 5.2 `est_locations`

| Column | Type | Notes |
|---|---|---|
| id, estimate_id | uuid | |
| parent_id | uuid null → est_locations | Depth check: base plus at most 5 levels |
| name | text | Display name, without the "(Typical of N)" suffix (added on push) |
| typical_count | int default 1 | N |
| kind | text | `room` · `labor_services` · `technical_services` (the last two are system, hidden) |
| sort_order | int | |
| dtools_location_id | text | D-Tools `Locations[].Id` |
| dtools_full_name | text | Last synced FullName, used for matching when the id is unknown |

### 5.3 `est_items`
**One row = one D-Tools line.** This is deliberately a single table, to mirror the D-Tools item list so push and pull map 1:1.

| Column | Type | Notes |
|---|---|---|
| id, estimate_id, location_id | uuid | |
| role | text | `equipment` · `custom` · `location_labor` · `project_labor` · `calc_misc` · `calc_sh` · `travel` · `warranty_workmanship` · `warranty_protect` |
| dtools_type_id | smallint | 1 Product, 2 Labor (system lines are `TypeId 2, LaborType 'Item'`; S&H and MHCC are `TypeId 1`) |
| labor_type | text | Location and project labor rows: Bench / Cabling / Commissioning / Programming / Engineering / Mobilization / Training |
| catalog_product_id | uuid null | No FK (the catalog is rebuilt by import), checked in the app |
| manufacturer, model, part_number, description | text | |
| qty | numeric(12,4) | **Per room** in typicals (×N on push, **D-4**); hours for labor rows |
| unit_cost, unit_price | numeric(14,4) | Margin is derived |
| priced_from | text | Vendor |
| priced_on | date | Pushed to CF1 as "Vendor M-D-YY" (the existing convention, e.g. `Legrand 2/2026`, `Almo 2-12-26`), parsed back on pull |
| is_ofe, is_optional, exclude_from_calcs, non_billable | bool | |
| no_labor | bool | Explicit "no labor needed" |
| calc | jsonb null | Calculated items: `{base:'equip_cost', cost_pct:0.05, margin:0.30}`, with `is_modified` derived against settings |
| included | bool default true | Premier Protect off switch |
| attachment_path | text null | Custom-product quote (private bucket `estimate-quotes`) |
| approval_status | text | `not_required` · `pending` · `approved` · `rejected`, with `approved_by`, `approved_at`, `approval_note` |
| travel_ref | uuid null | Which travel calculator entry generated it |
| phase, system_ref | text | Carried from D-Tools so a pull and push round trip doesn't lose them |
| sort_order | int | |
| **dtools_si_item_id** | text | Round-trip key |
| dtools_base | jsonb | Field values at the last successful sync (the "base" for the three-way merge) |
| dtools_synced_at | timestamptz | |
| dtools_extra | jsonb | Every other D-Tools field we don't model (CustomFields, Category, Vendor, SystemId…), sent back untouched |

### 5.4 `est_item_labor`
Item labor entries, matching D-Tools `ItemLaborTypes[]`.

| Column | Type | Notes |
|---|---|---|
| id, item_id | uuid | |
| labor_type | text | Install, Programming… |
| hours_per_unit | numeric(10,4) | Canonical, and lossless against D-Tools (e.g. 24.72). The UI enters and shows h/m |
| summary | text | The labor summary |
| sort_order | int | |

### 5.5 Supporting tables
- **`est_labor_rates`:** `business_unit, labor_type, unit_cost, unit_price, tier ('standard'|'reduced'), active`. Seeded from the rules (Standard $60.30 / $145, Reduced $51.55 / $97.85) and adjusted per BU in Settings.
- **`est_travel`:** one row per travel block: `{label, origin_office, destination_zip, people, trips, nights, days, flights, flight_class, rental_days, miles, travel_hours, inputs jsonb, gsa jsonb}`. Generates and updates its `est_items` (role `travel`).
- **`gsa_perdiem_cache`:** `fiscal_year, zip (or DID), city, state, lodging_by_month jsonb, mie, first_last_day_mie, fetched_at`.
- **`est_sync_runs`:** `direction (pull|push|import|export_csv), status, message_id, started_at, finished_at, summary jsonb, conflicts jsonb, payload_snapshot jsonb`.
- **Settings (`review_config` keys):** `est_misc_cost_pct 0.05`, `est_misc_margin 0.30`, `est_sh_cost_pct 0.05`, `est_sh_price_pct 0.065`, `est_protect_cost_pct 0.0575`, `est_protect_price_pct 0.1917`, `est_default_margin 0.30`, `est_travel_margin 0.20`, `est_mileage_rate` (with effective date), `est_airfare_east 300`, `est_airfare_west 600`, `est_rental_car_day`, and BU office addresses.

---

## 6. D-Tools mapping and two-way sync

### 6.1 Field map

| App | D-Tools |
|---|---|
| estimate_number / project_name / client_name | `Number` / `Name` / `Client` |
| salesperson_name | `SalesRep` |
| presales engineer | `Designer` |
| site / billing address | `SiteAddress` / `BillingAddress` (same structure) |
| business_unit | Template + project CF27 Subsidiary |
| client_contact | `Contacts[]` |
| est_locations | `Locations[]` (`Id`, `Name`, `FullName` with `\`, `ParentId`); a typical's name gets " (Typical of N)" |
| item manufacturer / model / part / description | same names |
| qty | `Quantity` (× N for typicals) |
| unit_cost / unit_price | `UnitCost` / `UnitPrice` |
| priced_from + priced_on | `CustomField1` |
| is_ofe / is_optional / non_billable | `IsOfe` / `IsOptional` / `IsNonBillable` |
| exclude_from_calcs | D-Tools' native per-line "exclude from calculations" setting. The Subscribe payload doesn't show it under any field name, so test T8 finds which API field reads and writes it |
| est_item_labor | `ItemLaborTypes[{Name, Hours}]` / `LaborTypes` |
| location labor | `TypeId 2` labor row with `LaborType` = Bench/… in the room |
| project labor, Premier Protect, Equipment Rental, Subcontractor | `TypeId 2, LaborType 'Item'`, Manufacturer `Instrata`, Model = the exact string, in Labor and Services |
| travel | `TypeId 2, LaborType 'Item'`, Manufacturer `Instrata`, Model `Airfare`/`Hotel`/`Per Diem`/`Rental Car`/`Mileage`/`Travel Hours`, in Technical Services |
| Misc | `TypeId 1`, Manufacturer `Instrata`, Model `Miscellaneous hardware. cables, connectors`, Part `MHCC/SIF`, per room |
| S&H | `TypeId 1`, Manufacturer `Instrata`, Model `S&H`, per room |
| PT line id | Line **CF16** holding `est_items.id` (**D-5**). It keeps matching exact even when D-Tools reissues `SIItemId` |

### 6.2 Getting an estimate into D-Tools (first push)
Two paths, run in this order:
1. **CSV export (Phase 2, proven).** Generate the 24-column D-Tools import CSV (`labor-estimating-rules.md` §13) from `calc.ts`. The IC creates a blank project from the BU template and imports it. Then **Link** in the app: pull the new project and match lines to `est_items`, by PT line id if the CSV can carry a custom-field column (sandbox test T2), otherwise by location + mfr + model + qty. This records the `SIItemId`s.
2. **API create (Phase 5, after the sandbox tests).** The payload has `IntegrationProjectId` / `IntegrationClientId`, which points to the Publish API being able to create projects and clients from an integration. If T1 confirms it, "Push to D-Tools" creates the project straight from the app with `IntegrationProjectId = est_estimates.id`.

### 6.3 Pull (D-Tools → app)
- Read the unaggregated project (`?id=`).
- For each D-Tools line, find the matching `est_items` row: by `SIItemId`, then by PT line id, then by `OriginalApprovedItemId`.
- **Three-way compare per field:** local value vs `dtools_base` vs D-Tools value.
  - Changed only in D-Tools → apply it.
  - Changed only locally → keep it, pending push.
  - Changed on both sides to different values → **conflict**. The user sees a side-by-side list and picks a side per line or field.
- New D-Tools lines → added (role inferred from TypeId, LaborType and Model).
- Lines missing from D-Tools → listed as "Removed in D-Tools: remove here too?"
- Header and location changes follow the same rule.

**Caveat:** Subscribe only sees what was last **published/checked in** in SI. The UI says "D-Tools as of <PublishedOn>".

### 6.4 Push (app → D-Tools)
- `Publish/Projects/Update`:
  - `UpdateProjectItems` (by `SIItemId`, **always with a field whitelist**)
  - `NewProjectItems` (new lines, with location, labor and custom fields)
  - removals
- The call is asynchronous: store the `MessageId` and poll `PublishedMessageStatus`, as `dtools-review-notes` already does.
- If the project is checked out in SI, the update stays **Pending** until check-in. The badge shows "Waiting for D-Tools check-in".
- After status Imported, pull once to refresh `dtools_base` and pick up any new `SIItemId`s.

### 6.5 Guard rails (from the approved-only rules)
- **Before any push that removes or changes lines, re-read `Project.Approved` live and fail closed.** On an unapproved project, deletes apply immediately, with no revision.
- Once D-Tools says **Approved**, the estimate locks read-only in the app. Further changes become **change orders** (later phase), never direct edits.
- Recommended working habit, shown as a hint: *sync before switching tools*. The three-way merge still handles the case where both sides changed.

---

## 7. Travel calculator (GSA)

**Data sources**

| Item | Source | How |
|---|---|---|
| Hotel (lodging) | **GSA Per Diem API v2** (`api.gsa.gov/travel/perdiem/v2/rates/...`; lookups by ZIP, city/state; lodging varies **by month**) | Free api.data.gov key as a Supabase secret. Edge function `gsa-perdiem` with the cache table. Default destination = site ZIP. |
| Per diem (M&IE) | Same API, M&IE rate, plus the GSA first/last day amount (75%) | Toggle "Apply first/last day 75%" (default on). |
| Mileage | **GSA POV mileage rate**: 76¢/mile from 7/1/2026 (FTR Bulletin 26-03) | Admin setting with effective date (GSA has no API for it). Updated in January and midyear. |
| Airfare | No usable GSA API. City Pair fares are government-only, published as an annual data file | Defaults from the rules (East $300 / West $600 per person per flight), editable. Optionally import the annual City Pair file later as a benchmark only. |
| Rental car | No GSA rate | Setting, default $55/day (rules: $45–65). |
| Travel time | Labor | Hours × BU "Travel Hours" rate. |

**Inputs per travel block:** origin office (BU office list), destination (site address by default), people, trips, nights per trip, travel days, flights (yes/no and region), drive miles (manual in v1; routing API later, **D-11**), rental car days, travel hours per trip.

**Outputs** (each a D-Tools line, margin from `est_travel_margin` = 20%, matching real projects: Per Diem $75 → $93.75):
- Hotel = nights × people × trips × GSA lodging (month-weighted)
- Per Diem = days × people × trips × M&IE (first/last day rule)
- Airfare = people × flights × fare
- Rental Car = days × rate
- Mileage = miles × trips × GSA rate
- Travel Hours = hours × people × trips

**Travel trigger banner** (from the rules): shown when the site is more than 50 miles from the BU office, or when the estimate has any programming (any Programming hours on a location; **D-14**). It says "Travel likely required". It doesn't auto-add travel.

---

## 8. Salesforce prefill

Today **nothing from Salesforce reaches `projects`**. The sync engine goes Salesforce → monday only, and never reads Account, Contact or addresses.

**Proposal:** a new read-only edge function **`sf-opportunity`**, using the same integration-user client credentials the sync engine uses (stored as Supabase secrets).
- **Find the opportunity:** `projects.monday_presales_item_id` → `sf_link.sf_opportunity_id`. Fallback: search by `Estimate_Number__c`, then by name.
- **Read:** Opportunity `Name`, `Estimate_Number__c`, `Business_Unit__c`, `Branch__c`, `End_User__c`, `Sales_Rep__r.Name/Email`, `Account.Name`, `Account.BillingAddress`, `Account.ShippingAddress`, `Account_Contact__r` and `Contract_Contact__r` (Name, Email, Phone), and OLI `Estimator__c`.

### 8.1 What the org actually has (checked read-only, 2026-12-15)

The numbers below cover the 524 AV opportunities created in the last 365 days.

| Need | SF field | Filled | Notes |
|---|---|---|---|
| Estimate number | `Opportunity.Estimate_Number__c` (text) | 477 / 524 | `Quote_Number__c` also exists but isn't used. `Project_Name__c` exists but is empty (0), so use `Name` |
| Salesperson | `Opportunity.Sales_Rep__c` → User | 524 / 524 | Not `OwnerId` |
| Business unit (region) | `Opportunity.Business_Unit__c` (picklist) | 524 / 524 | Southeast · Southwest · Northeast · Mid-Atlantic · Louisiana |
| Branch (office) | `Opportunity.Branch__c` (picklist) | 524 / 524 | Charlotte, Raleigh, Charleston, Myrtle Beach, Trenton, NYC, Philadelphia, Richmond, Chantilly, Baltimore, Stuarts Draft, Chandler… This is the **travel origin** |
| Subsidiary | `Opportunity.Subsidiary__c` (Premiere, Net100, Kane Comm, Cable Solutions) | **0 / 524** | Not used on AV opportunities |
| Billing address | `Account.BillingAddress` | 232 / 524 have a ZIP | About 44%. Often missing, so it must stay editable |
| Site address | none. `Account.ShippingAddress` is the closest | 66 / 524 have a ZIP | **There is no job-site address anywhere on the Opportunity**, and no custom project or site object. Most estimates will need the site address typed in (or taken from D-Tools) |
| Client contact | `Opportunity.Account_Contact__c` → Contact | 280 / 524 (221 with email) | Best source. `Contract_Contact__c` → Contact as a fallback (191). Standard `ContactId` (12) and Contact Roles (13 opps) are barely used |
| End user | `Opportunity.End_User__c` (text) | 56 / 524 | Could fill the client name when the Account is a GC |
| Pre-sales engineer | OLI `Estimator__c` → User | Most recent AV lines have one | Also `Opportunity.Estimator_IDs__c` (text) |

**What D-Tools has:** CF27 "Subsidiary" on synced projects mostly holds the **region** (SE / SW / NE / MA), with branch in CF28 ("SE - Charlotte", "Raleigh, NC"…). A few hold Premiere, Kane or Cable Solutions. So in practice "Instrata business unit" = **region**, which Salesforce fills 100%. The estimate stores `business_unit` (region) and `branch` separately. Labor rates key on region, and branch drives the travel origin and the 50-mile check.
- **Store** `sf_opportunity_id` on the estimate now. The planned intake auto-triage work (Phase 1 of that spec) adds `projects.sf_opportunity_id`, and both reuse the same function, so it is built once.
- **Salesperson:** stored as name, email and SF user id on the estimate, not as a project role, since most reps don't use the app. Adding a `salesperson` project role later is cheap if wanted (**D-3**).

---

## 9. Review and approvals

Flags are computed from Phase 1 and shown inline. The manager queue comes in Phase 6.

| Condition | Auto-review | Manager approval to go to client |
|---|---|---|
| Custom (non-catalog) product **with** its quote file | Pass | **Required** |
| Custom product **without** a quote file | **Fail** (blocks review) | — |
| Calculated item still at default | Pass | — |
| Calculated item modified | Pass, flagged | **Required** |
| Equipment line with no labor and no "No labor" mark | **Fail** | — |
| Premier Protect switched off | Pass, flagged | **Required** (D-8) |
| Labor rate changed from its seeded region rate | Pass, flagged | **Required** (D-9) |
| Catalog line whose cost differs from the catalog / cheaper vendor exists | Reuse `catalogCheck.ts` rules (`CHEAPER_SOURCE`, `COST_MISMATCH`, `MISSING_PRICED_FROM`) | — |

Phase 6 adds an estimate `status` workflow (draft → in review → approved → sent). Approvals go into the existing Review Queue page, and approval decisions sync to D-Tools as line notes (CF14) where useful.

---

## 10. D-Tools sandbox tests (gate Phase 5, start early)

| # | Test | Why |
|---|---|---|
| T1 | Can `Publish` create a new project (and client) with `IntegrationProjectId`, from a BU template? | Decides API-create vs CSV-only for the first push |
| T2 | Does CSV import accept a custom-field column (PT line id, CF1 Priced From)? | Exact line matching after a CSV import |
| T3 | `NewProjectItems` with a `LocationId`, `ItemLaborTypes`, custom fields; a new location; a labor row; a `TypeId 2 'Item'` row | Adding lines from the app |
| T4 | Removing items and renaming locations through Update on an **unapproved** project | Delete semantics (they apply immediately) |
| T5 | Update on an **approved** / checked-out project | Lock behavior, Pending messages |
| T6 | Does `SIItemId` stay stable across edits in SI, revisions and check-in? | Round-trip identity |
| T7 | How S&H is computed and whether it's writable (calculated vs a normal `S&H` line), and the labor adjustment % per template | Totals must tie to D-Tools |
| T8 | Tick "exclude from calculations" on a line in SI, publish, and diff the Subscribe payload. Then try setting it through Update / `NewProjectItems` | Find the API field for the native exclude setting. If it isn't exposed, the app keeps the flag locally and the IC sets it in SI (fallback: CF17) |

Run them in the D-Tools sandbox, with Seth's OK on each, the same way as the scrub Phase 2 tests.

---

## 11. Phases

| Phase | Scope | D-Tools | Ships when |
|---|---|---|---|
| **0** | Sandbox tests T1–T8 · SF admin: Job Site Address field (D-1) · GSA API key | Sandbox only | In parallel with 1–2 |
| **1** | Tables + RLS · tile + route + flag · wizard (project info with SF prefill, locations, skip) · Locations tab · Equipment tab (catalog search, custom products + required upload, flags) · totals strip · `calc.ts` with fixtures | None | Admin preview |
| **2** | Labor tab (item labor + location labor + guideline tips) · Calculated Items · Project Labor · Warranty · auto-review flags · **D-Tools CSV export** | Export file only | A complete quote can go to D-Tools by import |
| **3** | Travel calculator + GSA function + cache + settings | None | |
| **4** | **Sync from D-Tools estimate** (import) · Link after CSV import · Pull with three-way merge and conflict UI · sync badge and history | **Read only** | Two-way starts working with the IC editing in D-Tools |
| **5** | Push: create (if T1) + Update / New / Remove, message polling, Approved guard | **Writes** (after the sandbox tests and Seth's OK) | Estimate in either tool |
| **6** | Status workflow, manager approvals in Review Queue | Notes to CF14 | |
| Later | Revisions · change orders (approved projects) · rule-driven labor suggestions · replace the Project Quote section · "add custom product to catalog" flow | | |

Each phase gets its own commits. Every migration, deploy, commit and push needs Seth's OK.

---

## 12. Decisions needed

| # | Question | My recommendation |
|---|---|---|
| **D-1** | ~~Where are the site address and contact in SF?~~ **Answered (§8.1):** contact = `Account_Contact__c` (fallback `Contract_Contact__c`). There is **no site address field**; Account Shipping is filled only 13% of the time. Add a Job Site Address field to the Opportunity in SF, or type it in the wizard? | Type it in the wizard for now (prefilled from D-Tools / Account Shipping when present), and raise a "Job Site Address" field on the Opportunity with the SF admin |
| **D-2** | ~~One or several estimates?~~ **Answered 12-15: one estimate per project.** A unique index on `(project_id)` among non-archived estimates; revisions (later) are copies of the same estimate. | — |
| **D-3** | ~~Salesperson storage?~~ **Answered 12-15:** name, email and SF user id on the estimate, from Opportunity `Sales_Rep__c`; no app login or project role. Pushed to D-Tools `SalesRep`. | — |
| **D-4** | ~~Typicals: per room or total?~~ **Answered 12-15: per room × N.** Qty is entered per room and pushed to D-Tools as qty × N. | Per room × N. On pull, divide by N, and flag lines that don't divide evenly |
| **D-5** | ~~Custom fields?~~ **Answered 12-15:** CF16 = PT Line ID. OFE, Optional and Exclude-from-calculations all use D-Tools' native per-line settings (no custom field). Exclude's API field is found in T8. | — |
| **D-6** | ~~Calc bases?~~ **Answered 12-15: equipment only.** Misc, S&H and Premier Protect bases = equipment + custom product lines, excluding OFE, Optional, Excluded-from-calcs, and the Misc/S&H lines themselves. Verify against D-Tools' own S&H math in sandbox test T7. | — |
| **D-7** | ~~OFE representation?~~ **Answered 12-15: real manufacturer/model + D-Tools `IsOfe` flag.** Convert to the `Owner Furnished [OFE]` convention only in the CSV export if D-Tools import requires it (check in sandbox test T2). | — |
| **D-8** | ~~Premier Protect off needs approval?~~ **Answered 12-15: yes.** Passes auto-review, flagged; needs manager approval to go to the client (same as a modified calc item). | — |
| **D-9** | ~~Labor rates?~~ **Answered 12-15:** seeded per region from Settings (`est_labor_rates`) and copied onto the estimate at Generate. They can be **edited inside the estimate** (Labor tab → Labor rates panel); any rate that differs from its seeded value needs manager approval. | — |
| **D-10** | ~~Who can edit?~~ **Answered 12-15:** the project's pre-sales engineer(s) and admins edit; other project members view only. Manager approvals stay with admins or managers (Phase 6). | — |
| **D-11** | ~~Drive distance?~~ **Answered 12-15: manual entry in v1.** The engineer types one-way miles from the branch office; it drives Mileage and the 50-mile banner. A routing API is a later add. | — |
| **D-13** | ~~Business unit and system-line manufacturer?~~ **Answered 12-15:** business unit = **region** (Southeast / Southwest / Northeast / Mid-Atlantic / Louisiana). Every system line (Misc, S&H, travel, project labor, warranty) uses Manufacturer **`Instrata`**, never Premiere, Net100, Kane or Cable Solutions; Instrata is the sole company. On pull, system lines are recognized by Model regardless of a legacy manufacturer, and any line the app writes gets `Instrata`. | — |
| **D-14** | ~~Programming travel rule?~~ **Answered 12-16:** the "travel likely required" banner shows on **any** estimate with programming (any location with Programming hours), as well as when the site is over 50 miles from the branch. | — |
| **D-15** | ~~Rename the warranty line?~~ **Answered 12-16: rename to `Premier Protect`** (marketing's name; drops the old Premiere name). The app writes `Premier Protect`. On pull it recognizes both `Premier Protect` and the legacy `Premiere Protect`. Seth updates the D-Tools templates and catalog item. The GM Form must match both names (separate fix on main). | — |
| **D-12** | ~~Quote file storage?~~ **Answered 12-15: both.** Upload to private bucket `estimate-quotes` (signed URLs, like RFI attachments). On "send to client" (Phase 6) also file a copy to the project's SharePoint folder through `uploadProjectFile`. | — |
