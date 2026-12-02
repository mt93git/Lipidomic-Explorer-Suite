# Patient follow-up, phase 1: Nexo shows Team's longitudinal Significance Ledger (R/modules/11_longitudinal_module.R,
# ledgerData, rendered by output$ledger_table) as a table card in the Longitudinal group. The API reads the table
# Team's renderDT registers for that output (session.R api_domain registerDataObj): nothing is recomputed here.
# Synthetic workbook built here: 6 patients sampled at 3 time points. ASCII only.
for (pkg in c("shiny", "jsonlite", "digest", "xml2", "zip", "openxlsx", "readxl", "DT")) if (!requireNamespace(pkg, quietly = TRUE)) {
  cat("SKIP test_api_longitudinal_ledger: package", pkg, "not installed\n"); quit(status = 0)
}
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1",
  LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_longitudinal_ledger")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
root <- tempfile()
Sys.setenv(LIPIDOMIC_STORAGE_DIR = root, LIPIDOMIC_API_WORKSPACE = "longitudinal-ledger", LIPIDOMIC_API_RENDER_DISK_CACHE = "0")
on.exit(unlink(root, recursive = TRUE), add = TRUE)
fail <- function(...) stop("FAIL ", ...)
source_id <- "longitudinal_tab-ledger_table"

# 1. Listed in the Longitudinal group, gated like the five time-course plots (needs = "time"), drawn as a table.
entry <- tryCatch(api_catalog_entry(source_id), error = function(e) fail("the ledger card is not in the catalog: ", conditionMessage(e)))
if (!identical(entry$needs, "time") || !identical(entry$group, "Longitudinal") || !identical(entry$render, "table") ||
    !identical(entry$label, "Time course · significance ledger") || !identical(entry$family, "longitudinal_tab"))
  fail("catalog entry: ", jsonlite::toJSON(entry[c("needs", "group", "render", "label", "family")], auto_unbox = TRUE))
if (!source_id %in% vapply(api_catalog_served(), `[[`, character(1), "id")) fail("GET /catalog does not serve the ledger card")
plots <- Filter(function(x) identical(x$group, "Longitudinal") && !identical(x$id, source_id), api_catalog())
if (length(plots) != 5L || !all(vapply(plots, function(x) identical(x$needs, "time"), logical(1)))) fail("the five time-course plots changed")
cat("PASS the ledger card is listed in Longitudinal with needs = \"time\" and render = \"table\"\n")

# ---- Synthetic workbook: patients P1..P6 at T0, T1, T2; one group; a steady per-patient shift over time ----------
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

# 2. Without a confirmed matched/repeated design the card shows Team's own validate() sentence (a note), no table.
card <- api_card_create(s, source_id); id <- card$instanceId
if (!identical(card$render, "table")) fail("card render: ", card$render)
invisible(api_card_update(s, id, actions = "submit_longitudinal_btn"))
refused <- tryCatch({ api_card_render(s, id, 620, 720); NULL }, api_unprocessable = function(e) e, error = function(e) e)
if (is.null(refused) || !grepl("Longitudinal significance requires a confirmed matched or repeated design", conditionMessage(refused), fixed = TRUE))
  fail("without a paired design the ledger must carry Team's note, got: ", if (is.null(refused)) "a table" else conditionMessage(refused))
cat("PASS without a confirmed paired design the card carries Team's validate() note\n")

# 3. Paired design confirmed: the card returns the ledger exactly as Team's module produces it.
invisible(api_design(s, "Patient", "paired", TRUE))
# Like the five time-course plots, a new ledger card waits for Generate Analysis (Team's silent req(): Nexo's run need).
waiting <- api_card_create(s, source_id)$instanceId
pending <- tryCatch({ api_card_render(s, waiting, 620, 720); NULL }, api_unprocessable = function(e) e, error = function(e) e)
if (is.null(pending) || !identical(conditionMessage(pending), "The plot inputs are unavailable for this session."))
  fail("before Generate Analysis the ledger must wait like the time courses, got: ", if (is.null(pending)) "a table" else conditionMessage(pending))
cat("PASS a new ledger card waits for Generate Analysis, like the time-course plots\n")
invisible(api_card_update(s, id, actions = "submit_longitudinal_btn"))
r <- api_card_render(s, id, 620, 720)
table <- r$figure
expected <- c("Metric_Category", "Metric_Name", "Comparison", "P_Value", "Significance", "Direction")
if (!identical(r$render, "table") || !identical(as.character(unlist(table$columns)), expected))
  fail("ledger columns: ", jsonlite::toJSON(table$columns, auto_unbox = TRUE))
if (!identical(table$sort, list(column = "P_Value", direction = "asc"))) fail("Team's table opens sorted by P_Value ascending: ", jsonlite::toJSON(table$sort, auto_unbox = TRUE))
if (!length(table$rows)) fail("the ledger has no rows for 6 paired patients at 3 time points")
rows <- do.call(rbind, lapply(table$rows, function(x) as.data.frame(lapply(x, function(v) if (is.null(v)) NA else v), stringsAsFactors = FALSE)))
if (!all(expected %in% names(rows))) fail("row fields: ", paste(names(rows), collapse = ", "))
if (!all(is.na(rows$P_Value) | (rows$P_Value >= 0 & rows$P_Value <= 1))) fail("p values outside [0, 1]")
if (!all(rows$Direction %in% c("Up", "Down")) || !all(rows$Significance %in% c("***", "**", "*", "ns"))) fail("Direction/Significance values")
transitions <- unique(rows$Comparison)
if (length(transitions) < 1L) fail("no designed transition in the ledger")
cat(sprintf("PASS the ledger table: %d rows, %d transition(s) (%s), %d metric categories\n", nrow(rows), length(transitions),
  paste(transitions, collapse = "; "), length(unique(rows$Metric_Category))))

# 4. The values are Team's: the same data frame the module's own CSV export writes (downloadCSV on this tab).
listed <- api_card_downloads(s, id)$downloads
ids <- vapply(listed, `[[`, character(1), "id")
if ("downloadPlot" %in% ids) fail("the ledger card offers the module's plot PDF, which has no plot on the ledger tab")
if (!"downloadCSV" %in% ids) fail("the ledger card offers no CSV download: ", paste(ids, collapse = ", "))
csv <- api_card_download(s, id, "downloadCSV")
if (!is.raw(csv$bytes) || !length(csv$bytes)) fail("CSV download returned no bytes: ", paste(names(csv), collapse = ", "))
written <- utils::read.csv(text = rawToChar(csv$bytes), stringsAsFactors = FALSE, check.names = FALSE)
if (!identical(names(written), expected) || nrow(written) != nrow(rows)) fail("CSV columns/rows differ from the card")
if (!isTRUE(all.equal(written$P_Value, rows$P_Value, tolerance = 1e-9)) || !identical(written$Metric_Name, rows$Metric_Name))
  fail("the card's p values or metrics differ from Team's CSV")
cat("PASS the card's rows are the module's CSV export of the same ledger (values unchanged)\n")
cat("PASS test_api_longitudinal_ledger\n")
