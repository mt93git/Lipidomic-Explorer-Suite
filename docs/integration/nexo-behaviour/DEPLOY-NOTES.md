# Behaviour datasets: deploy notes (integration fix, decision G8)

## The one switch (G8.2)

- `LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS=1` turns behaviour on. The Nexo API (`frontends/nexo-api/datasets.R`
  `api_dataset_lookups_registry`) and the collaboration sidecar (`frontends/nexo-collab/src/auth.mjs` `behaviourEnabled`)
  read this same variable, with the same default: off. Set it in BOTH environments or in neither.
- Off: nothing behaviour-related is reachable. The API asks only the four lipid lookups, exactly as on lab/main. The
  sidecar never asks `nexo_behaviour_dataset_for_caller`. A behaviour workbook upload takes the lipid path, and a
  behaviour checkpoint answers 422 `kind_not_supported`.
- Turn it on only once Admin migration `0069_behaviour_dataset.sql` is applied in that environment. Staging comes
  first. Production follows only after staging has applied 0069.
- The API serves Admin behaviour versions only in scoped mode (`LIPIDOMIC_ADMIN_REQUIRE_USER=1`, which every
  client-facing API already runs; `docs/admin/nexo-client-enable-checklist.md`). In the shared mode (that variable
  unset), the effect of the switch is limited:
  - The API neither lists nor opens Admin behaviour versions.
  - It never lists, reopens or downloads a checkpoint of one (G8.3).
  - It keeps a lab staff upload of a behaviour workbook, as for a lipid upload.

## Rolling back

- Turning the switch off (both environments) hides behaviour datasets from Start and refuses behaviour checkpoints
  with `kind_not_supported`. Two things stay:
  - The stored behaviour checkpoints stay in their workspaces. Lab staff still see those in the lab workspace listed,
    but cannot open them.
  - The sidecar keeps the project rows it created for behaviour datasets. Clients no longer see them: the lipid
    lookup answers no row. Lab staff do see them, but they open nothing.
- Removing those rows and checkpoints is a manual cleanup. Nothing reads them while the switch is off.

## Lipid users (G8.7)

- A lipid list, open, reopen, checkpoint list and session check asks the lipid lookup alone, as on lab/main.
- The behaviour lookup, the behaviour list and the behaviour workbook download use non-blocking requests outside the
  request lock (`frontends/nexo-api/behaviour_admin.R`). The behaviour list has a 15 s budget, after which Start
  gets `unavailableKinds: ["behaviour"]`.
- A refused behaviour open never closes another session (`api_behaviour_room_check`).

## Interface changes in this fix (for the coordinator's CONTEXT.md)

- Every behaviour session answer has a top-level `membersPrepare`. It is false only when a client member opened the
  session and that client's members do not prepare (G8.4).
- `/pairs` in visit mode: `group` is the group of the patient's first exported draw with the condition (G7.2).
- `/measures`: `byBehaviour[].values` keeps one entry per cell, `null` where the measurement is missing. The new
  `missing` field counts those cells, and `n`, `median`, `min` and `max` cover the measured values only.
- A behaviour upload's session and checkpoint name is `behaviour-<first 12 hex of sha256>.xlsx`, never the upload's
  own file name.
