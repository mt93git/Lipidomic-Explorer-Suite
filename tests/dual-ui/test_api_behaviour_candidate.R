# The Nexo API's fixes for the Astra review of the whole behaviour candidate (docs/integration/nexo-behaviour/reviews/
# candidate/cand-astra.json, decision G8 in P0-ANSWERS.md). Each check failed before its fix:
#   CANDASTRA-1  the shared mode never offers a staff checkpoint of an Admin behaviour version;
#   CANDASTRA-2  a withdrawal is refused at the very next listing and reopen (no cached allow), a resident session included;
#   CANDASTRA-3  a version withdrawn while it is read delivers nothing;
#   CANDASTRA-5  the open answer says whether the client's members prepare;
#   CANDASTRA-7  an upload's file name never reaches the session answer or the checkpoint;
#   CANDASTRA-8  Change from D0 takes the patient's group from the first draw with the condition;
#   CANDASTRA-10 a missing measurement stays a null, counted, never dropped;
#   CANDASTRA-13 a failing behaviour lookup never hides a lipid checkpoint (and a lipid one never asks it);
#   CANDASTRA-14 a retired lipid source with a failing behaviour lookup is still dataset_not_found;
#   CANDASTRA-15 a refused behaviour open evicts no session;
#   CANDASTRA-16 the behaviour lookup and download are not made inside the request that opens (outside the lock).
# Offline: the Admin RPCs and Storage are faked through options(lipidomic.admin.http_fetcher). Synthetic data and tokens.
if (!requireNamespace("plumber", quietly = TRUE)) { cat("SKIP plumber is not installed\n"); quit(status = 0) }
if (!requireNamespace("callr", quietly = TRUE)) { cat("SKIP callr is not installed\n"); quit(status = 0) }
for (pkg in c("jsonlite", "digest", "xml2", "zip", "readxl", "openxlsx", "promises", "later"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
checks <- 0L
pass <- function(text) { checks <<- checks + 1L; cat("PASS ", text, "\n", sep = "") }
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1",
  LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV", "LIPIDOMIC_ADMIN_REQUIRE_USER",
  "LIPIDOMIC_API_CHECKPOINT_DIR", "LIPIDOMIC_API_WORKSPACE", "LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS"))
store_dir <- tempfile("behaviour-candidate-store-"); dir.create(store_dir)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store_dir, LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid",
  LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon", LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-reader", LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS = "1")
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R")
missing_team <- api_missing_team_symbols()
if (length(missing_team)) stop("Missing test dependency: the production Team port (", paste(missing_team, collapse = ", "), ")")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
api_run_dir <- normalizePath("frontends/nexo-api"); root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
settle <- function(out) {
  if (!promises::is.promise(out)) return(out)
  done <- FALSE; value <- NULL
  promises::then(out, function(v) { value <<- v; done <<- TRUE }, function(e) { value <<- e; done <<- TRUE })
  while (!done) later::run_now(0.05)
  setwd(root)
  value
}
# `before`: runs right after the router answered, before its promise is settled (what the request itself did).
http <- function(method, route_path, body = NULL, token = "token-a", form = NULL, before = NULL) {
  req <- new.env(); payload <- raw()
  req$REQUEST_METHOD <- method; req$PATH_INFO <- route_path; req$QUERY_STRING <- ""
  if (!is.null(token)) req$HTTP_AUTHORIZATION <- paste("Bearer", token)
  if (!is.null(body)) {
    req$HTTP_CONTENT_TYPE <- "application/json"
    payload <- charToRaw(enc2utf8(as.character(jsonlite::toJSON(body, auto_unbox = TRUE, null = "null", digits = NA))))
  }
  if (!is.null(form)) {
    boundary <- "candidate-boundary"
    payload <- c(charToRaw(paste0("--", boundary, "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"", form$name,
      "\"\r\nContent-Type: application/octet-stream\r\n\r\n")), readBin(form$file, "raw", file.info(form$file)$size),
      charToRaw(paste0("\r\n--", boundary, "--\r\n")))
    req$HTTP_CONTENT_TYPE <- paste0("multipart/form-data; boundary=", boundary)
  }
  req$rook.input <- list(read = function(l = -1L) payload, rewind = function() invisible(0L))
  out <- router$call(req)
  if (is.function(before)) before()
  out <- settle(out)
  list(status = as.integer(out$status), body = tryCatch(jsonlite::parse_json(as.character(out$body)), error = function(e) NULL))
}
session_path <- function(id, tail = "") paste0("/api/v1/sessions/", id, tail)
fixture <- "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx"
behaviour_bytes <- readBin(fixture, "raw", file.info(fixture)$size)
admin_id <- "12345678-1234-4234-8234-123456789abc"
lipid_id <- "22345678-1234-4234-8234-123456789abc"
client_a <- "aaaaaaaa-0000-4000-8000-00000000000a"
user_a <- "11111111-0000-4000-8000-000000000001"
user_staff <- "11111111-0000-4000-8000-0000000000ff"
workspace_a <- api_client_workspace(client_a)
board <- list(version = "1", libraryHidden = FALSE, nodes = list())
# The fake Admin. `allowed`: the behaviour caller lookup answers the member; `allow_calls`: how many more times it does
# (Inf: always), to withdraw the version while an open is being read; `behaviour_down`: every behaviour lookup answers 500;
# `prepares`: the client's members_prepare; `lipid_row`: the lipid caller lookup answers lipid_id.
allowed <- TRUE; allow_calls <- Inf; behaviour_down <- FALSE; prepares <- FALSE; lipid_row <- TRUE; rpcs <- character()
row <- function(id, client, caller = NULL, view = "client") c(list(dataset_id = id, order_code = "STD901", version = 1L,
  storage_path = "behaviour/STD901/v1.xlsx", sha256 = digest::digest(behaviour_bytes, algo = "sha256", serialize = FALSE),
  client_id = client), if (!is.null(caller)) list(caller = caller, caller_view = view, members_prepare = prepares))
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  if (!grepl("/rest/v1/rpc/", url, fixed = TRUE)) { rpcs <<- c(rpcs, "storage"); return(list(status = 200L, body = behaviour_bytes)) }
  lookup <- sub(".*/rest/v1/rpc/", "", url); rpcs <<- c(rpcs, lookup)
  if (behaviour_down && grepl("behaviour", lookup)) return(list(status = 500L, body = raw()))
  who <- headers[["Authorization"]]
  member <- identical(who, "Bearer token-a"); staff <- identical(who, "Bearer token-staff")
  asked <- tryCatch(jsonlite::parse_json(body)$p_dataset_id, error = function(e) NULL)
  rows <- switch(lookup,
    nexo_caller = if (member) list(list(caller = user_a, caller_view = "client", client_id = client_a, members_prepare = prepares))
      else if (staff) list(list(caller = user_staff, caller_view = "staff", client_id = NULL)) else list(),
    nexo_behaviour_dataset_for_caller = if (!identical(asked, admin_id)) list() else if (staff) list(row(admin_id, client_a, user_staff, "staff"))
      else if (member && allowed && allow_calls > 0) { allow_calls <<- allow_calls - 1; list(row(admin_id, client_a, user_a)) } else list(),
    nexo_behaviour_dataset = if (identical(asked, admin_id)) list(row(admin_id, client_a)) else list(),
    nexo_dataset_for_caller = if (identical(asked, lipid_id) && member && lipid_row) list(c(row(lipid_id, client_a, user_a), list(order_code = "ORD901"))) else list(),
    list())
  list(status = 200L, body = charToRaw(as.character(jsonlite::toJSON(rows, auto_unbox = TRUE, null = "null"))))
})
Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1")
api_dataset_lookups <- api_dataset_lookups_registry()
stopifnot(api_behaviour_route_on())
close_all <- function() for (id in ls(api_sessions)) api_session_close(api_sessions[[id]])

# CANDASTRA-5 and CANDASTRA-16: the member's open answers whether its client's members prepare; the behaviour lookup and the
# download happen after the opening request returned (outside the request lock), never inside it.
# Merged with lab/main's F1 (one mechanism for a client member whose client does not prepare): their open without
# settings is a preparation, refused with lab/main's 403 lab_prepares (with its sentence, naming the behaviour kind)
# after the behaviour lookup answered and before the download; the lab-prepared open (the project's settings) opens.
rpcs <- character()
refused <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = admin_id))
stopifnot(refused$status == 403L, identical(refused$body$error, "lab_prepares"), identical(refused$body$reason, "lab_prepares"),
  grepl("The lab prepares this dataset first", refused$body$message, fixed = TRUE), identical(refused$body$datasetKind, "behaviour"),
  "nexo_behaviour_dataset_for_caller" %in% rpcs, !"storage" %in% rpcs, !length(ls(api_sessions)))
# The order of refusals (datasets.R): no access is 404 before lab_prepares.
allowed <- FALSE
no_access <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = admin_id))
stopifnot(no_access$status == 404L, identical(no_access$body$error, "dataset_not_found"), is.null(no_access$body$datasetKind))
allowed <- TRUE
lab_prepared <- list(adminDatasetId = admin_id, settings = structure(list(), names = character()))
during <- NULL; rpcs <- character()
opened <- http("POST", "/api/v1/datasets/sessions", lab_prepared, before = function() during <<- rpcs)
stopifnot(opened$status == 200L, identical(opened$body$membersPrepare, FALSE), identical(opened$body$workspace, workspace_a),
  "nexo_dataset_for_caller" %in% during, !"nexo_behaviour_dataset_for_caller" %in% during, !"storage" %in% during,
  "storage" %in% rpcs)
staff_open <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = admin_id), token = "token-staff")
stopifnot(staff_open$status == 200L, identical(staff_open$body$membersPrepare, TRUE))
pass("the open answer says whether the client's members prepare; the behaviour lookup and download run after the request returned")

# CANDASTRA-2: saved, listed; withdrawn: the very next listing and reopen refuse it (no cached allow), the clean resident
# session of that checkpoint included.
saved <- http("POST", session_path(opened$body$sessionId, "/checkpoints"), list(label = "client-board", canvas = list(token = "c-1", state = board)))
stopifnot(saved$status == 200L)
listed <- http("GET", "/api/v1/checkpoints")
stopifnot(saved$body$id %in% vapply(listed$body, `[[`, character(1), "id"))
reopened <- http("POST", "/api/v1/sessions", list(checkpointId = saved$body$id))
stopifnot(reopened$status == 200L)
allowed <- FALSE
listed <- http("GET", "/api/v1/checkpoints")
again <- http("POST", "/api/v1/sessions", list(checkpointId = saved$body$id))
download <- http("GET", paste0("/api/v1/checkpoints/", saved$body$id, "/download"))
stopifnot(!saved$body$id %in% vapply(listed$body, `[[`, character(1), "id"), again$status == 404L, download$status == 404L)
allowed <- TRUE
pass("a withdrawn version's checkpoint is refused at the very next listing, reopen and download, a resident session included")

# CANDASTRA-3: the version is withdrawn while the workbook is read: nothing is delivered, no session is installed.
close_all()
allow_calls <- 1
inflight <- http("POST", "/api/v1/datasets/sessions", lab_prepared)
stopifnot(inflight$status == 404L, identical(inflight$body$error, "dataset_not_found"), !length(ls(api_sessions)))
allow_calls <- 1
inflight_reopen <- http("POST", "/api/v1/sessions", list(checkpointId = saved$body$id))
stopifnot(inflight_reopen$status == 404L, !length(ls(api_sessions)))
allow_calls <- Inf
pass("a version withdrawn while it is read delivers nothing (fresh open and checkpoint reopen)")

# CANDASTRA-13: a lipid checkpoint in the member's workspace stays listed while every behaviour lookup fails, and its
# listing asks the lipid lookup alone.
lipid_zip <- tempfile(fileext = ".zip"); lipid_dir <- tempfile(); dir.create(lipid_dir)
writeLines("synthetic", file.path(lipid_dir, "session.json"))
zip::zip(lipid_zip, "session.json", root = lipid_dir)
lipid_record <- api_store()$save(workspace_a, lipid_zip, "lipid-board", source = lipid_id)
behaviour_down <- TRUE; rpcs <- character()
rm(list = ls(api_admin_dataset_allowed_cache), envir = api_admin_dataset_allowed_cache)
listed <- http("GET", "/api/v1/checkpoints")
ids <- vapply(listed$body, `[[`, character(1), "id")
stopifnot(listed$status == 200L, lipid_record$id %in% ids, !saved$body$id %in% ids)
rpcs <- character(); rm(list = ls(api_admin_dataset_allowed_cache), envir = api_admin_dataset_allowed_cache)
lipid_only <- api_checkpoint_source_allowed(lipid_record, api_checkpoint_caller(list(HTTP_AUTHORIZATION = "Bearer token-a")), workspace_a)
stopifnot(isTRUE(lipid_only), !any(grepl("behaviour", rpcs)))
pass("a failing behaviour lookup hides only the behaviour checkpoint; a lipid checkpoint never asks it")

# CANDASTRA-14: a retired lipid source (the lipid lookup answers no row) with a failing behaviour lookup is still the
# lipid board's dataset_not_found (the canvas's staff reopen), never "Admin unavailable".
lipid_row <- FALSE
retired <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = lipid_id))
stopifnot(retired$status == 404L, identical(retired$body$error, "dataset_not_found"))
lipid_row <- TRUE; behaviour_down <- FALSE
pass("a retired lipid source answers dataset_not_found whatever the behaviour lookup does")

# CANDASTRA-15: two clean lipid sessions resident and this caller's reader already busy: the open is refused (503 busy)
# and both lipid sessions stay.
close_all()
fake_session <- function(id, at) { s <- new.env(); s$sessionId <- id; s$kind <- "legacy"; s$dirty <- FALSE; s$last_used <- at
  s$workspace <- api_workspace(); assign(id, s, envir = api_sessions) }
fake_session("lipid-one", Sys.time() - 100); fake_session("lipid-two", Sys.time() - 50)
user_key <- digest::digest(paste("caller", "Bearer token-a"), algo = "sha256", serialize = FALSE)
api_behaviour_jobs[["open:held"]] <- list(user = user_key, open = TRUE, proc = NULL)
busy <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = admin_id))
rm(list = "open:held", envir = api_behaviour_jobs)
stopifnot(busy$status == 503L, identical(busy$body$error, "busy"), all(c("lipid-one", "lipid-two") %in% ls(api_sessions)))
rm(list = c("lipid-one", "lipid-two"), envir = api_sessions)
pass("a behaviour open refused as busy evicts no lipid session")

# CANDASTRA-7: a staff upload under a file name with a code and a date: neither the answer nor the checkpoint keeps it.
secret <- "PX-SYNTH-2026-01-02-patient.xlsx"
upload_path <- file.path(tempdir(), secret); file.copy(fixture, upload_path, overwrite = TRUE)
uploaded <- http("POST", "/api/v1/datasets/sessions", token = "token-staff", form = list(file = upload_path, name = secret))
stopifnot(uploaded$status == 200L, !grepl("SYNTH|2026|patient", uploaded$body$dataset$name))
kept <- http("POST", session_path(uploaded$body$sessionId, "/checkpoints"), list(label = "upload-board", canvas = list(token = "u-1", state = board)),
  token = "token-staff")
stopifnot(kept$status == 200L)
zip_path <- api_store()$load(api_workspace(), kept$body$id)
member <- unz(zip_path, "behaviour-session.json", open = "rb")
record <- jsonlite::fromJSON(rawToChar(readBin(member, "raw", 1e6))); close(member)
stopifnot(!grepl("SYNTH|2026|patient", record$dataset$name))
pass("an upload's file name reaches neither the session answer nor its checkpoint")

# CANDASTRA-1: shared mode (no LIPIDOMIC_ADMIN_REQUIRE_USER) with the behaviour setting on: a staff checkpoint of an Admin
# behaviour version is neither listed nor reopened nor downloaded; the staff upload's checkpoint stays the lab's.
close_all()
staff_board <- http("POST", "/api/v1/datasets/sessions", list(adminDatasetId = admin_id), token = "token-staff")
staff_saved <- http("POST", session_path(staff_board$body$sessionId, "/checkpoints"), list(label = "staff-board",
  canvas = list(token = "s-1", state = board)), token = "token-staff")
stopifnot(staff_saved$status == 200L)
close_all()
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
shared_list <- vapply(http("GET", "/api/v1/checkpoints", token = NULL)$body, `[[`, character(1), "id")
shared_open <- http("POST", "/api/v1/sessions", list(checkpointId = staff_saved$body$id), token = NULL)
shared_download <- http("GET", paste0("/api/v1/checkpoints/", staff_saved$body$id, "/download"), token = NULL)
stopifnot(!staff_saved$body$id %in% shared_list, kept$body$id %in% shared_list, shared_open$status == 404L, shared_download$status == 404L)
Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1")
pass("the shared mode never offers a staff checkpoint of an Admin behaviour version")

# CANDASTRA-8 and CANDASTRA-10, on the fixture's data (direct engine calls).
close_all()
s <- api_behaviour_session(fixture, NULL, "behaviour-dataset-v1.xlsx")
sm <- s$data$samples
dated <- sm[sm$condition == "Control" & !is.na(sm$day), , drop = FALSE]
both <- Filter(function(p) all(c(0L, 2L) %in% dated$day[dated$patient == p]), unique(dated$patient))
stopifnot(length(both) >= 1L)
p <- both[[1L]]
first <- api_behaviour_first_draws(sm, "Control")
first_draw <- first$draw_id[first$patient == p]
later_draw <- dated$draw_id[dated$patient == p & dated$day == 2L]
s$data$samples$group[s$data$samples$draw_id == first_draw] <- "Diagnosis pending"
s$data$samples$group[s$data$samples$draw_id == later_draw] <- "Severe sepsis"
change <- api_behaviour_pairs(s, list(behaviour = "B1", mode = "visit", condition = "Control", a = 0L, b = 2L))
mine <- Filter(function(x) identical(x$patient, p), change$pairs)[[1L]]
counted <- sum(vapply(change$pairs, function(x) !identical(x$group, "Diagnosis pending"), logical(1)))
sepsis <- Filter(function(x) identical(x$key, "Severe sepsis"), change$summaries)
stopifnot(identical(mine$group, "Diagnosis pending"), change$summary$n == counted,
  !length(sepsis) || sepsis[[1L]]$n == sum(vapply(change$pairs, function(x) identical(x$group, "Severe sepsis"), logical(1))))
pass("Change from D0 takes the group of the patient's first draw with the condition: a pending first draw stays pending")
cells <- api_behaviour_cells_of(s$data, sm$sample_id[[1L]])
holes <- NULL
for (sid in sm$sample_id) {
  cells <- tryCatch(api_behaviour_cells_of(s$data, sid), error = function(e) NULL)
  if (is.null(cells)) next
  gap <- which(is.na(cells$TraveledDistance))
  if (length(gap)) { holes <- list(sample = sm[sm$sample_id == sid, , drop = FALSE][1L, ], behaviour = cells$behaviour[[gap[[1L]]]], cells = cells); break }
}
stopifnot(!is.null(holes))
measures <- api_behaviour_measures_route(s, list(drawId = holes$sample$draw_id, condition = holes$sample$condition, measure = "TraveledDistance"))
column <- Filter(function(x) identical(x$behaviour, holes$behaviour), measures$byBehaviour)[[1L]]
stopifnot(length(column$values) == sum(holes$cells$behaviour == holes$behaviour), column$missing >= 1L,
  sum(is.na(column$values)) == column$missing, column$n == length(column$values) - column$missing)
pass("a missing measurement stays in the answer as a null, counted in missing, never dropped")

close_all()
Sys.unsetenv(c("LIPIDOMIC_ADMIN_REQUIRE_USER", "LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS"))
options(lipidomic.admin.http_fetcher = NULL)
stopifnot(checks == 10L)
cat("PASS all", checks, "behaviour candidate checks\n")
