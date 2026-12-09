# Untrusted JSON is parsed as text only (json_text.R; P4R2ASTRA-4: never a file name or URL).
if (!exists("api_json_text", mode = "function"))
  source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("json_text.R")) "." else "frontends/nexo-api", "json_text.R"))
# Nexo's own checkpoint member. Team's canvas validator (team_canvas_object,
# R/frontends/team/canvas_state.R) rejects any key it does not know, so styling that goes
# beyond Team (axis ranges, log scales, weights, reference lines...) is kept here instead,
# keyed by node id. Team's archive reader opens only the members it knows
# (R/utils_session_archive.R), so Team still opens the checkpoint and draws its own version
# of each card. The API checks the envelope only; the client validates the style itself.
api_nexo_member <- "nexo-canvas-v1.json"
api_nexo_limit <- 2 * 1024^2

api_nexo_json <- function(x)
  as.character(jsonlite::toJSON(x, auto_unbox = TRUE, null = "null", na = "null", digits = NA))

api_nexo_check <- function(x) {
  if (is.null(x)) return(NULL)
  bad <- function(msg) api_abort("api_bad_request", msg)
  if (!is.list(x) || is.null(names(x))) bad("Nexo canvas must be a JSON object.")
  if (!identical(as.numeric(x$version), 1)) bad("Unsupported Nexo canvas version.")
  nodes <- x$nodes
  if (!is.list(nodes) || (length(nodes) && (is.null(names(nodes)) || any(!nzchar(names(nodes))))))
    bad("Nexo canvas nodes must be an object keyed by node id.")
  if (!length(nodes)) x$nodes <- structure(list(), names = character())
  if (nchar(api_nexo_json(x), type = "bytes") > api_nexo_limit) bad("Nexo canvas exceeds 2 MiB.")
  x
}

# What a save request means for the member: absent keeps the session's, null clears it.
api_nexo_from_body <- function(body, s)
  if ("nexo" %in% names(body)) api_nexo_check(body$nexo) else s$nexo

api_nexo_append <- function(path, s) {
  member <- api_nexo_with_cards(s$nexo, s$nexo_cards)
  if (is.null(member)) return(invisible(FALSE))
  stage <- tempfile("nexo-canvas-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  writeLines(api_nexo_json(member), file.path(stage, api_nexo_member), useBytes = TRUE)
  zip::zip_append(path, files = api_nexo_member, root = stage)
  invisible(TRUE)
}

# A missing, oversized or broken member is ignored: it must never block opening the checkpoint.
api_nexo_read <- function(zip) tryCatch({
  entries <- zip::zip_list(zip)
  if (!api_nexo_member %in% entries$filename) return(NULL)
  size <- entries$uncompressed_size[match(api_nexo_member, entries$filename)]
  if (!is.finite(size) || size > api_nexo_limit) return(NULL)
  con <- unz(zip, api_nexo_member); on.exit(close(con))
  api_nexo_check(api_json_text(paste(readLines(con, warn = FALSE), collapse = "\n")))
}, error = function(e) NULL)

# Cards only Nexo draws. Team's canvas table does not list their source (today the longitudinal Significance Ledger,
# which only the API process adds to the longitudinal family: catalog.R) and Team's validator refuses a canvas node whose
# instance has a source it does not list (team_plot_instance_validate), so a checkpoint holding one would not open in
# Team. Such a card never reaches Team's canvas: the API hands Team the board without it and without its figure page
# items, checks it with Team's own validator as a one-card board (this process lists the source), keeps it as s$nexo_cards
# and, on save, in this member under "cards" (the node, its place in the node list, its tab, its figure order and page
# items). Every board the API answers with, and a reopened checkpoint, has it back in place. Team's live module instance
# does not depend on the canvas, so the card keeps drawing through the same module output.
api_nexo_card_sources <- "longitudinal_tab-ledger_table"
api_nexo_card_node <- function(node) is.list(node) && is.list(node$instance) && is.character(node$instance$source) &&
  length(node$instance$source) == 1L && node$instance$source %in% api_nexo_card_sources
api_nexo_ids <- function(x) if (is.list(x)) as.character(unlist(Filter(function(v) is.character(v) && length(v) == 1L, x))) else character()
# The board as sent (unvalidated) -> list(state = the board for Team, cards = Nexo's cards).
api_canvas_split <- function(state) {
  if (!is.list(state) || !is.list(state$nodes) || !length(state$nodes)) return(list(state = state, cards = list()))
  ours <- vapply(state$nodes, api_nexo_card_node, logical(1))
  if (!any(ours)) return(list(state = state, cards = list()))
  tabs <- if (is.list(state$tabs)) state$tabs else list()
  cards <- lapply(which(ours), function(at) {
    node <- state$nodes[[at]]; id <- node$id
    tab <- NULL
    for (t in if (is.list(tabs$tabs)) tabs$tabs else list()) if (is.list(t) && id %in% api_nexo_ids(t$nodes)) { tab <- t$id; break }
    order <- match(id, api_nexo_ids(tabs$figure$order))
    items <- Filter(function(x) is.list(x) && identical(x$nodeId, id), if (is.list(state$document)) state$document$items else list())
    Filter(Negate(is.null), list(node = node, at = at - 1L, tab = tab, order = if (!is.na(order)) order - 1L,
      deselected = if (id %in% api_nexo_ids(tabs$figure$deselected)) TRUE, items = if (length(items)) items))
  })
  ids <- vapply(state$nodes[ours], function(n) if (is.character(n$id) && length(n$id) == 1L) n$id else "", character(1))
  state$nodes <- state$nodes[!ours]
  # Team refuses a figure page item whose card it does not hold; its tabs drop unknown ids by themselves.
  if (is.list(state$document) && is.list(state$document$items))
    state$document$items <- Filter(function(x) !(is.list(x) && isTRUE(x$nodeId %in% ids)), state$document$items)
  list(state = state, cards = unname(cards))
}
# Team's own checks on each card, as a one-card board with its page items on the board's page: the validated node and
# items. strict = FALSE (a reopened member) drops a card that fails instead of refusing; the member never blocks a reopen.
api_nexo_cards_check <- function(cards, state, strict = TRUE) {
  team_ids <- vapply(if (is.list(state)) state$nodes else list(), function(n) as.character(n$id %||% ""), character(1))
  out <- list(); seen <- character()
  for (card in if (is.list(cards)) cards else list()) {
    checked <- tryCatch({
      if (!is.list(card) || !api_nexo_card_node(card$node)) stop("Invalid Nexo canvas card.", call. = FALSE)
      document <- if (is.list(state) && is.list(state$document) && length(card$items)) c(state$document[setdiff(names(state$document), "items")], list(items = card$items))
      valid <- team_canvas_validate(c(list(version = "1", libraryHidden = FALSE, nodes = list(card$node)), if (!is.null(document)) list(document = document)))
      id <- valid$nodes[[1L]]$id
      if (id %in% c(team_ids, seen)) stop("Invalid or duplicate canvas plot identifier.", call. = FALSE)
      tab <- if (is.character(card$tab) && length(card$tab) == 1L) card$tab
      index <- function(x) if (is.numeric(x) && length(x) == 1L && is.finite(x) && x >= 0) as.integer(x)
      Filter(Negate(is.null), list(node = valid$nodes[[1L]], at = index(card$at), tab = tab, order = index(card$order),
        deselected = if (isTRUE(card$deselected)) TRUE, items = if (length(valid$document$items)) valid$document$items))
    }, error = function(e) if (strict) stop(e) else NULL)
    if (!is.null(checked)) { out <- c(out, list(checked)); seen <- c(seen, checked$node$id) }
  }
  if (length(team_ids) + length(out) > team_canvas_limits$nodes) {
    if (strict) stop("A canvas supports at most 40 figures.", call. = FALSE)
    out <- utils::head(out, max(0L, team_canvas_limits$nodes - length(team_ids)))
  }
  out
}
# Team's board (validated) with Nexo's cards back in place.
api_canvas_join <- function(state, cards) {
  if (!length(cards) || !is.list(state)) return(state)
  have <- vapply(state$nodes %||% list(), function(n) as.character(n$id %||% ""), character(1))
  cards <- Filter(function(card) !card$node$id %in% have, cards)
  place <- function(x, value, at) append(if (is.list(x)) x else list(), list(value), after = min(at %||% .Machine$integer.max, length(x)))
  for (card in cards[order(vapply(cards, function(c) c$at %||% .Machine$integer.max, numeric(1)))])
    state$nodes <- place(state$nodes, card$node, card$at)
  tabs <- state$tabs
  if (is.list(tabs) && is.list(tabs$tabs) && length(tabs$tabs)) {
    ids <- vapply(tabs$tabs, function(t) as.character(t$id %||% ""), character(1))
    for (card in cards) {
      k <- match(card$tab %||% "", ids); if (is.na(k)) k <- 1L
      tabs$tabs[[k]]$nodes <- c(tabs$tabs[[k]]$nodes, list(card$node$id))
      if (isTRUE(card$deselected)) tabs$figure$deselected <- c(tabs$figure$deselected, list(card$node$id))
    }
    for (card in cards[order(vapply(cards, function(c) c$order %||% .Machine$integer.max, numeric(1)))])
      if (!is.null(card$order)) tabs$figure$order <- place(tabs$figure$order, card$node$id, card$order)
    state$tabs <- tabs
  }
  if (is.list(state$document)) for (card in cards) state$document$items <- c(state$document$items, card$items)
  state
}
# A reopened checkpoint: its cards leave the member (s$nexo is what Nexo itself saved) and join the board.
api_nexo_cards_open <- function(s) {
  cards <- if (is.list(s$nexo)) s$nexo$cards
  if (is.list(s$nexo)) s$nexo$cards <- NULL
  s$nexo_cards <- tryCatch(api_nexo_cards_check(cards, s$canvas, strict = FALSE), error = function(e) list())
  s$canvas <- api_canvas_join(s$canvas, s$nexo_cards)
  invisible(s)
}
# The member a save writes: Nexo's own state with the session's cards, or nothing when there is neither.
api_nexo_with_cards <- function(nexo, cards) {
  if (is.list(nexo)) nexo$cards <- NULL
  if (!length(cards)) return(nexo)
  if (is.null(nexo)) nexo <- list(version = 1L, nodes = structure(list(), names = character()))
  nexo$cards <- unname(cards)
  api_nexo_check(nexo)
}
