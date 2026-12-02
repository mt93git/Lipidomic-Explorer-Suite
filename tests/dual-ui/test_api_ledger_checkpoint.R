# Patient follow-up phase 1: a board holding the longitudinal Significance Ledger card (source
# "longitudinal_tab-ledger_table") is saved and reopened. Team's canvas table does not list that output (only the API
# process adds it, catalog.R), and Team's validator (team_canvas_validate -> team_plot_instance_validate) refuses any
# instance whose source it does not list, so the checkpoint's Team canvas must not hold the ledger card: Team itself,
# unmodified, must still open the checkpoint. The card lives in Nexo's own member and comes back on reopen with its
# tab, figure page place and its "order by p" (nexo.nodes[id].style.tableSort).
# Synthetic workbook built here: 6 patients sampled at 3 time points. ASCII only.
for (pkg in c("shiny", "jsonlite", "digest", "xml2", "zip", "openxlsx", "readxl", "DT")) if (!requireNamespace(pkg, quietly = TRUE)) {
  cat("SKIP test_api_ledger_checkpoint: package", pkg, "not installed\n"); quit(status = 0)
}
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1",
  LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_ledger_checkpoint")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
root <- tempfile()
Sys.setenv(LIPIDOMIC_STORAGE_DIR = root, LIPIDOMIC_API_WORKSPACE = "ledger-checkpoint", LIPIDOMIC_API_RENDER_DISK_CACHE = "0")
on.exit(unlink(root, recursive = TRUE), add = TRUE)
fail <- function(...) stop("FAIL ", ...)
ledger_source <- "longitudinal_tab-ledger_table"

# ---- Synthetic workbook (as test_api_longitudinal_ledger.R): patients P1..P6 at T0, T1, T2 -------------------------
patients <- paste0("P", 1:6); times <- c("T0", "T1", "T2")
design <- expand.grid(patient = patients, time = times, stringsAsFactors = FALSE)
samples <- paste0(design$patient, "_", design$time)
fixture <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
wb <- openxlsx::loadWorkbook(fixture)
base <- as.data.frame(readxl::read_excel(fixture, sheet = "Abundance"))
set.seed(20261130)
df <- data.frame(Lipid = base$Lipid)
level <- seq(10, 15, length.out = nrow(df)); patient_offset <- stats::setNames(rnorm(6, 0, .3), patients)
for (i in seq_along(samples)) df[[samples[[i]]]] <- 2^(level + patient_offset[[design$patient[[i]]]] +
  (match(design$time[[i]], times) - 1) * 0.4 * rep(c(1, -1), length.out = nrow(df)) + rnorm(nrow(df), 0, .2))
meta <- data.frame(FullName = samples, Group1Term = "Treated", Group2Term = "Plasma",
  ReplicateTerm = "1", PatientTerm = design$patient, TimePointTerm = design$time)
for (sheet in c("Abundance", "Metadata")) { openxlsx::removeWorksheet(wb, sheet); openxlsx::addWorksheet(wb, sheet) }
openxlsx::writeData(wb, "Abundance", df); openxlsx::writeData(wb, "Metadata", meta)
openxlsx::worksheetOrder(wb) <- match(api_dataset_sheets, names(wb))
workbook <- tempfile(fileext = ".xlsx"); on.exit(unlink(workbook), add = TRUE)
openxlsx::saveWorkbook(wb, workbook)
settings <- list(samples = samples, minDetectionPct = 0, detectionScope = "global", dropNonDetected = TRUE,
  normalizationMethod = "median", useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)
s <- api_dataset_session(workbook, settings)
on.exit(api_session_close(s), add = TRUE)
invisible(api_design(s, "Patient", "paired", TRUE))

# ---- The board as Nexo saves it (state/serialize.ts toCanvasV1, App.tsx saveNamed): a ledger card on its own tab,
# a Team time-course card, both on the figure page; the ledger ordered by p descending in Nexo's member. -------------
ledger <- api_card_create(s, ledger_source)
invisible(api_card_update(s, ledger$instanceId, actions = "submit_longitudinal_btn"))
before <- api_card_render(s, ledger$instanceId, 620, 720)$figure
course <- api_card_create(s, "longitudinal_tab-macroclass_plot")
node <- function(card, label, x) list(kind = "plot", id = card$nodeId, label = label, x = x, y = 40, width = 620, height = 720,
  visual = structure(list(), names = character()), finished = NULL,
  instance = list(id = card$instanceId, source = card$source, inputs = card$inputs))
item <- function(id, card, x) list(id = id, type = "figure", nodeId = card$nodeId, caption = "", x = x, y = 36, width = 250, height = 300, z = 1)
state <- list(version = "1", libraryHidden = FALSE,
  nodes = list(node(course, "Time course", 40), node(ledger, "Significance ledger", 700)),
  document = list(version = "1", layout = "free", paper = "letter", orientation = "portrait",
    items = list(item("fig-course", course, 36), item("fig-ledger", ledger, 300))),
  tabs = list(version = "1", active = "tab-1",
    tabs = list(list(id = "tab-1", name = "Board", nodes = list(course$nodeId)),
      list(id = "tab-2", name = "Follow-up", nodes = list(ledger$nodeId))),
    figure = list(deselected = list(), order = list(ledger$nodeId, course$nodeId))))
nexo <- list(version = 1, nodes = stats::setNames(list(list(style = list(tableSort = "desc"))), ledger$nodeId))
# The API reads request bodies with simplifyVector = FALSE (plumber.R): send exactly what that parser produces.
wire <- function(x) jsonlite::fromJSON(as.character(jsonlite::toJSON(x, auto_unbox = TRUE, null = "null", digits = NA)), simplifyVector = FALSE)
state <- wire(state); nexo <- wire(nexo)

ack <- api_canvas_validate(s, "ledger-board", state)
if (!isTRUE(ack$ok)) fail("the API refused the board with a ledger card: ", ack$message)
ids <- function(x) vapply(x$nodes, `[[`, character(1), "id")
if (!identical(ids(ack$state), c(course$nodeId, ledger$nodeId))) fail("the acknowledged board lost a card: ", paste(ids(ack$state), collapse = ", "))
cat("PASS the API acknowledges a board holding a ledger card and answers with both cards\n")
record <- api_checkpoint_save(s, "ledger board", list(token = "ledger-board", state = ack$state), nexo)
path <- api_checkpoint_path(record$id)

# ---- Team, unmodified, opens the checkpoint: a separate R process that never sources nexo-api (no catalog.R patch). --
team_check <- tempfile(fileext = ".R"); raw_state <- tempfile(fileext = ".json"); report <- tempfile(fileext = ".json")
on.exit(unlink(c(team_check, raw_state, report)), add = TRUE)
writeLines(jsonlite::toJSON(state, auto_unbox = TRUE, null = "null", digits = NA), raw_state)
writeLines(c(
  'Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")',
  'suppressPackageStartupMessages(source("R/global.R"))',
  'args <- commandArgs(TRUE)',
  'if ("ledger_table" %in% team_plot_instance_families$longitudinal_tab$outputs) stop("this Team tree lists ledger_table: not the unmodified check")',
  '# The check must be able to fail: Team refuses the board as Nexo holds it (with the ledger card).',
  'raw <- tryCatch({ team_canvas_validate(jsonlite::read_json(args[[2]], simplifyVector = FALSE)); "accepted" }, error = conditionMessage)',
  'opened <- tryCatch({ a <- read_session_archive(args[[1]], include_team_canvas = TRUE); on.exit(unlink(a$directory, recursive = TRUE)); list(ok = TRUE,',
  '  nodes = I(vapply(a$canvas$nodes, `[[`, character(1), "id")),',
  '  sources = I(vapply(a$canvas$nodes, function(n) n$instance$source %||% "", character(1))),',
  '  items = I(vapply(a$canvas$document$items, function(i) i$nodeId %||% "", character(1)))) },',
  '  error = function(e) list(ok = FALSE, message = conditionMessage(e)))',
  'jsonlite::write_json(list(raw = raw, opened = opened), args[[3]], auto_unbox = TRUE)'), team_check)
status <- system2(file.path(R.home("bin"), "Rscript"), c("--vanilla", team_check, shQuote(path), raw_state, report), stdout = FALSE, stderr = FALSE)
if (!identical(status, 0L) || !file.exists(report)) fail("the unmodified Team check did not run (status ", status, ")")
team <- jsonlite::read_json(report, simplifyVector = TRUE)
if (identical(team$raw, "accepted") || !grepl("does not yet support independent canvas instances", team$raw, fixed = TRUE))
  fail("unmodified Team should refuse a canvas node with a ledger instance, got: ", team$raw)
cat("PASS unmodified Team refuses a canvas node whose instance is the ledger (", team$raw, ")\n", sep = "")
if (!isTRUE(team$opened$ok)) fail("unmodified Team cannot open the saved checkpoint: ", team$opened$message)
if (!identical(team$opened$nodes, course$nodeId) || ledger_source %in% team$opened$sources || !identical(team$opened$items, course$nodeId))
  fail("Team's canvas in the checkpoint: nodes ", paste(team$opened$nodes, collapse = ", "), "; figure items ", paste(team$opened$items, collapse = ", "))
cat("PASS unmodified Team opens the checkpoint; its canvas holds the time-course card and not the ledger card\n")

# ---- Reopened in Nexo: the ledger card is back where it was, with its order by p, and reads the module's ledger. -----
api_session_close(s)
restored <- api_session_open(path)
on.exit(api_session_close(restored), add = TRUE)
back <- restored$canvas
if (!identical(ids(back), c(course$nodeId, ledger$nodeId))) fail("reopened board cards: ", paste(ids(back), collapse = ", "))
saved_ledger <- back$nodes[[2L]]
if (!identical(saved_ledger$instance$id, ledger$instanceId) || !identical(saved_ledger$instance$source, ledger_source) ||
    !identical(saved_ledger$label, "Significance ledger") || !identical(as.numeric(saved_ledger$x), 700))
  fail("reopened ledger node: ", jsonlite::toJSON(saved_ledger[c("id", "label", "x", "instance")], auto_unbox = TRUE))
tab <- Filter(function(t) identical(t$id, "tab-2"), back$tabs$tabs)
if (length(tab) != 1L || !identical(unlist(tab[[1L]]$nodes), ledger$nodeId)) fail("the ledger card is not back on its tab")
if (!identical(unlist(back$tabs$figure$order), c(ledger$nodeId, course$nodeId))) fail("figure order: ", paste(unlist(back$tabs$figure$order), collapse = ", "))
if (!identical(vapply(back$document$items, `[[`, character(1), "nodeId"), c(course$nodeId, ledger$nodeId))) fail("figure page items lost the ledger")
if (!identical(restored$nexo$nodes[[ledger$nodeId]]$style$tableSort, "desc")) fail("the ledger's order by p did not come back")
cat("PASS reopened, the ledger card is back on its tab and figure page, ordered by p descending\n")
if (isTRUE(restored$dirty)) fail("reopening dirtied the session")
invisible(api_card_update(restored, ledger$instanceId, actions = "submit_longitudinal_btn"))
after <- api_card_render(restored, ledger$instanceId, 620, 720)$figure
if (!identical(after$columns, before$columns) || length(after$rows) != length(before$rows) ||
    !identical(vapply(after$rows, function(r) as.character(r$P_Value %||% NA), character(1)), vapply(before$rows, function(r) as.character(r$P_Value %||% NA), character(1))))
  fail("the reopened ledger card does not read the same module ledger")
cat(sprintf("PASS the reopened ledger card reads the module's ledger again (%d rows, same p values)\n", length(after$rows)))

# ---- Saving the reopened board again keeps the ledger out of Team's canvas and in Nexo's member. ----------------------
ack2 <- api_canvas_validate(restored, "ledger-board-2", back)
if (!isTRUE(ack2$ok) || !identical(ids(ack2$state), c(course$nodeId, ledger$nodeId))) fail("second acknowledgement: ", ack2$message)
again <- api_checkpoint_path(api_checkpoint_save(restored, "ledger board again", list(token = "ledger-board-2", state = ack2$state))$id)
status <- system2(file.path(R.home("bin"), "Rscript"), c("--vanilla", team_check, shQuote(again), raw_state, report), stdout = FALSE, stderr = FALSE)
team <- jsonlite::read_json(report, simplifyVector = TRUE)
if (!isTRUE(team$opened$ok) || !identical(team$opened$nodes, course$nodeId)) fail("a second save is not open in unmodified Team: ", team$opened$message)
member <- api_nexo_read(again)
if (!identical(member$nodes[[ledger$nodeId]]$style$tableSort, "desc") || length(member$cards) != 1L) fail("a second save lost the ledger card from Nexo's member")
cat("PASS a second save of the reopened board keeps Team's canvas valid and the ledger in Nexo's member\n")
cat("PASS test_api_ledger_checkpoint\n")
