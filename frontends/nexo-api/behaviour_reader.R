# The behaviour workbook v1 reader of the Nexo API (campaign "Nexo for behaviour datasets", phase P4; split out of
# behaviour.R): constants, the package and sheet checks of docs/integration/behaviour-dataset.md sections 2, 5, 7 and 9,
# the format probe and the lazily loaded Cells and Background sheets. Sourced by behaviour.R.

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


# The Cells and Background sheets, loaded lazily (decision G3): the rows of one sample, and the background.
api_behaviour_cells_of <- function(d, sample_id) d$cells[d$cells$sample_id == sample_id, , drop = FALSE]
api_behaviour_background_of <- function(d) d$background
