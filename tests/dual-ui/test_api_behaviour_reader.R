# The behaviour workbook v1 reader of the Nexo API (frontends/nexo-api/behaviour.R; docs/integration/behaviour-dataset.md
# sections 5 and 7). It accepts the synthetic fixture byte for byte, and refuses every broken copy that
# tests/fixtures/behaviour-dataset-v1/check-mutations.mjs refuses (its 31 cases, ported to edits of the package's XML),
# plus the layout cases that script leaves to check.mjs, each with the expected check code and a 422 body that never
# repeats the text that was put in. Synthetic values only. A missing dependency is a failure, never a pass.
for (pkg in c("xml2", "zip", "jsonlite", "digest"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
checks <- 0L
pass <- function(text) { checks <<- checks + 1L; cat("PASS ", text, "\n", sep = "") }
`%||%` <- function(a, b) if (is.null(a) || (length(a) == 1L && is.na(a))) b else a
source("frontends/nexo-api/behaviour.R")
fixture <- "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx"
lipid <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
stopifnot(file.exists(fixture), file.exists(lipid))
refusal <- function(path, kind = "behaviour") tryCatch({ api_behaviour_read(path, kind); NULL },
  api_behaviour_error = function(e) e$payload)

# 1. The fixture, byte for byte (the sha256 its README records), is accepted and read whole.
stopifnot(identical(digest::digest(file = fixture, algo = "sha256"), "4b4c34dca4ba7a4f96efdb2a289ab1e15486655a6067c41e120a51ed752b41c3"))
d <- api_behaviour_read(fixture)
stopifnot(identical(d$sha256, "4b4c34dca4ba7a4f96efdb2a289ab1e15486655a6067c41e120a51ed752b41c3"),
  nrow(d$draws) == 46L, sum(d$draws$status == "exported") == 42L, sum(d$draws$status == "withheld") == 1L,
  sum(d$draws$status == "nothing") == 3L, length(unique(d$draws$patient)) == 20L, nrow(d$samples) == 84L,
  nrow(d$cells) == 5856L, nrow(d$background) == 2000L, length(d$transitions) == sum(d$samples$transitions_status == "ok"),
  identical(d$provenance$missingMeasures, c("MeanAR3", "StdMinAxis")), identical(d$provenance$backgroundStatus, "ok"),
  all(rowSums(d$samples[api_behaviour_states]) == d$samples$cells), sum(d$samples$cells > 400L) == 3L)
pass("the fixture (sha256 of its README) is accepted: 46 draws of 20 patients, 84 samples, 5,856 cells, 2,000 background cells")

# 2. The format probe tells a behaviour workbook from a lipid one and never raises.
junk <- tempfile(fileext = ".xlsx"); writeBin(as.raw(1:200), junk)
stopifnot(isTRUE(api_behaviour_probe(fixture)), identical(api_behaviour_probe(lipid), FALSE), identical(api_behaviour_probe(junk), FALSE))
pass("the format probe: the fixture is behaviour, the lipid dataset v1 and random bytes are not")

# The package, unpacked once; each case edits a copy of its XML and packs it again.
original <- tempfile("behaviour-original-"); dir.create(original)
zip::unzip(fixture, exdir = original)
members <- zip::zip_list(fixture)$filename
members <- members[!grepl("/$", members)]
part_of <- c(Provenance = 1L, Draws = 2L, Samples = 3L, Behaviours = 4L, Transitions = 5L, Cells = 6L, Background = 7L)
sheet_file <- function(sheet) sprintf("xl/worksheets/sheet%d.xml", part_of[[sheet]])
read_text <- function(dir, name) paste(readLines(file.path(dir, name), warn = FALSE, encoding = "UTF-8"), collapse = "\n")
write_text <- function(dir, name, text) { force(text); con <- file(file.path(dir, name), "wb"); on.exit(close(con)); writeBin(charToRaw(enc2utf8(text)), con) }
letter <- function(sheet, column) LETTERS[match(column, api_behaviour_headers[[sheet]])]
# One cell: a number, a text (inline string), NULL (removed: an empty cell) or raw XML for the cell.
cell_xml <- function(ref, value) if (is.numeric(value)) sprintf('<c r="%s"><v>%s</v></c>', ref, format(value, scientific = FALSE)) else
  if (inherits(value, "AsIs")) sprintf(value, ref) else sprintf('<c r="%s" t="inlineStr"><is><t>%s</t></is></c>', ref, value)
set_cell <- function(xml, ref, value) {
  pattern <- sprintf('<c r="%s"(?: [^>]*)?(?:/>|>.*?</c>)', ref)
  found <- grepl(pattern, xml, perl = TRUE)
  replacement <- if (is.null(value)) "" else cell_xml(ref, value)
  if (found) return(sub(pattern, replacement, xml, perl = TRUE))
  if (is.null(value)) return(xml)
  row <- sub("^[A-Z]+", "", ref)
  sub(sprintf('(<row r="%s"[^>]*>)', row), paste0("\\1", replacement), xml, perl = TRUE)
}
mutate <- function(change) {
  dir <- tempfile("behaviour-case-"); dir.create(dir)
  file.copy(file.path(original, "."), dir, recursive = TRUE)
  extra <- change(dir)
  out <- tempfile(fileext = ".xlsx")
  zip::zip(out, files = c(members, extra), root = dir)
  unlink(dir, recursive = TRUE)
  out
}
edit <- function(sheet, ref, value) function(dir) { write_text(dir, sheet_file(sheet), set_cell(read_text(dir, sheet_file(sheet)), ref, value)); NULL }
edits <- function(...) { steps <- list(...); function(dir) { for (step in steps) step(dir); NULL } }
sample_cell <- function(row, column, value) edit("Samples", paste0(letter("Samples", column), row), value)
provenance <- function(key, value) edit("Provenance", paste0("B", match(key, api_behaviour_keys) + 1L), value)
draw_row <- function(test) d$draws$row[which(test)[1L]]
draw_cell <- function(test, column, value) edit("Draws", paste0(letter("Draws", column), draw_row(test)), value)
text_edit <- function(name, from, to) function(dir) { write_text(dir, name, sub(from, to, read_text(dir, name), fixed = TRUE)); NULL }
dr <- d$draws

cases <- list(
  # check-mutations.mjs, in its order (31 cases).
  list("condition_text", "Zz4471923", sample_cell(2L, "condition", "Zz4471923")),
  list("condition", "Zz-901.nd2", sample_cell(2L, "condition", "Zz-901.nd2")),
  list("condition_text", "01Mar2099", sample_cell(2L, "condition", "01Mar2099")),
  list("patient", "Zz-901", draw_cell(dr$draw_id == "DR001", "patient", "Zz-901")),
  list("group", "Zz group", draw_cell(dr$status == "exported", "group", "Zz group")),
  list("day_duplicate", NULL, draw_cell(!is.na(dr$day) & dr$day == 2L & dr$draw_order == 2L, "day", 0)),
  list("dataset_format_unsupported", NULL, provenance("dataset_format", 2)),
  list("metadata", "Zz-901 2099-03-01", text_edit("docProps/core.xml", "<dc:title></dc:title>", "<dc:title>Zz-901 2099-03-01</dc:title>")),
  list("package_part", "Zz-901", function(dir) { write_text(dir, "docProps/custom.xml", '<Properties><property name="Zz-901"/></Properties>'); "docProps/custom.xml" }),
  list("transitions_rows", NULL, function(dir) { # an ok sample loses its 25 rows (here the last one, so no row moves up)
    xml <- read_text(dir, sheet_file("Transitions"))
    n <- 1L + sum(d$samples$transitions_status == "ok") * 25L
    for (r in seq.int(n - 24L, n)) xml <- sub(sprintf('<row r="%d"[^>]*>.*?</row>', r), "", xml, perl = TRUE)
    write_text(dir, sheet_file("Transitions"), xml); NULL }),
  list("cells", NULL, sample_cell(2L, "cells", 0)),
  list("provenance_value", "2099-06-30T12:00:00Z", provenance("bridge_written_at", "2099-06-30T12:00:00Z")),
  list("provenance_value", "0f1e2d3c-4b5a-4968-8776-655443322110", provenance("bridge_publication_id", "0f1e2d3c-4b5a-4968-8776-655443322110")),
  list("provenance_value", NULL, provenance("smoothing", 1)),
  list("provenance_value", NULL, provenance("min_cells", 1001)),
  list("provenance_value", NULL, provenance("window_frames", 4)),
  list("background_rows", NULL, provenance("background_status", "withheld")),
  list("conditions_filmed", NULL, draw_cell(dr$status == "exported", "conditions_filmed", 100)),
  list("losses", "spans_samples", draw_cell(dr$status == "withheld", "losses", "spans_samples:1")),
  list("losses_identity", NULL, draw_cell(dr$status == "nothing" & dr$conditions_filmed == 2L, "losses", NULL)),
  list("conditions_exported", NULL, draw_cell(dr$status == "nothing" & dr$conditions_filmed == 2L, "conditions_exported", 1)),
  list("unknown_draw", NULL, sample_cell(2L, "draw_id", dr$draw_id[dr$status == "withheld"][[1L]])),
  list("umap", NULL, edit("Cells", "E2", NULL)),
  list("condition", "10+50", sample_cell(2L, "condition", "10+50")),
  list("condition", "LTB4++fMLP", sample_cell(2L, "condition", "LTB4++fMLP")),
  list("condition_text", "T7K3QF", sample_cell(2L, "condition", "LTB4+T7K3QF")),
  list("condition_text", "SevereSepsis", sample_cell(2L, "condition", "SevereSepsis+LTB4")),
  list("condition_text", "Phago", sample_cell(2L, "condition", "LTB4+Phago")),
  list("condition_text", "Vehicle", sample_cell(2L, "condition", "Vehicle")),
  list("metadata", "Zz Clinic", text_edit("docProps/app.xml", "<Application>Microsoft Excel</Application>", "<Application>Zz Clinic</Application>")),
  list("package_part", "Zz-901", text_edit(sheet_file("Samples"), "</worksheet>", "<headerFooter><oddHeader>Zz-901</oddHeader></headerFooter></worksheet>")),
  # Layout and row checks check-mutations.mjs leaves to check.mjs.
  list("sheets", NULL, text_edit("xl/workbook.xml", 'name="Draws"', 'name="Zz Draws"')),
  list("sheets", NULL, text_edit("xl/workbook.xml", 'name="Cells" state="visible"', 'name="Cells" state="hidden"')),
  list("header", "Zz head", edit("Draws", "A1", "Zz head")),
  list("extra_column", "Zz extra", edit("Draws", "J2", "Zz extra")),
  list("blank_row", NULL, function(dir) { # the last Behaviours row loses every cell
    xml <- read_text(dir, sheet_file("Behaviours")); r <- nrow(d$samples) + 1L
    write_text(dir, sheet_file("Behaviours"), sub(sprintf('(<row r="%d"[^>]*>).*?(</row>)', r), "\\1\\2", xml, perl = TRUE)); NULL }),
  list("cell_type", NULL, sample_cell(2L, "positions", I('<c r="%s" t="b"><v>1</v></c>'))),
  list("cell_type", "Zz9", sample_cell(2L, "positions", I('<c r="%s"><f>1+Zz9</f><v>2</v></c>'))),
  list("cell_type", NULL, sample_cell(2L, "condition", " Control")),
  list("cell_type", NULL, sample_cell(2L, "positions", I('<c r="%s" t="e"><v>#N/A</v></c>'))),
  list("dataset_kind", "Zz kind", provenance("dataset_kind", "Zz kind")),
  list("dataset_format_unsupported", NULL, provenance("dataset_format", "1")),
  list("provenance_keys", NULL, edit("Provenance", "A5", "study_number")),
  list("draw_order", NULL, draw_cell(dr$patient == "PX-05" & dr$draw_order == 2L, "draw_order", 3)),
  list("behaviour_sum", NULL, edit("Behaviours", "B2", d$samples$B1[[1L]] + 1)),
  list("cells_behaviour", NULL, edit("Cells", "C2", setdiff(api_behaviour_states, d$cells$behaviour[[1L]])[[1L]])),
  list("missing_measure", NULL, edit("Cells", paste0(LETTERS[match("MeanAR3", api_behaviour_headers$Cells)], "2"), 1.5)),
  list("unknown_sample", NULL, edit("Cells", "A2", "S999")),
  list("draw_condition_duplicate", NULL, sample_cell(3L, "condition", d$samples$condition[[1L]])),
  list("minutes", NULL, sample_cell(2L, "minutes_since_first_recording", -1)))
stopifnot(length(cases) == 50L)
for (i in seq_along(cases)) {
  case <- cases[[i]]; code <- case[[1L]]; secret <- case[[2L]]
  path <- mutate(case[[3L]])
  got <- refusal(path)
  unlink(path)
  body <- if (is.null(got)) "" else as.character(jsonlite::toJSON(got, auto_unbox = TRUE, na = "null"))
  expected_reason <- if (identical(code, "dataset_format_unsupported")) code else "dataset_invalid"
  ok <- !is.null(got) && identical(got$error, "unprocessable") && identical(got$reason, expected_reason) &&
    (identical(code, "dataset_format_unsupported") || identical(got$check, code)) &&
    (is.null(secret) || !grepl(secret, body, fixed = TRUE)) && is.character(got$message) && nzchar(got$message)
  if (!ok) stop(sprintf("case %d: expected %s, got %s", i, code, body))
}
pass(sprintf("%d broken copies refused with the expected check (the 31 of check-mutations.mjs and %d more), no injected text in the body",
  length(cases), length(cases) - 31L))

# 3. Refusals outside the workbook's own cells: not an xlsx, too large, a lipid workbook, the lookup's kind.
stopifnot(identical(refusal(junk)$check, "xlsx"), identical(refusal(lipid)$check, "provenance_keys"),
  identical(refusal(fixture, kind = "lipidomics")$check, "dataset_kind"))
saved <- api_behaviour_max_bytes; api_behaviour_max_bytes <- file.info(fixture)$size
stopifnot(identical(refusal(fixture)$check, "size"))
api_behaviour_max_bytes <- saved
stopifnot(is.null(refusal(fixture)))
pass("random bytes are xlsx, a lipid workbook provenance_keys, a lipid lookup's kind dataset_kind, a file at the size bound size")

# 4. Every 422 body has exactly the documented fields, and sheet and column are contract names.
got <- refusal(mutate(sample_cell(2L, "condition", "Zz4471923")))
stopifnot(identical(names(got), c("error", "reason", "message", "check", "sheet", "row", "column")),
  identical(got$sheet, "Samples"), identical(got$row, 2L), identical(got$column, "condition"))
pass("a refusal names the contract's sheet, row and column, never a value")

stopifnot(checks == 5L)
cat("PASS all", checks, "behaviour reader checks\n")
