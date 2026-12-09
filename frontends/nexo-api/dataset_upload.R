# Untrusted JSON is parsed as text only (json_text.R; P4R2ASTRA-4: never a file name or URL).
if (!exists("api_json_text", mode = "function"))
  source(file.path(if (exists("api_run_dir")) api_run_dir else if (file.exists("json_text.R")) "." else "frontends/nexo-api", "json_text.R"))
# Excel uploads reuse Team's sheet gate, reader and metadata confirmation checks.
local({
  root <- if (dir.exists("R")) "." else file.path(if (exists("api_run_dir")) api_run_dir else ".", "../..")
  for (file in c("R/frontends/team/upload_formats.R", "R/frontends/team/sheet_picker.R", "R/sample_metadata_import.R"))
    source(file.path(root, file), local = globalenv())
})
api_upload_choice <- function(name, label, choices) {
  api_dataset_fail("upload_choices_required", "Choose how to read this workbook.",
    missing = list(list(name = name, label = label, choices = I(choices))))
}
# The one option named as in the standard Admin/Team workbook (case and spaces ignored), or NULL.
api_upload_standard <- function(options, standard) {
  hit <- options[tolower(trimws(options)) %in% tolower(standard)]
  if (length(hit) == 1L) hit[[1L]] else NULL
}
# Round-2 review ASTR8/ASTR9: whether the workbook is an Admin dataset workbook (its first sheets are the dataset v1
# sheets in order), and the QC pair of its own Metadata sheet by Abundance column (NULL: none), read by FullName whatever
# label source the person chooses, and validated (ASTR10's rule) before anything is saved.
api_upload_is_dataset_book <- function(sheets) identical(utils::head(sheets, length(api_dataset_sheets)), api_dataset_sheets)
api_upload_admin_qc <- function(path, ids) {
  meta <- as.data.frame(readxl::read_excel(path, sheet = "Metadata", col_types = "text", .name_repair = "minimal"), stringsAsFactors = FALSE)
  qc <- team_split_qc_columns(meta)$qc
  if (is.null(qc)) return(NULL)
  names_in <- as.character(meta[[1L]]); names_in[is.na(names_in)] <- ""
  if (anyDuplicated(names_in) || !setequal(names_in, ids) || length(names_in) != length(ids))
    stop("The workbook's Metadata sheet must list each Abundance sample column exactly once with its QC decision ",
      "(twice or missing: ", paste(utils::head(c(names_in[duplicated(names_in)], setdiff(ids, names_in), setdiff(names_in, ids)), 5L), collapse = ", "), ").")
  at <- match(ids, names_in)
  kept <- data.frame(qc_excluded = as.character(qc[[1L]][at]), qc_exclusion_reason = as.character(qc[[2L]][at]), stringsAsFactors = FALSE)
  kept[is.na(kept)] <- ""
  kept$qc_excluded <- toupper(trimws(kept$qc_excluded))
  bad <- api_dataset_qc_bad(ids, kept$qc_excluded, kept$qc_exclusion_reason)
  if (length(bad)) stop("The QC decision of ", paste(utils::head(bad, 5L), collapse = ", "), " is not TRUE with a reason from the list (",
    paste(api_dataset_qc_reasons, collapse = ", "), ") or FALSE without one.")
  kept$qc_exclusion_reason <- trimws(kept$qc_exclusion_reason)
  kept
}
api_upload_read <- function(path, name, choices, metadata_file = NULL) {
  # A choice the caller did not send is read from its standard name when there is one (`detected`) and
  # asked otherwise. One 422 returns both, so a standard workbook is confirmed in one step, not asked.
  asked <- list()
  ask <- function(key, label, options, detected = NULL) {
    asked[[length(asked) + 1L]] <<- c(list(name = key, label = label, choices = I(options)), if (!is.null(detected)) list(detected = detected))
    detected
  }
  settle <- function() if (length(asked)) api_dataset_fail("upload_choices_required", "Choose how to read this workbook.", missing = asked)
  tryCatch({
    sheets <- team_sheet_list(path, name)
    # ASTR9: an Admin dataset workbook is read from its Abundance sheet, never as all sheets combined (its Metadata
    # columns, the QC pair included, would become sample columns).
    dataset_book <- api_upload_is_dataset_book(sheets)
    sheet <- choices$sheet
    if (is.null(sheet)) {
      sheet <- if (length(sheets) > 1L) ask("sheet", "Abundance worksheet", c(sheets, if (!dataset_book) "__all__"), api_upload_standard(sheets, "Abundance")) else sheets[[1L]]
      if (is.null(sheet)) settle()
    }
    if (dataset_book && identical(sheet, "__all__")) stop("This is an Admin dataset workbook: choose its Abundance sheet, not all sheets combined.")
    if (!sheet %in% c(sheets, "__all__")) stop("Choose an existing worksheet.")
    input <- path; input_name <- name
    if (sheet != "__all__") {
      input <- tempfile(fileext = ".csv"); on.exit(unlink(input), add = TRUE)
      team_sheet_extract(path, name, sheet, input)
      # load_one_file is Team's Excel reader; its CSV path lives in shared_data.
      selected <- tempfile(fileext = ".xlsx"); on.exit(unlink(selected), add = TRUE)
      openxlsx::write.xlsx(list(Abundance = utils::read.csv(input, check.names = FALSE)), selected, overwrite = TRUE)
      input <- selected
    }
    mock <- shiny::MockShinySession$new(); on.exit(mock$close(), add = TRUE)
    abundance <- shiny::withReactiveDomain(mock, load_one_file(input, input_name))
    if (is.null(abundance) || ncol(abundance) < 2L || !nrow(abundance)) stop("File or sheet seems empty.")
    ids <- setdiff(names(abundance), "Lipid_Name")
    metadata <- data.frame(FullName = ids, stringsAsFactors = FALSE)
    mappings <- character()
    qc <- NULL
    # ASTR8: the QC pair of an Admin dataset workbook comes from its own Metadata by FullName, whatever labels are chosen.
    qc_kept <- if (dataset_book) api_upload_admin_qc(path, ids)
    meta_sheet <- choices$metadataSheet
    if (!is.null(metadata_file)) meta_sheet <- "__file__"
    if (is.null(meta_sheet)) {
      meta_sheet <- ask("metadataSheet", "Sample labels worksheet", c(sheets, "__none__"), api_upload_standard(setdiff(sheets, sheet), "Metadata"))
      if (is.null(meta_sheet)) settle()
    }
    if (meta_sheet != "__none__") {
      if (is.null(metadata_file) && !meta_sheet %in% sheets) stop("Choose an existing worksheet.")
      meta_path <- tempfile(fileext = ".xlsx"); on.exit(unlink(meta_path), add = TRUE)
      if (is.null(metadata_file)) {
        wb <- openxlsx::loadWorkbook(path)
        for (other in setdiff(names(wb), meta_sheet)) openxlsx::removeWorksheet(wb, other)
        openxlsx::saveWorkbook(wb, meta_path, overwrite = TRUE)
        meta <- team_read_sample_metadata_file(meta_path, "labels.xlsx")
      } else meta <- team_read_sample_metadata_file(metadata_file$path, metadata_file$name)
      # W4c review ASTR8: the QC pair of an Admin dataset workbook is kept per sample and never offered as the id column
      # or a design field (qc_excluded mapped to PatientNumber would make a flag a person).
      split <- team_split_qc_columns(meta); meta <- split$meta; qc <- split$qc
      id_column <- choices$idColumn
      if (is.null(id_column)) {
        guess <- api_upload_standard(names(meta), "FullName")
        if (!is.null(guess) && !isTRUE(preview_sample_metadata_match(meta, guess, ids)$valid)) guess <- NULL
        id_column <- ask("idColumn", "Column containing sample identifier", names(meta), guess)
        if (is.null(id_column)) settle()
      }
      p <- preview_sample_metadata_match(meta, id_column, ids)
      if (!p$valid) stop("Resolve duplicate, blank, and unmatched sample identifiers before confirming.")
      metadata <- p$matched
      # Another workbook's own pair (not an Admin dataset workbook) is kept by its label rows, as before (checked at open).
      if (!dataset_book && !is.null(qc)) {
        at <- match(ids, as.character(meta[[id_column]]))
        qc_kept <- data.frame(qc_excluded = as.character(qc$qc_excluded[at]), qc_exclusion_reason = as.character(qc$qc_exclusion_reason[at]), stringsAsFactors = FALSE)
      }
      mappings <- unlist(choices$mappings %||% list(), use.names = TRUE)
      if (is.null(choices$mappings)) {
        labels <- c(Group1 = "Condition / Group 1", Group2 = "Tissue / Group 2", Replicate = "Replicate",
          PatientNumber = "Donor / Patient number", TimePoint = "Time point")
        fields <- stats::setNames(names(api_dataset_mappings), names(api_dataset_mappings))
        free <- setdiff(names(meta), id_column)
        given <- lapply(fields, function(field) choices[[paste0("map", field)]])
        # Team refuses a design column with blanks: an empty standard column reads as none, a partly blank one is asked.
        guess <- lapply(fields, function(field) {
          column <- if (is.null(given[[field]])) api_upload_standard(free, c(api_dataset_mappings[[field]], field))
          blank <- if (!is.null(column)) api_dataset_blank(as.character(meta[[column]]))
          if (is.null(column) || !any(blank)) column else if (all(blank)) structure("__none__", column = column)
        })
        # A field without a standard column is asked only while some column is still unclaimed.
        left <- setdiff(free, c(unlist(given), unlist(lapply(guess, function(g) attr(g, "column") %||% g))))
        for (field in fields) {
          value <- given[[field]]
          if (is.null(value)) value <- if (is.null(guess[[field]]) && !length(left)) "__none__" else
            ask(paste0("map", field), labels[[field]], c("__none__", free), as.vector(guess[[field]]))
          # ASTR8: a design field maps to a label column only (never the id column nor a QC column).
          if (!is.null(value) && !value %in% c("__none__", free)) stop("Choose a metadata column for each design field.")
          if (!is.null(value) && value != "__none__") mappings[[field]] <- value
        }
      }
      settle()
      if (anyDuplicated(unname(mappings))) stop("A metadata column can map to only one design field.")
      if (!all(unname(mappings) %in% setdiff(names(meta), id_column))) stop("Choose a metadata column for each design field.")
      merge_confirmed_sample_metadata(data.frame(FullName = ids), metadata, mappings)
    }
    settle()
    # Encode the confirmed import as the existing v1 transport. Values come from Team,
    # and only design fields the caller sent or confirmed are included; no design is inferred.
    canonical <- data.frame(FullName = ids, stringsAsFactors = FALSE)
    for (field in names(api_dataset_mappings)) canonical[[api_dataset_mappings[[field]]]] <-
      if (field %in% names(mappings)) metadata[[mappings[[field]]]] else rep("", length(ids))
    # ASTR8: each sample's QC pair after the six, as the Admin wrote it (checked above, and again by api_dataset_read).
    if (!is.null(qc_kept)) {
      # Round 2 (ASTR8): whatever its source, the pair is valid before anything is saved (not only when it is opened).
      bad <- api_dataset_qc_bad(ids, qc_kept$qc_excluded, qc_kept$qc_exclusion_reason)
      if (length(bad)) stop("The QC decision of ", paste(utils::head(bad, 5L), collapse = ", "), " is not TRUE with a reason from the list (",
        paste(api_dataset_qc_reasons, collapse = ", "), ") or FALSE without one.")
      canonical <- cbind(canonical, qc_kept)
    }
    names(abundance)[1L] <- "Lipid"
    out <- tempfile(fileext = ".xlsx")
    wb <- openxlsx::createWorkbook()
    tables <- list(Abundance = abundance, Metadata = canonical, Internal_Standards = data.frame(),
      QC_Injections = data.frame(), Provenance = data.frame(key = "dataset_format", value = "1"))
    for (s in names(tables)) { openxlsx::addWorksheet(wb, s); openxlsx::writeData(wb, s, tables[[s]]) }
    openxlsx::saveWorkbook(wb, out, overwrite = TRUE)
    out
  }, error = function(e) {
    if (inherits(e, "api_dataset_choices")) stop(e)
    api_dataset_fail("upload_invalid", conditionMessage(e))
  })
}

api_upload_uuid <- function() {
  hex <- api_session_random_hex(16L)
  paste0("upload-", substr(hex, 1, 8), "-", substr(hex, 9, 12), "-", substr(hex, 13, 16), "-", substr(hex, 17, 20), "-", substr(hex, 21, 32))
}
api_upload_id <- function(id) is.character(id) && length(id) == 1L && !is.na(id) &&
  grepl("^upload-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$", id)

# W4e second review: an upload is a preparation, so the person's rows are read again from Admin (ASTR2-E). ASTR11: a
# workspace outside the person's clients is not found (404), before lab_prepares (with its sentence) for one of its own
# clients whose members do not prepare.
api_dataset_upload_route <- function(req, res) tryCatch({
  caller <- api_admin_caller(api_admin_authorization(req), required = TRUE, fresh = TRUE)
  parts <- req$body
  part <- function(key) {
    found <- Filter(function(x) is.list(x) && identical(x$name, key), parts)
    if (length(found) > 1L) api_abort("api_bad_request", "Duplicate multipart field.")
    if (length(found)) found[[1L]] else NULL
  }
  text <- function(key) { p <- part(key); if (is.null(p)) NULL else rawToChar(p$value) }
  workspace <- text("workspace")
  if (!isTRUE(caller$staff)) {
    if (!is.null(workspace) && !workspace %in% vapply(caller$clients, api_client_workspace, character(1)))
      api_dataset_admin_fail(404L, "workspace_not_found")
    allowed <- caller$clients[vapply(caller$membersPrepare, isTRUE, logical(1))]
    if (!length(allowed)) api_dataset_lab_prepares()
    if (is.null(workspace)) {
      if (length(allowed) != 1L) api_upload_choice("workspace", "Client workspace", vapply(allowed, api_client_workspace, character(1)))
      workspace <- api_client_workspace(allowed[[1L]])
    }
    if (!workspace %in% vapply(allowed, api_client_workspace, character(1))) api_dataset_lab_prepares()
  }
  workspace <- api_storage_project(workspace %||% api_workspace())
  file <- part("file")
  if (is.null(file) || !is.raw(file$value)) api_abort("api_bad_request", "Expected multipart file field.")
  if (length(file$value) > team_sheet_max_bytes) api_abort("api_too_large", "Excel workbooks up to 50 MB can be loaded.")
  name <- basename(file$filename %||% "workbook.xlsx")
  if (!team_sheet_is_excel(name)) api_abort("api_bad_request", "Choose an Excel workbook.")
  choices <- tryCatch(api_json_text(text("choices") %||% "{}"),
    error = function(e) api_abort("api_bad_request", "choices must be a JSON object."))
  if (!is.list(choices) || (length(choices) && is.null(names(choices)))) api_abort("api_bad_request", "choices must be a JSON object.")
  # A workspace choice is returned alongside workbook choices for multi-client members.
  if (!is.null(choices$workspace)) api_abort("api_bad_request", "Send workspace as a multipart field.")
  path <- tempfile(fileext = paste0(".", tools::file_ext(name))); on.exit(unlink(path))
  writeBin(file$value, path)
  labels <- part("metadataFile"); metadata_file <- NULL
  if (!is.null(labels)) {
    if (!is.raw(labels$value)) api_abort("api_bad_request", "Expected sample labels file.")
    label_path <- tempfile(); on.exit(unlink(label_path), add = TRUE)
    if (length(labels$value) > 20 * 1024^2) api_abort("api_too_large", "The metadata file is missing or exceeds the 20 MB limit.")
    writeBin(labels$value, label_path)
    metadata_file <- list(path = label_path, name = basename(labels$filename %||% "labels.csv"))
  }
  prepared <- api_upload_read(path, name, choices, metadata_file); on.exit(unlink(prepared), add = TRUE)
  id <- api_upload_uuid()
  wb <- openxlsx::loadWorkbook(prepared)
  openxlsx::writeData(wb, "Provenance", data.frame(key = "upload_id", value = id), startRow = 3L, colNames = FALSE)
  openxlsx::saveWorkbook(wb, prepared, overwrite = TRUE)
  project <- api_storage_project(paste0(workspace, "-datasets"))
  # Keep the original workbook as well as the confirmed transport in the existing store.
  api_store()$save(project, path, paste0(id, "-source"))
  if (!is.null(metadata_file)) api_store()$save(project, metadata_file$path, paste0(id, "-labels"))
  record <- api_store()$save(project, prepared, id, lineage = workspace)
  # The shared index contains the transport, but resolution checks its recorded workspace
  # before returning bytes. Staff may open uploads from any workspace.
  api_store()$save(api_dataset_project(), prepared, id, lineage = workspace)
  list(adminDatasetId = record$name)
}, api_dataset_admin_error = function(e) { res$status <- e$status; api_dataset_admin_answer(e) },
 api_dataset_choices = function(e) { res$status <- 422L; e$payload })

# preparing (W4e review ASTR2): a person's open prepares the workbook, as for a released dataset (api_dataset_admin): a
# client member is refused it once the workspace's client no longer lets its members prepare (403 lab_prepares), after
# the 404 for a workbook outside the person's workspaces and before anything is read. The collab service is not a person.
api_upload_resolve <- function(id, path, authorization, service = NULL, cache = FALSE, preparing = TRUE) {
  # W4e second review (ASTR2-E): a person's preparation reads its rows again from Admin, not from the 60 s cache.
  caller <- if (is.null(service)) api_admin_caller(authorization, required = TRUE, fresh = isTRUE(preparing)) else service
  rows <- Filter(function(x) identical(x$name, id), api_store()$list(api_dataset_project()))
  if (!length(rows)) api_dataset_admin_fail(404L, "dataset_not_found")
  row <- rows[[1L]]
  if (!isTRUE(caller$staff) && !row$lineage %in% api_caller_workspaces(caller)) api_dataset_admin_fail(404L, "dataset_not_found")
  if (is.null(service) && isTRUE(preparing) && !isTRUE(caller$staff)) {
    prepares <- caller$clients[vapply(caller$membersPrepare, isTRUE, logical(1))]
    if (!row$lineage %in% vapply(prepares, api_client_workspace, character(1))) api_dataset_lab_prepares()
  }
  api_store()$load(api_storage_project(paste0(row$lineage, "-datasets")), row$id, path)
  client <- if (startsWith(row$lineage, "nexo-client-")) sub("^nexo-client-", "", row$lineage) else NULL
  list(adminDatasetId = id, orderCode = "Uploaded workbook", version = 1L,
    openedBy = list(userId = caller$userId %||% caller$actor, view = if (isTRUE(caller$staff)) "staff" else "client", clientId = client))
}

# GET /uploads/<id> (W4e second review, ASTR12): whether uploaded workbook `id` exists in the service identity's
# workspace, for the collaboration sidecar before it makes or names a project of it (frontends/nexo-collab/src/
# projects.mjs). The sidecar only; another workspace's upload, or none, is not found.
api_upload_answer <- function(id, service) {
  if (!isTRUE(service$service)) api_abort("api_forbidden_scope", "Upload records are for the collaboration sidecar.")
  rows <- if (api_upload_id(id)) Filter(function(x) identical(x$name, id), api_store()$list(api_dataset_project())) else list()
  if (!length(rows) || !identical(rows[[1L]]$lineage, service$workspaces)) api_dataset_admin_fail(404L, "dataset_not_found")
  list(uploadId = id, workspace = rows[[1L]]$lineage)
}
