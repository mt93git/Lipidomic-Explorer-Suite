# The behaviour session of the Nexo API (frontends/nexo-api/behaviour.R; docs/integration/nexo-behaviour/CONTEXT.md,
# "P4/P5 interface"; statistics of docs/integration/behaviour-dataset.md section 11), in one process with Team, through
# plumber's router as run.R builds it:
#   1. a lipid dataset opens, saves and reopens (the baseline);
#   2. a behaviour workbook opens through the staff upload route and through a behaviour Admin row (a synthetic behaviour
#      lookup registered as phase P3 will, a fake Admin), never through Team, and never in a shared project; every lipid
#      route refuses it with 422 before touching Team or shared state;
#   3. every route's answer, over HTTP, equals an independent computation (tests/dual-ui/behaviour_reference.py: Python's
#      standard library, its own xlsx parser) key for key (a missing key is never a null) and number for number to 4
#      decimals, and no answer carries a p-value or a test;
#   4. the behaviour checkpoint saves, lists, reopens (from the store or the Admin, the same answers) and deletes through
#      the store and workspace rules; its envelope check refuses a broken one;
#   5. the P4 review fixes: saves never change the live session unless stored, the envelope keeps typed fields only, the
#      2 MiB limit is the stored bytes, untrusted text is parsed only as JSON, uploads never share a session across names,
#      capacity never evicts a dirty session, counts never narrow to 32 bits;
#   6. the lipid dataset still opens, saves and reopens exactly as in 1, in the same process.
# Synthetic data only. A missing dependency (python3 and the Team port included) is a failure, never a pass; plumber and
# callr skip (decision G6.8).
# Decision G6.8: the optional packages (plumber for the router, callr for the background reader) skip the test when absent
# (tests/dual-ui/test_api_dependency_guards.R); the others are dependencies of the API itself.
if (!requireNamespace("plumber", quietly = TRUE)) { cat("SKIP plumber is not installed\n"); quit(status = 0) }
if (!requireNamespace("callr", quietly = TRUE)) { cat("SKIP callr is not installed\n"); quit(status = 0) }
for (pkg in c("jsonlite", "digest", "xml2", "zip", "readxl", "openxlsx", "promises", "later"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
python <- Sys.which("python3")
if (!nzchar(python)) stop("Missing test dependency: python3 (the independent computation)")
checks <- 0L
pass <- function(text) { checks <<- checks + 1L; cat("PASS ", text, "\n", sep = "") }
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1",
  LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV", "LIPIDOMIC_ADMIN_REQUIRE_USER",
  "LIPIDOMIC_API_CHECKPOINT_DIR", "LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS", "LIPIDOMIC_API_RSS_SOFT_MB", "LIPIDOMIC_API_RSS_HARD_MB"))
store_dir <- tempfile("behaviour-store-"); dir.create(store_dir)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store_dir)
suppressPackageStartupMessages(source("R/global.R"))
# The Team port is a dependency of this test: without it the test fails here (never a skip that exits before the checks).
source("frontends/nexo-api/requirements.R")
missing_team <- api_missing_team_symbols()
if (length(missing_team)) stop("Missing test dependency: the production Team port (", paste(missing_team, collapse = ", "), ")")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
# Decision G8.2: over HTTP a behaviour workbook is a behaviour session only while the behaviour lookups are registered.
api_dataset_lookups <- api_dataset_lookups_registry(behaviour = TRUE)
api_run_dir <- normalizePath("frontends/nexo-api"); root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
# After the router (its service.R defines the real one): a shared-project open as the collaboration sidecar's would be.
api_collab_open <- function(req, collab) if (is.null(collab)) NULL else list(service = TRUE, workspaces = collab$workspace)
fixture <- "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx"
lipid <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
behaviour_bytes <- readBin(fixture, "raw", file.info(fixture)$size)
lipid_settings <- list(samples = c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3"),
  minDetectionPct = 50, detectionScope = "global", dropNonDetected = TRUE, normalizationMethod = "median",
  useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)
json <- function(x) jsonlite::parse_json(as.character(jsonlite::toJSON(x, auto_unbox = TRUE, null = "null", na = "null", digits = NA)))
res_new <- function() { res <- new.env(); res$status <- 200L; res }
multipart <- function(path, name) {
  req <- new.env(); req$HTTP_CONTENT_TYPE <- "multipart/form-data; boundary=x"
  req$body <- list(list(name = "file", filename = name, value = readBin(path, "raw", file.info(path)$size))); req
}
empty <- structure(list(), names = character())
# One HTTP request through the router: a JSON body, or a multipart form (file = path, name = its filename, other fields).
http <- function(method, route_path, body = NULL, headers = list(), form = NULL, wait = TRUE, text = NULL) {
  req <- new.env(); payload <- raw()
  req$REQUEST_METHOD <- method; req$PATH_INFO <- route_path; req$QUERY_STRING <- ""
  if (!is.null(body)) {
    req$HTTP_CONTENT_TYPE <- "application/json"
    payload <- charToRaw(enc2utf8(as.character(jsonlite::toJSON(body, auto_unbox = TRUE, null = "null", digits = NA))))
  }
  if (!is.null(form)) {
    boundary <- "behaviour-session-test-boundary"
    part <- function(head, value) c(charToRaw(paste0("--", boundary, "\r\n", head, "\r\n\r\n")), value, charToRaw("\r\n"))
    payload <- part(paste0('Content-Disposition: form-data; name="file"; filename="', form$name,
      '"\r\nContent-Type: application/octet-stream'), readBin(form$file, "raw", file.info(form$file)$size))
    for (key in setdiff(names(form), c("file", "name")))
      payload <- c(payload, part(paste0('Content-Disposition: form-data; name="', key, '"'), charToRaw(form[[key]])))
    payload <- c(payload, charToRaw(paste0("--", boundary, "--\r\n")))
    req$HTTP_CONTENT_TYPE <- paste0("multipart/form-data; boundary=", boundary)
  }
  for (h in names(headers)) assign(h, headers[[h]], envir = req)
  req$rook.input <- list(read = function(l = -1L) payload, rewind = function() invisible(0L))
  if (!is.null(text)) { req$HTTP_CONTENT_TYPE <- "application/json"; payload <- charToRaw(text) }
  out <- router$call(req)
  if (!wait) return(out)
  out <- settle(out)
  list(status = as.integer(out$status), body = if (is.raw(out$body)) out$body else
    tryCatch(jsonlite::parse_json(as.character(out$body)), error = function(e) NULL))
}
# A route that opens a workbook or first loads its cells answers through a promise (behaviour_job.R): run the event loop
# until it settles.
settle <- function(out) {
  if (!promises::is.promise(out)) return(out)
  done <- FALSE; value <- NULL
  promises::then(out, function(v) { value <<- v; done <<- TRUE }, function(e) { value <<- e; done <<- TRUE })
  while (!done) later::run_now(0.05)
  setwd(root)   # plumber serves from the plumber.R folder; the test's paths are relative to the repository
  value
}
session_path <- function(s, tail = "") paste0("/api/v1/sessions/", s$sessionId, tail)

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
upload_http <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour.xlsx"))
opened <- upload_http$body
s <- api_sessions[[opened$sessionId]]
stopifnot(upload_http$status == 200L, identical(opened$datasetKind, "behaviour"), identical(s$datasetKind, "behaviour"),
  identical(s$kind, "legacy"), is.null(s$mock), is.null(s$shared), identical(opened$dataset$sha256, digest::digest(behaviour_bytes, algo = "sha256", serialize = FALSE)),
  identical(opened$dataset$datasetId, opened$dataset$sha256), identical(opened$summary$samples, 84L),
  identical(opened$canvas$version, "1"), is.null(opened$nexo), "nexo" %in% names(opened))
# Kept in the store's datasets project, so a checkpoint can reopen it after this process forgets it.
stopifnot(opened$dataset$sha256 %in% vapply(api_store()$list(api_dataset_project()), `[[`, character(1), "id"))
# The same workbook again, under the same name, reuses the clean session; the lipid routes answer 422 instead of reaching for Team.
stopifnot(identical(http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour.xlsx"))$body$sessionId, s$sessionId))
refused <- tryCatch(api_design_state(s), api_unprocessable = function(e) conditionMessage(e))
stopifnot(identical(refused, "This route is not available for a behaviour dataset."),
  inherits(tryCatch(api_inputs(s, x = 1), error = identity), "api_unprocessable"),
  identical(api_canvas_current(s), s$canvas))
# A lipid session on a behaviour route: 422 not_behaviour.
other <- api_dataset_session(lipid, lipid_settings)
wrong <- http("GET", session_path(other, "/behaviour/summary"))
stopifnot(wrong$status == 422L, identical(wrong$body$reason, "not_behaviour"))
api_session_close(other)
pass("a staff upload opens a behaviour session (no Team, kind legacy, datasetKind behaviour, kept in the store); lipid helpers refuse it")

# P4SOL-12 / P4ASTRA-15: every lipid route of plumber.R, on a behaviour session, answers 422 at its entry: Team, R's random
# state, the card registry, the engine revision and the dirty flag stay untouched.
set.seed(20261208); seed_before <- .Random.seed
revision_before <- s$engineRevision; cards_before <- ls(s$cards)
lipid_routes <- list(c("GET", "/join"), c("POST", "/design"), c("GET", "/followup"), c("POST", "/followup/change"),
  c("POST", "/followup/trajectories"), c("GET", "/analysis"), c("PATCH", "/analysis"), c("GET", "/palette"),
  c("GET", "/palette/export"), c("PATCH", "/palette"), c("GET", "/cohort"), c("PUT", "/cohort"), c("POST", "/cards"),
  c("GET", "/cards/tcinstance_x1/schema"), c("PATCH", "/cards/tcinstance_x1"), c("POST", "/cards/tcinstance_x1/replay"),
  c("POST", "/cards/tcinstance_x1/events"), c("DELETE", "/cards/tcinstance_x1"), c("POST", "/cards/tcinstance_x1/render"),
  c("POST", "/plots/results_dashboard/violinPlot"), c("POST", "/export"), c("GET", "/cards/tcinstance_x1/data.csv"),
  c("GET", "/cards/tcinstance_x1/downloads"), c("POST", "/cards/tcinstance_x1/uploads/layout"),
  c("GET", "/cards/tcinstance_x1/downloads/plot"), c("POST", "/cards/tcinstance_x1/statistics/violin"),
  c("GET", "/statistics/violin/policy"), c("GET", "/cards/tcinstance_x1/pca-score"), c("GET", "/cards/tcinstance_x1/report-heatmap"),
  c("POST", "/cards/tcinstance_x1/group-comparison/confirm"), c("GET", "/cards/tcinstance_x1/group-comparison"),
  c("GET", "/diagnostics/options"), c("POST", "/diagnostics/landscape"), c("GET", "/quality"))
lipid_bodies <- list(`/design` = list(unit = "patient", type = "independent", confirm = TRUE),
  `/cards` = list(source = "results_dashboard-plot_violin"),   # P4R2SOL-15: a source the card route accepts `/cohort` = list(lipids = I(character())),
  `/cards/tcinstance_x1/statistics/violin` = list(mode = "run", settings = empty))
for (r in lipid_routes) {
  body <- if (r[[1L]] %in% c("POST", "PATCH", "PUT")) lipid_bodies[[r[[2L]]]] %||% empty else NULL
  answer <- http(r[[1L]], session_path(s, r[[2L]]), body)
  if (answer$status != 422L) stop(r[[1L]], " ", r[[2L]], ": status ", answer$status, " (expected 422)")
  if (!identical(answer$body$message, "This route is not available for a behaviour dataset.")) stop(r[[2L]], ": another refusal")
}
stopifnot(identical(.Random.seed, seed_before), !isTRUE(s$dirty), identical(s$engineRevision, revision_before),
  identical(ls(s$cards), cards_before), is.null(s$mock), is.null(s$bus), identical(s$sessionId, opened$sessionId),
  exists(s$sessionId, api_sessions, inherits = FALSE))
pass(sprintf("all %d lipid routes refuse a behaviour session with 422 at their entry: random state, cards, revision and dirty flag untouched", length(lipid_routes)))

# 3. Every route against the independent computation.
d <- s$data
conditions <- api_behaviour_condition_order(d$samples$condition)
patients <- unique(d$draws$patient)
exported <- unique(d$samples$draw_id)
some_samples <- d$samples$sample_id[c(1L, 2L, which(d$samples$cells > 400L), which(d$samples$cells < 30L)[1:2],
  which(vapply(d$samples$sample_id, function(id) anyNA(api_behaviour_cells_of(d, id)$x), logical(1))))]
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
routes <- c("summary", "quality", "mix", "points", "pairs", "transitions", "cells", "measures")
# Each request over HTTP, as Nexo sends it: GET for summary and quality, a JSON body for the others.
ask <- function(s, q) {
  body <- q[setdiff(names(q), "route")]
  out <- if (q$route %in% c("summary", "quality")) http("GET", session_path(s, paste0("/behaviour/", q$route))) else
    http("POST", session_path(s, paste0("/behaviour/", q$route)), if (length(body)) body else empty)
  if (out$status == 422L) return(list(refused = out$body$reason))
  if (out$status != 200L) stop(q$route, ": status ", out$status)
  out$body
}
request_file <- tempfile(fileext = ".json"); writeLines(jsonlite::toJSON(requests, auto_unbox = TRUE), request_file)
expected <- jsonlite::fromJSON(paste(system2(python, c("-I", "tests/dual-ui/behaviour_reference.py", fixture, request_file),
  stdout = TRUE), collapse = ""), simplifyVector = FALSE)
stopifnot(length(expected) == length(requests))
# Python's answer is the reference, both ways: an object has exactly Python's keys (a key missing on either side fails,
# a missing key is never read as null), an array the same length, numbers equal to 4 decimals, the rest identical.
same <- function(r, p, where) {
  if (is.null(p)) { if (!is.null(r)) stop(where, ": expected null"); return(invisible()) }
  if (is.list(p)) {
    if (!is.list(r)) stop(where, ": shape differs")
    if (!is.null(names(p))) {
      if (is.null(names(r)) || anyDuplicated(names(r)) || !setequal(names(r), names(p)))
        stop(where, ": keys differ: ", paste(union(setdiff(names(r), names(p)), setdiff(names(p), names(r))), collapse = ", "))
      for (k in names(p)) same(r[[k]], p[[k]], paste0(where, "/", k))
    } else {
      if (!is.null(names(r)) || length(r) != length(p)) stop(where, ": shape differs")
      for (k in seq_along(p)) same(r[[k]], p[[k]], paste0(where, "/", k))
    }
    return(invisible())
  }
  if (is.numeric(p)) { if (!is.numeric(r) || length(r) != 1L || round(r, 4) != round(p, 4)) stop(where, ": ", r, " != ", p); return(invisible()) }
  if (!identical(r, p)) stop(where, ": values differ")
}
# The comparator itself: a missing key fails, also where Python expects null.
stopifnot(inherits(tryCatch(same(list(a = 1), list(a = 1, b = NULL), "probe"), error = identity), "error"),
  inherits(tryCatch(same(list(a = 1, b = 2), list(a = 1), "probe"), error = identity), "error"),
  is.null(same(list(a = 1, b = NULL), list(a = 1, b = NULL), "probe")))
answers <- lapply(requests, ask, s = s)
for (i in seq_along(requests)) same(answers[[i]], expected[[i]], paste0("request ", i, " (", requests[[i]]$route, ")"))
# Not vacuous: the requests reach every route, refusals and non-trivial statistics.
counted <- table(vapply(requests, `[[`, character(1), "route"))
stopifnot(all(routes %in% names(counted)), sum(vapply(answers, function(a) !is.null(a$refused), logical(1))) >= 2L,
  any(vapply(answers, function(a) any(vapply(a$summaries %||% list(), function(x) x$n >= 3L, logical(1))), logical(1))),
  any(vapply(answers, function(a) any(vapply(a$items %||% list(), function(x) identical(x$status, "missing"), logical(1))), logical(1))))
pass(sprintf("%d HTTP requests over the eight routes equal the independent Python computation, key for key, to 4 decimals", length(requests)))

# The interface's shapes, and statistics that are median and range only.
summary <- answers[[1L]]
stopifnot(all(c("datasetKind", "draws", "samples", "subjects", "cells", "conditions", "groups", "days", "minCells",
    "backgroundStatus", "windowFrames", "smoothing", "measureUnits", "missingMeasures") %in% names(summary)),
  identical(summary$datasetKind, "behaviour"), identical(summary$days[[1L]], list(label = "D0", day = 0L)),
  # P4SOL-8: the donor reference and each sample's recording counts.
  identical(summary$referenceGroup, "Healthy donor"),
  all(vapply(summary$sampleList, function(x) all(c("positions", "movies", "drawOrder", "day", "group") %in% names(x)) &&
    x$positions >= 1L && x$movies >= 1L && x$movies <= x$positions, logical(1))),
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
# Saved over HTTP with the settings the save carries (plumber.R POST /sessions/<id>/checkpoints).
saved_http <- http("POST", session_path(s, "/checkpoints"), list(label = "behaviour-1", canvas = list(token = "behaviour-1", state = canvas),
  nexo = nexo, settings = list(reference = "Control")))
record <- saved_http$body
zip_path <- api_store()$load(api_workspace(), record$id)
zip_copy <- tempfile(fileext = ".zip"); stopifnot(file.copy(zip_path, zip_copy))
stopifnot(saved_http$status == 200L, identical(sort(zip::zip_list(zip_path)$filename), sort(c("behaviour-session.json", "behaviour-canvas-v1.json", "nexo-canvas-v1.json"))),
  record$id %in% vapply(http("GET", "/api/v1/checkpoints")$body, `[[`, character(1), "id"), identical(s$sha256, record$sha256), !isTRUE(s$dirty),
  identical(s$settings, list(reference = "Control")))
member_text <- function(path, member) { con <- unz(path, member, open = "rb"); on.exit(close(con)); rawToChar(readBin(con, "raw", 4 * 1024^2)) }
saved <- jsonlite::parse_json(member_text(zip_path, "behaviour-session.json"))
stopifnot(identical(saved$datasetKind, "behaviour"), identical(saved$dataset$sha256, opened$dataset$sha256),
  identical(saved$dataset$datasetId, opened$dataset$sha256), identical(saved$settings, list(reference = "Control")),
  is.null(saved$dataset$adminDatasetId))
before_answers <- answers
stopifnot(http("DELETE", session_path(s))$status == 200L)
# A cold reopen over HTTP: the workbook comes from the store's datasets project, by its sha256 (no process-wide copy).
reopened_http <- http("POST", "/api/v1/sessions", list(checkpointId = record$id))
r <- api_sessions[[reopened_http$body$sessionId]]
stopifnot(reopened_http$status == 200L, identical(reopened_http$body$datasetKind, "behaviour"),
  identical(r$datasetKind, "behaviour"), !identical(r$sessionId, s$sessionId), isTRUE(r$restored),
  identical(json(r$canvas), json(canvas)), identical(json(r$nexo), json(nexo)), identical(r$settings, list(reference = "Control")))
after_answers <- lapply(requests, ask, s = r)
stopifnot(identical(after_answers, before_answers))
stopifnot(identical(reopened_http$body$checkpointSha256, record$sha256))
again <- http("POST", session_path(r, "/checkpoints"), list(label = "behaviour-1", canvas = list(token = "behaviour-2", state = r$canvas), nexo = r$nexo))
stopifnot(again$status == 200L, identical(again$body$sha256, record$sha256))
pass("a behaviour checkpoint saves its three members over HTTP, lists, cold-reopens from the store with every answer unchanged and saves to the same bytes")
# The envelope check: a broken or foreign member is refused at reopen and at upload; a valid one uploads.
broken <- function(edit) {
  dir <- tempfile(); dir.create(dir); zip::unzip(zip_copy, exdir = dir); edit(dir)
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
uploaded <- upload(zip_copy)
stopifnot(identical(uploaded$sha256, record$sha256))
pass("the R envelope check refuses a broken session record, another kind, a foreign member and a bad canvas; a valid checkpoint uploads")
stopifnot(http("DELETE", paste0("/api/v1/checkpoints/", record$id))$status == 200L,
  !record$id %in% vapply(api_checkpoint_list(), `[[`, character(1), "id"))
api_session_close(r)
pass("a behaviour checkpoint deletes through the store")

# 4b. A behaviour Admin row (a behaviour lookup registered as phase P3 will; a fake Admin): the open route reads the
#    workbook after the sha256 check, opens a behaviour session that records the Admin dataset as its source, and a
#    checkpoint of it reopens through the Admin's behaviour reader, refusing other bytes.
admin_id <- "12345678-1234-4234-8234-123456789abc"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid", LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon",
  LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-token")
lipid_lookups <- api_dataset_lookups["lipidomics"]
api_dataset_lookups <- c(lipid_lookups, list(behaviour = c(reader = "nexo_behaviour_dataset", caller = "nexo_behaviour_dataset_for_caller",
  reopen = "nexo_behaviour_dataset_reopen", list = "nexo_behaviour_datasets_for_caller")))
served <- behaviour_bytes; urls <- character()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  urls <<- c(urls, url)
  lookup <- sub(".*/rest/v1/rpc/", "", url)
  if (grepl("/rest/v1/rpc/", url, fixed = TRUE)) {
    asked <- jsonlite::parse_json(body)$p_dataset_id
    rows <- if (grepl("behaviour", lookup)) list(c(list(dataset_id = asked, order_code = "STD900", version = 1L,
      storage_path = "behaviour/STD900/v1.xlsx", sha256 = digest::digest(served, algo = "sha256", serialize = FALSE),
      client_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), if (grepl("for_caller$", lookup))
      list(caller = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", caller_view = "staff", members_prepare = FALSE))) else list()
    return(list(status = 200L, body = charToRaw(jsonlite::toJSON(rows, auto_unbox = TRUE))))
  }
  list(status = 200L, body = served)
})
person <- function(body) { req <- new.env(); req$HTTP_CONTENT_TYPE <- "application/json"; req$HTTP_X_NEXO_ADMIN_TOKEN <- "synthetic-person"; req$body <- body; req }
# Decision G8.2: an Admin behaviour version opens only in scoped mode; its lookup and download run outside the request
# lock (CANDASTRA-16), so the route answers a pending step, settled here.
route_now <- function(req, res) {
  Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1"); on.exit(Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER"))
  out <- api_dataset_route(req, res)
  while (inherits(out, "api_pending")) {
    done <- FALSE; value <- NULL
    promises::then(out$promise, function(v) { value <<- v; done <<- TRUE })
    while (!done) later::run_now(0.05)
    out <- out$then(value)
  }
  out
}
res <- res_new()
via_admin <- route_now(person(list(adminDatasetId = admin_id)), res)
a <- api_sessions[[via_admin$sessionId]]
stopifnot(res$status == 200L, identical(via_admin$datasetKind, "behaviour"), identical(a$dataset$adminDatasetId, admin_id),
  identical(a$dataset$datasetKind, "behaviour"), identical(a$dataset$openedBy$view, "staff"),
  identical(api_checkpoint_source_id(a), admin_id), identical(ask(a, list(route = "summary")), before_answers[[1L]]))
# In a shared project (the collaboration sidecar), refused before the download as phase 1 did.
urls <- character(); res <- res_new()
shared <- route_now(person(list(adminDatasetId = admin_id, collab = list(workspace = "nexo-pilot", project = "p1"))), res)
stopifnot(res$status == 422L, identical(shared$reason, "kind_not_supported"), !any(grepl("/storage/", urls)))
record <- api_checkpoint_save(a, "behaviour-admin", list(token = "behaviour-admin", state = canvas), nexo)
stopifnot(identical(Filter(function(x) identical(x$id, record$id), api_store()$list(api_workspace()))[[1L]]$source_dataset_id, admin_id))
api_session_close(a)
urls <- character()
b <- api_checkpoint_session(record$id)
stopifnot(identical(b$datasetKind, "behaviour"), any(grepl("/rpc/nexo_behaviour_dataset$", urls)),
  identical(lapply(requests, ask, s = b), before_answers))
api_session_close(b)
# The Admin now serves other bytes for that row: the checkpoint's dataset cannot be read as saved (409), never another one.
served <- readBin(lipid, "raw", file.info(lipid)$size)
changed <- tryCatch(api_checkpoint_session(record$id), api_conflict = function(e) "conflict")
stopifnot(identical(changed, "conflict"))
served <- behaviour_bytes
# P4SOL-9 / P4ASTRA-1: the workbook is fetched for the stored record's source, and the manifest must name that same
# source. A record stored with this source whose manifest names another Admin dataset (which the Admin would serve), or a
# record without a source whose manifest names one, is refused with the fixed 409; neither dataset is read.
other_id <- "87654321-4321-4321-8321-cba987654321"
admin_zip <- api_store()$load(api_workspace(), record$id)
relabel <- function(id) {
  dir <- tempfile(); dir.create(dir); zip::unzip(admin_zip, exdir = dir)
  manifest <- jsonlite::read_json(file.path(dir, "behaviour-session.json")); manifest$dataset$adminDatasetId <- id
  writeBin(charToRaw(api_nexo_json(manifest)), file.path(dir, "behaviour-session.json"))
  out <- tempfile(fileext = ".zip"); zip::zip(out, files = list.files(dir), root = dir); out
}
mislabelled <- api_store()$save(api_workspace(), relabel(other_id), "behaviour-mislabelled", source = admin_id)
unsourced <- api_store()$save(api_workspace(), relabel(admin_id), "behaviour-unsourced")
urls <- character()
for (id in c(mislabelled$id, unsourced$id)) {
  answer <- http("POST", "/api/v1/sessions", list(checkpointId = id))
  stopifnot(answer$status == 409L, identical(answer$body$message, "This behaviour checkpoint does not match the dataset it was stored with."))
}
stopifnot(!any(grepl("/storage/", urls)))
# P4R2SOL-9 / P4R2ASTRA-9 / P4ASTRA-1: a manifest naming the right source with another order code and version reopens
# with the Admin row's (STD900 v1), never the manifest's.
relabelled <- local({
  dir <- tempfile(); dir.create(dir); zip::unzip(admin_zip, exdir = dir)
  manifest <- jsonlite::read_json(file.path(dir, "behaviour-session.json")); manifest$dataset$orderCode <- "STD909"; manifest$dataset$version <- 9L
  writeBin(charToRaw(api_nexo_json(manifest)), file.path(dir, "behaviour-session.json"))
  out <- tempfile(fileext = ".zip"); zip::zip(out, files = list.files(dir), root = dir)
  api_store()$save(api_workspace(), out, "behaviour-relabelled", source = admin_id)
})
for (x in as.list(api_sessions)) if (identical(x$datasetKind, "behaviour")) api_session_close(x)
labelled <- http("POST", "/api/v1/sessions", list(checkpointId = relabelled$id))
stopifnot(labelled$status == 200L, identical(labelled$body$dataset$orderCode, "STD900"), identical(labelled$body$dataset$version, 1L))
# P4R2ASTRA-16: lab staff cold-reopen a checkpoint whose version the Admin withdrew (the reader lookup answers nothing)
# through the staff reopen lookup with the staff actor. P4R2ASTRA-15: a behaviour session of another workspace with the
# same checkpoint bytes is not marked dirty by it.
for (x in as.list(api_sessions)) if (identical(x$datasetKind, "behaviour")) api_session_close(x)
elsewhere <- list2env(list(datasetKind = "behaviour", kind = "legacy", dirty = FALSE, closed = FALSE, broken = FALSE,
  workspace = "nexo-client-cccccccc-0000-4000-8000-00000000000c", last_used = Sys.time(), created = Sys.time(),
  sha256 = digest::digest(file = api_store()$load(api_workspace(), record$id), algo = "sha256"), cards = new.env()))
elsewhere$sessionId <- api_session_id(); api_sessions[[elsewhere$sessionId]] <- elsewhere
before_withdrawn <- getOption("lipidomic.admin.http_fetcher"); urls <- character(); actors <- character()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  if (grepl("/rpc/nexo_behaviour_dataset$", url)) { urls <<- c(urls, url); return(list(status = 200L, body = charToRaw("[]"))) }
  if (grepl("/rpc/nexo_behaviour_dataset_reopen$", url)) actors <<- c(actors, jsonlite::parse_json(body)$p_actor %||% "")
  before_withdrawn(method, url, headers, body)
})
staff_actor <- "99999999-0000-4000-8000-000000000009"
withdrawn <- tryCatch(api_checkpoint_session(record$id, list(staff = TRUE, userId = staff_actor, clients = character())),
  error = function(e) e)
options(lipidomic.admin.http_fetcher = before_withdrawn)
stopifnot(identical(withdrawn$datasetKind, "behaviour"), identical(actors, staff_actor), isFALSE(elsewhere$dirty))
rm(list = elsewhere$sessionId, envir = api_sessions)
api_dataset_lookups <- api_dataset_lookups_registry(behaviour = TRUE)
options(lipidomic.admin.http_fetcher = NULL)
pass("a behaviour Admin row opens a behaviour session (source recorded), refuses a shared project before the download, and its checkpoint reopens through the Admin's behaviour reader, never other bytes")

# 5. The P4 review fixes, each on the staff upload of section 2.
close_all <- function() for (id in ls(api_sessions)) {
  x <- api_sessions[[id]]
  if (is.null(x$mock) && !identical(x$datasetKind, "behaviour")) rm(list = id, envir = api_sessions) else api_session_close(x)
}
close_all()
open_upload <- function(name) {
  answer <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = name))
  if (answer$status != 200L) stop("upload ", name, ": status ", answer$status)
  api_sessions[[answer$body$sessionId]]
}
snapshot <- function(x) list(settings = x$settings, canvas = x$canvas, nexo = x$nexo, sha = x$sha256, dirty = x$dirty, revision = x$engineRevision)

# P4ASTRA-21: the save checks canvas.token as the lipid save does (400, Team's message).
t <- open_upload("behaviour-t.xlsx")
for (bad in list(list(state = canvas), list(token = "bad token!", state = canvas), list(token = I(c("a", "b")), state = canvas))) {
  answer <- http("POST", session_path(t, "/checkpoints"), list(label = "t-token", canvas = bad))
  stopifnot(answer$status == 400L, identical(answer$body$message, "Invalid canvas checkpoint token."))
}
pass("a behaviour save without a valid canvas token is refused (400) as the lipid save is")

# P4SOL-10 / P4ASTRA-12: a refused save, a save the store cannot write and a replayed save change nothing in the live
# session; only a stored save installs its settings, canvas and Nexo member.
t_before <- snapshot(t)
refused_save <- http("POST", session_path(t, "/checkpoints"), list(label = "t-fail", canvas = list(token = "t-1", state = list(version = "2")),
  nexo = nexo, settings = list(reference = "Changed")))
stopifnot(refused_save$status == 400L, identical(snapshot(t), t_before))
refused_settings <- http("POST", session_path(t, "/checkpoints"), list(label = "t-fail", canvas = list(token = "t-1", state = canvas),
  nexo = nexo, settings = I(list(1, 2))))
stopifnot(refused_settings$status == 422L, identical(snapshot(t), t_before))
real_store <- api_store
api_store <- function(...) { st <- real_store(...); st$save <- function(...) stop("synthetic storage failure"); st }
unwritten <- http("POST", session_path(t, "/checkpoints"), list(label = "t-unwritten", canvas = list(token = "t-2", state = canvas),
  nexo = nexo, settings = list(reference = "Unwritten")))
api_store <- real_store
stopifnot(unwritten$status == 500L, identical(snapshot(t), t_before))
intent <- list(HTTP_X_NEXO_INTENT = "behaviour-intent-1")
first_save <- http("POST", session_path(t, "/checkpoints"), list(label = "t-saved", canvas = list(token = "t-3", state = canvas),
  settings = list(reference = "A")), headers = intent)
stopifnot(first_save$status == 200L, identical(t$settings, list(reference = "A")), identical(t$sha256, first_save$body$sha256))
after_first <- snapshot(t)
replayed <- http("POST", session_path(t, "/checkpoints"), list(label = "t-saved", canvas = list(token = "t-4", state = list(version = "1", nodes = list())),
  nexo = nexo, settings = list(reference = "B")), headers = intent)
stopifnot(replayed$status == 200L, identical(replayed$body$id, first_save$body$id), identical(snapshot(t), after_first))
stopifnot(http("DELETE", session_path(t))$status == 200L)
cold <- http("POST", "/api/v1/sessions", list(checkpointId = first_save$body$id))
stopifnot(cold$status == 200L, identical(cold$body$settings, list(reference = "A")), identical(json(cold$body$canvas), json(canvas)))
pass("refused, unwritten and replayed saves leave the live session as it was; reopening returns the settings that were saved")

# P4ASTRA-13: the 2 MiB limit is the stored member's bytes (written exactly, no newline): a canvas of exactly 2 MiB saves
# and cold-reopens; one byte more is refused at save.
close_all()
t2 <- open_upload("behaviour-t2.xlsx")
pad_canvas <- function(k) list(version = "1", libraryHidden = FALSE, nodes = list(list(id = "pad", text = strrep("a", k))))
big <- pad_canvas(api_nexo_limit - nchar(api_nexo_json(pad_canvas(0L)), type = "bytes"))
stopifnot(nchar(api_nexo_json(big), type = "bytes") == api_nexo_limit)
too_big <- http("POST", session_path(t2, "/checkpoints"), list(label = "t-big", canvas = list(token = "t-big", state = pad_canvas(nchar(big$nodes[[1L]]$text) + 1L))))
big_save <- http("POST", session_path(t2, "/checkpoints"), list(label = "t-big", canvas = list(token = "t-big", state = big)))
stopifnot(too_big$status == 400L, big_save$status == 200L,
  zip::zip_list(api_store()$load(api_workspace(), big_save$body$id))$uncompressed_size[[match("behaviour-canvas-v1.json",
    zip::zip_list(api_store()$load(api_workspace(), big_save$body$id))$filename)]] == api_nexo_limit)
stopifnot(http("DELETE", session_path(t2))$status == 200L)
big_open <- http("POST", "/api/v1/sessions", list(checkpointId = big_save$body$id))
stopifnot(big_open$status == 200L, nchar(api_nexo_json(api_sessions[[big_open$body$sessionId]]$canvas), type = "bytes") == api_nexo_limit)
pass("a canvas of exactly 2 MiB is stored as 2 MiB and cold-reopens; one byte more is refused at save")

# P4ASTRA-2: untrusted text is parsed only as JSON, never opened as a file or URL: a checkpoint member, or upload settings,
# holding the path of a readable file with valid content is refused (422), its file never read.
close_all()
record_file <- tempfile(fileext = ".json"); writeBin(charToRaw(member_text(zip_copy, "behaviour-session.json")), record_file)
path_member <- broken(function(dir) writeBin(charToRaw(normalizePath(record_file)), file.path(dir, "behaviour-session.json")))
stopifnot(inherits(tryCatch(api_behaviour_checkpoint_read(path_member), error = identity), "api_unprocessable"),
  identical(upload(path_member), "refused"))
settings_file <- tempfile(fileext = ".json"); writeLines('{"reference":"FromAFile"}', settings_file)
via_file <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-settings.xlsx", settings = normalizePath(settings_file)))
# A file name is not JSON text: the fixed 400 of decision G6.5 (a decoded value that is not an object stays a 422).
stopifnot(via_file$status == 400L, identical(via_file$body$error, "bad_request"))
via_json <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-settings.xlsx", settings = '{"reference":"Inline"}'))
stopifnot(via_json$status == 200L, identical(via_json$body$settings, list(reference = "Inline")))
stopifnot(inherits(tryCatch(api_json_text(normalizePath(settings_file)), error = identity), "error"),
  identical(api_json_text(charToRaw('{"a":[1,2]}')), list(a = list(1L, 2L))))
pass("a checkpoint member or upload settings naming a readable file are refused (422, 400), never read; JSON text still parses")

# P4SOL-11 / P4ASTRA-8 / P4ASTRA-19: the envelope checks the object first, every kept field and whole-number versions,
# keeps an allow-list of fields only, and every invalid envelope is the fixed 422 (never a plain R error); a marker file
# alone never classifies a checkpoint: a mixed ZIP is invalid before any kind refusal, also for the sidecar.
close_all()
valid_record <- jsonlite::parse_json(member_text(zip_copy, "behaviour-session.json"))
with_text <- function(text) broken(function(dir) writeBin(charToRaw(text), file.path(dir, "behaviour-session.json")))
with_record <- function(edit) with_text(api_nexo_json(edit(valid_record)))
envelope_refused <- function(path) {
  e <- tryCatch(api_behaviour_checkpoint_read(path), error = identity)
  inherits(e, "api_unprocessable") && identical(conditionMessage(e), "This behaviour checkpoint is not valid.")
}
invalid_envelopes <- list(with_text("42"), with_text('"x"'), with_text("[]"), with_text("null"), with_text("[1,2]"),
  with_record(function(x) { x$version <- 1.5; x }), with_record(function(x) { x$version <- "1"; x }),
  with_record(function(x) { x$dataset$format <- 1.5; x }), with_record(function(x) { x$dataset <- 42; x }),
  with_record(function(x) { x$dataset <- "x"; x }), with_record(function(x) { x$dataset$version <- 1.5; x }),
  with_record(function(x) { x$dataset$name <- 7; x }), with_record(function(x) { x$dataset$orderCode <- list(1); x }),
  with_record(function(x) { x$dataset$sha256 <- I(c(x$dataset$sha256, x$dataset$sha256)); x }),
  with_record(function(x) { x$settings <- "x"; x }),
  broken(function(dir) writeBin(charToRaw("42"), file.path(dir, "behaviour-canvas-v1.json"))),
  broken(function(dir) writeBin(charToRaw("[]"), file.path(dir, "nexo-canvas-v1.json"))))
for (i in seq_along(invalid_envelopes)) if (!envelope_refused(invalid_envelopes[[i]])) stop("invalid envelope ", i, " was not refused with the fixed 422")
extra <- with_record(function(x) { x$dataset$openedBy <- "x"; x$dataset$secret <- "synthetic"; x$extra <- TRUE; x })
kept <- api_behaviour_checkpoint_read(extra)
stopifnot(setequal(names(kept$dataset), c("sha256", "format", "name", "datasetId")), is.null(kept$dataset$openedBy))
crafted <- api_store()$save(api_workspace(), extra, "behaviour-crafted")
crafted_open <- http("POST", "/api/v1/sessions", list(checkpointId = crafted$id))
stopifnot(crafted_open$status == 200L, !any(c("openedBy", "secret") %in% names(crafted_open$body$dataset)),
  identical(crafted_open$body$projectWorkspace, crafted_open$body$workspace))
mixed <- broken(function(dir) writeBin(charToRaw("{}"), file.path(dir, "state.json")))
for (sidecar in list(NULL, list(project = "p1", workspace = "nexo-pilot"))) {
  e <- tryCatch(api_session_for_checkpoint(mixed, sidecar), error = identity)
  stopifnot(inherits(e, "api_unprocessable"), !inherits(e, "api_behaviour_error"))
}
pass("the envelope refuses scalars, arrays, 1.5 and every mistyped kept field with the fixed 422, keeps only its allow-list, and a mixed ZIP is invalid before any kind refusal")

# P4ASTRA-11: identical bytes under another name (or by another opener) never return the first upload's session or name.
close_all()
first_name <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "first-name.xlsx"))
second_name <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "second-name.xlsx"))
# CANDASTRA-7 (decision G8.5): an upload's own file name never reaches the session; the workbook is named by its bytes, so
# the second upload can return no other upload's name (the same opener's same bytes are the same dataset).
neutral <- paste0("behaviour-", substr(digest::digest(file = fixture, algo = "sha256"), 1L, 12L), ".xlsx")
stopifnot(first_name$status == 200L, second_name$status == 200L,
  identical(second_name$body$dataset$name, neutral), identical(first_name$body$dataset$name, neutral))
pass("identical workbook bytes under another name never return an upload's file name")

# P4SOL-5 / P4ASTRA-20 (routes): counts are doubles end to end; a count or a total past 2^31 - 1 stays exact in the
# answer and in its JSON (no 32-bit narrowing, no exponent).
wide <- d
first_control <- api_behaviour_first_draws(d$samples, "Control")
w <- which(d$samples$draw_id == first_control$draw_id[[1L]] & d$samples$condition == "Control")
wide$samples$cells <- as.numeric(wide$samples$cells); wide$samples$B1 <- as.numeric(wide$samples$B1)
wide$samples$cells[[w]] <- wide$samples$cells[[w]] - wide$samples$B1[[w]] + 2147483648; wide$samples$B1[[w]] <- 2147483648
wide_mix <- api_behaviour_mix(list(data = wide), list(level = "sample", drawId = wide$samples$draw_id[[w]]))
wide_row <- Filter(function(x) identical(x$key, wide$samples$sample_id[[w]]), wide_mix$rows)[[1L]]
wide_group <- api_behaviour_mix(list(data = wide), list(level = "group", condition = "Control"))
wide_cells <- vapply(wide_group$rows, function(x) as.numeric(x$cells), numeric(1))
ok_id <- wide$samples$sample_id[wide$samples$transitions_status == "ok"][[1L]]
wide$transitions[[ok_id]] <- wide$transitions[[ok_id]] * 1; wide$transitions[[ok_id]][1L, 1L] <- 4294967296
ok_row <- wide$samples[wide$samples$sample_id == ok_id, ]
wide_items <- api_behaviour_transitions(list(data = wide), list(drawId = ok_row$draw_id, condition = ok_row$condition))
stopifnot(identical(wide_row$counts[[1L]], 2147483648), identical(wide_row$cells, wide$samples$cells[[w]]), isTRUE(any(wide_cells > 2147483647)),
  identical(wide_items$items[[1L]]$counts[[1L]][[1L]], 4294967296),
  grepl('"counts":[2147483648,', api_nexo_json(wide_mix), fixed = TRUE),
  grepl(paste0('"cells":', format(wide$samples$cells[[w]], scientific = FALSE), ','), api_nexo_json(wide_mix), fixed = TRUE),
  grepl("[[4294967296,", api_nexo_json(wide_items), fixed = TRUE))
pass("counts and totals past 2^31 - 1 stay exact doubles in the answers and their JSON")

# P4ASTRA-16: a behaviour open never exceeds the two resident sessions and never evicts a dirty one: it is refused with
# the capacity answer (503); under soft memory pressure the session a request just opened is never the one evicted.
close_all()
fake <- function(dirty = FALSE, leased = FALSE) {
  x <- list2env(list(datasetKind = "behaviour", kind = if (leased) "collab" else "legacy", dirty = dirty, closed = FALSE,
    broken = FALSE, last_used = Sys.time() - 3600, created = Sys.time() - 3600, cards = new.env()))
  if (leased) x$lease <- list(connections = 1, inFlight = 0, renewedAt = Sys.time())
  x$sessionId <- api_session_id(); api_sessions[[x$sessionId]] <- x; x
}
for (case in list(c(TRUE, FALSE), c(FALSE, TRUE))) {
  residents <- list(fake(dirty = case[[1L]], leased = case[[2L]]), fake(dirty = case[[1L]], leased = case[[2L]]))
  full <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-full.xlsx"))
  stopifnot(full$status == 503L, identical(full$body$error, "capacity"), length(ls(api_sessions)) == 2L,
    all(vapply(residents, function(x) exists(x$sessionId, api_sessions, inherits = FALSE), logical(1))))
  rm(list = ls(api_sessions), envir = api_sessions)
}
rm(list = ls(api_sessions), envir = api_sessions)
leased_one <- fake(leased = TRUE)
Sys.setenv(LIPIDOMIC_API_RSS_SOFT_MB = "1", LIPIDOMIC_API_RSS_HARD_MB = "1000000")
pressed <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-pressed.xlsx"))
Sys.unsetenv(c("LIPIDOMIC_API_RSS_SOFT_MB", "LIPIDOMIC_API_RSS_HARD_MB"))
stopifnot(pressed$status == 200L, exists(pressed$body$sessionId, api_sessions, inherits = FALSE),
  http("GET", paste0("/api/v1/sessions/", pressed$body$sessionId, "/behaviour/summary"))$status == 200L)
rm(list = leased_one$sessionId, envir = api_sessions)
close_all()
pass("a behaviour open is refused at capacity (503) instead of exceeding it or evicting a dirty session; soft pressure keeps the session just opened")


# 5b. P4 round 2 (decision G6), each failing before the fix 3 round.
close_all()
# G6.2 (P4R2SOL-1, P4R2ASTRA-1): the workbook is read by a background reader: the open answers through a promise while
# the API keeps answering other requests; a second open by the same caller meanwhile is a fixed 503 busy.
resident <- open_upload("behaviour-resident.xlsx")
# CANDASTRA-7: uploads are named by their bytes, so the same bytes would reuse the clean resident session; held dirty
# here so the next upload is read again in the background.
resident$dirty <- TRUE
pending <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-background.xlsx"), wait = FALSE)
stopifnot(promises::is.promise(pending))
meanwhile <- http("GET", session_path(resident, "/behaviour/summary"))
second <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-second.xlsx"))
done <- settle(pending)
stopifnot(meanwhile$status == 200L, second$status == 503L, identical(second$body$error, "busy"), as.integer(done$status) == 200L)
background <- api_sessions[[jsonlite::parse_json(as.character(done$body))$sessionId]]
resident$dirty <- FALSE
# The first Cells and Background load too; once loaded, a cell route answers at once.
first_sample <- d$samples[1L, ]
cell_body <- list(drawId = first_sample$draw_id, condition = first_sample$condition)
first_cells <- http("POST", session_path(background, "/behaviour/cells"), cell_body, wait = FALSE)
stopifnot(promises::is.promise(first_cells), as.integer(settle(first_cells)$status) == 200L,
  !promises::is.promise(http("POST", session_path(background, "/behaviour/measures"), c(cell_body, list(measure = "MeanVelocity")), wait = FALSE)))
pass("a workbook opens and its cells first load in a background reader: other requests answer meanwhile, a second open by the same caller is busy (503)")

# G6.4 (P4R2SOL-6, P4R2ASTRA-17): a 16-digit count reaches the wire exactly. P4R2SOL-8: a group transition cell with one
# patient carries that patient's share as an array.
wide_dir <- tempfile("behaviour-wide-"); dir.create(wide_dir); zip::unzip(fixture, exdir = wide_dir)
sheet5 <- file.path(wide_dir, "xl/worksheets/sheet5.xml")
xml5 <- readChar(sheet5, file.info(sheet5)$size, useBytes = TRUE)
xml5 <- sub('<c r="D2"><v>[0-9]+</v></c>', '<c r="D2"><v>1234567890123456</v></c>', xml5, perl = TRUE)
writeBin(charToRaw(xml5), sheet5)
wide_members <- zip::zip_list(fixture)$filename; wide_members <- wide_members[!grepl("/$", wide_members)]
wide_file <- tempfile(fileext = ".xlsx"); zip::zip(wide_file, files = wide_members, root = wide_dir)
close_all()
wide_open <- http("POST", "/api/v1/datasets/sessions", form = list(file = wide_file, name = "behaviour-16-digits.xlsx"))
stopifnot(wide_open$status == 200L)
wide_s <- api_sessions[[wide_open$body$sessionId]]
first_ok <- d$samples[d$samples$transitions_status == "ok", ][1L, ]
exact <- http("POST", session_path(wide_s, "/behaviour/transitions"), list(drawId = first_ok$draw_id, condition = first_ok$condition))
stopifnot(exact$status == 200L, identical(exact$body$items[[1L]]$counts[[1L]][[1L]], 1234567890123456))
singles <- 0L
for (condition in unique(d$samples$condition)) {
  g <- http("POST", session_path(wide_s, "/behaviour/transitions"), list(level = "group", condition = condition))
  for (group in g$body$groups) for (row in group$cells) for (cell in row) if (is.list(cell) && identical(cell$n, 1L)) {
    stopifnot(is.list(cell$values), length(cell$values) == 1L, is.numeric(cell$values[[1L]]), is.null(cell$median))
    singles <- singles + 1L
  }
}
stopifnot(singles > 0L)
pass(sprintf("a 16-digit count reaches the wire exactly; %d one-patient transition cells carry their point as an array", singles))

# G6.3 (P4R2SOL-11, P4R2ASTRA-2, P4ASTRA-16): the soft memory guard after a request never evicts a dirty session (after a
# refused open too) nor a session the request reused.
close_all()
residents <- list(fake(dirty = TRUE), fake(dirty = TRUE))
Sys.setenv(LIPIDOMIC_API_RSS_SOFT_MB = "1", LIPIDOMIC_API_RSS_HARD_MB = "1000000")
refused <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-refused.xlsx"))
Sys.unsetenv(c("LIPIDOMIC_API_RSS_SOFT_MB", "LIPIDOMIC_API_RSS_HARD_MB"))
stopifnot(refused$status == 503L, all(vapply(residents, function(x) exists(x$sessionId, api_sessions, inherits = FALSE), logical(1))))
rm(list = ls(api_sessions), envir = api_sessions)
reused <- open_upload("behaviour-reused.xlsx")
reused$last_used <- reused$created <- Sys.time() - 3600
leased_two <- fake(leased = TRUE)
Sys.setenv(LIPIDOMIC_API_RSS_SOFT_MB = "1", LIPIDOMIC_API_RSS_HARD_MB = "1000000")
again <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-reused.xlsx"))
Sys.unsetenv(c("LIPIDOMIC_API_RSS_SOFT_MB", "LIPIDOMIC_API_RSS_HARD_MB"))
stopifnot(again$status == 200L, identical(again$body$sessionId, reused$sessionId), exists(reused$sessionId, api_sessions, inherits = FALSE))
rm(list = leased_two$sessionId, envir = api_sessions)
close_all()
pass("the soft memory guard keeps dirty sessions after a refused open and the session a request reused")

# G6.5 (P4R2SOL-12): JSON text that does not parse is a fixed 400 (a multipart settings part, a JSON body), with nothing of
# it in the output or messages.
seen <- character()
json_session <- open_upload("behaviour-json.xlsx")
printed <- withCallingHandlers(capture.output({
  bad_part <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-bad-json.xlsx", settings = '{"reference":"Zz-901'))
  bad_body <- http("POST", session_path(json_session, "/behaviour/mix"), text = '{"level":"Zz-901')
}), message = function(m) { seen <<- c(seen, conditionMessage(m)); invokeRestart("muffleMessage") })
stopifnot(bad_part$status == 400L, bad_body$status == 400L, !any(grepl("Zz-901|lexical|premature|parse error", c(printed, seen))))
# A decoded value that is not an object is the fixed 422.
not_object <- http("POST", "/api/v1/datasets/sessions", form = list(file = fixture, name = "behaviour-array.xlsx", settings = "[1,2]"))
stopifnot(not_object$status == 422L, identical(not_object$body$reason, "request_invalid"))
pass("JSON text that does not parse answers a fixed 400 and nothing of it reaches the output")

# P4R2ASTRA-5 / P4ASTRA-12 / P4SOL-10: an autosave stored before its housekeeping fails answers the save, not 500.
# P4R2ASTRA-13 / P4SOL-11: a canvas whose nodes are an object or whose version is not the text "1" is refused at save.
# P4R2SOL-10 / P4R2ASTRA-14 / P4ASTRA-8: an upload name a checkpoint could not hold is refused at open.
close_all()
auto <- open_upload("behaviour-autosave.xlsx")
real_store <- api_store
api_store <- function(...) {
  st <- real_store(...)
  if (is.environment(st)) { copy <- new.env(parent = emptyenv()); for (k in ls(st, all.names = TRUE)) assign(k, get(k, st), copy); st <- copy }
  st$list <- function(...) stop("synthetic listing failure")
  st
}
autosaved <- http("POST", session_path(auto, "/checkpoints"), list(label = "autosave", canvas = list(token = "auto-1", state = canvas)))
api_store <- real_store
stopifnot(autosaved$status == 200L, is.character(autosaved$body$id), isFALSE(auto$dirty))
for (state in list(list(version = "1", libraryHidden = FALSE, nodes = list(a = list(id = "n1"))),
                   list(version = 1L, libraryHidden = FALSE, nodes = list()),
                   list(version = I("1"), libraryHidden = FALSE, nodes = list()))) {
  answer <- http("POST", session_path(auto, "/checkpoints"), list(label = "bad-canvas", canvas = list(token = "bad-1", state = state)))
  stopifnot(answer$status == 400L)
}
# CANDASTRA-7: an upload's own file name (however long) is no longer kept: the workbook is named by its bytes
# (test_api_behaviour_candidate.R checks the answer and the checkpoint); the 255-byte rule stays for checkpoint names.
stopifnot(!api_behaviour_name_ok(paste0(strrep("a", 251L), ".xlsx")))
# P4R2ASTRA-20: closing a session removes its own copy of the workbook at once.
copy <- auto$data$lazy$path
stopifnot(file.exists(copy), http("DELETE", session_path(auto))$status == 200L, !file.exists(copy))
close_all()
pass("an autosave whose housekeeping fails is still a save; a canvas of the wrong types and an upload name over 255 bytes are refused; a closed session's workbook copy is removed")

# P4R2ASTRA-4: a checkpoint member that names a readable file is never read as that file.
cohort_file <- tempfile(fileext = ".json"); writeLines('{"lipids":["PC 34:1"]}', cohort_file)
cohort_dir <- tempfile(); dir.create(cohort_dir); writeLines(normalizePath(cohort_file), file.path(cohort_dir, api_cohort_member))
cohort_zip <- tempfile(fileext = ".zip"); zip::zip(cohort_zip, files = api_cohort_member, root = cohort_dir)
stopifnot(identical(api_cohort_read(cohort_zip), character()))
pass("a cohort member naming a readable JSON file is not read as that file")

# 6. The lipid dataset after all of it, in the same process: the same prepared data, Team's members, Team's reopen.
after <- lipid_round("lipid-after")
stopifnot(identical(after$data, before$data), identical(after$again, before$again), identical(after$receipt, before$receipt),
  identical(after$members, before$members), identical(after$kind, "legacy"), is.null(after$datasetKind))
pass("a lipid dataset still opens, saves and reopens exactly as before, in the same process")

stopifnot(checks == 25L)
cat("PASS all", checks, "behaviour session checks\n")
