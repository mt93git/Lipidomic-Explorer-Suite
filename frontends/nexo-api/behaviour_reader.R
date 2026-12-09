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
# The largest integer a double (and the Admin build's JavaScript numbers) holds exactly, 2^53 - 1 (decision G6.4): a count
# or total above it could not reach the wire exactly, so the reader refuses it with that column's own check code.
api_behaviour_max_safe <- 9007199254740991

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

# ------------------------------------------------------------------------------------------------ package and streaming
# Reader bounds checked from the zip central directory BEFORE anything is inflated (P4ASTRA-5): each part has its own
# cap (generous against the largest workbook section 9 allows, about 10x a part's real size), the sum the unpacked cap.
api_behaviour_part_caps <- c(`[Content_Types].xml` = 65536, `_rels/.rels` = 65536, `docProps/app.xml` = 65536,
  `docProps/core.xml` = 65536, `xl/workbook.xml` = 65536, `xl/_rels/workbook.xml.rels` = 65536, `xl/styles.xml` = 65536,
  `xl/theme/theme1.xml` = 65536, `xl/sharedStrings.xml` = 8 * 1024^2,
  `xl/worksheets/sheet1.xml` = 1024^2, `xl/worksheets/sheet2.xml` = 16 * 1024^2, `xl/worksheets/sheet3.xml` = 16 * 1024^2,
  `xl/worksheets/sheet4.xml` = 16 * 1024^2, `xl/worksheets/sheet5.xml` = 64 * 1024^2, `xl/worksheets/sheet6.xml` = 1024^3,
  `xl/worksheets/sheet7.xml` = 16 * 1024^2)
# Data rows a sheet may hold (section 9; Provenance has 15, Behaviours one per sample, Transitions 25 per sample).
api_behaviour_row_caps <- c(Provenance = 1000, Draws = 1000, Samples = 1000, Behaviours = 1000, Transitions = 25000,
  Cells = 400000, Background = 2000)
api_behaviour_folders <- c("_rels/", "docProps/", "xl/", "xl/_rels/", "xl/theme/", "xl/worksheets/")
# The parts the v1 writer (exceljs 4.4.0, section 8) writes the same for every workbook, pinned by sha256: nothing can
# hide in them (package-root and external relationships, styles, theme). Document metadata (decision 28) likewise.
api_behaviour_pinned <- c(
  `[Content_Types].xml` = "362c9d0fd4187306003a59ae2bb170f00f90ff9dfaba50f37b7fe3d249929d54",
  `_rels/.rels` = "1285b20099c64699001f9d90ea040ca1c177fa99bc3ae8a841128874820f01a4",
  `xl/_rels/workbook.xml.rels` = "3578782a73288c18b7c57c5a28da27f5585ed6c7644815a2205d371b55e925b5",
  `xl/styles.xml` = "b162294abd5acb68586c0433eae4f5c97480787c08dda49d1fa145f3b7b0a692",
  `xl/theme/theme1.xml` = "f857ef82e4c0e273a16e5efcf5cb12ff7a9943851cbdbd992cd2722616b271ed")
api_behaviour_pinned_metadata <- c(
  `docProps/core.xml` = "f9e0697f0f176e021899d1dc368c57e68cb9c912a5b7dbf356320ebc5c952721",
  `docProps/app.xml` = "dc373da6c263c06dca095253ac4e74e810a58ada95c3f0b9a70370570b7b7e08")
api_behaviour_book_head <- paste0('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x15" ',
  'xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main">',
  '<fileVersion appName="xl" lastEdited="5" lowestEdited="5" rupBuild="9303"/>',
  '<workbookPr defaultThemeVersion="164011" filterPrivacy="1"/>')
api_behaviour_book_sheets <- paste0("<sheets>", paste(sprintf('<sheet sheetId="%d" name="%s" state="visible" r:id="rId%d"/>',
  seq_along(api_behaviour_sheets), api_behaviour_sheets, seq_along(api_behaviour_sheets) + 3L), collapse = ""), "</sheets>")
api_behaviour_book_tail <- '<calcPr calcId="171027"/></workbook>'
api_behaviour_sheet_head <- paste0('^<\\?xml version="1\\.0" encoding="UTF-8" standalone="yes"\\?>\n',
  '<worksheet xmlns="http://schemas\\.openxmlformats\\.org/spreadsheetml/2006/main" ',
  'xmlns:r="http://schemas\\.openxmlformats\\.org/officeDocument/2006/relationships" ',
  'xmlns:mc="http://schemas\\.openxmlformats\\.org/markup-compatibility/2006" mc:Ignorable="x14ac" ',
  'xmlns:x14ac="http://schemas\\.microsoft\\.com/office/spreadsheetml/2009/9/ac">',
  '<dimension ref="A1(?::[A-Z]{1,3}[1-9][0-9]{0,6})?"/>',
  '<sheetFormatPr defaultRowHeight="15" outlineLevelRow="0" outlineLevelCol="0" x14ac:dyDescent="55"/><sheetData>$')
api_behaviour_sheet_tail <- paste0('</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" ',
  'footer="0.3"/><pageSetup orientation="portrait" horizontalDpi="4294967295" verticalDpi="4294967295" scale="100" ',
  'fitToWidth="1" fitToHeight="1"/></worksheet>')
api_behaviour_chunk <- 4 * 1024^2

# XML and zip diagnostics can carry workbook text: none reaches the R warning stream or the logs (P4ASTRA-10).
api_behaviour_quiet <- function(expr) withCallingHandlers(expr,
  warning = function(w) invokeRestart("muffleWarning"), message = function(m) invokeRestart("muffleMessage"))

# Step (3): the zip's central directory. Refuses (xlsx) what cannot be a plain xlsx package: no listing, encryption,
# symbolic links or other non-file kinds, names that are absolute, climb with "..", use backslashes or repeat; (size) a
# known part over its cap or the sum over the unpacked cap. Unknown parts are never inflated (step 6 refuses them).
api_behaviour_entries <- function(path) {
  fail <- api_behaviour_invalid
  entries <- tryCatch(api_behaviour_quiet(zip::zip_list(path)), error = function(e) NULL)
  if (is.null(entries) || !nrow(entries) || !all(c("filename", "uncompressed_size", "type") %in% names(entries))) fail("xlsx")
  name <- entries$filename
  if (anyNA(name) || anyDuplicated(name) || any(!entries$type %in% c("file", "directory")) ||
      ("encryption" %in% names(entries) && any(!is.na(entries$encryption) & entries$encryption != "none")) ||
      any(!validUTF8(name)) || any(grepl("^/|\\\\|^[A-Za-z]:|(^|/)\\.\\.?(/|$)|//|[[:cntrl:]]", name)))
    fail("xlsx")
  folder <- entries$type == "directory"
  if (any(folder != grepl("/$", name))) fail("xlsx")
  size <- as.numeric(entries$uncompressed_size)
  if (anyNA(size) || any(size < 0)) fail("xlsx")
  known <- !folder & name %in% names(api_behaviour_part_caps)
  if (any(size[known] > api_behaviour_part_caps[name[known]]) || sum(size[known]) > api_behaviour_max_unpacked) fail("size")
  list(size = stats::setNames(size, name), folder = name[folder], files = name[!folder])
}
# One known part's bytes, at most its declared size (an inflated stream longer or shorter than declared: xlsx).
api_behaviour_part_raw <- function(path, pk, name) {
  size <- pk$size[[name]]
  con <- tryCatch(unz(path, name, open = "rb"), error = function(e) NULL)
  if (is.null(con)) api_behaviour_invalid("xlsx")
  on.exit(close(con))
  bytes <- tryCatch(readBin(con, "raw", size + 1), error = function(e) NULL)
  if (is.null(bytes) || length(bytes) != size) api_behaviour_invalid("xlsx")
  bytes
}
# A small XML part as a document: no DTD or entity declaration, parsed from bytes (never a path or URL), quietly.
api_behaviour_xml <- function(bytes) {
  # The writer's parts are UTF-8 (section 2): a NUL byte (UTF-16, UTF-32) is not one, and is never turned into text.
  if (any(bytes == as.raw(0L)) || length(grepRaw("<!DOCTYPE|<!ENTITY", bytes))) api_behaviour_invalid("xlsx")
  doc <- tryCatch(api_behaviour_quiet(xml2::read_xml(bytes, options = "NONET")), error = function(e) NULL)
  if (is.null(doc)) api_behaviour_invalid("xlsx")
  doc
}

# The shared strings: <sst> with <si> entries, each one <t> (a plain text) or runs (rich text, refused when a cell uses
# it). Anything else in the part (phonetic runs, other elements or attributes, comments, CDATA, processing
# instructions, extra namespaces) is hidden text: markup = TRUE (package_part, step 6).
api_behaviour_sst <- function(path, pk) {
  out <- list(text = character(), rich = logical(), markup = FALSE)
  if (!"xl/sharedStrings.xml" %in% pk$files) return(out)
  bytes <- api_behaviour_part_raw(path, pk, "xl/sharedStrings.xml")
  doc <- api_behaviour_xml(bytes)
  root <- xml2::xml_root(doc)
  main <- unname(api_behaviour_ns)
  ns <- xml2::xml_ns(doc)
  if (!identical(xml2::xml_name(root), "sst") || length(ns) != 1L || !identical(names(ns), "d1") || !identical(unname(ns[[1L]]), main))
    out$markup <- TRUE
  if (length(grepRaw("<!--|<!\\[CDATA\\[|<\\?[^x]|<\\?x[^m]", bytes[-(1:5)]))) out$markup <- TRUE
  attrs <- xml2::xml_attrs(root)
  attrs <- attrs[names(attrs) != "xmlns"]
  if (!all(names(attrs) %in% c("count", "uniqueCount")) || any(!grepl("^[0-9]{1,9}$", attrs))) out$markup <- TRUE
  kids <- xml2::xml_children(root)
  if (length(kids) && any(xml2::xml_name(kids) != "si")) out$markup <- TRUE
  if (length(xml2::xml_find_all(root, "text()[normalize-space(.) != '']"))) out$markup <- TRUE
  si <- xml2::xml_find_all(root, "d1:si", api_behaviour_ns)
  # An entry carries no attribute at all (xml:lang and any other annotation is hidden text; P4R2SOL-4, P4R2ASTRA-6).
  if (length(si) && any(lengths(xml2::xml_attrs(si)) > 0L)) out$markup <- TRUE
  n_t <- xml2::xml_find_num(si, "count(d1:t)", api_behaviour_ns)
  n_r <- xml2::xml_find_num(si, "count(d1:r)", api_behaviour_ns)
  n_all <- xml2::xml_find_num(si, "count(*)")
  # Inside an entry: <t> alone, or runs <r> of <rPr>? and <t>; nothing else, and no text outside <t>.
  if (any(n_all != n_t + n_r) || any(n_t > 1L | (n_t == 1L & n_r > 0L) | (n_t == 0L & n_r == 0L))) out$markup <- TRUE
  if (length(xml2::xml_find_all(si, ".//text()[not(parent::d1:t)][normalize-space(.) != '']", api_behaviour_ns)))
    out$markup <- TRUE
  t_attrs <- unlist(lapply(xml2::xml_find_all(si, ".//d1:t", api_behaviour_ns), function(t) names(xml2::xml_attrs(t))))
  if (length(t_attrs) && any(t_attrs != "xml:space")) out$markup <- TRUE
  if (length(xml2::xml_find_all(si, ".//d1:t/*", api_behaviour_ns))) out$markup <- TRUE
  out$rich <- n_r > 0L
  out$text <- vapply(si, function(x) paste(xml2::xml_text(xml2::xml_find_all(x, ".//d1:t", api_behaviour_ns)), collapse = ""),
    character(1))
  out
}

# Entity references of an inline string's text; NA when an ampersand starts no XML entity.
api_behaviour_unescape <- function(x) {
  amp <- !is.na(x) & grepl("&", x, fixed = TRUE)
  if (!any(amp)) return(x)
  y <- x[amp]
  bad <- grepl("&(?!(lt|gt|amp|quot|apos|#[0-9]{1,7}|#x[0-9A-Fa-f]{1,6});)", y, perl = TRUE)
  y <- gsub("&lt;", "<", y, fixed = TRUE); y <- gsub("&gt;", ">", y, fixed = TRUE)
  y <- gsub("&quot;", "\"", y, fixed = TRUE); y <- gsub("&apos;", "'", y, fixed = TRUE)
  refs <- grepl("&#", y, fixed = TRUE)
  if (any(refs)) {
    m <- gregexpr("&#x?[0-9A-Fa-f]+;", y[refs], perl = TRUE)
    regmatches(y[refs], m) <- lapply(regmatches(y[refs], m), function(r) vapply(r, function(e) {
      code <- if (startsWith(e, "&#x")) strtoi(substr(e, 4L, nchar(e) - 1L), 16L) else suppressWarnings(as.numeric(substr(e, 3L, nchar(e) - 1L)))
      if (is.na(code) || code < 1 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return("\001")
      intToUtf8(code)
    }, character(1), USE.NAMES = FALSE))
    bad[refs] <- bad[refs] | grepl("\001", y[refs], fixed = TRUE)
  }
  y <- gsub("&amp;", "&", y, fixed = TRUE)
  y[bad] <- NA_character_
  x[amp] <- y
  x
}

api_behaviour_re_row <- '(?s)<row((?:\\s+[A-Za-z_:][-A-Za-z0-9_:.]*\\s*=\\s*(?:"[^"<]*"|\'[^\'<]*\'))*)\\s*(?:/>|>(.*?)</row\\s*>)'
api_behaviour_re_cell <- '(?s)<c((?:\\s+[A-Za-z_:][-A-Za-z0-9_:.]*\\s*=\\s*(?:"[^"<]*"|\'[^\'<]*\'))*)\\s*(?:/>|>(.*?)</c\\s*>)'
api_behaviour_re_number <- "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][-+]?[0-9]+)?$"
api_behaviour_capture <- function(x, pattern) {
  m <- regexpr(pattern, x, perl = TRUE, useBytes = TRUE)
  cs <- attr(m, "capture.start")[, 1L]; cl <- attr(m, "capture.length")[, 1L]
  out <- substring(x, cs, cs + cl - 1L); out[m < 0L] <- NA_character_
  out
}
# Column letters A..XFD and their numbers, looked up in one table.
api_behaviour_column_letters <- local({
  one <- LETTERS; two <- paste0(rep(LETTERS, each = 26L), LETTERS); three <- paste0(rep(LETTERS, each = 676L), two)
  c(one, two, three)[seq_len(16384L)]
})
api_behaviour_column_number <- function(letters) as.numeric(match(letters, api_behaviour_column_letters))
api_behaviour_quotes <- function(x) if (any(grepl("'", x, fixed = TRUE))) gsub("'", "\"", x, fixed = TRUE, useBytes = TRUE) else x

# Streams one worksheet (P4SOL-6, P4ASTRA-6/7, decision G3): the part is inflated in chunks of complete rows, never
# extracted to disk (P4ASTRA-4) and never parsed into a tree; each chunk becomes a dense block of the contract's width
# for its own rows only, handed to `consume(num, txt, rows)` (data rows, from row 2). Nothing is allocated from a row
# or cell coordinate: rows must follow each other (a gap is a blank row), a row past the sheet's cap is `size`, and
# after the first gap or cap no block is built (the sheet fails anyway; the scan goes on only for the earlier checks).
# Returns what the step 6 and 7 checks need: markup (anything but rows and cells in sheetData, unknown attributes, a
# head or tail other than the writer's: package_part), header (row 1), extra_row, type_row/type_col, blank_row,
# size, rows (data rows), used (shared strings referenced).
api_behaviour_sheet <- function(path, pk, name, width, sst, cap, consume = NULL) {
  fail <- api_behaviour_invalid
  if (!is.character(name) || length(name) != 1L || is.na(name) || !name %in% pk$files) fail("xlsx")
  declared <- pk$size[[name]]
  st <- list(markup = FALSE, header = NULL, extra_row = NA_real_, type_row = NA_real_, type_col = NA_real_,
    blank_row = NA_real_, size = FALSE, last = 0, broken = FALSE, rows = 0, used = logical(length(sst$text)))
  con <- tryCatch(unz(path, name, open = "rb"), error = function(e) NULL)
  if (is.null(con)) fail("xlsx")
  on.exit(close(con))
  total <- 0; carry <- raw(); head_done <- FALSE
  as_bytes <- function(r) {
    if (length(r) && any(r == as.raw(0L))) fail("xlsx")
    s <- rawToChar(r); Encoding(s) <- "bytes"; s
  }
  last_of <- function(buf, pattern) {
    n <- length(buf); from <- max(1L, n - 65535L)
    at <- grepRaw(pattern, buf[from:n], fixed = TRUE, all = TRUE)
    if (length(at)) return(from - 1L + at[[length(at)]])
    if (from == 1L) return(NA_integer_)
    at <- grepRaw(pattern, buf, fixed = TRUE, all = TRUE)
    if (length(at)) at[[length(at)]] else NA_integer_
  }
  repeat {
    chunk <- tryCatch(readBin(con, "raw", api_behaviour_chunk), error = function(e) NULL)
    if (is.null(chunk)) fail("xlsx")
    total <- total + length(chunk)
    if (total > declared) fail("xlsx")
    final <- !length(chunk)
    buf <- if (length(carry)) c(carry, chunk) else chunk
    carry <- raw()
    if (!head_done) {
      at <- grepRaw("<sheetData>", buf, fixed = TRUE)
      if (!length(at)) {
        if (length(buf) > 65536L || final) { st$markup <- TRUE; break }
        carry <- buf; next
      }
      head <- as_bytes(buf[seq_len(at + 10L)])
      if (!grepl(api_behaviour_sheet_head, head, useBytes = TRUE)) st$markup <- TRUE
      buf <- buf[-seq_len(at + 10L)]
      head_done <- TRUE
    }
    if (final) {
      end <- last_of(buf, "</sheetData>")
      if (is.na(end)) { st$markup <- TRUE; break }
      if (!identical(as_bytes(buf[end:length(buf)]), api_behaviour_sheet_tail)) st$markup <- TRUE
      st <- api_behaviour_rows(as_bytes(buf[seq_len(end - 1L)]), st, width, sst, cap, consume)
      break
    }
    end <- last_of(buf, "</row>")
    if (is.na(end)) {
      if (length(buf) > 2 * api_behaviour_chunk) fail("xlsx")   # a row larger than any v1 row
      carry <- buf; next
    }
    end <- end + 5L
    st <- api_behaviour_rows(as_bytes(buf[seq_len(end)]), st, width, sst, cap, consume)
    if (end < length(buf)) carry <- buf[(end + 1L):length(buf)]
  }
  if (total != declared && head_done) fail("xlsx")
  st
}

# One chunk of complete rows (a bytes string) into the stream state; see api_behaviour_sheet.
api_behaviour_rows <- function(S, st, width, sst, cap, consume) {
  fail <- api_behaviour_invalid
  if (!nzchar(S)) return(st)
  m <- gregexpr(api_behaviour_re_row, S, perl = TRUE, useBytes = TRUE)[[1L]]
  if (m[[1L]] == -1L) { if (grepl("[^ \t\r\n]", S, useBytes = TRUE)) st$markup <- TRUE; return(st) }
  start <- as.integer(m); len <- attr(m, "match.length")
  if (sum(len) != nchar(S, type = "bytes")) {   # only whitespace between rows
    gaps <- substring(S, c(1L, start + len), c(start - 1L, nchar(S, type = "bytes")))
    if (any(grepl("[^ \t\r\n]", gaps, useBytes = TRUE))) st$markup <- TRUE
  }
  cs <- attr(m, "capture.start"); cl <- attr(m, "capture.length")
  rattr <- api_behaviour_quotes(substring(S, cs[, 1L], cs[, 1L] + cl[, 1L] - 1L))
  content <- substring(S, cs[, 2L], cs[, 2L] + cl[, 2L] - 1L)
  if (!all(grepl('^(?:\\s+(?:r|spans|x14ac:dyDescent|ht|customHeight|s|customFormat)\\s*=\\s*"[0-9.: ]*")*\\s*$', rattr, perl = TRUE, useBytes = TRUE)))
    st$markup <- TRUE
  # Each row attribute at most once: a repeated one is not well-formed XML (P4SOL-1, P4R2SOL-4).
  for (a in c("r", "spans", "x14ac:dyDescent", "ht", "customHeight", "s", "customFormat"))
    if (any(vapply(gregexpr(paste0("(?:^|\\s)", a, "\\s*="), rattr, perl = TRUE, useBytes = TRUE), function(m) sum(m > 0L), integer(1)) > 1L))
      fail("xlsx")
  r <- as.numeric(api_behaviour_capture(rattr, '(?:^|\\s)r\\s*=\\s*"([1-9][0-9]{0,7})"'))
  if (anyNA(r)) {   # rows without r follow the row before them; a malformed r is a broken package
    if (any(grepl('(?:^|\\s)r\\s*=', rattr[is.na(r)], perl = TRUE, useBytes = TRUE))) fail("xlsx")
    prev <- st$last
    for (k in seq_along(r)) { if (is.na(r[[k]])) r[[k]] <- prev + 1; prev <- r[[k]] }
  }
  steps <- diff(c(st$last, r))
  if (any(steps <= 0)) fail("xlsx")
  gap <- which(steps > 1)
  if (length(gap) && is.na(st$blank_row)) st$blank_row <- c(st$last, r)[gap[[1L]]] + 1
  over <- which(r > cap + 1)
  if (length(over)) st$size <- TRUE
  # Cells of every row.
  cm <- gregexpr(api_behaviour_re_cell, content, perl = TRUE, useBytes = TRUE)
  count <- vapply(cm, function(x) if (x[[1L]] == -1L) 0L else length(x), integer(1))
  lone <- count == 0L & grepl("[^ \t\r\n]", content, useBytes = TRUE)
  if (any(lone)) st$markup <- TRUE
  has <- which(count > 0L)
  if (length(has)) {
    ri <- rep(has, count[has])
    cstart <- unlist(lapply(cm[has], as.integer)); clen <- unlist(lapply(cm[has], attr, "match.length"))
    covered <- rowsum(clen, ri, reorder = FALSE)[, 1L]
    if (any(covered != nchar(content[has], type = "bytes"))) {   # only whitespace between cells
      first <- !duplicated(ri); lastc <- !duplicated(ri, fromLast = TRUE)
      gstart <- c(1L, utils::head(cstart + clen, -1L)); gstart[first] <- 1L
      between <- substring(content[ri], gstart, cstart - 1L)
      after <- substring(content[ri[lastc]], (cstart + clen)[lastc], nchar(content[ri[lastc]], type = "bytes"))
      if (any(grepl("[^ \t\r\n]", c(between, after), useBytes = TRUE))) st$markup <- TRUE
    }
    ccs <- do.call(rbind, lapply(cm[has], attr, "capture.start")); ccl <- do.call(rbind, lapply(cm[has], attr, "capture.length"))
    cattr <- api_behaviour_quotes(substring(content[ri], ccs[, 1L], ccs[, 1L] + ccl[, 1L] - 1L))
    inner <- substring(content[ri], ccs[, 2L], ccs[, 2L] + ccl[, 2L] - 1L)
    ref <- api_behaviour_capture(cattr, '(?:^|\\s)r\\s*=\\s*"([^"]*)"')
    type <- api_behaviour_capture(cattr, '(?:^|\\s)t\\s*=\\s*"([^"]*)"')
    style <- api_behaviour_capture(cattr, '(?:^|\\s)s\\s*=\\s*"([^"]*)"')
    # Only r, t and s, each at most once (an attribute's value holds no "=" once checked below).
    if (!all(grepl('^(?:\\s+[rts]\\s*=\\s*"[^"=]*")*\\s*$', cattr, perl = TRUE, useBytes = TRUE)) ||
        any(nchar(gsub("[^=]", "", cattr, useBytes = TRUE), type = "bytes") != (!is.na(ref)) + (!is.na(type)) + (!is.na(style))))
      st$markup <- TRUE
    row <- r[ri]
    well <- !is.na(ref) & grepl("^[A-Z]{1,3}[1-9][0-9]{0,7}$", ref, useBytes = TRUE)
    if (any(!is.na(ref) & !well)) fail("xlsx")
    col <- rep(NA_real_, length(ri))
    col[well] <- api_behaviour_column_number(sub("[0-9]+$", "", ref[well]))
    # A column past XFD is no column: never read as an omitted reference (P4R2ASTRA-12).
    if (anyNA(col[well])) fail("xlsx")
    if (any(well & as.numeric(sub("^[A-Z]+", "", ref)) != row, na.rm = TRUE)) fail("xlsx")
    if (anyNA(col)) {   # cells without r follow the cell before them in their row
      prev <- 0; at <- 0
      for (k in seq_along(col)) {
        if (ri[[k]] != at) { at <- ri[[k]]; prev <- 0 }
        if (is.na(col[[k]])) col[[k]] <- prev + 1
        prev <- col[[k]]
      }
    }
    order_ok <- c(TRUE, diff(col) > 0 | diff(ri) != 0)
    if (!all(order_ok) || any(col > 16384)) fail("xlsx")
    # Values: a number <v>, a shared string index <v> (t="s"), an inline string <is><t> (t="inlineStr"), or nothing.
    typed <- !is.na(type)
    type[is.na(type)] <- "n"
    empty <- !nzchar(inner)
    v <- api_behaviour_capture(inner, "^<v>([^<]*)</v>$")
    it <- api_behaviour_capture(inner, '^<is>\\s*<t(?:\\s+xml:space\\s*=\\s*"preserve"|\\s+xml:space\\s*=\\s*\'preserve\')?>([^<]*)</t>\\s*</is>$')
    num <- rep(NA_real_, length(ri)); txt <- rep(NA_character_, length(ri))
    # An empty cell has no value and no type: an empty cell typed (a self-closing boolean, P4SOL-1) is not the writer's.
    bad <- !empty | typed
    numeric_cell <- type == "n" & !is.na(v)
    ok_number <- numeric_cell & grepl(api_behaviour_re_number, v, useBytes = TRUE)
    num[ok_number] <- as.numeric(v[ok_number])
    ok_number <- ok_number & is.finite(num)
    num[!ok_number] <- NA_real_
    bad[ok_number] <- FALSE
    shared <- type == "s" & !is.na(v) & grepl("^[0-9]{1,9}$", v, useBytes = TRUE)
    index <- rep(NA_real_, length(ri)); index[shared] <- as.numeric(v[shared]) + 1
    shared <- shared & index <= length(sst$text)
    if (any(shared)) {
      st$used[index[shared]] <- TRUE
      txt[shared] <- sst$text[index[shared]]
      bad[shared] <- sst$rich[index[shared]]
    }
    inline <- type == "inlineStr" & !is.na(it)
    if (any(inline)) {
      raw_text <- it[inline]
      ok_utf8 <- validUTF8(raw_text)
      raw_text[!ok_utf8] <- NA_character_
      Encoding(raw_text) <- "UTF-8"
      txt[inline] <- api_behaviour_unescape(raw_text)
      bad[inline] <- is.na(txt[inline])
    }
    text <- !is.na(txt)
    bad <- bad | (text & (!nzchar(txt) | txt != trimws(txt, whitespace = "[\\h\\v]")))
    txt[bad] <- NA_character_; num[bad] <- NA_real_
    bad <- bad | (!empty & !is.na(style) & style != "0")
    value <- !is.na(num) | !is.na(txt) | bad
    outside <- col > width
    if (any(value & outside) && is.na(st$extra_row)) st$extra_row <- min(row[value & outside])
    inside <- !outside
    if (any(bad & inside) && is.na(st$type_row)) {
      k <- which(bad & inside)[1L]   # rows and cells come in order: the first is the earliest
      st$type_row <- row[[k]]; st$type_col <- col[[k]]
    }
  } else {
    row <- numeric(); col <- numeric(); num <- numeric(); txt <- character(); value <- logical(); inside <- logical()
  }
  # Row 1 is the header; data rows go to the consumer as one dense block of this chunk's rows.
  if (st$last == 0 && r[[1L]] != 1) st$header <- list(num = rep(NA_real_, width), txt = rep(NA_character_, width))
  if (r[[1L]] == 1) {
    k <- inside & row == 1
    h <- list(num = rep(NA_real_, width), txt = rep(NA_character_, width))
    h$num[col[k]] <- num[k]; h$txt[col[k]] <- txt[k]
    st$header <- h
  }
  data_rows <- r[r >= 2]
  filled <- unique(row[inside & value & row >= 2])
  blank <- setdiff(data_rows, filled)
  if (length(blank) && (is.na(st$blank_row) || min(blank) < st$blank_row)) st$blank_row <- min(blank)
  st$rows <- st$rows + length(data_rows)
  # The rows before the first gap or cap still reach the consumer (P4R2SOL-2, P4R2ASTRA-11): the format probe and the
  # Provenance keys read the rows the contract puts first, whatever comes after them.
  cut <- min(c(length(r) + 1L, gap, over))
  feed <- r[seq_len(cut - 1L)]
  feed <- feed[feed >= 2]
  if (!st$broken && !is.null(consume) && length(feed)) {
    keep <- inside & row %in% feed
    at <- cbind(match(row[keep], feed), col[keep])
    N <- matrix(NA_real_, length(feed), width); X <- matrix(NA_character_, length(feed), width)
    N[at] <- num[keep]; X[at] <- txt[keep]
    consume(N, X, feed)
  }
  if (length(gap) || length(over)) st$broken <- TRUE
  st$last <- r[[length(r)]]
  st
}

# A consumer that keeps a sheet whole (the small sheets: at most 25,000 rows).
api_behaviour_collect <- function() {
  e <- new.env(parent = emptyenv()); e$num <- list(); e$txt <- list(); e$rows <- list()
  e$consume <- function(N, X, rows) {
    k <- length(e$num) + 1L
    e$num[[k]] <- N; e$txt[[k]] <- X; e$rows[[k]] <- rows
  }
  e$table <- function(width) list(num = if (length(e$num)) do.call(rbind, e$num) else matrix(NA_real_, 0L, width),
    txt = if (length(e$txt)) do.call(rbind, e$txt) else matrix(NA_character_, 0L, width), rows = unlist(e$rows) %||% numeric())
  e
}

# ------------------------------------------------------------------------------------------------------------ the reader
# The first failure in a sheet, row by row and column by column (section 7, step 9; P4SOL-3). `checks`: a list of
# list(code, column, bad) with `bad` a logical over the data rows (NA counts as a failure); `report` the column the
# error names (NA when a check spans the row).
api_behaviour_first_failure <- function(sheet, rows, checks) {
  header <- api_behaviour_headers[[sheet]]
  best <- NULL
  for (k in seq_along(checks)) {
    x <- checks[[k]]; bad <- x$bad; bad[is.na(bad)] <- TRUE
    i <- which(bad)[1L]
    if (is.na(i)) next
    key <- c(i, match(x$column, header), k)
    if (is.null(best) || key[[1L]] < best$key[[1L]] || (key[[1L]] == best$key[[1L]] &&
        (key[[2L]] < best$key[[2L]] || (key[[2L]] == best$key[[2L]] && key[[3L]] < best$key[[3L]]))))
      best <- list(key = key, check = x)
  }
  if (!is.null(best)) api_behaviour_invalid(best$check$code, sheet, rows[[best$key[[1L]]]],
    if (isTRUE(best$check$span)) NA_character_ else best$check$column)
}
api_behaviour_ok_int <- function(n, min = 0) !is.na(n) & is.finite(n) & n == floor(n) & n >= min & n <= api_behaviour_max_safe

# Validation of the Cells sheet while it streams (decision G3: nothing of it is kept at open): the step 9 checks of each
# row and the per-sample totals the step 10 checks need.
api_behaviour_cells_check <- function(s_id, missing_measures) {
  e <- new.env(parent = emptyenv())
  e$seen <- numeric(length(s_id)); e$by <- matrix(0, length(s_id), 5L); e$unknown <- NA_real_; e$seq <- NA_real_; e$first <- NULL
  header <- api_behaviour_headers$Cells
  e$consume <- function(N, X, rows) {
    id <- X[, 1L]; i <- match(id, s_id)
    if (anyNA(i) && is.na(e$unknown)) e$unknown <- rows[which(is.na(i))[1L]]
    running <- rep(NA_real_, length(i)); known <- !is.na(i)
    if (any(known)) {
      running[known] <- e$seen[i[known]] + stats::ave(seq_len(sum(known)), i[known], FUN = seq_along)
      e$seen <- e$seen + tabulate(i[known], nbins = length(s_id))
    }
    behaviour <- match(X[, 3L], api_behaviour_states)
    ok <- known & !is.na(behaviour)
    if (any(ok)) for (b in 1:5) e$by[, b] <- e$by[, b] + tabulate(i[ok & behaviour == b], nbins = length(s_id))
    empty <- function(j) is.na(N[, j]) & is.na(X[, j])
    # cell_seq numbers the rows of one sample: a check across rows (step 10, after unknown_sample).
    seq_bad <- known & (is.na(N[, 2L]) | N[, 2L] != running)
    if (any(seq_bad) && is.na(e$seq)) e$seq <- rows[which(seq_bad)[1L]]
    checks <- list(
      list(code = "behaviour", column = "behaviour", bad = is.na(behaviour)),
      list(code = "umap", column = "umap_x", bad = !((empty(4L) & empty(5L)) | (!is.na(N[, 4L]) & !is.na(N[, 5L])))))
    for (j in 6:length(header)) {
      checks[[length(checks) + 1L]] <- list(code = "measure", column = header[[j]], bad = !(empty(j) | !is.na(N[, j])))
      if (header[[j]] %in% missing_measures)
        checks[[length(checks) + 1L]] <- list(code = "missing_measure", column = header[[j]], bad = !empty(j))
    }
    if (is.null(e$first))
      e$first <- tryCatch({ api_behaviour_first_failure("Cells", rows, checks); NULL }, api_behaviour_error = identity)
  }
  e
}
api_behaviour_background_check <- function() {
  e <- new.env(parent = emptyenv()); e$n <- 0; e$first <- NULL
  e$consume <- function(N, X, rows) {
    seq_expected <- e$n + seq_along(rows); e$n <- e$n + length(rows)
    if (!is.null(e$first)) return(invisible())
    checks <- list(list(code = "seq", column = "seq", bad = is.na(N[, 1L]) | N[, 1L] != seq_expected),
      list(code = "behaviour", column = "behaviour", bad = !X[, 2L] %in% api_behaviour_states),
      list(code = "umap", column = "umap_x", bad = is.na(N[, 3L]) | is.na(N[, 4L])))
    e$first <- tryCatch({ api_behaviour_first_failure("Background", rows, checks); NULL }, api_behaviour_error = identity)
  }
  e
}

# Comments in the zip (the archive's or an entry's) are text no sheet shows: the v1 writer writes none (P4R2ASTRA-6). Reads
# the end-of-central-directory record (ZIP64 too) and walks the central directory (at most 1 MiB; 15 entries in v1).
api_behaviour_zip_comments <- function(path) {
  size <- file.info(path)$size
  if (is.na(size) || size < 22) return(TRUE)
  con <- file(path, "rb"); on.exit(close(con))
  at <- function(offset, n) { seek(con, offset); readBin(con, "raw", n) }
  le <- function(b) sum(as.numeric(b) * 256^(seq_along(b) - 1L))
  eocd <- at(size - 22, 22L)
  if (!identical(eocd[1:4], as.raw(c(0x50, 0x4b, 0x05, 0x06))) || le(eocd[21:22]) != 0) return(TRUE)
  cd_size <- le(eocd[13:16]); cd_offset <- le(eocd[17:20])
  if (cd_size == 0xFFFFFFFF || cd_offset == 0xFFFFFFFF) {
    if (size < 42) return(TRUE)
    locator <- at(size - 42, 20L)
    if (!identical(locator[1:4], as.raw(c(0x50, 0x4b, 0x06, 0x07)))) return(TRUE)
    record_at <- le(locator[9:16])
    if (record_at + 56 > size) return(TRUE)
    record <- at(record_at, 56L)
    if (!identical(record[1:4], as.raw(c(0x50, 0x4b, 0x06, 0x06)))) return(TRUE)
    cd_size <- le(record[41:48]); cd_offset <- le(record[49:56])
  }
  if (cd_size > 1024^2 || cd_offset + cd_size > size) return(TRUE)
  cd <- at(cd_offset, cd_size)
  p <- 1
  while (p <= length(cd)) {
    if (p + 45 > length(cd) || !identical(cd[p:(p + 3)], as.raw(c(0x50, 0x4b, 0x01, 0x02)))) return(TRUE)
    if (le(cd[(p + 32):(p + 33)]) != 0) return(TRUE)
    p <- p + 46 + le(cd[(p + 28):(p + 29)]) + le(cd[(p + 30):(p + 31)])
  }
  FALSE
}

# The format probe's parts (steps 3 and 4): the package listing, the shared strings and the first sheet's name and part.
api_behaviour_open <- function(path) {
  pk <- api_behaviour_entries(path)
  if (!all(c("xl/workbook.xml", "xl/_rels/workbook.xml.rels") %in% pk$files)) api_behaviour_invalid("xlsx")
  book_raw <- api_behaviour_part_raw(path, pk, "xl/workbook.xml")
  book <- api_behaviour_xml(book_raw)
  sheets <- xml2::xml_find_all(book, "/*[local-name()='workbook']/*[local-name()='sheets']/*[local-name()='sheet']")
  if (!length(sheets)) api_behaviour_invalid("xlsx")
  rels <- api_behaviour_xml(api_behaviour_part_raw(path, pk, "xl/_rels/workbook.xml.rels"))
  rel <- xml2::xml_find_all(rels, "/*[local-name()='Relationships']/*[local-name()='Relationship']")
  rid <- xml2::xml_attr(sheets[[1L]], "r:id", ns = c(r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"))
  target <- xml2::xml_attr(rel, "Target")[match(rid, xml2::xml_attr(rel, "Id"))]
  first <- if (!is.na(target) && grepl("^worksheets/sheet[1-7]\\.xml$", target)) paste0("xl/", target) else NA_character_
  # A relationship naming a part the package lacks is no first sheet (P4R2SOL-2: never an untyped error).
  if (!is.na(first) && !first %in% pk$files) first <- NA_character_
  list(pk = pk, book_raw = book_raw, first_name = xml2::xml_attr(sheets[[1L]], "name"), first_part = first)
}

# `kind`: the kind of the Admin lookup that answered (decision G1); Provenance.dataset_kind must equal it.
# The workbook is copied first into a file this reader owns: every byte checked is a byte of that copy, its sha256 is
# the one reported, and the lazily loaded Cells and Background sheets are read from it later (G3).
# `kept`: where the reader's copy goes (a background reader is handed a path of the API process's, behaviour_job.R).
# Any error that is not one of the reader's own refusals is the fixed xlsx refusal (P4R2ASTRA-3): an R error's message
# can carry workbook text, and none ever reaches a log or an answer.
# `path` may be `kept` itself (the copy is then already the reader's). `finalize`: remove the copy when the data is
# collected (FALSE in a background reader, whose process ends first: the API process registers it).
api_behaviour_read <- function(path, kind = "behaviour", name = basename(path), kept = tempfile("behaviour-data-", fileext = ".xlsx"),
                               finalize = TRUE)
  tryCatch(api_behaviour_read_checked(path, kind, name, kept, finalize),
    error = function(e) if (inherits(e, "api_behaviour_error")) stop(e) else api_behaviour_invalid("xlsx"))
api_behaviour_read_checked <- function(path, kind, name, kept, finalize) api_behaviour_quiet({
  fail <- api_behaviour_invalid
  ok_int <- api_behaviour_ok_int
  size <- file.info(path)$size
  if (is.na(size)) fail("xlsx")
  if (size >= api_behaviour_max_bytes) fail("size")   # check.mjs checks the size first: never unpacked
  done <- FALSE
  on.exit(if (!done) unlink(kept), add = TRUE)
  if (!identical(path, kept) && (!isTRUE(file.copy(path, kept, overwrite = TRUE)) || !identical(file.info(kept)$size, size))) fail("xlsx")
  sha <- digest::digest(file = kept, algo = "sha256")
  # (3) The package and (4) the format probe.
  o <- api_behaviour_open(kept); pk <- o$pk
  if (!identical(o$first_name, "Provenance") || is.na(o$first_part)) fail("provenance_keys")
  sst <- api_behaviour_sst(kept, pk)
  collect <- list()
  collect$Provenance <- api_behaviour_collect()
  scans <- list()
  scans$Provenance <- api_behaviour_sheet(kept, pk, o$first_part, 2L, sst, api_behaviour_row_caps[["Provenance"]],
    collect$Provenance$consume)
  first <- collect$Provenance$table(2L)
  cell <- function(r, c, what = "txt") { i <- match(r, first$rows); if (is.na(i)) NA else first[[what]][i, c] }
  if (!identical(cell(2, 1L), "dataset_kind") || !identical(cell(3, 1L), "dataset_format")) fail("provenance_keys")
  format <- cell(3, 2L, "num")
  if (is.na(format) || format != 1) api_behaviour_fail("dataset_format_unsupported",
    "This behaviour dataset uses a format this Nexo does not read yet.")
  # (5) dataset_kind is behaviour and equals the kind of the lookup that answered.
  if (!identical(cell(2, 2L), "behaviour") || !identical(kind, "behaviour")) fail("dataset_kind", "Provenance", 2L, "Value")
  # (6) Package parts and document metadata (section 2), first what needs no sheet: exactly the v1 parts, the writer's
  #     fixed parts, the fixed document properties, the workbook part around its sheet list.
  if (any(!pk$files %in% api_behaviour_parts) || any(!api_behaviour_parts %in% c(pk$files, names(api_behaviour_pinned_metadata))) ||
      any(!pk$folder %in% api_behaviour_folders) || any(pk$size[pk$folder] != 0) || api_behaviour_zip_comments(kept)) fail("package_part")
  for (part in names(api_behaviour_pinned))
    if (!identical(digest::digest(api_behaviour_part_raw(kept, pk, part), algo = "sha256", serialize = FALSE), api_behaviour_pinned[[part]]))
      fail("package_part")
  for (part in names(api_behaviour_pinned_metadata))
    if (!part %in% pk$files || !identical(digest::digest(api_behaviour_part_raw(kept, pk, part), algo = "sha256", serialize = FALSE),
        api_behaviour_pinned_metadata[[part]])) fail("metadata")
  book_text <- rawToChar(o$book_raw); Encoding(book_text) <- "bytes"
  head_n <- nchar(api_behaviour_book_head, type = "bytes"); tail_n <- nchar(api_behaviour_book_tail, type = "bytes")
  book_n <- nchar(book_text, type = "bytes")
  if (book_n < head_n + tail_n || !identical(substr(book_text, 1L, head_n), api_behaviour_book_head) ||
      !identical(substr(book_text, book_n - tail_n + 1L, book_n), api_behaviour_book_tail)) fail("package_part")
  book_sheets <- substr(book_text, head_n + 1L, book_n - tail_n)
  if (!grepl("^<sheets>.*</sheets>$", book_sheets, useBytes = TRUE) ||
      grepl("<(?!/?sheets?[ />])", book_sheets, perl = TRUE, useBytes = TRUE)) fail("package_part")
  # The other sheets, streamed in order. Cells and Background are checked while they stream and not kept (G3).
  mm_text <- if (length(first$rows) >= 15L) first$txt[match(16, first$rows), 2L] else NA_character_
  early_missing <- if (is.na(mm_text)) character() else strsplit(mm_text, ",", fixed = TRUE)[[1L]]
  for (i in 2:5) {
    sheet <- api_behaviour_sheets[[i]]
    collect[[sheet]] <- api_behaviour_collect()
    scans[[sheet]] <- api_behaviour_sheet(kept, pk, sprintf("xl/worksheets/sheet%d.xml", i), length(api_behaviour_headers[[sheet]]),
      sst, api_behaviour_row_caps[[sheet]], collect[[sheet]]$consume)
  }
  tables <- lapply(stats::setNames(names(collect), names(collect)), function(s) collect[[s]]$table(length(api_behaviour_headers[[s]])))
  samples_table <- tables$Samples
  s_id_early <- if (nrow(samples_table$txt)) samples_table$txt[, 1L] else character()
  cells_check <- api_behaviour_cells_check(s_id_early, early_missing)
  scans$Cells <- api_behaviour_sheet(kept, pk, "xl/worksheets/sheet6.xml", length(api_behaviour_headers$Cells), sst,
    api_behaviour_row_caps[["Cells"]], cells_check$consume)
  background_check <- api_behaviour_background_check()
  scans$Background <- api_behaviour_sheet(kept, pk, "xl/worksheets/sheet7.xml", length(api_behaviour_headers$Background), sst,
    api_behaviour_row_caps[["Background"]], background_check$consume)
  # (6, continued) Nothing but rows and cells in any sheet, the writer's head and tail; no hidden text in the shared
  # strings, and every shared string used by a cell (P4ASTRA-9).
  for (sheet in api_behaviour_sheets) if (isTRUE(scans[[sheet]]$markup)) fail("package_part", sheet)
  used <- Reduce(`|`, lapply(scans, `[[`, "used"), logical(length(sst$text)))
  if (isTRUE(sst$markup) || !all(used)) fail("package_part")
  # (7) The seven sheets in order and visible, then per sheet: header, nothing right of the last column, cell types,
  #     no blank row, at most the rows of section 9.
  if (!identical(book_sheets, api_behaviour_book_sheets)) fail("sheets")
  for (sheet in api_behaviour_sheets) {
    x <- scans[[sheet]]; header <- api_behaviour_headers[[sheet]]
    if (is.null(x$header) || anyNA(x$header$txt) || !identical(x$header$txt, header) || any(!is.na(x$header$num)))
      fail("header", sheet, 1L)
    if (!is.na(x$extra_row)) fail("extra_column", sheet, x$extra_row)
    if (!is.na(x$type_row)) fail("cell_type", sheet, x$type_row, header[[x$type_col]])
    if (!is.na(x$blank_row)) fail("blank_row", sheet, x$blank_row)
    # Behaviours and Transitions are bounded by sections 3.4 and 3.5 (one row, 25 rows per sample of the 1,000): their
    # own row codes (decision G6.7); the other sheets' section 9 bounds are size.
    if (isTRUE(x$size)) {
      code <- c(Behaviours = "behaviours_rows", Transitions = "transitions_rows")[sheet]
      if (is.na(code)) fail("size", sheet) else fail(unname(code), sheet, api_behaviour_row_caps[[sheet]] + 2)
    }
  }
  # Column accessors: N (number or NA) and X (text or NA) of a data column (row r = index + 1).
  N <- function(sheet, column) tables[[sheet]]$num[, match(column, api_behaviour_headers[[sheet]])]
  X <- function(sheet, column) tables[[sheet]]$txt[, match(column, api_behaviour_headers[[sheet]])]
  empty <- function(sheet, column) is.na(N(sheet, column)) & is.na(X(sheet, column))
  rows_of <- function(sheet) tables[[sheet]]$rows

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
  pv(is_int("min_cells", 1, 10000), "min_cells")   # decision G2: 1 to 10,000, the Atlas setting's bound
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
  cap <- 400
  provenance <- list(datasetKind = "behaviour", datasetFormat = 1L, studyCode = px[["study_code"]],
    studyVersion = pn[["study_version"]], atlasVersion = pn[["atlas_version"]],
    bridgePublicationId = px[["bridge_publication_id"]], bridgeWrittenAt = px[["bridge_written_at"]],
    minCells = pn[["min_cells"]], cellsPerSampleCap = cap, backgroundCap = 2000,
    backgroundStatus = px[["background_status"]], windowFrames = pn[["window_frames"]],
    smoothing = px[["smoothing"]], measureUnits = px[["measure_units"]], missingMeasures = missing_measures)

  # (9) Each sheet's own rows: the first failing row, then the first failing column in it (P4SOL-3).
  dr <- rows_of("Draws")
  d_id <- X("Draws", "draw_id"); d_order <- N("Draws", "draw_order"); d_patient <- X("Draws", "patient")
  d_group <- X("Draws", "group"); d_status <- X("Draws", "status"); d_day <- N("Draws", "day")
  d_filmed <- N("Draws", "conditions_filmed"); d_exported <- N("Draws", "conditions_exported"); d_losses <- X("Draws", "losses")
  pseudonym <- function(x) !is.na(x) & grepl("^PX-(0[1-9]|[1-9][0-9]+)$", x)
  d_empty_losses <- empty("Draws", "losses")
  losses <- lapply(seq_along(dr), function(i) {
    if (d_empty_losses[[i]]) return(stats::setNames(numeric(), character()))
    text <- d_losses[[i]]
    # Any whole n >= 1 a double holds exactly (section 3.2 sets no ceiling; P4R2SOL-5).
    if (is.na(text) || !grepl("^[a-z_]+:[1-9][0-9]{0,15}(,[a-z_]+:[1-9][0-9]{0,15})*$", text)) return(NULL)
    pairs <- strsplit(strsplit(text, ",", fixed = TRUE)[[1L]], ":", fixed = TRUE)
    codes <- vapply(pairs, `[[`, character(1), 1L)
    at <- match(codes, api_behaviour_reasons)
    if (anyNA(at) || is.unsorted(at, strictly = TRUE)) return(NULL)
    n <- as.numeric(vapply(pairs, `[[`, character(1), 2L))
    if (any(n > api_behaviour_max_safe)) return(NULL)
    stats::setNames(n, codes)
  })
  api_behaviour_first_failure("Draws", dr, list(
    list(code = "draw_id", column = "draw_id", bad = !(!is.na(d_id) & grepl("^DR[0-9]{3,}$", d_id))),
    list(code = "draw_id_duplicate", column = "draw_id", bad = duplicated(d_id)),
    list(code = "draw_order", column = "draw_order", bad = !ok_int(d_order, 1)),
    list(code = "patient", column = "patient", bad = !pseudonym(d_patient)),
    list(code = "group", column = "group", bad = ifelse(d_status %in% "exported", !d_group %in% api_behaviour_groups, !empty("Draws", "group"))),
    list(code = "day", column = "day", bad = !(empty("Draws", "day") | (ok_int(d_day, 0) & d_day <= 999))),
    list(code = "status", column = "status", bad = !d_status %in% c("exported", "withheld", "nothing")),
    list(code = "conditions_filmed", column = "conditions_filmed", bad = !(ok_int(d_filmed, 0) & d_filmed <= 99)),
    list(code = "conditions_exported", column = "conditions_exported", bad = !ok_int(d_exported, 0) |
      (ok_int(d_filmed, 0) & d_exported > d_filmed) | ((d_status %in% "exported") != (ok_int(d_exported, 0) & d_exported >= 1))),
    list(code = "losses", column = "losses", bad = vapply(losses, is.null, logical(1)))))
  day <- ifelse(empty("Draws", "day"), NA_real_, d_day)

  sr <- rows_of("Samples")
  s_id <- X("Samples", "sample_id"); s_draw <- X("Samples", "draw_id"); s_condition <- X("Samples", "condition")
  positions <- N("Samples", "positions"); movies <- N("Samples", "movies"); cells <- N("Samples", "cells")
  minutes <- N("Samples", "minutes_since_first_recording"); tstatus <- X("Samples", "transitions_status")
  grammar <- api_behaviour_condition_grammar(s_condition) & is.na(N("Samples", "condition"))
  guard <- rep(TRUE, length(sr)); guard[grammar] <- api_behaviour_condition_guard(s_condition[grammar])
  api_behaviour_first_failure("Samples", sr, list(
    list(code = "sample_id", column = "sample_id", bad = !(!is.na(s_id) & grepl("^S[0-9]{3,}$", s_id))),
    list(code = "sample_id_duplicate", column = "sample_id", bad = duplicated(s_id)),
    list(code = "condition", column = "condition", bad = !grammar),
    list(code = "condition_text", column = "condition", bad = !guard),
    list(code = "draw_condition_duplicate", column = "condition", bad = duplicated(paste(s_draw, s_condition, sep = "\r"))),
    list(code = "positions", column = "positions", bad = !ok_int(positions, 1)),
    list(code = "movies", column = "movies", bad = !ok_int(movies, 1) | (ok_int(positions, 1) & movies > positions)),
    list(code = "cells", column = "cells", bad = !ok_int(cells, 1)),
    list(code = "minutes", column = "minutes_since_first_recording",
      bad = !(empty("Samples", "minutes_since_first_recording") | ok_int(minutes, 0))),
    list(code = "transitions_status", column = "transitions_status", bad = !tstatus %in% c("ok", "missing"))))

  br <- rows_of("Behaviours")
  b_id <- X("Behaviours", "sample_id")
  counts <- matrix(unlist(lapply(api_behaviour_states, function(b) N("Behaviours", b))), nrow = length(br), ncol = 5L,
    dimnames = list(NULL, api_behaviour_states))
  api_behaviour_first_failure("Behaviours", br, c(list(list(code = "behaviours_rows", column = "sample_id", bad = duplicated(b_id))),
    lapply(api_behaviour_states, function(b) list(code = "count", column = b, bad = !ok_int(counts[, b], 0)))))

  tr <- rows_of("Transitions")
  t_id <- X("Transitions", "sample_id"); t_from <- X("Transitions", "from"); t_to <- X("Transitions", "to")
  t_count <- N("Transitions", "count")
  api_behaviour_first_failure("Transitions", tr, list(
    list(code = "transitions_rows", column = "from", span = TRUE, bad = !t_from %in% api_behaviour_states | !t_to %in% api_behaviour_states),
    list(code = "count", column = "count", bad = !ok_int(t_count, 0))))
  if (!is.null(cells_check$first)) stop(cells_check$first)
  if (!is.null(background_check$first)) stop(background_check$first)

  # (10) Across rows and sheets (sections 3.2 and 4): each patient's draws, Samples against Draws, the Draws counts and
  #      loss identities, then Behaviours, Transitions, Cells and Background against Samples and Provenance.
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
  di <- match(s_draw, d_id)
  first_bad <- function(bad, rows, check, sheet, column = NA_character_) {
    bad[is.na(bad)] <- TRUE
    if (any(bad)) fail(check, sheet, rows[which(bad)[1L]], column)
  }
  first_bad(is.na(di) | !(d_status[di] %in% "exported"), sr, "unknown_draw", "Samples", "draw_id")
  same <- function(n1, x1, n2, x2) (is.na(n1) & is.na(n2) & is.na(x1) & is.na(x2)) |
    (!is.na(n1) & !is.na(n2) & n1 == n2) | (!is.na(x1) & !is.na(x2) & x1 == x2)
  inconsistent <- rep(FALSE, length(sr))
  for (column in c("draw_order", "patient", "group", "day"))
    inconsistent <- inconsistent | !same(N("Samples", column), X("Samples", column), N("Draws", column)[di], X("Draws", column)[di])
  first_bad(inconsistent, sr, "draw_inconsistent", "Samples", "draw_id")
  samples <- data.frame(sample_id = s_id, draw_id = s_draw, draw_order = N("Samples", "draw_order"),
    patient = X("Samples", "patient"), group = X("Samples", "group"), day = day[di], condition = s_condition,
    positions = positions, movies = movies, cells = cells, minutes = minutes, transitions_status = tstatus, row = sr,
    stringsAsFactors = FALSE)
  draws <- data.frame(draw_id = d_id, draw_order = d_order, patient = d_patient, group = d_group, day = day,
    status = d_status, conditions_filmed = d_filmed, conditions_exported = d_exported, row = dr, stringsAsFactors = FALSE)
  draws$losses <- losses
  per_draw <- tabulate(match(s_draw, d_id), nbins = length(d_id))
  first_bad(per_draw != d_exported, dr, "conditions_exported", "Draws", "conditions_exported")
  window_codes <- c("window_settings_unknown", "window_settings_differ")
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
        (total(api_behaviour_group_codes) == 0 || identical(d_group[[i]], "Diagnosis pending")) &&
        # Unknown or other window settings mark every exported condition of the draw missing (section 3.5, F5; P4SOL-4).
        (!any(codes %in% window_codes) || (total(window_codes) == nrow(mine) && all(mine$transitions_status == "missing")))
    }
    if (!isTRUE(ok)) fail("losses_identity", "Draws", dr[[i]], "losses")
  }
  if (length(br) != length(sr)) fail("behaviours_rows", "Behaviours")
  bi <- match(b_id, s_id)
  first_bad(is.na(bi), br, "unknown_sample", "Behaviours", "sample_id")
  first_bad(rowSums(counts) != samples$cells[bi], br, "behaviour_sum", "Behaviours", NA_character_)
  samples[api_behaviour_states] <- lapply(api_behaviour_states, function(b) counts[match(s_id, b_id), b])
  first_bad(is.na(match(t_id, s_id)), tr, "unknown_sample", "Transitions", "sample_id")
  by_sample <- split(seq_along(tr), factor(t_id, levels = s_id))
  expected_from <- rep(api_behaviour_states, each = 5L); expected_to <- rep(api_behaviour_states, times = 5L)
  transitions <- list()
  for (k in seq_along(sr)) {
    i <- by_sample[[k]]
    if (length(i) != (if (identical(tstatus[[k]], "ok")) 25L else 0L)) fail("transitions_rows", "Samples", sr[[k]], "transitions_status")
    if (length(i) == 25L) {
      if (!identical(unname(t_from[i]), expected_from) || !identical(unname(t_to[i]), expected_to))
        fail("transitions_rows", "Samples", sr[[k]], "sample_id")
      # Counts stay doubles: a whole count above 2^31 - 1 is a count, never a missing value (P4SOL-5, P4ASTRA-20).
      transitions[[s_id[[k]]]] <- matrix(t_count[i], 5L, 5L, byrow = TRUE, dimnames = list(api_behaviour_states, api_behaviour_states))
    }
  }
  if (!is.na(cells_check$unknown)) fail("unknown_sample", "Cells", cells_check$unknown, "sample_id")
  if (!is.na(cells_check$seq)) fail("cell_seq", "Cells", cells_check$seq, "cell_seq")
  first_bad(cells_check$seen != pmin(samples$cells, cap), sr, "cells_rows", "Samples", "cells")
  # The dataset's total of cells (the summary's) is a count on the wire too: exact, so at most 2^53 - 1 (decision G6.4).
  first_bad(cumsum(samples$cells) > api_behaviour_max_safe, sr, "cells", "Samples", "cells")
  for (b in seq_along(api_behaviour_states)) {
    n <- cells_check$by[, b]; want <- samples[[api_behaviour_states[[b]]]]
    first_bad(n > want | (samples$cells <= cap & n != want), sr, "cells_behaviour", "Samples", api_behaviour_states[[b]])
  }
  n_background <- background_check$n
  if (if (identical(provenance$backgroundStatus, "ok")) n_background < 1 || n_background > 2000 else n_background != 0)
    fail("background_rows", "Provenance", match("background_status", api_behaviour_keys) + 1L, "background_status")

  samples$low <- samples$cells < provenance$minCells
  lazy <- new.env(parent = emptyenv())
  lazy$path <- kept; lazy$sha256 <- sha; lazy$sst <- sst; lazy$pk <- pk
  if (finalize) reg.finalizer(lazy, function(e) unlink(e$path), onexit = TRUE)
  done <- TRUE
  list(name = name, sha256 = sha, provenance = provenance, draws = draws, samples = samples, transitions = transitions,
    lazy = lazy)
})

# Whether an upload no Admin lookup classified (a staff upload, a stored dataset) goes to the behaviour reader: its
# workbook part names Provenance as the first sheet, which no lipid workbook does. From there the behaviour reader answers,
# with its own typed refusals (P4R2ASTRA-10): a behaviour workbook it refuses (a part over its cap, a broken first sheet)
# is never handed to the lipid reader. Only the package listing and the workbook part are read (never a sheet, a
# relationship or the shared strings), and a file at or over section 9's 80 MiB is not listed at all (it keeps the lipid path,
# which reads uploads up to 90 MiB as before). Never raises.
api_behaviour_probe <- function(path) tryCatch(api_behaviour_quiet({
  size <- file.info(path)$size
  if (is.na(size) || size >= api_behaviour_max_bytes) return(FALSE)
  # The behaviour caps are the reader's: a lipid workbook's parts are not bounded by them, so only the workbook part
  # (at most 64 KiB, its behaviour cap) is read here.
  entries <- zip::zip_list(path)
  i <- match("xl/workbook.xml", entries$filename)
  if (is.na(i) || !is.finite(entries$uncompressed_size[[i]]) || entries$uncompressed_size[[i]] > 65536) return(FALSE)
  pk <- list(size = stats::setNames(as.numeric(entries$uncompressed_size), entries$filename), files = entries$filename)
  book <- api_behaviour_xml(api_behaviour_part_raw(path, pk, "xl/workbook.xml"))
  first <- xml2::xml_find_first(book, "/*[local-name()='workbook']/*[local-name()='sheets']/*[local-name()='sheet']")
  identical(xml2::xml_attr(first, "name"), "Provenance")
}), error = function(e) FALSE)

# ----------------------------------------------------------------------------------- Cells and Background, loaded lazily
# Decision G3: the two large sheets are read only when a cell route first needs them, from the reader's own copy of the
# workbook (its sha256 checked again), and kept as typed columns for the session's life.
api_behaviour_lazy <- function(d, sheet) {
  lazy <- d$lazy
  if (is.null(lazy)) return(d[[tolower(sheet)]])   # data built without the reader (never in the API)
  if (!is.null(lazy[[sheet]])) return(lazy[[sheet]])
  # In a route the first load is a background reader's (behaviour.R api_behaviour_with_sheets, decision G6.2).
  if (exists("api_behaviour_async", mode = "function") && api_behaviour_async())
    stop(structure(list(message = "sheets", call = NULL), class = c("api_behaviour_sheets", "error", "condition")))
  out <- api_behaviour_sheet_frame(lazy, sheet)
  lazy[[sheet]] <- out
  out
}
# The typed frame of a lazily loaded sheet, from the reader's copy: run in a background reader (behaviour_job.R) or, for
# direct engine calls, here. Any failure is the fixed dataset_unavailable 422, never an R message.
api_behaviour_sheet_frame <- function(lazy, sheet) tryCatch(api_behaviour_quiet({
    if (!file.exists(lazy$path) || !identical(digest::digest(file = lazy$path, algo = "sha256"), lazy$sha256))
      api_behaviour_fail("dataset_unavailable", "The behaviour dataset of this session can no longer be read.")
    width <- length(api_behaviour_headers[[sheet]])
    part <- sprintf("xl/worksheets/sheet%d.xml", match(sheet, api_behaviour_sheets))
    e <- new.env(parent = emptyenv()); e$num <- list(); e$txt <- list()
    text_columns <- which(api_behaviour_headers[[sheet]] %in% c("sample_id", "behaviour"))
    consume <- function(N, X, rows) {
      k <- length(e$num) + 1L
      e$num[[k]] <- N[, -text_columns, drop = FALSE]; e$txt[[k]] <- X[, text_columns, drop = FALSE]
    }
    api_behaviour_sheet(lazy$path, lazy$pk, part, width, lazy$sst, api_behaviour_row_caps[[sheet]], consume)
    num <- if (length(e$num)) do.call(rbind, e$num) else matrix(NA_real_, 0L, width - length(text_columns))
    txt <- if (length(e$txt)) do.call(rbind, e$txt) else matrix(NA_character_, 0L, length(text_columns))
    rm(list = c("num", "txt"), envir = e)
    out <- if (identical(sheet, "Cells")) {
      frame <- data.frame(sample_id = txt[, 1L], seq = num[, 1L], behaviour = txt[, 2L], x = num[, 2L], y = num[, 3L],
        stringsAsFactors = FALSE)
      frame[api_behaviour_measures] <- lapply(seq_along(api_behaviour_measures), function(j) num[, j + 3L])
      frame
    } else data.frame(behaviour = txt[, 1L], x = num[, 2L], y = num[, 3L], stringsAsFactors = FALSE)
    out
  }), error = function(e) api_behaviour_fail("dataset_unavailable", "The behaviour dataset of this session can no longer be read."))
# The Cells and Background sheets of a session's dataset: the rows of one sample, and the background.
api_behaviour_cells_of <- function(d, sample_id) {
  cells <- api_behaviour_lazy(d, "Cells")
  cells[cells$sample_id == sample_id, , drop = FALSE]
}
api_behaviour_background_of <- function(d) api_behaviour_lazy(d, "Background")
