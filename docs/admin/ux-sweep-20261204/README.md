# Admin UX sweep 2026-12-04 · screenshots of every screen (task C1)

Demo mode only (`ADMIN_MOCK=1`, synthetic data). Nothing under `frontends/admin/src` was changed to take them.

## Run it

From `frontends/admin`, in two terminals:

```sh
ADMIN_MOCK=1 NEXT_PUBLIC_NEXO_URL=http://127.0.0.1:3120/nexo NEXT_PUBLIC_NEXO_CLIENT_ACCESS=1 npm run dev -- --port 3127
node ../../docs/admin/ux-sweep-20261204/capture.mjs
```

The whole walk takes about seven minutes and prints one line per capture. `ONLY=receive,clients` runs only those groups
(`auth receive clients orders shipment bench release settings client`); a scene name runs every group and saves only that
scene. `PREFIX=after` writes `after-*.png` for the same walk, `BASE` points at another server, and `CHROMIUM=<path>`
launches another installed Chromium when the one Playwright expects is missing. Each group opens a fresh browser
context (the demo store lives per cookie), so a group gives the same pictures alone or in the full walk.

## What it writes

- `screenshots/current-<nn>-<scene>-<1440|390>.png`: full page at 1440x900 and 390x844 (palette PNGs through `sharp`).
  `<nn>` is the group: 01 sign-in and password pages, 02 Receive a tube, 03 clients, patients, studies, People and
  Notifications, 04 Pipeline, orders, New order and the phone menu, 05 Receive shipment, Sample registry, a sample,
  Batch builder and Batch run with a batch, 06 Storage, Ingest results, Name dictionary, QC review, 07 Release,
  Datasets, Audit log, 08 Roles and permissions, Release policy, Shipping instructions, Instruments and panels,
  09 the client zone.
- `screens.json`: one record per capture with `scene`, `route`, `role`, `viewport` and facts measured in the live page:
  `documentWidth`, `overflowsSideways`, `smallestFontPx` (visible text), `smallestMainFontPx` (visible text in `main`), `smallestTapTargetPx` (visible buttons, links,
  inputs, selects, summaries; the smaller of width and height), `smallestControlPx` (the same without links inside
  running text), `tapTargetsUnder44`, `filledButtons` and their labels (opaque dark fill, top bar left out),
  `interactiveCount`, `h1`. The `...At` fields name the element measured. A step that failed has `error` instead.

Last run (2026-12-04): 113 scenes, 223 captures (110 scenes at both widths, plus the phone menu open on Pipeline, the
same full page, and the client's phone menu at 390 only), no failed step. Every page file under `frontends/admin/src/app`
is reached; `[...path]` shows as Page not found, as it has no placeholder left. `smallestFontPx` is 9 px on every capture
because of the ADMIN and CLIENT PORTAL badges (brand); `smallestMainFontPx` gives the smallest text inside `main`.

## Not reached in demo mode, and why

- **Wrong password on Sign-in.** The Email and Password fields are disabled in demo mode; only the two example buttons
  work, so there is no sign-in error to capture.
- **Lab Owner.** The demo lab session is "Demo Operator · Operator"; no demo entry signs in as Owner. Pages that need an
  Owner or Admin offer an "Act as (demo)" select (Clients, People, Instruments and panels), so their forms are shown
  and used; the top bar and sidebar are the Operator's everywhere.
- **Reset password and Activate with a working link.** The form shows for any token of the right shape (a synthetic one
  is used); sending it needs the auth server, so no success page.
- **Scan barcode with a camera.** The button appears only where the browser has `BarcodeDetector` (Chrome on Android).
  The script adds a stub that never reads a code, so the label area shows its three buttons as on a phone; the live
  camera view is not captured.
- **"Reading photo…".** The demo reader answers at once (every photo reads `SYN-001`), so the pending state is too short
  to capture; the steps before and after it are.
- **A sample page from a patient.** The patient timeline links to the seeded study samples (`/samples/ORD044-S002`),
  which answer Page not found in demo mode (scene `patient-sample-link`). A sample registered in the walk opens
  (scene `sample`).
- **`/` signed out.** In demo mode it opens the lab workspace (Pipeline) directly, so the root has no page of its own.
- **Client released order with files or Nexo on.** Not walked again here; `docs/admin/client-zone-ux-review/` has them.

## Update of 2026-12-06 (Receive a tube as it is now)

Group 02 walks the current Receive a tube: client, **Who is the tube from?** (Patient or Donor), the label typed or read
from a photo, the day of the draw (a day error, Day pending), **Confirm**, the finished state **Tube saved** with its
**Next tube** box, **Receive the next tube**, a refused and an empty label, the Donor choice and an unknown client
(14 scenes). The whole walk was run again on lab/main 50e3e6714: 227 captures, no failed scene. Where the Chromium that
Playwright expects is missing, `CHROMIUM=<path to an installed chrome-headless-shell>` works (as in the run of that day).
