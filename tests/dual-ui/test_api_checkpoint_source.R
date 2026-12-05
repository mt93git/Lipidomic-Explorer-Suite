# Review 2 and Quick check 2 of docs/admin/nexo-client-enable-checklist.md, without Shiny or plumber (as
# test_api_storage.R): each new checkpoint records its source dataset id next to the ZIP; a client member lists,
# downloads and restores a checkpoint only when that source passes the client rule (one without a recorded source is
# lab staff's); the collaboration sidecar opens a checkpoint only naming the source R recorded; and a staff rebuild of an
# existing project reads its dataset with the staff reopen read (Admin 0060). Synthetic ids and tokens only.
for (pkg in c("digest", "jsonlite")) if (!requireNamespace(pkg, quietly = TRUE)) {
  cat("SKIP test_api_checkpoint_source: package", pkg, "not installed\n"); quit(status = 0)
}
api_abort <- function(class, message, note = FALSE) stop(structure(list(message = message, call = NULL, note = isTRUE(note)),
  class = c(class, "error", "condition")))
source("frontends/nexo-api/storage_files.R")
source("frontends/nexo-api/storage.R")
source("frontends/nexo-api/datasets.R")
fails <- function(expr, class) inherits(tryCatch(expr, error = identity), class)

admin_a <- "aaaaaaaa-1111-4111-8111-00000000000a"   # a released, pseudonymised version the member may open
legacy_a <- "aaaaaaaa-2222-4222-8222-00000000000a"  # a version the member may not (built before pseudonyms, retired)
upload_a <- "upload-aaaaaaaa-3333-4333-8333-00000000000a"
client_a <- "cccccccc-0000-4000-8000-00000000000c"
workspace_a <- paste0("nexo-client-", client_a)
fixture <- "tests/dual-ui/fixtures/classic-seed7-synthetic.zip"
root <- tempfile("checkpoint-source-"); dir.create(root)
Sys.setenv(LIPIDOMIC_STORAGE_DIR = root, LIPIDOMIC_API_CHECKPOINT_DIR = "")
store <- api_store(root)
# Distinct bytes per checkpoint: the fixture with one extra member.
variant <- function(name) {
  dir <- tempfile("variant-"); dir.create(dir)
  path <- file.path(dir, paste0(name, ".zip")); stopifnot(file.copy(fixture, path))
  writeLines(name, file.path(dir, "variant.txt")); zip::zip_append(path, "variant.txt", root = dir)
  path
}

# --- The store keeps the source next to the ZIP; a save of the same bytes fills a missing one, never another.
with_source <- store$save(workspace_a, variant("allowed"), "allowed", source = admin_a)
stopifnot(identical(with_source$source_dataset_id, admin_a),
  identical(jsonlite::read_json(file.path(root, "projects", workspace_a, paste0(with_source$id, ".json")))$source_dataset_id, admin_a))
bare_path <- variant("bare")
bare <- store$save(workspace_a, bare_path, "bare")
stopifnot(is.null(bare$source_dataset_id))
filled <- store$save(workspace_a, bare_path, "bare again", source = admin_a)
stopifnot(identical(filled$source_dataset_id, admin_a), identical(store$list(workspace_a)[[which(vapply(store$list(workspace_a), `[[`, "", "id") == bare$id)]]$source_dataset_id, admin_a))
kept <- store$save(workspace_a, bare_path, "bare third", source = legacy_a)
stopifnot(identical(kept$source_dataset_id, admin_a))
cat("PASS the store records a new checkpoint's source and fills a missing one, never replaces it\n")

# --- What a save records: the session's Admin dataset, else the source the sidecar named, else its checkpoint's.
src <- function(...) { s <- new.env(); for (x in names(list(...))) assign(x, list(...)[[x]], s); api_checkpoint_source_id(s) }
stopifnot(identical(src(dataset = list(adminDatasetId = admin_a)), admin_a),
  identical(src(dataset = list(adminDatasetId = upload_a)), upload_a),
  identical(src(collabSource = legacy_a), legacy_a), identical(src(checkpointSource = admin_a), admin_a),
  identical(src(dataset = list(adminDatasetId = admin_a), collabSource = legacy_a), admin_a),
  is.null(src()), is.null(src(collabSource = "not-an-id")), is.null(src(dataset = list(adminDatasetId = "../x"))))
cat("PASS a save records the session's dataset, else the sidecar's source, else its checkpoint's; nothing invalid\n")

# --- A client member: list, download (resolve) and restore only checkpoints whose recorded source passes.
refused_rec <- store$save(workspace_a, variant("refused"), "refused", source = legacy_a)
upload_rec <- store$save(workspace_a, variant("upload"), "upload", source = upload_a)
none_rec <- store$save(workspace_a, variant("none"), "none")
asked <- character()
member <- list(staff = FALSE, clients = client_a, sourceAllowed = function(id) { asked <<- c(asked, id); identical(id, admin_a) })
listed <- vapply(api_checkpoint_list(member), `[[`, "", "id")
stopifnot(setequal(listed, c(with_source$id, bare$id, upload_rec$id)), !refused_rec$id %in% listed, !none_rec$id %in% listed,
  !upload_a %in% asked)
for (id in c(refused_rec$id, none_rec$id)) stopifnot(fails(api_checkpoint_resolve(id, member), "api_not_found"))
stopifnot(identical(api_checkpoint_resolve(with_source$id, member)$source, admin_a),
  identical(api_checkpoint_resolve(upload_rec$id, member)$source, upload_a))
no_rule <- list(staff = FALSE, clients = client_a)
stopifnot(length(api_checkpoint_list(no_rule)) == 1L, fails(api_checkpoint_resolve(with_source$id, no_rule), "api_not_found"))
staff_scope <- list(staff = TRUE, clients = character())
stopifnot(identical(api_checkpoint_resolve(none_rec$id, staff_scope, workspace_a)$workspace, workspace_a),
  identical(api_checkpoint_resolve(refused_rec$id, staff_scope, workspace_a)$workspace, workspace_a))
cat("PASS a member lists and resolves only checkpoints whose source passes (an upload of its workspace too); staff keep all\n")

# A restore keeps the checkpoint's source on the session, so the next save records it again.
opened <- list()
api_session_for_checkpoint <- function(path, collab = NULL) {
  s <- new.env(); s$workspace <- api_workspace(); api_session_bind(s, collab); opened[[length(opened) + 1L]] <<- path; s
}
api_session_bind <- function(s, collab = NULL) {
  if (!is.null(collab)) { s$kind <- "collab"; s$project <- collab$project; s$workspace <- collab$workspace }
  if (!is.null(collab) && is.character(collab$source) && length(collab$source) == 1L) s$collabSource <- collab$source
  s
}
api_sessions <- new.env()
restored <- api_checkpoint_session(with_source$id, member)
stopifnot(identical(restored$checkpointSource, admin_a), identical(api_checkpoint_source_id(restored), admin_a),
  identical(restored$workspace, workspace_a))
stopifnot(fails(api_checkpoint_session(none_rec$id, member), "api_not_found"))
cat("PASS a member restore keeps the recorded source on the session; one without a source is not found\n")

# --- The sidecar (service identity) opens a checkpoint only naming the source R recorded.
service <- list(staff = FALSE, clients = character(), service = TRUE, workspaces = workspace_a, project = "p1",
  actor = "44444444-0000-4000-8000-000000000004")
collab <- function(source = NULL) c(list(project = "p1", workspace = workspace_a), if (!is.null(source)) list(source = source))
named <- function(id, given) tryCatch(api_checkpoint_session(id, service, NULL, collab(given)), api_checkpoint_source = identity)
missing_source <- named(refused_rec$id, NULL)
stopifnot(inherits(missing_source, "api_checkpoint_source"), identical(missing_source$source, legacy_a))
other_source <- named(refused_rec$id, admin_a)
stopifnot(inherits(other_source, "api_checkpoint_source"), identical(other_source$source, legacy_a))
count <- length(opened)
named_ok <- named(refused_rec$id, legacy_a)
stopifnot(!inherits(named_ok, "condition"), identical(named_ok$collabSource, legacy_a), length(opened) == count + 1L)
legacy_ok <- named(none_rec$id, NULL)
stopifnot(!inherits(legacy_ok, "condition"), is.null(api_checkpoint_source_id(legacy_ok)))
cat("PASS a collab open names the recorded source or gets 409 checkpoint_source with it; a checkpoint without one opens as before\n")

# --- The request's caller: a member's carries the client rule with its own token.
api_admin_caller <- function(authorization, required = TRUE) list(staff = FALSE, clients = client_a)
api_admin_dataset_allowed <- function(id, authorization) { asked <<- c(asked, paste(authorization, id)); TRUE }
from_req <- api_checkpoint_caller(list(HTTP_AUTHORIZATION = "Bearer token-member"))
stopifnot(isTRUE(from_req$sourceAllowed(admin_a)), tail(asked, 1L) == paste("Bearer token-member", admin_a))
api_admin_caller <- function(authorization, required = TRUE) list(staff = TRUE, clients = character())
stopifnot(is.null(api_checkpoint_caller(list(HTTP_AUTHORIZATION = "Bearer token-staff"))$sourceAllowed))
cat("PASS a member's checkpoint caller asks Admin about the source with that member's token; staff's does not\n")

# --- Quick check 2: the staff reopen read (Admin 0060) names the actor; every other read stays released-only.
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid", LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon",
  LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-reader")
workbook <- charToRaw("synthetic workbook")
calls <- list()
options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  calls[[length(calls) + 1L]] <<- list(url = url, body = body)
  if (method == "GET") return(list(status = 200L, body = workbook))
  list(status = 200L, body = charToRaw(jsonlite::toJSON(list(list(dataset_id = legacy_a, order_code = "SYN001", version = 1L,
    storage_path = "c/SYN001/datasets/x/dataset-v1.xlsx", sha256 = digest::digest(workbook, algo = "sha256", serialize = FALSE),
    client_id = client_a)), auto_unbox = TRUE)))
})
rpc_of <- function(...) { calls <<- list(); api_dataset_admin(legacy_a, tempfile(fileext = ".xlsx"), NULL, ...); calls[[1L]] }
reopened <- rpc_of(service, reopen = TRUE)
stopifnot(grepl("/rpc/nexo_dataset_reopen$", reopened$url),
  identical(jsonlite::fromJSON(reopened$body), list(p_dataset_id = legacy_a, p_actor = service$actor)))
stopifnot(grepl("/rpc/nexo_dataset$", rpc_of(service)$url),
  grepl("/rpc/nexo_dataset$", rpc_of(modifyList(service, list(actor = "staff")), reopen = TRUE)$url))
options(lipidomic.admin.http_fetcher = NULL)
cat("PASS a staff rebuild reads with nexo_dataset_reopen naming its actor; fresh loads and odd actors keep nexo_dataset\n")
unlink(root, recursive = TRUE)
