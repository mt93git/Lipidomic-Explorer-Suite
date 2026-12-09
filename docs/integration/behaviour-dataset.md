# Behaviour workbook v1: the contract (campaign "Nexo for behaviour datasets", phase P0, final fix)

The file the Admin publishes for a **behaviour dataset** of a study (phase P3 writes it) and the Nexo API opens (phase
P4 reads it). It is the only thing that crosses from the Admin to Nexo for behaviour. Shared context:
`docs/integration/nexo-behaviour/CONTEXT.md`; binding answers, the 31 round 2 decisions and the final-fix decisions
F1 to F11: `docs/integration/nexo-behaviour/P0-ANSWERS.md` (cited "decision N" and "FN" below). The Admin side (table,
versions, signature, client listing, study inclusion, freshness) is `docs/integration/behaviour-admin.md`; the Admin's
reading rules for the bridge are `docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour" (rules A1 to A12).
The bridge files themselves are defined only by the Atlas contract 1.7 (F1): ATLAS
`projects/behaviour-atlas/followup/proposals/sample-registry/CONTRACT-1.7-behaviour.md`, reviewed in this repository as
`docs/integration/nexo-behaviour/atlas-CONTRACT-1.7-behaviour.md` and cited "Atlas n" (its section n). This document
says where each bridge value goes in the workbook; it defines no bridge column. Fixture:
`tests/fixtures/behaviour-dataset-v1/`. Round 1 dispositions: section 16; round 3 BLOCKING findings: section 17.

Words: **draw** = one blood sample of one patient (one visit of the Admin, one tube token). **Sample** = one draw in one
condition: the unit of the measured sheets, pooled over its recording positions, never over draws (the Atlas pools the
positions of one sample and condition, never samples: ATLAS `app/lib/core/followup.ts:72`, `compare.ts:53`; Atlas 1.4).
**Cell** = one tracked neutrophil with one track behaviour B1..B5. **Undated draw** = a draw whose `day` is empty: a
healthy donor's draw (a donor's visit has no study day, `frontends/admin/src/lib/study-view.ts:99-100`) or a patient's
draw whose day is still pending (`db/admin/migrations/0045_patient_clinical.sql:6-7`).

Citations: LES paths re-read on this branch (`nexo-behaviour/p0-final`). ATLAS paths are under
`projects/behaviour-atlas/` as cited by the Atlas contract 1.7 and CONTEXT.md; they were not re-read here.

## 1. File, storage and integrity

- One `.xlsx` workbook (Office Open XML), stored like every Admin dataset: a frozen object in the Storage bucket
  `admin-files`, named by its row's `storage_path`, its sha256 recorded on the row (`docs/integration/admin-nexo-open.md:3-10`).
  The workbook is never edited after it is stored; a change is a new version.
- The row is a version of `admin.behaviour_dataset`, the behaviour datasets' own table (decision 1;
  `docs/integration/behaviour-admin.md` section 2), never a row of `admin.study_dataset`. Nexo learns the kind from which
  Admin lookup answered (a behaviour lookup: `behaviour`, section 12); `Provenance.dataset_kind` must equal it.
- The reader downloads the file, recomputes the sha256 of the downloaded bytes and refuses it when it differs from the
  row's, exactly as for lipids (`frontends/nexo-api/datasets.R:385-388`: HTTP 502 `dataset_integrity_failed`).
- The file is under 80 MiB (83,886,080 bytes), so the Nexo API's 90 MiB download cap
  (`frontends/nexo-api/datasets.R:259`, `:333`, `:512`) never cuts it (decision 26; section 9).
- Today's lipid reader refuses this file by construction: it requires the five lipid sheets first
  (`frontends/nexo-api/datasets.R:32-35`) and an Abundance sheet starting with `Lipid` (`:40-42`). The kind check of P1
  (422 `kind_not_supported`) comes before both, so a behaviour file never reaches Team.

## 2. Package, layout and cell rules

Exactly seven sheets, in this order, none hidden: **Provenance, Draws, Samples, Behaviours, Transitions, Cells,
Background** (Draws is the sheet F4 adds; it sits before Samples because Samples rows belong to draws).

The package holds only these parts: `[Content_Types].xml`, `_rels/.rels`, `docProps/app.xml`, `docProps/core.xml`,
`xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/styles.xml`, `xl/theme/theme1.xml`, `xl/sharedStrings.xml` and
`xl/worksheets/sheet1.xml` .. `sheet7.xml` (folder entries are allowed and carry nothing). No comments, drawings,
custom properties, macros, external links, printer settings, print headers or footers, defined names, merged cells,
data validation, hyperlinks or conditional formats. Document metadata (decision 28): `dc:creator` and
`cp:lastModifiedBy` are the text `behaviour-dataset-v1`; `dcterms:created` and `dcterms:modified` are
`1980-01-01T00:00:00Z`; every other element of `docProps/core.xml` is empty; every text element of `docProps/app.xml`
has the one value the writer gives it (`Application` `Microsoft Excel`, `AppVersion` `16.0300`, `DocSecurity` `0`,
`ScaleCrop`, `LinksUpToDate`, `SharedDoc` and `HyperlinksChanged` `false`, `Company` and `Manager` empty, the sheet count
7) and its part titles are `Worksheets` and the seven sheet names. The only instant in the file is
`Provenance.bridge_written_at`.

In every sheet:
- Row 1 is the header, with exactly the column names below, in that order, and nothing to their right.
- One record per row from row 2, no blank row between records, nothing below the last record.
- A cell is a **number** (an xlsx numeric cell), a **text** (shared or inline string) or **empty** (no cell). Dates,
  booleans, formulas, rich text and error cells are never written and a reader refuses them. "Integer" means a numeric
  cell holding a whole number (never the text `"12"`); an on/off value is the text `on` or `off`. No integer, count or
  total exceeds 9,007,199,254,740,991 (2^53 - 1), so every reader can serialise it exactly; a larger value is refused
  with its column's code.
- A workbook with no Samples row is valid (for example every draw withheld); publishing one is a separate rule of the
  Admin (behaviour-admin.md), not part of this format.
- Text is UTF-8, trimmed and never empty (an absent value is an empty cell).

## 3. Sheets

### 3.0 Where each bridge value goes (F1; Atlas 2.0)

Every value the Admin reads from the bridge pair, by its Atlas 2.0 item, and what the workbook does with it. The build
copies values unchanged and maps exactly two encodings (`smoothing`, `missing_measures`); it never clamps, rounds again
or clears a value to make it fit (ASTRA3-7). A value outside its Atlas 2.0 format blocks the build (Atlas R5;
`admin-atlas-bridge.md` A3).

| Atlas 2.0 item (where) | In the workbook |
|---|---|
| `publication_id` (`behaviour_meta`, export `meta`) | `Provenance.bridge_publication_id`, copied: 32 lower-case hexadecimal characters, no dashes. |
| `written_at` (export `meta`; equal to the status file's) | `Provenance.bridge_written_at`, copied. |
| `atlas_version` (`behaviour_meta`, export `meta`) | `Provenance.atlas_version`, copied. |
| `min_cells` (`behaviour_meta`) | `Provenance.min_cells`, copied (1 to 10,000, G2; F6 said 1 to 1,000). A NULL comes only with a `failure`, which blocks the build (Atlas 2.1, F8). |
| `cells_cap`, `background_cap` (export `meta`) | `Provenance.cells_per_sample_cap` (400) and `Provenance.background_cap` (2000), copied. |
| `background_status` (export `meta`) | `Provenance.background_status`, copied (F7; section 3.7). |
| `window_frames` (export `meta`) | `Provenance.window_frames`, copied. |
| `smoothing` (export `meta`, integer 0 or 1) | `Provenance.smoothing`: **0 is written `off`, 1 is written `on`**; any other value blocks the build. |
| `measure_units` (export `meta`) | `Provenance.measure_units`, copied. |
| `missing_measures` (export `meta`, JSON array text) | `Provenance.missing_measures`: the array is parsed, checked (names of the 27, in `MEASURE_INFO` order, no duplicates) and written comma-separated with no spaces; `[]` is an empty cell. |
| `registry_revision` (status and export `meta`) | **Not in the workbook.** The build checks it (`admin-atlas-bridge.md` A4) and records it on the version row (`behaviour-admin.md` section 2). The revision follows Unix milliseconds (`greatest(revision + 1, Unix time in milliseconds)`, `docs/integration/admin-atlas-bridge.md:65-66`), so it would date the registry. |
| `status_seq`, `registry_read_at` (v1.5 `meta`), `failure`, `application_id`, `tube_status` | Not in the workbook; read for the build's checks only (A2, A3, A5). |
| `token`, `issue` (every table) | Not in the workbook: used to match a visit (A5), then replaced by the opaque `draw_id`. |
| `behaviour_token.status`, `group_label`, `conditions_filmed`, `conditions_exported` | `Draws.status`, `Draws.group` (and `Samples.group`), `Draws.conditions_filmed`, `Draws.conditions_exported` (section 3.2). |
| `behaviour_loss` (`reason`, `n`) | `Draws.losses` (section 3.2). |
| `tube_behaviour` (`condition`, `b1`..`b5`, `cells`, `movies`, `positions`, `minutes_since_first`, `transitions_status`) | `Samples` (`condition`, `positions`, `movies`, `cells`, `minutes_since_first_recording`, `transitions_status`) and `Behaviours` (`B1`..`B5`). |
| `transitions` (`from_behaviour`, `to_behaviour`, `count`) | `Transitions` (`from`, `to`, `count`). |
| `cells` (`seq`, `behaviour`, `umap_x`, `umap_y`, the 27 measures) | `Cells` (`cell_seq` = `seq`, the rest by the same names). |
| `atlas_background` (`seq`, `behaviour`, `umap_x`, `umap_y`) | `Background`, by the same names. |

### 3.1 Provenance

Two columns, `Key` and `Value`; one row per key, these fifteen keys in this order, each exactly once. Rows 2 and 3 are
always `dataset_kind` and `dataset_format`, so any future format can be recognised before its layout is read (section 7).

| Key | Type | Allowed values | Source and meaning |
|---|---|---|---|
| `dataset_kind` | text | `behaviour` | Equals the row's kind, given by the Admin lookup that answered (section 12). |
| `dataset_format` | integer | `1` | This contract (section 10). |
| `study_code` | text | `STD` + 3 or more digits | The study's code (`admin.study.code`, `db/admin/migrations/0043_followup_study.sql:32`). |
| `study_version` | integer | >= 1 | The behaviour version of this study (1, 2, ...), counted within behaviour only (decision 1). |
| `atlas_version` | integer | >= 1 | Section 3.0: the Atlas's integer id of the active atlas version (decision 19); never a label. |
| `bridge_publication_id` | text | `^[0-9a-f]{32}$` | Section 3.0: which bridge publication this version was built from (decision 8). Not a UUID. |
| `bridge_written_at` | text | `YYYY-MM-DDTHH:MM:SS.sssZ` | Section 3.0: the pair's `written_at`, ISO 8601 UTC with milliseconds (decision 8), copied, never the clock. |
| `min_cells` | integer | 1 to 10,000 (G2) | Section 3.0: the Atlas's low threshold (setting `followup.min_cells`, default 30): below it a sample is "low", marked and never dropped. Compared with uncapped `cells`, so it may exceed the cap of 400. |
| `cells_per_sample_cap` | integer | `400` | The most Cells rows one sample has (CONTEXT.md decision of 2026-12-08). Any other value is a format change. |
| `background_cap` | integer | `2000` | The most Background rows (P0-ANSWERS round 1, atlas background). |
| `background_status` | text | `ok`, `none`, `withheld` | Section 3.0 and 3.7 (F7): `ok` with 1 to 2,000 Background rows; `none` (the atlas has no background population) and `withheld` (the Atlas refused it because an atlas cell had a behaviour outside B1..B5) with none. |
| `window_frames` | integer | odd, 3 to 15 | Section 3.0: the window size, in frames, of the active atlas version. Every `ok` Transitions matrix was computed with it (Atlas 3.3, F5). |
| `smoothing` | text | `on`, `off` | Section 3.0: whether the active version smooths window states (`1` = `on`, `0` = `off`). Same scope as `window_frames`. |
| `measure_units` | text | `voxel_frame`, `um_min` | Section 3.0: the atlas setting `measures.units`; Nexo shows the Atlas's own description for it and never adds units (P0-ANSWERS round 1, answer 1). |
| `missing_measures` | text or empty | measure names of section 3.6, comma-separated, no spaces, in `MEASURE_INFO` order | Section 3.0: measures the active atlas version does not declare; each such column is empty in every Cells row. Empty: none. |

Signatures are not written in the file: the file is frozen before anyone signs; the one lab signature is recorded on
the version, bound to this file's sha256 and its frozen draw manifest (decision 2, F9; `behaviour-admin.md` section 4).

### 3.2 Draws (F4)

One row per **eligible visit of the study** (study inclusion and eligibility of `behaviour-admin.md` section 3),
whatever the Atlas did with it. This is how per-draw losses reach Nexo without a date or a code (ASTRA3-4, NEON-14):
a draw that lost every condition, or that the Atlas withheld, or that nothing was filmed for yet, is listed here and
has no Samples row.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `draw_id` | text | `DR` + at least 3 digits: `DR001`, `DR002` ... in row order | Opaque id of the draw, meaningful only inside the file. Never an Admin or Atlas id. |
| `draw_order` | integer | 1, 2, ... per patient, contiguous | The patient's draws in order: numbered days ascending, then undated draws; ties by reception date, then by tube token (decision 21; round 2 LES answer 3). Carries no date. Counts every row of Draws, so the exported draws of a patient may skip a number. |
| `patient` | text | `^PX-(0[1-9]\|[1-9][0-9]+)$` | The client pseudonym of the visit's patient (`admin.client_pseudonym`, `db/admin/migrations/0058_client_pseudonym.sql:9-18`; shape `frontends/admin/src/lib/pseudonym.ts:17`). Never a patient code. |
| `group` | text or empty | `Healthy donor`, `Hospitalized control`, `Infection without sepsis`, `Severe sepsis`, `Septic shock`, `Flu A`, `Diagnosis pending`; empty unless `status` is `exported` | `behaviour_token.group_label` of the draw's token (decisions 6 and 12; Atlas 1.5). A patient's draws may carry different groups. A new label is a contract change. |
| `day` | integer or empty | 0 to 999, or empty | The Admin's `visit.day` (decision 5), days since the patient's first blood sample. Empty for an undated draw. Shown as `D<day>`. |
| `status` | text | `exported`, `withheld`, `nothing` | `behaviour_token.status` of the token (Atlas 2.3). `nothing` also when the Atlas has no row for the visit's token with the visit's issue (`admin-atlas-bridge.md` A5): no behaviour yet. |
| `conditions_filmed` | integer | 0 to 99 | `behaviour_token.conditions_filmed` (Atlas 2.3, F3, F6); 0 when the Atlas has no row. |
| `conditions_exported` | integer | 0 to `conditions_filmed`; >= 1 exactly when `status` is `exported` | `behaviour_token.conditions_exported`; equals the draw's Samples rows. |
| `losses` | text or empty | `code:n` pairs joined by `,`, codes from the closed list of Atlas 1.6, in that list's order, each once, `n` >= 1 | The token's `behaviour_loss` rows, copied (for example `condition_pending:1,minutes_unknown:1`). Empty: none. |

The identities of Atlas 1.6 hold on every row, and the build blocks a file where they do not (`admin-atlas-bridge.md`
A8): a `withheld` draw has exactly one code, one of `assay_unknown`, `subjects_differ`, `samples_differ`,
`sample_partial`, `conditions_over_limit` (then `conditions_filmed` is 0); for `exported` and `nothing`,
`conditions_filmed - conditions_exported` equals the sum of `n` of the lost-condition codes (`condition_alphabet` to
`zero_cells` in Atlas 1.6), the transitions codes add up to the draw's Samples rows with `transitions_status = missing`,
the minutes codes to its rows with empty minutes, and a group code (`groups_mixed`, `group_not_rule_derived`,
`group_not_in_contract`) comes only with `Diagnosis pending`. `phago_runs` and `runs_not_visible` are information.

What Nexo shows (P5 writes one fixed sentence per status and per code; never the code alone): `exported` with losses
lists them under the draw ("1 condition still pending in the Atlas"); `withheld` says the Atlas withheld the draw and
why; `nothing` with `conditions_filmed = 0` is "No behaviour yet"; `nothing` with `conditions_filmed >= 1` is "Nothing
exported" with its reasons. A withheld condition is never named: its label never crosses (Atlas 1.3).

### 3.3 Samples

One row per sample (one exported draw in one exported condition): exactly the `tube_behaviour` rows of the draws whose
`status` is `exported`. Columns marked "per draw" equal the draw's Draws row.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | `S` + at least 3 digits: `S001`, `S002` ... in row order | Opaque id, unique in the file, meaningful only inside it. Never an Admin or Atlas sample code. |
| `draw_id` | text | a Draws `draw_id` whose `status` is `exported` | Pairs the conditions of one blood sample even when `day` is empty (ATLAS `compare.ts:143-145`). |
| `draw_order`, `patient`, `group`, `day` | as Draws | as Draws (`group` never empty here) | Per draw, repeated so that every plot reads one sheet. |
| `condition` | text | `Control`, or a condition registered for the visit in its registered spelling; grammar and guards of section 6 | The bridge condition (decision 11, F2; Atlas 1.3). Every control crosses as `Control`, the reference condition; a draw need not have it. |
| `positions` | integer | >= 1 | Recording positions (Atlas runs) pooled into this sample (decision 13); not physical wells. |
| `movies` | integer | 1 to `positions` | Distinct movies (credited uploads) with a counted position here. |
| `cells` | integer | >= 1 | Tracked cells with a track behaviour B1..B5, pooled over the positions, **before** the cap. Equals B1+...+B5 of Behaviours. A condition with 0 cells is not exported (decision 17; `zero_cells` in Draws). |
| `minutes_since_first_recording` | integer or empty | >= 0 | `minutes_since_first` (Atlas 2.4): minutes from the subject's first recording of that lab day to this condition's first recording. Empty with a minutes code in Draws (`minutes_unknown`, `minutes_span_clock_groups`; decision 18). |
| `transitions_status` | text | `ok`, `missing` | `ok`: the sample has its 25 Transitions rows. `missing`: none, never zeros (decision 15); its draw's losses carry the code (section 3.5). |

### 3.4 Behaviours

Exactly one row per Samples row, in the same order.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `B1` ... `B5` | integer | >= 0 | Cell **counts** by track behaviour (`b1`..`b5`). Never shares: a reader computes a share as count / `cells`. |

Only B1..B5 (CONTEXT.md "Rules"), shown in Max's colours `--b1 #E8E654 --b2 #5EC468 --b3 #C780CF --b4 #DB5390
--b5 #5DACF5` (ATLAS `app/app/globals.css:13`). No B6..B8 column, ever.

### 3.5 Transitions

For every sample with `transitions_status = ok`, exactly 25 rows: `from` B1..B5 by `to` B1..B5, row-major (`B1→B1,
B1→B2 ... B5→B5`), self transitions included, zeros written; samples in Samples order. A sample with
`transitions_status = missing` has none.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` whose status is `ok` | |
| `from` | text | `B1`..`B5` | Window state before (`from_behaviour`). |
| `to` | text | `B1`..`B5` | Window state after (`to_behaviour`). |
| `count` | integer | >= 0 | Consecutive window pairs from → to in the sample's tracks (Atlas 3.3). |

These are **window behaviours, not track behaviours** (ATLAS `transitions.ts:16-17`): their sum has no relation to
`cells`. Every plot of this sheet carries that note with `window_frames` and `smoothing`. A `from` row whose 5 counts
sum to 0 has **no windows**: it has no row shares (section 11), never shares of 0 (decision 15).

**Window settings per token (F5).** `window_frames` and `smoothing` of Provenance are the active atlas version's, and
every `ok` matrix was computed with exactly those settings: the Atlas refuses a matrix whose token's runs used unknown,
mixed or other settings and marks every row of that token `missing` with `window_settings_unknown` or
`window_settings_differ` (Atlas 3.3), while counts and cells still cross. Nexo shows such a sample's transitions as "not
available: the movies of this draw were analysed with other (or unknown) window settings", never as zeros. Other
`missing` reasons are `transitions_bad_state` and `transitions_no_windows`. When a draw carries a window-settings loss,
its `window_settings_unknown` plus `window_settings_differ` counts equal the number of its exported conditions and every
one of them is `missing` (losses identity, section 3.2): the Admin build and the Nexo reader refuse anything else
(decision G8.6).

### 3.6 Cells

Exactly `min(cells, cells_per_sample_cap)` rows per sample; the rows of one sample are contiguous, samples in Samples
order, rows in `cell_seq` order. When `cells <= cap` every cell is present, so the sample's Cells rows count exactly its
Behaviours counts.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `cell_seq` | integer | 1, 2, ... contiguous within the sample | The export's `seq` (Atlas 3.4). Never an Atlas track id. |
| `behaviour` | text | `B1`..`B5` | The cell's track behaviour. |
| `umap_x`, `umap_y` | number or empty | finite; **both or neither** | The cell's place on the atlas map, in atlas coordinates, 3 decimals. Both empty when the Atlas has no finite position (Atlas 3.4: the writer clears both, the DDL refuses one alone, F6). |
| the 27 measures | number or empty | finite, 4 significant digits; empty when the Atlas has no finite value | Per-track measures, by their Atlas names, in `MEASURE_INFO` order (below). |

The 27 measures, in order (Atlas 3.2; ATLAS `app/lib/core/measureInfo.ts:9-38`): `TraveledDistance, MeanVelocity,
StdVelocity, MaxVelocity, MinVelocity, CVvelocity, LinearDistance, Tortuosity, MeanVolume, MeanSurfaceArea,
MeanSphericity, MeanProlateEllipt, MeanOblateEllipt, MeanMajorAxis, MeanMidAxis, MeanMinAxis, MeanAR1, MeanAR2, MeanAR3,
AngleOfDirection_Sum, StdVolume, StdSurfaceArea, StdSphericity, StdMajorAxis, StdMidAxis, StdMinAxis,
AngleOfDirection_Std`. Units are **not confirmed** (ATLAS `measureInfo.ts:7`): the file carries none; Nexo shows the
Atlas's description for `measure_units` and "units not confirmed" for volume and shape measures.

Selection: the Atlas's, one rule (decision 25; Atlas 3.4): the sample's tracks ordered by Atlas track id, reduced with
`evenSubsample` to the cap, `seq` 1-based; the Atlas rounds the values (Atlas 3.6). The Admin copies the export's rows
by `seq`, value for value, and blocks a row that breaks the rules above (a lone coordinate, a value not rounded);
it never repairs one. Cell plots are a picture of the sample, never a statistic of shares: shares always come from
Behaviours.

### 3.7 Background

The grey atlas cloud the cell map is drawn over (P0-ANSWERS round 1, atlas background): the export's
`atlas_background` rows, copied by `seq`, with no subject information. Once per file, the same for every sample.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `seq` | integer | 1, 2, ... contiguous | The export's `seq`. Never an Atlas track id. |
| `behaviour` | text | `B1`..`B5` | The atlas cell's track behaviour. |
| `umap_x`, `umap_y` | number | finite, 3 decimals | Atlas coordinates, on the same scale as Cells. |

Rows and `background_status` (F7): `ok` has 1 to `background_cap` rows; `none` and `withheld` have none (Atlas 3.5). When
the status is not `ok`, Nexo draws the cell map without the grey atlas and says why, in words that keep the two apart:
`none` "The Atlas has no atlas cells to draw behind this map"; `withheld` "The Atlas withheld the atlas background (an
atlas cell had a behaviour outside B1..B5)". `withheld` is never shown as `none`.

## 4. Identity, joins and the selection rules readers apply

- `draw_id` is unique in Draws; `sample_id` is unique in Samples. Every Samples `draw_id` is a Draws `draw_id` with
  `status = exported`; every `sample_id` of Behaviours, Transitions and Cells is a Samples `sample_id`.
- Every exported draw has exactly `conditions_exported` Samples rows; every other draw has none.
- Every sample has exactly one Behaviours row, 25 Transitions rows when `transitions_status = ok` and none otherwise,
  and `min(cells, cap)` Cells rows (at least one, since `cells >= 1`).
- (`draw_id`, `condition`) is unique in Samples; Samples' per-draw columns equal Draws.
- Per patient, `draw_order` numbers the Draws rows 1..k without gaps; numbered days rise with `draw_order` and undated
  draws come after every numbered day.
- **One draw per patient and numbered day** (decision 24): (`patient`, `day`) is unique among Draws rows with a `day`,
  as the Admin's `UNIQUE (patient_id, day)` (`db/admin/migrations/0043_followup_study.sql:75`). Undated draws are not
  constrained (several per patient, `0045_patient_clinical.sql:6-7`).
- The patient is the subject. Which draw each level uses (decisions 22 and 23; section 11 gives the statistics), always
  among exported draws, i.e. Samples rows:
  - **Between groups**, for a condition `c`: each patient's first draw by `draw_order` that has `c` (the Atlas rule,
    ATLAS `compare.ts:138-140`), dated or not, so a donor with no day still counts once. The patient's group there is
    that draw's `group`; a patient whose chosen draw is `Diagnosis pending` is out of the group plot and counted apart.
  - **Response to the condition** (`c` against `Control`): each patient's first draw by `draw_order` that has both
    (ATLAS `pairSample`, `compare.ts:143-145`), and its group.
  - **Over visits**: numbered days only (D0, D2, D5 ...), one draw per day. Undated draws are listed apart, by
    `draw_order`, never placed on the day axis. A day whose draw is `withheld` or `nothing` is shown as "no behaviour"
    with its reason from Draws, not as a missing visit.
  This is the follow-up rule (first draw with the condition), not the Atlas's "Between diseases" view, which first fixes
  each subject's disease from its first sample (ATLAS `compare.ts:402-414`); the two can differ (SOL-12).

## 5. Invariants a reader checks

A reader (P4) checks every line below on every file before it serves anything, in the precedence of section 7; each
failure has the code given. `tests/fixtures/behaviour-dataset-v1/check.mjs` implements all of them (except equality with
the row's kind, which it cannot see), and `check-mutations.mjs` shows 31 broken copies refused.

| Code | Check |
|---|---|
| `xlsx` | The bytes open as an xlsx package. |
| `provenance_keys` | The first sheet is Provenance with `dataset_kind` and `dataset_format` in rows 2 and 3; then the fifteen keys, in order, once each. |
| `dataset_format_unsupported` (its own reason) | `dataset_format` is not `1` (section 10). |
| `dataset_kind` | `behaviour`, and equal to the row's kind (the Admin lookup that answered). |
| `package_part`, `metadata` | Only the parts of section 2; no defined names, merged cells, validation, links, drawings or print headers and footers; the document metadata of section 2, every text element of both property parts included. |
| `sheets`, `header`, `extra_column`, `blank_row` | The seven sheets in order, none hidden; each header exactly as section 3; nothing right of the last column; no blank row. |
| `cell_type` | Only numbers, trimmed non-empty texts and empty cells; no formula, rich text, date, boolean or error. |
| `provenance_value` | Each Provenance value of the type and values of 3.1 (32-hex publication id, a real millisecond instant, `min_cells` 1 to 10,000 (G2), caps 400 and 2000, odd `window_frames` 3 to 15, `smoothing` `on` or `off`, `missing_measures` names in order). |
| `draw_id`, `draw_id_duplicate`, `status`, `group`, `day`, `patient` | Draws: shape and uniqueness; `exported`, `withheld` or `nothing`; one of the seven groups when exported, else empty; 0..999 or empty; pseudonym shape. |
| `draw_order`, `day_duplicate` | Draws: 1..k per patient, numbered days rising with it, undated after; one draw per patient and numbered day. |
| `conditions_filmed`, `conditions_exported` | Draws: 0..99; 0..filmed, >= 1 exactly when exported, equal to the draw's Samples rows. |
| `losses`, `losses_identity` | Draws: `code:n` pairs from the closed list in its order; the identities of section 3.2. |
| `sample_id`, `sample_id_duplicate`, `unknown_draw`, `draw_inconsistent`, `draw_condition_duplicate` | Samples: shape and uniqueness; its draw exists and is exported; per-draw columns equal Draws; (`draw_id`, `condition`) unique. |
| `condition`, `condition_text` | The grammar of section 6 (alphabet, length, no empty part, a letter in every part); the guards of section 6 a reader can apply. |
| `positions`, `movies`, `cells`, `minutes`, `transitions_status` | As 3.3: `positions >= 1`; `1 <= movies <= positions`; `cells >= 1`; minutes >= 0 or empty; `ok` or `missing`. |
| `unknown_sample` | Every Behaviours, Transitions and Cells row names a Samples row. |
| `behaviours_rows`, `count`, `behaviour_sum` | One Behaviours row per sample; counts integers >= 0; `B1 + ... + B5 = cells`. |
| `transitions_rows` | 25 rows in the order of 3.5 for `ok`, none for `missing`. |
| `cells_rows`, `cell_seq`, `behaviour`, `cells_behaviour` | `min(cells, cap)` rows per sample, `cell_seq` 1..k, B1..B5 only; per behaviour no more cells than Behaviours counts, and exactly as many when `cells <= cap`. |
| `umap`, `measure`, `missing_measure` | Cells: `umap_x`, `umap_y` both finite or both empty; a measure finite or empty; a measure of `missing_measures` empty. Background: both finite. |
| `background_rows`, `seq` | `ok`: 1 to `background_cap` rows; `none`, `withheld`: none; `seq` 1..n. |
| `size` | Section 9. |

The row order, the `DR001` / `S001` numbering, the rounding and the zip entry dates (section 8) are build rules:
`check.mjs` checks them (codes `order`, `rounding`, `zip_date`); a reader does not need to.

## 6. Privacy: what is never in the file, and which checks apply where

Never in the file: subject or patient codes, Admin or Atlas sample codes (`<order>-S<nnn>`), tube tokens and issues,
visit or patient ids, collection, recording or reception dates and times (only `bridge_written_at`), the Admin's and the
bridge's registry revision, `registry_read_at`, file names, server paths, emails, people's names, withheld condition
labels, and any clinical field beyond `group` (CONTEXT.md "Rules"; client members only get pseudonymised versions,
`db/admin/migrations/0058_client_pseudonym.sql:491`, `:508`). The fixed layout is the first guard: there is no column for
any of them, and a reader refuses any other sheet, column or package part.

**Which cells are free text** (decision 28). Only `Samples.condition`. Every other text cell has a fixed vocabulary or
shape (`B1`..`B5`, the seven groups, `exported`/`withheld`/`nothing`, `ok`/`missing`/`none`/`withheld`, `on`/`off`, the
units, measure names, reason codes of the closed list, `PX-NN`, `S001`, `DR001`, `STD001`, 32 hex characters, an ISO
instant) and is checked by its shape only. The identifier checks are never run on those columns, so a client whose
patient is coded `B-1`, `S-001` or `DR-001` is not blocked by `B1`, `S001` or `DR001` (NEON-16). The document metadata
(section 2) is the other place text could hide, and it is fixed.

**The condition rules (F2).** A condition is `Control`, or a condition registered for that visit in the Admin
(`admin.visit_condition`, `db/admin/migrations/0065_visit_conditions.sql:15-23`) in the spelling the Admin registered
(the Atlas crosses a match with that spelling, Atlas 1.3 step 4). Write `L` for the condition, its **parts** for the
pieces between `+` signs and `J` for `L` without its `+` signs; the **units** are `L`, `J` and every part.
- Grammar (code `condition`; Atlas 2.0): `^[A-Za-z0-9+]{1,30}$` (the Admin's alphabet, `0065_visit_conditions.sql:20-22`),
  no empty part (no leading, trailing or doubled `+`), and at least one ASCII letter **in every part** (a bare number
  could equal a client's numeric patient code, which the Admin's identifier check skips,
  `frontends/admin/src/lib/identifier-check.ts:37-42`).
- Guards (code `condition_text`), defence in depth on top of the Atlas's own (Atlas 1.3): the label is refused when a
  control word other than `Control` itself is the whole label (`Vehicle`, `PBS`, `control`: every control crosses as
  `Control`); any unit holds 6 or more digits in a row, or is record-number-like (`looksLikeRecordNumber`,
  `frontends/admin/src/lib/atlas-file-name.ts:20-22`); any unit, lower-cased, contains a month-name date (the two
  patterns of Atlas 1.3, `condition_date`); any part, upper-cased, contains `T` and five characters of the token alphabet
  (a tube token without its hyphen); any unit, lower-cased without spaces and `_`, is one of the seven group labels
  treated the same way; any unit, lower-cased, is an assay word (`behaviour`, `behavior`, `phago`, `phagocytosis`).
- Admin only: no unit carries one of the client's patient codes or patient terms (`carriesCode` with `keysOf`,
  `frontends/admin/src/lib/identifier-check.ts:38-61`, called on the condition units only, with no order codes, so
  nothing is stripped before reading), and no condition embeds one of them anywhere inside a longer label, whatever its
  length (decision G8.5). The build, the attestation and the signature check against the client's codes and terms as
  they are at that moment, so an identifier assigned after the build blocks the signature.

**Build blockers (P3, before the file is stored; `docs/integration/behaviour-admin.md` section 3):**
1. Every condition: `Control` or exactly one of the visit's registered conditions, the grammar, the guards and the
   client's codes and terms above. A condition the Atlas let through that fails any of these blocks the build (the
   bridge should already have withheld it).
2. Pseudonym collisions: a `PX-NN` of the file spelled by one of the client's patient codes or terms
   (`pseudonymCollisions` / `collisionProblem`, `frontends/admin/src/lib/pseudonym.ts:76`, `:89`), re-checked in SQL when
   the build is attested and again at publishing and at signing
   (`db/admin/migrations/0059_client_publication_checks.sql:378-404`; `behaviour-admin.md` sections 3 and 4, F9).
3. The package and metadata of section 2, every invariant of section 5, the identities of section 3.2, the formats of
   section 3.0, and the size bound of section 9.
4. A visit without a pseudonym holds the build (as `blockersOf`, `frontends/admin/src/lib/study-dataset-build.ts:123-141`);
   an empty `day` does not (it is allowed) and is listed for the lab.
Messages of these blockers name the sheet, row and column, never the offending text (the lab sees the visit in Admin).

**Reader (P4):** it cannot know the visits' registrations or the client's codes, so it checks the shapes of section 5
only, including the condition grammar and guards and the package and metadata checks.

## 7. Reader: format dispatch, precedence and errors

**Precedence.** P4 stops at the first failure, in this order: (1) the Admin row for the caller and its kind (which lookup answered);
(2) download and sha256; (3) the bytes open as xlsx (`xlsx`); (4) the format probe: the first sheet is Provenance and rows
2 and 3 are `dataset_kind` and `dataset_format` (`provenance_keys`); a `dataset_format` other than 1 answers
`dataset_format_unsupported` before any layout check, so a v2 file is never reported as a broken v1; (5) `dataset_kind`
equals the row's kind; (6) package parts and metadata; (7) sheets, headers, cell types; (8) Provenance values; (9) Draws,
Samples, Behaviours, Transitions, Cells, Background, row by row, column by column; (10) the cross-sheet checks of
sections 3.2 and 4.

**Errors**, with the shapes the Nexo API already uses: Admin-side failures are `{"error": <code>, "message": <code>}`
(`api_dataset_admin_fail`, `frontends/nexo-api/datasets.R:252-255`, answered at `:546-548`); a 422 is
`{"error": "unprocessable", "reason": ..., "message": ...}` plus fields (`api_dataset_fail`, `datasets.R:23-27`).

| HTTP | Body | When |
|---|---|---|
| 404 | `error: dataset_not_found` | No row for the caller (`datasets.R:356`, `:373`). |
| 502 | `error: dataset_integrity_failed` | The download is refused or its sha256 differs from the row's (`datasets.R:385-388`). |
| 503 | `error: admin_datasets_unavailable` | The Admin cannot be read, or the response exceeds the 90 MiB cap (`datasets.R:259`, `:311`, `:333-335`). |
| 422 | `reason: kind_not_supported` | A behaviour lookup answered for the row and the API has no behaviour reader yet (P1). |
| 422 | `reason: dataset_format_unsupported` | Step (4). |
| 422 | `reason: dataset_invalid`, `check`, `sheet`, `row`, `column` | Any other failure of section 5. |

**Never a cell value** (decision 27): `message` is a fixed text per check code, and `sheet`, `row` and `column` are the
contract's own names and a row number; nothing read from the file is repeated (not a condition, a patient, a key, a sheet
name, a header, an XML tag or a metadata value). Logs follow the same rule.

A behaviour session never goes through Team: no `MockShinySession` (`datasets.R:123-135`), no Team checkpoint
validation (`frontends/nexo-api/storage.R:221-240`).

## 8. Determinism and build rules

The same inputs (the Admin snapshot and the bridge pair) give the same bytes and the same sha256. The build (and the
fixture generator):
- Writes with `exceljs` 4.4.0, the writer the Admin already uses (`packages/admin-ingest/src/workbook.ts:74`; lockfiles
  `packages/admin-ingest/package-lock.json`, `frontends/admin/package-lock.json`): one `addWorksheet` per sheet in
  section 2 order, one `addRow` per row, values as numbers or strings, `null` for an empty cell; `creator` and
  `lastModifiedBy` `behaviour-dataset-v1`; `created` and `modified` 1980-01-01T00:00:00Z.
- **Fixes the zip entry dates explicitly** (decision 30): the bytes `writeBuffer` returns are copied, entry by entry in
  the same order, into a new zip (jszip 3.10.2) with `date` 1980-01-01T00:00:00Z on every entry, no folder entries,
  DEFLATE level 6. The process clock is never read and never frozen (`withFixedEntryDates` in
  `tests/fixtures/behaviour-dataset-v1/generate.mjs`), so two concurrent builds cannot stamp each other.
- Orders Draws by **patient number** (numeric: PX-19 before PX-100), then `draw_order`; `draw_order` per patient:
  numbered days ascending, undated after them, ties by `received_on`, then by tube token, code point (decision 21).
  `draw_id` numbers the Draws rows. Samples follow by patient number, `draw_order`, then `condition` (`Control` first,
  then by code point, never by locale); `sample_id` numbers the rows. Behaviours, Transitions and Cells follow Samples
  order (Transitions row-major, Cells by `seq`); Background follows `seq`. No set, map or hash iteration order reaches
  the file; nothing depends on database row order.
- Copies values as received and maps only the two encodings of section 3.0. The Atlas rounds map coordinates to 3
  decimals and measures to 4 significant digits (Atlas 3.6); the build checks the rounding and blocks a value that is
  not rounded.

P3's test: build from `tests/fixtures/behaviour-dataset-v1/bridge-input.json` (a synthetic Admin snapshot and a bridge
pair in the tables, columns and formats of Atlas 2.0, 2.1 and 3.2, cell coordinates and measures included) and compare
with the fixture's bytes (same sha256). The fixture's generator seals its random source before its build stage, so the
build can only copy what the input holds (F10), and `check.mjs` re-derives every Draws, Samples, Behaviours,
Transitions, Cells, Background and Provenance value from that input with its own code.

## 9. Size bounds

The file is under **80 MiB** (83,886,080 bytes) (decision 26); Draws and Samples at most 1,000 rows each; Cells at most
`1,000 x 400` rows; Background at most 2,000 rows. The build blocks a version over any bound (it never drops cells to
fit); a reader refuses it (`size`). Scale: a Cells row with all 27 measures costs about 186 bytes compressed at the
agreed rounding (the fixture, whose atlas declares 25 of them: 5,856 cells in 1,023 KB of its 1,125 KB, 175 bytes a row),
so 1,000 samples at the cap make about 71 MiB.

## 10. Versioning

- `dataset_format` is the contract version. It stays `1` while changes are only additions a v1 reader can ignore
  safely: **none** in v1, because a v1 reader refuses unknown sheets, columns, parts, Provenance keys and reason codes.
- Any change to a sheet, a column, a type, an allowed value (a new group label or a new reason code included; both are
  also Atlas contract changes, Atlas 1.5 and 1.6), a Provenance key, the cap, the meaning of a value, the cell or
  background selection or the row order makes `dataset_format = 2`, with this file updated, a new fixture folder
  (`tests/fixtures/behaviour-dataset-v2/`) and a reader that accepts both before any v2 file is published. Rows 2 and 3
  of Provenance keep their place in every format.
- A new condition name is not a format change: conditions are any name of the grammar of section 6 that a visit
  registered.
- `study_version` counts behaviour versions of one study; it is not the format and never shares numbers with the
  study's lipid versions (decision 1).

## 11. Statistics in Nexo, defined once (decision 29)

Median and range only; never a test or a p-value (CONTEXT.md decision 3). The same valid file gives one answer.
- **Share** of behaviour `b` in a sample: `count_b / cells` (`cells >= 1`), in double precision, shown in percent;
  rounding is for display only.
- **Median** of `n` values: the middle value after sorting, or the mean of the two middle values when `n` is even (R
  `median()`, `quantile(type = 7)` at 0.5, d3 `median`). **Range**: the smallest and the largest value. No other
  percentile.
- **Low samples** (`cells < min_cells`) are included in every median and range and marked (as the Atlas's day
  medians keep them, ATLAS `followup.ts:228-242`); never dropped.
- **How many patients** (round 2 LES answer 4, `P0-ANSWERS.md:172-174`; the Atlas's rules): with **2 or more** patients
  with a value in a group (or 2 or more complete pairs, for a response), the median and range are shown, as the Atlas's
  day medians are shown from 2 subjects (ATLAS `followup.ts:228-242`); with **fewer than 3**, the plot also carries the
  Atlas's "too small" note (its `MIN_SUBJECTS` threshold, ATLAS `compare.ts:255-263`); with **1**, the point is drawn
  alone, with no median and no range.
- **Diagnosis pending** never enters a group plot (decision 6); such patients are counted apart.
- **Draws not exported** (`withheld`, `nothing`) never enter a statistic; they are counted and listed apart with their
  reasons (section 3.2).

| Sheet | Level 1: one patient, one draw | Level 2: groups of patients | Level 3: same patient over visits |
|---|---|---|---|
| Draws | The draw's status, conditions filmed and exported, and its losses in words (section 3.2) | Draws not exported, counted per reason | A day whose draw is not exported shows "no behaviour" with its reason |
| Samples | The draw's conditions, positions, movies, cells, low mark, minutes | Per patient and condition the draw of section 4 and its group | Numbered days only (D0, D2, D5), missing visits shown as missing; undated draws listed apart |
| Behaviours | Shares per condition, `Control` vs condition | Per group: median and range over patients of the share. Response: per patient `share(c) - share(Control)` in percentage points, then median and range per group | Shares by day per condition; change from D0 = `share(day) - share(D0)` in percentage points, only for a patient with a D0 sample in that condition (no D0: no change shown, never imputed); day medians over the patients with that day |
| Transitions | Row shares `count / row sum` per `from` row with a sum above 0; "no windows" otherwise; window note; `missing` with its reason (section 3.5) | Per patient (section 4 draw, status `ok`) row shares; per matrix cell median and range over the patients that have that `from` row; `missing` samples counted apart | Matrix by day, same rules |
| Cells, Background | Cell map (Cells coloured B1..B5 over the Background in grey, or without it and with the note of section 3.7) and measures by behaviour (median and range of the selected cells, labelled "of up to 400 cells") | Not in v1 (P0-ANSWERS round 1, answer 8) | Cell map and measures by day |

## 12. How Nexo carries the dataset kind (decision 31)

The Nexo API session already has a field `kind` meaning `legacy` or `collab` (`frontends/nexo-api/session.R:594`,
`:644`), and the reopen RPC's audit event uses `kind` for order or study (`db/admin/migrations/0060_nexo_staff_reopen.sql:32`,
`:38`, `:47`). The dataset's kind is therefore **never** called `kind` outside SQL audit fields:
- Admin (P0-ANSWERS G1): no column on any lipid table and no kind column in any function; the four lipid lookups stay
  byte-identical, and behaviour datasets have their own lookups from P3 (`admin.nexo_behaviour_dataset`,
  `admin.nexo_behaviour_dataset_for_caller`, `admin.nexo_behaviour_datasets_for_caller`,
  `admin.nexo_behaviour_dataset_reopen`; `docs/integration/behaviour-admin.md` section 6).
- Nexo API (R): `datasetKind` on the dataset row and the session's dataset comes from which lookup answered (a lipid
  lookup: `lipidomics`; a behaviour lookup: `behaviour`); `GET /datasets` merges the two lists, each under its own size
  cap. `s$kind` stays legacy/collab, untouched. A missing `datasetKind` means `lipidomics` and takes today's path.
- Nexo app (TypeScript): `datasetKind?: 'lipidomics' | 'behaviour'` (a listed value the app does not know reads as `'other'`) on the session's dataset and on listing rows; the
  workbook's `Provenance.dataset_kind` must equal it. Checkpoints of behaviour sessions carry `datasetKind` in their own
  member (P4).

## 13. The fixture

`tests/fixtures/behaviour-dataset-v1/` (README there): `bridge-input.json` (a synthetic Admin snapshot and a bridge pair
that follows Atlas 1.7 exactly: every table P3 reads, with the DDL's columns in DDL order and the 2.0 formats, cell
coordinates and measures included), `generate.mjs` (seed 0; its build stage reads only the frozen input) builds
`behaviour-dataset-v1.xlsx` with the rules of section 8; `check.mjs` checks the input against Atlas 1.7, the workbook
against sections 2-9, re-derives every value from the input, runs a leak test against every identifier of the input and
lists the cases covered; `check-mutations.mjs` shows 31 refusals without echoed values. Cases: undated donor draws, a
donor with two undated draws, a patient with an undated draw after its numbered days, PX-100 after PX-19, every Draws
status (an exported draw with a lost condition, a draw that lost every condition, a draw with nothing filmed, a draw
whose Atlas rows carry another issuance, a withheld draw), information codes, a single-condition draw, a registered
composite condition, a mixed-group draw, `window_settings_unknown` and `transitions_bad_state`, a `from` row with no
windows, low samples and a one-cell sample, three samples above the cap, empty minutes with both codes, cells without a
map position, empty and missing measures, the 2,000-cell background, and six visits or tokens the build must leave out.

## 14. Corrections to the shared documents

None outstanding. The round 2 corrections are in place: CONTEXT.md's "Dataset kind" names `datasetKind`, taken from which lookup answered (`:107-116`, after G1)
and the own table (`:41`); `P0-ANSWERS.md:162-163` records `labNaming.ts:7`.

## 15. Open questions

None for this document: the four questions of round 2 were answered (`P0-ANSWERS.md:165-178`, answers 1 to 4: no lipid
column, the kind now given by which lookup answered (G1); a 32-hex publication id; undated draws after every numbered day; the patient
counts of section 11).

## 16. Disposition of the round 1 findings

"Atlas contract": the finding belongs to the Atlas's contract 1.7; what the workbook needs from it is stated here.
`behaviour-admin.md` = `docs/integration/behaviour-admin.md`. Names are those of this final fix.

| Finding | Disposition |
|---|---|
| NEON-1 | Accepted: Provenance `window_frames` and `smoothing` (3.0, 3.1); the bridge field is Atlas contract (decision 16). |
| NEON-2 | Accepted: `transitions_status` per sample, no rows when `missing`, never zeros (3.3, 3.5, section 5). The bridge side is Atlas contract. |
| NEON-3 | Accepted: one grammar on both sides, a letter in every part, controls as `Control` (3.3, section 6; decision 11, F2). |
| NEON-4 | Accepted: one draw per patient and numbered day, check `day_duplicate` (section 4, 5); `check-mutations.mjs` case 6. |
| NEON-5 | Accepted: undated draws count once between groups by `draw_order`, never on the day axis; the response uses the first draw with both conditions (section 4, 11). |
| NEON-6 | Accepted: errors carry check code, sheet, row and contract column, never a value (section 7); `check.mjs` prints no value or tag; `check-mutations.mjs` proves it on 18 injected texts. |
| NEON-7 | Changed: the Admin's own checks on the one free-text column, the grammar and the guards on every unit (section 6). The Atlas writer guard is Atlas contract (1.3). |
| NEON-8 | Accepted: `cells >= 1`, a 0-cell condition is not exported and is reported as `zero_cells` (3.2, 3.3). |
| NEON-9 | Accepted: every control, `Vehicle` included, crosses as `Control`; a raw control word is refused (3.3, section 6). |
| NEON-10 | Accepted: under 80 MiB, below the 90 MiB download cap (section 1, 9). |
| NEON-11 | Accepted: exactly seven labels; a new one is a format change (3.2, section 10). |
| NEON-12 | Accepted: `atlas_version` is an integer (3.1). |
| NEON-13 | Accepted: `bridge_written_at` is ISO 8601 UTC with milliseconds, copied (3.1). |
| NEON-14 | Accepted: the Draws sheet carries per-draw status, counts and loss codes (3.2, F4); `missing_measures`, `movies` and `transitions_status` as before. |
| NEON-15 | Accepted: row shares only where the row sum is above 0, otherwise "no windows" (3.5, section 11). |
| NEON-16 | Accepted: identifier checks only on free-text cells (conditions) and metadata, never on fixed-vocabulary columns (section 6). |
| NEON-17 | Accepted: `draw_order` breaks the tie (day, reception date, token); patient order is numeric, conditions by code point (section 8). |
| NEON-18 | Accepted: one rule, the Atlas's selection copied by `seq` (3.6), the background copied with its status (3.7). |
| NEON-19 | Accepted: `min_cells` 1 to 10,000 (G2; 1 to 1,000 before) and `cells_per_sample_cap = 400` on both sides (3.1, F6). |
| ASTRA-1 | Accepted in `behaviour-admin.md` section 3 (study inclusion); Draws has one row per eligible visit (3.2). |
| ASTRA-2 | Accepted in `behaviour-admin.md` section 4 (own signature function, bound to version, sha256 and manifest). |
| ASTRA-3 | Accepted in `behaviour-admin.md` sections 3 and 4 (own attestation row; privacy re-checked at publish and sign). |
| ASTRA-4 | Accepted: own table, versions counted within behaviour (section 1, 3.1, 10; `behaviour-admin.md` section 2). |
| ASTRA-5 | Accepted: the pair key is `publication_id`, 32 lower-case hex (3.0, 3.1). |
| ASTRA-6 | Accepted in `behaviour-admin.md` section 5 (registry revision, a build-time gate). |
| ASTRA-7 | Accepted in `behaviour-admin.md` sections 3 and 4 (re-check over the frozen manifest at publish and sign, F9). |
| ASTRA-8 | Accepted in `behaviour-admin.md` section 7 (lab-only mapping and change list by opaque draw id). |
| ASTRA-9 | Atlas contract (writer failure points); the Admin's reading of them is `admin-atlas-bridge.md` A2, A3. |
| ASTRA-10 | Accepted: Draws `conditions_filmed`, `conditions_exported` and losses tell a lost condition from a single-condition draw (3.2). |
| ASTRA-11 | Accepted: a withheld draw is a Draws row with its reason (3.2). |
| ASTRA-12 | Accepted: closed grammar; a label that does not fit is withheld by the bridge and never mapped by the Admin (section 6). |
| ASTRA-13 | Accepted: `positions`, not wells (3.3). |
| ASTRA-14 | Accepted: Provenance `window_frames` and `smoothing` (`on`/`off` from 0/1, since booleans are forbidden); settings per token (3.1, 3.5, F5). |
| ASTRA-15 | Accepted: `draw_order` from day, reception date, token, over every Draws row; one comparator in P3 and the fixture (section 8). |
| ASTRA-16 | Accepted: the Atlas's pre-sampling order and `seq`, copied (3.6). |
| ASTRA-17 | Accepted: undated donors count once by `draw_order`; pairs use the first draw with both (section 4). |
| ASTRA-18 | Accepted: section 11 defines shares, median, range, response and change from D0, transition row shares, the missing-baseline result and the patient counts. |
| ASTRA-19 | Accepted: minutes empty with their code (3.3); the computation is Atlas contract. |
| ASTRA-20 | Accepted: integer `atlas_version`, millisecond instant copied, cap fixed at 400, `min_cells` 1 to 10,000 (3.1; G2). |
| ASTRA-21 | Accepted: under 80 MiB (section 9). |
| ASTRA-22 | Accepted: grammar, guards on every unit and the client's codes and terms on conditions (section 6). |
| ASTRA-23 | Accepted: package parts and every metadata text element fixed and checked (section 2, 5). |
| ASTRA-24 | Accepted in `behaviour-admin.md` section 6 (listing change with `members_prepare`). |
| ASTRA-25 | Accepted: `datasetKind` in the API and app, from which lookup answered (no SQL kind column, G1), `kind` untouched (section 12). |
| ASTRA-26 | Accepted: zip entry dates set explicitly per entry; the clock is never frozen (section 8). |
| ASTRA-27 | Atlas contract (its privacy test); the workbook allows exactly one instant (section 2). |
| ASTRA-28 | Accepted: format probe first, a fixed precedence, and the real response fields (section 7). |
| ASTRA-29 | Accepted: `bridge-input.json` in Atlas 1.7 form plus `check.mjs` re-derive every value (section 8, 13). |
| SOL-1 | Accepted for the workbook (section 6 blocks such labels at build); the writer guard is Atlas contract. |
| SOL-8 | Accepted: `transitions_status` separates a missing matrix from 25 measured zeros (3.3, 3.5). |
| SOL-9 | Accepted: exact membership in the seven labels (3.2). |
| SOL-10 | Accepted: `draw_order` is the privacy-safe ordering input (3.2, section 8). |
| SOL-12 | Accepted: section 4 states that the follow-up rule differs from the Atlas's "Between diseases" view. |
| SOL-15 | Accepted: raw atlas coordinates on the Cells scale, a cap rather than a fixed count (3.7; Atlas 3.5). |
| SOL-20 | Accepted: one shared condition vocabulary (3.3, section 6). |

## 17. Round 3 BLOCKING findings

Each LES-side BLOCKING finding of `docs/integration/nexo-behaviour/reviews/round3/INDEX.md` and the section that now
settles it (here, or in the document named).

| Finding | Settled in |
|---|---|
| NEON3-1 | 3.0 and 3.1: `bridge_publication_id` is 32 lower-case hex, copied (Atlas 2.0); `check.mjs` checks that form; `behaviour-admin.md` 2 types it as text. |
| NEON3-2 | 3.0 (every bridge value mapped, none restated); 3.2 (Draws: `status`, counts and `losses` from `behaviour_token` and `behaviour_loss`; no group status); the fixture's input uses the 1.7 tables and codes. |
| NEON3-3 | 3.0 and 3.1: `window_frames` copied; `smoothing` 0/1 mapped to `off`/`on`; `missing_measures` parsed from JSON and written in `MEASURE_INFO` order; `registry_revision` kept out of the file. |
| NEON3-4 | 3.1 `background_status`; 3.7 (rows per status, what Nexo shows, `withheld` never shown as `none`); section 5 `background_rows`. |
| NEON3-5, NEON3-6 | Section 6: registered spelling (F2), a letter in every part, guards on every unit and every part. |
| NEON3-7, ASTRA3-7 | 3.0 (copied, never clamped or cleared); 3.1 `min_cells` 1 to 10,000 (G2, which replaces F6's 1 to 1,000); 3.2 `conditions_filmed` 0 to 99; 3.6 both coordinates or neither. |
| NEON3-8, NEON3-9, ASTRA3-1, ASTRA3-2, ASTRA3-3 | `behaviour-admin.md` sections 3 and 4 (F9); section 6 item 2 here. |
| ASTRA3-4 | 3.2 (the Draws sheet, every eligible visit with its status and losses); section 4 and 11 (how Nexo shows draws not exported). |
| ASTRA3-5 | 3.1 and 3.5 (window settings per token: every `ok` matrix uses the Provenance settings; the others are `missing` with their code). |
| ASTRA3-6 | Sections 8 and 13: the fixture's input carries every value P3 reads, the build stage cannot draw a value, `check.mjs` re-derives every value. |

IMPLEMENTATION findings of this document, settled here: NEON3-14 (3.1, 3.2: the bounds of F6), ASTRA3-13 (`check.mjs`
accepts the 32-hex id), ASTRA3-11 in part (every text element of `docProps/app.xml` pinned, print headers and footers
refused; section 2), NEON3-11 in part (`check.mjs` no longer names an XML tag), NEON3-12 in part (the patient-count rule
of section 11). Left for phases P4 and P5:
- NEON3-10: P4's reader implements the guards of section 6 exactly as `check.mjs` does (grammar on every part, digits,
  dates, tokens, group and assay words, raw control words), with the Atlas's test 11 labels as its cases.
- NEON3-11, ASTRA3-11: P4 also refuses any XML text outside the cells and the pinned metadata (for example a sheet's
  `sheetPr` code name) and never prints a tag or attribute read from the package.
- NEON3-12: P4 and P5 define whether level 3 day medians are per group (and leave `Diagnosis pending` out) and what a
  measure summary shows for a behaviour with one cell or no finite value.
- ASTRA3-12: P4 keeps the originating Admin version on behaviour sessions and checkpoints, so client access is checked
  against that version on every reopen.
- ASTRA3-22: P4 appends behaviour rows to the client dataset list so that one bad behaviour row cannot make the whole
  list unavailable.
- ASTRA3-23: P4 specifies the behaviour preview path (what the API returns before a session opens).
- ASTRA3-24: P4 defines measure summaries when some or all values of a behaviour are empty.
- ASTRA3-25: P4's reader returns the first failure in the section 7 order and never throws on malformed input;
  `check.mjs` already guards the instant and pseudonym parsing but still lists every failure.
