# Brief A1 · UX audit from the code (read-only)

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first, including the earlier UX work it lists: do not propose again what was
done or decided there. You change no code. You write one file: `docs/admin/ux-sweep-20261204/audit-code.md`.

## What to examine in `frontends/admin/src`
1. **Navigation and information architecture.** The full sidebar per role, from its source. For every page under
   `src/app`: how a person reaches it (menu, link from which page, or only by typing the address or submitting a form).
   Orphans, dead ends (a page with no way on), breadcrumbs that disagree, what the header search covers and what it misses,
   entries that could merge or leave the menu. Propose the menu you would ship, with at most three groups.
2. **Components and styles.** An inventory across the 26 CSS files and `src/components`: button variants, form fields,
   tables, panels, empty states, notices, badges. Where two variants do the same job, name the one to keep. Values that
   do not come from `tokens.css` (hard-coded colours, font sizes, spacing), font sizes below 12 px, tap targets below 44 px
   on phone layouts, rules that are never used.
3. **Words.** Labels, headings, help text, button text and messages: too long, internal jargon, two terms for one thing
   (tube, sample, draw, visit; patient, pseudonym; order, request), a label that hides the main path (for example
   "Photo (optional)" for the phone camera), messages that do not say how to recover. Give the text you would ship.
4. **Accessibility from the source.** Controls without a label or name, focus not moved after an action, status by colour
   alone, headings out of order, tables without headers, `aria` used wrongly.
5. **States and feedback.** Forms without an error summary, a pending state or a success confirmation; empty states
   without the next step; destructive actions without a second step.

## Format of `audit-code.md`
- A table of at most 40 findings, ranked by how much they hurt a person doing their job: `ID` (A1-01...), `Area`,
  `Severity` (High, Medium, Low), `Evidence` (`path:line`, one or more), `What a person meets`, `Smallest change`,
  `Effort` (S under an hour, M half a day, L more), `Files it would touch`.
- Then "Top 12" in the order you would do them, grouped so that changes to the same files travel together.
- Then "The menu I would ship" and "Components to keep and to delete".
- Then "Not verified": anything you could not confirm from the code.
Every finding must carry evidence you opened and read; no finding from memory or from a file name. Plain English, short.

## Done when
`audit-code.md` exists and your final message gives the count by severity and the Top 12 titles.
