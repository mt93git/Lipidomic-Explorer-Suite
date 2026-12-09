# Candidate review (Astra, the whole), 2026-12-08

Reviewed: nexo-behaviour/candidate 60dd8ff2d. Coordinator decisions: G8 in P0-ANSWERS.md.

## ASTRA: cambios, 19 findings (17 BLOCKING)

- CANDASTRA-1 · BLOCKING · alta · `storage.R:140` · Enabling behaviour lookups alone exposes unsigned staff checkpoints in shared mode
- CANDASTRA-2 · BLOCKING · alta · `datasets.R:474` · Withdrawal leaves a client able to list and reopen a cached behaviour checkpoint
- CANDASTRA-3 · BLOCKING · media · `behaviour.R:447` · An in-flight open can deliver its first summary after withdrawal
- CANDASTRA-4 · BLOCKING · alta · `0069_behaviour_dataset.sql:410` · A newly assigned patient identifier embedded in a registered condition can survive signing
- CANDASTRA-5 · BLOCKING · alta · `main.tsx:229` · Clients configured for lab preparation have no working handoff
- CANDASTRA-6 · BLOCKING · media · `behaviour-dataset-build.ts:351` · Admin build errors disclose the patient code and reception date
- CANDASTRA-7 · BLOCKING · media · `datasets.R:589` · The original upload filename reaches the session response and checkpoint export
- CANDASTRA-8 · BLOCKING · media · `behaviour.R:242` · Change from D0 can count a Diagnosis pending patient in a named group
- CANDASTRA-9 · BLOCKING · media · `cards.ts:218` · Transition exports report the wrong patient count and lose singleton observations
- CANDASTRA-10 · BLOCKING · media · `behaviour.R:348` · Missing measurements disappear between the workbook and the canvas
- CANDASTRA-11 · BLOCKING · media · `behaviour-dataset-build.ts:416` · Admin can release a workbook whose dataset-wide cell count exceeds 2^53 − 1
- CANDASTRA-12 · BLOCKING · media · `behaviour-dataset-build.ts:407` · Admin and Nexo disagree on draw-wide window-setting losses
- CANDASTRA-13 · BLOCKING · media · `datasets.R:490` · One failing behaviour lookup hides valid lipid checkpoints
- CANDASTRA-14 · BLOCKING · media · `datasets.R:391` · A behaviour lookup outage blocks staff reopening an existing lipid board
- CANDASTRA-15 · BLOCKING · media · `behaviour.R:446` · A rejected behaviour open evicts an unrelated lipid session
- CANDASTRA-16 · BLOCKING · media · `datasets.R:608` · A slow behaviour download still stalls lipid requests
- CANDASTRA-17 · BLOCKING · media · `auth.mjs:125` · The API and sidecar disagree about when behaviour is enabled
- CANDASTRA-18 · IMPLEMENTATION · media · `study-dataset-panel.tsx:67` · The Admin panel generates a link for an unsigned version
- CANDASTRA-19 · IMPLEMENTATION · media · `datasetsList.ts:24` · Start presents a partial listing as complete
