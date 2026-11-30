# Nexo Prepare's patient follow-up (frontends/nexo/src/ui/followUp.ts): the 422 hands Prepare each sample's mapped
# Metadata fields (sampleFields), and POST /design timepointOrder sets Team's own time point order (shared data's
# saved_timepoint_order_prefs, what dragging the longitudinal order list sets) instead of sort_timepoints' guess.
for (pkg in c("jsonlite", "readxl", "openxlsx", "shiny")) if (!requireNamespace(pkg, quietly = TRUE)) {
  cat("SKIP test_api_followup_order: package", pkg, "not installed\n"); quit(status = 0)
}
Sys.setenv(LIPIDOMIC_INTERFACE = "team", LIPIDOMIC_STORAGE = "files", LIPIDOMIC_HOSTED = "1", LIPIDOMIC_TEAM_WORKSPACE = "1", LIPIDOMIC_ALLOW_DEPENDENCY_INSTALL = "0")
Sys.unsetenv(c("LIPIDOMIC_AUTH_URL", "LIPIDOMIC_REST_URL", "LIPIDOMIC_STORAGE_URL", "LIPIDOMIC_COMPANION_ENV"))
suppressPackageStartupMessages(source("R/global.R"))
source("frontends/nexo-api/requirements.R"); api_skip_unless_team_ready("test_api_followup_order")
source("frontends/nexo-api/engine.R")
source("frontends/nexo-api/datasets.R")
expect_condition <- function(expr, class) {
  got <- tryCatch({ expr; NULL }, error = function(e) if (inherits(e, class)) e else stop(e))
  if (is.null(got)) stop("Expected condition of class ", class)
  got
}

# A synthetic follow-up: the synthetic dataset v1 workbook with four patients seen at "Day 3" and/or at "Crisis",
# both time points within each condition group.
fixture <- tempfile(fileext = ".xlsx")
local({
  wb <- openxlsx::loadWorkbook("tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx")
  meta <- as.data.frame(readxl::read_excel("tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx", sheet = "Metadata", col_types = "text"), stringsAsFactors = FALSE)
  meta$PatientTerm <- c("P1", "P1", "P2", "P3", "P3", "P4")
  meta$TimePointTerm <- c("Day 3", "Crisis", "Day 3", "Crisis", "Day 3", "Crisis")
  meta[is.na(meta)] <- ""
  openxlsx::writeData(wb, "Metadata", meta)
  openxlsx::saveWorkbook(wb, fixture, overwrite = TRUE)
})
samples <- c("Control_1", "Control_2", "Control_3", "Treated_1", "Treated_2", "Treated_3")

# 1. The 422 carries sampleFields: every mapped field but Group1, by sample.
e <- expect_condition(api_dataset_session(fixture, list()), "api_dataset_choices")
f <- e$payload$sampleFields
stopifnot(identical(sort(names(f)), c("Group2", "PatientNumber", "Replicate", "TimePoint")),
  identical(unlist(f$PatientNumber[samples]), stats::setNames(c("P1", "P1", "P2", "P3", "P3", "P4"), samples)),
  identical(unlist(f$TimePoint[samples]), stats::setNames(rep(c("Day 3", "Crisis"), 3L), samples)),
  !("Group1" %in% names(f)))
json <- jsonlite::fromJSON(as.character(jsonlite::toJSON(e$payload, auto_unbox = TRUE)), simplifyVector = FALSE)
stopifnot(identical(json$sampleFields$TimePoint$Treated_1, "Crisis"))
cat("PASS the 422 lists PatientNumber, TimePoint and the other mapped fields by sample\n")
# The original workbook has no time point column: no TimePoint field.
e0 <- expect_condition(api_dataset_session("tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx", list()), "api_dataset_choices")
stopifnot(!("TimePoint" %in% names(e0$payload$sampleFields)), "PatientNumber" %in% names(e0$payload$sampleFields))
cat("PASS a workbook without time points sends no TimePoint field\n")

# 2. A prepared session: no order until one is confirmed; the design answer is unchanged then.
settings <- list(samples = samples, minDetectionPct = 0, detectionScope = "global", dropNonDetected = TRUE,
  normalizationMethod = "median", useImputation = TRUE, imputeZerosPerFile = TRUE, imputeRemainingNAtoZero = FALSE)
s <- api_dataset_session(fixture, settings)
on.exit(api_session_close(s), add = TRUE)
stopifnot(is.null(api_design_state(s)$timepointOrder), !length(api_read(s, s$shared$saved_timepoint_order_prefs())))
plain <- api_design(s, "Human", "paired", TRUE)
stopifnot(is.null(plain$timepointOrder), isTRUE(plain$confirmed), identical(plain$type, "paired"))
cat("PASS without timepointOrder the design answer carries no order\n")

# 3. The confirmed order reaches Team's saved_timepoint_order_prefs and comes back in the design state.
order <- c("Crisis", "Day 3")   # sort_timepoints would put "Day 3" (score 100.3) before "Crisis" (150).
got <- api_design(s, "Human", "paired", TRUE, timepointOrder = list("Crisis", "Day 3"))
stopifnot(identical(as.character(api_read(s, s$shared$saved_timepoint_order_prefs())), order),
  identical(as.character(got$timepointOrder), order), isTRUE(got$confirmed),
  identical(as.character(api_design_state(s)$timepointOrder), order))
body <- jsonlite::fromJSON(as.character(jsonlite::toJSON(got[setdiff(names(got), "deState")], auto_unbox = TRUE, null = "null")))
stopifnot(identical(body$timepointOrder, order))
cat("PASS timepointOrder sets Team's time point order and is echoed in the design\n")

# 4. Refused: not text, blank, duplicated, too many, too long. The saved order stays.
for (bad in list(list(1, 2), "", c("Crisis", "Crisis"), paste0("D", 1:51), strrep("x", 81), list("Crisis", list("a")), character()))
  expect_condition(api_design(s, "Human", "paired", TRUE, timepointOrder = bad), "api_bad_request")
stopifnot(identical(as.character(api_read(s, s$shared$saved_timepoint_order_prefs())), order))
cat("PASS malformed orders are refused and leave the order as it was\n")

# 5. Team's longitudinal designer follows the order: its time course lists Crisis before Day 3, where the same data
# without an order gets sort_timepoints' guess (Day 3 first). Team builds its default time courses once, when the first
# longitudinal card starts and none exist yet: Prepare confirms the order before any card.
if (!requireNamespace("xml2", quietly = TRUE)) {
  cat("SKIP step 5 (designer order): package xml2 not installed (Team's card schema needs it)\n"); quit(status = 0)
}
designer_items <- function(s) {
  api_card_create(s, "longitudinal_tab-macroclass_plot")
  cases <- api_read(s, s$shared$saved_designer_cases())
  unlist(lapply(cases, function(x) as.character(unlist(x$items, use.names = FALSE))), use.names = FALSE)
}
first <- function(items, tp) min(c(Inf, grep(tp, items, fixed = TRUE)))
items <- designer_items(s)
cat("designer items with the order:", paste(items, collapse = " | "), "\n")
stopifnot(length(items) >= 2L, first(items, "Crisis") < first(items, "Day 3"))
guess <- api_dataset_session(fixture, c(settings, list(minDetectionPct = 5)))
on.exit(api_session_close(guess), add = TRUE)
stopifnot(!identical(guess$sessionId, s$sessionId))
api_design(guess, "Human", "paired", TRUE)
items0 <- designer_items(guess)
cat("designer items without an order:", paste(items0, collapse = " | "), "\n")
stopifnot(length(items0) >= 2L, first(items0, "Day 3") < first(items0, "Crisis"))
cat("PASS the time-course designer orders the time points as confirmed (sort_timepoints' guess otherwise)\n")
cat("PASS test_api_followup_order\n")
