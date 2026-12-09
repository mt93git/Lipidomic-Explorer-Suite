# W4c (risk 25, F3 of the staging run): the lab's QC exclusions and the version's signers reach Nexo's Prepare.
# - A dataset v1 workbook may carry two more Metadata columns after the six (qc_excluded, qc_exclusion_reason; Admin's
#   build since W4c): the API accepts them, answers the excluded samples with their reason in the 422 (qcExclusions), and
#   never hands the columns to Team (the snapshot keeps the six, so no module offers them as a grouping or condition).
# - The 422 of an Admin dataset opened by a person names its signers (signers: [{displayName, role, signedAt}], Admin 0079
#   admin.nexo_dataset_signers with the person's token): [] when unsigned; left out when Admin cannot answer them; never
#   asked by the preview or an open with settings, and never kept in the session.
# Synthetic workbook and ids only.
for (pkg in c("plumber", "openxlsx"))
  if (!requireNamespace(pkg, quietly = TRUE)) { cat("SKIP test_api_dataset_qc_signers: package", pkg, "not installed\n"); quit(status = 0) }
for (pkg in c("jsonlite", "digest", "readxl"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_dataset_qc_signers")
source("frontends/nexo-api/engine.R")
fixture <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
store <- tempfile("dataset-store-"); dir.create(store)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = store, LIPIDOMIC_API_WORKSPACE = "qc-signers-test")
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
samples <- c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3")
settings <- list(samples = samples, minDetectionPct = 50, detectionScope = "global", dropNonDetected = TRUE, normalizationMethod = "median",
  useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)

# The synthetic fixture with the two QC columns after the six: Treated_2 excluded with a reason of the list (Admin 0080).
# flags / reasons: other cells, to check the reader refuses them (ASTR10).
with_qc <- function(columns = c("qc_excluded", "qc_exclusion_reason"), flags = NULL, reasons = NULL) {
  wb <- openxlsx::loadWorkbook(fixture)
  meta <- openxlsx::read.xlsx(wb, "Metadata")
  meta$qc_excluded <- meta$FullName == "Treated_2"
  meta$qc_exclusion_reason <- ifelse(meta$qc_excluded, "Haemolysed sample", NA_character_)
  if (!is.null(flags)) meta$qc_excluded <- flags
  if (!is.null(reasons)) meta$qc_exclusion_reason <- reasons
  meta <- meta[c(setdiff(names(meta), c("qc_excluded", "qc_exclusion_reason")), columns)]
  openxlsx::removeWorksheet(wb, "Metadata"); openxlsx::addWorksheet(wb, "Metadata")
  openxlsx::writeData(wb, "Metadata", meta, keepNA = FALSE)
  openxlsx::worksheetOrder(wb) <- match(c("Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"), names(wb))
  path <- tempfile(fileext = ".xlsx"); openxlsx::saveWorkbook(wb, path); path
}
qc_book <- with_qc()
stopifnot(identical(readxl::excel_sheets(qc_book), api_dataset_sheets),
  identical(names(readxl::read_excel(qc_book, sheet = "Metadata", n_max = 0L)), c(api_dataset_metadata_columns, "qc_excluded", "qc_exclusion_reason")))

# 1. The reader: the excluded samples with their reason; the snapshot Team receives keeps exactly the six columns.
d <- api_dataset_read(qc_book)
stopifnot(identical(d$qc, list(list(sample = "Treated_2", reason = "Haemolysed sample"))),
  identical(names(d$snapshot$data), api_dataset_metadata_columns), identical(d$samples, samples))
unlink(d$abundance)
plain <- api_dataset_read(fixture)
stopifnot(identical(plain$qc, list()), identical(names(plain$snapshot$data), api_dataset_metadata_columns))
unlink(plain$abundance)
bad <- tryCatch(api_dataset_read(with_qc("qc_excluded")), api_dataset_choices = function(e) e$payload)
stopifnot(identical(bad$reason, "dataset_invalid"))
cat("PASS the QC columns are read by sample, kept out of Team's snapshot; one of them alone is refused\n")
# Review ASTR10: a flag other than TRUE/FALSE, TRUE without a reason of the list, FALSE with a reason: dataset_invalid.
none <- rep(NA_character_, length(samples))
for (case in list(
  list(flags = ifelse(samples == "Treated_2", "yes", "FALSE")),
  list(flags = ifelse(samples == "Treated_2", NA, "FALSE")),
  list(reasons = none), # Treated_2 TRUE without a reason
  list(reasons = ifelse(samples == "Treated_2", "Haemolysed on 2026-12-09", NA_character_)), # not from the list
  list(reasons = ifelse(samples == "Control_1", "Other", ifelse(samples == "Treated_2", "Haemolysed sample", NA_character_))))) { # FALSE with one
  e <- tryCatch(api_dataset_read(do.call(with_qc, case)), api_dataset_choices = function(e) e$payload)
  stopifnot(identical(e$reason, "dataset_invalid"), length(e$samples) == 1L)
}
cat("PASS a QC flag that is not TRUE/FALSE, or a reason that does not match it or is not from the list, is dataset_invalid\n")

# 2. Through the routes, for an Admin dataset opened by lab staff with their token.
admin_id <- "12345678-1234-1234-1234-123456789abc"
client_id <- "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
user_id <- "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
person <- "Bearer synthetic-user"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid/",
  LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon", LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-token")
bytes <- readBin(qc_book, "raw", file.info(qc_book)$size)
row <- list(dataset_id = admin_id, order_code = "ORD041", version = 2L, storage_path = "released/v2.xlsx",
  sha256 = digest::digest(bytes, algo = "sha256", serialize = FALSE), client_id = client_id, caller = user_id,
  caller_view = "staff", members_prepare = FALSE)
signed <- list(list(display_name = "Synthetic Owner", role = "prepared", signed_at = "2026-12-09T10:00:00+00:00"),
  list(display_name = "Synthetic Admin", role = "approved", signed_at = "2026-12-09T11:00:00+00:00"))
signer_rows <- signed; signers_status <- 200L; requests <- list()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  requests[[length(requests) + 1L]] <<- list(method = method, url = url, authorization = headers[["Authorization"]])
  if (method == "GET") return(list(status = 200L, body = bytes))
  rpc <- sub("^.*/rest/v1/rpc/", "", url)
  if (identical(rpc, "nexo_dataset_signers")) {
    if (signers_status != 200L) stop("HTTP error ", signers_status)
    return(list(status = 200L, body = charToRaw(jsonlite::toJSON(signer_rows, auto_unbox = TRUE))))
  }
  list(status = 200L, body = charToRaw(jsonlite::toJSON(list(row), auto_unbox = TRUE)))
})
asked <- function(rpc) Filter(function(r) grepl(paste0("/rpc/", rpc, "$"), r$url), requests)
open <- function(body = list()) { requests <<- list(); json("/api/v1/datasets/sessions", c(list(adminDatasetId = admin_id), body), person) }
close_all <- function() for (id in ls(api_sessions)) api_session_close(api_sessions[[id]])

a <- open()
stopifnot(a$status == 422L, identical(a$body$reason, "preparation_choices_required"),
  identical(a$body$qcExclusions, list(list(sample = "Treated_2", reason = "Haemolysed sample"))),
  identical(a$body$signers, list(list(displayName = "Synthetic Owner", role = "prepared", signedAt = "2026-12-09T10:00:00+00:00"),
    list(displayName = "Synthetic Admin", role = "approved", signedAt = "2026-12-09T11:00:00+00:00"))),
  identical(a$body$orderCode, "ORD041"),
  length(asked("nexo_dataset_signers")) == 1L, identical(asked("nexo_dataset_signers")[[1L]]$authorization, person))
# Team's default stays every sample; Prepare unticks the excluded one (the Nexo client, PrepareScreen).
samples_choice <- Filter(function(m) identical(m$name, "samples"), a$body$missing)[[1L]]
stopifnot(identical(unlist(samples_choice$teamControlDefault), samples))
cat("PASS the 422 answers the QC exclusions and the signers (camelCase), asked with the person's token\n")

signer_rows <- list()
a <- open()
stopifnot(a$status == 422L, identical(a$body$signers, list()))
cat("PASS an unsigned version answers signers []\n")

signers_status <- 500L
a <- open()
stopifnot(a$status == 422L, is.null(a$body$signers), identical(a$body$qcExclusions[[1L]]$sample, "Treated_2"))
signers_status <- 200L; signer_rows <- list(list(display_name = "Synthetic", role = "owner", signed_at = "2026-12-09T10:00:00+00:00"))
a <- open()
stopifnot(a$status == 422L, is.null(a$body$signers))
signer_rows <- signed
cat("PASS signers Admin cannot answer (an error or a malformed row) are left out; the choices still answer\n")

requests <- list()
p <- json("/api/v1/datasets/preview", c(list(adminDatasetId = admin_id), settings[c("samples", "minDetectionPct", "detectionScope", "dropNonDetected")]), person)
stopifnot(p$status == 200L, length(asked("nexo_dataset_signers")) == 0L)
cat("PASS the preview does not ask for the signers\n")

# 3. Opened with settings (the excluded sample left out as Prepare sends it): no signers kept in the session, and Team's
# metadata carries no QC column.
a <- open(list(settings = utils::modifyList(settings, list(samples = setdiff(samples, "Treated_2")))))
stopifnot(a$status == 200L, is.null(a$body$dataset$signers), identical(a$body$dataset$adminDatasetId, admin_id),
  length(asked("nexo_dataset_signers")) == 0L) # asked for the 422 (Prepare's header) only
s <- api_sessions[[a$body$sessionId]]
team_metadata <- api_read(s, s$shared$all_metadata())
stopifnot(is.data.frame(team_metadata), !any(c("qc_excluded", "qc_exclusion_reason") %in% names(team_metadata)),
  !any(c("qc_excluded", "qc_exclusion_reason") %in% names(s$dataset)))
close_all()
cat("PASS an open with settings asks no signers, keeps none and hands Team no QC column\n")
options(lipidomic.admin.http_fetcher = NULL)

# Round-2 review ASTR14: Nexo's API accepts exactly the labels of the versioned catalogue contract, in order (the same file
# Admin's database, its server, the workbook writer and Nexo's Prepare are tested against).
contract <- jsonlite::fromJSON("packages/admin-ingest/qc-public-reasons.v1.json", simplifyVector = TRUE)
stopifnot(identical(contract$contract, "qc-public-reasons"), identical(as.integer(contract$version), 1L),
  identical(api_dataset_qc_reasons, contract$reasons$label),
  !any(contract$reasons$code %in% api_dataset_qc_reasons))
cat("PASS round 2 ASTR14: the API's reasons are the catalogue contract's labels (version 1)\n")
