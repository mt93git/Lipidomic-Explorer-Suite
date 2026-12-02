# Synthetic patient follow-up (phase 1)

All identifiers and measurements are invented. `followup-synthetic.xlsx` follows
the adjacent `admin-dataset-v1-synthetic.xlsx` fixture and
`packages/admin-ingest/src/workbook.ts`: `Abundance`, `Metadata`,
`Internal_Standards`, `QC_Injections`, and `Provenance` sheets. Metadata contains
exactly `FullName`, `Group1Term`, `Group2Term`, `ReplicateTerm`, `PatientTerm`,
and `TimePointTerm`; sample columns match `FullName` in order.

P01–P04 are Control, P05–P08 Treated. Visits are D0, D1, D3, D7; **P03/D3 and
P07/D7 are absent**, leaving 30 of 32 visits. There are 30 species across PC,
PE, LPC, SM, Cer, and TAG. Each patient has a persistent offset; only Treated
has an increasing time effect, with small seeded measurement noise. Absent
visits are omitted, not zero-filled. No abundance cells are missing.

## Regenerate and validate

From the repository root (Python 3.10+):

```sh
python3 -m venv /tmp/followup-fixture-venv
/tmp/followup-fixture-venv/bin/pip install openpyxl==3.1.5
/tmp/followup-fixture-venv/bin/python tests/dual-ui/fixtures/make_followup_synthetic.py
/tmp/followup-fixture-venv/bin/python tests/dual-ui/fixtures/make_followup_synthetic.py --check
```

The generator uses seed `20261130` and fixed workbook/ZIP timestamps. `--check`
checks sheet/header alignment, patient/group/visit counts, missing visits,
species/classes, numeric values and time effects, then compares both committed
outputs byte for byte. Provenance describes the generated TSV used for its hash.

`followup-bad-paste.tsv` plants four independent mistakes. Row numbers exclude
the header and match the Admin grid labels:

| Row | Mistake | Expected annotated field |
| --- | --- | --- |
| 3 | P01/D7 repeats row 2, with a distinct FullName | PatientTerm or TimePointTerm |
| 4 | D1 has an empty patient | PatientTerm |
| 6 | `Day 7` mixes with the existing `D7` spelling | TimePointTerm |
| 7 | P08 has D1 but no D0 | PatientTerm or TimePointTerm |

The spec requires one annotated field and one issue-list item per planted row,
four in total. It checks accessible field descriptions, without matching message
wording. Pair/baseline issues may attach to either member of the patient/time pair.

## Staging Playwright journeys

Specs and the isolated runner are in `frontends/admin/e2e/followup/`. Both specs
skip **before browser setup** unless `FOLLOWUP_E2E=1` **and** `FOLLOWUP_BASE_URL`
are set. Use this runner; it starts no local server and runs no seed scripts.

Prerequisites: deploy the follow-up Admin checks and Nexo Prepare UI, sign in as
staging lab staff with workbook-upload access, and use a dedicated synthetic
Received/Registered order with none of the TSV's FullNames already registered.
The Admin spec only pastes/reviews; it never saves. The Nexo spec uploads the
committed workbook and creates a prepared session; the uploaded dataset ID is
recorded as a test annotation for later cleanup through normal staging tools.

```sh
cd frontends/admin
npm ci
# Optional: point Playwright at an existing browser cache on your machine.
# export PLAYWRIGHT_BROWSERS_PATH=<path to your ms-playwright cache>
# If this Playwright version's Chromium is missing:
npx playwright install chromium

# Sign in in the opened browser, then close it to save the staff session locally.
npx playwright codegen --save-storage=/tmp/followup-staff.json https://YOUR-STAGING-HOST/admin/sign-in

FOLLOWUP_E2E=1 \
FOLLOWUP_BASE_URL=https://YOUR-STAGING-HOST \
FOLLOWUP_STORAGE_STATE=/tmp/followup-staff.json \
FOLLOWUP_ORDER_CODE=YOUR-SYNTHETIC-ORDER \
npx playwright test --config=e2e/followup/playwright.config.ts
```

`FOLLOWUP_BASE_URL` is the origin serving `/admin` and `/nexo-staging/`.
Override `FOLLOWUP_NEXO_PATH` if Nexo has another path (for example `/nexo/`).
Keep authentication state outside the repository. To run just one journey,
append `admin-registry.spec.ts` or `nexo-prepare.spec.ts` to the test command.

Nexo assertions allow a named follow-up region/group and either `D7` or `Day 7`
labels. They require all eight patients, the four days in order, two missing
visits, and all 30 observed samples selected. A dedicated follow-up confirmation
button, when present, precedes `Prepare and check`. The test does not manually
choose paired: the confirmed API design must be `paired` and the Quality check
screen must open. These are forward specs for the parallel UI work.

Static checks and default-skip verification, without staging access:

```sh
npx tsc -p e2e/followup/tsconfig.json
npx eslint e2e/followup --max-warnings=0
env -u FOLLOWUP_E2E -u FOLLOWUP_BASE_URL npx playwright test --config=e2e/followup/playwright.config.ts
```

Existing unit checks: from `frontends/admin`, run
`npm test -- tests/sample-checks.test.ts`; from `packages/admin-ingest`, run
`npm ci && npm test -- test/workbook.test.ts`.
