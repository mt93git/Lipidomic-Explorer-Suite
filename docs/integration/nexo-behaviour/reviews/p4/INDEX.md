# P4 review findings (Sol 6.2 and Astra), 2026-12-08

## SOL: cambios, 15 findings

- P4SOL-1 · BLOCKING · `behaviour.R:281` · The reader accepts hidden sheets and forbidden worksheet XML
- P4SOL-2 · BLOCKING · `behaviour.R:291` · Document metadata can be omitted or carry arbitrary text
- P4SOL-3 · BLOCKING · `behaviour.R:419` · Reader errors violate the required precedence
- P4SOL-4 · BLOCKING · `behaviour.R:455` · A draw with unknown window settings can still return an OK matrix
- P4SOL-5 · BLOCKING · `behaviour.R:491` · Allowed integer counts can silently become missing values
- P4SOL-6 · BLOCKING · `behaviour.R:100` · Worksheet allocation occurs before row bounds are checked
- P4SOL-7 · IMPLEMENTATION · `behaviour.R:416` · The reader uses an undocumented check for workbooks without exports
- P4SOL-8 · BLOCKING · `behaviour.R:615` · The summary omits the donor reference and sample recording counts
- P4SOL-9 · BLOCKING · `storage.R:149` · Client checkpoint authorization and workbook reopen use different scopes
- P4SOL-10 · BLOCKING · `plumber.R:173` · Failed and replayed checkpoint saves change the live session
- P4SOL-11 · BLOCKING · `behaviour.R:1036` · The checkpoint envelope mishandles malformed JSON shapes and versions
- P4SOL-12 · BLOCKING · `plumber.R:537` · Several lipid routes bypass the behaviour-session refusal
- P4SOL-13 · BLOCKING · `auth.mjs:130` · Behaviour project admission stops before R can report unsupported
- P4SOL-14 · IMPLEMENTATION · `engine.mjs:198` · Some collaboration retries erase or bypass the unsupported status
- P4SOL-15 · IMPLEMENTATION · `test_api_behaviour_session.R:111` · The numeric oracle can pass while required fields and HTTP behavior are broken

## ASTRA: cambios, 21 findings

- P4ASTRA-1 · BLOCKING · `behaviour.R:1054` · Checkpoint authorization and workbook retrieval use different source identities
- P4ASTRA-2 · BLOCKING · `behaviour.R:1031` · Checkpoint JSON and upload settings can trigger server-side file or network reads
- P4ASTRA-3 · BLOCKING · `datasets.R:474` · A client member can save a behaviour checkpoint and then lose access to it
- P4ASTRA-4 · BLOCKING · `behaviour.R:234` · An allowed XLSX part can be a symbolic link outside the extraction directory
- P4ASTRA-5 · BLOCKING · `behaviour.R:547` · The upload probe inflates workbook parts before checking their sizes or kind
- P4ASTRA-6 · BLOCKING · `behaviour.R:100` · Sparse worksheet coordinates control dense allocations before row limits run
- P4ASTRA-7 · BLOCKING · `behaviour.R:900` · A valid 160-sample workbook exceeds the API’s default hard memory threshold
- P4ASTRA-8 · BLOCKING · `behaviour.R:1082` · A checkpoint can pass validation and then fail or expose extra fields on reopen
- P4ASTRA-9 · BLOCKING · `behaviour.R:286` · Hidden workbook metadata and external relationships survive validation
- P4ASTRA-10 · BLOCKING · `behaviour.R:238` · XML parser warnings can put workbook text in API logs
- P4ASTRA-11 · BLOCKING · `behaviour.R:905` · A second upload can receive the first uploader’s filename
- P4ASTRA-12 · BLOCKING · `behaviour.R:1009` · Failed and replayed checkpoint saves can change a supposedly clean session
- P4ASTRA-13 · BLOCKING · `behaviour.R:985` · A canvas at the documented 2 MiB limit produces an unreadable checkpoint
- P4ASTRA-14 · BLOCKING · `engine.mjs:107` · Authorized behaviour projects cannot reach the sidecar’s unsupported-kind response
- P4ASTRA-15 · BLOCKING · `session.R:359` · Lipid routes reach Team and change shared state before rejecting a behaviour session
- P4ASTRA-16 · IMPLEMENTATION · `behaviour.R:915` · Behaviour opens can exceed session capacity or evict a dirty lipid session
- P4ASTRA-17 · IMPLEMENTATION · `behaviour.R:939` · A fresh client session remains readable and saveable after its version is withdrawn
- P4ASTRA-18 · IMPLEMENTATION · `engine.mjs:119` · Checkpoint recovery loses the unsupported-kind status
- P4ASTRA-19 · IMPLEMENTATION · `behaviour.R:1069` · A marker filename alone classifies a stored checkpoint as behaviour for collaboration
- P4ASTRA-20 · IMPLEMENTATION · `behaviour.R:491` · Valid transition counts can turn into null values in successful responses
- P4ASTRA-21 · IMPLEMENTATION · `behaviour.R:998` · Behaviour checkpoint saves ignore the canvas token
