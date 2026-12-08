# Behaviour workbook v1: synthetic fixture

The behaviour dataset file of `docs/integration/behaviour-dataset.md` (P0 final fix), built from synthetic data only
(seed 0): no real patient, sample, study, token or file name; every date is in 2099. Phase P3 (Admin build) and phase P4
(Nexo API reader) test against these same bytes.

| File | What it is |
|---|---|
| `bridge-input.json` | Everything P3 reads, synthetic: an Admin snapshot (study `STD900`, its visits with their registered conditions, five visits it must leave out, the client's pseudonyms, the Admin's registry revision) and an Atlas bridge pair that follows the Atlas contract 1.7 exactly (`docs/integration/nexo-behaviour/atlas-CONTRACT-1.7-behaviour.md`): `registry_status` with `meta`, `tube_status`, `behaviour_meta`, `behaviour_token`, `tube_behaviour`, `behaviour_loss`; `behaviour_export` with its `application_id`, `meta`, `transitions`, `cells` (coordinates and the 27 measures) and `atlas_background`. Each table is `{columns, rows}` with the DDL's columns in DDL order (sections 2.1 and 3.2) and values in the formats of section 2.0 (32-hex `publication_id`, `smoothing` 0/1, `missing_measures` as JSON text). |
| `behaviour-dataset-v1.xlsx` | The workbook P3's rules build from that input alone: 46 draws (42 exported, 1 withheld, 3 with nothing exported) of 20 subjects, 84 samples, 5,856 cell rows, 2,000 background cells, 1,125,402 bytes. |
| `generate.mjs` | Writes both files deterministically (seed 0) with exceljs 4.4.0 and jszip 3.10.2; every zip entry date is set explicitly (1980-01-01T00:00:00Z), the clock is never read or frozen. Stage 1 plays the Atlas and the Admin; then the input is frozen as JSON and the random source is sealed (a draw throws), so stage 2, P3's build, can only copy what the input holds (F10). |
| `check.mjs` | Checks a workbook against the contract: reader checks in the section 7 precedence, package and document metadata, build rules. For the fixture it also checks `bridge-input.json` against the Atlas contract 1.7 (tables, DDL columns, the 2.0 formats, the pair, R5 completeness, the 1.6 identities of every token), then re-derives every Draws, Samples, Behaviours, Transitions, Cells, Background and Provenance value from it with its own code, runs a leak test against every identifier of the input and lists the cases covered. It never prints a cell value. |
| `check-mutations.mjs` | Breaks the fixture 31 ways and checks that `check.mjs` refuses each copy with the expected code without printing the injected text. |

sha256 of `behaviour-dataset-v1.xlsx`:

```
4b4c34dca4ba7a4f96efdb2a289ab1e15486655a6067c41e120a51ed752b41c3
```

## Regenerate and check

From the repository root, with Node 22:

```
(cd packages/admin-ingest && npm ci)
node tests/fixtures/behaviour-dataset-v1/generate.mjs
node tests/fixtures/behaviour-dataset-v1/check.mjs
node tests/fixtures/behaviour-dataset-v1/check-mutations.mjs
shasum -a 256 tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx
```

`generate.mjs` prints the sha256 above and `check.mjs` prints what it checked, the cases covered and `ok <sha256>`. A
different sha256 means the generator, exceljs or jszip changed: the determinism rule (contract section 8) is broken, or
the fixture must be regenerated on purpose, with this README updated in the same commit. `check.mjs <file.xlsx>` checks
any other behaviour workbook (without the input checks, joins, leak test and coverage, which need `bridge-input.json`).

## What the fixture covers

- PX-01..PX-05 Healthy donor, every draw undated (a donor's visit has no study day); PX-05 has two undated draws
  (`draw_order` 1 and 2 by reception date). PX-06..PX-10 Hospitalized control, PX-11..PX-15 Severe sepsis,
  PX-16..PX-19 Septic shock, with D0, D2, D5 and visits missing; PX-13 also has an undated draw after its numbered days.
  PX-100 Diagnosis pending with one undated draw: patient order is by number, so PX-100 comes after PX-19.
- Conditions `Control` (the reference, always first), `TL0259` and the registered composite `LTB4+fMLP` (PX-11 D0,
  PX-16 D0). Every non-control condition is one the visit registered (`conditions` of the Admin snapshot, F2).
- Draws (F4): PX-12 D0 filmed in `Control` only (filmed 1, exported 1); PX-14 D2 lost `TL0259` (`condition_pending:1`,
  filmed 2, exported 1); PX-09 D5 lost both conditions (`nothing`, filmed 2, `zero_cells:1,condition_not_eligible:1`);
  PX-17 D2 has nothing filmed yet (`nothing`, filmed 0); PX-15 D2 was withheld whole (`samples_differ:1`); PX-10 D2's
  Atlas rows carry an older issuance of its token, so the Admin ignores them and the draw is `nothing`, filmed 0;
  PX-07 D0 and PX-11 D2 carry information codes (`phago_runs`, `runs_not_visible`). Only exported draws have Samples rows.
- PX-19 D2: the Atlas runs disagreed on the group (`groups_mixed`), so the draw is `Diagnosis pending`, while PX-19's
  other draws are Septic shock (the group is per draw).
- Transitions: PX-18 D5 has `window_settings_unknown:2` (both rows `missing`, counts and cells present, F5); PX-16 D2
  `TL0259` has `transitions_bad_state:1`. Several samples have a transition row whose sum is 0 ("no windows").
- 1 to 3 positions and 1 or 2 movies per sample; minutes empty with `minutes_unknown` (PX-06 D5 `TL0259`) and
  `minutes_span_clock_groups` (both rows of PX-17 D0), 0 and positive.
- Low samples (under `min_cells` 30), one with a single cell; three samples above the cap of 400 (401, 650 and 1,001
  cells), whose 400 Cells rows are the Atlas's `cells` rows copied by `seq`.
- A few cells without a map position (both coordinates empty), a few empty measures, and two measures the atlas version
  does not declare (`missing_measures` `["MeanAR3","StdMinAxis"]` on the bridge, `MeanAR3,StdMinAxis` in Provenance).
- Background: 2,000 atlas cells, `background_status` `ok`.
- Left out, each with Atlas rows that the build must not read: a visit of another study's order, an unsplit tube, a
  visit reached only through an archived order, a withdrawn visit, an excluded visit, and a token the Admin does not know.
- Not covered by this fixture, left to P3's own tests (`docs/integration/behaviour-admin.md` section 9): the freshness
  clock (the fixture has no "now"), a `background_status` other than `ok`, and the study joins themselves (each visit
  carries its relation to the study already resolved).
