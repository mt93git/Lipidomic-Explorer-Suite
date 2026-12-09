# Sample sync risks W4e, second review (Codex astra). A client member whose client does not prepare (members_prepare
# off) keeps reading, but every preparation asks Admin again (ASTR2-E: a revoked switch takes effect at once, not after
# the 60 s identity cache); a person's design on a personal session of a client workspace is a preparation (ASTR9). The
# scope answers 404 before lab_prepares on every route, and lab_prepares keeps its sentence (ASTR11). The sidecar asks R
# whether an uploaded workbook exists in a workspace (ASTR12). A joined or restored session names only the samples its
# preparation applied, with their group, and says which (ASTR9, ASTR15). Synthetic ids and workbook only.
for (pkg in c("plumber"))
  if (!requireNamespace(pkg, quietly = TRUE)) { cat("SKIP test_api_prepare_permission: package", pkg, "not installed\n"); quit(status = 0) }
for (pkg in c("jsonlite", "digest"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_prepare_permission")
source("frontends/nexo-api/engine.R")
fixture <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
store <- tempfile("dataset-store-"); dir.create(store)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store, LIPIDOMIC_API_WORKSPACE = "prepare-permission-test",
  NEXO_SERVICE_SECRET = paste(sample(c(letters, 0:9), 40L, TRUE), collapse = ""))
api_run_dir <- normalizePath("frontends/nexo-api"); root <- getwd()
router <- plumber::pr_set_serializer(plumber::plumb(file.path(api_run_dir, "plumber.R")),
  plumber::serializer_unboxed_json(null = "null", na = "null", digits = NA))
setwd(root)
router <- plumber::pr_hook(router, "preroute", function() setwd(root))
call <- function(method, path, type = NULL, body = raw(), authorization = NULL, query = "", service = NULL) {
  req <- new.env()
  req$HTTP_AUTHORIZATION <- authorization
  req$HTTP_X_NEXO_SERVICE_TOKEN <- service
  req$REMOTE_ADDR <- "127.0.0.1"
  req$REQUEST_METHOD <- method; req$PATH_INFO <- path; req$QUERY_STRING <- query
  if (!is.null(type)) req$HTTP_CONTENT_TYPE <- type
  req$rook.input <- list(read = function(l = -1L) body, rewind = function() invisible(0L))
  out <- router$call(req)
  list(status = as.integer(out$status), body = jsonlite::fromJSON(as.character(out$body), simplifyVector = FALSE))
}
json <- function(path, x, authorization = NULL) call("POST", path, "application/json", charToRaw(jsonlite::toJSON(x, auto_unbox = TRUE)), authorization)
b64 <- function(x) chartr("+/", "-_", sub("=+$", "", gsub("\n", "", jsonlite::base64_enc(x), fixed = TRUE)))
service_token <- function(workspace) {
  head <- b64(charToRaw('{"alg":"HS256","typ":"JWT"}'))
  body <- b64(charToRaw(jsonlite::toJSON(list(iss = "nexo-collab", aud = "nexo-api", sub = "service",
    workspace = workspace, project = "synthetic-project", actor = "synthetic-actor", exp = as.numeric(Sys.time()) + 45), auto_unbox = TRUE)))
  signed <- paste(head, body, sep = ".")
  paste(signed, b64(digest::hmac(Sys.getenv("NEXO_SERVICE_SECRET"), signed, algo = "sha256", raw = TRUE)), sep = ".")
}
samples <- c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3")
settings <- list(samples = samples, minDetectionPct = 50, detectionScope = "global", dropNonDetected = TRUE, normalizationMethod = "median",
  useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)

admin_id <- "12345678-1234-1234-1234-123456789abc"
client_id <- "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
other_client <- "cccccccc-cccc-cccc-cccc-cccccccccccc"
user_id <- "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
person <- "Bearer synthetic-user"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid/", LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon", LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-reader")
bytes <- readBin(fixture, "raw", file.info(fixture)$size)
row <- list(dataset_id = admin_id, order_code = "ORD041", version = 1L, storage_path = "released/v1.xlsx",
  sha256 = digest::digest(bytes, algo = "sha256", serialize = FALSE), client_id = client_id)
# Admin's answers: the caller's view ("client" or "staff") and its client's members_prepare, read at every request.
view <- "client"; prepares <- TRUE; callers <- 0L
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  if (method == "POST") {
    rpc <- sub("^.*/rest/v1/rpc/", "", url)
    if (identical(rpc, "nexo_caller")) callers <<- callers + 1L
    rows <- list(c(row, list(caller = user_id, caller_view = view, members_prepare = prepares)))
    return(list(status = 200L, body = charToRaw(jsonlite::toJSON(rows, auto_unbox = TRUE))))
  }
  list(status = 200L, body = bytes)
})
close_all <- function() for (id in ls(api_sessions)) api_session_close(api_sessions[[id]])
workspace <- api_client_workspace(client_id)
upload <- "upload-0123abcd-0123-4abc-8def-0123456789ab"
api_store()$save(api_storage_project(paste0(workspace, "-datasets")), fixture, upload, lineage = workspace)
api_store()$save(api_dataset_project(), fixture, upload, lineage = workspace)
uploaded <- function(body) json("/api/v1/datasets/sessions", c(list(adminDatasetId = upload), body), person)
multipart <- function(fields) {
  boundary <- "synthetic-permission-boundary"
  part <- function(head, value) c(charToRaw(paste0("--", boundary, "\r\n", head, "\r\n\r\n")), value, charToRaw("\r\n"))
  payload <- c(unlist(lapply(names(fields), function(name) part(sprintf('Content-Disposition: form-data; name="%s"', name), charToRaw(fields[[name]])))),
    part('Content-Disposition: form-data; name="file"; filename="synthetic.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes),
    charToRaw(paste0("--", boundary, "--\r\n")))
  call("POST", "/api/v1/datasets/upload", paste0("multipart/form-data; boundary=", boundary), payload, person)
}
lab_prepares <- function(a) a$status == 403L && identical(a$body$error, "lab_prepares") && identical(a$body$reason, "lab_prepares") &&
  is.character(a$body$message) && grepl("lab prepares", a$body$message, fixed = TRUE)

# 1. ASTR2-E: the person's identity is cached for 60 s; revoking members_prepare still refuses the very next
# preparation of an uploaded workbook (open, preview, new upload), without emptying any cache.
view <- "client"; prepares <- TRUE
a <- uploaded(list())
stopifnot(a$status == 422L, identical(a$body$reason, "preparation_choices_required"))
prepares <- FALSE
stopifnot(lab_prepares(uploaded(list())), lab_prepares(uploaded(list(settings = settings))), length(ls(api_sessions)) == 0L)
p <- json("/api/v1/datasets/preview", c(list(adminDatasetId = upload), settings[c("samples", "minDetectionPct", "detectionScope", "dropNonDetected")]), person)
stopifnot(lab_prepares(p))
stopifnot(lab_prepares(multipart(list(workspace = workspace))))
cat("PASS a revoked members_prepare refuses the next upload, open and preview at once\n")

# 2. ASTR11: another client's workspace named in an upload is not found, before lab_prepares, whatever the switch;
# the caller's own workspace without the switch is lab_prepares with its sentence.
for (p in c(FALSE, TRUE)) {
  prepares <- p
  a <- multipart(list(workspace = api_client_workspace(other_client)))
  stopifnot(a$status == 404L, identical(a$body$error, "workspace_not_found"))
}
prepares <- FALSE
stopifnot(lab_prepares(multipart(list())))
cat("PASS an upload into another client's workspace is not found before lab_prepares, which keeps its sentence\n")

# 3. ASTR15, ASTR9: a session prepared without Treated_3 names only the five applied samples, with Day/Patient and their
# group, both joined and restored from its checkpoint, and says which samples it prepared.
view <- "staff"; prepares <- FALSE
five <- setdiff(samples, "Treated_3")
a <- json("/api/v1/datasets/sessions", list(adminDatasetId = admin_id, settings = modifyList(settings, list(samples = five))), person)
stopifnot(a$status == 200L)
plain <- function(x) jsonlite::fromJSON(jsonlite::toJSON(x, auto_unbox = TRUE), simplifyVector = FALSE)
check_map <- function(answer) {
  fields <- plain(answer$sampleFields)
  stopifnot(length(fields) > 0L, all(vapply(fields, function(field) setequal(names(field), five), logical(1))),
    !"Group1" %in% names(fields), setequal(names(answer$sampleGroups), five), identical(answer$sampleGroups$Treated_1, answer$sampleGroups$Treated_2),
    !identical(answer$sampleGroups$Control_1, answer$sampleGroups$Treated_1), setequal(unlist(answer$preparedSamples), five))
}
check_map(plain(api_session_join(api_sessions[[a$body$sessionId]])))
saved <- json(paste0("/api/v1/sessions/", a$body$sessionId, "/checkpoints"), list(label = "five samples",
  canvas = list(token = "five-samples", state = list(version = "1", libraryHidden = FALSE, nodes = list()))))
stopifnot(saved$status == 200L)
close_all()
reopened <- json("/api/v1/sessions", list(checkpointId = saved$body$id))
stopifnot(reopened$status == 200L)
check_map(reopened$body)
close_all()
cat("PASS a joined or restored session names only its applied samples, with their group\n")

# 4. ASTR9: a client member whose client does not prepare opens a checkpoint of its workspace to read it, but confirming
# a design on that personal session is a preparation: 403 lab_prepares (asked again from Admin); with the switch on it runs.
Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1")
view <- "client"; prepares <- TRUE
a <- json("/api/v1/datasets/sessions", list(adminDatasetId = admin_id, settings = settings), person)
stopifnot(a$status == 200L, identical(api_sessions[[a$body$sessionId]]$workspace, workspace))
saved <- json(paste0("/api/v1/sessions/", a$body$sessionId, "/checkpoints"), list(label = "client board",
  canvas = list(token = "client-board", state = list(version = "1", libraryHidden = FALSE, nodes = list()))), person)
stopifnot(saved$status == 200L)
close_all()
prepares <- FALSE
reopened <- json("/api/v1/sessions", list(checkpointId = saved$body$id), person)
stopifnot(reopened$status == 200L)
before <- callers
d <- json(paste0("/api/v1/sessions/", reopened$body$sessionId, "/design"), list(unit = "sample", type = "independent", confirm = TRUE), person)
stopifnot(lab_prepares(d), callers > before)
prepares <- TRUE
d <- json(paste0("/api/v1/sessions/", reopened$body$sessionId, "/design"), list(unit = "sample", type = "independent", confirm = TRUE), person)
stopifnot(d$status != 403L)
close_all()
cat("PASS a personal session's design is refused to a client that does not prepare, and runs for one that does\n")

# 5. ASTR11: a checkpoint asked for with another client's workspace is not found, as an unknown id (no 403).
a <- call("GET", paste0("/api/v1/checkpoints/", saved$body$id, "/download"), authorization = person, query = paste0("workspace=", api_client_workspace(other_client)))
stopifnot(a$status == 404L)
a <- call("DELETE", paste0("/api/v1/checkpoints/", saved$body$id), authorization = person, query = paste0("workspace=", api_client_workspace(other_client)))
stopifnot(a$status == 404L)
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
cat("PASS a checkpoint of another client's workspace is not found\n")

# 6. ASTR12: the sidecar asks whether an uploaded workbook exists in its project's workspace: only there.
a <- call("GET", paste0("/api/v1/uploads/", upload), service = service_token(workspace))
stopifnot(a$status == 200L, identical(a$body$uploadId, upload), identical(a$body$workspace, workspace))
for (case in list(list(upload, api_client_workspace(other_client)), list("upload-ffffffff-0123-4abc-8def-0123456789ab", workspace))) {
  a <- call("GET", paste0("/api/v1/uploads/", case[[1L]]), service = service_token(case[[2L]]))
  stopifnot(a$status == 404L, identical(a$body$error, "dataset_not_found"))
}
a <- call("GET", paste0("/api/v1/uploads/", upload), authorization = person)
stopifnot(a$status == 403L)
cat("PASS an uploaded workbook is found only in its own workspace, by the sidecar only\n")
options(lipidomic.admin.http_fetcher = NULL)
