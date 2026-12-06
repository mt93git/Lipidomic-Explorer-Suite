# Admin UX sweep · 2026-12-04 · context for every agent

Requested by the project owner on 2026-12-04: a complete UX review of the Admin so that it is tasteful, minimalist and easy
to use, following best practices, and then the implementation of what the review finds. One coordinator session writes the
briefs, runs the browser suites, checks every finding against the code and opens the pull requests. Agents do one brief each.

## Scope
- In: `frontends/admin` (lab workspace, client zone, sign-in and password pages), its tests, and `docs/admin/ux-sweep-20261204/`.
- Out: Nexo, the R Team app, the database (no migration, no change to a stored or computed value, no permission change),
  deploy scripts, anything under `db/`. If a finding needs one of these, write it down as "needs a decision" and stop there.

## Read first (in this order)
1. `CLAUDE.md` (repo root) and `frontends/admin/AGENTS.md` (this Next.js version differs from older ones: read the guide it names).
2. Earlier UX work, so nothing already done or decided is proposed again (cite it instead):
   `docs/admin/ux-sweep-20261109/README.md` and `proposal.html`, `docs/admin/client-zone-ux-review/review.html`,
   `docs/admin/client-zone-ux-fixes/`, `docs/admin/new-screens-ux-review/`, `docs/admin/client-zone-decisions.md`,
   `docs/admin/global-overview-design.md`.
3. Your brief in `docs/admin/ux-sweep-20261204/briefs/`.

## The bar (what "tasteful, minimalist, easy to use" means here)
1. One primary action per screen; everything else is visually quieter. No two filled buttons side by side.
2. Everything a person needs is reachable from the menu in two clicks or fewer. No list is reachable only through a form.
3. Fewer words. A label names the thing; help text is one short sentence or nothing; no internal jargon; one term per concept.
4. One component for one job: the same button hierarchy, form field, table, panel, empty state and notice everywhere.
   Spacing, colour and type come from `src/app/tokens.css`. No new colour, font or one-off size. The brand stays
   (tokens, Cormorant / Nunito / Plex Mono, the ADMIN badge).
5. Works on a 390 px phone: no horizontal page scroll (a wide table scrolls inside its own box), tap targets of 44 px or
   more, body text of 14 px or more, nothing below 12 px.
6. Works with keyboard and screen reader: visible focus, a label for every control, contrast 4.5:1 for text (WCAG 2.2 AA),
   status never by colour alone, focus moves to the result after an action.
7. Every state is designed: empty (with the next step), pending, error (what happened and how to recover), success.
8. Removing is better than adding. Prefer deleting a variant, a sentence or a control to introducing a new one.

## Facts measured by the coordinator (2026-12-04, read-only, production; no names here on purpose)
- A client whose patients were loaded by the clinical workbook (45 patients) shows 0 users, 0 open orders and 0 released on
  Clients; its client page lists no patient; Pipeline and Sample registry are empty; the header search answers
  "Nothing contains <patient code>". The only way to see those patients is Receive a tube → pick the client → side panel.
- On Receive a tube the camera path of a phone is the third button, labelled "Photo (optional)", below "Use this ID" and
  "Scan barcode". It opens the rear camera (`capture="environment"`), reads the label in about 3 s and always asks to confirm.
- The sidebar has 13 entries under "Lab work", 1 under "Clients" and 7 under "Organization".

## Rules for every agent
- Synthetic data only (demo mode, `ADMIN_MOCK=1`). No real client, patient code, person, email, host name or server path
  in code, tests, screenshots or documents.
- Touch only the files your brief names. No drive-by refactors. No dependency added or upgraded.
- A change that people can see gets a test written first that fails before the change (vitest and Testing Library, as in
  `frontends/admin/tests`). A failing test is never skipped or deleted to get green.
- Before you finish: in `packages/admin-ingest` run `npm ci` and `npm run build` if `frontends/admin` cannot resolve it;
  in `frontends/admin` run `npx tsc --noEmit` and `npx vitest run` and paste the summary lines in your final message.
- Do not run Playwright, `next dev` or `next build` unless your brief says so: the coordinator runs the browser.
- Do not commit, push or open pull requests: leave the files in the working tree. Use `git -C <path> ...`, never `cd X && git ...`.
- Code comments and documents in English, plain and short. No em dashes.
- Final message: what changed (files), what you ran with its summary lines, what you did not do, decisions for the coordinator.

## Files in this folder
- `BOARD.md`: tasks, owner, state. Only the coordinator edits it.
- `briefs/`: one file per task.
- `capture.mjs`, `screenshots/`, `screens.json`: written by task C1.
- `audit-*.md`: written by the audit tasks. `backlog.md`: the coordinator's merged, checked list.
