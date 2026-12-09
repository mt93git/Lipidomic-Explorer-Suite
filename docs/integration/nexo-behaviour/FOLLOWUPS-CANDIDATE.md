# Follow-ups left by the candidate integration fix (decision G8.1)

These are the two IMPLEMENTATION findings of the Astra review of the whole candidate (`reviews/candidate/`). The BLOCKING
fixes did not close them. The rest of this file lists what the fix itself left open. Each entry gives the id, what is
wrong, why it can wait, and the effort (S/M/L).

## IMPLEMENTATION findings

- **CANDASTRA-18.** The Admin study panel builds an "Open in Nexo" link for a version shown as "Not signed".
  `frontends/admin/src/components/study-dataset-panel.tsx:67` passes status `released` for every row that is not
  withdrawn.
  - Why it can wait: the link opens nothing for a client. `admin.nexo_behaviour_dataset_for_caller` answers only
    released (signed) versions to clients (0069), and the Nexo API asks it again at open, at reopen and at the end of
    the read (G8.3). Lab staff may open built versions anyway.
  - Effort: S. Pass the row's real status, and hide the link unless the row is signed and published.
- **CANDASTRA-19.** Start presents a partial listing as complete. R's `GET /datasets` answers `unavailableKinds`, and the
  sidecar's project list answers `unavailable`. `frontends/nexo/src/api/datasetsList.ts:24` and `api/projectsList.ts:15`
  drop both fields, so a client whose only dataset is behaviour sees "nothing waiting" during a behaviour outage.
  - Why it can wait: it is fail closed. No data is shown wrongly; only the empty-state wording is misleading.
  - Effort: S. Keep both fields and show "Some datasets could not be listed; try again" under Released and under Projects.

## Left by the fix

- **G8-R1.** Some behaviour lookups still run synchronously while their request runs. The behaviour open, reopen,
  download, end-of-read re-check and behaviour list no longer do: they run outside the lock and without blocking
  (`frontends/nexo-api/behaviour_admin.R`). Two cases remain:
  - A client member's checkpoint list asks the behaviour lookup synchronously, once per *behaviour* checkpoint.
  - A behaviour session's per-request source check (`session.R` `api_session_get`, 60 s cache) asks it synchronously
    when its cache entry has expired.
  - A slow Admin can therefore hold the single R process for up to the 60 s request timeout in those two cases.
    Lipid checkpoints, lipid sessions and lipid opens never ask the behaviour lookup.
  - Why it can wait: it only happens while a client member uses behaviour boards, and it is bounded.
  - Effort: M. Make `GET /checkpoints` a pending answer, and refresh the per-route check in the background.
- **G8-R2.** The behaviour lab handoff (G8.4) uses the sidecar's project as the pointer, and the board itself always
  opens alone (G7.5). The client gets the lab's preparation (it skips Prepare and check), but not the lab's cards: a
  behaviour board has no shared canvas.
  - Effort: L. That needs shared behaviour sessions, which P4 deferred.
- **G8-R3.** A link that names an existing behaviour project without settings does not get settings written into that
  project, unlike the lipid PUT. Prepare and check then run again.
  - Effort: S.
- **G8-R4.** The Nexo mock fixture (`frontends/nexo/src/mock/behaviourFixture.json`) still has the older `/measures`
  shape, without nulls or `missing`, and the older transition cells, without `values`. The client reads both shapes.
  - Effort: S.
- **G8-R5.** The sidecar's engine open of a behaviour project still reaches R. R answers 422 `kind_not_supported` after
  a non-blocking reader lookup. The client never joins a behaviour project, but a stale `?project=` link can make it try.
  - Effort: S. The sidecar could skip the engine for a project whose source the behaviour lookup answered.
