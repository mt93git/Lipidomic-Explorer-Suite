# A synthetic behaviour workbook v1 of any size (decision G3 measurements; docs/integration/behaviour-dataset.md), built
# deterministically from the fixture's fixed parts: `samples` samples (two conditions per draw, one draw per patient),
# `cells` Cells rows per sample (at most 400), 2,000 Background rows. Synthetic values only; no random source.
# Usage: source() it, then behaviour_synthetic_workbook(path, samples = 160, cells = 400).
behaviour_synthetic_workbook <- function(path, samples = 160L, cells = 400L,
    fixture = "tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx") {
  stopifnot(samples %% 2 == 0, samples <= 1000, cells >= 5, cells <= 400, cells %% 5 == 0)
  stage <- tempfile("behaviour-synthetic-"); dir.create(stage); on.exit(unlink(stage, recursive = TRUE))
  fixed <- c("[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/theme/theme1.xml")
  zip::unzip(fixture, files = fixed, exdir = stage)
  dir.create(file.path(stage, "xl/worksheets"), recursive = TRUE, showWarnings = FALSE)
  strings <- new.env(parent = emptyenv()); strings$list <- character()
  s <- function(x) {   # shared string indices, in order of first use
    new <- setdiff(unique(x), strings$list); strings$list <- c(strings$list, new)
    match(x, strings$list) - 1L
  }
  col <- function(j) vapply(j, function(k) { out <- ""; while (k > 0) { out <- paste0(LETTERS[(k - 1) %% 26 + 1], out); k <- (k - 1) %/% 26 }; out }, "")
  head <- function(ref) paste0('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"><dimension ref="', ref, '"/><sheetFormatPr defaultRowHeight="15" outlineLevelRow="0" outlineLevelCol="0" x14ac:dyDescent="55"/><sheetData>')
  tail <- '</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup orientation="portrait" horizontalDpi="4294967295" verticalDpi="4294967295" scale="100" fitToWidth="1" fitToHeight="1"/></worksheet>'
  # One sheet from a list of columns (character: shared strings; numeric: numbers; NA: empty), written in blocks.
  sheet <- function(k, header, columns, n) {
    con <- file(file.path(stage, sprintf("xl/worksheets/sheet%d.xml", k)), "wb"); on.exit(close(con))
    width <- length(header); letters <- col(seq_len(width))
    writeChar(head(sprintf("A1:%s%d", letters[[width]], n + 1L)), con, eos = NULL)
    cell_text <- function(rows, values) {
      out <- matrix("", length(rows), width)
      for (j in seq_len(width)) {
        v <- values[[j]]; ref <- paste0(letters[[j]], rows); has <- !is.na(v)
        out[has, j] <- if (is.character(v)) sprintf('<c r="%s" t="s"><v>%d</v></c>', ref[has], s(v[has])) else
          sprintf('<c r="%s"><v>%s</v></c>', ref[has], as.character(v[has]))
      }
      sprintf('<row r="%d" spans="1:%d" x14ac:dyDescent="0.25">%s</row>', rows, width, do.call(paste0, as.data.frame(out)))
    }
    writeChar(cell_text(1L, as.list(header)), con, eos = NULL)
    for (start in seq(1L, max(1L, n), by = 20000L)) {
      if (n == 0L) break
      i <- start:min(n, start + 19999L)
      writeChar(paste(cell_text(i + 1L, lapply(columns(i), function(v) v)), collapse = ""), con, eos = NULL)
    }
    writeChar(tail, con, eos = NULL)
  }
  # Provenance: the fixture's keys and values.
  keys <- c("dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version", "bridge_publication_id",
    "bridge_written_at", "min_cells", "cells_per_sample_cap", "background_cap", "background_status", "window_frames",
    "smoothing", "measure_units", "missing_measures")
  values <- list("behaviour", 1, "STD900", 1, 1, "476f8f1089333c55cfb0d73aa0d1fc85", "2099-06-30T12:00:00.000Z", 20, 400, 2000,
    "ok", 5, "on", "voxel_frame", "MeanAR3,StdMinAxis")
  strings$list <- character()
  hdr <- sprintf('<row r="1" spans="1:2" x14ac:dyDescent="0.25"><c r="A1" t="s"><v>%d</v></c><c r="B1" t="s"><v>%d</v></c></row>', s("Key"), s("Value"))
  prov_rows <- vapply(seq_along(keys), function(i) {
    v <- values[[i]]; r <- i + 1L
    a <- s(keys[[i]])
    value <- if (is.character(v)) sprintf('<c r="B%d" t="s"><v>%d</v></c>', r, s(v)) else sprintf('<c r="B%d"><v>%s</v></c>', r, v)
    sprintf('<row r="%d" spans="1:2" x14ac:dyDescent="0.25"><c r="A%d" t="s"><v>%d</v></c>%s</row>', r, r, a, value)
  }, "")
  writeChar(paste0(head("A1:B16"), hdr, paste(prov_rows, collapse = ""), tail), file.path(stage, "xl/worksheets/sheet1.xml"), eos = NULL, useBytes = TRUE)
  groups <- c("Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis", "Septic shock", "Flu A")
  n_draws <- samples %/% 2L
  draw_id <- sprintf("DR%03d", seq_len(n_draws)); patient <- sprintf("PX-%02d", seq_len(n_draws))
  group <- groups[(seq_len(n_draws) - 1L) %% length(groups) + 1L]
  sheet(2L, c("draw_id", "draw_order", "patient", "group", "day", "status", "conditions_filmed", "conditions_exported", "losses"),
    function(i) list(draw_id[i], rep(1, length(i)), patient[i], group[i], rep(0, length(i)), rep("exported", length(i)),
      rep(2, length(i)), rep(2, length(i)), rep(NA_character_, length(i))), n_draws)
  si <- seq_len(samples); di <- (si + 1L) %/% 2L
  condition <- ifelse(si %% 2L == 1L, "Control", "fMLP")
  per <- cells / 5
  sheet(3L, c("sample_id", "draw_id", "draw_order", "patient", "group", "day", "condition", "positions", "movies", "cells",
    "minutes_since_first_recording", "transitions_status"),
    function(i) list(sprintf("S%03d", i), draw_id[di[i]], rep(1, length(i)), patient[di[i]], group[di[i]], rep(0, length(i)),
      condition[i], rep(2, length(i)), rep(1, length(i)), rep(cells, length(i)), (i %% 50) * 1, rep("ok", length(i))), samples)
  sheet(4L, c("sample_id", "B1", "B2", "B3", "B4", "B5"), function(i) c(list(sprintf("S%03d", i)), rep(list(rep(per, length(i))), 5L)), samples)
  states <- c("B1", "B2", "B3", "B4", "B5")
  sheet(5L, c("sample_id", "from", "to", "count"), function(i) {
    k <- (i - 1L) %/% 25L + 1L; j <- (i - 1L) %% 25L
    list(sprintf("S%03d", k), states[j %/% 5L + 1L], states[j %% 5L + 1L], (k * 7 + j * 3) %% 41)
  }, samples * 25L)
  measures <- c("TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity",
    "LinearDistance", "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt",
    "MeanOblateEllipt", "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3",
    "AngleOfDirection_Sum", "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis",
    "AngleOfDirection_Std")
  sheet(6L, c("sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", measures), function(i) {
    k <- (i - 1L) %/% cells + 1L; q <- (i - 1L) %% cells + 1L
    base <- list(sprintf("S%03d", k), q * 1, states[(q - 1L) %/% per + 1L], round(((i * 37) %% 20000) / 1000 - 10, 3),
      round(((i * 53) %% 20000) / 1000 - 10, 3))
    c(base, lapply(seq_along(measures), function(m) if (measures[[m]] %in% c("MeanAR3", "StdMinAxis")) rep(NA_real_, length(i)) else
      signif(((i * (m + 11)) %% 99991) / 97 + 0.001, 4)))
  }, samples * cells)
  sheet(7L, c("seq", "behaviour", "umap_x", "umap_y"), function(i) list(i * 1, states[(i - 1L) %% 5L + 1L],
    round(((i * 29) %% 20000) / 1000 - 10, 3), round(((i * 31) %% 20000) / 1000 - 10, 3)), 2000L)
  esc <- function(x) gsub(">", "&gt;", gsub("<", "&lt;", gsub("&", "&amp;", x, fixed = TRUE), fixed = TRUE), fixed = TRUE)
  writeChar(paste0('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="',
    length(strings$list), '" uniqueCount="', length(strings$list), '">', paste0("<si><t>", esc(strings$list), "</t></si>", collapse = ""), "</sst>"),
    file.path(stage, "xl/sharedStrings.xml"), eos = NULL, useBytes = TRUE)
  members <- c(fixed[1:5], fixed[6], "xl/sharedStrings.xml", sprintf("xl/worksheets/sheet%d.xml", 1:7), fixed[7:8])
  Sys.setFileTime(file.path(stage, members), as.POSIXct("1980-01-01 00:00:00", tz = "UTC"))
  unlink(path)
  zip::zip(path, files = members, root = stage, mode = "mirror", compression_level = 6)
  invisible(path)
}
