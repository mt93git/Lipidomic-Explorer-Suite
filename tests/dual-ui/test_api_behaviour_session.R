# The behaviour session of the Nexo API (frontends/nexo-api/behaviour.R; docs/integration/nexo-behaviour/CONTEXT.md,
# "P4/P5 interface"; statistics of docs/integration/behaviour-dataset.md section 11), in one process with Team:
#   1. a lipid dataset opens, saves and reopens (the baseline);
#   2. a behaviour workbook opens through the staff upload route and through a behaviour Admin row (a synthetic behaviour
#      lookup registered as phase P3 will, a fake Admin), never through Team, and never in a shared project;
#   3. every route's numbers equal an independent computation (tests/dual-ui/behaviour_reference.py: Python's standard
#      library, its own xlsx parser) to 4 decimals, and no answer carries a p-value or a test;
#   4. the behaviour checkpoint saves, lists, reopens (from the store or the Admin, the same answers) and deletes through
#      the store and workspace rules; its envelope check refuses a broken one;
#   5. the lipid dataset still opens, saves and reopens exactly as in 1, in the same process.
# Synthetic data only. A missing dependency (python3 included) is a failure, never a pass.
for (pkg in c("jsonlite", "digest", "xml2", "zip", "readxl", "openxlsx"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
python <- Sys.which("python3")
if (!nzchar(python)) stop("Missing test dependency: python3 (the independent computation)")
checks <- 0L
pass <- function(text) { checks <<- checks + 1L; cat("PASS ", text, "\n", sep = "") }
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1",
  LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV", "LIPIDOMIC_ADMIN_REQUIRE_USER",
  "LIPIDOMIC_API_CHECKPOINT_DIR"))
store_dir <- tempfile("behaviour-store-"); dir.create(store_dir)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store_dir)
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_behaviour_session")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
api_collab_open <- function(req, collab) if (is.null(collab)) NULL else list(service = TRUE, workspaces = collab$workspace)
fixture <- "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx"
lipid <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
behaviour_bytes <- readBin(fixture, "raw", file.info(fixture)$size)
lipid_settings <- list(samples = c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3"),
  minDetectionPct = 50, detectionScope = "global", dropNonDetected = TRUE, normalizationMethod = "median",
  useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)
json <- function(x) jsonlite::fromJSON(as.character(jsonlite::toJSON(x, auto_unbox = TRUE, null = "null", na = "null", digits = NA)),
  simplifyVector = FALSE)
res_new <- function() { res <- new.env(); res$status <- 200L; res }
multipart <- function(path, name) {
  req <- new.env(); req$HTTP_CONTENT_TYPE <- "multipart/form-data; boundary=x"
  req$body <- list(list(name = "file", filename = name, value = readBin(path, "raw", file.info(path)$size))); req
}

# 1. The lipid baseline: open, save with Team's canvas, reopen.
lipid_round <- function(label) {
  s <- api_dataset_session(lipid, lipid_settings)
  data <- api_read(s, s$shared$data_processed_allow_missing())
  record <- api_checkpoint_save(s, label, list(token = paste0("lipid-", label), state = list(version = "1", libraryHidden = FALSE, nodes = list())))
  members <- sort(zip::zip_list(api_store()$load(api_workspace(), record$id))$filename)
  api_session_close(s)
  reopened <- api_checkpoint_session(record$id)
  again <- api_read(reopened, reopened$shared$data_processed_allow_missing())
  out <- list(data = data, again = again, receipt = reopened$receipt, members = members, kind = reopened$kind,
    datasetKind = reopened$datasetKind, record = record)
  api_session_close(reopened)
  out
}
before <- lipid_round("lipid-before")
stopifnot(identical(before$data, before$again), identical(before$receipt, "matches archived receipt"),
  !"behaviour-session.json" %in% before$members, is.null(before$datasetKind), identical(before$kind, "legacy"))
pass("baseline: a lipid dataset opens, saves through Team and reopens with the same prepared data")

# 2. A staff upload of the behaviour workbook opens a behaviour session (the format probe), never Team.
res <- res_new()
opened <- api_dataset_route(multipart(fixture, "behaviour.xlsx"), res)
s <- api_sessions[[opened$sessionId]]
stopifnot(res$status == 200L, identical(opened$datasetKind, "behaviour"), identical(s$datasetKind, "behaviour"),
  identical(s$kind, "legacy"), is.null(s$mock), is.null(s$shared), identical(opened$dataset$sha256, digest::digest(behaviour_bytes, algo = "sha256", serialize = FALSE)),
  identical(opened$dataset$datasetId, opened$dataset$sha256), identical(opened$summary$samples, 84L),
  identical(opened$canvas$version, "1"), is.null(opened$nexo))
# Kept in the store's datasets project, so a checkpoint can reopen it after this process forgets it.
stopifnot(opened$dataset$sha256 %in% vapply(api_store()$list(api_dataset_project()), `[[`, character(1), "id"))
# The same workbook again reuses the clean session; the lipid routes answer 422 instead of reaching for Team.
stopifnot(identical(api_dataset_route(multipart(fixture, "behaviour.xlsx"), res_new())$sessionId, s$sessionId))
refused <- tryCatch(api_design_state(s), api_unprocessable = function(e) conditionMessage(e))
stopifnot(identical(refused, "This route is not available for a behaviour dataset."),
  inherits(tryCatch(api_inputs(s, x = 1), error = identity), "api_unprocessable"),
  identical(api_canvas_current(s), s$canvas))
# A lipid session on a behaviour route: 422 not_behaviour.
other <- api_dataset_session(lipid, lipid_settings)
wrong <- api_behaviour_answer(res <- res_new(), api_behaviour_session_get(other$sessionId))
stopifnot(res$status == 422L, identical(wrong$reason, "not_behaviour"))
api_session_close(other)
pass("a staff upload opens a behaviour session (no Team, kind legacy, datasetKind behaviour, kept in the store); lipid routes refuse it")

# 3. Every route against the independent computation.
d <- s$data
conditions <- api_behaviour_condition_order(d$samples$condition)
patients <- unique(d$draws$patient)
exported <- unique(d$samples$draw_id)
some_samples <- d$samples$sample_id[c(1L, 2L, which(d$samples$cells > 400L), which(d$samples$cells < 30L)[1:2],
  match(unique(d$cells$sample_id[is.na(d$cells$x)]), d$samples$sample_id))]
some <- d$samples[d$samples$sample_id %in% some_samples, , drop = FALSE]
requests <- c(list(list(route = "summary"), list(route = "quality")),
  lapply(exported, function(x) list(route = "mix", level = "sample", drawId = x)),
  lapply(exported[1:8], function(x) list(route = "mix", level = "sample", drawId = x, condition = "TL0259")),
  lapply(conditions, function(c) list(route = "mix", level = "group", condition = c)),
  unlist(lapply(patients, function(p) lapply(conditions, function(c) list(route = "mix", level = "visit", patient = p, condition = c))), recursive = FALSE),
  unlist(lapply(api_behaviour_states, function(b) unlist(lapply(conditions, function(c) lapply(c("group", "visit"), function(l)
    list(route = "points", behaviour = b, condition = c, level = l))), recursive = FALSE)), recursive = FALSE),
  unlist(lapply(api_behaviour_states, function(b) lapply(list(c("Control", "TL0259"), c("Control", "LTB4+fMLP"), c("TL0259", "LTB4+fMLP")),
    function(ab) list(route = "pairs", behaviour = b, mode = "condition", a = ab[[1L]], b = ab[[2L]]))), recursive = FALSE),
  unlist(lapply(api_behaviour_states, function(b) unlist(lapply(c("Control", "TL0259"), function(c) lapply(list(c(0L, 2L), c(0L, 5L), c(2L, 5L)),
    function(ab) list(route = "pairs", behaviour = b, mode = "visit", condition = c, a = ab[[1L]], b = ab[[2L]]))), recursive = FALSE)), recursive = FALSE),
  lapply(d$draws$draw_id[d$draws$status == "exported"], function(x) list(route = "transitions", drawId = x, condition = "TL0259")),
  unlist(lapply(patients, function(p) lapply(conditions, function(c) list(route = "transitions", patient = p, condition = c))), recursive = FALSE),
  lapply(conditions, function(c) list(route = "transitions", level = "group", condition = c)),
  lapply(seq_len(nrow(some)), function(i) list(route = "cells", drawId = some$draw_id[[i]], condition = some$condition[[i]])),
  unlist(lapply(seq_len(nrow(some)), function(i) lapply(c("TraveledDistance", "MeanVolume", "StdMinAxis", "AngleOfDirection_Std", "MeanAR3"),
    function(m) list(route = "measures", drawId = some$draw_id[[i]], condition = some$condition[[i]], measure = m))), recursive = FALSE),
  list(list(route = "points", behaviour = "B1", condition = "Zz", level = "group")))
route_of <- list(summary = function(s, q) api_behaviour_summary(s), quality = function(s, q) api_behaviour_quality(s),
  mix = api_behaviour_mix, points = api_behaviour_points, pairs = api_behaviour_pairs, transitions = api_behaviour_transitions,
  cells = api_behaviour_cells, measures = api_behaviour_measures_route)
ask <- function(s, q) {
  res <- res_new()
  body <- q[setdiff(names(q), "route")]
  out <- api_behaviour_answer(res, route_of[[q$route]](api_behaviour_session_get(s$sessionId), body))
  if (res$status == 422L) list(refused = out$reason) else json(out)
}
request_file <- tempfile(fileext = ".json"); writeLines(jsonlite::toJSON(requests, auto_unbox = TRUE), request_file)
expected <- jsonlite::fromJSON(paste(system2(python, c("-I", "tests/dual-ui/behaviour_reference.py", fixture, request_file),
  stdout = TRUE), collapse = ""), simplifyVector = FALSE)
stopifnot(length(expected) == length(requests))
# Python's answer is the reference: every key it gives must be in R's answer with the same value (numbers to 4 decimals).
same <- function(r, p, where) {
  if (is.null(p)) { if (!is.null(r)) stop(where, ": expected null"); return(invisible()) }
  if (is.list(p)) {
    if (!is.list(r) || length(r) < length(p) || (is.null(names(p)) && length(r) != length(p))) stop(where, ": shape differs")
    for (k in if (is.null(names(p))) seq_along(p) else names(p)) same(r[[k]], p[[k]], paste0(where, "/", k))
    return(invisible())
  }
  if (is.numeric(p)) { if (!is.numeric(r) || round(r, 4) != round(p, 4)) stop(where, ": ", r, " != ", p); return(invisible()) }
  if (!identical(r, p)) stop(where, ": values differ")
}
answers <- lapply(requests, ask, s = s)
for (i in seq_along(requests)) same(answers[[i]], expected[[i]], paste0("request ", i, " (", requests[[i]]$route, ")"))
# Not vacuous: the requests reach every route, refusals and non-trivial statistics.
counted <- table(vapply(requests, `[[`, character(1), "route"))
stopifnot(all(names(route_of) %in% names(counted)), sum(vapply(answers, function(a) !is.null(a$refused), logical(1))) >= 2L,
  any(vapply(answers, function(a) any(vapply(a$summaries %||% list(), function(x) x$n >= 3L, logical(1))), logical(1))),
  any(vapply(answers, function(a) any(vapply(a$items %||% list(), function(x) identical(x$status, "missing"), logical(1))), logical(1))))
pass(sprintf("%d requests over the eight routes equal the independent Python computation to 4 decimals", length(requests)))

# The interface's shapes, and statistics that are median and range only.
summary <- answers[[1L]]
stopifnot(all(c("datasetKind", "draws", "samples", "subjects", "cells", "conditions", "groups", "days", "minCells",
    "backgroundStatus", "windowFrames", "smoothing", "measureUnits", "missingMeasures") %in% names(summary)),
  identical(summary$datasetKind, "behaviour"), identical(summary$days[[1L]], list(label = "D0", day = 0L)),
  all(c("cellsPerSample", "positionsAgree", "minutes") %in% names(answers[[2L]])))
flat <- unlist(lapply(answers, function(a) names(unlist(a))))
stopifnot(!any(grepl("p_?value|pvalue|pValue|test|statistic", flat, ignore.case = TRUE)))
group_points <- ask(s, list(route = "points", behaviour = "B2", condition = "Control", level = "group"))
stopifnot(!"Diagnosis pending" %in% vapply(group_points$summaries, `[[`, character(1), "key"),
  "Diagnosis pending" %in% vapply(group_points$points, `[[`, character(1), "group"),
  # Low samples are points, marked, inside the summaries' n (never dropped).
  any(vapply(answers, function(a) any(vapply(a$points %||% list(), function(p) isTRUE(p$low), logical(1))), logical(1))),
  anyDuplicated(vapply(group_points$points, `[[`, character(1), "patient")) == 0L)
visit_points <- ask(s, list(route = "points", behaviour = "B2", condition = "Control", level = "visit"))
stopifnot(any(vapply(visit_points$points, function(p) is.null(p$day), logical(1))),
  all(grepl("^D[0-9]+$", vapply(visit_points$summaries, `[[`, character(1), "key"))))
pass("the answers have the interface's shapes; one point per patient between groups, pending out of the summaries, undated draws off the day axis, no p-value or test")

# The interface amendments after P5a, after the P5a review and the correction after P4, each reached by the fixture
# (the values themselves are checked against Python above; these make sure the comparison is not vacuous).
kind_of <- function(route, ...) { f <- list(...); Filter(function(i) identical(requests[[i]]$route, route) &&
  all(vapply(names(f), function(k) identical(requests[[i]][[k]], f[[k]]), logical(1))), seq_along(requests)) }
too_small <- "A group has fewer than 3 people: shown, but too small to test."
# Group mix: mean of subject shares, counts null, n subjects, the Diagnosis pending row kept with its n.
group_mix <- unlist(lapply(kind_of("mix", level = "group"), function(i) answers[[i]]$rows), recursive = FALSE)
stopifnot(length(group_mix) > 0L, all(vapply(group_mix, function(r) is.null(r$counts) && "counts" %in% names(r) &&
    length(r$shares) == 5L && abs(sum(unlist(r$shares)) - 1) < 1e-9 && r$n >= 1L, logical(1))),
  "Diagnosis pending" %in% vapply(group_mix, `[[`, character(1), "key"),
  # Not the pooled share: in some group with 2 or more subjects the mean of shares differs from counts / cells.
  any(vapply(kind_of("mix", level = "group"), function(i) {
    q <- requests[[i]]; first <- api_behaviour_first_draws(d$samples, q$condition)
    chosen <- d$samples[d$samples$draw_id %in% first$draw_id & d$samples$condition == q$condition, ]
    any(vapply(answers[[i]]$rows, function(r) { rows <- chosen[chosen$group == r$key, ]
      nrow(rows) >= 2L && abs(r$shares[[1L]] - sum(rows$B1) / sum(rows$cells)) > 1e-4 }, logical(1)))
  }, logical(1))))
# Visit mix: one row per numbered day, every status reached, reasons from the Draws sheet, nulls unless exported.
visit_mix <- unlist(lapply(kind_of("mix", level = "visit"), function(i) answers[[i]]$rows), recursive = FALSE)
statuses <- vapply(visit_mix, `[[`, character(1), "status")
stopifnot(all(c("exported", "withheld", "nothing", "absent") %in% statuses),
  all(vapply(visit_mix, function(r) grepl("^D[0-9]+$", r$key) && identical(r$key, r$label) &&
    identical(r$status == "exported", !is.null(r$counts)) && identical(r$status == "exported", !is.null(r$cells)), logical(1))),
  any(vapply(visit_mix, function(r) r$status == "absent" && "condition_pending" %in% unlist(r$reasons), logical(1))),
  any(vapply(visit_mix, function(r) r$status == "withheld" && identical(unlist(r$reasons), "samples_differ"), logical(1))))
# Pairs: both ends' cells and low marks; the overall summary leaves Diagnosis pending out.
pair_answers <- lapply(kind_of("pairs"), function(i) answers[[i]])
all_pairs <- unlist(lapply(pair_answers, `[[`, "pairs"), recursive = FALSE)
stopifnot(all(vapply(all_pairs, function(x) all(c("cellsA", "cellsB", "lowA", "lowB") %in% names(x)), logical(1))),
  any(vapply(all_pairs, function(x) isTRUE(x$lowA) || isTRUE(x$lowB), logical(1))),
  any(vapply(pair_answers, function(a) { pending <- sum(vapply(a$pairs, function(x) x$group == "Diagnosis pending", logical(1)))
    pending > 0L && a$summary$n == length(a$pairs) - pending }, logical(1))))
# Transitions between groups: a cell from 2 or more patients, pending out, notes below 3.
group_transitions <- unlist(lapply(kind_of("transitions", level = "group"), function(i) answers[[i]]$groups), recursive = FALSE)
cell_n <- unlist(lapply(group_transitions, function(g) lapply(unlist(g$cells, recursive = FALSE), function(x) x$n %||% 0L)))
stopifnot(length(group_transitions) > 0L, any(cell_n >= 2L), !"Diagnosis pending" %in% vapply(group_transitions, `[[`, character(1), "key"),
  all(vapply(group_transitions, function(g) identical(g$note, if (g$n < 3L) too_small else NULL), logical(1))))
# The fixture never has missing transitions on a first draw: a variant of the session data marks the Control samples of
# two Septic shock first draws missing (as the reader would read them), and Python reads the same ids as missing.
first <- api_behaviour_first_draws(d$samples, "Control")
septic <- d$samples[d$samples$draw_id %in% first$draw_id & d$samples$condition == "Control" & d$samples$group == "Septic shock", ]
gone <- septic$sample_id[1:2]
variant <- d
variant$samples$transitions_status[variant$samples$sample_id %in% gone] <- "missing"
variant$transitions[gone] <- NULL
variant_request <- list(route = "transitions", level = "group", condition = "Control", missingTransitions = I(gone))
variant_file <- tempfile(fileext = ".json"); writeLines(jsonlite::toJSON(list(variant_request), auto_unbox = TRUE), variant_file)
variant_expected <- jsonlite::fromJSON(paste(system2(python, c("-I", "tests/dual-ui/behaviour_reference.py", fixture, variant_file),
  stdout = TRUE), collapse = ""), simplifyVector = FALSE)[[1L]]
variant_answer <- json(api_behaviour_transitions(list(data = variant), list(level = "group", condition = "Control")))
same(variant_answer, variant_expected, "transitions variant")
shock <- Filter(function(g) identical(g$key, "Septic shock"), variant_answer$groups)[[1L]]
before_shock <- Filter(function(g) identical(g$key, "Septic shock"), answers[[kind_of("transitions", level = "group", condition = "Control")[[1L]]]]$groups)[[1L]]
stopifnot(shock$missing == 2L, before_shock$missing == 0L, shock$n == before_shock$n - 2L,
  identical(shock$note, if (shock$n < 3L) too_small else NULL))
# Notes: the Atlas sentence wherever a summary covers fewer than 3 subjects, null from 3 on; none on cell measures.
notes <- unlist(lapply(answers, function(a) c(lapply(a$summaries %||% list(), function(x) list(n = x$n, note = x$note)),
  if (!is.null(a$summary)) list(list(n = a$summary$n, note = a$summary$note)))), recursive = FALSE)
stopifnot(any(vapply(notes, function(x) x$n < 3L, logical(1))), any(vapply(notes, function(x) x$n >= 3L, logical(1))),
  all(vapply(notes, function(x) identical(x$note, if (x$n < 3L) too_small else NULL), logical(1))),
  all(vapply(kind_of("measures"), function(i) !any(vapply(answers[[i]]$byBehaviour, function(b) "note" %in% names(b), logical(1))), logical(1))))
# Quality: positionsAgree empty with its note.
stopifnot(identical(answers[[2L]]$positionsAgree, list()),
  identical(answers[[2L]]$positionsAgreeNote, "Not available: positions are pooled in the dataset."))
pass("group mix is the mean of subject shares with pending apart; visit mix covers every status; pairs carry both ends; group transitions count missing apart; notes are the Atlas sentence")

# 4. The behaviour checkpoint: save, list, reopen (the same answers), save again (the same bytes), delete.
canvas <- list(version = "1", libraryHidden = FALSE, nodes = list(list(id = "behaviour-mix-1", kind = "behaviour-mix",
  inputs = list(level = "group", condition = "Control"))))
nexo <- list(version = 1, nodes = list(`behaviour-mix-1` = list(style = list(palette = "atlas"))))
s$settings <- list(reference = "Control")
record <- api_checkpoint_save(s, "behaviour-1", list(token = "behaviour-1", state = canvas), nexo)
zip_path <- api_store()$load(api_workspace(), record$id)
stopifnot(identical(sort(zip::zip_list(zip_path)$filename), sort(c("behaviour-session.json", "behaviour-canvas-v1.json", "nexo-canvas-v1.json"))),
  record$id %in% vapply(api_checkpoint_list(), `[[`, character(1), "id"), identical(s$sha256, record$sha256), !isTRUE(s$dirty))
saved <- jsonlite::fromJSON(paste(readLines(unz(zip_path, "behaviour-session.json"), warn = FALSE), collapse = ""), simplifyVector = FALSE)
stopifnot(identical(saved$datasetKind, "behaviour"), identical(saved$dataset$sha256, opened$dataset$sha256),
  identical(saved$dataset$datasetId, opened$dataset$sha256), identical(saved$settings, list(reference = "Control")),
  is.null(saved$dataset$adminDatasetId))
before_answers <- answers
api_session_close(s)
# The process forgets the workbook: the reopen reads it from the store's datasets project, by its sha256.
for (key in ls(api_behaviour_workbooks)) { unlink(api_behaviour_workbooks[[key]]); rm(list = key, envir = api_behaviour_workbooks) }
res <- res_new()
r <- api_checkpoint_session(record$id)
stopifnot(identical(r$datasetKind, "behaviour"), !identical(r$sessionId, s$sessionId), isTRUE(r$restored),
  identical(json(r$canvas), json(canvas)), identical(json(r$nexo), json(nexo)), identical(r$settings, list(reference = "Control")))
after_answers <- lapply(requests, ask, s = r)
stopifnot(identical(after_answers, before_answers))
response <- api_behaviour_session_response(r)
stopifnot(identical(response$datasetKind, "behaviour"), identical(response$checkpointSha256, record$sha256))
again <- api_checkpoint_save(r, "behaviour-1", list(token = "behaviour-2", state = r$canvas), r$nexo)
stopifnot(identical(again$sha256, record$sha256))
pass("a behaviour checkpoint saves its three members, lists, reopens from the store with every answer unchanged and saves to the same bytes")
# The envelope check: a broken or foreign member is refused at reopen and at upload; a valid one uploads.
broken <- function(edit) {
  dir <- tempfile(); dir.create(dir); zip::unzip(zip_path, exdir = dir); edit(dir)
  out <- tempfile(fileext = ".zip"); zip::zip(out, files = list.files(dir), root = dir); out
}
upload <- function(path) { req <- new.env(); req$body <- list(list(name = "file", filename = "behaviour.zip",
  value = readBin(path, "raw", file.info(path)$size))); tryCatch(api_checkpoint_upload(req), api_unprocessable = function(e) "refused") }
bad_cases <- list(
  function(dir) writeLines("{not json", file.path(dir, "behaviour-session.json")),
  function(dir) writeLines('{"format":"nexo-behaviour-session","version":1,"datasetKind":"lipidomics","dataset":{}}', file.path(dir, "behaviour-session.json")),
  function(dir) writeLines("x", file.path(dir, "state.json")),
  function(dir) writeLines('{"version":"2","nodes":[]}', file.path(dir, "behaviour-canvas-v1.json")))
for (edit in bad_cases) stopifnot(identical(upload(broken(edit)), "refused"),
  inherits(tryCatch(api_behaviour_checkpoint_read(broken(edit)), error = identity), "api_unprocessable"))
uploaded <- upload(zip_path)
stopifnot(identical(uploaded$sha256, record$sha256))
pass("the R envelope check refuses a broken session record, another kind, a foreign member and a bad canvas; a valid checkpoint uploads")
api_checkpoint_delete(record$id)
stopifnot(!record$id %in% vapply(api_checkpoint_list(), `[[`, character(1), "id"))
api_session_close(r)
pass("a behaviour checkpoint deletes through the store")

# 5. A behaviour Admin row (a behaviour lookup registered as phase P3 will; a fake Admin): the open route reads the
#    workbook after the sha256 check, opens a behaviour session that records the Admin dataset as its source, and a
#    checkpoint of it reopens through the Admin's behaviour reader, refusing other bytes.
admin_id <- "12345678-1234-4234-8234-123456789abc"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid", LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon",
  LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-token")
lipid_lookups <- api_dataset_lookups
api_dataset_lookups <- c(lipid_lookups, list(behaviour = c(reader = "nexo_behaviour_dataset", caller = "nexo_behaviour_dataset_for_caller",
  reopen = "nexo_behaviour_dataset_reopen", list = "nexo_behaviour_datasets_for_caller")))
served <- behaviour_bytes; urls <- character()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  urls <<- c(urls, url)
  lookup <- sub(".*/rest/v1/rpc/", "", url)
  if (grepl("/rest/v1/rpc/", url, fixed = TRUE)) {
    rows <- if (grepl("behaviour", lookup)) list(c(list(dataset_id = admin_id, order_code = "STD900", version = 1L,
      storage_path = "behaviour/STD900/v1.xlsx", sha256 = digest::digest(served, algo = "sha256", serialize = FALSE),
      client_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), if (grepl("for_caller$", lookup))
      list(caller = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", caller_view = "staff", members_prepare = FALSE))) else list()
    return(list(status = 200L, body = charToRaw(jsonlite::toJSON(rows, auto_unbox = TRUE))))
  }
  list(status = 200L, body = served)
})
person <- function(body) { req <- new.env(); req$HTTP_CONTENT_TYPE <- "application/json"; req$HTTP_X_NEXO_ADMIN_TOKEN <- "synthetic-person"; req$body <- body; req }
res <- res_new()
via_admin <- api_dataset_route(person(list(adminDatasetId = admin_id)), res)
a <- api_sessions[[via_admin$sessionId]]
stopifnot(res$status == 200L, identical(via_admin$datasetKind, "behaviour"), identical(a$dataset$adminDatasetId, admin_id),
  identical(a$dataset$datasetKind, "behaviour"), identical(a$dataset$openedBy$view, "staff"),
  identical(api_checkpoint_source_id(a), admin_id), identical(json(api_behaviour_summary(a)), before_answers[[1L]]))
# In a shared project (the collaboration sidecar), refused before the download as phase 1 did.
urls <- character(); res <- res_new()
shared <- api_dataset_route(person(list(adminDatasetId = admin_id, collab = list(workspace = "nexo-pilot", project = "p1"))), res)
stopifnot(res$status == 422L, identical(shared$reason, "kind_not_supported"), !any(grepl("/storage/", urls)))
record <- api_checkpoint_save(a, "behaviour-admin", list(token = "behaviour-admin", state = canvas), nexo)
stopifnot(identical(Filter(function(x) identical(x$id, record$id), api_store()$list(api_workspace()))[[1L]]$source_dataset_id, admin_id))
api_session_close(a)
for (key in ls(api_behaviour_workbooks)) { unlink(api_behaviour_workbooks[[key]]); rm(list = key, envir = api_behaviour_workbooks) }
urls <- character()
b <- api_checkpoint_session(record$id)
stopifnot(identical(b$datasetKind, "behaviour"), any(grepl("/rpc/nexo_behaviour_dataset$", urls)),
  identical(lapply(requests, ask, s = b), before_answers))
api_session_close(b)
# The Admin now serves other bytes for that row: the checkpoint's dataset cannot be read as saved (409), never another one.
for (key in ls(api_behaviour_workbooks)) { unlink(api_behaviour_workbooks[[key]]); rm(list = key, envir = api_behaviour_workbooks) }
served <- readBin(lipid, "raw", file.info(lipid)$size)
changed <- tryCatch(api_checkpoint_session(record$id), api_conflict = function(e) "conflict")
stopifnot(identical(changed, "conflict"))
served <- behaviour_bytes
api_dataset_lookups <- lipid_lookups
options(lipidomic.admin.http_fetcher = NULL)
pass("a behaviour Admin row opens a behaviour session (source recorded), refuses a shared project before the download, and its checkpoint reopens through the Admin's behaviour reader, never other bytes")

# 6. The lipid dataset after all of it, in the same process: the same prepared data, Team's members, Team's reopen.
after <- lipid_round("lipid-after")
stopifnot(identical(after$data, before$data), identical(after$again, before$again), identical(after$receipt, before$receipt),
  identical(after$members, before$members), identical(after$kind, "legacy"), is.null(after$datasetKind))
pass("a lipid dataset still opens, saves and reopens exactly as before, in the same process")

stopifnot(checks == 10L)
cat("PASS all", checks, "behaviour session checks\n")
