# Opening a behaviour workbook never blocks the API (decision G6.2; P4R2SOL-1, P4R2ASTRA-1). The workbook's validation
# (behaviour_reader.R api_behaviour_read) and the first load of its Cells and Background sheets run in a separate R
# process (callr::r_bg; callr is already the render pool's package, pool.R, and the production unit runs that pool), while
# the API keeps answering other requests. The route answers when the reader is done: the shared request lock
# (plumber.R api_exclusive) is held only for the checks before the read and to install the ready session.
#   - Bounded: at most LIPIDOMIC_API_BEHAVIOUR_JOBS readers at once (default 2, at most 4), each stopped after
#     LIPIDOMIC_API_BEHAVIOUR_TIMEOUT seconds (default 900); one open at a time per caller. Past either bound the
#     request answers a fixed 503 "busy" with Retry-After.
#   - Quiet: the reader's output goes nowhere (stdout and stderr discarded); its answer is the typed 422 payload of a
#     refusal or nothing (any other failure is the fixed xlsx refusal or dataset_unavailable): no R message, and so no
#     workbook text, ever reaches the API's log.
#   - Direct engine calls (tests, tools) outside a route read inline, as before: only a route sets the async scope.
api_behaviour_job_state <- new.env(parent = emptyenv())
api_behaviour_job_state$async <- FALSE
api_behaviour_job_state$user <- NULL
api_behaviour_jobs <- new.env(parent = emptyenv())
api_behaviour_job_limit <- function() {
  n <- suppressWarnings(as.integer(Sys.getenv("LIPIDOMIC_API_BEHAVIOUR_JOBS", "2")))
  if (is.na(n)) 2L else max(1L, min(4L, n))
}
api_behaviour_job_timeout <- function() {
  n <- suppressWarnings(as.numeric(Sys.getenv("LIPIDOMIC_API_BEHAVIOUR_TIMEOUT", "900")))
  if (is.na(n) || n <= 0) 900 else n
}
api_behaviour_busy <- function() stop(structure(list(message = "busy", call = NULL),
  class = c("api_behaviour_busy", "error", "condition")))
# A route's request: reads go to a background reader, one at a time per caller (a digest of the Authorization header:
# the token itself is never kept; no header is one anonymous caller).
api_behaviour_async_scope <- function(req, expr) {
  old <- list(async = api_behaviour_job_state$async, user = api_behaviour_job_state$user)
  on.exit({ api_behaviour_job_state$async <- old$async; api_behaviour_job_state$user <- old$user })
  api_behaviour_job_state$async <- TRUE
  authorization <- tryCatch(api_admin_authorization(req), error = function(e) NULL)
  api_behaviour_job_state$user <- digest::digest(paste("caller", authorization %||% ""), algo = "sha256", serialize = FALSE)
  force(expr)
}
api_behaviour_async <- function() isTRUE(api_behaviour_job_state$async)

# A pending answer: `promise` resolves to the reader's result list(ok, value | payload); `then(out)` runs under the
# request lock (plumber.R api_pending_chain) and gives the route's answer.
api_pending <- function(promise, then) structure(list(promise = promise, then = then), class = "api_pending")
api_pending_map <- function(p, f) {
  if (!inherits(p, "api_pending")) return(f(p))
  then <- p$then
  # A continuation may answer another pending step (an Admin read, then the reader): `f` maps the final answer.
  p$then <- function(out) api_pending_map(then(out), f)
  p
}

# The code a background reader runs (callr resets its environment to the child's global environment): the reader file
# alone, then one task. Never raises: a refusal's payload, or NULL.
api_behaviour_job_main <- function(api_dir, task, args) {
  assign("%||%", function(a, b) if (is.null(a) || (length(a) == 1L && is.na(a))) b else a, envir = globalenv())
  assign("api_run_dir", api_dir, envir = globalenv())
  tryCatch({
    suppressMessages(suppressWarnings(source(file.path(api_dir, "behaviour_reader.R"), local = globalenv())))
    value <- if (identical(task, "read")) {
      d <- get("api_behaviour_read", envir = globalenv())(args$kept, args$kind, args$name, args$kept, finalize = FALSE)
      d$lazy <- as.list(d$lazy)
      d
    } else {
      frame <- get("api_behaviour_sheet_frame", envir = globalenv())
      stats::setNames(lapply(args$sheets, function(sheet) frame(args$lazy, sheet)), args$sheets)
    }
    list(ok = TRUE, value = value)
  }, api_behaviour_error = function(e) list(ok = FALSE, payload = e$payload), error = function(e) list(ok = FALSE, payload = NULL))
}
# Starts (or, for the same key, joins) a background reader; a promise of its result. `open`: an open (one per caller).
api_behaviour_job <- function(key, task, args, open = TRUE) {
  user <- api_behaviour_job_state$user %||% "direct"
  existing <- api_behaviour_jobs[[key]]
  if (!is.null(existing)) {
    if (open) api_behaviour_busy()
    return(existing$promise)   # the same session's sheets: one reader serves every waiting request
  }
  if (open && any(vapply(ls(api_behaviour_jobs), function(k) isTRUE(api_behaviour_jobs[[k]]$open) &&
      identical(api_behaviour_jobs[[k]]$user, user), logical(1)))) api_behaviour_busy()
  if (length(ls(api_behaviour_jobs)) >= api_behaviour_job_limit()) api_behaviour_busy()
  if (!requireNamespace("callr", quietly = TRUE))
    api_abort("api_unavailable", "The behaviour reader is not available on this server.")
  api_dir <- if (exists("api_run_dir")) api_run_dir else normalizePath("frontends/nexo-api")
  proc <- callr::r_bg(api_behaviour_job_main, list(api_dir, task, args), stdout = NULL, stderr = NULL,
    system_profile = FALSE, user_profile = FALSE, supervise = TRUE, package = FALSE)
  started <- Sys.time()
  job <- list(user = user, open = open, proc = proc)
  job$promise <- promises::promise(function(resolve, reject) {
    finish <- function(out) {
      if (exists(key, api_behaviour_jobs, inherits = FALSE)) rm(list = key, envir = api_behaviour_jobs)
      resolve(out)
    }
    poll <- function() {
      if (proc$is_alive()) {
        if (as.numeric(difftime(Sys.time(), started, units = "secs")) > api_behaviour_job_timeout()) {
          tryCatch(proc$kill(), error = function(e) NULL)
          finish(list(ok = FALSE, payload = NULL))
        } else later::later(poll, 0.1)
        return(invisible())
      }
      out <- tryCatch(proc$get_result(), error = function(e) NULL)
      if (!is.list(out) || !is.logical(out$ok)) out <- list(ok = FALSE, payload = NULL)
      finish(out)
    }
    later::later(poll, 0.1)
  })
  api_behaviour_jobs[[key]] <- job
  job$promise
}
# A reader's refusal as the route's typed error (its payload: fixed texts and codes only), or `otherwise`.
api_behaviour_job_refusal <- function(out, otherwise) {
  p <- out$payload
  if (is.list(p) && is.character(p$reason) && is.character(p$message))
    stop(structure(list(message = p$message, call = NULL, payload = p),
      class = c("api_behaviour_error", "api_dataset_choices", "error", "condition")))
  otherwise()
}
