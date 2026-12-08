# Behaviour datasets in the Nexo API (campaign "Nexo for behaviour datasets", phase P4).
#   - api_behaviour_read(): the reader of the behaviour workbook v1 (docs/integration/behaviour-dataset.md). It applies
#     every reader check of section 5 in the precedence of section 7 and stops at the first failure with a 422
#     {error: "unprocessable", reason, message, check, sheet, row, column}. The message is a fixed text per check;
#     sheet and column are the contract's own names and row a number: nothing read from the file is ever repeated.
#     tests/fixtures/behaviour-dataset-v1/check.mjs is the reference validator; this reader follows its order.
#   - A behaviour session: an environment with datasetKind = "behaviour" and plain data frames. It never runs Team (no
#     MockShinySession, no Team checkpoint validation) and never uses the session field `kind` (legacy or collab).
#   - The routes of the P4/P5 interface (docs/integration/nexo-behaviour/CONTEXT.md) with the statistics of section 11:
#     median and range only, never a test or a p-value.
#   - The behaviour checkpoint: a ZIP of behaviour-session.json, the canvas and the Nexo member, checked by an R envelope
#     check; saved, listed, opened and deleted through the existing store and workspace rules.
# Needs xml2, zip, jsonlite and digest (all already used by the Nexo API).

api_behaviour_sheets <- c("Provenance", "Draws", "Samples", "Behaviours", "Transitions", "Cells", "Background")
api_behaviour_states <- c("B1", "B2", "B3", "B4", "B5")
api_behaviour_measures <- c("TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity",
  "LinearDistance", "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt",
  "MeanOblateEllipt", "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3",
  "AngleOfDirection_Sum", "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis",
  "AngleOfDirection_Std")
api_behaviour_headers <- list(
  Provenance = c("Key", "Value"),
  Draws = c("draw_id", "draw_order", "patient", "group", "day", "status", "conditions_filmed", "conditions_exported", "losses"),
  Samples = c("sample_id", "draw_id", "draw_order", "patient", "group", "day", "condition", "positions", "movies", "cells",
    "minutes_since_first_recording", "transitions_status"),
  Behaviours = c("sample_id", api_behaviour_states),
  Transitions = c("sample_id", "from", "to", "count"),
  Cells = c("sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", api_behaviour_measures),
  Background = c("seq", "behaviour", "umap_x", "umap_y"))
api_behaviour_keys <- c("dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version",
  "bridge_publication_id", "bridge_written_at", "min_cells", "cells_per_sample_cap", "background_cap",
  "background_status", "window_frames", "smoothing", "measure_units", "missing_measures")
api_behaviour_groups <- c("Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis",
  "Septic shock", "Flu A", "Diagnosis pending")
# The closed list of reason codes, in the order of the Atlas contract 1.7 table 1.6.
api_behaviour_reasons <- c("assay_unknown", "subjects_differ", "samples_differ", "sample_partial", "conditions_over_limit",
  "phago_runs", "runs_not_visible", "groups_mixed", "group_not_rule_derived", "group_not_in_contract", "condition_alphabet",
  "condition_no_letter", "condition_digits", "condition_date", "condition_token", "condition_code",
  "condition_group_word", "condition_assay_word", "condition_not_registered", "condition_pending",
  "condition_not_eligible", "track_state_invalid", "zero_cells", "window_settings_unknown", "window_settings_differ",
  "transitions_bad_state", "transitions_no_windows", "minutes_unknown", "minutes_span_clock_groups")
api_behaviour_withheld_codes <- api_behaviour_reasons[1:5]
api_behaviour_group_codes <- c("groups_mixed", "group_not_rule_derived", "group_not_in_contract")
api_behaviour_lost_codes <- api_behaviour_reasons[match("condition_alphabet", api_behaviour_reasons):match("zero_cells", api_behaviour_reasons)]
api_behaviour_transition_codes <- c("window_settings_unknown", "window_settings_differ", "transitions_bad_state", "transitions_no_windows")
api_behaviour_minute_codes <- c("minutes_unknown", "minutes_span_clock_groups")
# Package parts a v1 workbook may hold (section 2).
api_behaviour_parts <- c("[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/theme/theme1.xml", "xl/sharedStrings.xml",
  sprintf("xl/worksheets/sheet%d.xml", seq_along(api_behaviour_sheets)))
api_behaviour_app_values <- c(Application = "Microsoft Excel", DocSecurity = "0", ScaleCrop = "false", Company = "",
  Manager = "", LinksUpToDate = "false", SharedDoc = "false", HyperlinksChanged = "false", AppVersion = "16.0300",
  `vt:i4` = as.character(length(api_behaviour_sheets)))
api_behaviour_core_values <- c(`dc:creator` = "behaviour-dataset-v1", `cp:lastModifiedBy` = "behaviour-dataset-v1",
  `dcterms:created` = "1980-01-01T00:00:00Z", `dcterms:modified` = "1980-01-01T00:00:00Z")
api_behaviour_max_bytes <- 80 * 1024^2          # section 9: under 80 MiB
api_behaviour_max_unpacked <- 1536 * 1024^2     # a bound on the unpacked parts, so a crafted package cannot exhaust memory
api_behaviour_ns <- c(d1 = "http://schemas.openxmlformats.org/spreadsheetml/2006/main")

# ---------------------------------------------------------------------------------------------------------------- errors
# The 422 of a behaviour session. Class api_dataset_choices too, so the dataset open route answers it like its other 422s.
api_behaviour_fail <- function(reason, message, ...) {
  payload <- c(list(error = "unprocessable", reason = reason, message = message), list(...))
  stop(structure(list(message = message, call = NULL, payload = payload),
    class = c("api_behaviour_error", "api_dataset_choices", "error", "condition")))
}
# Fixed texts per check code (decision 27: never a cell value). Codes without their own sentence share the generic one.
api_behaviour_check_texts <- c(
  xlsx = "The file is not an xlsx workbook.",
  size = "The behaviour dataset is larger than the contract allows.",
  provenance_keys = "The Provenance sheet does not list the contract's keys in order.",
  dataset_kind = "The workbook is not a behaviour dataset of the kind the Admin listed.",
  package_part = "The workbook holds a part or feature the behaviour dataset contract does not allow.",
  metadata = "The workbook's document properties are not the contract's fixed values.",
  sheets = "The workbook does not have exactly the seven behaviour sheets, in order and visible.",
  header = "A sheet header is not the contract's header.",
  extra_column = "A sheet has a value to the right of its last contract column.",
  blank_row = "A sheet has a blank row.",
  cell_type = "A cell is not a number, a trimmed text or empty.",
  provenance_value = "A Provenance value is outside the contract.")
api_behaviour_invalid <- function(check, sheet = NA_character_, row = NA_integer_, column = NA_character_) {
  text <- api_behaviour_check_texts[check]
  if (is.na(text)) text <- "A value of the behaviour dataset breaks a contract check."
  api_behaviour_fail("dataset_invalid", unname(text), check = check, sheet = sheet,
    row = if (is.na(row)) NA_integer_ else as.integer(row), column = column)
}

# ---------------------------------------------------------------------------------------------------------- the package
# Reads one sheet's cells into two matrices of the contract's width (num: numbers, txt: texts; both NA = empty), with
# the row numbers the sheet has, the values right of the contract's last column, and the first cell type failure.
api_behaviour_sheet_cells <- function(file, sst, date_styles, width) {
  doc <- xml2::read_xml(file, options = c("NOBLANKS", "HUGE"))
  rows <- xml2::xml_find_all(doc, "/d1:worksheet/d1:sheetData/d1:row", api_behaviour_ns)
  row_numbers <- suppressWarnings(as.integer(xml2::xml_attr(rows, "r")))
  if (anyNA(row_numbers)) row_numbers <- seq_along(rows)   # rows without r follow each other
  cells <- xml2::xml_find_all(rows, "d1:c", api_behaviour_ns)
  out <- list(rows = row_numbers, extra = integer(), type_row = NA_integer_, type_col = NA_integer_)
  n_rows <- if (length(row_numbers)) max(row_numbers) else 0L
  out$num <- matrix(NA_real_, n_rows, width); out$txt <- matrix(NA_character_, n_rows, width)
  if (!length(cells)) return(out)
  ref <- xml2::xml_attr(cells, "r")
  # Column letters (A..XFD) to a number, vectorised.
  letters_of <- toupper(sub("[0-9]+$", "", ref))
  col <- rep(0L, length(ref)); well_formed <- !is.na(ref) & grepl("^[A-Za-z]{1,3}[1-9][0-9]*$", ref)
  for (k in 1:3) {
    has <- well_formed & nchar(letters_of) >= k
    col[has] <- col[has] * 26L + match(substr(letters_of[has], k, k), LETTERS)
  }
  col[!well_formed] <- NA_integer_
  row <- suppressWarnings(as.integer(sub("^[A-Za-z]+", "", ref)))
  row[!well_formed] <- NA_integer_
  type <- xml2::xml_attr(cells, "t"); type[is.na(type)] <- "n"
  style <- suppressWarnings(as.integer(xml2::xml_attr(cells, "s"))); style[is.na(style)] <- 0L
  if (all(well_formed) && !anyDuplicated(ref)) {
    # Every cell names its place: the text of a cell element is its value (v, or the inline string's runs); formulas
    # and rich inline strings are found by one query each and matched by reference.
    v <- xml2::xml_text(cells); v[!nzchar(v)] <- NA_character_
    formula <- ref %in% xml2::xml_attr(xml2::xml_find_all(rows, "d1:c[d1:f]", api_behaviour_ns), "r")
    inline_rich <- ref %in% xml2::xml_attr(xml2::xml_find_all(rows, "d1:c[d1:is/d1:r]", api_behaviour_ns), "r")
    inline <- v
  } else {
    # Cells without a reference (allowed by the format) follow their row and the cells before them.
    parent <- suppressWarnings(as.integer(xml2::xml_attr(xml2::xml_parent(cells), "r")))
    position <- as.integer(xml2::xml_find_num(cells, "count(preceding-sibling::d1:c)", api_behaviour_ns)) + 1L
    col[is.na(col)] <- position[is.na(col)]
    row[is.na(row)] <- parent[is.na(row)]
    v <- xml2::xml_text(xml2::xml_find_first(cells, "d1:v", api_behaviour_ns))
    formula <- xml2::xml_find_num(cells, "count(d1:f)", api_behaviour_ns) > 0
    inline_rich <- xml2::xml_find_num(cells, "count(d1:is/d1:r)", api_behaviour_ns) > 0
    inline <- xml2::xml_text(xml2::xml_find_first(cells, "d1:is/d1:t", api_behaviour_ns))
  }
  num <- rep(NA_real_, length(cells)); txt <- rep(NA_character_, length(cells)); bad <- formula
  numeric_cell <- type == "n" & !is.na(v)
  num[numeric_cell] <- suppressWarnings(as.numeric(v[numeric_cell]))
  bad <- bad | (numeric_cell & (is.na(num) | !is.finite(num) | style %in% date_styles))
  shared <- type == "s"
  index <- suppressWarnings(as.integer(v[shared])) + 1L
  txt[shared] <- ifelse(!is.na(index) & index >= 1L & index <= length(sst), sst[pmax(1L, pmin(index, length(sst)))], NA_character_)
  bad[shared] <- bad[shared] | is.na(index) | index < 1L | index > length(sst)
  is_inline <- type == "inlineStr"
  txt[is_inline] <- inline[is_inline]
  bad <- bad | (is_inline & (inline_rich | is.na(inline)))
  bad <- bad | !type %in% c("n", "s", "inlineStr")      # booleans, errors, formula strings, dates
  text <- !is.na(txt)
  bad <- bad | (text & (!nzchar(txt) | txt != trimws(txt, whitespace = "[\\h\\v]")))
  txt[text & !nzchar(txt)] <- NA_character_
  keep <- !is.na(row) & row >= 1L & !is.na(col) & col >= 1L
  inside <- keep & col <= width
  # A value right of the contract's last column (extra_column); an empty styled cell there is no value.
  has_value <- !is.na(num) | !is.na(txt) | bad
  out$extra <- sort(unique(row[keep & col > width & has_value]))
  if (any(bad & inside)) {
    first <- which(bad & inside)[order(row[bad & inside], col[bad & inside])][1L]
    out$type_row <- row[first]; out$type_col <- col[first]
  }
  index <- cbind(row[inside], col[inside])
  if (nrow(index) && max(index[, 1L]) > n_rows) {     # a cell reference below the row elements
    grow <- max(index[, 1L]) - n_rows
    out$num <- rbind(out$num, matrix(NA_real_, grow, width)); out$txt <- rbind(out$txt, matrix(NA_character_, grow, width))
    out$rows <- c(out$rows, setdiff(unique(index[, 1L]), out$rows))
  }
  out$num[index] <- num[inside]; out$txt[index] <- txt[inside]
  out
}

# Number formats that make a numeric cell a date (built-in ids and custom codes with date or time letters).
api_behaviour_date_styles <- function(styles_xml) {
  if (is.null(styles_xml)) return(integer())
  doc <- tryCatch(xml2::read_xml(styles_xml), error = function(e) NULL)
  if (is.null(doc)) return(integer())
  formats <- xml2::xml_find_all(doc, "/d1:styleSheet/d1:numFmts/d1:numFmt", api_behaviour_ns)
  custom <- stats::setNames(xml2::xml_attr(formats, "formatCode"), xml2::xml_attr(formats, "numFmtId"))
  date_code <- function(code) {
    code <- gsub('"[^"]*"|\\[[^]]*\\]|\\\\.', "", code)
    grepl("[dmyhsDMYHS]", code) && !grepl("^General$", code, ignore.case = TRUE)
  }
  ids <- suppressWarnings(as.integer(xml2::xml_attr(xml2::xml_find_all(doc, "/d1:styleSheet/d1:cellXfs/d1:xf", api_behaviour_ns), "numFmtId")))
  builtin <- c(14:22, 27:36, 45:47, 50:58)
  which(vapply(ids, function(id) !is.na(id) && (id %in% builtin ||
    (as.character(id) %in% names(custom) && date_code(custom[[as.character(id)]]))), logical(1))) - 1L
}

# ------------------------------------------------------------------------------------------ section 6: condition rules
api_behaviour_condition_grammar <- function(x) {
  ok <- !is.na(x) & grepl("^[A-Za-z0-9+]{1,30}$", x) & !grepl("^\\+|\\+$|\\+\\+", x)
  ok[ok] <- vapply(strsplit(x[ok], "+", fixed = TRUE), function(parts) all(grepl("[A-Za-z]", parts)), logical(1))
  ok
}
api_behaviour_condition_guard <- function(x) vapply(x, function(c) {
  if (identical(c, "Control")) return(TRUE)
  if (tolower(c) %in% c("control", "pbs", "vehicle")) return(FALSE)
  parts <- strsplit(c, "+", fixed = TRUE)[[1L]]
  units <- c(c, gsub("+", "", c, fixed = TRUE), parts)
  if (any(grepl("[0-9]{6,}", units) | grepl("[0-9]{7}", gsub("[^A-Za-z0-9]", "", units)))) return(FALSE)
  months <- "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)"
  lower <- tolower(units)
  if (any(grepl(paste0("[0-9]{1,2}", months, "[a-z]*[0-9]{2,4}"), lower) | grepl(paste0(months, "[a-z]*[0-9]{3,6}"), lower))) return(FALSE)
  if (any(grepl("T[BCDFGHJKLMNPQRSTVWXZ23456789]{5}", toupper(parts)))) return(FALSE)
  squash <- function(s) gsub("[ _]", "", tolower(s))
  if (any(squash(units) %in% squash(api_behaviour_groups) | lower %in% c("behaviour", "behavior", "phago", "phagocytosis"))) return(FALSE)
  TRUE
}, logical(1), USE.NAMES = FALSE)

api_behaviour_instant <- function(x) {
  if (!is.character(x) || length(x) != 1L || is.na(x) ||
      !grepl("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$", x)) return(FALSE)
  date <- tryCatch(as.Date(substr(x, 1L, 10L), format = "%Y-%m-%d"), error = function(e) NA)
  hms <- as.integer(c(substr(x, 12L, 13L), substr(x, 15L, 16L), substr(x, 18L, 19L)))
  !is.na(date) && identical(format(date, "%Y-%m-%d"), substr(x, 1L, 10L)) && hms[[1L]] <= 23L && hms[[2L]] <= 59L && hms[[3L]] <= 59L
}

# ------------------------------------------------------------------------------------------------------------ the reader
# `kind`: the kind of the Admin lookup that answered (decision G1); Provenance.dataset_kind must equal it.
api_behaviour_read <- function(path, kind = "behaviour", name = basename(path)) {
  ok_int <- function(n, min = 0) !is.na(n) & n == floor(n) & n >= min
  fail <- api_behaviour_invalid
  first_bad <- function(bad, rows, check, sheet, column = NA_character_) {
    bad[is.na(bad)] <- TRUE
    if (any(bad)) fail(check, sheet, rows[which(bad)[1L]], column)
  }
  size <- file.info(path)$size
  if (is.na(size)) fail("xlsx")
  # check.mjs checks the size first: a file at or above the bound is never unpacked.
  if (size >= api_behaviour_max_bytes) fail("size")
  # (3) The bytes open as an xlsx package.
  entries <- tryCatch(zip::zip_list(path), error = function(e) NULL)
  if (is.null(entries) || !nrow(entries)) fail("xlsx")
  files <- entries[!grepl("/$", entries$filename), , drop = FALSE]
  if (sum(as.numeric(files$uncompressed_size)) > api_behaviour_max_unpacked) fail("size")
  stage <- tempfile("behaviour-xlsx-"); dir.create(stage)
  on.exit(unlink(stage, recursive = TRUE), add = TRUE)
  known <- intersect(files$filename, api_behaviour_parts)
  unpacked <- tryCatch({ zip::unzip(path, files = known, exdir = stage); TRUE }, error = function(e) FALSE)
  if (!unpacked) fail("xlsx")
  part <- function(name) { p <- file.path(stage, name); if (name %in% known && file.exists(p)) p else NULL }
  text_of <- function(name) { p <- part(name); if (is.null(p)) "" else paste(readLines(p, warn = FALSE, encoding = "UTF-8"), collapse = "\n") }
  read_xml_part <- function(name) { p <- part(name); if (is.null(p)) NULL else tryCatch(xml2::read_xml(p, options = c("NOBLANKS", "HUGE")), error = function(e) NULL) }
  workbook <- read_xml_part("xl/workbook.xml")
  rels <- read_xml_part("xl/_rels/workbook.xml.rels")
  if (is.null(workbook) || is.null(rels)) fail("xlsx")
  sheet_nodes <- xml2::xml_find_all(workbook, "/d1:workbook/d1:sheets/d1:sheet", api_behaviour_ns)
  if (!length(sheet_nodes)) fail("xlsx")
  names_in_book <- xml2::xml_attr(sheet_nodes, "name")
  rid <- xml2::xml_attr(sheet_nodes, "r:id", ns = c(r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"))
  rel_nodes <- xml2::xml_find_all(rels, "/*[local-name()='Relationships']/*[local-name()='Relationship']")
  targets <- stats::setNames(xml2::xml_attr(rel_nodes, "Target"), xml2::xml_attr(rel_nodes, "Id"))
  sheet_part <- function(i) {
    target <- unname(targets[rid[[i]]])
    if (is.na(target)) return(NULL)
    target <- sub("^/", "", target); if (!startsWith(target, "xl/")) target <- paste0("xl/", target)
    part(target)
  }
  sst <- character()
  sst_doc <- read_xml_part("xl/sharedStrings.xml")
  rich_strings <- FALSE
  if (!is.null(sst_doc)) {
    si <- xml2::xml_find_all(sst_doc, "/d1:sst/d1:si", api_behaviour_ns)
    rich_strings <- any(xml2::xml_find_num(si, "count(d1:r)", api_behaviour_ns) > 0)
    sst <- xml2::xml_text(xml2::xml_find_first(si, "d1:t", api_behaviour_ns))
  } else if (!is.null(part("xl/sharedStrings.xml"))) fail("xlsx")
  date_styles <- api_behaviour_date_styles(part("xl/styles.xml"))
  read_sheet <- function(i, width) {
    p <- sheet_part(i)
    if (is.null(p)) fail("xlsx")
    tryCatch(api_behaviour_sheet_cells(p, sst, date_styles, width), error = function(e) fail("xlsx"))
  }
  # (4) The format probe: the first sheet is Provenance, rows 2 and 3 are dataset_kind and dataset_format; a
  #     dataset_format other than the number 1 is dataset_format_unsupported before any layout check.
  if (!identical(names_in_book[[1L]], "Provenance")) fail("provenance_keys")
  first <- read_sheet(1L, 2L)
  cell <- function(sheet, r, c, what = "txt") if (nrow(sheet[[what]]) >= r) sheet[[what]][r, c] else NA
  if (!identical(cell(first, 2L, 1L), "dataset_kind") || !identical(cell(first, 3L, 1L), "dataset_format")) fail("provenance_keys")
  format <- cell(first, 3L, 2L, "num")
  if (is.na(format) || format != 1) api_behaviour_fail("dataset_format_unsupported",
    "This behaviour dataset uses a format this Nexo does not read yet.")
  # (5) dataset_kind is behaviour and equals the kind of the lookup that answered.
  if (!identical(cell(first, 2L, 2L), "behaviour") || !identical(kind, "behaviour")) fail("dataset_kind", "Provenance", 2L, "Value")
  # (6) Package parts and document metadata (section 2).
  if (any(!files$filename %in% api_behaviour_parts)) fail("package_part")
  workbook_text <- text_of("xl/workbook.xml")
  if (grepl("<definedNames?\\b", workbook_text, perl = TRUE)) fail("package_part")
  if (grepl("state=\"(hidden|veryHidden)\"", workbook_text)) fail("sheets")
  for (i in seq_along(api_behaviour_sheets)) {
    xml <- text_of(sprintf("xl/worksheets/sheet%d.xml", i))
    if (grepl("<(mergeCells?|dataValidations?|hyperlinks?|conditionalFormatting|legacyDrawing|drawing|headerFooter)\\b", xml, perl = TRUE))
      fail("package_part")
    if (grepl("<f[ >]", xml)) fail("cell_type", api_behaviour_sheets[[i]])
  }
  if (rich_strings) fail("cell_type")
  elements <- function(xml, pattern) {
    m <- regmatches(xml, gregexpr(pattern, xml, perl = TRUE))[[1L]]
    if (!length(m)) return(list(tags = character(), values = character()))
    list(tags = sub(pattern, "\\1", m, perl = TRUE), values = sub(pattern, "\\2", m, perl = TRUE))
  }
  core <- elements(text_of("docProps/core.xml"), "<([a-zA-Z]+:[a-zA-Z]+)(?: [^>]*)?>([^<]*)</\\1>")
  for (i in seq_along(core$tags)) {
    tag <- core$tags[[i]]; value <- core$values[[i]]
    allowed <- if (tag %in% names(api_behaviour_core_values)) api_behaviour_core_values[[tag]] else ""
    if (!identical(value, allowed)) fail("metadata")
  }
  if (!all(names(api_behaviour_core_values) %in% core$tags)) fail("metadata")
  app <- elements(text_of("docProps/app.xml"), "<([A-Za-z:]+[A-Za-z0-9]*)(?: [^>]*)?>([^<]*)</\\1>")
  for (i in seq_along(app$tags)) {
    tag <- app$tags[[i]]; value <- app$values[[i]]
    if (identical(tag, "vt:lpstr")) { if (!value %in% c("Worksheets", api_behaviour_sheets)) fail("metadata") }
    else if (!tag %in% names(api_behaviour_app_values) || !identical(api_behaviour_app_values[[tag]], value)) fail("metadata")
  }
  # (7) The seven sheets in order, then per sheet: header, nothing right of the last column, cell types, no blank row.
  if (!identical(names_in_book, api_behaviour_sheets)) fail("sheets")
  sheets <- list()
  for (i in seq_along(api_behaviour_sheets)) {
    name <- api_behaviour_sheets[[i]]; header <- api_behaviour_headers[[name]]
    x <- if (i == 1L) first else read_sheet(i, length(header))
    got <- if (nrow(x$txt) >= 1L) x$txt[1L, ] else rep(NA_character_, length(header))
    if (!(1L %in% x$rows) || anyNA(got) || !identical(unname(got), header) ||
        (nrow(x$num) >= 1L && any(!is.na(x$num[1L, ])))) fail("header", name, 1L)
    if (length(x$extra)) fail("extra_column", name, x$extra[[1L]])
    if (!is.na(x$type_row)) fail("cell_type", name, x$type_row, header[[x$type_col]])
    n <- nrow(x$num)
    if (n >= 2L) {
      missing_rows <- setdiff(2:n, x$rows)
      empty <- which(rowSums(!is.na(x$num[-1L, , drop = FALSE]) | !is.na(x$txt[-1L, , drop = FALSE])) == 0L) + 1L
      blank <- sort(unique(c(missing_rows, empty)))
      if (length(blank)) fail("blank_row", name, blank[[1L]])
    }
    if (n - 1L > 1048575L) fail("size", name)
    sheets[[name]] <- x
  }
  # Column accessors: N (number or NA) and X (text or NA) of a data column, data rows only (row r = index + 1).
  N <- function(sheet, column) { x <- sheets[[sheet]]; j <- match(column, api_behaviour_headers[[sheet]]); if (nrow(x$num) < 2L) numeric() else x$num[-1L, j] }
  X <- function(sheet, column) { x <- sheets[[sheet]]; j <- match(column, api_behaviour_headers[[sheet]]); if (nrow(x$txt) < 2L) character() else x$txt[-1L, j] }
  empty <- function(sheet, column) is.na(N(sheet, column)) & is.na(X(sheet, column))
  rows_of <- function(sheet) seq_len(max(0L, nrow(sheets[[sheet]]$num) - 1L)) + 1L

  # (8) Provenance: exactly the fifteen keys in order, then each value.
  keys <- X("Provenance", "Key")
  if (length(keys) != length(api_behaviour_keys) || anyNA(keys) || !identical(unname(keys), api_behaviour_keys) ||
      any(!is.na(N("Provenance", "Key")))) fail("provenance_keys", "Provenance")
  pn <- stats::setNames(N("Provenance", "Value"), api_behaviour_keys)
  px <- stats::setNames(X("Provenance", "Value"), api_behaviour_keys)
  pv <- function(ok, key) if (!isTRUE(ok)) fail("provenance_value", "Provenance", match(key, api_behaviour_keys) + 1L, key)
  is_int <- function(key, min = 0, max = Inf) ok_int(pn[[key]], min) && pn[[key]] <= max
  pv(!is.na(px[["study_code"]]) && grepl("^STD[0-9]{3,}$", px[["study_code"]]), "study_code")
  pv(is_int("study_version", 1), "study_version")
  pv(is_int("atlas_version", 1), "atlas_version")
  pv(!is.na(px[["bridge_publication_id"]]) && grepl("^[0-9a-f]{32}$", px[["bridge_publication_id"]]), "bridge_publication_id")
  pv(api_behaviour_instant(px[["bridge_written_at"]]), "bridge_written_at")
  pv(is_int("min_cells", 1, 1000), "min_cells")
  pv(identical(unname(pn[["cells_per_sample_cap"]]), 400), "cells_per_sample_cap")
  pv(identical(unname(pn[["background_cap"]]), 2000), "background_cap")
  pv(px[["background_status"]] %in% c("ok", "none", "withheld"), "background_status")
  pv(is_int("window_frames", 3, 15) && pn[["window_frames"]] %% 2 == 1, "window_frames")
  pv(px[["smoothing"]] %in% c("on", "off"), "smoothing")
  pv(px[["measure_units"]] %in% c("voxel_frame", "um_min"), "measure_units")
  missing_measures <- if (!is.na(pn[["missing_measures"]])) "" else if (is.na(px[["missing_measures"]])) character() else
    strsplit(px[["missing_measures"]], ",", fixed = TRUE)[[1L]]
  if (!is.na(px[["missing_measures"]]) && endsWith(px[["missing_measures"]], ",")) missing_measures <- c(missing_measures, "")
  at <- match(missing_measures, api_behaviour_measures)
  pv(!anyNA(at) && !is.unsorted(at, strictly = TRUE), "missing_measures")
  cap <- 400L
  provenance <- list(datasetKind = "behaviour", datasetFormat = 1L, studyCode = px[["study_code"]],
    studyVersion = as.integer(pn[["study_version"]]), atlasVersion = as.integer(pn[["atlas_version"]]),
    bridgePublicationId = px[["bridge_publication_id"]], bridgeWrittenAt = px[["bridge_written_at"]],
    minCells = as.integer(pn[["min_cells"]]), cellsPerSampleCap = cap, backgroundCap = 2000L,
    backgroundStatus = px[["background_status"]], windowFrames = as.integer(pn[["window_frames"]]),
    smoothing = px[["smoothing"]], measureUnits = px[["measure_units"]], missingMeasures = missing_measures)

  # (9) Draws, row by row (check by check, the first failing row).
  dr <- rows_of("Draws")
  if (length(dr) > 1000L) fail("size", "Draws")
  d_id <- X("Draws", "draw_id"); d_order <- N("Draws", "draw_order"); d_patient <- X("Draws", "patient")
  d_group <- X("Draws", "group"); d_status <- X("Draws", "status"); d_day <- N("Draws", "day")
  d_filmed <- N("Draws", "conditions_filmed"); d_exported <- N("Draws", "conditions_exported"); d_losses <- X("Draws", "losses")
  valid_id <- !is.na(d_id) & grepl("^DR[0-9]{3,}$", d_id)
  first_bad(!valid_id, dr, "draw_id", "Draws", "draw_id")
  first_bad(duplicated(d_id), dr, "draw_id_duplicate", "Draws", "draw_id")
  first_bad(!ok_int(d_order, 1), dr, "draw_order", "Draws", "draw_order")
  pseudonym <- function(x) !is.na(x) & grepl("^PX-(0[1-9]|[1-9][0-9]+)$", x)
  first_bad(!pseudonym(d_patient), dr, "patient", "Draws", "patient")
  first_bad(!d_status %in% c("exported", "withheld", "nothing"), dr, "status", "Draws", "status")
  first_bad(ifelse(d_status %in% "exported", !d_group %in% api_behaviour_groups, !empty("Draws", "group")), dr, "group", "Draws", "group")
  first_bad(!(empty("Draws", "day") | (ok_int(d_day, 0) & d_day <= 999)), dr, "day", "Draws", "day")
  first_bad(!(ok_int(d_filmed, 0) & d_filmed <= 99), dr, "conditions_filmed", "Draws", "conditions_filmed")
  first_bad(!ok_int(d_exported, 0) | (ok_int(d_filmed, 0) & d_exported > d_filmed) |
    ((d_status %in% "exported") != (ok_int(d_exported, 0) & d_exported >= 1)), dr, "conditions_exported", "Draws", "conditions_exported")
  losses <- lapply(seq_along(dr), function(i) {
    if (empty("Draws", "losses")[[i]]) return(integer())
    text <- d_losses[[i]]
    if (is.na(text) || !grepl("^[a-z_]+:[1-9][0-9]*(,[a-z_]+:[1-9][0-9]*)*$", text)) return(NULL)
    pairs <- strsplit(strsplit(text, ",", fixed = TRUE)[[1L]], ":", fixed = TRUE)
    codes <- vapply(pairs, `[[`, character(1), 1L)
    at <- match(codes, api_behaviour_reasons)
    if (anyNA(at) || is.unsorted(at, strictly = TRUE)) return(NULL)
    stats::setNames(as.integer(vapply(pairs, `[[`, character(1), 2L)), codes)
  })
  first_bad(vapply(losses, is.null, logical(1)), dr, "losses", "Draws", "losses")
  day <- ifelse(empty("Draws", "day"), NA_integer_, as.integer(d_day))
  for (p in unique(d_patient)) {
    i <- which(d_patient == p)
    i <- i[order(d_order[i])]
    if (any(d_order[i] != seq_along(i))) fail("draw_order", "Draws", dr[[i[[1L]]]], "draw_order")
    for (k in seq_along(i)[-1L]) {
      a <- day[[i[[k - 1L]]]]; b <- day[[i[[k]]]]
      if ((is.na(a) && !is.na(b)) || (!is.na(a) && !is.na(b) && a >= b))
        fail(if (identical(a, b)) "day_duplicate" else "draw_order", "Draws", dr[[i[[k]]]], if (identical(a, b)) "day" else "draw_order")
    }
  }
  draws <- data.frame(draw_id = d_id, draw_order = as.integer(d_order), patient = d_patient, group = d_group, day = day,
    status = d_status, conditions_filmed = as.integer(d_filmed), conditions_exported = as.integer(d_exported),
    row = dr, stringsAsFactors = FALSE)
  draws$losses <- losses

  # Samples.
  sr <- rows_of("Samples")
  if (!length(sr)) fail("empty", "Samples")
  if (length(sr) > 1000L) fail("size", "Samples")
  s_id <- X("Samples", "sample_id"); s_draw <- X("Samples", "draw_id"); s_condition <- X("Samples", "condition")
  first_bad(!(!is.na(s_id) & grepl("^S[0-9]{3,}$", s_id)), sr, "sample_id", "Samples", "sample_id")
  first_bad(duplicated(s_id), sr, "sample_id_duplicate", "Samples", "sample_id")
  di <- match(s_draw, d_id)
  first_bad(is.na(di) | !(d_status[di] %in% "exported"), sr, "unknown_draw", "Samples", "draw_id")
  same <- function(n1, x1, n2, x2) (is.na(n1) & is.na(n2) & is.na(x1) & is.na(x2)) |
    (!is.na(n1) & !is.na(n2) & n1 == n2) | (!is.na(x1) & !is.na(x2) & x1 == x2)
  inconsistent <- rep(FALSE, length(sr))
  for (column in c("draw_order", "patient", "group", "day"))
    inconsistent <- inconsistent | !same(N("Samples", column), X("Samples", column), N("Draws", column)[di], X("Draws", column)[di])
  first_bad(inconsistent, sr, "draw_inconsistent", "Samples", "draw_id")
  grammar <- api_behaviour_condition_grammar(s_condition) & is.na(N("Samples", "condition"))
  first_bad(!grammar, sr, "condition", "Samples", "condition")
  first_bad(!api_behaviour_condition_guard(s_condition), sr, "condition_text", "Samples", "condition")
  positions <- N("Samples", "positions"); movies <- N("Samples", "movies"); cells <- N("Samples", "cells")
  minutes <- N("Samples", "minutes_since_first_recording"); tstatus <- X("Samples", "transitions_status")
  first_bad(!ok_int(positions, 1), sr, "positions", "Samples", "positions")
  first_bad(!ok_int(movies, 1) | (ok_int(positions, 1) & movies > positions), sr, "movies", "Samples", "movies")
  first_bad(!ok_int(cells, 1), sr, "cells", "Samples", "cells")
  first_bad(!(empty("Samples", "minutes_since_first_recording") | ok_int(minutes, 0)), sr, "minutes", "Samples", "minutes_since_first_recording")
  first_bad(!tstatus %in% c("ok", "missing"), sr, "transitions_status", "Samples", "transitions_status")
  first_bad(duplicated(paste(s_draw, s_condition, sep = "\r")), sr, "draw_condition_duplicate", "Samples", "condition")
  samples <- data.frame(sample_id = s_id, draw_id = s_draw, draw_order = as.integer(N("Samples", "draw_order")),
    patient = X("Samples", "patient"), group = X("Samples", "group"), day = draws$day[di], condition = s_condition,
    positions = as.integer(positions), movies = as.integer(movies), cells = as.integer(cells),
    minutes = as.integer(minutes), transitions_status = tstatus, row = sr, stringsAsFactors = FALSE)
  # Draws against Samples: exported counts, then the identities of Atlas 1.6 (section 3.2).
  per_draw <- table(factor(s_draw, levels = d_id))
  first_bad(as.integer(per_draw) != draws$conditions_exported, dr, "conditions_exported", "Draws", "conditions_exported")
  for (i in seq_along(dr)) {
    loss <- losses[[i]]; codes <- names(loss); total <- function(set) sum(loss[intersect(codes, set)])
    mine <- samples[samples$draw_id == d_id[[i]], , drop = FALSE]
    ok <- if (identical(d_status[[i]], "withheld")) {
      length(codes) == 1L && codes %in% api_behaviour_withheld_codes &&
        !(identical(codes, "conditions_over_limit") && d_filmed[[i]] != 0)
    } else {
      !any(codes %in% api_behaviour_withheld_codes) &&
        d_filmed[[i]] - d_exported[[i]] == total(api_behaviour_lost_codes) &&
        total(api_behaviour_transition_codes) == sum(mine$transitions_status == "missing") &&
        total(api_behaviour_minute_codes) == sum(is.na(mine$minutes)) &&
        (total(api_behaviour_group_codes) == 0 || identical(d_group[[i]], "Diagnosis pending"))
    }
    if (!isTRUE(ok)) fail("losses_identity", "Draws", dr[[i]], "losses")
  }

  # Behaviours.
  br <- rows_of("Behaviours")
  if (length(br) != length(sr)) fail("behaviours_rows", "Behaviours")
  b_id <- X("Behaviours", "sample_id"); bi <- match(b_id, s_id)
  first_bad(is.na(bi), br, "unknown_sample", "Behaviours", "sample_id")
  first_bad(duplicated(b_id), br, "behaviours_rows", "Behaviours", "sample_id")
  counts <- sapply(api_behaviour_states, function(b) N("Behaviours", b))
  if (!is.matrix(counts)) counts <- matrix(counts, nrow = length(br), dimnames = list(NULL, api_behaviour_states))
  for (b in api_behaviour_states) first_bad(!ok_int(counts[, b], 0), br, "count", "Behaviours", b)
  first_bad(rowSums(counts) != samples$cells[bi], br, "behaviour_sum", "Behaviours", NA_character_)
  samples[api_behaviour_states] <- lapply(api_behaviour_states, function(b) as.integer(counts[match(s_id, b_id), b]))

  # Transitions.
  tr <- rows_of("Transitions")
  t_id <- X("Transitions", "sample_id"); t_from <- X("Transitions", "from"); t_to <- X("Transitions", "to")
  t_count <- N("Transitions", "count")
  first_bad(is.na(match(t_id, s_id)), tr, "unknown_sample", "Transitions", "sample_id")
  first_bad(!t_from %in% api_behaviour_states | !t_to %in% api_behaviour_states, tr, "transitions_rows", "Transitions", NA_character_)
  first_bad(!ok_int(t_count, 0), tr, "count", "Transitions", "count")
  by_sample <- split(seq_along(tr), factor(t_id, levels = s_id))
  expected_from <- rep(api_behaviour_states, each = 5L); expected_to <- rep(api_behaviour_states, times = 5L)
  transitions <- list()
  for (k in seq_along(sr)) {
    i <- by_sample[[k]]
    if (length(i) != (if (identical(tstatus[[k]], "ok")) 25L else 0L)) fail("transitions_rows", "Samples", sr[[k]], "transitions_status")
    if (length(i) == 25L) {
      if (!identical(unname(t_from[i]), expected_from) || !identical(unname(t_to[i]), expected_to))
        fail("transitions_rows", "Samples", sr[[k]], "sample_id")
      transitions[[s_id[[k]]]] <- matrix(as.integer(t_count[i]), 5L, 5L, byrow = TRUE, dimnames = list(api_behaviour_states, api_behaviour_states))
    }
  }

  # Cells.
  cr <- rows_of("Cells")
  c_id <- X("Cells", "sample_id"); ci <- match(c_id, s_id)
  first_bad(is.na(ci), cr, "unknown_sample", "Cells", "sample_id")
  c_seq <- N("Cells", "cell_seq")
  running <- stats::ave(seq_along(cr), factor(c_id, levels = s_id), FUN = seq_along)
  first_bad(is.na(c_seq) | c_seq != running, cr, "cell_seq", "Cells", "cell_seq")
  c_behaviour <- X("Cells", "behaviour")
  first_bad(!c_behaviour %in% api_behaviour_states, cr, "behaviour", "Cells", "behaviour")
  ux <- N("Cells", "umap_x"); uy <- N("Cells", "umap_y")
  first_bad(!((empty("Cells", "umap_x") & empty("Cells", "umap_y")) | (!is.na(ux) & !is.na(uy))), cr, "umap", "Cells", "umap_x")
  measures <- list()
  for (m in api_behaviour_measures) {
    first_bad(!(empty("Cells", m) | !is.na(N("Cells", m))), cr, "measure", "Cells", m)
    measures[[m]] <- N("Cells", m)
  }
  for (m in intersect(missing_measures, api_behaviour_measures)) first_bad(!empty("Cells", m), cr, "missing_measure", "Cells", m)
  per_sample <- table(factor(c_id, levels = s_id))
  first_bad(as.integer(per_sample) != pmin(samples$cells, cap), sr, "cells_rows", "Samples", "cells")
  for (b in api_behaviour_states) {
    n <- as.integer(table(factor(c_id[c_behaviour == b], levels = s_id)))
    first_bad(n > samples[[b]] | (samples$cells <= cap & n != samples[[b]]), sr, "cells_behaviour", "Samples", b)
  }
  if (length(cr) > 1000L * cap) fail("size", "Cells")
  cell_frame <- data.frame(sample_id = c_id, seq = as.integer(c_seq), behaviour = c_behaviour, x = ux, y = uy, stringsAsFactors = FALSE)
  cell_frame[api_behaviour_measures] <- measures

  # Background.
  gr <- rows_of("Background")
  n_background <- length(gr)
  if (if (identical(provenance$backgroundStatus, "ok")) n_background < 1L || n_background > 2000L else n_background != 0L)
    fail("background_rows", "Provenance", match("background_status", api_behaviour_keys) + 1L, "background_status")
  g_seq <- N("Background", "seq")
  first_bad(is.na(g_seq) | g_seq != seq_along(gr), gr, "seq", "Background", "seq")
  g_behaviour <- X("Background", "behaviour")
  first_bad(!g_behaviour %in% api_behaviour_states, gr, "behaviour", "Background", "behaviour")
  gx <- N("Background", "umap_x"); gy <- N("Background", "umap_y")
  first_bad(is.na(gx) | is.na(gy), gr, "umap", "Background", "umap_x")
  background <- data.frame(behaviour = g_behaviour, x = gx, y = gy, stringsAsFactors = FALSE)

  samples$low <- samples$cells < provenance$minCells
  list(name = name, sha256 = digest::digest(file = path, algo = "sha256"), provenance = provenance, draws = draws,
    samples = samples, transitions = transitions, cells = cell_frame, background = background)
}

# Whether a workbook is a behaviour workbook by its format probe alone (first sheet Provenance with dataset_kind in A2).
# For files that no Admin lookup classified (a staff upload, a stored dataset); a lipid workbook (first sheet
# Abundance) answers FALSE and keeps today's path. Never raises.
api_behaviour_probe <- function(path) tryCatch({
  entries <- zip::zip_list(path)$filename
  if (!all(c("xl/workbook.xml", "xl/worksheets/sheet1.xml") %in% entries)) return(FALSE)
  stage <- tempfile("behaviour-probe-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  zip::unzip(path, files = intersect(c("xl/workbook.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"), entries), exdir = stage)
  book <- xml2::read_xml(file.path(stage, "xl/workbook.xml"))
  first <- xml2::xml_attr(xml2::xml_find_first(book, "/d1:workbook/d1:sheets/d1:sheet", api_behaviour_ns), "name")
  if (!identical(first, "Provenance")) return(FALSE)
  sst <- if (file.exists(file.path(stage, "xl/sharedStrings.xml"))) xml2::xml_text(xml2::xml_find_first(
    xml2::xml_find_all(xml2::read_xml(file.path(stage, "xl/sharedStrings.xml")), "/d1:sst/d1:si", api_behaviour_ns), "d1:t", api_behaviour_ns)) else character()
  x <- api_behaviour_sheet_cells(file.path(stage, "xl/worksheets/sheet1.xml"), sst, integer(), 2L)
  nrow(x$txt) >= 2L && identical(x$txt[2L, 1L], "dataset_kind") && identical(x$txt[2L, 2L], "behaviour")
}, error = function(e) FALSE)

# ------------------------------------------------------------------------------------------------------ the statistics
# Section 11: median (R median, quantile type 7 at 0.5) and range; from 2 subjects; below 3 the Atlas's own sentence
# (ATLAS app/lib/core/compare.ts:449-450, MIN_SUBJECTS = 3 at :255); one subject is the point alone. Low samples are
# included and marked, never dropped. Never a test or a p-value.
api_behaviour_too_small <- "A group has fewer than 3 people: shown, but too small to test."
api_behaviour_stats <- function(key, values) {
  n <- length(values)
  list(key = key, n = n, median = if (n >= 2L) stats::median(values) else NA, min = if (n >= 2L) min(values) else NA,
    max = if (n >= 2L) max(values) else NA, note = if (n < 3L) api_behaviour_too_small else NA)
}
api_behaviour_number <- function(patient) suppressWarnings(as.integer(sub("^PX-", "", patient)))
# Conditions: Control first, then by code point (never by locale).
api_behaviour_condition_order <- function(x) {
  x <- unique(x)
  c(intersect("Control", x), sort(setdiff(x, "Control"), method = "radix"))
}
api_behaviour_share <- function(samples, behaviour) samples[[behaviour]] / samples$cells
# Each patient's first draw by draw_order whose samples include every condition of `conditions` (decisions 22, 23).
# One row per patient, in patient-number order: patient, draw_id, draw_order.
api_behaviour_first_draws <- function(samples, conditions) {
  have <- samples[samples$condition %in% conditions, , drop = FALSE]
  if (!nrow(have)) return(have[0L, c("patient", "draw_id", "draw_order")])
  complete <- tapply(have$condition, have$draw_id, function(x) all(conditions %in% x))
  have <- have[have$draw_id %in% names(complete)[complete], , drop = FALSE]
  draws <- unique(have[, c("patient", "draw_id", "draw_order")])
  draws <- draws[order(api_behaviour_number(draws$patient), draws$draw_order), , drop = FALSE]
  draws[!duplicated(draws$patient), , drop = FALSE]
}
api_behaviour_condition_arg <- function(d, condition, required = TRUE) {
  if (is.null(condition) && !required) return(NULL)
  if (!is.character(condition) || length(condition) != 1L || is.na(condition))
    api_behaviour_fail("request_invalid", "Expected one condition.")
  if (!condition %in% d$samples$condition) api_behaviour_fail("unknown_condition", "This dataset has no sample in that condition.")
  condition
}
api_behaviour_draw_arg <- function(d, draw) {
  if (!is.character(draw) || length(draw) != 1L || is.na(draw)) api_behaviour_fail("request_invalid", "Expected one drawId.")
  if (!draw %in% d$draws$draw_id) api_behaviour_fail("unknown_draw", "This dataset has no draw with that id.")
  draw
}
api_behaviour_state_arg <- function(behaviour) {
  if (!is.character(behaviour) || length(behaviour) != 1L || !behaviour %in% api_behaviour_states)
    api_behaviour_fail("request_invalid", "Expected one behaviour, B1 to B5.")
  behaviour
}
api_behaviour_choice_arg <- function(x, choices, what) {
  if (!is.character(x) || length(x) != 1L || !x %in% choices)
    api_behaviour_fail("request_invalid", paste0("Expected ", what, ": ", paste(choices, collapse = ", "), "."))
  x
}
api_behaviour_day_label <- function(day) ifelse(is.na(day), NA_character_, paste0("D", day))
api_behaviour_counts <- function(rows) as.list(vapply(api_behaviour_states, function(b) as.integer(sum(rows[[b]])), integer(1), USE.NAMES = FALSE))

api_behaviour_summary <- function(s) {
  d <- s$data; p <- d$provenance
  days <- sort(unique(d$draws$day[!is.na(d$draws$day)]))
  loss_list <- function(loss) lapply(names(loss), function(code) list(code = code, n = unname(loss[[code]])))
  draw_order <- order(api_behaviour_number(d$draws$patient), d$draws$draw_order)
  list(datasetKind = "behaviour", draws = nrow(d$draws), samples = nrow(d$samples),
    subjects = length(unique(d$draws$patient)), cells = sum(d$samples$cells),
    conditions = I(api_behaviour_condition_order(d$samples$condition)),
    groups = I(api_behaviour_groups[api_behaviour_groups %in% d$samples$group]),
    days = lapply(days, function(x) list(label = paste0("D", x), day = x)),
    minCells = p$minCells, backgroundStatus = p$backgroundStatus, windowFrames = p$windowFrames, smoothing = p$smoothing,
    measureUnits = p$measureUnits, missingMeasures = I(p$missingMeasures),
    # Additions beyond the P4/P5 interface (reported): the draws and samples a picker and the "not exported" lists need.
    drawList = lapply(draw_order, function(i) list(drawId = d$draws$draw_id[[i]], patient = d$draws$patient[[i]],
      group = d$draws$group[[i]], day = d$draws$day[[i]], drawOrder = d$draws$draw_order[[i]], status = d$draws$status[[i]],
      conditionsFilmed = d$draws$conditions_filmed[[i]], conditionsExported = d$draws$conditions_exported[[i]],
      losses = loss_list(d$draws$losses[[i]]))),
    sampleList = lapply(seq_len(nrow(d$samples)), function(i) list(sampleId = d$samples$sample_id[[i]],
      drawId = d$samples$draw_id[[i]], patient = d$samples$patient[[i]], condition = d$samples$condition[[i]])))
}

api_behaviour_quality <- function(s) {
  sm <- s$data$samples
  list(cellsPerSample = lapply(seq_len(nrow(sm)), function(i) list(sampleId = sm$sample_id[[i]], cells = sm$cells[[i]], low = sm$low[[i]])),
    # Workbook v1 pools a sample's positions (section 3.3): it carries no per-position counts, so the gap between
    # positions cannot be computed (CONTEXT.md, interface correction after P4): empty, with the note the panel shows.
    positionsAgree = list(), positionsAgreeNote = "Not available: positions are pooled in the dataset.",
    minutes = lapply(seq_len(nrow(sm)), function(i) list(sampleId = sm$sample_id[[i]], condition = sm$condition[[i]],
      minutes = sm$minutes[[i]])))
}

api_behaviour_mix <- function(s, body) {
  d <- s$data; sm <- d$samples
  level <- api_behaviour_choice_arg(body$level, c("sample", "group", "visit"), "level")
  row_of <- function(key, label, rows) list(key = key, label = label, counts = api_behaviour_counts(rows),
    cells = as.integer(sum(rows$cells)), low = any(rows$low))
  if (identical(level, "sample")) {
    draw <- api_behaviour_draw_arg(d, body$drawId)
    condition <- api_behaviour_condition_arg(d, body$condition, required = FALSE)
    mine <- sm[sm$draw_id == draw, , drop = FALSE]
    # One condition: that sample beside its draw's Control (section 11, level 1); none: every sample of the draw.
    if (!is.null(condition)) mine <- mine[mine$condition %in% c("Control", condition), , drop = FALSE]
    mine <- mine[order(match(mine$condition, api_behaviour_condition_order(mine$condition))), , drop = FALSE]
    return(list(rows = lapply(seq_len(nrow(mine)), function(i) row_of(mine$sample_id[[i]], mine$condition[[i]], mine[i, , drop = FALSE]))))
  }
  condition <- api_behaviour_condition_arg(d, body$condition)
  if (identical(level, "group")) {
    # Each patient counts once (ATLAS compare.ts:1-6): the patient's first draw with the condition, its pooled share
    # per behaviour, then the mean of those shares over the group's subjects; never counts pooled across patients
    # (CONTEXT.md, interface correction after P4). Diagnosis pending keeps its own row with its n, for the client to
    # show apart (interface amendments after the P5a review).
    first <- api_behaviour_first_draws(sm, condition)
    chosen <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
    groups <- api_behaviour_groups[api_behaviour_groups %in% chosen$group]
    return(list(rows = lapply(groups, function(g) {
      rows <- chosen[chosen$group == g, , drop = FALSE]
      shares <- vapply(api_behaviour_states, function(b) mean(rows[[b]] / rows$cells), numeric(1), USE.NAMES = FALSE)
      list(key = g, label = g, shares = as.list(shares), counts = NULL, cells = as.integer(sum(rows$cells)),
        low = any(rows$low), n = length(unique(rows$patient)))
    })))
  }
  patient <- body$patient
  if (!is.character(patient) || length(patient) != 1L || !patient %in% d$draws$patient)
    api_behaviour_fail("unknown_patient", "This dataset has no such patient.")
  # Over visits: one row per numbered day of the patient (one draw per day, guaranteed by the workbook), whatever the
  # draw's status; undated draws are never on the day axis. exported: the draw's sample in this condition; absent: the
  # draw was exported without this condition; withheld or nothing: the draw's status. reasons: the draw's loss codes
  # (Draws.losses, closed list, in its order). counts, cells and low only for an exported row.
  draws <- d$draws[d$draws$patient == patient & !is.na(d$draws$day), , drop = FALSE]
  draws <- draws[order(draws$day), , drop = FALSE]
  list(rows = lapply(seq_len(nrow(draws)), function(i) {
    draw <- draws$draw_id[[i]]
    sample <- sm[sm$draw_id == draw & sm$condition == condition, , drop = FALSE]
    status <- if (nrow(sample)) "exported" else if (identical(draws$status[[i]], "exported")) "absent" else draws$status[[i]]
    reasons <- I(names(draws$losses[[i]]) %||% character())
    if (nrow(sample)) c(row_of(paste0("D", draws$day[[i]]), paste0("D", draws$day[[i]]), sample),
      list(drawId = draw, day = draws$day[[i]], status = status, reasons = reasons))
    else list(key = paste0("D", draws$day[[i]]), label = paste0("D", draws$day[[i]]), counts = NULL, cells = NULL, low = NULL,
      drawId = draw, day = draws$day[[i]], status = status, reasons = reasons)
  }))
}

api_behaviour_point <- function(rows, behaviour) lapply(seq_len(nrow(rows)), function(i) list(patient = rows$patient[[i]],
  group = rows$group[[i]], drawId = rows$draw_id[[i]], drawOrder = rows$draw_order[[i]], day = rows$day[[i]],
  value = rows[[behaviour]][[i]] / rows$cells[[i]], cells = rows$cells[[i]], low = rows$low[[i]]))

api_behaviour_points <- function(s, body) {
  d <- s$data; sm <- d$samples
  behaviour <- api_behaviour_state_arg(body$behaviour)
  condition <- api_behaviour_condition_arg(d, body$condition)
  level <- api_behaviour_choice_arg(body$level, c("group", "visit"), "level")
  if (identical(level, "group")) {
    first <- api_behaviour_first_draws(sm, condition)
    rows <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
    rows <- rows[order(api_behaviour_number(rows$patient)), , drop = FALSE]
    value <- api_behaviour_share(rows, behaviour)
    # Diagnosis pending patients are listed (counted apart) but never summarised in a group.
    groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% rows$group], "Diagnosis pending")
    return(list(points = api_behaviour_point(rows, behaviour),
      summaries = lapply(groups, function(g) api_behaviour_stats(g, value[rows$group == g]))))
  }
  rows <- sm[sm$condition == condition, , drop = FALSE]
  rows <- rows[order(api_behaviour_number(rows$patient), rows$draw_order), , drop = FALSE]
  value <- api_behaviour_share(rows, behaviour)
  days <- sort(unique(rows$day[!is.na(rows$day)]))
  list(points = api_behaviour_point(rows, behaviour),
    summaries = lapply(days, function(x) api_behaviour_stats(paste0("D", x), value[!is.na(rows$day) & rows$day == x])))
}

api_behaviour_day_arg <- function(x) {
  if (is.character(x) && length(x) == 1L && grepl("^D[0-9]{1,3}$", x)) x <- as.integer(substring(x, 2L))
  if (!is.numeric(x) || length(x) != 1L || is.na(x) || x != floor(x) || x < 0 || x > 999)
    api_behaviour_fail("request_invalid", "Expected a day: a whole number or D<day>.")
  as.integer(x)
}
api_behaviour_pairs <- function(s, body) {
  d <- s$data; sm <- d$samples
  behaviour <- api_behaviour_state_arg(body$behaviour)
  mode <- api_behaviour_choice_arg(body$mode, c("condition", "visit"), "mode")
  # Each end carries its cells and low mark, so a low sample stays drawn and marked on both ends (never dropped).
  pair <- function(patient, group, draw, ra, rb) {
    a <- api_behaviour_share(ra, behaviour); b <- api_behaviour_share(rb, behaviour)
    list(patient = patient, group = group, drawId = draw, a = a, b = b, change = b - a, cellsA = ra$cells, cellsB = rb$cells,
      lowA = ra$low, lowB = rb$low)
  }
  if (identical(mode, "condition")) {
    a <- api_behaviour_condition_arg(d, body$a); b <- api_behaviour_condition_arg(d, body$b)
    if (identical(a, b)) api_behaviour_fail("request_invalid", "Expected two different conditions.")
    # Within one draw: each patient's first draw by draw_order with both conditions (ATLAS pairSample).
    first <- api_behaviour_first_draws(sm, c(a, b))
    pairs <- lapply(seq_len(nrow(first)), function(i) {
      ra <- sm[sm$draw_id == first$draw_id[[i]] & sm$condition == a, , drop = FALSE]
      rb <- sm[sm$draw_id == first$draw_id[[i]] & sm$condition == b, , drop = FALSE]
      pair(first$patient[[i]], ra$group, first$draw_id[[i]], ra, rb)
    })
  } else {
    condition <- api_behaviour_condition_arg(d, body$condition)
    a <- api_behaviour_day_arg(body$a); b <- api_behaviour_day_arg(body$b)
    if (identical(a, b)) api_behaviour_fail("request_invalid", "Expected two different days.")
    rows <- sm[sm$condition == condition & !is.na(sm$day), , drop = FALSE]
    patients <- unique(rows$patient[order(api_behaviour_number(rows$patient))])
    pairs <- Filter(Negate(is.null), lapply(patients, function(p) {
      ra <- rows[rows$patient == p & rows$day == a, , drop = FALSE]; rb <- rows[rows$patient == p & rows$day == b, , drop = FALSE]
      # No day a sample in this condition: no change shown, never imputed.
      if (nrow(ra) != 1L || nrow(rb) != 1L) return(NULL)
      pair(p, rb$group, rb$draw_id, ra, rb)
    }))
  }
  change <- vapply(pairs, `[[`, numeric(1), "change")
  groups <- vapply(pairs, `[[`, character(1), "group")
  in_groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% groups], "Diagnosis pending")
  # Diagnosis pending patients stay in `pairs` (counted apart) and out of every summary, the overall one included
  # (decision 6; CONTEXT.md, interface correction after P4).
  list(pairs = pairs, summary = api_behaviour_stats(NA, change[groups != "Diagnosis pending"])[c("n", "median", "min", "max", "note")],
    # The response per group (section 11, level 2), pending left out.
    summaries = lapply(in_groups, function(g) api_behaviour_stats(g, change[groups == g])))
}

api_behaviour_transition_reason <- function(d, draw) {
  loss <- d$draws$losses[[match(draw, d$draws$draw_id)]]
  codes <- intersect(names(loss), api_behaviour_transition_codes)
  if (length(codes) == 1L) codes else "transitions_missing"
}
# Between groups (section 11, level 2): each patient's first draw with the condition (one draw per patient, never a later
# one when that sample's transitions are missing); a sample with missing transitions is counted in `missing`, never
# read as zeros. Per patient the row shares count / row sum of each `from` row with a sum above 0 (a row with sum 0 is
# skipped for that row only); per matrix cell the median and range over the patients that have that row (`n` of them;
# null when none; one patient: no median and no range). Diagnosis pending stays out (decision 6).
api_behaviour_transitions_group <- function(d, condition) {
  sm <- d$samples
  first <- api_behaviour_first_draws(sm, condition)
  chosen <- sm[sm$draw_id %in% first$draw_id & sm$condition == condition, , drop = FALSE]
  groups <- setdiff(api_behaviour_groups[api_behaviour_groups %in% chosen$group], "Diagnosis pending")
  list(groups = lapply(groups, function(g) {
    rows <- chosen[chosen$group == g, , drop = FALSE]
    ok <- rows[rows$transitions_status == "ok", , drop = FALSE]
    shares <- lapply(ok$sample_id, function(id) {
      m <- d$transitions[[id]]
      sums <- rowSums(m)
      out <- m / sums
      out[sums == 0, ] <- NA
      out
    })
    cells <- lapply(seq_len(5L), function(i) lapply(seq_len(5L), function(j) {
      values <- vapply(shares, function(x) x[i, j], numeric(1))
      values <- values[!is.na(values)]
      if (!length(values)) return(NULL)
      api_behaviour_stats(NA, values)[c("n", "median", "min", "max")]
    }))
    n <- length(unique(ok$patient))
    list(key = g, n = n, missing = sum(rows$transitions_status == "missing"),
      note = if (n < 3L) api_behaviour_too_small else NA, cells = cells)
  }))
}
api_behaviour_transitions <- function(s, body) {
  d <- s$data; sm <- d$samples
  condition <- api_behaviour_condition_arg(d, body$condition)
  level <- if (is.null(body$level)) "sample" else api_behaviour_choice_arg(body$level, c("sample", "visit", "group"), "level")
  if (identical(level, "group")) return(api_behaviour_transitions_group(d, condition))
  if (!is.null(body$drawId)) {
    draws <- api_behaviour_draw_arg(d, body$drawId)
  } else if (!is.null(body$patient)) {
    if (!is.character(body$patient) || length(body$patient) != 1L || !body$patient %in% d$draws$patient)
      api_behaviour_fail("unknown_patient", "This dataset has no such patient.")
    mine <- sm[sm$patient == body$patient & sm$condition == condition, , drop = FALSE]
    draws <- mine$draw_id[order(mine$draw_order)]
  } else api_behaviour_fail("request_invalid", "Expected a drawId or a patient.")
  list(items = lapply(draws, function(draw) {
    row <- sm[sm$draw_id == draw & sm$condition == condition, , drop = FALSE]
    day <- d$draws$day[[match(draw, d$draws$draw_id)]]
    if (!nrow(row)) return(list(drawId = draw, day = day, status = "missing", reason = "condition_not_exported", counts = NA))
    if (identical(row$transitions_status, "missing"))
      return(list(drawId = draw, day = day, status = "missing", reason = api_behaviour_transition_reason(d, draw), counts = NA))
    m <- d$transitions[[row$sample_id]]
    list(drawId = draw, day = day, status = "ok", reason = NA, counts = lapply(seq_len(5L), function(i) as.list(unname(m[i, ]))))
  }))
}

api_behaviour_sample_arg <- function(d, body) {
  draw <- api_behaviour_draw_arg(d, body$drawId)
  condition <- api_behaviour_condition_arg(d, body$condition)
  row <- d$samples[d$samples$draw_id == draw & d$samples$condition == condition, , drop = FALSE]
  if (!nrow(row)) api_behaviour_fail("unknown_sample", "This draw has no sample in that condition.")
  row
}
api_behaviour_cells <- function(s, body) {
  d <- s$data
  row <- api_behaviour_sample_arg(d, body)
  cells <- d$cells[d$cells$sample_id == row$sample_id, , drop = FALSE]
  bg <- d$background
  list(cells = lapply(seq_len(nrow(cells)), function(i) list(seq = cells$seq[[i]], behaviour = cells$behaviour[[i]],
      x = cells$x[[i]], y = cells$y[[i]])),
    background = lapply(seq_len(nrow(bg)), function(i) list(behaviour = bg$behaviour[[i]], x = bg$x[[i]], y = bg$y[[i]])),
    backgroundStatus = d$provenance$backgroundStatus)
}
# Units are never added: Nexo shows the Atlas's own setting and "units not confirmed" (P0-ANSWERS round 1, answer 1).
api_behaviour_units_notes <- c(voxel_frame = "Units not confirmed. Atlas measure setting: voxels and frames.",
  um_min = "Units not confirmed. Atlas measure setting: micrometres and minutes.")
api_behaviour_measures_route <- function(s, body) {
  d <- s$data
  row <- api_behaviour_sample_arg(d, body)
  measure <- body$measure
  if (!is.character(measure) || length(measure) != 1L || !measure %in% api_behaviour_measures)
    api_behaviour_fail("request_invalid", "Expected one of the 27 measure names.")
  if (measure %in% d$provenance$missingMeasures)
    api_behaviour_fail("measure_missing", "The Atlas version of this dataset does not declare this measure.")
  cells <- d$cells[d$cells$sample_id == row$sample_id, , drop = FALSE]
  list(measure = measure, unitsNote = unname(api_behaviour_units_notes[[d$provenance$measureUnits]]),
    byBehaviour = lapply(api_behaviour_states, function(b) {
      values <- cells[[measure]][cells$behaviour == b & !is.na(cells[[measure]])]
      # The median and range of these cells (section 11, level 1; interface amendments after P5a). Cells of one
      # sample, not people: no "fewer than 3 people" note (the amended interface has none here).
      c(list(behaviour = b, values = I(values)), api_behaviour_stats(b, values)[c("n", "median", "min", "max")])
    }))
}

# ------------------------------------------------------------------------------------------------------------- sessions
api_behaviour_settings_check <- function(settings) {
  if (is.null(settings) || (is.list(settings) && !length(settings))) return(structure(list(), names = character()))
  if (!is.list(settings) || is.null(names(settings)) || any(!nzchar(names(settings))))
    api_behaviour_fail("request_invalid", "Behaviour settings must be a JSON object.")
  if (nchar(api_nexo_json(settings), type = "bytes") > 64 * 1024)
    api_behaviour_fail("request_invalid", "Behaviour settings exceed 64 KiB.")
  settings
}
api_behaviour_new_session <- function(data, dataset, settings, canvas = NULL, nexo = NULL) {
  s <- list2env(list(datasetKind = "behaviour", data = data, dataset = dataset, settings = settings,
    canvas = canvas %||% list(version = "1", libraryHidden = FALSE, nodes = list()), nexo = nexo,
    engineRevision = 0L, dirty = FALSE, broken = FALSE, closed = FALSE, cards = new.env(parent = emptyenv()),
    receipt = "read from behaviour dataset v1"), parent = emptyenv())
  s$created <- s$last_used <- Sys.time()
  s
}
# A behaviour workbook, its bytes kept by sha256 while this process runs, so a reopened checkpoint reads the same file.
api_behaviour_workbooks <- new.env(parent = emptyenv())
api_behaviour_keep <- function(path, sha) {
  if (!is.null(api_behaviour_workbooks[[sha]]) && file.exists(api_behaviour_workbooks[[sha]])) return(invisible(sha))
  if (length(ls(api_behaviour_workbooks)) >= 8L) {
    old <- ls(api_behaviour_workbooks)[[1L]]; unlink(api_behaviour_workbooks[[old]]); rm(list = old, envir = api_behaviour_workbooks)
  }
  kept <- tempfile("behaviour-workbook-", fileext = ".xlsx")
  if (file.copy(path, kept, overwrite = TRUE)) api_behaviour_workbooks[[sha]] <- kept
  invisible(sha)
}
# Open (or reuse while clean) a behaviour session from a workbook at `path`. `admin`: the Admin provenance (a behaviour
# lookup answered), or NULL for a staff upload, then kept in the store's datasets project so a checkpoint can reopen it.
api_behaviour_session <- function(path, settings = NULL, name = basename(path), admin = NULL, collab = NULL, store = FALSE) {
  if (!is.null(collab)) api_behaviour_fail("kind_not_supported",
    "Nexo cannot open a behaviour dataset in a shared project yet.")
  settings <- api_behaviour_settings_check(settings)
  data <- api_behaviour_read(path, "behaviour", name)
  key <- digest::digest(list("behaviour-v1", data$sha256, settings), algo = "sha256")
  for (id in ls(api_sessions)) {
    s <- api_sessions[[id]]
    if (identical(s$datasetKind, "behaviour") && !identical(s$kind, "collab") && identical(s$sha256, key) &&
        identical(s$dataset$adminDatasetId, admin$adminDatasetId) && identical(s$dataset$openedBy, admin$openedBy)) {
      if (isTRUE(s$broken) || isTRUE(s$closed)) api_session_close(s) else if (!isTRUE(s$dirty)) { s$last_used <- Sys.time(); return(s) }
    }
  }
  dataset <- list(sha256 = data$sha256, format = 1L, name = name, datasetKind = "behaviour")
  if (store && is.null(admin)) {
    record <- api_store()$save(api_dataset_project(), path, paste0("behaviour-", substr(data$sha256, 1L, 12L)))
    dataset$datasetId <- record$id
  }
  api_behaviour_keep(path, data$sha256)
  api_session_make_room()
  s <- api_behaviour_new_session(data, c(dataset, admin), settings)
  if (identical(admin$openedBy$view, "client")) s$workspace <- api_client_workspace(admin$openedBy$clientId)
  s$sessionId <- api_session_id(); s$lineage <- s$sessionId; s$kind <- "legacy"
  if (is.null(s$workspace)) s$workspace <- api_workspace()
  s$sha256 <- key
  api_sessions[[s$sessionId]] <- s
  s
}
api_behaviour_session_response <- function(s) list(sessionId = s$sessionId, workspace = s$workspace,
  projectWorkspace = if (is.null(s$dataset$openedBy$clientId)) s$workspace else api_client_workspace(s$dataset$openedBy$clientId),
  generation = api_session_generation, engineRevision = s$engineRevision %||% 0L, checkpointSha256 = s$sha256,
  datasetKind = "behaviour", preparation = list(revision = NA, check = s$receipt), settings = s$settings,
  canvas = s$canvas, nexo = s$nexo, dataset = s$dataset, summary = api_behaviour_summary(s))
api_behaviour_session_close <- function(s) {
  s$closed <- TRUE
  if (!is.null(s$sessionId) && exists(s$sessionId, api_sessions, inherits = FALSE)) {
    rm(list = s$sessionId, envir = api_sessions)
    assign(s$sessionId, TRUE, envir = api_sessions_closed)
  }
  invisible(NULL)
}
# A behaviour route's session: the caller's (api_session_get's scope rules) and of the behaviour kind.
api_behaviour_session_get <- function(id, caller = NULL) {
  s <- api_session_get(id, caller)
  if (!identical(s$datasetKind, "behaviour")) api_behaviour_fail("not_behaviour", "This session is not a behaviour dataset session.")
  s
}
# Every behaviour route answers its 422 body itself.
api_behaviour_answer <- function(res, expr) tryCatch(expr, api_behaviour_error = function(e) { res$status <- 422L; e$payload })

# ---------------------------------------------------------------------------------------------------------- checkpoints
api_behaviour_member <- "behaviour-session.json"
api_behaviour_canvas_member <- "behaviour-canvas-v1.json"
# The canvas envelope (the API never reads a card; the app validates its own nodes): version "1", nodes a list of
# objects, libraryHidden true or false when present, at most 2 MiB.
api_behaviour_canvas_check <- function(state) {
  bad <- function(message) api_abort("api_bad_request", message)
  if (!is.list(state) || is.null(names(state))) bad("Behaviour canvas must be a JSON object.")
  if (!identical(as.character(state$version), "1")) bad("Unsupported behaviour canvas version.")
  if (!is.null(state$libraryHidden) && !(is.logical(state$libraryHidden) && length(state$libraryHidden) == 1L && !is.na(state$libraryHidden)))
    bad("Behaviour canvas libraryHidden must be true or false.")
  nodes <- state$nodes %||% list()
  if (!is.list(nodes) || !all(vapply(nodes, function(n) is.list(n) && !is.null(names(n)), logical(1))))
    bad("Behaviour canvas nodes must be a list of objects.")
  if (!length(nodes)) state$nodes <- list()
  if (nchar(api_nexo_json(state), type = "bytes") > api_nexo_limit) bad("Behaviour canvas exceeds 2 MiB.")
  state
}
api_behaviour_canvas_validate <- function(s, token, state) {
  if (!is.character(token) || length(token) != 1L || is.na(token) || !grepl("^[A-Za-z0-9_.:-]{1,160}$", token))
    api_abort("api_bad_request", "Invalid canvas checkpoint token.")
  checked <- tryCatch(api_behaviour_canvas_check(state), error = identity)
  if (inherits(checked, "error")) return(list(ok = FALSE, message = conditionMessage(checked), state = s$canvas))
  s$canvas <- checked
  list(ok = TRUE, message = "Behaviour canvas accepted.", state = s$canvas)
}
api_behaviour_record <- function(s) {
  ds <- s$dataset
  scalar <- function(x) if (is.null(x)) NA else x
  list(format = "nexo-behaviour-session", version = 1L, datasetKind = "behaviour",
    dataset = list(adminDatasetId = scalar(ds$adminDatasetId), datasetId = scalar(ds$datasetId),
      orderCode = scalar(ds$orderCode), version = scalar(ds$version), sha256 = ds$sha256, format = 1L, name = ds$name),
    settings = if (length(s$settings)) s$settings else structure(list(), names = character()))
}
# The checkpoint ZIP: fixed entry dates, so the same session state gives the same bytes (and the store keeps one copy).
api_behaviour_checkpoint_write <- function(s, path) {
  stage <- tempfile("behaviour-checkpoint-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  members <- c(api_behaviour_member, api_behaviour_canvas_member)
  writeLines(api_nexo_json(api_behaviour_record(s)), file.path(stage, api_behaviour_member), useBytes = TRUE)
  writeLines(api_nexo_json(s$canvas), file.path(stage, api_behaviour_canvas_member), useBytes = TRUE)
  if (!is.null(s$nexo)) {
    writeLines(api_nexo_json(s$nexo), file.path(stage, api_nexo_member), useBytes = TRUE)
    members <- c(members, api_nexo_member)
  }
  Sys.setFileTime(file.path(stage, members), as.POSIXct("1980-01-01 00:00:00", tz = "UTC"))
  zip::zip(path, files = members, root = stage, mode = "cherry-pick")
  invisible(path)
}
api_behaviour_checkpoint_save <- function(s, label, canvas, nexo = s$nexo, caller = NULL, collab = FALSE, settings = NULL) {
  project <- api_scope_allow(caller, api_session_workspace(s, caller))
  api_storage_label(label)
  if (!is.list(canvas)) api_abort("api_bad_request", "Expected canvas with token and state.")
  state <- api_behaviour_canvas_check(canvas$state)
  nexo <- api_nexo_check(nexo)
  previous <- list(canvas = s$canvas, nexo = s$nexo, settings = s$settings)
  s$canvas <- state; s$nexo <- nexo
  if (!is.null(settings)) s$settings <- tryCatch(api_behaviour_settings_check(settings),
    api_behaviour_error = function(e) { s$canvas <- previous$canvas; s$nexo <- previous$nexo; api_abort("api_bad_request", conditionMessage(e)) })
  tmp <- tempfile(fileext = ".zip"); on.exit(unlink(tmp))
  tryCatch(api_behaviour_checkpoint_write(s, tmp), error = function(e) {
    s$canvas <- previous$canvas; s$nexo <- previous$nexo; s$settings <- previous$settings; stop(e)
  })
  store <- api_store()
  record <- store$save(project, tmp, label, lineage = if (identical(label, "autosave")) s$lineage else NULL,
    collab = collab, source = api_checkpoint_source_id(s))
  s$sha256 <- record$sha256; s$dirty <- FALSE
  if (identical(label, "autosave") && !isTRUE(record$collab)) {
    autosaves <- Filter(function(x) identical(x$name, "autosave") && !isTRUE(x$collab) &&
      identical(x$lineage, record$lineage), store$list(project))
    if (length(autosaves) > 5L) for (x in autosaves[-seq_len(5L)]) store$delete(project, x$id)
  }
  c(if (is.null(caller)) api_checkpoint_record(record) else api_checkpoint_scoped_record(record, project), list(near_limit = FALSE))
}
api_behaviour_checkpoint_is <- function(path) tryCatch(api_behaviour_member %in% zip::zip_list(path)$filename, error = function(e) FALSE)
# The R envelope check of a behaviour checkpoint: exactly its members, each bounded, JSON of the expected shape.
api_behaviour_checkpoint_read <- function(path) {
  bad <- function() api_abort("api_unprocessable", "This behaviour checkpoint is not valid.")
  entries <- tryCatch(zip::zip_list(path), error = function(e) bad())
  names <- entries$filename
  allowed <- c(api_behaviour_member, api_behaviour_canvas_member, api_nexo_member)
  if (anyDuplicated(names) || any(!names %in% allowed) || !all(c(api_behaviour_member, api_behaviour_canvas_member) %in% names)) bad()
  if (any(entries$uncompressed_size > api_nexo_limit)) bad()
  read <- function(member) {
    if (!member %in% names) return(NULL)
    con <- unz(path, member); on.exit(close(con))
    tryCatch(jsonlite::fromJSON(paste(readLines(con, warn = FALSE, encoding = "UTF-8"), collapse = "\n"), simplifyVector = FALSE),
      error = function(e) bad())
  }
  record <- read(api_behaviour_member)
  text <- function(x) is.character(x) && length(x) == 1L && !is.na(x) && nzchar(x)
  ds <- record$dataset
  if (!is.list(record) || !identical(record$format, "nexo-behaviour-session") || !identical(as.integer(record$version), 1L) ||
      !identical(record$datasetKind, "behaviour") || !is.list(ds) || !text(ds$sha256) || !grepl("^[0-9a-f]{64}$", ds$sha256) ||
      !identical(as.integer(ds$format), 1L) ||
      !(is.null(ds$adminDatasetId) || grepl("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$", ds$adminDatasetId)) ||
      !(is.null(ds$datasetId) || (text(ds$datasetId) && grepl("^[0-9a-f]{64}$", ds$datasetId))) ||
      (is.null(ds$adminDatasetId) && is.null(ds$datasetId)) ||
      !(is.null(ds$version) || (is.numeric(ds$version) && length(ds$version) == 1L && ds$version >= 1 && ds$version == floor(ds$version))))
    bad()
  settings <- tryCatch(api_behaviour_settings_check(record$settings), error = function(e) bad())
  canvas <- tryCatch(api_behaviour_canvas_check(read(api_behaviour_canvas_member)), error = function(e) bad())
  nexo <- tryCatch(api_nexo_check(read(api_nexo_member)), error = function(e) bad())
  list(dataset = ds, settings = settings, canvas = canvas, nexo = nexo)
}
# The checkpoint's workbook: the bytes this process kept by sha256, else its source (the Admin's behaviour reader, or
# the store's datasets project for a staff upload); always the recorded sha256, never another version.
api_behaviour_workbook <- function(ds, workspace = api_workspace()) {
  path <- tempfile("behaviour-reopen-", fileext = ".xlsx")
  kept <- api_behaviour_workbooks[[ds$sha256]]
  if (!is.null(kept) && file.exists(kept)) file.copy(kept, path, overwrite = TRUE)
  else if (!is.null(ds$adminDatasetId)) {
    tryCatch(api_dataset_admin(ds$adminDatasetId, path, NULL, list(service = TRUE, workspaces = workspace), kinds = "behaviour"),
      api_dataset_admin_error = function(e) NULL, api_dataset_choices = function(e) NULL)
  } else if (!is.null(ds$datasetId)) {
    tryCatch(api_store()$load(api_dataset_project(), ds$datasetId, path), error = function(e) NULL)
  }
  if (!file.exists(path) || !identical(digest::digest(file = path, algo = "sha256"), ds$sha256)) {
    unlink(path)
    api_abort("api_conflict", "The behaviour dataset this checkpoint was saved from cannot be read as it was saved.")
  }
  path
}
api_behaviour_session_for_checkpoint <- function(path, collab = NULL, workspace = api_workspace()) {
  if (!is.null(collab)) api_behaviour_fail("kind_not_supported", "Nexo cannot open a behaviour dataset in a shared project yet.")
  sha <- digest::digest(file = path, algo = "sha256")
  for (id in ls(api_sessions)) {
    s <- api_sessions[[id]]
    if (identical(s$datasetKind, "behaviour") && !identical(s$kind, "collab") && identical(s$sha256, sha)) {
      if (isTRUE(s$broken) || isTRUE(s$closed)) api_session_close(s) else if (!isTRUE(s$dirty)) { s$last_used <- Sys.time(); return(s) }
    }
  }
  checkpoint <- api_behaviour_checkpoint_read(path)
  workbook <- api_behaviour_workbook(checkpoint$dataset, workspace); on.exit(unlink(workbook))
  data <- api_behaviour_read(workbook, "behaviour", checkpoint$dataset$name %||% "behaviour-dataset.xlsx")
  api_behaviour_keep(workbook, data$sha256)
  api_session_make_room()
  ds <- Filter(Negate(is.null), checkpoint$dataset)
  ds$datasetKind <- "behaviour"
  s <- api_behaviour_new_session(data, ds, checkpoint$settings, checkpoint$canvas, checkpoint$nexo)
  s$sessionId <- api_session_id(); s$kind <- "legacy"; s$workspace <- workspace; s$sha256 <- sha
  api_sessions[[s$sessionId]] <- s
  s
}
