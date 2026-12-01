# Paired follow-up on Team's prepared measurements.
api_followup_levels <- c("category", "class", "subclass", "lipid")

# The levels of Team's annotation as the rest of Nexo names them: the category is hyperclass (GP, SP, GL); the
# subclass is subclass without its category prefix (PC, PE_P, SM_dh); the class folds Team's plasmalogen, ether and
# dihydro refinements back into the main class (PC, PE, SM, Cer, TAG), as the Composition overview groups lipids.
api_followup_groups <- function(anno, at) {
  subclass <- sub("^(GP|GL|SP|FA|ST|PR|SL|PK)_", "", as.character(anno$subclass)[at])
  list(category = as.character(anno$hyperclass)[at], class = sub("_(P|E|dh)$", "", subclass), subclass = subclass)
}

api_followup_string <- function(x) is.character(x) && length(x) == 1L && !is.na(x) && nzchar(trimws(x))

api_followup_day <- function(label) {
  label <- tolower(trimws(label))
  if (label %in% c("t0", "bl", "baseline", "pre")) return(0)
  pattern <- "^(d|days?)?[[:space:]_]*([0-9]{1,5})([[:space:]_]*(d|days?))?$"
  if (grepl(pattern, label)) as.numeric(sub(pattern, "\\2", label)) else NA_real_
}

api_followup_metadata <- function(s, prepared, design) {
  meta <- tryCatch(as.data.frame(api_read(s, s$shared$all_metadata())),
    shiny.silent.error = function(e) data.frame())
  mappings <- api_read(s, s$shared$external_sample_metadata())$mappings
  restored <- stats::setNames(names(meta), names(meta))
  for (role in intersect(names(mappings), names(meta))) {
    original <- as.character(mappings[[role]])
    if (api_followup_string(original) && !original %in% names(meta)) {
      names(meta)[names(meta) == role] <- original
      restored[[role]] <- original
    }
  }

  field <- design$patientField
  if (!api_followup_string(field)) field <- "PatientNumber"
  if (field %in% names(restored)) field <- restored[[field]]
  if (!field %in% names(meta) && "PatientNumber" %in% names(restored)) field <- restored[["PatientNumber"]]
  sample <- if ("FullName" %in% names(restored)) as.character(meta[[restored[["FullName"]]]]) else character()
  patient <- as.character(meta[[field]])
  timepoint <- if ("TimePoint" %in% names(restored)) as.character(meta[[restored[["TimePoint"]]]]) else character()
  if (!length(sample) || !length(timepoint))
    return(data.frame(sample = character(), patient = character(), spelling = character(), timepoint = character()))

  present <- function(x) !is.na(x) & !tolower(trimws(x)) %in% c("", "na", "unspecified")
  keep <- sample %in% setdiff(names(prepared), "Lipid_Name") & present(timepoint)
  if (!length(patient)) patient <- rep(NA_character_, length(sample))
  patient[!present(patient)] <- NA_character_
  spelling <- patient[keep]
  # Match the longitudinal module's patient keys, while keeping the first stored spelling for display.
  patient <- sub("^0*", "", sub("^[Pp]0*", "", spelling))
  data.frame(sample = sample[keep], patient = patient, spelling = spelling, timepoint = timepoint[keep])
}

api_followup_timepoints <- function(labels, saved, preferred) {
  days <- vapply(labels, api_followup_day, numeric(1))
  for (point in saved) {
    if (!point$label %in% labels) next
    day <- point$day
    days[match(point$label, labels)] <- if (is.numeric(day) && length(day) == 1L && is.finite(day)) day else NA_real_
  }
  fallback <- labels[order(days, na.last = TRUE)]
  labels_ordered <- union(intersect(preferred, labels), fallback)
  data.frame(label = labels_ordered, day = days[match(labels_ordered, labels)], row.names = NULL)
}

api_followup_context <- function(s) {
  revision <- if (is.function(s$shared$preparation_state)) api_read(s, s$shared$preparation_state()$revision)
  revision <- as.character(revision %||% s$revision %||% "0")
  design <- s$nexo$design
  design <- if (is.list(design) && is.list(design$followUp)) design$followUp else NULL
  saved <- Filter(function(point) is.list(point) && api_followup_string(point$label), design$timepoints)
  order <- api_read(s, api_timepoint_order_get(s))
  key <- list(revision, s$engineRevision, design$patientField, saved, order)
  cached <- s$followup_cache
  if (identical(cached$key, key)) return(cached)

  prepared <- api_read(s, s$shared$data_processed_allow_missing())
  samples <- api_followup_metadata(s, prepared, design)
  timepoints <- api_followup_timepoints(unique(samples$timepoint), saved, order)
  samples <- samples[!is.na(samples$patient), , drop = FALSE]
  patients <- unique(samples$patient)
  # Integer indices keep the visit key independent of the characters used in study IDs and labels.
  keys <- paste(match(samples$patient, patients), match(samples$timepoint, timepoints$label), sep = "/")
  visit <- if (nrow(samples)) match(keys, unique(keys)) else integer()
  visits <- samples[!duplicated(visit), c("patient", "timepoint"), drop = FALSE]
  visits$spelling <- samples$spelling[match(visits$patient, samples$patient)]
  timepoints$patients <- tabulate(match(visits$timepoint, timepoints$label), nbins = nrow(timepoints))
  baseline <- match("BL", timepoints$label)
  if (is.na(baseline)) baseline <- match(0, timepoints$day)
  if (is.na(baseline) && nrow(timepoints)) baseline <- 1L
  confirmed <- api_followup_string(design$patientField) &&
    sum(timepoints$label[timepoints$patients > 0L] %in% vapply(saved, `[[`, character(1), "label")) > 1L
  available <- NROW(prepared) > 0L && (confirmed || anyDuplicated(visits$patient) > 0L)

  cached <- new.env(parent = emptyenv())
  cached$key <- key
  cached$revision <- revision
  cached$prepared <- prepared
  cached$samples <- samples$sample
  cached$visit <- visit
  cached$visits <- visits
  cached$patients <- length(patients)
  cached$timepoints <- timepoints
  cached$reference <- if (!is.na(baseline)) timepoints$label[[baseline]] else NULL
  cached$available <- available
  s$followup_cache <- cached
  cached
}

api_followup_inference <- function(s) api_read(s, isTRUE(s$shared$inference_allowed(paired = TRUE)))

api_followup_summary <- function(s) {
  context <- api_followup_context(s)
  inference <- context$available && api_followup_inference(s)
  list(available = context$available,
    reason = if (!context$available) "This session has no confirmed patient follow-up in the prepared data.",
    inference = inference,
    inferenceReason = if (context$available && !inference) "Team does not allow paired inference for this preparation and design.",
    patients = context$patients, reference = context$reference, timepoints = context$timepoints,
    levels = I(api_followup_levels), revision = context$revision)
}

api_followup_require_level <- function(context, level) {
  api_require(api_followup_string(level) && level %in% api_followup_levels,
    "Expected level category, class, subclass or lipid.")
  api_require(context$available, "This session has no confirmed patient follow-up in the prepared data.")
}

api_followup_values <- function(s, context, level) {
  if (!is.null(context$values[[level]])) return(context$values[[level]])
  if (is.null(context$annotation)) context$annotation <- api_read(s, s$shared$annotationData())
  anno <- context$annotation
  prepared <- context$prepared
  features <- as.character(prepared$Lipid_Name)
  at <- match(features, anno$Lipid_Name)
  annotated <- api_followup_groups(anno, at)
  classes <- annotated$class
  classes[!nzchar(classes)] <- NA_character_
  abundance <- as.matrix(prepared[, context$samples, drop = FALSE])
  abundance[!is.finite(abundance)] <- NA_real_

  if (level != "lipid") {
    groups <- annotated[[level]]
    keep <- !is.na(groups) & nzchar(groups)
    features <- unique(groups[keep])
    # A category row is its own group; a class or subclass row carries its main class.
    classes <- if (level == "category") features else classes[match(features, groups)]
    abundance <- rowsum(abundance[keep, , drop = FALSE], groups[keep], reorder = FALSE, na.rm = TRUE) + 1
  }
  abundance[abundance <= 0] <- NA_real_
  values <- t(log2(abundance))
  observed <- is.finite(values)
  values[!observed] <- NA_real_
  # Average the log2 measurements for each feature within each patient visit.
  sums <- rowsum(values, context$visit, reorder = FALSE, na.rm = TRUE)
  counts <- rowsum(1L * observed, context$visit, reorder = FALSE)
  result <- list(features = features, classes = classes, values = sums / counts)
  context$values[[level]] <- result
  result
}

api_followup_provenance <- function(context) list(source = "nexo-api follow-up", revision = context$revision, scale = "log2")

api_followup_p <- function(value, reference, test) {
  p <- tryCatch(suppressWarnings(if (test == "t") stats::t.test(value, reference, paired = TRUE)$p.value
    else stats::wilcox.test(value, reference, paired = TRUE, exact = FALSE)$p.value),
    error = function(e) {
      if (grepl("time limit", conditionMessage(e), fixed = TRUE)) stop(e)
      NA_real_
    })
  if (is.finite(p)) p else NA_real_
}

api_followup_change <- function(s, body) {
  context <- api_followup_context(s)
  level <- body[["level"]]; reference <- body[["reference"]]; test <- body[["test"]]
  api_followup_require_level(context, level)
  timepoints <- context$timepoints
  api_require(api_followup_string(reference) && reference %in% timepoints$label, "Unknown reference time point.")
  api_require(api_followup_string(test) && test %in% c("t", "wilcoxon"), "Expected test t or wilcoxon.")

  inference <- api_followup_inference(s)
  key <- paste(level, match(reference, timepoints$label), test, inference, sep = "/")
  if (!is.null(context$changes[[key]])) return(context$changes[[key]])
  data <- api_followup_values(s, context, level)
  visits <- context$visits
  ref <- which(visits$timepoint == reference)
  features <- seq_along(data$features)
  tables <- lapply(which(timepoints$label != reference), function(i) {
    at <- which(visits$timepoint == timepoints$label[[i]])
    paired <- ref[match(visits$patient[at], visits$patient[ref])]
    current <- data$values[at, , drop = FALSE]
    baseline <- data$values[paired, , drop = FALSE]
    differences <- current - baseline
    n <- colSums(is.finite(differences))
    p <- rep(NA_real_, length(features))
    if (inference) for (j in which(n >= 3L)) {
      complete <- is.finite(differences[, j])
      p[[j]] <- api_followup_p(current[complete, j], baseline[complete, j], test)
    }
    q <- p
    q[is.finite(p)] <- stats::p.adjust(p[is.finite(p)], method = "BH")
    data.frame(feature = data$features, class = data$classes,
      timepoint = rep(timepoints$label[[i]], length(features)), day = rep(timepoints$day[[i]], length(features)),
      nPairs = as.integer(n), meanChange = colMeans(differences, na.rm = TRUE),
      sd = vapply(features, function(j) stats::sd(differences[, j], na.rm = TRUE), numeric(1)), p = p, q = q,
      row.names = NULL)
  })
  answer <- list(level = level, reference = reference, test = test, correction = "BH",
    rows = do.call(rbind, tables), provenance = api_followup_provenance(context))
  # Bound per-session retention when many different reference/test combinations are requested.
  context$changes <- c(tail(context$changes, 11L), stats::setNames(list(answer), key))
  answer
}

api_followup_trajectories <- function(s, body) {
  context <- api_followup_context(s)
  level <- body[["level"]]; feature <- body[["feature"]]
  api_followup_require_level(context, level)
  api_require(api_followup_string(feature), "Expected a feature name.")
  data <- api_followup_values(s, context, level)
  j <- match(feature, data$features)
  if (is.na(j)) api_abort("api_not_found", "Unknown feature at this level.")

  visits <- context$visits
  value <- data$values[, j]
  baseline <- which(visits$timepoint == context$reference)
  timepoints <- context$timepoints
  day_index <- match(visits$timepoint, timepoints$label)
  at <- which(is.finite(value))
  at <- at[order(day_index[at])]
  ref <- baseline[match(visits$patient[at], visits$patient[baseline])]
  points <- data.frame(patient = visits$spelling[at], timepoint = visits$timepoint[at],
    day = timepoints$day[day_index[at]], value = value[at], change = value[at] - value[ref],
    row.names = NULL)
  list(level = level, feature = feature, points = points, provenance = api_followup_provenance(context))
}
