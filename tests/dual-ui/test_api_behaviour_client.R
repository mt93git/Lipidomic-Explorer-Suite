# A client member's behaviour datasets and checkpoints through plumber's router, with client enforcement on
# (LIPIDOMIC_ADMIN_REQUIRE_USER=1) and the behaviour lookups registered (LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS=1, the setting
# that stands in for phase P3's Admin functions; off by default). P4 review findings P4SOL-9, P4ASTRA-1, P4ASTRA-3 and
# P4ASTRA-17 (docs/integration/nexo-behaviour/reviews/p4/INDEX.md):
#   1. the member opens a released behaviour dataset, saves into its client workspace, lists the checkpoint, cold-reopens
#      it (the workbook read for the stored record's source in the client workspace) and deletes it;
#   2. a reader row of another client is refused on reopen (the client workspace reaches the Admin read);
#   3. a fresh session stops being readable and saveable once the Admin withdraws the version (after the 60 s cache).
# Offline: the Admin RPCs and Storage are faked through options(lipidomic.admin.http_fetcher). Synthetic data and tokens.
# A missing dependency (the Team port included) is a failure, never a pass; plumber and callr skip (decision G6.8).
# Decision G6.8: the optional packages (plumber for the router, callr for the background reader) skip the test when absent
# (tests/dual-ui/test_api_dependency_guards.R); the others are dependencies of the API itself.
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
store_dir <- tempfile("behaviour-client-store-"); dir.create(store_dir)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store_dir, LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid",
  LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon", LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-reader")
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R")
missing_team <- api_missing_team_symbols()
if (length(missing_team)) stop("Missing test dependency: the production Team port (", paste(missing_team, collapse = ", "), ")")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
# Off by default: the registry has the lipid lookups alone while the setting is unset.
stopifnot(identical(names(api_dataset_lookups), "lipidomics"), identical(names(api_dataset_lookups_registry()), "lipidomics"))
Sys.setenv(LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS = "1")
api_dataset_lookups <- api_dataset_lookups_registry()
stopifnot(identical(names(api_dataset_lookups), c("lipidomics", "behaviour")),
  identical(unname(api_dataset_lookups$behaviour[["caller"]]), "nexo_behaviour_dataset_for_caller"))
api_run_dir <- normalizePath("frontends/nexo-api"); root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
http <- function(method, route_path, body = NULL, token = "token-a") {
  req <- new.env(); payload <- raw()
  req$REQUEST_METHOD <- method; req$PATH_INFO <- route_path; req$QUERY_STRING <- ""
  if (!is.null(token)) req$HTTP_AUTHORIZATION <- paste("Bearer", token)
  if (!is.null(body)) {
    req$HTTP_CONTENT_TYPE <- "application/json"
    payload <- charToRaw(enc2utf8(as.character(jsonlite::toJSON(body, auto_unbox = TRUE, null = "null", digits = NA))))
  }
  req$rook.input <- list(read = function(l = -1L) payload, rewind = function() invisible(0L))
  out <- settle(router$call(req))
  list(status = as.integer(out$status), body = tryCatch(jsonlite::parse_json(as.character(out$body)), error = function(e) NULL))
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
fixture <- "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx"
behaviour_bytes <- readBin(fixture, "raw", file.info(fixture)$size)
admin_id <- "12345678-1234-4234-8234-123456789abc"
client_a <- "aaaaaaaa-0000-4000-8000-00000000000a"
client_b <- "bbbbbbbb-0000-4000-8000-00000000000b"
user_a <- "11111111-0000-4000-8000-000000000001"
workspace_a <- api_client_workspace(client_a)
board <- list(version = "1", libraryHidden = FALSE, nodes = list())
# The fake Admin: nexo_caller makes token-a a member of client A; the behaviour caller lookup lets that member open the
# dataset while `allowed`; the behaviour reader answers the row of `reader_client`; the lipid lookups answer nothing.
allowed <- TRUE; reader_client <- client_a; rpcs <- character()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  if (!grepl("/rest/v1/rpc/", url, fixed = TRUE)) return(list(status = 200L, body = behaviour_bytes))
  lookup <- sub(".*/rest/v1/rpc/", "", url); rpcs <<- c(rpcs, lookup)
  member <- identical(headers[["Authorization"]], "Bearer token-a")
  row <- function(client, caller = NULL) c(list(dataset_id = admin_id, order_code = "STD901", version = 1L,
    storage_path = "behaviour/STD901/v1.xlsx", sha256 = digest::digest(behaviour_bytes, algo = "sha256", serialize = FALSE),
    client_id = client), if (!is.null(caller)) list(caller = caller, caller_view = "client", members_prepare = FALSE))
  rows <- switch(lookup,
    nexo_caller = if (member) list(list(caller = user_a, caller_view = "client", client_id = client_a)) else list(),
    nexo_behaviour_dataset_for_caller = if (member && allowed) list(row(client_a, user_a)) else list(),
    nexo_behaviour_dataset = list(row(reader_client)),
    list())
  list(status = 200L, body = charToRaw(as.character(jsonlite::toJSON(rows, auto_unbox = TRUE, null = "null"))))
})
# Which workspace each Admin workbook read is made for.
real_dataset_admin <- api_dataset_admin; read_workspaces <- list()
api_dataset_admin <- function(id, path, authorization = NULL, service = NULL, ...) {
  read_workspaces[[length(read_workspaces) + 1L]] <<- service$workspaces
  real_dataset_admin(id, path, authorization, service, ...)
}
# CANDASTRA-16: a behaviour reopen reads its workbook outside the request lock (behaviour_admin.R): counted the same way.
real_behaviour_fetch <- api_behaviour_admin_fetch
# (`...`: lab/main's merge adds `preparing`, the 403 lab_prepares of a client member whose client does not prepare.)
api_behaviour_admin_fetch <- function(id, path, authorization = NULL, service = NULL, ...) {
  read_workspaces[[length(read_workspaces) + 1L]] <<- service$workspaces
  real_behaviour_fetch(id, path, authorization, service, ...)
}
Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1")

# 1. Open, save, list, cold reopen, delete: one source identity and one workspace throughout.
# The member's client does not prepare (members_prepare FALSE): lab/main's F1 refuses them a preparation, so the board
# the lab prepared is opened with its project's settings (CANDASTRA-5).
lab_prepared <- list(adminDatasetId = admin_id, settings = structure(list(), names = character()))
opened <- http("POST", "/api/v1/datasets/sessions", lab_prepared)
s <- api_sessions[[opened$body$sessionId]]
stopifnot(opened$status == 200L, identical(opened$body$datasetKind, "behaviour"), identical(opened$body$workspace, workspace_a),
  identical(s$dataset$openedBy$clientId, client_a))
saved <- http("POST", session_path(s, "/checkpoints"), list(label = "client-behaviour", canvas = list(token = "client-1", state = board)))
stopifnot(saved$status == 200L, identical(saved$body$clientId, client_a),
  identical(Filter(function(x) identical(x$id, saved$body$id), api_store()$list(workspace_a))[[1L]]$source_dataset_id, admin_id))
# The save's own source check cached the Admin's answer for 60 s: cleared, so the listing asks the lookups itself.
rm(list = ls(api_admin_dataset_allowed_cache), envir = api_admin_dataset_allowed_cache); rpcs <- character()
listed <- http("GET", "/api/v1/checkpoints")
stopifnot(listed$status == 200L, saved$body$id %in% vapply(listed$body, `[[`, character(1), "id"),
  "nexo_behaviour_dataset_for_caller" %in% rpcs)
pass("a client member opens a behaviour dataset, saves into its client workspace with the source recorded, and lists the checkpoint (the behaviour caller lookup asked)")
stopifnot(http("DELETE", session_path(s))$status == 200L)
read_workspaces <- list(); rpcs <- character()
reopened <- http("POST", "/api/v1/sessions", list(checkpointId = saved$body$id))
r <- api_sessions[[reopened$body$sessionId]]
stopifnot(reopened$status == 200L, identical(reopened$body$datasetKind, "behaviour"), identical(reopened$body$workspace, workspace_a),
  identical(r$workspace, workspace_a), identical(r$checkpointSource, admin_id), length(read_workspaces) == 1L,
  identical(read_workspaces[[1L]], workspace_a), "nexo_behaviour_dataset" %in% rpcs,
  http("GET", session_path(r, "/behaviour/summary"))$status == 200L)
pass("the cold reopen reads the workbook for the stored record's source in the client workspace, and the restored session answers")
stopifnot(http("DELETE", session_path(r))$status == 200L)
# 2. The reader answers that dataset as another client's: the client workspace check refuses it (fixed 409), nothing opens.
reader_client <- client_b
foreign <- http("POST", "/api/v1/sessions", list(checkpointId = saved$body$id))
reader_client <- client_a
stopifnot(foreign$status == 409L, identical(foreign$body$message, "The behaviour dataset this checkpoint was saved from cannot be read as it was saved."))
deleted <- http("DELETE", paste0("/api/v1/checkpoints/", saved$body$id))
stopifnot(deleted$status == 200L, !saved$body$id %in% vapply(http("GET", "/api/v1/checkpoints")$body, `[[`, character(1), "id"))
pass("a reader row of another client is refused on reopen; the member deletes its behaviour checkpoint")

# 3. A fresh session (never restored) follows its source: once the Admin withdraws the version and the 60 s answer cache
#    has expired, reads and saves answer as for a session that does not exist.
fresh <- http("POST", "/api/v1/datasets/sessions", lab_prepared)
f <- api_sessions[[fresh$body$sessionId]]
stopifnot(fresh$status == 200L, http("GET", session_path(f, "/behaviour/summary"))$status == 200L)
allowed <- FALSE
rm(list = ls(api_admin_dataset_allowed_cache), envir = api_admin_dataset_allowed_cache)
withdrawn_read <- http("GET", session_path(f, "/behaviour/summary"))
withdrawn_save <- http("POST", session_path(f, "/checkpoints"), list(label = "withdrawn", canvas = list(token = "client-2", state = board)))
stopifnot(withdrawn_read$status == 404L, withdrawn_save$status == 404L,
  !any(vapply(api_store()$list(workspace_a), function(x) identical(x$name, "withdrawn"), logical(1))))
allowed <- TRUE
pass("a fresh behaviour session stops being readable and saveable once its version is withdrawn")

Sys.unsetenv(c("LIPIDOMIC_ADMIN_REQUIRE_USER", "LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS"))
options(lipidomic.admin.http_fetcher = NULL)
stopifnot(checks == 4L)
cat("PASS all", checks, "behaviour client checks\n")
