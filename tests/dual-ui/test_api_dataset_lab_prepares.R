# F1 ("sample sync risks"): a client member whose client does not prepare (members_prepare off) cannot prepare a
# released dataset through POST /api/v1/datasets/sessions or /datasets/preview, as the collab sidecar already refuses
# their project (frontends/nexo-collab/src/projects.mjs, 403 lab_prepares). Order of the answers, so a client never
# learns anything about a dataset that is not theirs: no access 404 first, then (another campaign) the dataset's kind,
# then 403 lab_prepares, all before the workbook is downloaded. Lab staff, a client that prepares and the collab service
# keep their answers. W4e review (Codex astra): a page's claim to join a board (joinProject) no longer opens anything
# (ASTR1: such a client joins the board's shared session, which the sidecar verifies); an Excel workbook uploaded to the
# client's workspace is refused the same way (ASTR2); the preview says the sentence (ASTR3); a session names its sample
# map, so a board opened without a preparation keeps its Day and Patient lens (ASTR6). Synthetic ids and workbook only.
for (pkg in c("plumber"))
  if (!requireNamespace(pkg, quietly = TRUE)) { cat("SKIP test_api_dataset_lab_prepares: package", pkg, "not installed\n"); quit(status = 0) }
for (pkg in c("jsonlite", "digest"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_dataset_lab_prepares")
source("frontends/nexo-api/engine.R")
fixture <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
store <- tempfile("dataset-store-"); dir.create(store)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store, LIPIDOMIC_API_WORKSPACE = "lab-prepares-test")
api_run_dir <- normalizePath("frontends/nexo-api"); root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
call <- function(method, path, type = NULL, body = raw(), authorization = NULL) {
  req <- new.env()
  req$HTTP_AUTHORIZATION <- authorization
  req$REQUEST_METHOD <- method; req$PATH_INFO <- path; req$QUERY_STRING <- ""
  if (!is.null(type)) req$HTTP_CONTENT_TYPE <- type
  req$rook.input <- list(read = function(l = -1L) body, rewind = function() invisible(0L))
  out <- router$call(req)
  list(status = as.integer(out$status), body = jsonlite::fromJSON(as.character(out$body), simplifyVector = FALSE))
}
json <- function(path, x, authorization = NULL) call("POST", path, "application/json", charToRaw(jsonlite::toJSON(x, auto_unbox = TRUE)), authorization)
settings <- list(samples = c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3"),
  minDetectionPct = 50, detectionScope = "global", dropNonDetected = TRUE, normalizationMethod = "median",
  useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)

admin_id <- "12345678-1234-1234-1234-123456789abc"
client_id <- "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
user_id <- "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
person <- "Bearer synthetic-user"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid/",
  LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon", LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-token")
bytes <- readBin(fixture, "raw", file.info(fixture)$size)
row <- list(dataset_id = admin_id, order_code = "ORD041", version = 1L, storage_path = "released/v1.xlsx",
  sha256 = digest::digest(bytes, algo = "sha256", serialize = FALSE), client_id = client_id)
# Admin's nexo_dataset_for_caller (0024/0058) answers the row's client's effective switch in members_prepare.
# view: "client", "staff" or "none" (no access: no row); prepares: that column.
view <- "client"; prepares <- FALSE; requests <- list()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  requests[[length(requests) + 1L]] <<- list(method = method, url = url)
  if (method == "POST") {
    rpc <- sub("^.*/rest/v1/rpc/", "", url)
    rows <- if (identical(view, "none")) list() else list(c(row, list(caller = user_id, caller_view = view), if (!is.null(prepares)) list(members_prepare = prepares)))
    if (identical(rpc, "nexo_dataset")) rows <- list(c(row, if (!is.null(prepares)) list(members_prepare = prepares)))
    return(list(status = 200L, body = charToRaw(jsonlite::toJSON(rows, auto_unbox = TRUE))))
  }
  list(status = 200L, body = bytes)
})
downloads <- function() sum(vapply(requests, function(r) identical(r$method, "GET"), logical(1)))
open <- function(body) { requests <<- list(); json("/api/v1/datasets/sessions", c(list(adminDatasetId = admin_id), body), person) }
close_all <- function() for (id in ls(api_sessions)) api_session_close(api_sessions[[id]])

# 1. No access answers 404 first, whatever the switch: nothing about the dataset, nothing downloaded.
view <- "none"; prepares <- FALSE
for (body in list(list(), list(settings = settings), list(joinProject = "11111111-1111-1111-1111-111111111111"))) {
  a <- open(body)
  stopifnot(a$status == 404L, identical(a$body$error, "dataset_not_found"), is.null(a$body$reason), downloads() == 0L)
}
cat("PASS a dataset the client cannot open answers 404 dataset_not_found before lab_prepares\n")

# 2. A client member whose client does not prepare: 403 lab_prepares with a sentence, for the choices and for an open
# with settings, before any download and without any session.
view <- "client"; prepares <- FALSE
for (body in list(list(), list(settings = settings))) {
  a <- open(body)
  stopifnot(a$status == 403L, identical(a$body$error, "lab_prepares"), identical(a$body$reason, "lab_prepares"),
    is.character(a$body$message), grepl("lab prepares", a$body$message, fixed = TRUE),
    downloads() == 0L, length(ls(api_sessions)) == 0L)
}
cat("PASS a client member whose client does not prepare gets 403 lab_prepares with a sentence, nothing downloaded\n")
# The preview (Prepare's live counts) is a preparation too, refused with the whole answer (W4e review ASTR3).
requests <- list()
p <- json("/api/v1/datasets/preview", c(list(adminDatasetId = admin_id), settings[c("samples", "minDetectionPct", "detectionScope", "dropNonDetected")]), person)
stopifnot(p$status == 403L, identical(p$body$error, "lab_prepares"), identical(p$body$reason, "lab_prepares"),
  is.character(p$body$message), grepl("lab prepares", p$body$message, fixed = TRUE), downloads() == 0L)
cat("PASS the preview refuses the same client with lab_prepares and its sentence\n")
# Switched off with Nexo access on is the same answer as a row without the column (fail closed).
prepares <- NULL
a <- open(list())
stopifnot(a$status == 403L, identical(a$body$error, "lab_prepares"))
prepares <- FALSE
cat("PASS a row without members_prepare is refused (fail closed)\n")

# 3. W4e review ASTR1: a page's joinProject is only a claim (any string, a board that does not exist): it opens nothing.
# Such a client joins a board the lab prepared on its shared session, which the sidecar verifies (Nexo main.tsx).
join <- list(joinProject = "11111111-1111-1111-1111-111111111111")
for (body in list(join, c(join, list(settings = settings)))) {
  a <- open(body)
  stopifnot(a$status == 403L, identical(a$body$error, "lab_prepares"), downloads() == 0L, length(ls(api_sessions)) == 0L)
}
cat("PASS joinProject does not open a preparation to a client whose client does not prepare\n")

# 4. Unchanged: a client that prepares, and lab staff (whatever the dataset's client switch).
view <- "client"; prepares <- TRUE
a <- open(list())
stopifnot(a$status == 422L, identical(a$body$reason, "preparation_choices_required"))
a <- open(list(settings = settings))
stopifnot(a$status == 200L)
close_all()
view <- "staff"; prepares <- FALSE
a <- open(list())
stopifnot(a$status == 422L, identical(a$body$reason, "preparation_choices_required"))
a <- open(list(settings = settings))
stopifnot(a$status == 200L, identical(a$body$dataset$openedBy$view, "staff"))
close_all()
cat("PASS a client that prepares and lab staff open as before\n")

# 5. The collab service (the lab's reader, no person token) is not a person: the sidecar decided already.
target <- tempfile(fileext = ".xlsx")
opened <- api_dataset_admin(admin_id, target, service = list(service = TRUE))
stopifnot(identical(opened$adminDatasetId, admin_id), file.exists(target))
unlink(target)
cat("PASS the collab service's read is not refused\n")

# 6. A missing token stays 401 before anything.
requests <- list()
a <- json("/api/v1/datasets/sessions", list(adminDatasetId = admin_id))
stopifnot(a$status == 401L, identical(a$body$error, "admin_auth_required"), length(requests) == 0L)
cat("PASS no token answers 401 before Admin is asked\n")
# 7. W4e review ASTR2: an Excel workbook uploaded to the client's workspace while its members prepared is refused once
# the switch is off, for the choices, an open with settings and the preview; another client's upload stays 404 first;
# the collab service still reads it.
upload <- "upload-0123abcd-0123-4abc-8def-0123456789ab"
workspace <- api_client_workspace(client_id)
api_store()$save(api_storage_project(paste0(workspace, "-datasets")), fixture, upload, lineage = workspace)
api_store()$save(api_dataset_project(), fixture, upload, lineage = workspace)
rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
view <- "client"; prepares <- FALSE
uploaded <- function(body) json("/api/v1/datasets/sessions", c(list(adminDatasetId = upload), body), person)
for (body in list(list(), list(settings = settings))) {
  a <- uploaded(body)
  stopifnot(a$status == 403L, identical(a$body$error, "lab_prepares"), identical(a$body$reason, "lab_prepares"), length(ls(api_sessions)) == 0L)
}
p <- json("/api/v1/datasets/preview", c(list(adminDatasetId = upload), settings[c("samples", "minDetectionPct", "detectionScope", "dropNonDetected")]), person)
stopifnot(p$status == 403L, identical(p$body$error, "lab_prepares"))
cat("PASS an uploaded workbook is refused to a client that no longer prepares\n")
row$client_id <- "cccccccc-cccc-cccc-cccc-cccccccccccc"; rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
a <- uploaded(list())
stopifnot(a$status == 404L, identical(a$body$error, "dataset_not_found"))
row$client_id <- client_id; rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
cat("PASS another client's upload stays 404 before lab_prepares\n")
prepares <- TRUE; rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
a <- uploaded(list())
stopifnot(a$status == 422L, identical(a$body$reason, "preparation_choices_required"))
prepares <- FALSE; rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
target <- tempfile(fileext = ".xlsx")
opened <- api_dataset_admin(upload, target, service = list(service = TRUE, staff = FALSE, workspaces = workspace, actor = "sidecar"))
stopifnot(identical(opened$adminDatasetId, upload), file.exists(target))
unlink(target)
cat("PASS a client that prepares and the collab service still open the upload\n")

# 8. W4e review ASTR6: a session names its sample map (each mapped Metadata field but Group1, by sample: what Prepare's
# choices give), both when it is joined and when it is restored from a checkpoint, so a board opened without a
# preparation keeps the Day and Patient filters.
view <- "staff"; prepares <- FALSE
choices <- open(list())$body
a <- open(list(settings = settings))
stopifnot(a$status == 200L)
expected <- lapply(choices$sampleFields, function(field) field[settings$samples])
stopifnot(length(expected) > 0L, identical(expected$PatientNumber$Control_1, "P1"))
joined <- api_session_join(api_sessions[[a$body$sessionId]])
stopifnot(identical(jsonlite::fromJSON(jsonlite::toJSON(joined$sampleFields, auto_unbox = TRUE), simplifyVector = FALSE), expected))
saved <- json(paste0("/api/v1/sessions/", a$body$sessionId, "/checkpoints"), list(label = "sample map",
  canvas = list(token = "sample-map", state = list(version = "1", libraryHidden = FALSE, nodes = list()))))
stopifnot(saved$status == 200L)
close_all()
reopened <- json("/api/v1/sessions", list(checkpointId = saved$body$id))
stopifnot(reopened$status == 200L, identical(reopened$body$sampleFields, expected))
close_all()
cat("PASS a joined or restored session names its sample map\n")
options(lipidomic.admin.http_fetcher = NULL)
