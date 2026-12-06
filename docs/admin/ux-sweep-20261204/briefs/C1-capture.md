# Brief C1 · Screenshots of every screen, in demo mode

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first. This brief is the exception to "do not run the browser": you run it.

## Deliver
1. `docs/admin/ux-sweep-20261204/capture.mjs`, modelled on `docs/admin/ux-sweep-20261109/capture.mjs` and
   `docs/admin/client-zone-ux-review/capture.mjs` (same way of starting, same demo walk ideas, `BASE`, `PREFIX` and `ONLY`
   environment variables, palette PNGs through `sharp` when it is there).
2. `docs/admin/ux-sweep-20261204/screenshots/current-<nn>-<scene>-<1440|390>.png`: every page under
   `frontends/admin/src/app` (list them with `git -C <repo> ls-files`), as lab Owner for lab pages and as a client user for
   the client zone, at 1440x900 and 390x844, full page. For each page the state the demo opens with, plus these states
   where they exist: empty, filled, one validation error, one success. Walk these flows step by step, one capture per step:
   - Receive a tube: choose client, the label area with its three buttons, a typed label, the confirm step, saved, the
     photo path with the demo reader (set a small synthetic image on the "Label photo" input), a label refused.
   - A patient page, the clinical workbook page, a client page, Clients, People, Notifications.
   - Pipeline with orders, an order page, Receive shipment, Sample registry, Storage, Batch builder, Batch run, Ingest
     results, Name dictionary, QC review, Release, Datasets, Audit log, Roles and permissions, Release policy, Shipping
     instructions, Instruments and panels.
   - Sign-in, forgotten password, reset password, request access; the client zone home, an order, request an order.
   - On the phone, the menu open.
3. `docs/admin/ux-sweep-20261204/screens.json`: one object per capture with `scene`, `route`, `role`, `viewport`, and facts
   measured in the page, not read off the image: `documentWidth`, `overflowsSideways` (documentWidth > viewport width),
   `smallestFontPx` among visible text, `smallestTapTargetPx` among visible buttons, links and inputs (the smaller of
   width and height), `filledButtons` (how many primary filled buttons are visible), `interactiveCount`, `h1`.
4. `docs/admin/ux-sweep-20261204/README.md`: how to run it (two commands), how many scenes, and a short list of pages that
   could not be reached in demo mode and why.

## How to run it without being cut off
- Build `packages/admin-ingest` first if `frontends/admin` cannot resolve it (`npm ci`, `npm run build`), then `npm ci` in
  `frontends/admin` if `node_modules` is missing, and `npx playwright install chromium` if the browser is missing.
- Start the dev server in demo mode on port **3127** (not 3110, other work uses it), in the background, with its output to
  a log file. Stop it when you finish, also if you fail.
- The script prints one line per scene as it goes. Never wait in silence for more than five minutes: run it with `ONLY=`
  in groups if the whole walk is long.
- If a scene fails, record it in `screens.json` with `"error"` and go on; do not stop the walk.

## Rules
Synthetic data only: nothing but what demo mode shows and what the script types (invented codes such as `SYN-001`).
Do not change anything under `frontends/admin/src`. If a page cannot be reached without changing the app, list it in the
README instead. The "Skip to content" box painted mid-page in a full-page capture is a known artefact: scroll to the top first.

## Done when
The screenshots, `screens.json` and the README exist, the dev server is stopped, and your final message gives the number of
scenes, the pages not reached, and the five worst measured facts (sideways overflow, smallest fonts, smallest tap targets).
