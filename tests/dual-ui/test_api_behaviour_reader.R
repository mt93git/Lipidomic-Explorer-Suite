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
  # P4R2ASTRA-24: the lazily loaded sheets, counted (nrow of an absent table compared nothing).
  nrow(api_behaviour_lazy(d, "Cells")) == 5856L, nrow(api_behaviour_lazy(d, "Background")) == 2000L, length(d$transitions) == sum(d$samples$transitions_status == "ok"),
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
  # A new cell goes in column order (cells of a row follow their columns).
  row <- sub("^[A-Z]+", "", ref)
  colnum <- function(letters) vapply(letters, function(l) sum((match(strsplit(l, "")[[1L]], LETTERS)) * 26^(rev(seq_len(nchar(l))) - 1)), numeric(1))
  m <- regexpr(sprintf('<row r="%s"[^>]*>.*?</row>', row), xml, perl = TRUE)
  text <- regmatches(xml, m)
  cells <- gregexpr('<c r="([A-Z]+)[0-9]+"', text, perl = TRUE)[[1L]]
  letters_at <- sub('<c r="([A-Z]+)[0-9]+"', "\\1", regmatches(text, list(cells))[[1L]])
  after <- which(colnum(letters_at) > colnum(sub("[0-9]+$", "", ref)))
  at <- if (length(after)) cells[after[[1L]]] else regexpr("</row>", text, fixed = TRUE)
  regmatches(xml, m) <- paste0(substr(text, 1L, at - 1L), replacement, substring(text, at))
  xml
}
# After an edit, the shared strings no cell uses any more are dropped and the indices renumbered, so each case breaks
# only what it means to break (an unused shared string is hidden text the reader refuses on its own).
compact_sst <- function(dir) {
  sheets <- sprintf("xl/worksheets/sheet%d.xml", 1:7)
  texts <- lapply(sheets, function(f) read_text(dir, f))
  pattern <- '(<c [^>]*t="s"[^>]*><v>)([0-9]+)(</v>)'
  used <- sort(unique(unlist(lapply(texts, function(x) as.integer(sub(pattern, "\\2", regmatches(x, gregexpr(pattern, x, perl = TRUE))[[1L]], perl = TRUE))))))
  sst <- read_text(dir, "xl/sharedStrings.xml")
  si <- regmatches(sst, gregexpr("<si>.*?</si>", sst, perl = TRUE))[[1L]]
  if (length(used) == length(si)) return(invisible())
  map <- match(seq_along(si) - 1L, used) - 1L
  for (k in seq_along(sheets)) {
    x <- texts[[k]]; m <- gregexpr(pattern, x, perl = TRUE)
    regmatches(x, m) <- lapply(regmatches(x, m), function(v) {
      i <- as.integer(sub(pattern, "\\2", v, perl = TRUE))
      paste0(sub(pattern, "\\1", v, perl = TRUE), map[i + 1L], "</v>")
    })
    write_text(dir, sheets[[k]], x)
  }
  head <- sub("<si>.*$", "", sst); head <- sub('uniqueCount="[0-9]+"', sprintf('uniqueCount="%d"', length(used)), head)
  write_text(dir, "xl/sharedStrings.xml", paste0(head, paste(si[used + 1L], collapse = ""), "</sst>"))
}
mutate <- function(change, compact = TRUE) {
  dir <- tempfile("behaviour-case-"); dir.create(dir)
  file.copy(file.path(original, "."), dir, recursive = TRUE)
  extra <- change(dir)
  if (compact) compact_sst(dir)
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
  list("provenance_value", NULL, provenance("min_cells", 10001)),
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

# 5. The P4 review reproductions (docs/integration/nexo-behaviour/reviews/p4): each ran against the reader before this
#    fix and was accepted or answered wrongly; every one is checked and all failures are listed together.
python <- Sys.which("python3")
if (!nzchar(python)) stop("Missing test dependency: python3 (zip entries R's zip cannot write)")
zip_with <- function(entries) {   # a zip of the fixture's members plus raw entries (name, bytes, mode) written by Python
  script <- tempfile(fileext = ".py"); spec <- tempfile(fileext = ".json"); out <- tempfile(fileext = ".xlsx")
  writeLines(c("import json, sys, zipfile",
    "spec = json.load(open(sys.argv[1]))",
    "with zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as z:",
    "    for e in spec:",
    "        info = zipfile.ZipInfo(e['name'], date_time=(1980, 1, 1, 0, 0, 0))",
    "        info.external_attr = int(e['mode'], 8) << 16",
    "        info.compress_type = zipfile.ZIP_DEFLATED",
    "        z.writestr(info, bytes.fromhex(e['hex']))"), script)
  base <- lapply(members, function(m) list(name = m, mode = "100644", hex = paste(readBin(file.path(original, m), "raw", 1e8), collapse = "")))
  base <- Filter(function(e) !e$name %in% vapply(entries, `[[`, "", "name"), base)
  writeLines(jsonlite::toJSON(c(base, entries), auto_unbox = TRUE), spec)
  status <- system2(python, c("-I", script, spec, out))
  stopifnot(status == 0L)
  out
}
hex <- function(text) paste(charToRaw(text), collapse = "")
mutate_without <- function(name) {
  dir <- tempfile("behaviour-case-"); dir.create(dir); file.copy(file.path(original, "."), dir, recursive = TRUE)
  out <- tempfile(fileext = ".xlsx"); zip::zip(out, files = setdiff(members, name), root = dir); unlink(dir, recursive = TRUE); out
}
quietly <- function(path) {   # the refusal, and every warning or message the read let out
  seen <- character()
  got <- withCallingHandlers(tryCatch({ api_behaviour_read(path); NULL }, api_behaviour_error = function(e) e$payload),
    warning = function(w) { seen <<- c(seen, conditionMessage(w)); invokeRestart("muffleWarning") },
    message = function(m) { seen <<- c(seen, conditionMessage(m)); invokeRestart("muffleMessage") })
  list(got = got, seen = seen)
}
expect <- function(path, check, secret = NULL, row = NULL, column = NULL) {
  r <- quietly(path); got <- r$got
  body <- if (is.null(got)) "" else as.character(jsonlite::toJSON(got, auto_unbox = TRUE, na = "null"))
  !is.null(got) && identical(got$check, check) && (is.null(row) || identical(got$row, as.integer(row))) &&
    (is.null(column) || identical(got$column, column)) && !length(r$seen) &&
    (is.null(secret) || !grepl(secret, body, fixed = TRUE))
}
losses_text <- function(loss) paste(names(loss), loss, sep = ":", collapse = ",")
bad_state <- which(vapply(dr$losses, function(l) "transitions_bad_state" %in% names(l), TRUE) & dr$conditions_exported >= 2)[1L]
window_loss <- dr$losses[[bad_state]]; names(window_loss)[names(window_loss) == "transitions_bad_state"] <- "window_settings_unknown"
window_loss <- window_loss[order(match(names(window_loss), api_behaviour_reasons))]
big <- which(d$samples$cells > 400)[1L]
pending <- c("A", "B")[0]
results <- list(
  # P4SOL-1: a hidden sheet in another XML spelling, a namespace-prefixed merged range, a code name.
  `P4SOL-1 single-quoted hidden state` = expect(mutate(text_edit("xl/workbook.xml", 'name="Cells" state="visible"', "name=\"Cells\" state='hidden'")), "sheets"),
  `P4SOL-1 prefixed merge` = expect(mutate(text_edit(sheet_file("Samples"), "<pageMargins", '<x:mergeCells xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1"><x:mergeCell ref="A1:B1"/></x:mergeCells><pageMargins')), "package_part"),
  `P4SOL-1 code name` = expect(mutate(text_edit(sheet_file("Draws"), "<dimension", '<sheetPr codeName="Zz901private"/><dimension')), "package_part", "Zz901private"),
  # P4SOL-2: document metadata omitted, or text hidden in CDATA.
  `P4SOL-2 app.xml omitted` = expect(mutate_without("docProps/app.xml"), "metadata"),
  `P4SOL-2 core.xml omitted` = expect(mutate_without("docProps/core.xml"), "metadata"),
  `P4SOL-2 CDATA title` = expect(mutate(text_edit("docProps/core.xml", "<dc:title></dc:title>", "<dc:title><![CDATA[Zz-901 2099]]></dc:title>")), "metadata", "Zz-901"),
  # P4ASTRA-9: package-root and external relationships, an unused shared string.
  `P4ASTRA-9 package-root relationship` = expect(mutate(text_edit("_rels/.rels", "</Relationships>", '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://zz.example/Zz-901" TargetMode="External"/></Relationships>')), "package_part", "Zz-901"),
  `P4ASTRA-9 external workbook relationship` = expect(mutate(text_edit("xl/_rels/workbook.xml.rels", "</Relationships>", '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="file:///Zz-901.xlsx" TargetMode="External"/></Relationships>')), "package_part", "Zz-901"),
  `P4ASTRA-9 unused shared string` = expect(mutate(text_edit("xl/sharedStrings.xml", "</sst>", "<si><t>Zz-901 private label</t></si></sst>"), compact = FALSE), "package_part", "Zz-901"),
  # P4SOL-3: the first failure by sheet, row and column, then the cross-sheet checks; no early formula scan.
  `P4SOL-3 row before column check` = expect(mutate(edits(sample_cell(2L, "positions", 0), sample_cell(3L, "sample_id", "Zz3"))), "positions", row = 2L, column = "positions"),
  `P4SOL-3 local before cross-sheet` = expect(mutate(edits(draw_cell(dr$status == "nothing" & dr$conditions_filmed == 2L, "losses", NULL), edit("Background", "A2", 5))), "seq", row = 2L),
  `P4SOL-3 metadata before formula` = expect(mutate(edits(sample_cell(2L, "positions", I('<c r="%s"><f>1+1</f><v>2</v></c>')),
    text_edit("docProps/app.xml", "<Application>Microsoft Excel</Application>", "<Application>Zz</Application>"))), "metadata"),
  # P4SOL-4: unknown window settings leave no exported condition of the draw with transitions.
  `P4SOL-4 window settings` = expect(mutate(draw_cell(seq_len(nrow(dr)) == bad_state, "losses", losses_text(window_loss))), "losses_identity", row = dr$row[[bad_state]]),
  # P4SOL-6 / P4ASTRA-6: coordinates far below the rows never size an allocation.
  `P4ASTRA-6 sparse row` = {
    t0 <- Sys.time(); ok <- expect(mutate(text_edit(sheet_file("Background"), "</sheetData>", '<row r="1048576"><c r="A1048576"><v>1</v></c></row></sheetData>')), "blank_row")
    ok && as.numeric(difftime(Sys.time(), t0, units = "secs")) < 30 },
  `P4ASTRA-6 cell below its row` = expect(mutate(text_edit(sheet_file("Background"), '<c r="A2">', '<c r="A99999999">')), "xlsx"),
  # P4ASTRA-4: symbolic links and names outside the package are refused before anything is inflated.
  `P4ASTRA-4 symlink part` = { z <- zip_with(list(list(name = "xl/theme/theme1.xml", mode = "120777", hex = hex("/etc/hostname"))))
    expect(z, "xlsx") && isTRUE(api_behaviour_probe(z)) },
  `P4ASTRA-4 traversal name` = { z <- zip_with(list(list(name = "../zz.xml", mode = "100644", hex = hex("<a/>"))))
    expect(z, "xlsx") && isTRUE(api_behaviour_probe(z)) },
  # P4ASTRA-5: a part over its cap is refused from the listing without inflating it. P4R2ASTRA-10: the probe reads only
  # the workbook part, so these broken behaviour workbooks stay behaviour (the reader refuses them), never lipid.
  `P4ASTRA-5 part over its cap` = { z <- zip_with(list(list(name = "xl/sharedStrings.xml", mode = "100644", hex = paste(rep("20", 9 * 1024^2), collapse = ""))))
    t0 <- Sys.time(); ok <- expect(z, "size") && isTRUE(api_behaviour_probe(z))
    ok && as.numeric(difftime(Sys.time(), t0, units = "secs")) < 10 },
  # P4ASTRA-10: a parser diagnostic about workbook text never reaches the warning stream.
  `P4ASTRA-10 quiet parser` = expect(mutate(text_edit("xl/sharedStrings.xml", '<sst xmlns=', '<sst xmlns:zz="Zz-901 private" xmlns=')), "package_part", "Zz-901"),
  # P4SOL-7: a dataset with no exported sample (one draw with nothing exported) is a dataset (section 9 has a maximum only).
  `P4SOL-7 no sample` = {
    keep_header <- function(sheet) function(dir) { x <- read_text(dir, sheet_file(sheet)); write_text(dir, sheet_file(sheet), sub('<row r="2".*</sheetData>', "</sheetData>", x, perl = TRUE)); NULL }
    one_draw <- function(dir) { x <- read_text(dir, sheet_file("Draws"))
      row <- '<row r="2"><c r="A2" t="inlineStr"><is><t>DR001</t></is></c><c r="B2"><v>1</v></c><c r="C2" t="inlineStr"><is><t>PX-01</t></is></c><c r="F2" t="inlineStr"><is><t>nothing</t></is></c><c r="G2"><v>0</v></c><c r="H2"><v>0</v></c></row>'
      write_text(dir, sheet_file("Draws"), sub('<row r="2".*</sheetData>', paste0(row, "</sheetData>"), x, perl = TRUE)); NULL }
    z <- mutate(edits(one_draw, keep_header("Samples"), keep_header("Behaviours"), keep_header("Transitions"), keep_header("Cells")))
    got <- tryCatch(api_behaviour_read(z), api_behaviour_error = function(e) NULL)
    # Its summary and quality panel answer too (no sample, no condition, no cell).
    shown <- if (is.null(got)) NULL else tryCatch(list(summary = api_behaviour_summary(list(data = got)),
      quality = api_behaviour_quality(list(data = got))), error = function(e) NULL)
    !is.null(got) && nrow(got$samples) == 0L && nrow(got$draws) == 1L && !is.null(shown) && shown$summary$samples == 0L &&
      !length(shown$summary$conditions) && !length(shown$quality$cellsPerSample) },
  # P4SOL-5 / P4ASTRA-20: whole counts above 2^31 - 1 stay counts.
  `P4SOL-5 large counts` = {
    s_row <- big + 1L; b_ref <- function(b) paste0(letter("Behaviours", b), s_row)
    z <- mutate(edits(edit("Transitions", "D2", 2147483648), edit("Behaviours", b_ref("B1"), d$samples$B1[[big]] + 2147483648),
      sample_cell(s_row, "cells", d$samples$cells[[big]] + 2147483648)))
    got <- tryCatch(api_behaviour_read(z), api_behaviour_error = function(e) NULL)
    !is.null(got) && identical(got$transitions[[1L]][1L, 1L], 2147483648) && identical(got$samples$cells[[big]], d$samples$cells[[big]] + 2147483648) &&
      identical(got$samples$B1[[big]], d$samples$B1[[big]] + 2147483648) },
  # Decision G2: min_cells 1 to 10,000.
  `G2 min_cells 10000` = { got <- tryCatch(api_behaviour_read(mutate(provenance("min_cells", 10000))), api_behaviour_error = function(e) NULL)
    !is.null(got) && identical(got$provenance$minCells, 10000) && all(got$samples$low) },
  # Decision G3: Cells and Background are not read at open, and load on the first cell route.
  `G3 lazy Cells and Background` = { got <- api_behaviour_read(fixture)
    is.null(got$lazy$Cells) && is.null(got$lazy$Background) && nrow(api_behaviour_cells_of(got, "S001")) == min(d$samples$cells[[1L]], 400) &&
      nrow(api_behaviour_background_of(got)) == 2000L && !is.null(got$lazy$Cells) })
failed <- names(results)[!vapply(results, isTRUE, logical(1))]
if (length(failed)) stop("P4 review reproductions failing: ", paste(failed, collapse = "; "))
pass(sprintf("%d P4 review reproductions: hidden sheets, merges, code names, metadata, relationships, unused strings, precedence, window settings, sparse rows, links, caps, quiet parser, empty dataset, large counts, G2, G3", length(results)))

# P4 round 2 (decision G6): each of these was accepted, mis-coded or an untyped R error before the fix 3 round.
typed <- function(expr) tryCatch(expr, error = function(e) FALSE)
more_rows <- function(sheet, last) function(dir) {
  name <- sheet_file(sheet); x <- read_text(dir, name)
  have <- max(as.integer(gsub("[^0-9]", "", regmatches(x, gregexpr('<row r="[0-9]+"', x))[[1L]])))
  k <- seq.int(have + 1L, last)
  rows <- paste0('<row r="', k, '"><c r="A', k, '" t="inlineStr"><is><t>S9', k, '</t></is></c></row>', collapse = "")
  write_text(dir, name, sub("</sheetData>", paste0(rows, "</sheetData>"), x, fixed = TRUE)); NULL
}
with_comment <- function(path) {
  b <- readBin(path, "raw", file.info(path)$size); n <- length(b); comment <- charToRaw("Zz-901")
  b[(n - 1L):n] <- as.raw(c(length(comment), 0L)); writeBin(c(b, comment), path); path
}
utf16_book <- function(dir) {
  x <- sub('encoding="UTF-8"', 'encoding="UTF-16"', read_text(dir, "xl/workbook.xml"), fixed = TRUE)
  con <- file(file.path(dir, "xl/workbook.xml"), "wb"); on.exit(close(con))
  writeBin(c(as.raw(c(0xff, 0xfe)), iconv(x, "UTF-8", "UTF-16LE", toRaw = TRUE)[[1L]]), con); NULL
}
prefixed_sst <- function(dir) {
  x <- sub("<sst xmlns=", "<x:sst xmlns:x=", read_text(dir, "xl/sharedStrings.xml"), fixed = TRUE)
  write_text(dir, "xl/sharedStrings.xml", gsub("<(/?)(sst|si|t|r|rPr)([ >/])", "<\\1x:\\2\\3", x, perl = TRUE)); NULL
}
gap_after_format <- function(dir) {
  name <- sheet_file("Provenance"); x <- set_cell(read_text(dir, name), "B3", 2)
  write_text(dir, name, sub('<row r="4"[^>]*>.*?</row>', "", x, perl = TRUE)); NULL
}
plain <- which(dr$status == "exported" & lengths(dr$losses) == 0L)[1L]
caps <- api_behaviour_part_caps
round2 <- list(
  # P4R2SOL-4 / P4R2ASTRA-6 / P4ASTRA-9: an attribute on a used shared-string entry; an archive comment.
  `P4R2ASTRA-6 shared-string attribute` = expect(mutate(text_edit("xl/sharedStrings.xml", "<si>", '<si xml:lang="zz">'), compact = FALSE), "package_part"),
  `P4R2ASTRA-6 archive comment` = expect(with_comment(mutate(function(dir) NULL)), "package_part", "Zz-901"),
  # P4R2SOL-4 / P4SOL-1: a repeated row attribute; an empty cell with a type.
  `P4SOL-1 repeated row attribute` = expect(mutate(text_edit(sheet_file("Samples"), '<row r="2" spans=', '<row r="2" ht="15" ht="15" spans=')), "xlsx"),
  `P4SOL-1 empty typed cell` = expect(mutate(edit("Cells", paste0(letter("Cells", "MeanAR3"), 2L), I('<c r="%s" t="b"/>'))), "cell_type",
    row = 2L, column = "MeanAR3"),
  # P4R2ASTRA-12: a column past XFD is not an omitted reference.
  `P4R2ASTRA-12 column XFE` = expect(mutate(text_edit(sheet_file("Transitions"), '<c r="D2">', '<c r="XFE2">')), "xlsx"),
  # P4R2SOL-2 / P4R2ASTRA-11 / P4SOL-3: rows before a gap still give the format answer; a missing first sheet is typed.
  `P4R2ASTRA-11 format before a later gap` = identical(quietly(mutate(gap_after_format))$got$reason, "dataset_format_unsupported"),
  `P4R2SOL-2 missing first sheet` = typed(expect(mutate_without("xl/worksheets/sheet1.xml"), "provenance_keys")),
  # P4R2ASTRA-3 / P4ASTRA-10: a UTF-16 part and a prefixed shared-strings part are typed refusals, quietly.
  `P4R2ASTRA-3 UTF-16 workbook part` = typed(expect(mutate(utf16_book), "xlsx", "Provenance")),
  `P4R2ASTRA-3 prefixed shared strings` = typed(expect(mutate(prefixed_sst, compact = FALSE), "package_part")),
  # P4R2SOL-5: an informational loss count of 10^9 is a count.
  `P4R2SOL-5 loss count` = { got <- typed(api_behaviour_read(mutate(draw_cell(seq_len(nrow(dr)) == plain, "losses", "phago_runs:1000000000"))))
    is.list(got) && identical(unname(got$draws$losses[[plain]][["phago_runs"]]), 1e9) },
  # Decision G6.4 (P4R2ASTRA-17): a count a double cannot hold exactly is refused with its column's code.
  `G6.4 count above 2^53 - 1` = expect(mutate(edit("Transitions", "D2", I('<c r="%s"><v>9007199254740993</v></c>'))), "count", row = 2L, column = "count"),
  # Decision G6.7: the section 3.4 and 3.5 ceilings answer their own row codes.
  `G6.7 behaviours_rows` = expect(mutate(more_rows("Behaviours", 1002L)), "behaviours_rows", row = 1002L),
  `G6.7 transitions_rows` = expect(mutate(more_rows("Transitions", 25002L)), "transitions_rows", row = 25002L),
  # P4R2ASTRA-10 / P4ASTRA-5: a behaviour workbook the reader refuses (here a part over its cap) is never sent to the lipid
  # reader: the probe answers behaviour, the reader size.
  `P4R2ASTRA-10 refusal stays behaviour` = {
    api_behaviour_part_caps[["xl/sharedStrings.xml"]] <- 10; on.exit(api_behaviour_part_caps <- caps)
    ok <- isTRUE(api_behaviour_probe(fixture)) && identical(refusal(fixture)$check, "size")
    api_behaviour_part_caps <- caps; ok })
failed <- names(round2)[!vapply(round2, isTRUE, logical(1))]
if (length(failed)) stop("P4 round 2 reproductions failing: ", paste(failed, collapse = "; "))
pass(sprintf("%d P4 round 2 reproductions: hidden attributes and comments, XML well-formedness, column range, format precedence, typed errors, counts, row codes, probe", length(round2)))

stopifnot(checks == 7L)
cat("PASS all", checks, "behaviour reader checks\n")
