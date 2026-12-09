# Behaviour datasets in the Nexo API (campaign "Nexo for behaviour datasets", phase P4).
#   - api_behaviour_read(): the reader of the behaviour workbook v1 (docs/integration/behaviour-dataset.md). It applies
#     every reader check of section 5 in the precedence of section 7 and stops at the first failure with a 422
#     {error: "unprocessable", reason, message, check, sheet, row, column}. The message is a fixed text per check;
#     sheet and column are the contract's own names and row a number: nothing read from the file is ever repeated.
#     tests/fixtures/behaviour-dataset-v1/check.mjs is the reference validator; this reader follows its order.
#   - A behaviour session: an environment with datasetKind = "behaviour" and plain data frames. It never runs Team (no
#     MockShinySession, no Team checkpoint validation) and never uses the session field `kind` (legacy or collab).
#   - The routes of the P4/P5 interface (docs/integration/nexo-behaviour/CONTEXT.md) with the statistics of section 11:
#     median and range only, never a test or a p-value.
#   - The behaviour checkpoint: a ZIP of behaviour-session.json, the canvas and the Nexo member, checked by an R envelope
#     check; saved, listed, opened and deleted through the existing store and workspace rules.
# Needs xml2, zip, jsonlite and digest (all already used by the Nexo API).


source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("behaviour_reader.R")) "." else "frontends/nexo-api",
  "behaviour_reader.R"))
source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("behaviour_job.R")) "." else "frontends/nexo-api",
  "behaviour_job.R"))

# ---------------------------------------------------------------------------------------------- exact integers (G6.4)
# Counts are integers in the workbook contract and the reader bounds them (and the dataset's total of cells) by 2^53 - 1.
# The API's serializer prints numbers with 15 significant digits, which changes a whole number of 16 digits
# (P4R2SOL-6, P4R2ASTRA-17): every whole number at or above 10^15 in a behaviour answer is written as its exact decimal
# (a JSON number, kept verbatim). `api_exact` tells the route (plumber.R api_exact_answer) to use the verbatim serializer.
api_behaviour_exact <- function(x) {
  if (is.list(x)) { if (length(x)) x[] <- lapply(x, api_behaviour_exact); return(x) }
  if (!is.double(x) || !length(x)) return(x)
  big <- !is.na(x) & is.finite(x) & abs(x) >= 1e15 & x == floor(x)
  if (!any(big)) return(x)
  text <- function(v) structure(sprintf("%.0f", v), class = "json")
  if (length(x) == 1L && !inherits(x, "AsIs")) return(text(x))
  lapply(seq_along(x), function(i) if (big[[i]]) text(x[[i]]) else x[[i]])
}
api_behaviour_wire <- function(x) api_pending_map(x, function(x) structure(api_behaviour_exact(x), api_exact = TRUE))

# ------------------------------------------------------------------------------------------------------ the statistics
# Section 11: median (R median, quantile type 7 at 0.5) and range; from 2 subjects; below 3 the Atlas's own sentence
# (ATLAS app/lib/core/compare.ts:449-450, MIN_SUBJECTS = 3 at :255); one subject is the point alone. Low samples are
# included and marked, never dropped. Never a test or a p-value.
api_behaviour_too_small <- "A group has fewer than 3 people: shown, but too small to test."
api_behaviour_stats <- function(key, values) {
  n <- length(values)
  list(key = key, n = n, median = if (n >= 2L) stats::median(values) else NA, min = if (n >= 2L) min(values) else NA,
    max = if (n >= 2L) max(values) else NA, note = if (n < 3L) api_behaviour_too_small else NA)
}
api_behaviour_number <- function(patient) suppressWarnings(as.integer(sub("^PX-", "", patient)))
# Conditions: Control first, then by code point (never by locale).
api_behaviour_condition_order <- function(x) {
  x <- unique(x)
  c(intersect("Control", x), sort(setdiff(x, "Control"), method = "radix"))
}
api_behaviour_share <- function(samples, behaviour) samples[[behaviour]] / samples$cells
# Each patient's first draw by draw_order whose samples include every condition of `conditions` (decisions 22, 23).
# One row per patient, in patient-number order: patient, draw_id, draw_order.
api_behaviour_first_draws <- function(samples, conditions) {
  have <- samples[samples$condition %in% conditions, , drop = FALSE]
  if (!nrow(have)) return(have[0L, c("patient", "draw_id", "draw_order")])
  complete <- tapply(have$condition, have$draw_id, function(x) all(conditions %in% x))
  have <- have[have$draw_id %in% names(complete)[complete], , drop = FALSE]
  draws <- unique(have[, c("patient", "draw_id", "draw_order")])
  draws <- draws[order(api_behaviour_number(draws$patient), draws$draw_order), , drop = FALSE]
  draws[!duplicated(draws$patient), , drop = FALSE]
}
api_behaviour_condition_arg <- function(d, condition, required = TRUE) {
  if (is.null(condition) && !required) return(NULL)
  if (!is.character(condition) || length(condition) != 1L || is.na(condition))
    api_behaviour_fail("request_invalid", "Expected one condition.")
  if (!condition %in% d$samples$condition) api_behaviour_fail("unknown_condition", "This dataset has no sample in that condition.")
  condition
}
api_behaviour_draw_arg <- function(d, draw) {
  if (!is.character(draw) || length(draw) != 1L || is.na(draw)) api_behaviour_fail("request_invalid", "Expected one drawId.")
  if (!draw %in% d$draws$draw_id) api_behaviour_fail("unknown_draw", "This dataset has no draw with that id.")
  draw
}
api_behaviour_state_arg <- function(behaviour) {
  if (!is.character(behaviour) || length(behaviour) != 1L || !behaviour %in% api_behaviour_states)
    api_behaviour_fail("request_invalid", "Expected one behaviour, B1 to B5.")
  behaviour
}
api_behaviour_choice_arg <- function(x, choices, what) {
  if (!is.character(x) || length(x) != 1L || !x %in% choices)
    api_behaviour_fail("request_invalid", paste0("Expected ", what, ": ", paste(choices, collapse = ", "), "."))
  x
}
api_behaviour_day_label <- function(day) ifelse(is.na(day), NA_character_, paste0("D", day))
# Counts and totals stay doubles (P4SOL-5, P4ASTRA-20): the workbook bounds them by no 32-bit limit, and a whole double
# prints exactly in the API's JSON (api_nexo_json and run.R's serializer use digits = NA: 15 significant digits).
api_behaviour_counts <- function(rows) as.list(vapply(api_behaviour_states, function(b) as.numeric(sum(rows[[b]])), numeric(1), USE.NAMES = FALSE))

api_behaviour_summary <- function(s) {
  d <- s$data; p <- d$provenance
  days <- sort(unique(d$draws$day[!is.na(d$draws$day)]))
  loss_list <- function(loss) lapply(names(loss), function(code) list(code = code, n = unname(loss[[code]])))
  draw_order <- order(api_behaviour_number(d$draws$patient), d$draws$draw_order)
  list(datasetKind = "behaviour", draws = nrow(d$draws), samples = nrow(d$samples),
    subjects = length(unique(d$draws$patient)), cells = sum(d$samples$cells),
    conditions = I(api_behaviour_condition_order(d$samples$condition)),
    groups = I(api_behaviour_groups[api_behaviour_groups %in% d$samples$group]),
    days = lapply(days, function(x) list(label = paste0("D", x), day = x)),
    minCells = p$minCells, backgroundStatus = p$backgroundStatus, windowFrames = p$windowFrames, smoothing = p$smoothing,
    measureUnits = p$measureUnits, missingMeasures = I(p$missingMeasures),
    # The difference-from-donors plot's reference (CONTEXT.md, interface amendments after P5a).
    referenceGroup = "Healthy donor",
    # Additions beyond the P4/P5 interface (reported): the draws and samples a picker and the "not exported" lists need.
    drawList = lapply(draw_order, function(i) list(drawId = d$draws$draw_id[[i]], patient = d$draws$patient[[i]],
      group = d$draws$group[[i]], day = d$draws$day[[i]], drawOrder = d$draws$draw_order[[i]], status = d$draws$status[[i]],
      conditionsFilmed = d$draws$conditions_filmed[[i]], conditionsExported = d$draws$conditions_exported[[i]],
      losses = loss_list(d$draws$losses[[i]]))),
    # Each sample with its recording counts (positions, movies) for the one-draw view of section 11 (P4SOL-8).
    sampleList = lapply(seq_len(nrow(d$samples)), function(i) list(sampleId = d$samples$sample_id[[i]],
      drawId = d$samples$draw_id[[i]], patient = d$samples$patient[[i]], condition = d$samples$condition[[i]],
      positions = d$samples$positions[[i]], movies = d$samples$movies[[i]], drawOrder = d$samples$draw_order[[i]],
      day = d$samples$day[[i]], group = d$samples$group[[i]])))
}

api_behaviour_quality <- function(s) {
  sm <- s$data$samples
  list(cellsPerSample = lapply(seq_len(nrow(sm)), function(i) list(sampleId = sm$sample_id[[i]], cells = sm$cells[[i]], low = sm$low[[i]])),
    # Workbook v1 pools a sample's positions (section 3.3): it carries no per-position counts, so the gap between
    # positions cannot be computed (CONTEXT.md, interface correction after P4): empty, with the note the panel shows.
    positionsAgree = list(), positionsAgreeNote = "Not available: positions are pooled in the dataset.",
    minutes = lapply(seq_len(nrow(sm)), function(i) list(sampleId = sm$sample_id[[i]], condition = sm$condition[[i]],
      minutes = sm$minutes[[i]])))
}

api_behaviour_mix <- function(s, body) {
  d <- s$data; sm <- d$samples
  level <- api_behaviour_choice_arg(body$level, c("sample", "group", "visit"), "level")
  row_of <- function(key, label, rows) list(key = key, label = label, counts = api_behaviour_counts(rows),
    cells = as.numeric(sum(rows$cells)), low = any(rows$low))
  if (identical(level, "sample")) {
    draw <- api_behaviour_draw_arg(d, body$drawId)
    condition <- api_behaviour_condition_arg(d, body$condition, required = FALSE)
    mine <- sm[sm$draw_id == draw, , drop = FALSE]
    # One condition: that sample beside its draw's Control (section 11, level 1); none: every sample of the draw.
    if (!is.null(condition)) mine <- mine[mine$condition %in% c("Control", condition), , drop = FALSE]
    mine <- mine[order(match(mine$condition, api_behaviour_condition_order(mine$condition))), , drop = FALSE]
    return(list(rows = lapply(seq_len(nrow(mine)), function(i) row_of(mine$sample_id[[i]], mine$condition[[i]], mine[i, , drop = FALSE]))))
  }
  condition <- api_behaviour_condition_arg(d, body$condition)
  if (identical(level, "group")) {
    # Each patient counts once (ATLAS compare.ts:1-6): the patient's first draw with the condition, its pooled share
    # per behaviour, then the mean of those shares over the group's subjects; never counts pooled across patients
    # (CONTEXT.md, interface correction after P4). Diagnosis pending keeps its own row with its n, for the client to
    # show apart (interface amendments after the P5a review).
    first <- api_behaviour_first_draws(sm, condition)
    chosen <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
    groups <- api_behaviour_groups[api_behaviour_groups %in% chosen$group]
    return(list(rows = lapply(groups, function(g) {
      rows <- chosen[chosen$group == g, , drop = FALSE]
      shares <- vapply(api_behaviour_states, function(b) mean(rows[[b]] / rows$cells), numeric(1), USE.NAMES = FALSE)
      list(key = g, label = g, shares = as.list(shares), counts = NULL, cells = as.numeric(sum(rows$cells)),
        low = any(rows$low), n = length(unique(rows$patient)))
    })))
  }
  patient <- body$patient
  if (!is.character(patient) || length(patient) != 1L || !patient %in% d$draws$patient)
    api_behaviour_fail("unknown_patient", "This dataset has no such patient.")
  # Over visits: one row per numbered day of the patient (one draw per day, guaranteed by the workbook), whatever the
  # draw's status; undated draws are never on the day axis. exported: the draw's sample in this condition; absent: the
  # draw was exported without this condition; withheld or nothing: the draw's status. reasons: the draw's loss codes
  # (Draws.losses, closed list, in its order). counts, cells and low only for an exported row.
  draws <- d$draws[d$draws$patient == patient & !is.na(d$draws$day), , drop = FALSE]
  draws <- draws[order(draws$day), , drop = FALSE]
  list(rows = lapply(seq_len(nrow(draws)), function(i) {
    draw <- draws$draw_id[[i]]
    sample <- sm[sm$draw_id == draw & sm$condition == condition, , drop = FALSE]
    status <- if (nrow(sample)) "exported" else if (identical(draws$status[[i]], "exported")) "absent" else draws$status[[i]]
    reasons <- I(names(draws$losses[[i]]) %||% character())
    if (nrow(sample)) c(row_of(paste0("D", draws$day[[i]]), paste0("D", draws$day[[i]]), sample),
      list(drawId = draw, day = draws$day[[i]], status = status, reasons = reasons))
    else list(key = paste0("D", draws$day[[i]]), label = paste0("D", draws$day[[i]]), counts = NULL, cells = NULL, low = NULL,
      drawId = draw, day = draws$day[[i]], status = status, reasons = reasons)
  }))
}

api_behaviour_point <- function(rows, behaviour) lapply(seq_len(nrow(rows)), function(i) list(patient = rows$patient[[i]],
  group = rows$group[[i]], drawId = rows$draw_id[[i]], drawOrder = rows$draw_order[[i]], day = rows$day[[i]],
  value = rows[[behaviour]][[i]] / rows$cells[[i]], cells = rows$cells[[i]], low = rows$low[[i]]))

api_behaviour_points <- function(s, body) {
  d <- s$data; sm <- d$samples
  behaviour <- api_behaviour_state_arg(body$behaviour)
  condition <- api_behaviour_condition_arg(d, body$condition)
  level <- api_behaviour_choice_arg(body$level, c("group", "visit"), "level")
  if (identical(level, "group")) {
    first <- api_behaviour_first_draws(sm, condition)
    rows <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
    rows <- rows[order(api_behaviour_number(rows$patient)), , drop = FALSE]
    value <- api_behaviour_share(rows, behaviour)
    # Diagnosis pending patients are listed (counted apart) but never summarised in a group.
    groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% rows$group], "Diagnosis pending")
    return(list(points = api_behaviour_point(rows, behaviour),
      summaries = lapply(groups, function(g) api_behaviour_stats(g, value[rows$group == g]))))
  }
  rows <- sm[sm$condition == condition, , drop = FALSE]
  rows <- rows[order(api_behaviour_number(rows$patient), rows$draw_order), , drop = FALSE]
  value <- api_behaviour_share(rows, behaviour)
  days <- sort(unique(rows$day[!is.na(rows$day)]))
  list(points = api_behaviour_point(rows, behaviour),
    summaries = lapply(days, function(x) api_behaviour_stats(paste0("D", x), value[!is.na(rows$day) & rows$day == x])))
}

api_behaviour_day_arg <- function(x) {
  if (is.character(x) && length(x) == 1L && grepl("^D[0-9]{1,3}$", x)) x <- as.integer(substring(x, 2L))
  if (!is.numeric(x) || length(x) != 1L || is.na(x) || x != floor(x) || x < 0 || x > 999)
    api_behaviour_fail("request_invalid", "Expected a day: a whole number or D<day>.")
  as.integer(x)
}
api_behaviour_pairs <- function(s, body) {
  d <- s$data; sm <- d$samples
  behaviour <- api_behaviour_state_arg(body$behaviour)
  mode <- api_behaviour_choice_arg(body$mode, c("condition", "visit"), "mode")
  # Each end carries its cells and low mark, so a low sample stays drawn and marked on both ends (never dropped).
  pair <- function(patient, group, draw, ra, rb) {
    a <- api_behaviour_share(ra, behaviour); b <- api_behaviour_share(rb, behaviour)
    list(patient = patient, group = group, drawId = draw, a = a, b = b, change = b - a, cellsA = ra$cells, cellsB = rb$cells,
      lowA = ra$low, lowB = rb$low)
  }
  if (identical(mode, "condition")) {
    a <- api_behaviour_condition_arg(d, body$a); b <- api_behaviour_condition_arg(d, body$b)
    if (identical(a, b)) api_behaviour_fail("request_invalid", "Expected two different conditions.")
    # Within one draw: each patient's first draw by draw_order with both conditions (ATLAS pairSample).
    first <- api_behaviour_first_draws(sm, c(a, b))
    pairs <- lapply(seq_len(nrow(first)), function(i) {
      ra <- sm[sm$draw_id == first$draw_id[[i]] & sm$condition == a, , drop = FALSE]
      rb <- sm[sm$draw_id == first$draw_id[[i]] & sm$condition == b, , drop = FALSE]
      pair(first$patient[[i]], ra$group, first$draw_id[[i]], ra, rb)
    })
  } else {
    condition <- api_behaviour_condition_arg(d, body$condition)
    a <- api_behaviour_day_arg(body$a); b <- api_behaviour_day_arg(body$b)
    if (identical(a, b)) api_behaviour_fail("request_invalid", "Expected two different days.")
    rows <- sm[sm$condition == condition & !is.na(sm$day), , drop = FALSE]
    patients <- unique(rows$patient[order(api_behaviour_number(rows$patient))])
    # The patient's group in this plot is the group of their first exported draw with the condition (decision G7.2,
    # behaviour-dataset.md section 11), never a later draw's (CANDASTRA-8): a patient whose first draw is Diagnosis pending
    # stays pending here, out of every group and of the overall summary.
    first <- api_behaviour_first_draws(sm, condition)
    first_group <- function(p) sm$group[sm$draw_id == first$draw_id[first$patient == p][[1L]] & sm$condition == condition][[1L]]
    pairs <- Filter(Negate(is.null), lapply(patients, function(p) {
      ra <- rows[rows$patient == p & rows$day == a, , drop = FALSE]; rb <- rows[rows$patient == p & rows$day == b, , drop = FALSE]
      # No day a sample in this condition: no change shown, never imputed.
      if (nrow(ra) != 1L || nrow(rb) != 1L) return(NULL)
      pair(p, first_group(p), rb$draw_id, ra, rb)
    }))
  }
  change <- vapply(pairs, `[[`, numeric(1), "change")
  groups <- vapply(pairs, `[[`, character(1), "group")
  in_groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% groups], "Diagnosis pending")
  # Diagnosis pending patients stay in `pairs` (counted apart) and out of every summary, the overall one included
  # (decision 6; CONTEXT.md, interface correction after P4).
  list(pairs = pairs, summary = api_behaviour_stats(NA, change[groups != "Diagnosis pending"])[c("n", "median", "min", "max", "note")],
    # The response per group (section 11, level 2), pending left out.
    summaries = lapply(in_groups, function(g) api_behaviour_stats(g, change[groups == g])))
}

api_behaviour_transition_reason <- function(d, draw) {
  loss <- d$draws$losses[[match(draw, d$draws$draw_id)]]
  codes <- intersect(names(loss), api_behaviour_transition_codes)
  if (length(codes) == 1L) codes else "transitions_missing"
}
# Between groups (section 11, level 2): each patient's first draw with the condition (one draw per patient, never a later
# one when that sample's transitions are missing); a sample with missing transitions is counted in `missing`, never
# read as zeros. Per patient the row shares count / row sum of each `from` row with a sum above 0 (a row with sum 0 is
# skipped for that row only); per matrix cell the median and range over the patients that have that row (`n` of them;
# null when none; one patient: no median and no range). Diagnosis pending stays out (decision 6).
api_behaviour_transitions_group <- function(d, condition) {
  sm <- d$samples
  first <- api_behaviour_first_draws(sm, condition)
  chosen <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
  groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% chosen$group], "Diagnosis pending")
  list(groups = lapply(groups, function(g) {
    rows <- chosen[chosen$group == g, , drop = FALSE]
    ok <- rows[rows$transitions_status == "ok", , drop = FALSE]
    shares <- lapply(ok$sample_id, function(id) {
      m <- d$transitions[[id]]
      sums <- rowSums(m)
      out <- m / sums
      out[sums == 0, ] <- NA
      out
    })
    cells <- lapply(seq_len(5L), function(i) lapply(seq_len(5L), function(j) {
      values <- vapply(shares, function(x) x[i, j], numeric(1))
      values <- values[!is.na(values)]
      if (!length(values)) return(NULL)
      # `values`: the patients' shares, always an array (decision G6.4): with one patient the cell has no median and no
      # range (section 11) and the point alone is drawn from it (P4R2SOL-8), never a null read as 0.
      c(api_behaviour_stats(NA, values)[c("n", "median", "min", "max")], list(values = I(values)))
    }))
    n <- length(unique(ok$patient))
    list(key = g, n = n, missing = sum(rows$transitions_status == "missing"),
      note = if (n < 3L) api_behaviour_too_small else NA, cells = cells)
  }))
}
api_behaviour_transitions <- function(s, body) {
  d <- s$data; sm <- d$samples
  condition <- api_behaviour_condition_arg(d, body$condition)
  level <- if (is.null(body$level)) "sample" else api_behaviour_choice_arg(body$level, c("sample", "visit", "group"), "level")
  if (identical(level, "group")) return(api_behaviour_transitions_group(d, condition))
  if (!is.null(body$drawId)) {
    draws <- api_behaviour_draw_arg(d, body$drawId)
  } else if (!is.null(body$patient)) {
    if (!is.character(body$patient) || length(body$patient) != 1L || !body$patient %in% d$draws$patient)
      api_behaviour_fail("unknown_patient", "This dataset has no such patient.")
    mine <- sm[sm$patient == body$patient & sm$condition == condition, , drop = FALSE]
    draws <- mine$draw_id[order(mine$draw_order)]
  } else api_behaviour_fail("request_invalid", "Expected a drawId or a patient.")
  list(items = lapply(draws, function(draw) {
    row <- sm[sm$draw_id == draw & sm$condition == condition, , drop = FALSE]
    day <- d$draws$day[[match(draw, d$draws$draw_id)]]
    if (!nrow(row)) return(list(drawId = draw, day = day, status = "missing", reason = "condition_not_exported", counts = NA))
    if (identical(row$transitions_status, "missing"))
      return(list(drawId = draw, day = day, status = "missing", reason = api_behaviour_transition_reason(d, draw), counts = NA))
    m <- d$transitions[[row$sample_id]]
    list(drawId = draw, day = day, status = "ok", reason = NA, counts = lapply(seq_len(5L), function(i) as.list(unname(m[i, ]))))
  }))
}

api_behaviour_sample_arg <- function(d, body) {
  draw <- api_behaviour_draw_arg(d, body$drawId)
  condition <- api_behaviour_condition_arg(d, body$condition)
  row <- d$samples[d$samples$draw_id == draw & d$samples$condition == condition, , drop = FALSE]
  if (!nrow(row)) api_behaviour_fail("unknown_sample", "This draw has no sample in that condition.")
  row
}
api_behaviour_cells <- function(s, body) {
  d <- s$data
  row <- api_behaviour_sample_arg(d, body)
  cells <- api_behaviour_cells_of(d, row$sample_id)
  bg <- api_behaviour_background_of(d)
  list(cells = lapply(seq_len(nrow(cells)), function(i) list(seq = cells$seq[[i]], behaviour = cells$behaviour[[i]],
      x = cells$x[[i]], y = cells$y[[i]])),
    background = lapply(seq_len(nrow(bg)), function(i) list(behaviour = bg$behaviour[[i]], x = bg$x[[i]], y = bg$y[[i]])),
    backgroundStatus = d$provenance$backgroundStatus)
}
# Units are never added: Nexo shows the Atlas's own setting and "units not confirmed" (P0-ANSWERS round 1, answer 1).
api_behaviour_units_notes <- c(voxel_frame = "Units not confirmed. Atlas measure setting: voxels and frames.",
  um_min = "Units not confirmed. Atlas measure setting: micrometres and minutes.")
api_behaviour_measures_route <- function(s, body) {
  d <- s$data
  row <- api_behaviour_sample_arg(d, body)
  measure <- body$measure
  if (!is.character(measure) || length(measure) != 1L || !measure %in% api_behaviour_measures)
    api_behaviour_fail("request_invalid", "Expected one of the 27 measure names.")
  if (measure %in% d$provenance$missingMeasures)
    api_behaviour_fail("measure_missing", "The Atlas version of this dataset does not declare this measure.")
  cells <- api_behaviour_cells_of(d, row$sample_id)
  list(measure = measure, unitsNote = unname(api_behaviour_units_notes[[d$provenance$measureUnits]]),
    byBehaviour = lapply(api_behaviour_states, function(b) {
      # Every cell of the behaviour stays (CANDASTRA-10, decision G8.6): a missing measurement is null in `values`, counted
      # in `missing`, never zero and never dropped; the median and range are over the measured values only.
      values <- cells[[measure]][cells$behaviour == b]
      measured <- values[!is.na(values)]
      # The median and range of these cells (section 11, level 1; interface amendments after P5a). Cells of one
      # sample, not people: no "fewer than 3 people" note (the amended interface has none here).
      c(list(behaviour = b, values = I(values), missing = sum(is.na(values))),
        api_behaviour_stats(b, measured)[c("n", "median", "min", "max")])
    }))
}

# A route's answer that needs the Cells and Background sheets: computed at once when they are loaded; otherwise one
# background reader (per session) loads them and `compute` runs again, under the request lock, when it is done.
api_behaviour_with_sheets <- function(s, compute) tryCatch(compute(), api_behaviour_sheets = function(e) {
  lazy <- s$data$lazy
  missing <- Filter(function(sheet) is.null(lazy[[sheet]]), c("Cells", "Background"))
  args <- list(lazy = list(path = lazy$path, sha256 = lazy$sha256, sst = lazy$sst, pk = lazy$pk), sheets = missing)
  api_pending(api_behaviour_job(paste0("sheets:", s$sessionId), "sheets", args, open = FALSE), function(out) {
    if (!isTRUE(out$ok)) api_behaviour_job_refusal(out, function()
      api_behaviour_fail("dataset_unavailable", "The behaviour dataset of this session can no longer be read."))
    for (sheet in names(out$value)) if (is.null(lazy[[sheet]])) lazy[[sheet]] <- out$value[[sheet]]
    compute()
  })
})

# ------------------------------------------------------------------------------------------------------------- sessions
api_behaviour_settings_check <- function(settings) {
  if (is.null(settings) || (is.list(settings) && !length(settings))) return(structure(list(), names = character()))
  if (!is.list(settings) || is.null(names(settings)) || any(!nzchar(names(settings))))
    api_behaviour_fail("request_invalid", "Behaviour settings must be a JSON object.")
  if (nchar(api_nexo_json(settings), type = "bytes") > 64 * 1024)
    api_behaviour_fail("request_invalid", "Behaviour settings exceed 64 KiB.")
  settings
}
api_behaviour_new_session <- function(data, dataset, settings, canvas = NULL, nexo = NULL) {
  s <- list2env(list(datasetKind = "behaviour", data = data, dataset = dataset, settings = settings,
    canvas = canvas %||% list(version = "1", libraryHidden = FALSE, nodes = list()), nexo = nexo,
    engineRevision = 0L, dirty = FALSE, broken = FALSE, closed = FALSE, cards = new.env(parent = emptyenv()),
    receipt = "read from behaviour dataset v1"), parent = emptyenv())
  s$created <- s$last_used <- Sys.time()
  s
}
# A dataset name a checkpoint can hold (the envelope check's rule, api_behaviour_checkpoint_parse): 1 to 255 bytes of UTF-8,
# no control character or path separator. Checked when a session opens (P4R2SOL-10, P4R2ASTRA-14), so a session that
# opens always saves a checkpoint that reopens.
api_behaviour_name_ok <- function(x) is.character(x) && length(x) == 1L && !is.na(x) && nzchar(x) && validUTF8(x) &&
  nchar(x, type = "bytes") <= 255L && !grepl("[[:cntrl:]]|[/\\]", x)
# The Admin row's order code and version are kept as a checkpoint keeps them (at most 80 bytes; a whole version >= 1).
api_behaviour_admin_ok <- function(admin) is.null(admin) || (is.character(admin$orderCode) && length(admin$orderCode) == 1L &&
  !is.na(admin$orderCode) && nzchar(admin$orderCode) && nchar(admin$orderCode, type = "bytes") <= 80L && !grepl("[[:cntrl:]]", admin$orderCode) &&
  is.numeric(admin$version) && length(admin$version) == 1L && !is.na(admin$version) && admin$version >= 1 && admin$version == floor(admin$version))
# A background reader's data in this process: its lazily loaded sheets' state as an environment, whose collection removes
# the reader's copy of the workbook.
api_behaviour_data_adopt <- function(d) {
  lazy <- list2env(d$lazy, parent = emptyenv())
  reg.finalizer(lazy, function(e) unlink(e$path), onexit = TRUE)
  d$lazy <- lazy
  d
}
# The reader's run for an open: inline for a direct engine call, else in a background reader (behaviour_job.R): the
# answer is then pending and `install(data)` runs under the request lock once the reader is done.
# `recheck`: NULL, or a function giving a promise of TRUE/FALSE: whether Admin still lets the person open the version, asked
# again once the read is done and before the session is installed (CANDASTRA-3, decision G8.3): a version withdrawn (or
# no longer released to that client) while it was read delivers nothing, answered as a dataset that does not exist.
api_behaviour_read_then <- function(path, name, key, install, kept = tempfile("behaviour-data-", fileext = ".xlsx"), recheck = NULL) {
  if (!api_behaviour_async()) return(install(api_behaviour_read(path, "behaviour", name, kept)))
  if (!identical(path, kept) && !isTRUE(file.copy(path, kept, overwrite = TRUE))) api_behaviour_invalid("xlsx")
  promise <- tryCatch(api_behaviour_job(paste0("open:", key, ":", api_behaviour_job_state$user), "read",
    list(kept = kept, kind = "behaviour", name = name)), error = function(e) { unlink(kept); stop(e) })
  if (is.function(recheck)) promise <- promises::then(promise, function(out) if (!isTRUE(out$ok)) out else
    promises::then(api_pending_safe(recheck()), function(ok) if (isTRUE(ok)) out else list(ok = FALSE, withdrawn = TRUE)))
  api_pending(promise, function(out) {
    if (isTRUE(out$withdrawn)) { unlink(kept); api_dataset_admin_fail(404L, "dataset_not_found") }
    if (!isTRUE(out$ok)) { unlink(kept); api_behaviour_job_refusal(out, function() api_behaviour_invalid("xlsx")) }
    install(api_behaviour_data_adopt(out$value))
  })
}
# Open (or reuse while clean) a behaviour session from a workbook at `path`. `admin`: the Admin provenance (a behaviour
# lookup answered), or NULL for a staff upload, then kept in the store's datasets project so a checkpoint can reopen it.
# `opener`: who opened a staff upload (the caller's user id; NULL while client enforcement is off). A clean session is
# reused only for the same bytes, settings, name, Admin dataset and opener (P4ASTRA-11): identical bytes uploaded under
# another name, or by someone else, never return another upload's session or filename. Reuse and capacity are decided
# before the workbook is read (P4R2ASTRA-1), and again when the read session is installed.
# `recheck`: see api_behaviour_read_then. `membersPrepare` (decision G8.4, CANDASTRA-5): FALSE when a client member opened it
# and that client's members do not prepare (the answer says so; Nexo then shows the lab's board or the waiting message).
api_behaviour_session <- function(path, settings = NULL, name = basename(path), admin = NULL, collab = NULL, store = FALSE, opener = NULL,
    recheck = NULL, membersPrepare = TRUE) {
  if (!is.null(collab)) api_behaviour_fail("kind_not_supported",
    "Nexo cannot open a behaviour dataset in a shared project yet.")
  settings <- api_behaviour_settings_check(settings)
  if (!api_behaviour_name_ok(name)) api_abort("api_bad_request", "The file name must be 1 to 255 bytes, without control characters or slashes.")
  if (!api_behaviour_admin_ok(admin)) api_dataset_admin_fail(503L, "admin_datasets_unavailable")
  size <- file.info(path)$size
  if (is.na(size)) api_behaviour_invalid("xlsx")
  if (size >= api_behaviour_max_bytes) api_behaviour_invalid("size")
  sha <- digest::digest(file = path, algo = "sha256")
  key <- digest::digest(list("behaviour-v1", sha, settings), algo = "sha256")
  reuse <- function() {
    for (id in ls(api_sessions)) {
      s <- api_sessions[[id]]
      if (identical(s$datasetKind, "behaviour") && !identical(s$kind, "collab") && identical(s$sha256, key) &&
          identical(s$dataset$name, name) && identical(s$opener, opener) &&
          identical(s$dataset$adminDatasetId, admin$adminDatasetId) && identical(s$dataset$openedBy, admin$openedBy)) {
        if (isTRUE(s$broken) || isTRUE(s$closed)) api_session_close(s) else if (!isTRUE(s$dirty)) { s$last_used <- Sys.time(); return(s) }
      }
    }
    NULL
  }
  s <- reuse()
  if (!is.null(s)) return(s)
  # Capacity first (P4ASTRA-16): refused rather than exceeding it or evicting a session with unsaved edits. Only checked here:
  # a session is closed to make room when the read one is installed, never for an open that is then refused (CANDASTRA-15).
  api_behaviour_room_check()
  if (api_behaviour_async()) api_behaviour_job_check()
  install <- function(data) {
    s <- reuse()
    if (!is.null(s)) return(s)
    api_session_make_room(strict = TRUE)
    dataset <- list(sha256 = data$sha256, format = 1L, name = name, datasetKind = "behaviour")
    if (store && is.null(admin)) {
      record <- api_store()$save(api_dataset_project(), data$lazy$path, paste0("behaviour-", substr(data$sha256, 1L, 12L)))
      dataset$datasetId <- record$id
    }
    s <- api_behaviour_new_session(data, c(dataset, admin), settings)
    if (identical(admin$openedBy$view, "client")) s$workspace <- api_client_workspace(admin$openedBy$clientId)
    s$sessionId <- api_session_id(); s$lineage <- s$sessionId; s$kind <- "legacy"; s$opener <- opener
    if (is.null(s$workspace)) s$workspace <- api_workspace()
    s$sha256 <- key
    s$membersPrepare <- !identical(membersPrepare, FALSE)
    api_sessions[[s$sessionId]] <- s
    s
  }
  api_behaviour_read_then(path, name, key, install, recheck = recheck)
}
api_behaviour_session_response <- function(s) api_pending_map(s, api_behaviour_session_answer)
api_behaviour_session_answer <- function(s) list(sessionId = s$sessionId, workspace = s$workspace,
  projectWorkspace = if (is.null(s$dataset$openedBy$clientId)) s$workspace else api_client_workspace(s$dataset$openedBy$clientId),
  generation = api_session_generation, engineRevision = s$engineRevision %||% 0L, checkpointSha256 = s$sha256,
  datasetKind = "behaviour", membersPrepare = !identical(s$membersPrepare, FALSE),
  preparation = list(revision = NA, check = s$receipt), settings = s$settings,
  canvas = s$canvas, nexo = s$nexo, dataset = s$dataset, summary = api_behaviour_summary(s))
api_behaviour_session_close <- function(s) {
  s$closed <- TRUE
  # The session's own copy of the workbook goes with it (P4R2ASTRA-20), not at the next garbage collection.
  if (is.environment(s$data$lazy) && is.character(s$data$lazy$path)) unlink(s$data$lazy$path)
  if (!is.null(s$sessionId) && exists(s$sessionId, api_sessions, inherits = FALSE)) {
    rm(list = s$sessionId, envir = api_sessions)
    assign(s$sessionId, TRUE, envir = api_sessions_closed)
  }
  invisible(NULL)
}
# A behaviour route's session: the caller's (api_session_get's scope rules) and of the behaviour kind.
api_behaviour_session_get <- function(id, caller = NULL) {
  s <- api_session_get(id, caller)
  if (!identical(s$datasetKind, "behaviour")) api_behaviour_fail("not_behaviour", "This session is not a behaviour dataset session.")
  s
}
# Every behaviour route answers its 422 body itself.
api_behaviour_answer <- function(res, expr) tryCatch(expr, api_behaviour_error = function(e) { res$status <- 422L; e$payload })

# ---------------------------------------------------------------------------------------------------------- checkpoints
api_behaviour_member <- "behaviour-session.json"
api_behaviour_canvas_member <- "behaviour-canvas-v1.json"
# The canvas envelope (the API never reads a card; the app validates its own nodes): version "1", nodes a list of
# objects, libraryHidden true or false when present, at most 2 MiB.
api_behaviour_canvas_check <- function(state) {
  bad <- function(message) api_abort("api_bad_request", message)
  if (!is.list(state) || is.null(names(state))) bad("Behaviour canvas must be a JSON object.")
  # The version is the text "1" (never the number 1 or an array; P4SOL-11, P4R2ASTRA-13).
  if (!identical(state$version, "1")) bad("Unsupported behaviour canvas version.")
  if (!is.null(state$libraryHidden) && !(is.logical(state$libraryHidden) && length(state$libraryHidden) == 1L && !is.na(state$libraryHidden)))
    bad("Behaviour canvas libraryHidden must be true or false.")
  nodes <- if (is.null(state$nodes)) list() else state$nodes
  # nodes is a JSON array (an unnamed list; the app maps it, frontends/nexo/src/canvas.ts) of objects, never an object.
  if (!is.list(nodes) || !is.null(names(nodes)) || !all(vapply(nodes, function(n) is.list(n) && length(n) && !is.null(names(n)), logical(1))))
    bad("Behaviour canvas nodes must be a list of objects.")
  if (!length(nodes)) state$nodes <- list()
  if (nchar(api_nexo_json(state), type = "bytes") > api_nexo_limit) bad("Behaviour canvas exceeds 2 MiB.")
  state
}
api_behaviour_token_check <- function(token)
  if (!is.character(token) || length(token) != 1L || is.na(token) || !grepl("^[A-Za-z0-9_.:-]{1,160}$", token))
    api_abort("api_bad_request", "Invalid canvas checkpoint token.")
api_behaviour_canvas_validate <- function(s, token, state) {
  api_behaviour_token_check(token)
  checked <- tryCatch(api_behaviour_canvas_check(state), error = identity)
  if (inherits(checked, "error")) return(list(ok = FALSE, message = conditionMessage(checked), state = s$canvas))
  s$canvas <- checked
  list(ok = TRUE, message = "Behaviour canvas accepted.", state = s$canvas)
}
# The session record of a checkpoint, from `x` (the session, or the state a save is about to store): dataset and settings.
api_behaviour_record <- function(x) {
  ds <- x$dataset
  scalar <- function(v) if (is.null(v)) NA else v
  list(format = "nexo-behaviour-session", version = 1L, datasetKind = "behaviour",
    dataset = list(adminDatasetId = scalar(ds$adminDatasetId), datasetId = scalar(ds$datasetId),
      orderCode = scalar(ds$orderCode), version = scalar(ds$version), sha256 = ds$sha256, format = 1L, name = ds$name),
    settings = if (length(x$settings)) x$settings else structure(list(), names = character()))
}
# A member's bytes exactly as their JSON (UTF-8, no trailing newline): the 2 MiB limit the canvas and Nexo checks count is
# the stored member's size, so whatever a save accepts reopens (P4ASTRA-13).
api_behaviour_member_write <- function(x, path) {
  con <- file(path, open = "wb"); on.exit(close(con))
  writeBin(charToRaw(enc2utf8(api_nexo_json(x))), con)
}
# The checkpoint ZIP of `x` (dataset, settings, canvas, nexo): fixed entry dates, so the same state gives the same bytes
# (and the store keeps one copy).
api_behaviour_checkpoint_write <- function(x, path) {
  stage <- tempfile("behaviour-checkpoint-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  members <- c(api_behaviour_member, api_behaviour_canvas_member)
  api_behaviour_member_write(api_behaviour_record(x), file.path(stage, api_behaviour_member))
  api_behaviour_member_write(x$canvas, file.path(stage, api_behaviour_canvas_member))
  if (!is.null(x$nexo)) {
    api_behaviour_member_write(x$nexo, file.path(stage, api_nexo_member))
    members <- c(members, api_nexo_member)
  }
  Sys.setFileTime(file.path(stage, members), as.POSIXct("1980-01-01 00:00:00", tz = "UTC"))
  zip::zip(path, files = members, root = stage, mode = "cherry-pick")
  invisible(path)
}
# Save (P4SOL-10, P4ASTRA-12, P4ASTRA-21): every part is checked first (scope, label, canvas token and state, Nexo member,
# settings: NULL keeps the session's), the checkpoint is written from that candidate state and stored, and only then does
# the live session take it. A refused or unwritten save changes nothing; a replayed intent never reaches here
# (api_mutation answers the stored receipt).
api_behaviour_checkpoint_save <- function(s, label, canvas, nexo = s$nexo, caller = NULL, collab = FALSE, settings = NULL) {
  project <- api_scope_allow(caller, api_session_workspace(s, caller))
  api_storage_label(label)
  if (!is.list(canvas)) api_abort("api_bad_request", "Expected canvas with token and state.")
  api_behaviour_token_check(canvas$token)
  state <- api_behaviour_canvas_check(canvas$state)
  nexo <- api_nexo_check(nexo)
  settings <- if (is.null(settings)) s$settings else api_behaviour_settings_check(settings)
  candidate <- list(dataset = s$dataset, settings = settings, canvas = state, nexo = nexo)
  tmp <- tempfile(fileext = ".zip"); on.exit(unlink(tmp))
  api_behaviour_checkpoint_write(candidate, tmp)
  # What is stored reopens (P4R2SOL-10, P4R2ASTRA-14): the written checkpoint passes the envelope check first.
  api_behaviour_checkpoint_read(tmp)
  store <- api_store()
  record <- store$save(project, tmp, label, lineage = if (identical(label, "autosave")) s$lineage else NULL,
    collab = collab, source = api_checkpoint_source_id(s))
  s$canvas <- state; s$nexo <- nexo; s$settings <- settings
  s$sha256 <- record$sha256; s$dirty <- FALSE
  # Keeping five autosaves is housekeeping after the save has happened (P4R2ASTRA-5, P4ASTRA-12, P4SOL-10): a failure
  # there never turns a stored save into an error (the next autosave prunes again).
  if (identical(label, "autosave") && !isTRUE(record$collab)) tryCatch({
    autosaves <- Filter(function(x) identical(x$name, "autosave") && !isTRUE(x$collab) &&
      identical(x$lineage, record$lineage), store$list(project))
    if (length(autosaves) > 5L) for (x in autosaves[-seq_len(5L)]) store$delete(project, x$id)
  }, error = function(e) NULL)
  c(if (is.null(caller)) api_checkpoint_record(record) else api_checkpoint_scoped_record(record, project), list(near_limit = FALSE))
}
# Whether a ZIP names the behaviour member: a hint for routing only. Whoever acts on it runs the envelope check first
# (P4ASTRA-19): a marker file alone never classifies a checkpoint.
api_behaviour_checkpoint_is <- function(path) tryCatch(api_behaviour_member %in% zip::zip_list(path)$filename, error = function(e) FALSE)
# The R envelope check of a behaviour checkpoint (P4SOL-11, P4ASTRA-8): exactly its members, each at most 2 MiB as stored,
# each parsed strictly as JSON text (api_json_text: never a path or URL, P4ASTRA-2); the session record an object whose
# every kept field is typed, versions whole numbers; only an allow-list of dataset fields is kept (openedBy and anything
# else is dropped). Any failure, an R error included, is the one fixed 422.
api_behaviour_checkpoint_read <- function(path) {
  bad <- function() api_abort("api_unprocessable", "This behaviour checkpoint is not valid.")
  tryCatch(api_behaviour_checkpoint_parse(path), error = function(e) bad())
}
api_behaviour_checkpoint_parse <- function(path) {
  entries <- zip::zip_list(path)
  names <- entries$filename
  allowed <- c(api_behaviour_member, api_behaviour_canvas_member, api_nexo_member)
  if (anyDuplicated(names) || any(!names %in% allowed) || !all(c(api_behaviour_member, api_behaviour_canvas_member) %in% names))
    stop("members")
  if (any(entries$uncompressed_size > api_nexo_limit)) stop("member size")
  read <- function(member) {
    if (!member %in% names) return(NULL)
    con <- unz(path, member, open = "rb"); on.exit(close(con))
    bytes <- readBin(con, "raw", n = api_nexo_limit + 1L)
    if (length(bytes) > api_nexo_limit) stop("member size")
    api_json_text(bytes)
  }
  object <- function(x) is.list(x) && !is.null(names(x)) && all(nzchar(names(x)))
  whole <- function(x) is.numeric(x) && length(x) == 1L && !is.na(x) && is.finite(x) && x == floor(x)
  text <- function(x, max) is.character(x) && length(x) == 1L && !is.na(x) && nzchar(x) && nchar(x, type = "bytes") <= max &&
    !grepl("[[:cntrl:]]", x)
  optional <- function(x, ok) is.null(x) || ok(x)
  record <- read(api_behaviour_member)
  if (!object(record) || !identical(record$format, "nexo-behaviour-session") || !whole(record$version) || record$version != 1 ||
      !identical(record$datasetKind, "behaviour") || !object(record$dataset)) stop("record")
  ds <- record$dataset
  uuid <- "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"
  if (!text(ds$sha256, 64L) || !grepl("^[0-9a-f]{64}$", ds$sha256) || !whole(ds$format) || ds$format != 1 ||
      !api_behaviour_name_ok(ds$name) ||
      !optional(ds$adminDatasetId, function(x) text(x, 36L) && grepl(uuid, x)) ||
      !optional(ds$datasetId, function(x) text(x, 64L) && grepl("^[0-9a-f]{64}$", x)) ||
      (is.null(ds$adminDatasetId) && is.null(ds$datasetId)) ||
      !optional(ds$orderCode, function(x) text(x, 80L)) ||
      !optional(ds$version, function(x) whole(x) && x >= 1)) stop("dataset")
  kept <- Filter(Negate(is.null), list(adminDatasetId = ds$adminDatasetId, datasetId = ds$datasetId, orderCode = ds$orderCode,
    version = ds$version, sha256 = ds$sha256, format = 1L, name = ds$name))
  list(dataset = kept, settings = api_behaviour_settings_check(record$settings),
    canvas = api_behaviour_canvas_check(read(api_behaviour_canvas_member)), nexo = api_nexo_check(read(api_nexo_member)))
}
# The stored record's source and the manifest's dataset are one identity (P4SOL-9, P4ASTRA-1): a record with a source opens
# only a manifest naming that Admin dataset, one without (a staff upload) only a manifest naming none. Fixed 409 otherwise.
api_behaviour_source_check <- function(ds, source) {
  recorded <- if (is.character(source) && length(source) == 1L && !is.na(source)) tolower(source) else NULL
  named <- if (is.null(ds$adminDatasetId)) NULL else tolower(ds$adminDatasetId)
  if (!identical(recorded, named)) api_abort("api_conflict", "This behaviour checkpoint does not match the dataset it was stored with.")
  invisible(TRUE)
}
# The checkpoint's workbook, fetched for the stored record's source in the session's workspace (a client checkpoint: the
# client's workspace, which the Admin read checks the row's client against): the Admin's behaviour reader for an Admin
# dataset (lab staff, `actor`: the staff reopen lookup, which answers withdrawn versions too, P4R2ASTRA-16), the store's
# datasets project for a staff upload. Never a process-wide copy; always the recorded sha256. list(path, admin): `admin`
# the Admin row's provenance (its order code and version are the ones the session shows, P4R2SOL-9, P4R2ASTRA-9).
api_behaviour_workbook <- function(ds, workspace, actor = NULL) {
  path <- tempfile("behaviour-reopen-", fileext = ".xlsx")
  admin <- NULL
  if (!is.null(ds$adminDatasetId)) {
    service <- c(list(service = TRUE, workspaces = workspace), if (!is.null(actor)) list(actor = actor))
    admin <- tryCatch(api_dataset_admin(ds$adminDatasetId, path, NULL, service, reopen = !is.null(actor), kinds = "behaviour"),
      api_dataset_admin_error = function(e) NULL, api_dataset_choices = function(e) NULL)
    if (!api_behaviour_admin_ok(admin) || is.null(admin)) unlink(path)
  } else {
    tryCatch(api_store()$load(api_dataset_project(), ds$datasetId, path), error = function(e) NULL)
  }
  if (!file.exists(path) || !identical(digest::digest(file = path, algo = "sha256"), ds$sha256)) {
    unlink(path)
    api_abort("api_conflict", "The behaviour dataset this checkpoint was saved from cannot be read as it was saved.")
  }
  list(path = path, admin = admin)
}
# `context`: the stored record this checkpoint was resolved from (storage.R api_checkpoint_session): its source,
# workspace and, for lab staff, the actor. NULL (a direct engine call) is the staff workspace and no recorded source.
api_behaviour_session_for_checkpoint <- function(path, collab = NULL, context = NULL) {
  # The envelope check before any classification or kind refusal (P4ASTRA-19).
  checkpoint <- api_behaviour_checkpoint_read(path)
  if (!is.null(collab)) api_behaviour_fail("kind_not_supported", "Nexo cannot open a behaviour dataset in a shared project yet.")
  # Decision G8.2 (CANDASTRA-1, CANDASTRA-17): over HTTP, only while behaviour is on (registered lookups, scoped mode).
  if (api_behaviour_async() && !api_behaviour_registered())
    api_behaviour_fail("kind_not_supported", "Nexo cannot open this kind of dataset here.")
  workspace <- context$workspace %||% api_workspace()
  source <- context$source
  api_behaviour_source_check(checkpoint$dataset, source)
  sha <- digest::digest(file = path, algo = "sha256")
  reuse <- function() {
    for (id in ls(api_sessions)) {
      s <- api_sessions[[id]]
      if (identical(s$datasetKind, "behaviour") && !identical(s$kind, "collab") && identical(s$sha256, sha) &&
          identical(s$workspace %||% api_workspace(), workspace) &&
          identical(tolower(api_checkpoint_source_id(s) %||% ""), tolower(source %||% ""))) {
        if (isTRUE(s$broken) || isTRUE(s$closed)) api_session_close(s) else if (!isTRUE(s$dirty)) { s$last_used <- Sys.time(); return(s) }
      }
    }
    NULL
  }
  # A client member's resident session is reused only once Admin has said now that the member may open its source
  # (storage.R api_checkpoint_resolve asked with no cached answer, CANDASTRA-2).
  s <- reuse()
  if (!is.null(s)) return(s)
  api_behaviour_room_check()
  if (api_behaviour_async()) {
    # The workbook's Admin read outside the lock (CANDASTRA-16), then the background reader, then Admin again (CANDASTRA-3).
    api_behaviour_job_check()
    user <- api_behaviour_job_state$user
    ds <- checkpoint$dataset
    fetched <- tempfile("behaviour-reopen-", fileext = ".xlsx")
    promise <- if (is.null(ds$adminDatasetId)) promises::promise_resolve(list(admin = NULL)) else
      api_behaviour_admin_fetch(ds$adminDatasetId, fetched, service = c(list(service = TRUE, workspaces = workspace),
        if (!is.null(context$actor)) list(actor = context$actor)))
    return(api_pending(api_pending_safe(promise), function(out) {
      api_pending_raise(out)
      if (is.null(ds$adminDatasetId)) tryCatch(api_store()$load(api_dataset_project(), ds$datasetId, fetched), error = function(e) NULL)
      admin <- if (is.null(out$error)) out$admin else NULL
      if ((!is.null(ds$adminDatasetId) && (is.null(admin) || !api_behaviour_admin_ok(admin))) || !file.exists(fetched) ||
          !identical(digest::digest(file = fetched, algo = "sha256"), ds$sha256)) {
        unlink(fetched)
        api_abort("api_conflict", "The behaviour dataset this checkpoint was saved from cannot be read as it was saved.")
      }
      if (!is.null(admin)) { ds$orderCode <- admin$orderCode; ds$version <- admin$version }
      ds$datasetKind <- "behaviour"
      install <- function(data) {
        s <- reuse()
        if (!is.null(s)) return(s)
        api_session_make_room(strict = TRUE)
        s <- api_behaviour_new_session(data, ds, checkpoint$settings, checkpoint$canvas, checkpoint$nexo)
        s$sessionId <- api_session_id(); s$kind <- "legacy"; s$workspace <- workspace; s$sha256 <- sha
        s$membersPrepare <- !identical(context$membersPrepare, FALSE)
        api_sessions[[s$sessionId]] <- s
        s
      }
      api_behaviour_rescope(user, api_behaviour_read_then(fetched, ds$name, sha, install, kept = fetched, recheck = context$recheck))
    }))
  }
  fetched <- api_behaviour_workbook(checkpoint$dataset, workspace, context$actor)
  ds <- checkpoint$dataset
  # The Admin row, not the manifest, names the dataset (P4R2SOL-9, P4R2ASTRA-9, P4ASTRA-1).
  if (!is.null(fetched$admin)) { ds$orderCode <- fetched$admin$orderCode; ds$version <- fetched$admin$version }
  ds$datasetKind <- "behaviour"
  install <- function(data) {
    s <- reuse()
    if (!is.null(s)) return(s)
    api_session_make_room(strict = TRUE)
    s <- api_behaviour_new_session(data, ds, checkpoint$settings, checkpoint$canvas, checkpoint$nexo)
    s$sessionId <- api_session_id(); s$kind <- "legacy"; s$workspace <- workspace; s$sha256 <- sha
    api_sessions[[s$sessionId]] <- s
    s
  }
  if (!api_behaviour_async()) {
    on.exit(unlink(fetched$path))
    return(install(api_behaviour_read(fetched$path, "behaviour", ds$name)))
  }
  api_behaviour_read_then(fetched$path, ds$name, sha, install, kept = fetched$path)
}

source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("behaviour_admin.R")) "." else "frontends/nexo-api", "behaviour_admin.R"))
