# Follow-up science and JSON contract through the real Plumber router.
source("frontends/nexo-api/engine.R")
source("tests/dual-ui/fixtures/followup_prepared_synthetic.R")
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
fixture <- followup_prepared_fixture()
make_session <- function(id, followup = TRUE) {
  s <- new.env(parent = emptyenv())
  s$sessionId <- id
  s$engineRevision <- 0L
  s$prepared <- fixture$prepared
  s$metadata <- if (followup) fixture$metadata else fixture$metadata[1:6, ]
  s$order <- character()
  s$allowed <- TRUE
  s$preparedReads <- 0L
  s$preparationRevision <- "prepared-1"
  s$shared <- list(
    data_processed_allow_missing = function() {
      s$preparedReads <- s$preparedReads + 1L
      s$prepared
    },
    all_metadata = function() s$metadata,
    annotationData = function() fixture$annotation,
    external_sample_metadata = function() list(mappings = fixture$mappings),
    saved_timepoint_order_prefs = function() s$order,
    preparation_state = function() list(revision = s$preparationRevision),
    inference_allowed = function(paired) { stopifnot(isTRUE(paired)); s$allowed })
  api_sessions[[id]] <- s
  s
}
s <- make_session("synthetic-followup")
without <- make_session("synthetic-single-visit", followup = FALSE)
api_run_dir <- normalizePath("frontends/nexo-api")
root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
call <- function(id, suffix = "", body = NULL) {
  req <- new.env()
  req$REQUEST_METHOD <- if (is.null(body)) "GET" else "POST"
  req$PATH_INFO <- paste0("/api/v1/sessions/", id, "/followup", suffix)
  req$QUERY_STRING <- ""
  payload <- raw()
  if (!is.null(body)) {
    req$HTTP_CONTENT_TYPE <- "application/json"
    payload <- charToRaw(jsonlite::toJSON(body, auto_unbox = TRUE))
  }
  req$rook.input <- list(read = function(l = -1L) payload, rewind = function() invisible(0L))
  response <- router$call(req)
  list(status = as.integer(response$status), body = jsonlite::fromJSON(as.character(response$body), simplifyVector = FALSE))
}
ok <- function(response) {
  if (!identical(response$status, 200L)) stop("Expected HTTP 200, got ", response$status)
  response$body
}
info <- function() ok(call(s$sessionId))
change <- function(level, test = "t", reference = "BL") ok(call(s$sessionId, "/change",
  list(level = level, reference = reference, test = test)))
trajectory <- function(level, feature) ok(call(s$sessionId, "/trajectories", list(level = level, feature = feature)))
field <- function(rows, name) lapply(rows, `[[`, name)
row <- function(result, feature, timepoint) {
  matched <- Filter(function(x) x$feature == feature && x$timepoint == timepoint, result$rows)
  stopifnot(length(matched) == 1L)
  matched[[1L]]
}
point <- function(result, patient, timepoint) {
  matched <- Filter(function(x) x$patient == patient && x$timepoint == timepoint, result$points)
  stopifnot(length(matched) == 1L)
  matched[[1L]]
}
equal <- function(actual, expected) {
  difference <- all.equal(actual, expected, tolerance = 1e-12)
  if (!isTRUE(difference)) stop(paste(difference, collapse = "\n"), "\nActual: ", paste(actual, collapse = ", "),
    "\nExpected: ", paste(expected, collapse = ", "))
}

summary <- info()
stopifnot(identical(names(summary), c("available", "reason", "inference", "inferenceReason", "patients",
  "reference", "timepoints", "levels", "revision")), isTRUE(summary$available), is.null(summary$reason),
  isTRUE(summary$inference), is.null(summary$inferenceReason), summary$patients == 6L, summary$reference == "BL",
  identical(summary$levels, as.list(c("class", "subclass", "lipid"))), summary$revision == "prepared-1",
  identical(field(summary$timepoints, "label"), as.list(c("BL", "D7", "D28", "Crisis"))),
  identical(field(summary$timepoints, "day"), list(0L, 7L, 28L, NULL)),
  identical(field(summary$timepoints, "patients"), list(6L, 6L, 5L, 2L)))
cat("PASS availability, patient counts, parsed days and nullable JSON\n")

# The two P01 D7 replicates average to (log2(8) + log2(32)) / 2 = 4.
# Subtract the hand-computed logs so Wilcoxon sees the same ties as in the specified paired scale.
delta <- function(visit, baseline) log2(visit) - log2(baseline)
lipid_d7 <- list(c(2, 2, 0, 1, 3, -1),
  c(mean(log2(c(7, 16))) - log2(3), delta(c(16, 7, 20, 3, 4), c(4, 7, 8, 3, 8))), c(1, -1, 0, 1, 1, -2))
lipid_d28 <- list(c(2, 0, 2, 1), delta(c(9, 4, 8, 16, 3), c(3, 4, 7, 8, 3)), c(1, 1, -1, 0, 1))
class_d7 <- list(c(mean(log2(c(16, 49))) - 3, delta(c(49, 12, 37, 36, 9), c(13, 12, 17, 8, 17))),
  delta(c(5, 3, 9, 5, 9, 3), c(3, 5, 9, 3, 5, 9)))
class_d28 <- list(delta(c(26, 13, 9, 49, 12), c(8, 13, 12, 17, 8)), delta(c(5, 9, 5, 3, 9), c(3, 5, 9, 3, 5)))
paired_p <- function(d, test) {
  if (test == "t") stats::t.test(d, rep(0, length(d)), paired = TRUE)$p.value
  else stats::wilcox.test(d, rep(0, length(d)), paired = TRUE, exact = FALSE)$p.value
}
expect_changes <- function(result, features, timepoint, differences) {
  p <- vapply(differences, paired_p, numeric(1), test = result$test)
  q <- stats::p.adjust(p, "BH")
  for (i in seq_along(features)) {
    actual <- row(result, features[[i]], timepoint)
    d <- differences[[i]]
    stopifnot(identical(names(actual), c("feature", "class", "timepoint", "day", "nPairs", "meanChange", "sd", "p", "q")),
      actual$nPairs == length(d))
    equal(c(actual$meanChange, actual$sd, actual$p, actual$q), c(mean(d), stats::sd(d), p[[i]], q[[i]]))
  }
}
for (test in c("t", "wilcoxon")) {
  lipid <- change("lipid", test)
  class <- change("class", test)
  stopifnot(identical(names(lipid), c("level", "reference", "test", "correction", "rows", "provenance")),
    lipid$level == "lipid", lipid$reference == "BL", lipid$test == test, lipid$correction == "BH",
    identical(lipid$provenance, list(source = "nexo-api follow-up", revision = "prepared-1", scale = "log2")),
    length(lipid$rows) == 9L, length(class$rows) == 6L)
  expect_changes(lipid, fixture$prepared$Lipid_Name, "D7", lipid_d7)
  expect_changes(lipid, fixture$prepared$Lipid_Name, "D28", lipid_d28)
  expect_changes(class, c("PC", "PE"), "D7", class_d7)
  expect_changes(class, c("PC", "PE"), "D28", class_d28)
  small <- row(lipid, "PC 34:1", "Crisis")
  stopifnot(small$class == "PC", small$nPairs == 2L, small$meanChange == 1, is.null(small$day),
    is.null(small$p), is.null(small$q))
}
cat("PASS paired lipid and class means, SD, t and Wilcoxon p, visit-wise BH and complete-pair counts\n")

subclass <- row(change("subclass"), "PC ether", "D7")
stopifnot(subclass$class == "PC", subclass$nPairs == 6L)
equal(subclass$meanChange, mean(log2(c(sqrt(8 * 17), 17, 8, 21, 4, 5) / c(4, 5, 8, 9, 4, 9))))
equal(row(change("lipid", reference = "D7"), "PC 34:1", "BL")$meanChange, -mean(lipid_d7[[1L]]))

trace <- trajectory("lipid", "PC 34:1")
stopifnot(identical(names(trace), c("level", "feature", "points", "provenance")), trace$level == "lipid",
  trace$feature == "PC 34:1", identical(trace$provenance, lipid$provenance), length(trace$points) == 18L,
  identical(point(trace, "P01", "BL"), list(patient = "P01", timepoint = "BL", day = 0L, value = 2L, change = 0L)),
  identical(point(trace, "P01", "D7"), list(patient = "P01", timepoint = "D7", day = 7L, value = 4L, change = 2L)),
  is.null(point(trace, "P01", "Crisis")$day))
pc_trace <- point(trajectory("class", "PC"), "P01", "D7")
equal(c(pc_trace$value, pc_trace$change), c(mean(log2(c(16, 49))), log2(sqrt(16 * 49) / 8)))
reads <- s$preparedReads
stopifnot(identical(change("lipid", "wilcoxon"), lipid), identical(trajectory("lipid", "PC 34:1"), trace),
  s$preparedReads == reads)
cat("PASS trajectories, stored patient spelling and repeated-request cache\n")

s$allowed <- FALSE
blocked <- info()
stopifnot(isTRUE(blocked$available), identical(blocked$inference, FALSE), nzchar(blocked$inferenceReason))
descriptive <- change("lipid", "wilcoxon")
stopifnot(identical(field(descriptive$rows, "meanChange"), field(lipid$rows, "meanChange")),
  all(vapply(field(descriptive$rows, "p"), is.null, logical(1))), all(vapply(field(descriptive$rows, "q"), is.null, logical(1))))
s$allowed <- TRUE
stopifnot(identical(change("lipid", "wilcoxon"), lipid))
cat("PASS paired inference gate retains descriptive values and suppresses p and q\n")

# The saved design can name a restored column and override a parsed day. Team's order still wins.
s$nexo <- list(design = list(followUp = list(patientField = "Study subject", timepoints = list(
  list(label = "D7", day = 14), list(label = "D28", day = 3), list(label = "Crisis", day = NULL),
  list(label = "BL", day = 0)))))
stopifnot(identical(field(info()$timepoints, "label"), as.list(c("BL", "D28", "D7", "Crisis"))))
s$order <- c("Crisis", "D7", "BL", "D28", "Absent")
stopifnot(identical(field(info()$timepoints, "label"), as.list(head(s$order, -1L))),
  identical(field(info()$timepoints, "day"), list(NULL, 14L, 0L, 3L)), info()$reference == "BL")
stopifnot(identical(unique(field(trajectory("lipid", "PC 34:1")$points, "timepoint")), as.list(head(s$order, -1L))))
s$prepared$P02_BL <- NULL
s$preparationRevision <- "prepared-2"
unpaired <- point(trajectory("lipid", "PC 34:1"), "P02", "D7")
stopifnot(is.null(unpaired$change), unpaired$value == 5L, info()$revision == "prepared-2")
cat("PASS time order priority, saved days, revision invalidation and missing-reference trajectory\n")

for (bad in list(
    call(s$sessionId, "/change", list(level = "species", reference = "BL", test = "t")),
    call(s$sessionId, "/change", list(level = "lipid", reference = "Absent", test = "t")),
    call(s$sessionId, "/change", list(level = "lipid", reference = "BL", test = "invalid")),
    call(s$sessionId, "/trajectories", list(level = list("lipid"), feature = "PC")))) {
  stopifnot(bad$status == 422L, bad$body$error == "unprocessable", nzchar(bad$body$message))
}
for (bad in list(call(s$sessionId, "/trajectories", list(level = "lipid", feature = "Unknown")), call("unknown-session"))) {
  stopifnot(bad$status == 404L, bad$body$error == "not_found", nzchar(bad$body$message))
}
summary <- ok(call(without$sessionId))
stopifnot(identical(summary$available, FALSE), nzchar(summary$reason), identical(summary$inference, FALSE),
  call(without$sessionId, "/change", list(level = "lipid", reference = "BL", test = "t"))$status == 422L)
without$metadata$TimePoint[4:6] <- "D7"
without$metadata$TimePoint[[6L]] <- "Unassigned visit"
without$metadata$PatientNumber[[6L]] <- NA_character_
without$preparationRevision <- "disjoint-visits"
stopifnot(identical(ok(call(without$sessionId))$available, FALSE))
without$nexo <- s$nexo
disjoint <- ok(call(without$sessionId, "/change", list(level = "lipid", reference = "BL", test = "t")))
empty_pair <- row(disjoint, "PC 34:1", "D7")
stopifnot(empty_pair$nPairs == 0L, is.null(empty_pair$meanChange), is.null(empty_pair$sd),
  is.null(empty_pair$p), is.null(empty_pair$q), row(disjoint, "PC 34:1", "Unassigned visit")$nPairs == 0L)
cat("PASS 422/404 errors, unavailable without follow-up, and null statistics for zero pairs\n")

# Exercise the production accessors and paired gate with the existing synthetic workbook.
rm(list = c(s$sessionId, without$sessionId), envir = api_sessions)
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1",
  LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
local({
  file <- "tests/dual-ui/fixtures/followup-synthetic.xlsx"
  samples <- readxl::read_excel(file, sheet = "Metadata")$FullName
  real <- api_dataset_session(file, list(samples = samples, minDetectionPct = 0, detectionScope = "global",
    dropNonDetected = FALSE, normalizationMethod = "none", useImputation = FALSE,
    imputeZerosPerFile = FALSE, imputeRemainingNAtoZero = FALSE))
  on.exit(api_session_close(real))
  status <- ok(call(real$sessionId))
  stopifnot(isTRUE(status$available), identical(status$inference, FALSE), status$patients == 8L,
    identical(status$reference, "D0"), identical(field(status$timepoints, "patients"), list(8L, 8L, 7L, 7L)))
  invisible(api_design(real, "Human", "paired", TRUE))
  stopifnot(isTRUE(ok(call(real$sessionId))$inference))
  result <- ok(call(real$sessionId, "/change", list(level = "class", reference = "D0", test = "t")))
  stopifnot(length(result$rows) > 0L, all(unlist(field(result$rows, "nPairs")) >= 7L))
  cat("PASS Team-prepared follow-up workbook and real paired-design gate\n")
})
