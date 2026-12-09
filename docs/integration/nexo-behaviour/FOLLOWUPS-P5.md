# P5 follow-ups (after the P5b fix round, decision G7.1)

The P5b findings this round did not fix, for Gerardo to decide on. Each one is outside G7's scope: it does not mislead a
reader, show a wrong number, mix the two dataset kinds, expose a lipid or Team workflow on a behaviour board, or lose work.
The other kind is in `frontends/nexo-api` (P4 fix 3 and integration own those). Ids are the review ids in
`reviews/p5b/` (P5BSOL-n, P5BNEON-n: the n-th entry of each file's "findings"). Effort: S under half a day, M one or
two days, L more.

| Id | What | Why it can wait | Effort |
|---|---|---|---|
| P5BSOL-1 | The Nexo API's dataset registry has only the lipid lookups, so real Start and Admin links cannot open a behaviour dataset on this branch (`frontends/nexo-api/datasets.R:256`). | `frontends/nexo-api`, left to P4 fix 3 by G7. The app side works on the mock and its unit tests. | M |
| P5BSOL-2 | The client membership check of the API's checkpoint routes hides a client's saved behaviour checkpoints (`frontends/nexo-api/datasets.R:474`). | `frontends/nexo-api`, left to P4 fix 3 by G7. Lab staff are not affected. | M |
| P5BSOL-7 | The API's `/summary` omits `referenceGroup` (`frontends/nexo-api/behaviour.R:615`). The app falls back to "Healthy donor" (`frontends/nexo/src/behaviour/cards.ts:108,196`), which is the workbook's only reference group. | `frontends/nexo-api`, left to P4 fix 3 by G7. The fallback draws the same plot. | S |
| P5BSOL-18 (rest) | The browser suite cannot tell the API's positions note from the app's identical fallback text (`frontends/nexo/src/behaviour/quality.ts:20-21`): the mock answers with the same sentence. | Same text by contract (CONTEXT.md, "Interface correction after P4"). A check against the real API belongs to the integration suite. | S |
| P5BNEON-15 (rest) | A behaviour card's header keeps the catalogue label (for example "Share by group"); it is not kept in step with the resolved title. | The plot's own title says what the card shows ("B3 by group · TL0259"), and the CSV is now named after that title. Nothing on the card is wrong. | S |
| P5BNEON-16 (rest) | On a phone or other view-only device, Start shows "Prepare on a computer" for a behaviour row, as it does for a lipid row. | A view-only canvas cannot add cards, so opening a fresh behaviour dataset there would show an empty board. The behaviour row is marked and never called released when unsigned (fixed). Whether a phone may open a behaviour dataset needs a decision first. | M |
| P5BNEON-19 | When a behaviour card first grows to its least height (`nexo-card-min-height`, `frontends/nexo/src/canvas.ts`), this adds one Undo step and marks a clean board as changed. | No data is lost or changed. The extra step undoes a resize only. | M |
| P5BNEON-20 | In Measures by behaviour, dense light-yellow B1 dots drop to 55 % opacity on white (`frontends/nexo/src/behaviourCharts/style.ts:132`). | Presentation contrast only: Max's colours stay, the values and the low-sample marks are unchanged. | S |
| P5BNEON-21 | The behaviour cards and their six Library groups are missing from `icons-map.json`. | The Library falls back to its generic icon. Nothing is mislabelled. | S |
| New (fix round) | The Canvas help dialog (`frontends/nexo/src/ui/Dialogs/HelpDialog.tsx:11`) still describes Finish and the Figure page on a behaviour board. | It opens only from the shortcuts. The card menu and the status band no longer offer Finish or the Figure page there (fixed in this round). | S |
| New (fix round) | The unsupported shared-board page (meta engineStatus `unsupported`) and the refused shared open are checked by unit tests only. The mock build has no collaboration sidecar. | Covered by `frontends/nexo/src/ui/App.collab.test.tsx` and `frontends/nexo/src/collab/session.test.ts`. A real-stack check needs the sidecar, at integration. | S |
