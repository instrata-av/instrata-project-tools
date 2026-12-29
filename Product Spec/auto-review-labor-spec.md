# Auto-Review: Labor Check — Spec v0.2

**Branch:** `feature/auto-review-labor` · **Drafted:** 2026-12-29 · **Status:** v0.2 draft. D-1, D-3, D-4 decided 12-29; D-2, D-5–D-9 proposed

## 1. Summary

Auto-Review checks each product line's **cost** against the catalog today. This adds a
**labor** check to the same run. It reads the same D-Tools pull, checks every line's labor
against our quoting rules, and writes any problem it finds as a note on that line in the SI
Review layout. As with pricing, lines that pass get no note.

The check runs **in code**, in the `dtools-review-notes` edge function, next to
`catalogCheck.ts`. It does not run as a skill. The one judgment step is deciding what each
product *is* (a 55" display, a small box, a pair of ceiling speakers). **Claude makes that call
during the review**, the first time a product shows up. The answer is saved, and every later
review reuses it. The hours math stays in code, so the same project gets the same notes every
time. No up-front classifying of the product database is needed (§4).

### Why code and not a light bid-pipeline skill

- The team clicks the Auto-Review button in the app. A skill only runs inside Claude Code.
- The note writer only writes notes that are new or changed (§8). If a model reworded its
  notes on every run, notes would churn on lines nobody touched.
- Nearly every rule is "count devices by class × hours, compare." Code does that exactly,
  quickly and for free.
- A light labor skill is still worth having later, as a deeper review Seth runs himself. It
  can reason about room size, RFP training hours and UI page counts, none of which D-Tools
  shows (D-8).

## 2. What D-Tools gives us

These are confirmed against saved payloads (`Reference/ChathamCounty.json`,
`ArizonaCountryClub.json`). Everything below comes from the same unaggregated
`/Subscribe/Projects?id=…` pull the price check already makes.

| What | Where in the payload |
|---|---|
| Install hours on a product | `TypeId 1` row → `ItemLaborTypes[{Name:'Install', Hours}]`, per unit. `LaborHours` / `TotalLaborHours` on the row |
| Per-room labor | `TypeId 2`, `LaborType 'Item'`, in the room's `LocationId`. `Model` names the type: `Bench Testing/Configuration`, `Cabling`, `Commissioning`, `Programming`. **Quantity = hours.** Each row has its own `SIItemId`, so **it can take a note** |
| Project labor | Same shape, in the Labor and Services / Technical Services locations: `Engineering`, `Mobilization`, `Training`, `Travel Hours`, plus `Airfare`, `Hotel`, `Per Diem`, `Rental Car`, `Mileage` |
| Phase roll-ups | `TypeId 2`, `LaborType 'Phase'`. These are totals that repeat other rows. **Skip them** |
| Product hints | `Category` (messy: "09 - Control" and "Control Systems" both appear), `Description`, `OrderUom`, `RackMounted`, `IsOfe` |
| Project value | Root `Price` / `Cost` |

### 2.1 NPL (non-productive labor multiplier)

The team adds NPL per labor type, normally 1.03, and 20% or more on jobs that look hard to work.
D-Tools' API (`https://api.d-tools.com/SI/openapi/v1.json`, checked 2026-12-29) **does not
expose the NPL setting itself**: there is no project labor-type or adjustment object.
(`LaborAdjustment` on items is a dollar adjustment and is 0 on every saved payload.) But every
line carries **both sides** of the multiplier:

| Field | Meaning | Chatham example |
|---|---|---|
| `ItemLaborTypes[].Hours` | Raw hours **per unit**, as the IC typed them | 1.0 |
| `ItemLaborTypes[].TotalHours` | Line total after NPL: "includes Base, Misc, Mgt and Design hours and accounts for wire length and quantity" | 1.03 (qty 1), 2.06 (qty 2) |
| Labor rows: `LaborHours` / `TotalLaborHours` | Same thing for Bench, Cabling, etc. | Arizona Cabling 6.0 / 6.18; Chatham Bench 16 / 16 (no NPL) |

**So the check grades raw `Hours`, never `TotalHours`.** An NPL of 1.03 or 1.25 can't make a
line look wrong, because the guide numbers are compared with what the IC typed before NPL.

The NPL itself is then **derived**, per labor type:
`TotalHours ÷ (Quantity × Hours)`, taking the median across lines and skipping bulk wire
(`BulkWire`), whose totals include wire length. It's shown as information in the project
summary:

- "Install NPL 1.03 · Cabling NPL 1.03 · Bench none" when it matches the standard
  (`labor_npl_standard`, default 1.03).
- "Install NPL 1.25 (standard 1.03)" when it's raised. It's **reported, not flagged**: a raised
  NPL is a deliberate call. Reviewers see it so it doesn't come as a surprise.
- `NPL_INCONSISTENT` (page only): lines of one labor type carry different NPLs, which usually
  means a line was overridden by hand.

## 3. The standard: guide vs. skill rules (D-1, decided)

The ICs quote from the **D-Tools Quoting Process Guide rev 1/14/26**. The bid-pipeline skill's
rules came from rev 4/4/25, plus Seth's extensions. **Decided 2026-12-29: the guide's numbers
are true wherever the guide gives one. The skill's extensions apply only where the guide is
silent.** The **Proposed** column below is that rule applied.

### 3.1 Install labor, per unit

| Class | Guide 1/14/26 | Skill rules | **Proposed** |
|---|---|---|---|
| Display ≤43" | 4 | 6 (no tier) | **4** |
| Display 44–84" | 6 | 6 | **6** |
| Display ≥85" | 8 | 10 | **8** |
| Display mount | 2 | 2 | **2** |
| Projector screen | 12, adjust for difficulty | 12 | **12**, flag only if *below* |
| Projector | 8 incl. mount | 6 + 2 mount | **8 combined** (§5.2) |
| Speaker, ceiling | 1 each | 1 | **1 each**, watch for pairs |
| Speaker, pendant | 2 each | 2 | **2 each**, watch for pairs |
| Touch panel / scheduler | 2 | 2 | **2** |
| Tablet (iPad) as control panel | — | — | **1** (decided 12-29) |
| Small box (extender, DA, small switch) | 1 | 1 | **1** |
| Large box (matrix, large processor/switch) | 2 | 2 | **2** |
| Rack <24RU | 4 | 4 | **4** |
| Rack ≥24RU | 8 | 8 | **8** |
| VC all-in-one bar | 4 | 4 | **4** |
| VC room kit (codec + camera + touch controller, one part number) | — | — | **4–8** (added 12-29; roughly codec 2 + camera 1–2.5 + touch panel 2) |
| Audio conferencing bundle | 6+, sum of the devices | — | **sum of the parts, min 6** |
| PTZ camera | 1–2.5 | — | **1–2.5** (range) |
| Tx/Rx kit | 2 per kit | — | **2 per kit** |
| ALS transmitter / antenna / receiver | 1 / 0.5–1 / 0.1–0.25 each | — | **as the guide** |
| MHCC line | — | 1–8 by allowance size | **skill table** |

### 3.2 Per-room labor (the guide only says each room has these rows)

| Row | Rule (skill §2–§5) | How the check uses it |
|---|---|---|
| Bench | 1 hr per 2 smart devices + rack (4/8) + 0.25 per display | **Recompute.** Every input is countable |
| Cabling | 1 per display, camera, speaker, mic + 2 per rack + 2 per field-terminated run | **Floor only.** Field-terminated runs aren't visible, so only flag when below the countable floor, or more than 3× it (D-5) |
| Commissioning | 0.5 / 1 / 2 / 4 / 8 by room class and conferencing | Room size isn't visible. Conferencing **is** (VC bar, codec, camera, AEC DSP). Accept the range for the conferencing status (no conf: 0.5–4, conf: 2–8) |
| Programming | Only where a DSP or third-party control is present. Control: 4/page + 4 or 8. DSP: 4 or 8. They stack | **Presence check** (DSP/control but 0 hrs; or hours with neither), plus a range: control 8–24, DSP 4–8 |

All four rows should exist in every room with products, **including rows at 0**. A room
without one is flagged on the page (there's no line to note) (§8).

### 3.3 Project labor and allowances

| Item | Guide 1/14/26 | Skill rules | **Proposed** |
|---|---|---|---|
| MHCC | 2–5% of room material, per room; reduce or omit if cables are itemized | always 5% | **Accept 2–5%.** Below 2% only flags if the room has no itemized cable/hardware lines. Project-level bucket flagged |
| Engineering | 8 / 20 / 40 / 80 (small → $1M+) | 8 / 20 / 40 / 80 / 100 by $ tier | **Guide hours.** The skill's $ bands define the sizes: <$100k small, $100–400k medium, $400k–1M large, $1M+ very large (no 100-hr tier). Flag outside ±1 tier |
| Mobilization | "packing, trash" (no hours) | same tier as Engineering | **Flag if missing** on a project with install labor; hours check off (D-6) |
| Training | 2 / 4 / 8 by room-type count; RFP overrides | same | **Range by room-type count** (1–2 types: 2–4, 3–5: 4–8, 6+: 8+). Room types = distinct location names after stripping numbers and "Typical of" |
| Travel | Over 50 mi, or programming outside the SE region | flag for human | **Reminder only:** programming hours present + region ≠ SE + no travel rows → one project note (D-6) |

## 4. Labor classes (the one judgment step)

### 4.1 Storage (D-2)

A new table, `labor_device_classes`, keyed by normalized **manufacturer + model**. It is not a
column on `product_catalog`, because the catalog has gaps (QSC, JBL…) and labor still has to be
checked on those lines. It links to `product_catalog.id` when there's a match.

| Column | Purpose |
|---|---|
| `manufacturer_norm`, `model_norm` | Key (same normalizing as `catalog_match`) |
| `product_id` | Optional link to `product_catalog` |
| `labor_class` | One of the §3.1 classes, or `accessory` / `cable` / `software` / `no_labor` |
| `display_size_in` | Displays only |
| `rack_ru` | Racks only |
| `units_per_item` | 2 for speakers sold in pairs, so expected hours = qty × units × rate |
| `smart` | Counts toward Bench (touch panels, DSPs, processors, matrices, codecs) |
| `room_signals` | Flags such as `conferencing`, `dsp`, `control`, `camera`, `mic`, `speaker`, `display` that drive the room checks |
| `source` | `rule` / `ai` / `human` |
| `reason` | Claude's one-line reason, shown on hover |
| `corrected_by`, `corrected_at` | Set when a person changes the class |

### 4.2 Filling it: on demand, during reviews (D-3, revised)

**No product-database overhaul before go-live.** The table fills itself one project at a time:

1. **The review run looks up each product line** in `labor_device_classes`. A known product
   uses its saved class, so there's no AI call and the answer never changes.
2. **Unknown products go to Claude** in one batched call, inside the run's new "Classifying
   devices" stage (existing `ANTHROPIC_API_KEY`). It gets each line's manufacturer, model,
   description, category, UoM and room, and returns a class, size, RU, pairs flag, signals and
   a one-line reason, as structured output. Cheap rules (a mount category, a size in a display
   model) go first, so Claude only sees what the rules can't settle.
3. **The answer is saved and used straight away**, so this run gets labor notes on those lines
   too. A typical project has maybe 50–150 distinct products. Only the first review of a
   project with new gear pays the AI cost; after a few weeks of reviews most products are
   already known.
4. **Every labor note names the class it used** ("Display 55"", "Small box"). An IC or
   reviewer who sees the wrong class can **fix it right on the Auto-Review page**: a class
   picker on the line. The fix is saved as `source: human`, the line is rechecked, and every
   future project gets the corrected class.
5. **Settings → Labor Classes** lists everything Claude has classified, newest first, for
   anyone who wants to spot-check. It's optional cleanup, not a gate.

Lines Claude can't place (`unknown`) are listed under "Labor not checked." They never get a
guessed note. A one-off batch run over the catalog stays possible later (same code path) if
you want to pre-warm it, but nothing waits on it.

## 5. The checks

### 5.1 Rule ids

| Rule | Level | Fires when |
|---|---|---|
| `INSTALL_LOW` / `INSTALL_HIGH` | line | Install hrs/unit is outside the class rate (or range) by more than the tolerance |
| `INSTALL_MISSING` | line | 0 install hours on a class that expects labor (OFE included: OFE still gets installed) |
| `PAIR_CHECK` | line | `units_per_item` = 2 and hours equal 1 × rate (they were quoted per box, not per speaker) |
| `BENCH_OFF` | room row | Bench hours outside ±25% (min 1 hr) of the recompute |
| `CABLING_LOW` / `CABLING_HIGH` | room row | Below the countable floor, or over 3× it |
| `COMMISSIONING_RANGE` | room row | Outside the range for the room's conferencing status |
| `PROGRAMMING_MISSING` | room row | DSP or control in the room, 0 programming hours |
| `PROGRAMMING_UNEXPECTED` | room row | Programming hours with no DSP or control in the room |
| `PROGRAMMING_RANGE` | room row | Outside the stacked range |
| `ROOM_ROW_MISSING` | page | Room has products but lacks a Bench / Cabling / Commissioning / Programming row |
| `MHCC_MISSING` / `MHCC_RANGE` | room / MHCC line | No MHCC in the room, or outside 2–5% |
| `MHCC_PROJECT_BUCKET` | page | One MHCC line covering several rooms |
| `ENGINEERING_TIER` | project row | More than one tier away |
| `MOBILIZATION_MISSING` | page | Install labor but no Mobilization row |
| `TRAINING_RANGE` | project row | Outside the room-type range |
| `TRAVEL_REMINDER` | page | §3.3 travel rule |

### 5.2 Edge cases

- **Projector + mount.** Compare the room's projector hours plus projector-mount hours against
  8 per projector. "8 on the projector, 0 on the mount" and "6 + 2" both pass.
- **Display + mount.** Mount labor is its own line. Each display needs a mount line nearby
  (same room, mount class). A missing mount is noted on the display line.
- **"Typical of N" rooms are ignored** (D-4, decided). Quantities in a Typical location are
  already the full count (Typical of 5 → qty 5), and one location often mixes sizes (three
  55" and two 65" displays). Every line is judged on its own. Room rows are checked against
  whatever the location holds. The only place the name is used is the Training room-type
  count, where "(Typical of N)" is stripped from the name.
- **Room labor rows (phase 3, built 12-29).** A labor row's quantity is its hours × a count × NPL
  (Bench 6 × 3 rooms = 18; Cabling 6 × 1.03 = 6.18), so raw hours are recovered per row. A room
  with no row for a type is read as 0 hours: the guide doesn't require zero rows, so a missing row
  only matters when the room needs hours of that type. If a type has no rows anywhere on the
  project, that is one project finding, not one per room.
- **Per-room ranges and "Typical of".** Commissioning and Programming are per room. ICs enter a
  Typical room either as one row × N (count) or as N copies of the row; both are compared per room
  ("4 hrs per room × 5 rooms"). Bench and Cabling are recounts from the devices, so they already
  scale with full quantities.
- **Shared core / head-end.** A room with a large DSP/core, a rack with a DSP, or an equipment-room
  name (AV Core, MDF, IDF, server room, networking equipment) is a head-end: high Commissioning,
  Cabling and Programming there are not flagged. When a head-end carries programming hours, rooms
  are not flagged one by one for low or missing programming; instead the project total is checked
  against the sum of the rooms' minimums, on the head-end's Programming row.
- **Stock locations** (Attic Stock, spares) are not rooms.
- **Packages / bundles.** Biamp and Shure room bundles show as a parent with included
  accessories (`IncludedAccessory`, `PackageId`). The bundle is checked as the sum of its
  parts, min 6.
- **Optional / alternate items** are skipped. **Non-billable** lines are still checked.

### 5.3 Tolerances (Settings → `review_config`)

`labor_install_tolerance_pct` (default 15), `labor_room_tolerance_pct` (25),
`labor_room_tolerance_min_hrs` (1), `labor_cabling_high_multiple` (3),
`labor_mhcc_min_pct` (2), `labor_mhcc_max_pct` (5), `labor_npl_standard` (1.03),
`labor_classify_model` (current Claude model id), `labor_check_enabled` (true).

All hour comparisons use **raw** hours (§2.1), so no tolerance has to absorb NPL.

**Over-quoting is flagged like under-quoting** (D-10, decided 12-29): install hours more than 15% above the
guide get a note, the same as 15% below. On Chatham and Arizona that is 77 notes, 45 of them over-quoted.

## 6. Code shape

- `supabase/functions/dtools-review-notes/laborCheck.ts`: a **pure** module, like
  `catalogCheck.ts`. Input: items, locations, classes and config. Output: line results
  (`siItemId`, rule, expected, quoted, note) plus room and project summaries.
- `laborRules.ts`: the §3 tables as constants. This is the **one** place the numbers live.
  `Product Spec/labor-estimating-rules.md` and the skill's copy get updated to match (§10).
- `classifyDevices.ts`: the lookup → rules → Claude batch → save step from §4.2. It is the
  only part that touches the network.
- `index.ts`: two new stages after `check`: `classify` and `labor`. Labor and price results
  merge per line before the existing note diff.
- `scripts/verify-labor-check.mts`: offline replay against the Reference payloads, same
  pattern as `verify-catalog-check.mts`.

## 7. Note format

```
[AR] Labor: Install 4 hrs/ea, guide 6 (Display 55")
[AR] Labor: Programming 0 hrs; room has a DSP (Biamp TesiraFORTÉ). Expected 4–8
[AR] Labor: Bench 2 hrs; recount 5 (6 smart devices = 3, small rack = 4, 2 displays = 0.5)
```

A product line with both a price and a labor problem gets **one** note: the price text, then
` | Labor: …`. Every labor note shows its math, so an IC can see why without opening the app.

## 8. Writing to D-Tools

- Same field as price notes (**Custom Field 14**) and the same rules: only set or clear the
  `[AR]` notes we own, leave hand-typed text alone, never write CF1 (D-7).
- Room and project labor rows take notes directly, since they're real lines.
- Page-level findings (`ROOM_ROW_MISSING`, `MHCC_PROJECT_BUCKET`, `MOBILIZATION_MISSING`,
  `TRAVEL_REMINDER`) have no line. They show on the Auto-Review page, in the PDF and in history.
- **No labor pushes.** Hours are never changed in D-Tools.
- **Reviewer inputs:** "Approve labor as quoted" per line, stored on
  `dtools_review_line_inputs` like price approval. It lapses if the hours change.

## 9. App

- The Auto-Review page gets a **Labor** section next to the price results:
  - a per-room table (Bench / Cabling / Commissioning / Programming: quoted vs. expected, with
    the math on hover);
  - a project box (derived NPL per labor type, Engineering, Mobilization, Training, Travel
    reminder, MHCC per room);
  - each flagged product line shows its class with a picker to correct it (§4.2);
  - a "Labor not checked" list (products Claude couldn't place).
- Progress stages gain "Classifying devices" and "Checking labor."
- The PDF export and review history (`snapshot`) include labor results.
- **Settings → Labor Classes:** a browse-and-correct list (§4.2), plus the §5.3 tolerances.

## 10. Phases

1. **Classes.** Migration for `labor_device_classes`, `classifyDevices.ts` (rules + Claude
   batch), run against the saved Reference payloads to see how Claude classifies real lines
   before anything is wired in.
2. **Install check.** `laborCheck.ts` line rules (§5.1 `INSTALL_*`, `PAIR_CHECK`, projector
   and mount pairing), NPL derivation (§2.1), verify script, notes on product lines.
3. **Room and project checks.** Bench, Cabling, Commissioning, Programming, MHCC, Engineering,
   Mobilization, Training, Travel.
4. **App and PDF.** Labor section, class picker, Labor Classes screen, history, PDF
   (built 12-29). Still to do: an "approve labor as quoted" reviewer input (needs columns on
   `dtools_review_line_inputs` and function support).
5. **Rules sync.** Update `labor-estimating-rules.md` (Product Spec and skill copies) to the
   §3 decisions. Optionally build the light labor skill (D-8).

Each phase ends with a run on **Test Review Flow** and one real project before anything is
sent to SI.

## 11. Open decisions

| # | Decision | Status |
|---|---|---|
| D-1 | Which standard wins for each §3 discrepancy | **Decided 12-29:** the guide (1/14/26) is true; skill extensions only where the guide is silent |
| D-2 | Store classes in a new table or on `product_catalog` | Proposed: new table, so non-catalog products can be checked |
| D-3 | How classes get set | **Decided 12-29:** no up-front overhaul. Claude classifies new products during the review, results are saved and used at once, and people correct them in place (§4.2) |
| D-4 | "Typical of N" handling | **Decided 12-29:** ignore it; quantities are full counts, so judge every line on its own |
| D-5 | Cabling: floor-only check, or also the 3× ceiling? | Proposed: both, ceiling at 3× |
| D-9 | Raised NPL: report only, or flag above some ceiling (e.g. 1.30)? | Proposed: report only (§2.1) |
| D-10 | Over-quoted install hours: note at 15% like under-quoting, or only past 2×? | **Decided 12-29:** 15%, same both ways |
| D-11 | MHCC slightly over 5% (rounded up to a round dollar figure): note it? | **Decided 12-29:** no note up to 6%; notes still quote the guide's 2–5% |
| **D-6** | Include the Mobilization hours check and Travel reminder? | Missing-row and reminder only; no hours |
| **D-7** | Labor notes in CF14 alongside price, or a second custom field? | CF14, one combined note |
| **D-8** | Build the light labor skill now or after phase 5? | After; the rules need to settle first |
