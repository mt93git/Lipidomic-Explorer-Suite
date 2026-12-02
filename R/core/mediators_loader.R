# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/core/mediators_loader.R
# Multi-format workbook loader and dataset mode detector for bioactive lipid mediators

canonicalize_mediator_sample_id <- function(raw_id, group_prefix = NULL) {
  s <- trimws(as.character(raw_id))
  if (!is.null(group_prefix) && nzchar(trimws(group_prefix))) {
    grp <- trimws(group_prefix)
    # Pattern 1: "<Condition>: <RepID>" or "<Condition> <RepID>" (e.g., "Control: M17", "GroupA M1")
    if (grepl("^([A-Za-z][A-Za-z0-9]*):?\\s+([A-Za-z]\\d+)$", s)) {
      cond <- sub("^([A-Za-z][A-Za-z0-9]*):?\\s+([A-Za-z]\\d+)$", "\\1", s)
      rep_id <- sub("^([A-Za-z][A-Za-z0-9]*):?\\s+([A-Za-z]\\d+)$", "\\2", s)
      return(paste0(cond, "_", grp, "_", rep_id))
    }
    # Pattern 2: "<Condition> <RepID> <N> hour(s)/hr(s)" (e.g., "Treated M13 4 hour")
    if (grepl("^([A-Za-z]+)\\s+([A-Za-z]\\d+)\\s+(\\d+)\\s*h(?:our|r)?s?.*$", s, ignore.case = TRUE)) {
      cond <- sub("^([A-Za-z]+)\\s+([A-Za-z]\\d+)\\s+(\\d+)\\s*h(?:our|r)?s?.*$", "\\1", s, ignore.case = TRUE)
      rep_id <- sub("^([A-Za-z]+)\\s+([A-Za-z]\\d+)\\s+(\\d+)\\s*h(?:our|r)?s?.*$", "\\2", s, ignore.case = TRUE)
      hr <- sub("^([A-Za-z]+)\\s+([A-Za-z]\\d+)\\s+(\\d+)\\s*h(?:our|r)?s?.*$", "\\3", s, ignore.case = TRUE)
      return(paste0(cond, hr, "h_", grp, "_", rep_id))
    }
    # Pattern 3: "<N>hr <Condition>..." (e.g., "4hr Treated", "72hr Treated: M9")
    if (grepl("^(\\d+)\\s*h(?:our|r)?s?\\s+([A-Za-z]+).*$", s, ignore.case = TRUE)) {
      hr <- sub("^(\\d+)\\s*h(?:our|r)?s?\\s+([A-Za-z]+).*$", "\\1", s, ignore.case = TRUE)
      cond <- sub("^(\\d+)\\s*h(?:our|r)?s?\\s+([A-Za-z]+).*$", "\\2", s, ignore.case = TRUE)
      return(paste0(cond, hr, "h_", grp))
    }
    s_clean <- gsub("[^A-Za-z0-9]+", "_", s)
    s_clean <- gsub("^_+|_+$", "", s_clean)
    return(paste0(s_clean, "_", grp))
  }
  s <- gsub("^Na[^_]*ve_", "Baseline_", s, useBytes = TRUE)
  s <- gsub("^Naive_", "Baseline_", s)
  s <- gsub("^([A-Za-z]+)_?(\\d+)h(r)?_", "\\1\\2h_", s)
  s
}

load_mediator_spreadsheet_clean <- function(fp) {
  if (!file.exists(fp)) return(NULL)
  is_csv <- grepl("\\.csv$", fp, ignore.case = TRUE)
  all_sheets <- if (is_csv) "CSV" else tryCatch(readxl::excel_sheets(fp), error = function(e) character(0))
  if (length(all_sheets) == 0) return(NULL)

  sheet_dfs <- lapply(all_sheets, function(sht) {
    df_raw <- tryCatch({
      if (is_csv) {
        read.csv(fp, check.names = FALSE, stringsAsFactors = FALSE, na.strings = c("N/A", "NA", "", "None", "NULL"))
      } else {
        readxl::read_excel(fp, sheet = sht, col_names = TRUE, na = c("N/A", "NA", "", "None", "NULL"), .name_repair = "minimal")
      }
    }, error = function(e) NULL)
    if (is.null(df_raw) || nrow(df_raw) == 0 || ncol(df_raw) < 2) return(NULL)

    colnames(df_raw) <- trimws(colnames(df_raw))
    c2_name <- colnames(df_raw)[2]

    # Case A: Mediators are already in rows (Col 1 has mediator names) and Samples are in columns
    col1_vals <- trimws(as.character(df_raw[[1]]))
    col1_non_na <- col1_vals[!is.na(col1_vals) & nzchar(col1_vals)]
    if (length(col1_non_na) > 0 && sum(is_lipid_mediator_species(col1_non_na)) >= max(2, 0.4 * length(col1_non_na))) {
      out_df <- as.data.frame(df_raw, stringsAsFactors = FALSE, check.names = FALSE)
      colnames(out_df)[1] <- "Lipid_Name"
      out_df$Lipid_Name <- trimws(as.character(out_df$Lipid_Name))
      out_df <- out_df[!is.na(out_df$Lipid_Name) & nzchar(out_df$Lipid_Name), , drop = FALSE]
      for (j in 2:ncol(out_df)) {
        out_df[[j]] <- suppressWarnings(as.numeric(as.character(out_df[[j]])))
      }
      return(out_df)
    }

    # Case B: Hierarchical 2-column sample header (Col 1 = Group/Tissue, Col 2 = Sample)
    c2_is_sample <- (tolower(c2_name) %in% c("sample", "sample_name", "samplename", "condition", "group")) ||
                    (!is_lipid_mediator_species(c2_name) && sum(is_lipid_mediator_species(colnames(df_raw)[-c(1, 2)])) >= 3)

    if (c2_is_sample && ncol(df_raw) >= 3) {
      cur_grp <- "Group"
      sample_ids <- character(nrow(df_raw))
      keep_rows <- logical(nrow(df_raw))
      for (r_i in seq_len(nrow(df_raw))) {
        v1 <- df_raw[[1]][r_i]
        v2 <- df_raw[[2]][r_i]
        if (!is.na(v1) && nzchar(trimws(as.character(v1))) && tolower(trimws(as.character(v1))) != "none") {
          cur_grp <- trimws(as.character(v1))
        }
        if (!is.na(v2) && nzchar(trimws(as.character(v2))) && tolower(trimws(as.character(v2))) != "none") {
          keep_rows[r_i] <- TRUE
          sample_ids[r_i] <- canonicalize_mediator_sample_id(v2, group_prefix = cur_grp)
        }
      }
      df_sub <- df_raw[keep_rows, -c(1, 2), drop = FALSE]
      sample_ids <- make.unique(sample_ids[keep_rows], sep = "_rep")
      med_names <- trimws(colnames(df_sub))
      keep_med <- nzchar(med_names) & !grepl("^\\.+", med_names)
      df_sub <- df_sub[, keep_med, drop = FALSE]
      med_names <- med_names[keep_med]
      for (j in seq_len(ncol(df_sub))) {
        df_sub[[j]] <- suppressWarnings(as.numeric(as.character(df_sub[[j]])))
      }
      mat <- as.matrix(df_sub)
      rownames(mat) <- sample_ids
      colnames(mat) <- med_names
      t_df <- as.data.frame(t(mat), stringsAsFactors = FALSE, check.names = FALSE)
      t_df$Lipid_Name <- rownames(t_df)
      rownames(t_df) <- NULL
      t_df <- t_df[, c("Lipid_Name", setdiff(names(t_df), "Lipid_Name")), drop = FALSE]
      return(t_df)
    }

    # Case C: Standard 1-column Sample_Name in rows, Mediators in columns
    df_raw <- df_raw[!is.na(df_raw[[1]]) & nzchar(trimws(as.character(df_raw[[1]]))), , drop = FALSE]
    if (nrow(df_raw) == 0) return(NULL)
    raw_samps <- sapply(df_raw[[1]], canonicalize_mediator_sample_id)
    if (length(all_sheets) > 1 && !sht %in% c("Sheet1", "CSV")) {
      raw_samps <- paste0(raw_samps, "_", gsub("\\s+", "", sht))
    }
    sample_ids <- make.unique(raw_samps, sep = "_rep")
    df_sub <- df_raw[, -1, drop = FALSE]
    med_names <- trimws(colnames(df_sub))
    keep_med <- nzchar(med_names) & !grepl("^\\.+", med_names)
    df_sub <- df_sub[, keep_med, drop = FALSE]
    med_names <- med_names[keep_med]
    for (j in seq_len(ncol(df_sub))) {
      df_sub[[j]] <- suppressWarnings(as.numeric(as.character(df_sub[[j]])))
    }
    mat <- as.matrix(df_sub)
    rownames(mat) <- sample_ids
    colnames(mat) <- med_names
    t_df <- as.data.frame(t(mat), stringsAsFactors = FALSE, check.names = FALSE)
    t_df$Lipid_Name <- rownames(t_df)
    rownames(t_df) <- NULL
    t_df <- t_df[, c("Lipid_Name", setdiff(names(t_df), "Lipid_Name")), drop = FALSE]
    t_df
  })

  sheet_dfs <- sheet_dfs[!sapply(sheet_dfs, is.null)]
  if (length(sheet_dfs) == 0) return(NULL)
  purrr::reduce(sheet_dfs, function(x, y) dplyr::full_join(x, y, by = "Lipid_Name"))
}

align_multi_file_sample_columns <- function(parsed_data_list) {
  if (length(parsed_data_list) <= 1) return(parsed_data_list)

  extract_cond_group_key <- function(col_vec) {
    sapply(col_vec, function(nm) {
      parts <- strsplit(nm, "_")[[1]]
      if (length(parts) >= 2) paste0(tolower(parts[1]), "_", tolower(parts[2])) else tolower(nm)
    })
  }

  ref_cols <- setdiff(names(parsed_data_list[[1]]), "Lipid_Name")
  ref_keys <- extract_cond_group_key(ref_cols)

  for (idx in 2:length(parsed_data_list)) {
    df_i <- parsed_data_list[[idx]]
    cols_i <- setdiff(names(df_i), "Lipid_Name")
    if (length(cols_i) == length(ref_cols) && !all(cols_i == ref_cols)) {
      keys_i <- extract_cond_group_key(cols_i)
      if (identical(unname(keys_i), unname(ref_keys))) {
        names(df_i)[match(cols_i, names(df_i))] <- ref_cols
        parsed_data_list[[idx]] <- df_i
      }
    }
  }
  parsed_data_list
}

merge_multi_file_lipid_tables <- function(parsed_data_list) {
  if (length(parsed_data_list) == 0) return(NULL)
  parsed_data_list <- align_multi_file_sample_columns(parsed_data_list)
  if (length(parsed_data_list) == 1) return(parsed_data_list[[1]])
  safe_mean_no_nan <- function(v) {
    v <- v[!is.na(v) & !is.nan(v)]
    if (length(v) == 0) return(NA_real_)
    mean(v)
  }
  purrr::reduce(parsed_data_list, function(x, y) {
    sx <- setdiff(names(x), "Lipid_Name")
    sy <- setdiff(names(y), "Lipid_Name")
    if (length(intersect(sx, sy)) > 0) {
      comb <- dplyr::bind_rows(x, y)
      if (any(duplicated(comb$Lipid_Name))) {
        comb <- comb %>%
          dplyr::group_by(Lipid_Name) %>%
          dplyr::summarise(dplyr::across(where(is.numeric), safe_mean_no_nan), .groups = "drop")
      }
      comb
    } else {
      dplyr::full_join(x, y, by = "Lipid_Name")
    }
  })
}

impute_lod_fallback_remaining_na <- function(mat_imp, mat_log, seed = 42L) {
  if (is.null(mat_imp) || !is.matrix(mat_imp)) return(mat_imp)
  bad_mask <- is.na(mat_imp) | !is.finite(mat_imp)
  if (!any(bad_mask)) return(mat_imp)

  n_rows <- nrow(mat_imp)
  finite_global <- mat_log[is.finite(mat_log)]
  global_min_log <- if (length(finite_global) > 0) min(finite_global) else 0

  for (i in seq_len(n_rows)) {
    row_bad <- which(is.na(mat_imp[i, ]) | !is.finite(mat_imp[i, ]))
    if (length(row_bad) > 0) {
      row_finite <- mat_log[i, is.finite(mat_log[i, ])]
      base_min_log <- if (length(row_finite) > 0) min(row_finite) else global_min_log
      lod_log <- base_min_log - log2(5)
      jitter_vec <- if (length(row_bad) > 1L) seq(-0.02, 0.02, length.out = length(row_bad)) else 0
      mat_imp[i, row_bad] <- lod_log + jitter_vec
    }
  }
  mat_imp
}

detect_dataset_analysis_mode <- function(lipid_names) {
  if (is.null(lipid_names) || length(lipid_names) == 0) return("Global Lipidomics")
  med_flags <- is_lipid_mediator_species(lipid_names)
  n_med <- sum(med_flags, na.rm = TRUE)
  n_tot <- length(lipid_names)
  if (n_med == 0) return("Global Lipidomics")
  if (n_med / n_tot >= 0.60) return("Lipid Mediators")
  "Combined Atlas"
}

get_available_preset_datasets <- function(demo_dir = "demo_data") {
  presets <- list()

  # 1. Optional local unpublished preset manifest (gitignored)
  manifest_path <- file.path(demo_dir, "local_presets.json")
  if (file.exists(manifest_path) && requireNamespace("jsonlite", quietly = TRUE)) {
    raw_list <- tryCatch(jsonlite::fromJSON(manifest_path, simplifyVector = FALSE), error = function(e) NULL)
    if (is.list(raw_list)) {
      for (item in raw_list) {
        if (!is.null(item$id) && !is.null(item$label) && !is.null(item$files)) {
          f_vec <- as.character(unlist(item$files))
          if (length(f_vec) > 0 && all(file.exists(f_vec))) {
            presets[[item$id]] <- list(
              id = as.character(item$id),
              label = as.character(item$label),
              short_label = as.character(item$short_label %||% item$label),
              files = normalizePath(f_vec, mustWork = FALSE),
              style = as.character(item$style %||% "primary")
            )
          }
        }
      }
    }
  }

  # 2. Public synthetic demo datasets shipped in repository
  f_glob <- file.path(demo_dir, "demo_global_lipidomics.xlsx")
  f_med  <- file.path(demo_dir, "demo_lipid_mediators.xlsx")
  f_long <- file.path(demo_dir, "demo_longitudinal_complex.xlsx")

  if (file.exists(f_glob) && file.exists(f_med)) {
    presets[["demo_combined"]] <- list(
      id = "demo_combined",
      label = "Demo Combined Lipidome (Global + Lipid Mediators)",
      short_label = "Demo Combined (Global + Mediators)",
      files = normalizePath(c(f_glob, f_med), mustWork = FALSE),
      style = "primary"
    )
  }
  if (file.exists(f_glob)) {
    presets[["demo_global"]] <- list(
      id = "demo_global",
      label = "Demo Global Lipidomics (Synthetic Cohort)",
      short_label = "Demo Global Lipidomics",
      files = normalizePath(f_glob, mustWork = FALSE),
      style = "primary"
    )
  }
  if (file.exists(f_med)) {
    presets[["demo_mediators"]] <- list(
      id = "demo_mediators",
      label = "Demo Bioactive Lipid Mediators (SPM & Eicosanoid Panel)",
      short_label = "Demo Lipid Mediators",
      files = normalizePath(f_med, mustWork = FALSE),
      style = "teal"
    )
  }
  if (file.exists(f_long)) {
    presets[["demo_longitudinal"]] <- list(
      id = "demo_longitudinal",
      label = "Demo Longitudinal Lipidomics (Multi-Timepoint Cohort)",
      short_label = "Demo Longitudinal Cohort",
      files = normalizePath(f_long, mustWork = FALSE),
      style = "indigo"
    )
  }

  presets
}

attach_mediators_acl <- function(shared_data, session = shiny::getDefaultReactiveDomain()) {
  mode_override <- shiny::reactiveVal(NULL)

  detected_mode <- shiny::reactive({
    ov <- mode_override()
    if (!is.null(ov) && nzchar(ov)) return(ov)
    rd <- tryCatch(shared_data$rawData(), error = function(e) NULL)
    if (!is.null(rd) && !is.null(rd$data) && "Lipid_Name" %in% names(rd$data)) {
      return(detect_dataset_analysis_mode(rd$data$Lipid_Name))
    }
    "Global Lipidomics"
  })

  shared_data$analysisMode <- detected_mode
  shared_data$analysisModeOverride <- function(new_mode = NULL) {
    mode_override(new_mode)
  }
  shared_data$mediator_ratios <- shiny::reactive({
    dp <- tryCatch(shared_data$data_processed(), error = function(e) NULL)
    if (is.null(dp)) return(NULL)
    compute_mediator_ratios(dp)
  })
  shared_data$mediator_color_map <- get_mediator_color_map
  shared_data
}
