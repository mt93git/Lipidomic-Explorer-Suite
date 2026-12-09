# P5a review findings (Sol 6.2 and Neon), 2026-12-08

## SOL: cambios, 14 findings

- P5SOL-1 · BLOCKING · `groups.ts:50` · Condition response displays pooled statistics instead of group statistics
- P5SOL-2 · BLOCKING · `sample.ts:62` · Measures recompute statistics that the amended API owns
- P5SOL-3 · BLOCKING · `types.ts:37` · Paired plots cannot identify low samples
- P5SOL-4 · BLOCKING · `CONTEXT.md:138` · Group transition statistics have no API shape or builder
- P5SOL-5 · IMPLEMENTATION · `visits.ts:43` · Visit mix collapses withheld and unexported draws into missing visits
- P5SOL-6 · IMPLEMENTATION · `visits.ts:73` · Patient trajectories draw through missing visits
- P5SOL-7 · IMPLEMENTATION · `transitions.ts:55` · A missing first transition panel hides every From label
- P5SOL-8 · IMPLEMENTATION · `transitions.ts:45` · Sixteen numbered visits produce reversed transition panel domains
- P5SOL-9 · IMPLEMENTATION · `groups.ts:51` · A valid long condition label clips the empty-pair message
- P5SOL-10 · IMPLEMENTATION · `style.ts:35` · Small-sample notes diverge from the amended contract
- P5SOL-11 · IMPLEMENTATION · `groups.ts:22` · Group mix drops the count of patients with diagnosis pending
- P5SOL-12 · IMPLEMENTATION · `charts.test.ts:45` · The no-p-value guard skips framed titles and misses common spellings
- P5SOL-13 · IMPLEMENTATION · `fixtures.ts:35` · The one-patient visit test draws two patients
- P5SOL-14 · IMPLEMENTATION · `charts.test.ts:246` · The 400-cell spread test accepts collapsed dots

## NEON: cambios, 21 findings

- P5NEON-1 · BLOCKING · `groups.ts:46` · conditionResponse pools all groups into one summary and hides per-group medians, ranges, and n < 3 warnings
- P5NEON-2 · BLOCKING · `visits.ts:81` · visitTrajectories draws min-max range as T-capped error_y bars that look like confidence intervals or SEM
- P5NEON-3 · BLOCKING · `style.ts:85` · Hollow low-sample markers in dotStrip stroke light B1 yellow (#E8E654) on white (1.32:1 contrast)
- P5NEON-4 · BLOCKING · `visits.ts:101` · changeFromD0 and conditionResponse do not mark low samples and reuse hollow circles for the reference condition/D0
- P5NEON-5 · BLOCKING · `groups.ts:60` · donorDifference omits n < 3 warnings and visible sample sizes, and silently drops Diagnosis pending without counting
- P5NEON-6 · BLOCKING · `transitions.ts:55` · switchesByVisit hides all y-axis ('From', B1..B5) row labels whenever the first visit panel is missing
- P5NEON-7 · BLOCKING · `groups.ts:18` · mixByGroup drops the Diagnosis pending patient count, omits n < 3 notes, and labels hatched multi-patient bars as 'low sample (< 30 cells)'
- P5NEON-8 · BLOCKING · `style.ts:81` · dotStrip hardcodes :.1f hover precision, collapsing small-scale cell measures to 0.0 (and omits % on range hover)
- P5NEON-9 · BLOCKING · `style.ts:76` · dotStrip draws median bar and range line beneath up to 400 opaque dots, burying the summary in measuresByBehaviour
- P5NEON-10 · BLOCKING · `visits.ts:44` · mixAcrossVisits 'low' label at y = 100 collides with top note lines and low draws are not visually marked on the area or bars
- P5NEON-11 · BLOCKING · `sample.ts:65` · measuresByBehaviour omits any 'Units not confirmed' disclaimer when answer.unitsNote is null
- P5NEON-12 · IMPLEMENTATION · `sample.ts:48` · measuresByBehaviour recomputes medians and ranges client-side instead of reading API statistics
- P5NEON-13 · IMPLEMENTATION · `style.ts:35` · TOO_SMALL fallback diverges from CONTEXT.md amendment, while the amended Atlas sentence carries 'too small to test' wording risk
- P5NEON-14 · IMPLEMENTATION · `groups.ts:69` · donorDifference sends mismatched y: [] with non-empty z when no donor median exists and hardcodes 'donors' in colorbar
- P5NEON-15 · IMPLEMENTATION · `visits.ts:22` · Dated draws outside the days list are handled inconsistently across Level 3 builders, and isolated bar width is fixed in day units
- P5NEON-16 · IMPLEMENTATION · `visits.ts:73` · Reused followUpCharts hover templates omit % units and cell/change details, base margin.t is tight on visitTrajectories, and per-day n is absent from x-ticks
- P5NEON-17 · IMPLEMENTATION · `types.ts:17` · types.ts is missing the P5a interface amendments for BehaviourSummary, PairsAnswer, and MeasuresAnswer
- P5NEON-18 · IMPLEMENTATION · `fixtures.ts:10` · Synthetic fixtures contain an even windowFrames value and a contradictory D5 summary count
- P5NEON-19 · IMPLEMENTATION · `style.ts:56` · Track-behaviour charts omit explicit 'Track behaviour' labels and transitions hover labels pairs as 'windows'
- P5NEON-20 · IMPLEMENTATION · `style.ts:49` · B1 yellow (#E8E654) traces rely on implicit hoverlabel contrast and lack dark outlines on stacked-area segments
- P5NEON-21 · IMPLEMENTATION · `sample.ts:10` · Minor edge-case bugs in Level 1 and paired builders (pluralization, zero-cell hatch key, unfiltered background count, all-null measure strip, changeFromD0 layout/wording)
