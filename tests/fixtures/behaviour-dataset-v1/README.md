# Behaviour workbook v1: synthetic fixture

The behaviour dataset file of `docs/integration/behaviour-dataset.md`, built from synthetic data only (seed 0): no
real patient, sample, study, date or file name. Phase P3 (Admin build) and phase P4 (Nexo API reader) test against
these same bytes.

| File | What it is |
|---|---|
| `behaviour-dataset-v1.xlsx` | The fixture (87 samples of 44 draws of 20 subjects PX-01..PX-20, 21,966 cell rows, 4,188,013 bytes). |
| `generate.mjs` | Writes the fixture deterministically (seed 0, every timestamp fixed at `built_at`), with exceljs 4.4.0. |
| `check.mjs` | Checks a workbook against every rule and invariant of the contract (sections 2-9), and the fixture's coverage. |

sha256 of `behaviour-dataset-v1.xlsx`:

```
4180ed1b4359a15604b09ac4faa2e8fccc26dd0aeeaddd10f7a864063139eb99
```

## Regenerate and check

From the repository root, with Node 22:

```
(cd packages/admin-ingest && npm ci)
node tests/fixtures/behaviour-dataset-v1/generate.mjs
node tests/fixtures/behaviour-dataset-v1/check.mjs
shasum -a 256 tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx
```

`generate.mjs` prints the sha256 above and `check.mjs` prints `ok <sha256>`. A different sha256 means the generator,
exceljs or jszip changed: the contract's determinism rule (section 8) is broken, or the fixture must be regenerated
on purpose, with this README updated in the same commit. `check.mjs <file.xlsx>` checks any other behaviour workbook
(without the fixture's coverage checks).

## What the fixture covers

- PX-01..PX-05 Healthy donor, D0 only; PX-06..PX-10 Hospitalized control; PX-11..PX-15 Severe sepsis; PX-16..PX-19
  Septic shock; PX-20 Diagnosis pending (D0 and a draw whose day is empty).
- Missing visits: PX-08 (no D5), PX-13 (no D2), PX-17 (D0 only), PX-19 (no D5).
- Conditions Vehicle and TL0259; PX-12's D0 draw has Vehicle only (between groups its TL0259 day is D2, the Atlas rule).
- 2 or 3 wells per sample; both recording orders (Vehicle first, TL0259 first).
- Low samples: S006 (29 cells), S030 (18), S064 (24), and S022 with no cell (B1..B5 all 0, 25 zero transitions,
  no Cells row). Ten samples above the cap of 400 (400 Cells rows each).
- Measures rounded to 3 decimals here only to keep the file under the 5 MB commit limit; the real build never rounds.
