# Behaviour workbook v1: synthetic fixture

The behaviour dataset file of `docs/integration/behaviour-dataset.md` (round 2), built from synthetic data only (seed 0):
no real patient, sample, study, token or file name; every date is in 2099. Phase P3 (Admin build) and phase P4 (Nexo API
reader) test against these same bytes.

| File | What it is |
|---|---|
| `bridge-input.json` | What P3 reads, synthetic: an Admin snapshot (study `STD900`, its visits and four visits it must leave out, the client's pseudonyms, the Admin's registry revision) and an Atlas bridge pair (status and export metadata with one `publication_id`, per-token facts, per-condition rows with every track's behaviour, the atlas background population). |
| `behaviour-dataset-v1.xlsx` | The workbook P3's rules build from it: 84 samples of 43 draws of 20 subjects, 6,392 cell rows, 2,000 background cells, 1,288,019 bytes. |
| `generate.mjs` | Writes both files deterministically (seed 0) with exceljs 4.4.0 and jszip 3.10.2; every zip entry date is set explicitly (1980-01-01T00:00:00Z), the clock is never read or frozen. |
| `check.mjs` | Checks a workbook against the contract: reader checks in the section 7 precedence, package and document metadata, build rules; for the fixture, re-derives every row from `bridge-input.json` with its own code (study inclusion, token and issue, pseudonyms, `draw_order`, condition order, cell and background selection), runs a leak test against every identifier of the input and lists the cases covered. It never prints a cell value. |
| `check-mutations.mjs` | Breaks the fixture twelve ways and checks that `check.mjs` refuses each copy with the expected code without printing the injected text. |

sha256 of `behaviour-dataset-v1.xlsx`:

```
bde9c76d9d0d3978d25626fc7828d2bf001e4daa243376bba151f4e2768b4ba0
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
any other behaviour workbook (without the joins, leak test and coverage, which need `bridge-input.json`).

## What the fixture covers

- PX-01..PX-05 Healthy donor, every draw undated (a donor's visit has no study day); PX-05 has two undated draws
  (`draw_order` 1 and 2 by reception date). PX-06..PX-10 Hospitalized control, PX-11..PX-15 Severe sepsis,
  PX-16..PX-19 Septic shock, with D0, D2, D5 and visits missing (PX-08 no D5, PX-13 no D2, PX-17 D0 only, PX-19 no
  D5, and PX-10 D2 and PX-15 D2 below); PX-13 also has an undated draw after its numbered days. PX-100 Diagnosis
  pending with one undated draw: patient order is by number, so PX-100 comes after PX-19.
- Conditions `Control` (the reference, always first) and `TL0259`. PX-12 D0 was filmed in `Control` only
  (`conditions_filmed` 1); PX-14 D2 was filmed in both and `TL0259` was withheld by the bridge (`conditions_filmed` 2,
  one row).
- PX-19 D2: the Atlas runs disagreed on the group, so the draw is `Diagnosis pending` with `group_status` `mixed`, while
  PX-19's other draws are Septic shock (the group is per draw).
- PX-16 D2 `TL0259`: `transitions_status` `missing`, no Transitions row. Several samples have a transition row whose sum
  is 0 ("no windows").
- 1 to 3 positions and 1 or 2 movies per sample; minutes since the first recording empty (PX-06 D5 `TL0259`, both
  conditions of PX-17 D0), 0 and positive (the subject's first recording that day can be another movie).
- Low samples (under 30 cells), one with a single cell; three samples above the cap of 400 (401, 650 and 1,001 cells),
  whose 400 Cells rows are `evenSubsample` of the tracks ordered by Atlas track id (ids interleave the positions, so
  "position, then cell" would select other tracks).
- A few cells without a map position, a few empty measures; coordinates rounded to 3 decimals, measures to 4
  significant digits.
- Background: 2,000 of 2,300 atlas cells, after dropping those without a finite position.
- Left out, each with bridge rows that the build must not read: a visit of another study's order, an unsplit tube, a
  withdrawn visit, an excluded visit, PX-10 D2 whose rows carry an older issuance, and a token the Admin does not know.
- PX-15 D2: the bridge withheld the whole token (reason `spans_samples`, decision 10); it has no Samples row and
  Provenance `draws_withheld` is 1.
