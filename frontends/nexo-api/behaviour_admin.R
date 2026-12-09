# A behaviour open's Admin reads outside the request lock and without blocking the API (decision G8.7, CANDASTRA-16).
# The behaviour lookup, the workbook download and its sha256 run as non-blocking requests (curl's multi interface, polled
# from the event loop with later), so a slow, failing or missing behaviour lookup or download never stalls a lipid request:
# the shared request lock (plumber.R api_exclusive) is held only for the checks before and the install after. A lipid open
# asks the lipid lookup alone, as on lab/main (datasets.R api_dataset_route_open). Answers carry fixed codes only.
# Offline tests inject options(lipidomic.admin.http_fetcher) as for every other Admin read; it is called from the event
# loop, never inside the lock.

# One request; a promise of list(status, body) (POST, at most 64 KiB) or list(status, path) (GET, at most 90 MiB), or
# list(error = TRUE) when it could not be made or exceeded its limit. Never rejects.
api_admin_fetch_async <- function(method, url, headers, body = NULL, timeout = 60) {
  cap <- if (identical(method, "POST")) 64 * 1024 else 90 * 1024^2
  fake <- getOption("lipidomic.admin.http_fetcher")
  if (is.function(fake)) return(promises::promise(function(resolve, reject) later::later(function()
    resolve(tryCatch(fake(method, url, headers, body), error = function(e)
      if (grepl("HTTP error 401", conditionMessage(e), fixed = TRUE)) list(status = 401L) else list(error = TRUE))))))
  promises::promise(function(resolve, reject) {
    path <- tempfile("admin-response-")
    connection <- file(path, "wb")
    received <- 0; over <- FALSE; settled <- FALSE
    finish <- function(x) {
      if (settled) return(invisible())
      settled <<- TRUE
      try(close(connection), silent = TRUE)
      if (is.null(x$path)) unlink(path)
      resolve(x)
    }
    handle <- curl::new_handle()
    curl::handle_setheaders(handle, .list = as.list(headers))
    curl::handle_setopt(handle, url = url, customrequest = method, timeout = timeout, connecttimeout = min(10, timeout),
      followlocation = FALSE, accept_encoding = "gzip", maxfilesize_large = cap)
    if (!is.null(body)) curl::handle_setopt(handle, postfields = body)
    pool <- curl::new_pool()
    curl::multi_add(handle, pool = pool,
      data = function(chunk, final = FALSE) {
        if (over || !length(chunk)) return(invisible())
        if (length(chunk) > cap - received) { over <<- TRUE; return(invisible()) }
        writeBin(chunk, connection)
        received <<- received + length(chunk)
      },
      done = function(response) {
        if (over) return(finish(list(error = TRUE)))
        try(close(connection), silent = TRUE)
        if (identical(method, "POST")) finish(list(status = response$status_code, body = readBin(path, "raw", received)))
        else finish(list(status = response$status_code, path = path))
      },
      fail = function(message) finish(list(error = TRUE)))
    poll <- function() {
      tryCatch(curl::multi_run(timeout = 0, poll = TRUE, pool = pool), error = function(e) finish(list(error = TRUE)))
      if (!settled && length(curl::multi_list(pool))) later::later(poll, 0.05) else if (!settled) finish(list(error = TRUE))
    }
    later::later(poll, 0)
  })
}

# The Admin's REST base and its fixed headers (`authorization`: the person's token, else the lab's reader). NULL when the
# API is not configured for Admin.
api_admin_rest <- function(authorization = NULL) {
  config <- Sys.getenv(c("LIPIDOMIC_ADMIN_SUPABASE_URL", "LIPIDOMIC_ADMIN_ANON_KEY", "LIPIDOMIC_ADMIN_NEXO_TOKEN"))
  if (!nzchar(trimws(config[[1L]])) || !nzchar(trimws(config[[2L]])) || (is.null(authorization) && !nzchar(trimws(config[[3L]]))))
    return(NULL)
  list(base = sub("/+$", "", config[[1L]]), headers = c(apikey = config[[2L]],
    Authorization = authorization %||% paste("Bearer", config[[3L]]), `Content-Profile` = "admin", `Accept-Profile` = "admin",
    `Content-Type` = "application/json"))
}
# A promise of one behaviour lookup's rows: list(rows) or list(error = "<code>") with the codes of api_dataset_admin
# ("admin_auth_required" for a 401 on a person's token, else "admin_datasets_unavailable"). Behaviour lookups answer in
# 15 s or count as failing.
api_behaviour_rpc_async <- function(lookup, body, authorization = NULL) {
  rest <- api_admin_rest(authorization)
  if (is.null(rest)) return(promises::promise_resolve(list(error = "admin_datasets_unavailable")))
  promises::then(api_admin_fetch_async("POST", paste0(rest$base, "/rest/v1/rpc/", lookup), rest$headers,
      as.character(jsonlite::toJSON(body, auto_unbox = TRUE)), timeout = 15), function(r) {
    if (!is.null(authorization) && identical(r$status, 401L)) return(list(error = "admin_auth_required"))
    if (isTRUE(r$error) || !is.raw(r$body) || length(r$status) != 1L || is.na(r$status) || r$status < 200L || r$status >= 300L)
      return(list(error = "admin_datasets_unavailable"))
    rows <- tryCatch(api_json_text(r$body), error = function(e) NULL)
    if (!is.list(rows)) list(error = "admin_datasets_unavailable") else list(rows = rows)
  })
}

# Whether the person with `authorization` may open behaviour dataset `id` now (admin.nexo_behaviour_dataset_for_caller:
# lab staff any built or released version, a client member released, signed and not withdrawn ones only). `expected`:
# list(userId, view, clients) the answer must match (P4 review U12 item 8's rule). A promise of TRUE or FALSE; anything
# but a matching row (a failure included) is FALSE: fail closed (decision G8.3, CANDASTRA-2 and CANDASTRA-3).
api_behaviour_caller_check <- function(id, authorization, expected) {
  if (!"behaviour" %in% names(api_dataset_lookups)) return(promises::promise_resolve(FALSE))
  view <- expected$view %||% if (isTRUE(expected$staff)) "staff" else "client"
  clients <- tolower(unlist(expected$clients %||% expected$clientId %||% character()))
  promises::then(api_behaviour_rpc_async(api_dataset_lookups$behaviour[["caller"]], list(p_dataset_id = id), authorization), function(out) {
    row <- if (length(out$rows) == 1L && is.list(out$rows[[1L]])) out$rows[[1L]] else NULL
    !is.null(row) && identical(tolower(row$dataset_id %||% ""), tolower(id)) && identical(row$caller, expected$userId) &&
      identical(row$caller_view, view) && (view == "staff" || (is.character(row$client_id) && tolower(row$client_id) %in% clients))
  })
}

# A promise of a behaviour version's provenance with its workbook at `path` (checked against the row's sha256), or of
# list(error = <api_dataset_admin_error condition>). `authorization`: a person's token (the caller lookup); else `service`
# (a checkpoint's reopen: the lab's reader for its workspace, or the staff reopen lookup for `service$actor`).
# `preparing`: a person's open that prepares the version (lab/main's F1, datasets.R api_dataset_admin): a client member
# whose client does not prepare is refused it with 403 lab_prepares, after the 404 for no access and before the download.
# The lab-prepared open (the project's settings, CANDASTRA-5) is not a preparation: it opens the board alone.
api_behaviour_admin_fetch <- function(id, path, authorization = NULL, service = NULL, preparing = FALSE) {
  failure <- function(status, error) list(error = structure(list(message = error, call = NULL, status = status, error = error),
    class = c("api_dataset_admin_error", "error", "condition")))
  caller <- !is.null(authorization)
  actor <- if (!caller && is.character(service$actor) && length(service$actor) == 1L &&
      grepl("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", service$actor)) service$actor else NULL
  if (!"behaviour" %in% names(api_dataset_lookups)) return(promises::promise_resolve(failure(404L, "dataset_not_found")))
  lookup <- api_dataset_lookups$behaviour[[if (caller) "caller" else if (!is.null(actor)) "reopen" else "reader"]]
  body <- c(list(p_dataset_id = id), if (!is.null(actor)) list(p_actor = actor))
  text <- function(x) is.character(x) && length(x) == 1L && !is.na(x) && nzchar(x)
  promises::then(api_behaviour_rpc_async(lookup, body, authorization), function(out) {
    # CANDASTRA-14: on a person's open the lipid lookup has already answered no row; a behaviour lookup that is missing or
    # failing is then no row too (dataset_not_found, lab/main's answer), never "Admin unavailable" for a lipid board.
    if (!is.null(out$error)) return(if (identical(out$error, "admin_auth_required")) failure(401L, out$error) else
      if (caller) failure(404L, "dataset_not_found") else failure(503L, "admin_datasets_unavailable"))
    if (!length(out$rows)) return(failure(404L, "dataset_not_found"))
    row <- out$rows[[1L]]
    if (length(out$rows) != 1L || !is.list(row) || !text(row$dataset_id) || tolower(row$dataset_id) != tolower(id) ||
        !text(row$order_code) || !is.numeric(row$version) || length(row$version) != 1L || is.na(row$version) || row$version < 1 ||
        row$version != floor(row$version) || !text(row$storage_path) || !text(row$sha256) || !grepl("^[a-fA-F0-9]{64}$", row$sha256))
      return(failure(503L, "admin_datasets_unavailable"))
    if (caller && (!text(row$caller) || !text(row$client_id) || !text(row$caller_view) || !row$caller_view %in% c("staff", "client")))
      return(failure(503L, "admin_datasets_unavailable"))
    if (!caller) {
      workspace <- tolower(service$workspaces %||% "")
      if (startsWith(workspace, "nexo-client-")) {
        if (!text(row$client_id)) return(failure(503L, "admin_datasets_unavailable"))
        if (tolower(row$client_id) != sub("^nexo-client-", "", workspace)) return(failure(404L, "dataset_not_found"))
      }
    }
    # The order of a person's refusals (datasets.R api_dataset_admin): 404 no access above, the kind (a behaviour row on a
    # behaviour open is the kind asked), then lab_prepares, before anything is downloaded.
    if (caller && isTRUE(preparing) && identical(row$caller_view, "client") && !isTRUE(row$members_prepare))
      return(list(error = tryCatch(api_dataset_lab_prepares(), api_dataset_admin_error = function(e) { e$datasetKind <- "behaviour"; e })))
    segments <- strsplit(row$storage_path, "/", fixed = TRUE)[[1L]]
    if (startsWith(row$storage_path, "/") || any(segments %in% c("", ".", "..")))
      return(failure(503L, "admin_datasets_unavailable"))
    encoded <- paste(vapply(segments, utils::URLencode, character(1), reserved = TRUE, repeated = TRUE), collapse = "/")
    rest <- api_admin_rest()
    if (is.null(rest)) return(failure(503L, "admin_datasets_unavailable"))
    promises::then(api_admin_fetch_async("GET", paste0(rest$base, "/storage/v1/object/authenticated/admin-files/", encoded),
        rest$headers), function(r) {
      if (isTRUE(r$error) || length(r$status) != 1L || is.na(r$status) || r$status >= 500L || r$status < 200L)
        { if (is.character(r$path)) unlink(r$path); return(failure(503L, "admin_datasets_unavailable")) }
      if (r$status >= 300L) { if (is.character(r$path)) unlink(r$path); return(failure(502L, "dataset_integrity_failed")) }
      if (is.raw(r$body)) writeBin(r$body, path) else if (!is.character(r$path) || !file.rename(r$path, path) && !file.copy(r$path, path, overwrite = TRUE))
        return(failure(503L, "admin_datasets_unavailable"))
      if (is.character(r$path)) unlink(r$path)
      if (!identical(digest::digest(file = path, algo = "sha256"), tolower(row$sha256))) {
        unlink(path); return(failure(502L, "dataset_integrity_failed"))
      }
      admin <- list(adminDatasetId = row$dataset_id, orderCode = row$order_code, version = row$version)
      if (caller) admin$openedBy <- list(userId = row$caller, view = row$caller_view, clientId = row$client_id)
      admin$datasetKind <- "behaviour"
      # Decision G8.4 (CANDASTRA-5): whether the client's members prepare (Admin's members_prepare; lab staff do).
      list(admin = admin, membersPrepare = !caller || identical(row$caller_view, "staff") || isTRUE(row$members_prepare))
    })
  })
}

# A pending answer's promise never rejects: an R error becomes list(.error = condition), raised again under the lock.
api_pending_safe <- function(promise) promises::catch(promise, function(e) list(.error = e))
api_pending_raise <- function(out) if (is.list(out) && inherits(out$.error, "condition")) stop(out$.error)
# Runs `expr` in the route's async scope again (a pending answer's continuation runs after the route returned).
api_behaviour_rescope <- function(user, expr) {
  old <- list(async = api_behaviour_job_state$async, user = api_behaviour_job_state$user)
  on.exit({ api_behaviour_job_state$async <- old$async; api_behaviour_job_state$user <- old$user })
  api_behaviour_job_state$async <- TRUE; api_behaviour_job_state$user <- user
  force(expr)
}

# POST /datasets/sessions for an Admin id the lipid lookup did not answer (datasets.R): the behaviour lookup and the
# download run outside the lock; the read is the background reader's (behaviour_job.R); the session is installed under
# the lock once Admin has said again that the person may open the version (CANDASTRA-3).
api_behaviour_admin_open <- function(id, authorization, settings, keep_admin) {
  user <- api_behaviour_job_state$user; async <- api_behaviour_async()
  api_behaviour_job_check(user)
  path <- tempfile("behaviour-admin-", fileext = ".xlsx")
  # A person's open without settings prepares the version (lab/main's lab_prepares for a client member whose client does
  # not prepare: Nexo shows "Waiting for the lab"); with the settings of the dataset's project, the board the lab prepared
  # opens alone (CANDASTRA-5, decision G8.4).
  api_pending(api_pending_safe(api_behaviour_admin_fetch(id, path, authorization, preparing = is.null(settings))), function(out) {
    if (!is.null(out$error)) { unlink(path); stop(out$error) }
    api_pending_raise(out)
    on.exit(unlink(path))
    admin <- out$admin
    keep_admin(admin)
    expected <- admin$openedBy
    recheck <- function() api_behaviour_caller_check(id, authorization, expected)
    open <- function() api_behaviour_session(path, settings, paste0(admin$orderCode, "-v", admin$version, ".xlsx"),
      admin, recheck = recheck, membersPrepare = out$membersPrepare)
    s <- if (async) api_behaviour_rescope(user, open()) else open()
    api_behaviour_wire(api_behaviour_session_response(s))
  })
}

# The collaboration sidecar's open of an Admin id the lipid lookup did not answer: the lab's reader asks the behaviour
# lookup outside the lock; a behaviour row of the project's client answers 422 kind_not_supported (phase P1's answer),
# anything else (no row, another client's, a lookup that cannot answer) lab/main's dataset_not_found. Nothing is read.
api_behaviour_shared_refusal <- function(id, service) {
  lookup <- api_dataset_lookups$behaviour[["reader"]]
  api_pending(api_pending_safe(api_behaviour_rpc_async(lookup, list(p_dataset_id = id))), function(out) {
    row <- if (length(out$rows) == 1L && is.list(out$rows[[1L]])) out$rows[[1L]] else NULL
    workspace <- tolower(service$workspaces %||% "")
    if (!is.null(row) && identical(tolower(row$dataset_id %||% ""), tolower(id)) && (!startsWith(workspace, "nexo-client-") ||
        identical(tolower(row$client_id %||% ""), sub("^nexo-client-", "", workspace)))) api_dataset_kind_refused()
    api_dataset_admin_fail(404L, "dataset_not_found")
  })
}

# Decision G6.2 without a side effect (CANDASTRA-15): whether this caller may start an open now (one at a time per
# caller, a bounded number of readers); the fixed 503 busy otherwise. Nothing is reserved or evicted.
api_behaviour_job_check <- function(user = api_behaviour_job_state$user) {
  user <- user %||% "direct"
  jobs <- ls(api_behaviour_jobs)
  if (any(vapply(jobs, function(k) isTRUE(api_behaviour_jobs[[k]]$open) && identical(api_behaviour_jobs[[k]]$user, user), logical(1))) ||
      length(jobs) >= api_behaviour_job_limit()) api_behaviour_busy()
  invisible(TRUE)
}
# Whether api_session_make_room(strict = TRUE) would find room, without closing anything (CANDASTRA-15): the capacity
# answer when it would not. The session that makes room is closed only when the read one is installed.
api_behaviour_room_check <- function() {
  ids <- ls(api_sessions)
  if (length(ids) < 2L) return(invisible(TRUE))
  closable <- !vapply(ids, function(id) api_session_lease_live(api_sessions[[id]]) || isTRUE(api_sessions[[id]]$dirty), logical(1))
  if (length(ids) - sum(closable) >= 2L)
    stop(structure(list(message = "capacity", call = NULL, liveProjects = api_session_leases()),
      class = c("api_capacity", "error", "condition")))
  invisible(TRUE)
}
