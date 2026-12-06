# Brief U4 · Print the tube label with one click (label printer through the browser)

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first. Asked for by the people receiving tubes (2026-12-04): they have a
desktop label printer and want the label right after recording a tube, to stick it on the tube. Decided: the browser's
print dialog first; no printer software integration in this task. Base: the branch that already has U2 and U3.

## Build
1. **"Print label"** as a secondary button in the finished state of Receive a tube ("Tube recorded"), and on each tube of
   the patient page ("Tubes by day"). It opens `/receive/label?...` for that tube in a new tab.
2. **The label page**: one label per page, nothing else printed (the app's chrome is hidden in print, as the existing
   print pages do: read `src/app/(workspace)/receive-shipment/labels/page.tsx`, `src/components/print-button.tsx` and
   `src/app/(workspace)/storage/print/`). On it, in this order: the code large and bold (the same text a person would
   type back, for example `SYN-001-D5`, so the photo reader and a person read the same thing), then on one small line
   the reception date (ISO) and the client's short name. Monospace for the code. No name, no clinical field, ever.
3. **Label size**: a small choice above the preview, remembered in this browser (`localStorage`), with these sizes in mm:
   57 x 32, 89 x 28, 89 x 36, 54 x 25, 25 x 25. The page sets `@page { size: <w>mm <h>mm; margin: 0 }` for the chosen size
   and the label fills it with 2 mm of padding; the code shrinks to fit on one line (no wrapping, no clipping) down to
   8 pt, and wraps at the last hyphen only below that. Default 57 x 32.
4. **A machine-readable code, only if the app can already draw one**: look for an existing QR or barcode generator in the
   repository (dependencies of `frontends/admin`, the shipment labels). If there is one, add the code with the same text
   as the label's code and say which symbology; "Scan barcode" on Receive a tube must be able to read it (it accepts QR,
   Code 128 and Data Matrix). If there is none, do not add a dependency: print text only and say so in your final message.
5. A "Print" button on the label page (the existing print button), and one line of help: "Choose the label printer and
   'Actual size' in the print dialog."

## Rules
Tests first: the label page shows exactly the code, date and client short name of the tube asked for and nothing else of
the patient; a user without the role gets what the patient page gives them; the size choice changes the `@page` rule and
is remembered; the two buttons link to the right tube. Lab staff only, same guard as Receive a tube. No migration.
Files: the new label page and its small components and CSS module, `src/components/receive-tube.tsx` and the patient page
(the button only), tests.

## Done when
`npx tsc --noEmit` and `npx vitest run` pass in `frontends/admin`; final message with files, summary lines, whether a
machine-readable code was added, and decisions. No Playwright, no dev server.
