# W4c review ASTR9 (Team): a Metadata sheet of an Admin dataset workbook imported as Team's sample label table never
# brings the lab's QC decisions (qc_excluded, qc_exclusion_reason) into the label table, its id column choices or the
# design mappings, so Team never stores them in its snapshot nor offers them as a grouping. Synthetic data only.
for (pkg in c("shiny", "openxlsx", "readxl"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
suppressPackageStartupMessages(library(shiny))
source("R/sample_metadata_import.R")
source("R/frontends/team/upload_formats.R")
source("R/frontends/team/sample_metadata_import_module.R")

meta <- data.frame(FullName = c("Control_1", "Treated_1"), Group1Term = c("Control", "Treated"),
  qc_excluded = c(FALSE, TRUE), qc_exclusion_reason = c(NA, "Injection failed"), stringsAsFactors = FALSE)
path <- tempfile(fileext = ".xlsx")
openxlsx::write.xlsx(list(Metadata = meta), path, keepNA = FALSE)

split <- team_split_qc_columns(meta)
stopifnot(identical(names(split$meta), c("FullName", "Group1Term")), identical(names(split$qc), c("qc_excluded", "qc_exclusion_reason")),
  is.null(team_split_qc_columns(meta[c("FullName", "qc_excluded")])$qc),
  identical(names(team_split_qc_columns(meta[c("FullName", "qc_excluded")])$meta), "FullName"))
cat("PASS the QC pair is split off a label table (one column alone is dropped, not carried)\n")

shiny::testServer(sample_metadata_import_server, args = list(sample_ids = shiny::reactive(c("Control_1", "Treated_1"))), {
  session$setInputs(file = data.frame(name = "labels.xlsx", datapath = path, stringsAsFactors = FALSE))
  stopifnot(identical(names(metadata()), c("FullName", "Group1Term")))
})
cat("PASS Team's label table from a dataset workbook's Metadata leaves the QC columns out\n")
unlink(path)

# Round-2 review ASTR9: in an Admin dataset workbook's Metadata (the six dataset v1 columns first) the two columns after
# the six are the QC pair by position, whatever they are called: renamed, they are still never a label; half a pair is
# refused. A table that does not start with the six keeps the rule by name.
six <- data.frame(FullName = c("Control_1", "Treated_1"), Group1Term = c("Control", "Treated"), Group2Term = "Plasma",
  ReplicateTerm = c("1", "1"), PatientTerm = c("PX-01", "PX-02"), TimePointTerm = "", stringsAsFactors = FALSE)
renamed <- cbind(six, Flag = c("FALSE", "TRUE"), Comentario = c(NA, "Injection failed"))
split <- team_split_qc_columns(renamed)
stopifnot(identical(names(split$meta), names(six)), identical(names(split$qc), c("qc_excluded", "qc_exclusion_reason")),
  identical(split$qc$qc_exclusion_reason[[2]], "Injection failed"))
half <- tryCatch(team_split_qc_columns(cbind(six, qc_excluded = c("FALSE", "TRUE"))), error = conditionMessage)
stopifnot(is.character(half), grepl("QC columns", half))
stopifnot(identical(names(team_split_qc_columns(six)$meta), names(six)), is.null(team_split_qc_columns(six)$qc))
renamed_path <- tempfile(fileext = ".xlsx")
openxlsx::write.xlsx(list(Metadata = renamed), renamed_path, keepNA = FALSE)
shiny::testServer(sample_metadata_import_server, args = list(sample_ids = shiny::reactive(c("Control_1", "Treated_1"))), {
  session$setInputs(file = data.frame(name = "labels.xlsx", datapath = renamed_path, stringsAsFactors = FALSE))
  stopifnot(identical(names(metadata()), names(six)))
})
unlink(renamed_path)
cat("PASS round 2 ASTR9: renamed QC columns of an Admin workbook stay out of Team's label table; half a pair is refused\n")

