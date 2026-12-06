# Brief A3 · Task-flow audit (read-only on the app)

Read `docs/admin/ux-sweep-20261204/CONTEXT.md`, `README.md`, `screens.json`, `audit-code.md` and the briefs U1 to U4 in
`briefs/` (work already decided: do not propose it again). Look at the images in `screenshots/` and read the code of the
screens involved.

Walk these jobs as the person doing them, count clicks, fields and decisions, and say where they would hesitate, make a
mistake or not know they are done:
1. A technician at the bench with a phone receives a tube for a known patient, then for a new donor.
2. The lab manager wants to know what was received this week and what is still pending for a client.
3. Someone looks up one patient to see its tubes, what was sent where, and its clinical status.
4. An order from request to released dataset (Pipeline, shipment, registry, batch, results, QC, release): only the
   hand-offs between screens, not each screen's detail.
5. A new lab member signs in for the first time and has to find where to start.
6. A client signs in, checks an order and downloads its files.

Write `docs/admin/ux-sweep-20261204/audit-flows.md`: per job, the steps as they are today (screen, action), the friction
points with `path:line` or image name as evidence, and the flow you would ship (fewer steps, same data, no migration
unless you say "needs a decision"). Then a ranked list of at most 20 changes (`ID` A3-01..., `Job`, `Change`, `Effort`
S/M/L, `Files`). Then "What the home screen should be for lab staff" in one short section.

This repository's router only collects COMMITTED work: when the file is written, `git add` it by name and commit on your
current branch with the message `docs(admin-ux): task-flow audit (A3)`. Change nothing else. No browser, no dev server.
