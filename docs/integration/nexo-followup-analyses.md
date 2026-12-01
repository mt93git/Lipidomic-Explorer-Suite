# Nexo follow-up analyses

The Nexo API computes follow-up results from Team's prepared abundance matrix, sample metadata and lipid annotations. Nexo uses the change rows for the volcano and class-by-visit heatmap, and the trajectory points for patient lines and for the paired change card, which also shows the change row of its visit. Nexo-owned cards are stored in the Nexo member of the checkpoint, alongside the ledger cards.

## Measurements and pairing

- A lipid measurement is `log2(prepared value)`. Missing, non-finite and nonpositive lipid values have no finite log2 measurement.
- The group levels follow Team's annotation and the names the rest of Nexo uses. A category is Team's `hyperclass` (`GP`, `SP`, `GL`). A subclass is Team's `subclass` without its category prefix (`GP_PE_P` is `PE_P`, `SP_SM_dh` is `SM_dh`). A class is that subclass with Team's plasmalogen (`_P`), ether (`_E`) and dihydro (`_dh`) refinements folded back into the main class (`PC`, `PE`, `LPC`, `SM`, `Cer`, `TAG`), the classes the Composition overview shows. Lipids without an annotation are left out of the group levels. For each sample, the measurement is `log2(sum of the group's prepared lipid values + 1)`. Team's longitudinal sum skips missing constituent values, so a group with all constituents missing in a sample has a sum of zero and a log2 value of zero.
- The API averages finite log2 measurements across replicates of the same patient and visit. It uses Team's matching rule, which drops leading `P` or `p` and leading zeros. A trajectory uses the first stored spelling for that patient across visits.
- Each change is the patient's visit value minus their reference value. Both values must be finite for the patient to count in `nPairs`. `meanChange` is the arithmetic mean of those differences and `sd` is their sample standard deviation. The mean is `null` for zero pairs and the SD is `null` below two pairs. A change of `+1` corresponds to doubling the lipid abundance or doubling the quantity `group sum + 1`. Averaging on the log2 scale corresponds to a geometric mean on the original scale.
- The paired t-test and paired Wilcoxon signed-rank test (`exact = FALSE`) are two-sided. Below three complete pairs, or when a test yields no finite result, `p` and `q` are `null`. Benjamini–Hochberg (`BH`) adjusts finite p-values across the features of the requested level separately for each non-reference visit.
- Availability requires patient and visit mappings for at least two visits in the prepared data, with a saved Nexo follow-up or evidence of a patient at multiple visits. The separate Team gate `inference_allowed(paired = TRUE)` controls p and q. When the gate is closed, descriptive changes, pair counts and trajectories are still available.

Until December 2026 the `class` level grouped by Team's `hyperclass`, so it returned categories (`GP`, `SP`, `GL`) and each row's `class` was the category. That grouping is now the `category` level; `class` returns main classes, and `subclass` rows drop the category prefix. The `subclass` and `lipid` values are unchanged.

## API contract

The API lists observed time points in Team's saved order when present. Other time points are ordered by day. A day saved in Nexo's design takes precedence over a day parsed from the label. Undated visits have `day: null` and follow dated visits in the fallback order. The default reference is `BL` when present, otherwise the first day-zero visit or the first ordered visit. Patient counts describe visit coverage before feature-specific pairing.

### `GET /api/v1/sessions/{id}/followup`

```json
{
  "available": true,
  "reason": null,
  "inference": true,
  "inferenceReason": null,
  "patients": 8,
  "reference": "BL",
  "timepoints": [
    { "label": "BL", "day": 0, "patients": 8 },
    { "label": "D7", "day": 7, "patients": 8 }
  ],
  "levels": ["category", "class", "subclass", "lipid"],
  "revision": "prepared-revision"
}
```

`reason` explains an unavailable follow-up. `inferenceReason` explains why an available follow-up has inference disabled. `reference` is `null` when there are no visits.

### `POST /api/v1/sessions/{id}/followup/change`

Send `{"level":"lipid","reference":"BL","test":"t"}`. The allowed levels are `category`, `class`, `subclass` and `lipid`. The allowed tests are `t` and `wilcoxon`. The reference must be an observed label. The response has one row per feature at the requested level and non-reference visit. In each row `class` is the feature's class; a category row repeats its category.

```json
{
  "level": "lipid",
  "reference": "BL",
  "test": "t",
  "correction": "BH",
  "rows": [
    { "feature": "PC 34:1", "class": "PC", "timepoint": "D7", "day": 7,
      "nPairs": 8, "meanChange": 0.42, "sd": 0.31, "p": 0.003, "q": 0.04 }
  ],
  "provenance": { "source": "nexo-api follow-up", "revision": "prepared-revision", "scale": "log2" }
}
```

### `POST /api/v1/sessions/{id}/followup/trajectories`

Send `{"level":"class","feature":"PC"}`. A point is returned for each patient visit with a finite value. `change` uses the default reference from `GET /followup` and is `null` when the patient has no finite reference value for that feature.

```json
{
  "level": "class",
  "feature": "PC",
  "points": [
    { "patient": "P01", "timepoint": "BL", "day": 0, "value": 12.3, "change": 0 }
  ],
  "provenance": { "source": "nexo-api follow-up", "revision": "prepared-revision", "scale": "log2" }
}
```

Errors use the API's `error` and `message` fields. Invalid level, reference or test values and POSTs for unavailable follow-up return HTTP 422. An unknown feature or session returns HTTP 404. Both POST routes are read-only and use the API's session read permissions.
