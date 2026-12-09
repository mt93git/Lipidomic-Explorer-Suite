source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("json_text.R")) "." else "frontends/nexo-api", "json_text.R"))
# The explicit root form also supports isolated tests; no-argument stores are cached.
api_store <- local({
  stores <- new.env(parent = emptyenv())
  function(root = Sys.getenv("LIPIDOMIC_STORAGE_DIR", Sys.getenv("LIPIDOMIC_API_CHECKPOINT_DIR"))) {
    if (!nzchar(root)) api_abort("api_unavailable", "Checkpoint storage directory is not configured.")
    key <- normalizePath(path.expand(root), mustWork = FALSE)
    if (!exists(key, stores, inherits = FALSE)) stores[[key]] <- api_store_files(key)
    stores[[key]]
  }
})
api_workspace <- function() api_storage_project(Sys.getenv("LIPIDOMIC_API_WORKSPACE", "nexo-pilot"))
# Store per client (docs/integration/nexo-store-scope.md). `caller` is api_admin_caller(): NULL while the switch is off
# (the shared workspace and the legacy folder, as before), else list(staff, clients). Staff keep today's workspace;
# a client member reads the workspaces of its clients and never the folder.
api_client_workspace <- function(client_id) api_storage_project(paste0("nexo-client-", tolower(client_id)))
api_caller_member <- function(caller) !is.null(caller) && !isTRUE(caller$staff)
api_caller_workspaces <- function(caller) if (isTRUE(caller$service)) caller$workspaces else if (api_caller_member(caller))
  vapply(caller$clients, api_client_workspace, character(1), USE.NAMES = FALSE) else api_workspace()
# A session saves where it came from: a member's dataset or a checkpoint of a client workspace keep that workspace.
api_session_workspace <- function(s, caller) if (is.null(caller)) api_workspace() else s$workspace %||% api_workspace()
api_scope_allow <- function(caller, workspace) {
  if (api_caller_member(caller) && !workspace %in% api_caller_workspaces(caller))
    api_abort("api_forbidden_scope", "This session belongs to a workspace you cannot save into.")
  invisible(workspace)
}
# Review 2 (docs/admin/nexo-client-enable-checklist.md): every new checkpoint records the dataset its data comes from
# (source_dataset_id next to the ZIP). The session's Admin dataset (or Nexo upload), else the source the collaboration
# sidecar named for it, else the one recorded on the checkpoint it was restored from; NULL when none is known.
api_storage_upload <- function(id) exists("api_upload_id", mode = "function") && isTRUE(api_upload_id(id))
api_checkpoint_source_id <- function(s) {
  for (id in list(s$dataset$adminDatasetId, s$collabSource, s$checkpointSource))
    if (is.character(id) && length(id) == 1L && !is.na(id) && (api_storage_upload(id) ||
        grepl("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", id))) return(id)
  NULL
}
# Whether `caller` may have stored checkpoint `x` (its raw record) by its source. Lab staff, the switch off (NULL) and the
# sidecar's service identity (which authorises the person itself, api_checkpoint_session) keep every checkpoint of
# their scope. A client member only one whose recorded source passes the client rule (caller$sourceAllowed: Admin's
# nexo_dataset_for_caller with that member's token, released and pseudonymised) or is an upload of its workspace; one
# without a recorded source (saved before Review 2) is lab staff's.
# kind (CANDASTRA-13): a lipid checkpoint asks the lipid lookup alone, exactly as on lab/main; a behaviour one (its stored
# ZIP names the behaviour member, api_checkpoint_kind, looked at only while the behaviour lookups are registered) asks the
# behaviour lookup alone, now (CANDASTRA-2, decision G8.3: never a cached answer), and a behaviour lookup that cannot answer
# leaves that checkpoint out (fail closed), never the others.
api_checkpoint_source_allowed <- function(x, caller, workspace = NULL, kind = NULL, fresh = TRUE) {
  if (!api_caller_member(caller) || isTRUE(caller$service)) return(TRUE)
  source <- x$source_dataset_id
  if (!is.character(source) || length(source) != 1L || is.na(source)) return(FALSE)
  if (api_storage_upload(source)) return(TRUE)
  if (!is.function(caller$sourceAllowed)) return(FALSE)
  kind <- kind %||% api_checkpoint_kind(workspace, x)
  if (identical(kind, "behaviour"))
    return(isTRUE(tryCatch(api_source_ask(caller$sourceAllowed, source, "behaviour", fresh), api_dataset_admin_error = function(e) FALSE)))
  isTRUE(api_source_ask(caller$sourceAllowed, source, "lipidomics"))
}
# api_admin_dataset_allowed with the kind and freshness (a replacement that does not take them is asked as before).
api_admin_allowed_ask <- function(id, authorization, caller, kind = NULL, fresh = FALSE) {
  f <- api_admin_dataset_allowed
  if (all(c("kinds", "fresh") %in% names(formals(f))))
    f(id, authorization, caller, kinds = kind %||% names(api_dataset_lookups), fresh = fresh) else f(id, authorization, caller)
}
# A caller's source rule with the kind and freshness when it takes them (a one-argument rule asks as it always did).
api_source_ask <- function(f, source, kind, fresh = FALSE) if (length(formals(f)) >= 3L) f(source, kind, fresh) else f(source)
# A stored record's kind: "behaviour" when its ZIP names the behaviour member, else "lipidomics". Only while the behaviour
# lookups are registered or the behaviour setting is on (otherwise every record is lipid, as on lab/main, and nothing is read).
api_checkpoint_kind <- function(workspace, x) {
  if (is.null(workspace) || !(api_storage_behaviour_on() || (exists("api_dataset_lookups") && "behaviour" %in% names(api_dataset_lookups)))) return("lipidomics")
  path <- tryCatch(api_store()$path(workspace, x$id), error = function(e) NULL)
  if (is.character(path) && exists("api_behaviour_checkpoint_is", mode = "function") && api_behaviour_checkpoint_is(path))
    "behaviour" else "lipidomics"
}
# Decision G8.3 (CANDASTRA-1): the shared mode (no caller: LIPIDOMIC_ADMIN_REQUIRE_USER unset) never offers a checkpoint of an
# Admin behaviour version while the behaviour setting is on (lab staff saved it, possibly of an unsigned version, and anyone
# is the lab here): left out of the list and answered as unknown. A staff upload's is the lab's, as a lipid upload's.
# With the setting off nothing is looked at (lab/main).
# The behaviour switch, read here so the lipid checkpoint paths never depend on datasets.R being loaded (decision G1):
# the same variable and default as api_behaviour_setting in datasets.R and the sidecar (G8.2).
api_storage_behaviour_on <- function() identical(Sys.getenv("LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS"), "1")
api_checkpoint_shared_ok <- function(x, caller, workspace) {
  if (!is.null(caller) || !api_storage_behaviour_on()) return(TRUE)
  source <- x$source_dataset_id
  admin <- is.character(source) && length(source) == 1L && !is.na(source) && !api_storage_upload(source) &&
    grepl("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", source)
  !admin || !identical(api_checkpoint_kind(workspace, x), "behaviour")
}
# The caller of a person's checkpoint route: api_admin_caller, a member's with the client rule on its own token.
api_checkpoint_caller <- function(req) {
  authorization <- api_admin_authorization(req)
  caller <- api_admin_caller(authorization)
  if (api_caller_member(caller)) {
    caller$sourceAllowed <- function(id, kind = NULL, fresh = FALSE) api_admin_allowed_ask(id, authorization, caller, kind, fresh)
    # The end of an in-flight behaviour reopen asks Admin again, outside the request lock (behaviour.R, CANDASTRA-3).
    caller$sourceRecheck <- function(id) api_behaviour_caller_check(id, authorization, caller)
  }
  caller
}
api_checkpoint_record <- function(x, source = "store") c(list(id = x$id, name = x$name,
  sizeBytes = x$size_bytes, sha256 = x$sha256, createdAt = x$created_at, source = source), if (isTRUE(x$version)) list(version = TRUE))
# A member's records name their client.
api_checkpoint_scoped_record <- function(x, workspace) {
  record <- api_checkpoint_record(x)
  if (startsWith(workspace, "nexo-client-")) record$clientId <- sub("^nexo-client-", "", workspace)
  record
}
api_checkpoint_folder <- function() {
  dir <- Sys.getenv("LIPIDOMIC_API_CHECKPOINT_DIR")
  if (!nzchar(dir)) return(character())
  paths <- list.files(dir, pattern = "[.]zip$", full.names = TRUE)
  paths[!dir.exists(paths)]
}
api_checkpoint_stored <- function(workspace = api_workspace()) {
  root <- Sys.getenv("LIPIDOMIC_STORAGE_DIR", Sys.getenv("LIPIDOMIC_API_CHECKPOINT_DIR"))
  if (!nzchar(root)) return(list())
  api_store()$list(workspace)
}
api_checkpoint_list <- function(caller = NULL) {
  if (api_caller_member(caller)) {
    records <- unlist(lapply(api_caller_workspaces(caller), function(workspace)
      lapply(Filter(function(x) api_checkpoint_source_allowed(x, caller, workspace), api_checkpoint_stored(workspace)),
        api_checkpoint_scoped_record, workspace)), recursive = FALSE)
    if (!length(records)) return(list())
    return(records[order(vapply(records, `[[`, character(1), "createdAt"), decreasing = TRUE)])
  }
  records <- lapply(Filter(function(x) api_checkpoint_shared_ok(x, caller, api_workspace()), api_checkpoint_stored()), api_checkpoint_record)
  hashes <- vapply(records, `[[`, character(1), "sha256")
  for (path in api_checkpoint_folder()) {
    sha <- digest::digest(file = path, algo = "sha256")
    if (sha %in% hashes) next
    info <- file.info(path)
    records[[length(records) + 1L]] <- list(id = sub("[.]zip$", "", basename(path)),
      name = sub("[.]zip$", "", basename(path)), sizeBytes = unname(info$size), sha256 = sha,
      createdAt = format(info$mtime, "%Y-%m-%dT%H:%M:%OS6Z", tz = "UTC"), source = "folder")
  }
  records
}
# Outside the caller's scope is "Unknown checkpoint." (404), the same answer as an id that does not exist.
api_checkpoint_resolve <- function(id, caller = NULL, workspace = NULL) {
  if (!is.character(id) || length(id) != 1L || is.na(id) || !nzchar(id) ||
      grepl("[/\\\\]", id) || grepl("..", id, fixed = TRUE) || grepl("[[:cntrl:]]", id))
    api_abort("api_bad_request", "Invalid checkpointId.")
  # W4e second review (ASTR11): a workspace named outside the caller's scope is not found, as an unknown id.
  workspaces <- if (is.null(workspace)) api_caller_workspaces(caller) else api_storage_project(workspace)
  if (!is.null(workspace) && api_caller_member(caller) && !workspaces %in% api_caller_workspaces(caller))
    api_abort("api_not_found", "Unknown checkpoint.")
  for (workspace in workspaces) {
    matches <- Filter(function(x) identical(x$id, id) && api_checkpoint_shared_ok(x, caller, workspace) &&
      api_checkpoint_source_allowed(x, caller, workspace), api_checkpoint_stored(workspace))
    if (length(matches)) return(list(path = api_store()$load(workspace, id),
      record = api_checkpoint_scoped_record(matches[[1L]], workspace), workspace = workspace,
      source = matches[[1L]]$source_dataset_id))
  }
  # The folder belongs to the staff workspace: staff and a collab service for that workspace see it, members never.
  folder <- !api_caller_member(caller) || isTRUE(caller$service)
  paths <- if (!folder || !api_workspace() %in% workspaces) character() else api_checkpoint_folder()
  found <- paths[sub("[.]zip$", "", basename(paths)) == id]
  if (length(found)) return(list(path = found[[1L]], record = list(id = id, name = id, source = "folder"),
    workspace = api_workspace()))
  api_abort("api_not_found", "Unknown checkpoint.")
}
api_checkpoint_path <- function(id, caller = NULL) api_checkpoint_resolve(id, caller)$path
api_checkpoint_delete <- function(id, caller = NULL, workspace = NULL) {
  x <- api_checkpoint_resolve(id, caller, workspace)
  if (identical(x$record$source, "folder")) api_abort("api_method_not_allowed", "Folder checkpoints are read-only.")
  api_store()$delete(x$workspace, id)
  list(ok = TRUE)
}
# GET /checkpoints/<id>/source (Review U12, item 2): the source R recorded for a checkpoint of the service identity's
# workspace, for the collaboration sidecar's project creation when its own version row is gone (it then authorises the
# person against this source). The sidecar only; NULL when none was recorded; outside the workspace: not found.
api_checkpoint_source_answer <- function(id, service) {
  if (!isTRUE(service$service)) api_abort("api_forbidden_scope", "Checkpoint sources are for the collaboration sidecar.")
  list(checkpointId = id, source = api_checkpoint_resolve(id, service, service$workspaces)$source)
}
# POST /sessions with checkpointId. Switch on, the session keeps the workspace it came from; a clean session of
# another workspace with the same bytes is left to its tab (marked dirty, so the open below starts a fresh one).
api_checkpoint_session <- function(id, caller = NULL, workspace = NULL, collab = NULL) {
  x <- api_checkpoint_resolve(id, caller, workspace)
  # Review 2: the sidecar authorises the person against the source it names, so a checkpoint whose source R recorded
  # opens only with that source named; otherwise 409 checkpoint_source tells the sidecar which one to authorise.
  if (!is.null(collab) && !is.null(x$source) && !identical(tolower(collab$source %||% ""), tolower(x$source)))
    stop(structure(list(message = "This checkpoint opens only with the source it was saved from.", call = NULL, source = x$source),
      class = c("api_checkpoint_source", "error", "condition")))
  if (!is.null(collab) || is.null(caller)) {
    # The stored record's source and workspace go with the path: a behaviour checkpoint fetches its workbook for them.
    context <- list(source = x$source, workspace = x$workspace)
    s <- if (is.null(collab)) api_session_for_checkpoint(x$path, context = context) else api_session_for_checkpoint(x$path, collab, context)
    # A behaviour reopen read by a background reader (behaviour_job.R) is pending: the same marks once it is installed.
    pending_map <- if (exists("api_pending_map", mode = "function")) api_pending_map else function(p, f) f(p)
    return(pending_map(s, function(s) {
      s$lineage <- id
      if (!is.null(x$source)) s$checkpointSource <- x$source
      if (is.null(collab)) s$restored <- TRUE
      s
    }))
  }
  sha <- digest::digest(file = x$path, algo = "sha256")
  # Lipid sessions only: a behaviour reopen finds its session by workspace and source (behaviour.R), so a behaviour
  # session of another workspace is never marked (P4R2ASTRA-15: a false dirty flag changes reuse and capacity).
  for (sid in ls(api_sessions)) {
    other <- api_sessions[[sid]]
    if (!identical(other$datasetKind, "behaviour") && identical(other$sha256, sha) &&
        !identical(other$workspace %||% api_workspace(), x$workspace)) other$dirty <- TRUE
  }
  # P4SOL-9: the session is opened for the record's workspace and source (the client's), not assigned them afterwards.
  # Lab staff reopen a behaviour checkpoint through the staff reopen lookup (P4R2ASTRA-16: a withdrawn source too).
  actor <- if (isTRUE(caller$staff) && is.character(caller$userId) && length(caller$userId) == 1L) caller$userId else NULL
  # A client member's behaviour reopen asks Admin again once its workbook is read (CANDASTRA-3) and says whether the
  # client's members prepare (CANDASTRA-5); both are read by behaviour.R only.
  member <- api_caller_member(caller) && !isTRUE(caller$service)
  recheck <- if (member && is.character(x$source) && !api_storage_upload(x$source) && is.function(caller$sourceRecheck))
    function() caller$sourceRecheck(x$source)
  client <- if (startsWith(x$workspace, "nexo-client-")) sub("^nexo-client-", "", x$workspace) else NA_character_
  prepares <- !member || isTRUE(caller$membersPrepare[[match(client, caller$clients)]])
  s <- api_session_for_checkpoint(x$path, context = list(source = x$source, workspace = x$workspace, actor = actor,
    recheck = recheck, membersPrepare = prepares))
  pending_map <- if (exists("api_pending_map", mode = "function")) api_pending_map else function(p, f) f(p)
  pending_map(s, function(s) {
    s$workspace <- x$workspace
    s$lineage <- id
    if (!is.null(x$source)) s$checkpointSource <- x$source
    # Review U12, item 2: every later request on this session checks the recorded source again (session.R api_session_get).
    s$restored <- TRUE
    s
  })
}
# Team's validated board with the cards only Nexo draws back in place (nexo_store.R api_canvas_split).
api_canvas_current <- function(s) {
  if (identical(s$datasetKind, "behaviour")) return(s$canvas)
  state <- api_read(s, s$domain$userData$team_canvas_export())
  if (is.null(state) && length(s$nexo_cards)) state <- list(version = "1", libraryHidden = FALSE, nodes = list())
  api_canvas_join(state, s$nexo_cards)
}
api_canvas_validate <- function(s, token, state) {
  if (identical(s$datasetKind, "behaviour")) return(api_behaviour_canvas_validate(s, token, state))
  if (!is.character(token) || length(token) != 1L || is.na(token) ||
      !grepl("^[A-Za-z0-9_.:-]{1,160}$", token)) api_abort("api_bad_request", "Invalid canvas checkpoint token.")
  # Team validates the board without the cards it does not list; those get Team's checks one by one (nexo_store.R).
  split <- api_canvas_split(state); state <- split$state
  cards <- tryCatch(api_nexo_cards_check(split$cards, state), error = identity)
  if (inherits(cards, "error")) return(list(ok = FALSE, message = conditionMessage(cards), state = api_canvas_current(s)))
  started <- Sys.time()
  # Remove old acknowledgements for this token: retries must receive a fresh ACK,
  # even when the bounded bus log rolls over during the flush.
  s$bus$log <- Filter(function(x) !(identical(x$type, "team-canvas-state-ack") &&
    identical(x$message$token, token)), s$bus$log)
  api_inputs(s, team_canvas_state = list(token = token, state = state))
  api_flush(s)
  replies <- Filter(function(x) identical(x$token, token), s$bus$messages("team-canvas-state-ack"))
  reply <- if (length(replies)) tail(replies, 1L)[[1L]] else
    list(ok = FALSE, message = "No fresh canvas acknowledgement received.")
  accepted <- api_read(s, s$domain$userData$team_canvas_acked_token())
  ok <- isTRUE(reply$ok) && identical(accepted, token) &&
    as.numeric(difftime(Sys.time(), started, units = "secs")) < 120
  if (ok) s$nexo_cards <- cards
  current <- api_canvas_current(s)
  if (ok) s$canvas <- current
  list(ok = ok, message = if (ok || !isTRUE(reply$ok)) reply$message else
    "Canvas acknowledgement expired or no longer matches.", state = current)
}
# Team appends team-project-records-v1.json after export_session_path
# (project_library.R); Nexo carries the opened checkpoint's records unchanged.
api_project_records_append <- function(path, bytes) {
  if (is.null(bytes)) return(invisible(FALSE))
  member <- "team-project-records-v1.json"
  stage <- tempfile("nexo-records-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  writeBin(bytes, file.path(stage, member))
  zip::zip_append(path, files = member, root = stage)
  invisible(TRUE)
}
# Team's exporter can only collect mounted inputs. Nexo does not mount every Team
# panel; carry untouched archived inputs, including explicit NULLs, through save.
api_checkpoint_preserve_inputs <- function(path, s) {
  if (!length(s$archived_inputs) && is.null(s$archived_qc_decisions)) return(invisible(path))
  stage <- tempfile("nexo-state-"); dir.create(stage)
  on.exit(unlink(stage, recursive = TRUE))
  zip::unzip(path, files = "state.json", exdir = stage)
  member <- file.path(stage, "state.json")
  state <- jsonlite::read_json(member, simplifyVector = FALSE)
  archived <- s$archived_inputs %||% list()
  untouched <- setdiff(names(archived), s$changed_inputs %||% character())
  state$inputs[untouched] <- archived[untouched]
  # Explicit edits must also survive Team's filtering of UI-only inputs.
  for (id in intersect(names(archived), s$changed_inputs %||% character()))
    state$inputs[id] <- list(api_read(s, s$mock$input[[id]]))
  # Nexo has no QC decision editor/bridge. Team rebuilds outliers from external
  # settings, which need not contain the separately archived decision history.
  if (!is.null(s$archived_qc_decisions)) state$outliers$qc_decisions <- s$archived_qc_decisions
  jsonlite::write_json(state, member, auto_unbox = TRUE, digits = 17, null = "null")
  zip::zip_append(path, "state.json", root = stage)
  invisible(path)
}
# settings: a behaviour session's settings carried by the save (NULL keeps the session's); a lipid session has none.
api_checkpoint_save <- function(s, label, canvas, nexo = s$nexo, caller = NULL, collab = FALSE, settings = NULL) {
  # A behaviour session saves its own checkpoint (behaviour.R): never Team's export or canvas validation.
  if (identical(s$datasetKind, "behaviour")) return(api_behaviour_checkpoint_save(s, label, canvas, nexo, caller, collab, settings))
  project <- api_scope_allow(caller, api_session_workspace(s, caller))
  api_storage_label(label)
  if (!is.list(canvas)) api_abort("api_bad_request", "Expected canvas with token and state.")
  validated <- api_canvas_validate(s, canvas$token, canvas$state)
  if (!isTRUE(validated$ok)) api_abort("api_conflict", validated$message)
  nexo <- api_nexo_check(nexo)
  tmp <- tempfile(fileext = ".zip"); on.exit(unlink(tmp))
  tryCatch(api_read(s, s$shared$export_session_path(tmp)), error = function(e) {
    if (inherits(e, "session_lost")) stop(e)
    api_abort("api_unprocessable", conditionMessage(e))
  })
  api_checkpoint_preserve_inputs(tmp, s)
  api_project_records_append(tmp, s$project_records)
  api_cohort_append(tmp, s)
  previous <- s$nexo; s$nexo <- nexo
  tryCatch(api_nexo_append(tmp, s), error = function(e) { s$nexo <- previous; stop(e) })
  store <- api_store()
  record <- store$save(project, tmp, label,
    lineage = if (identical(label, "autosave")) s$lineage else NULL, collab = collab, source = api_checkpoint_source_id(s))
  # The live session now equals the checkpoint just written: reopening it may reuse
  # this session, reopening the one it came from opens that file fresh.
  s$sha256 <- record$sha256; s$dirty <- FALSE
  if (identical(label, "autosave") && !isTRUE(record$collab)) {
    autosaves <- Filter(function(x) identical(x$name, "autosave") && !isTRUE(x$collab) &&
      identical(x$lineage, record$lineage), store$list(project))
    if (length(autosaves) > 5L) for (x in autosaves[-seq_len(5L)]) store$delete(project, x$id)
  }
  c(if (is.null(caller)) api_checkpoint_record(record) else api_checkpoint_scoped_record(record, project), list(near_limit = api_project_records_near_limit(s$project_records)))
}
api_checkpoint_upload <- function(req) {
  parts <- req$body
  part <- function(name) {
    found <- Filter(function(x) is.list(x) && identical(x$name, name), parts)
    if (length(found) > 1L) api_abort("api_bad_request", paste("Duplicate multipart field:", name))
    if (length(found)) found[[1L]] else NULL
  }
  file <- part("file")
  if (is.null(file) || !is.raw(file$value)) api_abort("api_bad_request", "Expected multipart file field.")
  if (length(file$value) > 90 * 1024^2) api_abort("api_too_large", "Checkpoint exceeds 90 MiB.")
  label_part <- part("label")
  label <- if (is.null(label_part)) sub("[.]zip$", "", basename(file$filename %||% "upload")) else
    rawToChar(label_part$value)
  api_storage_label(label)
  tmp <- tempfile(fileext = ".zip"); on.exit(unlink(tmp))
  writeBin(file$value, tmp)
  # A behaviour checkpoint gets its own envelope check, never Team's archive reader.
  # Its record names the manifest's Admin dataset as its source, the one identity a reopen accepts (behaviour.R).
  if (exists("api_behaviour_checkpoint_is", mode = "function") && api_behaviour_checkpoint_is(tmp)) {
    checkpoint <- api_behaviour_checkpoint_read(tmp)
    return(api_checkpoint_record(api_store()$save(api_workspace(), tmp, label, source = checkpoint$dataset$adminDatasetId)))
  }
  archive <- tryCatch(read_session_archive(tmp, include_team_canvas = TRUE),
    error = function(e) api_abort("api_unprocessable", conditionMessage(e)))
  on.exit(unlink(archive$directory, recursive = TRUE), add = TRUE)
  api_checkpoint_record(api_store()$save(api_workspace(), tmp, label))
}

# Top-bar parity with Team autosave: records are retained verbatim by Nexo.
# Count the same JSON nodes as team_project_records_nodes, rather than ZIP bytes.
api_project_records_near_limit <- function(bytes) {
  if (is.null(bytes) || !length(bytes)) return(FALSE)
  record <- tryCatch(api_json_text(bytes), error = function(e) NULL)
  if (is.null(record)) return(FALSE)
  nodes <- 0L
  walk <- function(x) { nodes <<- nodes + length(x); if (is.list(x)) for (v in x) walk(v) }
  walk(record)
  nodes > 80000L
}
