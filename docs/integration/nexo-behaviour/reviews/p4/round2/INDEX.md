# P4 review, round 2 (Sol 6.2 and Astra), 2026-12-08

Reviewed: fix 2 (c204046d6 to 2f4717c03) on top of e92906c8c. Coordinator decisions: G6 in P0-ANSWERS.md.

## SOL: cambios, round 1 findings 27 closed, 9 partly; 15 new findings (13 BLOCKING)

- P4SOL-1 · partly
- P4SOL-3 · partly
- P4SOL-7 · partly
- P4SOL-15 · partly
- P4ASTRA-1 · partly
- P4ASTRA-5 · partly
- P4ASTRA-8 · partly
- P4ASTRA-9 · partly
- P4ASTRA-16 · partly

- P4R2SOL-1 · BLOCKING · alta · `plumber.R:211` · Workbook parsing occupies the shared API process for minutes
- P4R2SOL-2 · BLOCKING · media · `behaviour_reader.R:599` · Provenance probing can hide an unsupported format or return 500
- P4R2SOL-3 · BLOCKING · media · `behaviour_reader.R:534` · Local cell sequence validation still loses first-failure precedence
- P4R2SOL-4 · BLOCKING · alta · `behaviour_reader.R:213` · Unchecked workbook XML survives validation
- P4R2SOL-5 · BLOCKING · media · `behaviour_reader.R:711` · The reader imposes an undocumented loss-count ceiling
- P4R2SOL-6 · BLOCKING · alta · `run.R:35` · The JSON serializer silently changes valid integer counts
- P4R2SOL-7 · BLOCKING · alta · `datasets.R:685` · A behaviour list failure hides a healthy lipid list
- P4R2SOL-8 · BLOCKING · media · `behaviour.R:266` · Singleton transition cells can be rendered as zero
- P4R2SOL-9 · BLOCKING · media · `behaviour.R:587` · Checkpoint reopen trusts manifest study metadata
- P4R2SOL-10 · BLOCKING · media · `behaviour.R:529` · A successful checkpoint save can produce an unreadable checkpoint
- P4R2SOL-11 · BLOCKING · alta · `session.R:808` · Soft memory eviction defeats behaviour admission protection
- P4R2SOL-12 · BLOCKING · media · `plumber.R:209` · Malformed multipart settings escape the fixed error handler
- P4R2SOL-13 · BLOCKING · media · `check.mjs:213` · The conformance tools still contradict G2
- P4R2SOL-14 · IMPLEMENTATION · media · `check.mjs:262` · The workbook checker enforces a publication-only minimum
- P4R2SOL-15 · IMPLEMENTATION · media · `test_api_behaviour_session.R:141` · Several test assertions miss the path they describe

## ASTRA: cambios, round 1 findings 24 closed, 12 partly; 24 new findings (17 BLOCKING)

- P4ASTRA-1 · partly
- P4ASTRA-5 · partly
- P4ASTRA-8 · partly
- P4ASTRA-9 · partly
- P4ASTRA-10 · partly
- P4ASTRA-12 · partly
- P4ASTRA-15 · partly
- P4ASTRA-16 · partly
- P4SOL-3 · partly
- P4SOL-5 · partly
- P4SOL-10 · partly
- P4SOL-11 · partly

- P4R2ASTRA-1 · BLOCKING · alta · `behaviour.R:361` · A valid workbook blocks unrelated sessions for minutes
- P4R2ASTRA-2 · BLOCKING · alta · `session.R:811` · The memory guard can discard unsaved lipid work after a capacity refusal
- P4R2ASTRA-3 · BLOCKING · alta · `behaviour_reader.R:619` · Workbook XML reaches the Plumber log through an unhandled error
- P4R2ASTRA-4 · BLOCKING · alta · `dataset_upload.R:151` · External JSON still reaches a parser that can open files or URLs
- P4R2ASTRA-5 · BLOCKING · alta · `behaviour.R:487` · Autosave can commit successfully and report HTTP 500 with the old revision
- P4R2ASTRA-6 · BLOCKING · alta · `behaviour_reader.R:215` · Hidden metadata survives validation in the retained workbook
- P4R2ASTRA-7 · BLOCKING · media · `behaviour_reader.R:185` · The ZIP byte-count check accepts truncated data and a bad CRC
- P4R2ASTRA-8 · BLOCKING · alta · `projects.mjs:149` · One failed behaviour authorization lookup hides available lipid projects
- P4R2ASTRA-9 · BLOCKING · media · `behaviour.R:586` · A checkpoint can mislabel the verified Admin dataset
- P4R2ASTRA-10 · BLOCKING · media · `behaviour_reader.R:869` · A package refusal can send a behaviour upload into the lipid reader
- P4R2ASTRA-11 · BLOCKING · media · `behaviour_reader.R:470` · A later Provenance gap overrides the required format decision
- P4R2ASTRA-12 · BLOCKING · media · `behaviour_reader.R:402` · An invalid Excel column is silently reassigned
- P4R2ASTRA-13 · BLOCKING · media · `behaviour.R:420` · The saved canvas can have types the frontend cannot consume
- P4R2ASTRA-14 · BLOCKING · media · `behaviour.R:373` · An accepted upload name can make its saved checkpoint unreadable
- P4R2ASTRA-15 · BLOCKING · media · `storage.R:150` · Reopening one workspace's checkpoint marks another workspace's session dirty
- P4R2ASTRA-16 · BLOCKING · media · `behaviour.R:554` · A staff checkpoint loses its withdrawn source on cold reopen
- P4R2ASTRA-17 · BLOCKING · media · `behaviour_reader.R:421` · Distinct valid transition counts become the same number on the wire
- P4R2ASTRA-18 · IMPLEMENTATION · media · `datasets.R:685` · The opt-in R dataset list still fails as a whole
- P4R2ASTRA-19 · IMPLEMENTATION · media · `auth.mjs:143` · Every behaviour RPC 404 is cached as a definitive denial
- P4R2ASTRA-20 · IMPLEMENTATION · baja · `behaviour.R:391` · Closing a session leaves its private workbook copy until garbage collection
- P4R2ASTRA-21 · IMPLEMENTATION · baja · `behaviour_reader.R:474` · The reader still allocates dense character matrices per chunk
- P4R2ASTRA-22 · IMPLEMENTATION · baja · `plumber.R:366` · Two lipid routes change process-wide timing state before the kind guard
- P4R2ASTRA-23 · IMPLEMENTATION · baja · `engine.mjs:154` · Successful engine recovery retains the unsupported reason
- P4R2ASTRA-24 · IMPLEMENTATION · baja · `test_api_behaviour_reader.R:24` · The golden reader test's full Cells row-count assertion is vacuous

