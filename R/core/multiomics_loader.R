# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/core/multiomics_loader.R
# Bulk RNA-seq count matrix loader, normalization, and sample alignment

ensure_bidirectional_metadata_columns <- function(meta) {
  if (is.null(meta) || !is.data.frame(meta) || nrow(meta) == 0) return(meta)

  if (!"SampleID" %in% colnames(meta) && "Sample_ID" %in% colnames(meta)) {
    meta$SampleID <- as.character(meta$Sample_ID)
  }
  if (!"Sample_ID" %in% colnames(meta) && "SampleID" %in% colnames(meta)) {
    meta$Sample_ID <- as.character(meta$SampleID)
  }
  if (!"SampleID" %in% colnames(meta)) {
    if ("FullName" %in% colnames(meta)) {
      meta$SampleID <- as.character(meta$FullName)
      meta$Sample_ID <- as.character(meta$FullName)
    } else {
      meta$SampleID <- rownames(meta)
      meta$Sample_ID <- rownames(meta)
    }
  }

  if ("Group1" %in% colnames(meta) && !"Condition" %in% colnames(meta)) {
    meta$Condition <- as.character(meta$Group1)
  } else if ("Condition" %in% colnames(meta) && !"Group1" %in% colnames(meta)) {
    meta$Group1 <- as.character(meta$Condition)
  }

  if ("Group2" %in% colnames(meta) && !"Population" %in% colnames(meta)) {
    meta$Population <- as.character(meta$Group2)
  } else if ("Population" %in% colnames(meta) && !"Group2" %in% colnames(meta)) {
    meta$Group2 <- as.character(meta$Population)
  }

  if (!"Group1" %in% colnames(meta)) {
    meta$Group1 <- "All"
    meta$Condition <- "All"
  }
  if (!"Group2" %in% colnames(meta)) {
    meta$Group2 <- "All"
    meta$Population <- "All"
  }
  if (!"Timepoint" %in% colnames(meta)) {
    meta$Timepoint <- if ("TimePoint" %in% colnames(meta)) as.character(meta$TimePoint) else "All"
  }

  return(meta)
}

ensure_bidirectional_de_settings <- function(cfg) {
  if (is.null(cfg) || !is.list(cfg)) cfg <- list()
  if (is.null(cfg$orient_condition) && !is.null(cfg$orient_group1)) {
    cfg$orient_condition <- cfg$orient_group1
  }
  if (is.null(cfg$orient_group1) && !is.null(cfg$orient_condition)) {
    cfg$orient_group1 <- cfg$orient_condition
  }
  if (is.null(cfg$orient_population) && !is.null(cfg$orient_group2)) {
    cfg$orient_population <- cfg$orient_group2
  }
  if (is.null(cfg$orient_group2) && !is.null(cfg$orient_population)) {
    cfg$orient_group2 <- cfg$orient_population
  }
  if (is.null(cfg$de_method) && !is.null(cfg$method)) {
    cfg$de_method <- cfg$method
  }
  if (is.null(cfg$method) && !is.null(cfg$de_method)) {
    cfg$method <- cfg$de_method
  }
  return(cfg)
}

load_ensembl_to_symbol_map <- function(ensembl_map_path = NULL) {
  env_path <- Sys.getenv("LIPIDOMIC_ENSEMBL_MAP_JSON", unset = "")
  candidates <- c(
    ensembl_map_path,
    if (nzchar(env_path)) env_path else character(0),
    file.path("data", "ensembl_to_symbol.json")
  )
  candidates <- candidates[!is.na(candidates) & nzchar(candidates)]
  valid <- candidates[file.exists(candidates)]
  if (length(valid) > 0 && requireNamespace("jsonlite", quietly = TRUE)) {
    tryCatch({
      return(jsonlite::fromJSON(valid[1]))
    }, error = function(e) NULL)
  }
  return(NULL)
}

resolve_multiomics_preset_config <- function(demo_dir = file.path("data", "multiomics_demo_data")) {
  manifest_path <- file.path(demo_dir, "local_multiomics_manifest.json")
  if (file.exists(manifest_path) && requireNamespace("jsonlite", quietly = TRUE)) {
    cfg <- tryCatch(jsonlite::fromJSON(manifest_path, simplifyVector = TRUE), error = function(e) NULL)
    if (is.list(cfg)) {
      mat_fp <- if (!is.null(cfg$matrix_file) && nzchar(cfg$matrix_file)) file.path(demo_dir, cfg$matrix_file) else ""
      de_fp  <- if (!is.null(cfg$de_file) && nzchar(cfg$de_file)) file.path(demo_dir, cfg$de_file) else ""
      if (file.exists(mat_fp) || file.exists(de_fp)) {
        return(list(
          button_label = as.character(cfg$button_label %||% "Load Preset Bulk RNA-seq"),
          matrix_file  = if (file.exists(mat_fp)) basename(mat_fp) else NULL,
          matrix_path  = if (file.exists(mat_fp)) mat_fp else NULL,
          matrix_label = as.character(cfg$matrix_label %||% basename(mat_fp)),
          de_file      = if (file.exists(de_fp)) basename(de_fp) else NULL,
          de_path      = if (file.exists(de_fp)) de_fp else NULL,
          de_label     = as.character(cfg$de_label %||% basename(de_fp)),
          auto_load    = isTRUE(cfg$auto_load)
        ))
      }
    }
  }

  pub_counts <- file.path(demo_dir, "demo_bulk_rnaseq_counts.csv")
  pub_de     <- file.path(demo_dir, "demo_bulk_rnaseq_de.csv")
  list(
    button_label = "Load Demo Bulk RNA-seq",
    matrix_file  = if (file.exists(pub_counts)) basename(pub_counts) else NULL,
    matrix_path  = if (file.exists(pub_counts)) pub_counts else NULL,
    matrix_label = "Demo Bulk RNA-seq Counts",
    de_file      = if (file.exists(pub_de)) basename(pub_de) else NULL,
    de_path      = if (file.exists(pub_de)) pub_de else NULL,
    de_label     = "Demo Bulk RNA-seq DE",
    auto_load    = FALSE
  )
}

load_transcriptomics_file_clean <- function(fp, filename = basename(fp), ensembl_map = NULL) {
  if (is.null(fp) || !file.exists(fp)) {
    stop(sprintf("Transcriptomics file does not exist: %s", as.character(fp)))
  }
  ext <- tolower(tools::file_ext(filename))
  df <- NULL

  if (ext == "rds") {
    obj <- readRDS(fp)
    if (is.matrix(obj) || is.data.frame(obj)) {
      df <- as.data.frame(obj, stringsAsFactors = FALSE, check.names = FALSE)
      if (!any(tolower(colnames(df)) %in% c("gene", "gene_symbol", "symbol", "gene_id", "id"))) {
        df <- cbind(gene_symbol = rownames(df), df, stringsAsFactors = FALSE)
      }
    } else {
      stop("RDS object must be a matrix or data.frame.")
    }
  } else if (ext %in% c("xls", "xlsx")) {
    if (!requireNamespace("readxl", quietly = TRUE)) stop("Package 'readxl' is required for Excel files.")
    df <- as.data.frame(readxl::read_excel(fp), stringsAsFactors = FALSE, check.names = FALSE)
  } else {
    first_line <- readLines(fp, n = 1, warn = FALSE)
    sep <- if (grepl("\t", first_line)) "\t" else if (grepl(";", first_line) && !grepl(",", first_line)) ";" else ","
    df <- utils::read.table(
      fp, header = TRUE, sep = sep, quote = "\"'",
      stringsAsFactors = FALSE, check.names = FALSE, fill = TRUE, comment.char = ""
    )
  }

  if (is.null(df) || nrow(df) == 0) {
    stop("Loaded transcriptomics file is empty.")
  }

  cols_low <- tolower(colnames(df))
  gene_col_idx <- which(cols_low %in% c("gene_symbol", "symbol", "gene", "gene_name", "external_gene_name", "hgnc_symbol", "mgi_symbol", "gene_id", "ensembl_gene_id", "id"))[1]
  if (is.na(gene_col_idx)) gene_col_idx <- 1L

  raw_genes <- trimws(as.character(df[[gene_col_idx]]))
  clean_ids <- sub("\\.[0-9]+$", "", raw_genes)
  if (mean(grepl("^ENS(MUS)?G[0-9]+", clean_ids), na.rm = TRUE) > 0.3) {
    if (is.null(ensembl_map)) ensembl_map <- load_ensembl_to_symbol_map()
    if (!is.null(ensembl_map)) {
      map_vec <- unlist(ensembl_map, use.names = TRUE)
      map_no_ver <- stats::setNames(unname(map_vec), sub("\\.[0-9]+$", "", names(map_vec)))
      hit_exact <- unname(map_vec[raw_genes])
      hit_clean <- unname(map_no_ver[clean_ids])
      mapped <- ifelse(!is.na(hit_exact) & nzchar(hit_exact), hit_exact,
                       ifelse(!is.na(hit_clean) & nzchar(hit_clean), hit_clean, clean_ids))
      raw_genes <- mapped
    } else {
      raw_genes <- clean_ids
    }
  }
  df$gene_symbol <- raw_genes

  has_lfc <- any(cols_low %in% c("log2foldchange", "logfc", "log2fc", "lfc", "avg_log2fc"))
  has_pval <- any(cols_low %in% c("padj", "fdr", "adj.p.val", "qvalue", "pvalue", "p_value", "p.value", "p_val"))
  file_type <- if (has_lfc && has_pval) "de_table" else "matrix"

  if (file_type == "de_table") {
    lfc_idx <- which(cols_low %in% c("log2foldchange", "logfc", "log2fc", "lfc", "avg_log2fc"))[1]
    padj_idx <- which(cols_low %in% c("padj", "fdr", "adj.p.val", "qvalue", "p_val_adj"))[1]
    pval_idx <- which(cols_low %in% c("pvalue", "p_value", "p.value", "p_val", "pval"))[1]
    bm_idx <- which(cols_low %in% c("basemean", "aveexpr", "logcpm", "mean"))[1]
    ct_idx <- which(cols_low %in% c("celltype", "cell_type", "cluster", "subpopulation"))[1]

    df$log2FoldChange <- suppressWarnings(as.numeric(df[[lfc_idx]]))
    if (!is.na(pval_idx)) {
      df$pvalue <- suppressWarnings(as.numeric(df[[pval_idx]]))
    } else if (!is.na(padj_idx)) {
      df$pvalue <- suppressWarnings(as.numeric(df[[padj_idx]]))
    } else {
      df$pvalue <- 1.0
    }
    if (!is.na(padj_idx)) {
      df$padj <- suppressWarnings(as.numeric(df[[padj_idx]]))
    } else {
      df$padj <- stats::p.adjust(df$pvalue, method = "BH")
    }
    df$baseMean <- if (!is.na(bm_idx)) suppressWarnings(as.numeric(df[[bm_idx]])) else 100.0
    df$Gene <- df$gene_symbol
    df$Log2FC <- df$log2FoldChange
    df$P_Value <- df$pvalue
    df$P.Value <- df$pvalue
    df$FDR <- df$padj
    df$CellType <- if (!is.na(ct_idx)) as.character(df[[ct_idx]]) else "All"
    df <- df[!is.na(df$gene_symbol) & nzchar(df$gene_symbol) & !is.na(df$log2FoldChange), , drop = FALSE]
  }

  return(list(data = df, type = file_type, filename = filename))
}

prepare_expression_matrix <- function(df, norm_method = "Auto (Smart Detect)") {
  if (is.null(df) || nrow(df) == 0) return(NULL)
  if (is.matrix(df)) return(df)

  meta_cols <- c(
    "", "x", "v1", "row.names",
    "gene_symbol", "symbol", "gene", "gene_name", "external_gene_name", "hgnc_symbol", "mgi_symbol",
    "gene_id", "ensembl_gene_id", "id", "description", "biotype", "chr", "start", "end",
    "log2foldchange", "logfc", "log2fc", "lfc", "basemean", "aveexpr", "lfcse", "stat",
    "pvalue", "p_value", "p.value", "padj", "fdr", "adj.p.val", "qvalue", "celltype", "cell_type"
  )
  keep_cols <- colnames(df)[!(tolower(colnames(df)) %in% meta_cols)]
  if (length(keep_cols) == 0) return(NULL)

  num_list <- lapply(keep_cols, function(col) suppressWarnings(as.numeric(df[[col]])))
  names(num_list) <- trimws(keep_cols)
  valid_num <- vapply(num_list, function(x) sum(!is.na(x)) >= max(1L, floor(0.5 * length(x))), logical(1))
  num_list <- num_list[valid_num]
  if (length(num_list) == 0) return(NULL)

  mat <- do.call(cbind, num_list)
  genes <- if ("gene_symbol" %in% colnames(df)) trimws(as.character(df$gene_symbol)) else rownames(df)
  valid_rows <- !is.na(genes) & nzchar(genes) & (rowSums(!is.na(mat)) > 0)
  mat <- mat[valid_rows, , drop = FALSE]
  genes <- genes[valid_rows]
  mat[is.na(mat)] <- 0

  if (any(duplicated(genes))) {
    rmean <- rowMeans(mat, na.rm = TRUE)
    ord <- order(rmean, decreasing = TRUE)
    mat <- mat[ord, , drop = FALSE]
    genes <- genes[ord]
    keep_u <- !duplicated(genes)
    mat <- mat[keep_u, , drop = FALSE]
    genes <- genes[keep_u]
  }
  rownames(mat) <- genes

  max_val <- max(mat, na.rm = TRUE)
  min_val <- min(mat, na.rm = TRUE)
  col_sums <- colSums(mat, na.rm = TRUE)

  if (identical(norm_method, "Auto (Smart Detect)")) {
    if (max_val > 50 && min_val >= 0) {
      is_counts <- (max(col_sums) / max(1, min(col_sums)) > 1.8) || mean(abs(mat - round(mat)) < 1e-4) > 0.8
      if (is_counts) {
        lib_sizes <- pmax(col_sums, 1)
        cpm <- sweep(mat, 2, lib_sizes, "/") * 1e6
        mat <- log2(cpm + 1)
      } else {
        mat <- log2(mat + 1)
      }
    }
  } else if (grepl("CPM", norm_method, ignore.case = TRUE)) {
    lib_sizes <- pmax(col_sums, 1)
    cpm <- sweep(mat, 2, lib_sizes, "/") * 1e6
    mat <- log2(cpm + 1)
  } else if (grepl("Log2\\(x \\+ 1\\)", norm_method, ignore.case = TRUE)) {
    mat <- log2(pmax(mat, 0) + 1)
  }

  return(mat)
}

compute_bulk_rnaseq_welch_de <- function(expr_mat, ctrl_samples, trt_samples) {
  if (is.null(expr_mat) || nrow(expr_mat) == 0) return(NULL)
  ctrl_s <- intersect(ctrl_samples, colnames(expr_mat))
  trt_s  <- intersect(trt_samples, colnames(expr_mat))
  if (length(ctrl_s) < 2 || length(trt_s) < 2) {
    if (ncol(expr_mat) >= 4 && (length(ctrl_s) == 0 || length(trt_s) == 0)) {
      half <- floor(ncol(expr_mat) / 2)
      ctrl_s <- colnames(expr_mat)[seq_len(half)]
      trt_s  <- colnames(expr_mat)[seq(half + 1, ncol(expr_mat))]
    } else {
      return(NULL)
    }
  }

  m_ctrl <- expr_mat[, ctrl_s, drop = FALSE]
  m_trt  <- expr_mat[, trt_s, drop = FALSE]

  n_ctrl <- rowSums(is.finite(m_ctrl))
  n_trt  <- rowSums(is.finite(m_trt))

  mean_ctrl <- rowMeans(m_ctrl, na.rm = TRUE)
  mean_trt  <- rowMeans(m_trt, na.rm = TRUE)
  lfc <- mean_trt - mean_ctrl
  base_mean <- 2^rowMeans(expr_mat[, c(ctrl_s, trt_s), drop = FALSE], na.rm = TRUE)

  var_ctrl <- ifelse(n_ctrl > 1, rowSums((m_ctrl - mean_ctrl)^2, na.rm = TRUE) / pmax(n_ctrl - 1, 1), 0)
  var_trt  <- ifelse(n_trt > 1,  rowSums((m_trt - mean_trt)^2, na.rm = TRUE) / pmax(n_trt - 1, 1), 0)

  se2_ctrl <- var_ctrl / pmax(n_ctrl, 1)
  se2_trt  <- var_trt / pmax(n_trt, 1)
  se <- sqrt(se2_ctrl + se2_trt)

  valid_se <- is.finite(se) & (se > 1e-9) & (n_ctrl >= 2) & (n_trt >= 2)
  se_safe <- ifelse(valid_se, se, 1.0)
  t_stat <- lfc / se_safe

  df_num <- (se2_trt + se2_ctrl)^2
  df_den <- (se2_trt^2 / pmax(n_trt - 1, 1)) + (se2_ctrl^2 / pmax(n_ctrl - 1, 1))
  df_ws <- ifelse(valid_se & (df_den > 0), pmax(df_num / pmax(df_den, 1e-18), 1), 1)

  pvals <- ifelse(valid_se, 2 * stats::pt(-abs(t_stat), df = df_ws), 1.0)
  pvals[!is.finite(pvals)] <- 1.0
  padj <- stats::p.adjust(pvals, method = "BH")

  res <- data.frame(
    Gene           = rownames(expr_mat),
    gene_symbol    = rownames(expr_mat),
    Log2FC         = as.numeric(lfc),
    log2FoldChange = as.numeric(lfc),
    P_Value        = as.numeric(pvals),
    P.Value        = as.numeric(pvals),
    pvalue         = as.numeric(pvals),
    FDR            = as.numeric(padj),
    padj           = as.numeric(padj),
    baseMean       = as.numeric(base_mean),
    CellType       = "Bulk",
    stringsAsFactors = FALSE
  )
  rownames(res) <- res$gene_symbol
  return(res)
}

compute_fast_cor_and_p <- function(X, Y, method = "pearson") {
  if (is.null(X) || is.null(Y) || nrow(X) == 0 || nrow(Y) == 0) return(NULL)
  X_mat <- as.matrix(X)
  Y_mat <- as.matrix(Y)
  storage.mode(X_mat) <- "double"
  storage.mode(Y_mat) <- "double"

  r_mat <- suppressWarnings(stats::cor(t(X_mat), t(Y_mat), method = method, use = "pairwise.complete.obs"))
  if (!is.matrix(r_mat)) {
    r_mat <- matrix(r_mat, nrow = nrow(X_mat), ncol = nrow(Y_mat), dimnames = list(rownames(X_mat), rownames(Y_mat)))
  }

  fin_x <- is.finite(X_mat) * 1.0
  fin_y <- is.finite(Y_mat) * 1.0
  n_mat <- tcrossprod(fin_x, fin_y)

  valid <- is.finite(r_mat) & (n_mat >= 3)
  df_mat <- pmax(n_mat - 2, 1)
  r_clamped <- pmin(pmax(r_mat, -0.99999999), 0.99999999)
  t_mat <- r_clamped * sqrt(df_mat / pmax(1 - r_clamped^2, 1e-15))
  p_mat <- 2 * stats::pt(-abs(t_mat), df = df_mat)
  p_mat[abs(r_mat) >= 0.99999999 & valid] <- 0.0
  r_mat[!valid] <- NA_real_
  p_mat[!valid] <- NA_real_

  list(r = r_mat, p = p_mat, n = n_mat)
}

align_rna_matrix_columns_to_lipid_samples <- function(mat, lipid_meta) {
  if (is.null(mat) || !is.matrix(mat) || ncol(mat) == 0) return(mat)
  if (is.null(lipid_meta) || !is.data.frame(lipid_meta) || nrow(lipid_meta) == 0) return(mat)

  lip_samples <- if ("FullName" %in% colnames(lipid_meta)) {
    as.character(lipid_meta$FullName)
  } else if ("SampleID" %in% colnames(lipid_meta)) {
    as.character(lipid_meta$SampleID)
  } else {
    rownames(lipid_meta)
  }
  lip_samples <- lip_samples[!is.na(lip_samples) & nzchar(lip_samples)]
  if (length(lip_samples) == 0) return(mat)

  rna_cols <- colnames(mat)
  if (length(intersect(rna_cols, lip_samples)) >= 3) {
    return(mat)
  }

  # 1. Dynamic Group2 / Population metadata token alignment
  raw_pops <- if ("Group2" %in% colnames(lipid_meta)) {
    as.character(lipid_meta$Group2)
  } else if ("Population" %in% colnames(lipid_meta)) {
    as.character(lipid_meta$Population)
  } else {
    character(0)
  }
  pop_tokens <- unique(trimws(raw_pops[!is.na(raw_pops)]))
  pop_tokens <- pop_tokens[nzchar(pop_tokens) & !(pop_tokens %in% c("-", "All", "Unspecified"))]

  if (length(pop_tokens) >= 2) {
    mapped_cols <- rna_cols
    pop_hits <- 0L
    for (tok in sort(pop_tokens)) {
      r_idx <- which(grepl(tok, rna_cols, ignore.case = TRUE))
      l_samps <- lip_samples[grepl(tok, lip_samples, ignore.case = TRUE)]
      n_pair <- min(length(r_idx), length(l_samps))
      if (n_pair > 0) {
        mapped_cols[r_idx[seq_len(n_pair)]] <- l_samps[seq_len(n_pair)]
        pop_hits <- pop_hits + n_pair
      }
    }
    if (pop_hits >= 4 && length(intersect(mapped_cols, lip_samples)) >= 4) {
      colnames(mat) <- mapped_cols
      return(mat)
    }
  }

  # 2. Positional cohort alignment fallback
  n_pair <- min(ncol(mat), length(lip_samples))
  if (n_pair >= 3) {
    colnames(mat)[seq_len(n_pair)] <- lip_samples[seq_len(n_pair)]
  }
  return(mat)
}

build_automatic_multiomics_cohort_map <- function(rna_samples, lipid_meta) {
  if (is.null(rna_samples) || length(rna_samples) == 0) return(NULL)
  lipid_meta <- ensure_bidirectional_metadata_columns(lipid_meta)

  normalize_tok <- function(x) tolower(gsub("[^a-zA-Z0-9]", "", x))
  rna_norm <- normalize_tok(rna_samples)

  if (!is.null(lipid_meta) && nrow(lipid_meta) > 0) {
    lip_ids <- as.character(lipid_meta$SampleID)
    lip_norm <- normalize_tok(lip_ids)

    matched_cond <- character(length(rna_samples))
    matched_pop  <- character(length(rna_samples))
    matched_lip  <- character(length(rna_samples))

    for (i in seq_along(rna_samples)) {
      idx <- which(lip_norm == rna_norm[i])[1]
      if (!is.na(idx)) {
        matched_cond[i] <- as.character(lipid_meta$Condition[idx])
        matched_pop[i]  <- as.character(lipid_meta$Population[idx])
        matched_lip[i]  <- lip_ids[idx]
      } else {
        conds <- unique(as.character(lipid_meta$Condition))
        pops  <- unique(as.character(lipid_meta$Population))
        c_hit <- conds[vapply(conds, function(c) nzchar(normalize_tok(c)) && grepl(normalize_tok(c), rna_norm[i], fixed = TRUE), logical(1))][1]
        p_hit <- pops[vapply(pops, function(p) nzchar(normalize_tok(p)) && grepl(normalize_tok(p), rna_norm[i], fixed = TRUE), logical(1))][1]
        matched_cond[i] <- if (!is.na(c_hit)) c_hit else conds[1]
        matched_pop[i]  <- if (!is.na(p_hit)) p_hit else pops[1]
        matched_lip[i]  <- NA_character_
      }
    }

    return(data.frame(
      RNA_Sample   = rna_samples,
      Condition    = matched_cond,
      Population   = matched_pop,
      Group1       = matched_cond,
      Group2       = matched_pop,
      Lipid_Sample = matched_lip,
      stringsAsFactors = FALSE
    ))
  }

  cond_guess <- ifelse(grepl("ctrl|control|veh|wt|base|0h|healthy", rna_samples, ignore.case = TRUE), "Control", "Treated")
  return(data.frame(
    RNA_Sample   = rna_samples,
    Condition    = cond_guess,
    Population   = "All",
    Group1       = cond_guess,
    Group2       = "All",
    Lipid_Sample = rna_samples,
    stringsAsFactors = FALSE
  ))
}

multiomics_acl_ui <- function(id) {
  ns <- shiny::NS(id)
  cfg <- resolve_multiomics_preset_config()
  default_placeholder <- if (!is.null(cfg$matrix_file) && nzchar(cfg$matrix_file)) {
    paste0(cfg$matrix_file, " (Pre-loaded)")
  } else {
    "No file selected"
  }
  drawer_id <- ns("rna_upload_drawer")
  shiny::tagList(
    shiny::div(
      class = "multiomics-compact-ribbon",
      style = "background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 6px 12px; margin-bottom: 10px;",
      shiny::div(
        style = "display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; min-height: 30px;",
        shiny::div(
          style = "flex: 1 1 auto; min-width: 260px;",
          shiny::uiOutput(ns("multiomics_status_banner"))
        ),
        shiny::div(
          style = "display: flex; align-items: center; flex-wrap: wrap; gap: 6px;",
          shiny::actionButton(
            ns("load_demo_multiomics"),
            label = "Load Demo Bulk RNA-seq",
            icon = shiny::icon("file-csv"),
            class = "btn-info btn-sm",
            style = "padding: 2px 8px; font-size: 11px; font-weight: 600;",
            title = "Load paired Bulk RNA-seq counts matrix"
          ),
          shiny::actionButton(
            ns("load_demo_sc_de"),
            label = "Load Demo DE Table",
            icon = shiny::icon("table"),
            class = "btn-secondary btn-sm",
            style = "padding: 2px 8px; font-size: 11px; font-weight: 600;",
            title = "Load precomputed differential expression table"
          ),
          shiny::actionButton(
            ns("clear_multiomics"),
            label = "Clear",
            icon = shiny::icon("trash"),
            class = "btn-default btn-sm",
            style = "padding: 2px 8px; font-size: 11px;"
          ),
          shiny::tags$button(
            type = "button",
            class = "btn btn-outline-secondary btn-sm",
            style = "padding: 2px 9px; font-size: 11px; font-weight: 600; border-color: #94a3b8; color: #334155; background: #ffffff;",
            `data-bs-toggle` = "collapse",
            `data-bs-target` = paste0("#", drawer_id),
            `aria-expanded` = "false",
            shiny::icon("sliders", class = "me-1"),
            "Upload / RNA-seq Settings"
          )
        )
      ),
      shiny::div(
        id = drawer_id,
        class = "collapse",
        style = "margin-top: 8px; padding-top: 8px; border-top: 1px dashed #cbd5e1;",
        shiny::fluidRow(
          shiny::column(
            5,
            shiny::fileInput(
              ns("transcriptomics_files"),
              label = shiny::tags$span(
                shiny::icon("dna"),
                " Upload Bulk RNA-seq (Counts/TPM Matrix or DE Table):",
                bslib::tooltip(
                  shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                  "Upload a sample-by-gene expression matrix (counts, TPM, or FPKM) whose sample IDs match the lipidomics metadata, or a pre-computed differential expression table containing Gene, Log2FC, and FDR/P-Value columns."
                )
              ),
              multiple = TRUE,
              accept = c(".csv", ".tsv", ".txt", ".xlsx", ".xls", ".rds"),
              placeholder = default_placeholder
            ),
            shiny::uiOutput(ns("loaded_transcriptomics_display"))
          ),
          shiny::column(
            4,
            shiny::selectInput(
              ns("rna_norm_method"),
              label = shiny::tags$span(
                "RNA-seq Matrix Normalization:",
                bslib::tooltip(
                  shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                  "Transforms raw transcript abundances before differential testing and correlation alignment. Auto mode inspects the dynamic range to apply Log2(x + 1) when maximum counts exceed 50."
                )
              ),
              choices = c(
                "Auto (Smart Detect)",
                "Log2(CPM + 1) [For Raw Counts]",
                "Log2(x + 1) [For TPM/FPKM]",
                "None (Already Log2/Normalized)"
              ),
              selected = "Auto (Smart Detect)"
            )
          ),
          shiny::column(
            3,
            shiny::selectInput(
              ns("corr_scope"),
              label = shiny::tags$span(
                "Correlation Scope:",
                bslib::tooltip(
                  shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                  "Defines whether gene-lipid co-expression correlations are computed across all aligned samples globally or restricted to a single experimental cohort."
                )
              ),
              choices = c("All Samples" = "all", "Selected Cohort" = "cohort"),
              selected = "all"
            )
          )
        )
      )
    )
  )
}

attach_multiomics_acl <- function(id = "multiomics_acl", shared_data, initial_expr_df = NULL, initial_de_df = NULL) {
  out <- shared_data

  orig_se_data <- shared_data$se_data
  if (is.function(orig_se_data)) {
    out$se_data <- shiny::reactive({
      se <- orig_se_data()
      if (!is.null(se) && is.list(se) && !is.null(se$sample_metadata)) {
        se$sample_metadata <- ensure_bidirectional_metadata_columns(se$sample_metadata)
      }
      se
    })
  }

  orig_grouped_metadata <- shared_data$grouped_metadata
  if (is.function(orig_grouped_metadata)) {
    out$grouped_metadata <- shiny::reactive({
      ensure_bidirectional_metadata_columns(orig_grouped_metadata())
    })
  }

  orig_all_metadata <- shared_data$all_metadata
  if (is.function(orig_all_metadata)) {
    out$all_metadata <- shiny::reactive({
      ensure_bidirectional_metadata_columns(orig_all_metadata())
    })
  }

  orig_de_settings <- if (!is.null(shared_data$de_settings)) shared_data$de_settings else shared_data$de_params
  if (is.function(orig_de_settings)) {
    wrapped_de <- shiny::reactive({
      ensure_bidirectional_de_settings(orig_de_settings())
    })
    out$de_settings <- wrapped_de
    out$de_params   <- wrapped_de
  } else {
    fallback_de <- shiny::reactive({
      list(
        orient_group1     = "All",
        orient_group2     = "All",
        orient_condition  = "All",
        orient_population = "All",
        orient_timepoint  = "All"
      )
    })
    out$de_settings <- fallback_de
    out$de_params   <- fallback_de
  }

  preset_cfg <- resolve_multiomics_preset_config()
  init_mat_name <- if (!is.null(initial_expr_df)) "Preloaded Matrix" else NULL
  init_mat_file <- if (!is.null(initial_expr_df)) "Preloaded Matrix" else NULL
  init_de_name  <- if (!is.null(initial_de_df)) "Preloaded DE Table" else NULL
  init_de_file  <- if (!is.null(initial_de_df)) "Preloaded DE Table" else NULL
  init_raw_df   <- NULL
  init_datasets <- list()

  if (is.null(initial_expr_df) && is.null(initial_de_df) && isTRUE(preset_cfg$auto_load)) {
    mo_rds_path <- "data/.multiomics_preset_cache.rds"
    if (!exists(".MULTIOMICS_PRESET_CACHE", envir = .GlobalEnv)) {
      init_mo_env <- if (file.exists(mo_rds_path)) {
        tryCatch(readRDS(mo_rds_path), error = function(e) new.env(parent = emptyenv()))
      } else {
        new.env(parent = emptyenv())
      }
      if (!is.environment(init_mo_env)) init_mo_env <- new.env(parent = emptyenv())
      assign(".MULTIOMICS_PRESET_CACHE", init_mo_env, envir = .GlobalEnv)
    }
    mo_cache <- get(".MULTIOMICS_PRESET_CACHE", envir = .GlobalEnv)
    if (!is.null(preset_cfg$matrix_path) && file.exists(preset_cfg$matrix_path)) {
      tryCatch({
        cache_key <- paste0("mat::", basename(preset_cfg$matrix_path), "::", file.size(preset_cfg$matrix_path))
        cached_item <- if (exists(cache_key, envir = mo_cache, inherits = FALSE)) get(cache_key, envir = mo_cache) else NULL
        if (is.null(cached_item)) {
          p_c <- load_transcriptomics_file_clean(preset_cfg$matrix_path, filename = basename(preset_cfg$matrix_path))
          raw_df <- p_c$data
          if (!"Gene" %in% colnames(raw_df) && "gene_symbol" %in% colnames(raw_df)) {
            raw_df$Gene <- raw_df$gene_symbol
          }
          expr_mat <- prepare_expression_matrix(raw_df, norm_method = "Auto (Smart Detect)")
          cached_item <- list(raw_df = raw_df, expr_mat = expr_mat)
          assign(cache_key, cached_item, envir = mo_cache)
          if (dir.exists("data")) tryCatch(saveRDS(mo_cache, mo_rds_path), error = function(e) NULL)
        }
        initial_expr_df <- cached_item$expr_mat
        init_mat_name <- preset_cfg$matrix_label %||% basename(preset_cfg$matrix_path)
        init_mat_file <- basename(preset_cfg$matrix_path)
        init_raw_df   <- cached_item$raw_df
        init_datasets[[init_mat_file]] <- list(
          name = init_mat_file,
          label = init_mat_name,
          data = cached_item$raw_df,
          type = "matrix",
          timestamp = Sys.time()
        )
      }, error = function(e) NULL)
    } else if (!is.null(preset_cfg$de_path) && file.exists(preset_cfg$de_path)) {
      tryCatch({
        cache_key <- paste0("de::", normalizePath(preset_cfg$de_path, mustWork = FALSE))
        cached_de <- if (exists(cache_key, envir = mo_cache, inherits = FALSE)) get(cache_key, envir = mo_cache) else NULL
        if (is.null(cached_de)) {
          p_d <- load_transcriptomics_file_clean(preset_cfg$de_path, filename = basename(preset_cfg$de_path))
          cached_de <- p_d$data
          assign(cache_key, cached_de, envir = mo_cache)
        }
        initial_de_df <- cached_de
        init_de_name  <- preset_cfg$de_label %||% basename(preset_cfg$de_path)
        init_de_file  <- basename(preset_cfg$de_path)
        init_raw_df   <- cached_de
        init_datasets[[init_de_file]] <- list(
          name = init_de_file,
          label = init_de_name,
          data = cached_de,
          type = "de_table",
          timestamp = Sys.time()
        )
      }, error = function(e) NULL)
    }
  }

  rv <- shiny::reactiveValues(
    datasets        = init_datasets,
    active_raw_df   = init_raw_df,
    active_mat      = initial_expr_df,
    active_mat_name = init_mat_name,
    active_mat_file = init_mat_file,
    active_de       = initial_de_df,
    active_de_name  = init_de_name,
    active_de_file  = init_de_file,
    norm_method     = "Auto (Smart Detect)",
    corr_scope      = "all",
    corr_cohort     = NULL,
    cohort_map      = NULL
  )

  add_transcriptomic_data_fn <- function(name, df = NULL, type = c("matrix", "de_table"), label = NULL) {
    if (missing(name) || is.null(name)) {
      return(!is.null(rv$active_mat) || !is.null(rv$active_de) || length(rv$datasets) > 0)
    }
    type <- match.arg(type)
    if (!is.null(df) && is.data.frame(df) && !"Gene" %in% colnames(df) && "gene_symbol" %in% colnames(df)) {
      df$Gene <- df$gene_symbol
    }
    disp_label <- label %||% as.character(name)
    rv$datasets[[name]] <- list(name = as.character(name), label = disp_label, data = df, type = type, timestamp = Sys.time())
    rv$active_raw_df <- df
    if (type == "matrix") {
      rv$active_mat      <- prepare_expression_matrix(df, norm_method = rv$norm_method)
      rv$active_mat_name <- disp_label
      rv$active_mat_file <- as.character(name)
      rv$active_de       <- NULL
      rv$active_de_name  <- NULL
      rv$active_de_file  <- NULL
    } else {
      rv$active_de      <- df
      rv$active_de_name <- disp_label
      rv$active_de_file <- as.character(name)
    }
    invisible(TRUE)
  }

  out$add_transcriptomic_data <- add_transcriptomic_data_fn

  out$clear_transcriptomic_data <- function() {
    rv$datasets        <- list()
    rv$active_raw_df   <- NULL
    rv$active_mat      <- NULL
    rv$active_mat_name <- NULL
    rv$active_mat_file <- NULL
    rv$active_de       <- NULL
    rv$active_de_name  <- NULL
    rv$active_de_file  <- NULL
    rv$cohort_map      <- NULL
    invisible(TRUE)
  }

  out$transcriptomic_gene_count <- shiny::reactive({
    if (!is.null(rv$active_mat) && nrow(rv$active_mat) > 0) {
      return(as.integer(nrow(rv$active_mat)))
    }
    if (!is.null(rv$active_de) && nrow(rv$active_de) > 0) {
      return(as.integer(nrow(rv$active_de)))
    }
    0L
  })

  out$gene_expression_matrix <- shiny::reactive({
    mat <- rv$active_mat
    if (is.null(mat)) return(NULL)
    meta <- if (is.function(out$grouped_metadata)) {
      tryCatch(out$grouped_metadata(), error = function(e) NULL)
    } else if (is.function(out$all_metadata)) {
      tryCatch(out$all_metadata(), error = function(e) NULL)
    } else {
      NULL
    }
    align_rna_matrix_columns_to_lipid_samples(mat, meta)
  })

  out$gene_raw_data <- shiny::reactive({
    if (!is.null(rv$active_de)) return(rv$active_de)
    if (!is.null(rv$active_raw_df)) return(rv$active_raw_df)
    mat <- out$gene_expression_matrix()
    if (!is.null(mat) && nrow(mat) > 0) {
      df <- as.data.frame(mat, stringsAsFactors = FALSE, check.names = FALSE)
      df <- cbind(Gene = rownames(mat), df, stringsAsFactors = FALSE)
      return(df)
    }
    NULL
  })

  out$multiomics_cohort_map <- shiny::reactive({
    if (!is.null(rv$cohort_map)) return(rv$cohort_map)
    mat <- rv$active_mat
    if (is.null(mat)) return(NULL)
    se <- if (is.function(out$se_data)) out$se_data() else NULL
    meta <- if (!is.null(se)) se$sample_metadata else NULL
    if (is.null(meta) && is.function(out$grouped_metadata)) {
      meta <- tryCatch(out$grouped_metadata(), error = function(e) NULL)
    }
    build_automatic_multiomics_cohort_map(colnames(mat), meta)
  })

  out$gene_de_results <- shiny::reactive({
    if (!is.null(rv$active_de)) return(rv$active_de)
    mat <- rv$active_mat
    if (is.null(mat)) return(NULL)
    cmap <- out$multiomics_cohort_map()
    if (!is.null(cmap) && "Condition" %in% colnames(cmap)) {
      conds <- unique(cmap$Condition)
      if (length(conds) >= 2) {
        ctrl_s <- cmap$RNA_Sample[cmap$Condition == conds[1]]
        trt_s  <- cmap$RNA_Sample[cmap$Condition == conds[2]]
        return(compute_bulk_rnaseq_welch_de(mat, ctrl_s, trt_s))
      }
    }
    compute_bulk_rnaseq_welch_de(mat, character(0), character(0))
  })

  out$corr_scope <- shiny::reactive({ rv$corr_scope })
  out$corr_cohort <- shiny::reactive({ rv$corr_cohort })

  if (!is.null(shiny::getDefaultReactiveDomain())) {
    shiny::moduleServer(id, function(input, output, session) {
      shiny::observeEvent(input$rna_norm_method, {
        shiny::withProgress(message = "Normalizing Transcriptomics Matrix", value = 0.25, {
          shiny::setProgress(value = 0.45, detail = sprintf("[45/100] Applying %s", input$rna_norm_method))
          rv$norm_method <- input$rna_norm_method
          mat_entries <- Filter(function(x) identical(x$type, "matrix"), rv$datasets)
          if (length(mat_entries) > 0) {
            latest <- mat_entries[[length(mat_entries)]]
            rv$active_mat <- prepare_expression_matrix(latest$data, norm_method = rv$norm_method)
          }
          shiny::setProgress(value = 1.0, detail = "[100/100] Normalization complete")
        })
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$corr_scope, {
        rv$corr_scope <- input$corr_scope
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$transcriptomics_files, {
        req_files <- input$transcriptomics_files
        if (is.null(req_files) || nrow(req_files) == 0) return()
        shiny::withProgress(message = "Ingesting Multi-Omics Transcriptome", value = 0.1, {
          n_f <- nrow(req_files)
          for (i in seq_len(n_f)) {
            tryCatch({
              pct_r <- round(20 + 50 * ((i - 1) / n_f))
              shiny::setProgress(value = pct_r / 100, detail = sprintf("[%d/100] Reading & mapping %s", pct_r, req_files$name[i]))
              parsed <- load_transcriptomics_file_clean(req_files$datapath[i], filename = req_files$name[i])
              shiny::setProgress(value = 0.85, detail = sprintf("[85/100] Normalizing & aligning %s", req_files$name[i]))
              add_transcriptomic_data_fn(parsed$filename, parsed$data, parsed$type, label = parsed$filename)
              shiny::setProgress(value = 1.0, detail = "[100/100] Multi-Omics ready")
            }, error = function(e) {
              shiny::showNotification(paste("RNA-seq load error:", e$message), type = "error")
            })
          }
        })
      })

      shiny::observeEvent(input$load_demo_multiomics, {
        cfg <- resolve_multiomics_preset_config()
        if (!is.null(cfg$matrix_path) && file.exists(cfg$matrix_path)) {
          shiny::withProgress(message = "Loading Preloaded Bulk RNA-seq", value = 0.2, {
            fname <- basename(cfg$matrix_path)
            shiny::setProgress(value = 0.45, detail = sprintf("[45/100] Parsing %s", fname))
            p_c <- load_transcriptomics_file_clean(cfg$matrix_path, filename = fname)
            shiny::setProgress(value = 0.80, detail = "[80/100] Normalizing & aligning samples")
            add_transcriptomic_data_fn(fname, p_c$data, p_c$type, label = cfg$matrix_label %||% fname)
            shiny::setProgress(value = 1.0, detail = "[100/100] Bulk RNA-seq synchronized")
          })
          shiny::showNotification(paste("Loaded Bulk RNA-seq:", basename(cfg$matrix_path)), type = "message")
        } else {
          shiny::showNotification("No demo Bulk RNA-seq dataset found in data/multiomics_demo_data/.", type = "warning")
        }
      })

      shiny::observeEvent(input$load_demo_sc_de, {
        cfg <- resolve_multiomics_preset_config()
        if (!is.null(cfg$de_path) && file.exists(cfg$de_path)) {
          shiny::withProgress(message = "Loading Preloaded Single-Cell DE", value = 0.25, {
            fname <- basename(cfg$de_path)
            shiny::setProgress(value = 0.60, detail = sprintf("[60/100] Parsing %s", fname))
            p_d <- load_transcriptomics_file_clean(cfg$de_path, filename = fname)
            add_transcriptomic_data_fn(fname, p_d$data, p_d$type, label = cfg$de_label %||% fname)
            shiny::setProgress(value = 1.0, detail = "[100/100] Single-Cell DE synchronized")
          })
          shiny::showNotification(paste("Loaded Single-Cell DE:", basename(cfg$de_path)), type = "message")
        } else {
          shiny::showNotification("No demo Single-Cell DE dataset found in data/multiomics_demo_data/.", type = "warning")
        }
      })

      shiny::observeEvent(input$clear_multiomics, {
        rv$datasets        <- list()
        rv$active_raw_df   <- NULL
        rv$active_mat      <- NULL
        rv$active_mat_name <- NULL
        rv$active_mat_file <- NULL
        rv$active_de       <- NULL
        rv$active_de_name  <- NULL
        rv$active_de_file  <- NULL
        rv$cohort_map      <- NULL
      })

      shiny::observeEvent(input$remove_active_tx_file, {
        rv$datasets        <- list()
        rv$active_raw_df   <- NULL
        rv$active_mat      <- NULL
        rv$active_mat_name <- NULL
        rv$active_mat_file <- NULL
        rv$active_de       <- NULL
        rv$active_de_name  <- NULL
        rv$active_de_file  <- NULL
        rv$cohort_map      <- NULL
      })

      output$loaded_transcriptomics_display <- shiny::renderUI({
        mat_file <- rv$active_mat_file
        de_file  <- rv$active_de_file
        mat      <- rv$active_mat
        de       <- rv$active_de

        active_file <- if (!is.null(de_file) && nzchar(de_file)) {
          de_file
        } else if (!is.null(mat_file) && nzchar(mat_file)) {
          mat_file
        } else {
          NULL
        }

        if (is.null(active_file)) {
          return(NULL)
        }

        badge_text <- if (!is.null(de) && !is.null(de_file)) {
          sprintf("%d genes (DE Table)", nrow(de))
        } else if (!is.null(mat)) {
          sprintf("%d genes x %d samples", nrow(mat), ncol(mat))
        } else {
          "Loaded"
        }

        shiny::tags$div(
          class = "mt-1 p-2 border rounded d-flex justify-content-between align-items-center",
          style = "background: #ffffff; border-color: #cbd5e1 !important; font-size: 12px; margin-top: -8px !important;",
          shiny::tags$span(
            style = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: #0f172a;",
            shiny::icon("file-csv", class = "text-success me-1"),
            active_file,
            shiny::tags$span(
              style = "font-weight: 400; color: #475569; margin-left: 6px; font-size: 11px;",
              paste0("[", badge_text, "]")
            )
          ),
          shiny::actionButton(
            session$ns("remove_active_tx_file"),
            shiny::icon("times"),
            class = "btn-sm btn-link text-danger",
            style = "text-decoration: none; padding: 0 0.3rem;",
            title = "Remove loaded transcriptomics file"
          )
        )
      })

      output$multiomics_status_banner <- shiny::renderUI({
        mat <- rv$active_mat
        de  <- out$gene_de_results()
        if (is.null(mat) && is.null(de)) {
          return(shiny::div(
            style = "font-size: 11.5px; color: #64748b; display: flex; align-items: center; gap: 6px;",
            shiny::tags$span(
              class = "badge bg-secondary text-white",
              style = "font-size: 10px;",
              "No RNA-seq Loaded"
            ),
            shiny::tags$span("Click 'Load Demo Bulk RNA-seq' or open 'Upload / RNA-seq Settings' to load a transcriptomics dataset.")
          ))
        }
        lip_df <- if (is.function(out$data_processed)) {
          tryCatch(out$data_processed(), error = function(e) NULL)
        } else {
          NULL
        }
        lip_ready <- !is.null(lip_df) && nrow(lip_df) > 0
        aligned_mat <- out$gene_expression_matrix()
        n_paired <- if (lip_ready && !is.null(aligned_mat)) {
          length(intersect(colnames(lip_df), colnames(aligned_mat)))
        } else {
          0L
        }

        mat_lbl <- rv$active_mat_file %||% rv$active_mat_name %||% "Bulk RNA-seq Matrix"
        de_lbl  <- rv$active_de_file %||% rv$active_de_name %||% "Vectorized Welch DE"
        mat_txt <- if (!is.null(mat)) sprintf("RNA-seq: %s (%d genes x %d samples)", mat_lbl, nrow(mat), ncol(mat)) else "Matrix: None"
        de_txt  <- if (!is.null(de)) sprintf("DE: %s (%d genes)", de_lbl, nrow(de)) else "DE: None"

        if (!lip_ready) {
          return(shiny::div(
            style = "font-size: 11.5px; color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 3px 8px; font-weight: 600; display: inline-flex; align-items: center; flex-wrap: wrap; gap: 8px;",
            shiny::tags$span(
              shiny::icon("exclamation-triangle", class = "me-1"),
              "Status [50/100]: ", mat_txt, " (Waiting for Lipidomics pipeline)"
            ),
            shiny::tags$button(
              type = "button",
              class = "btn btn-warning btn-xs fw-bold",
              style = "padding: 1px 8px; font-size: 11px;",
              onclick = "window.triggerLaunchPipelineFromMultiOmics(event);",
              shiny::icon("play", class = "me-1"),
              "Launch Pipeline Now"
            )
          ))
        }

        shiny::div(
          style = "font-size: 11.5px; color: #0f766e; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 3px 8px; font-weight: 600; display: inline-flex; align-items: center; flex-wrap: wrap; gap: 8px;",
          shiny::tags$span(
            class = "badge bg-success text-white",
            style = "font-size: 10px;",
            "100 / 100 Ready"
          ),
          shiny::tags$span(
            sprintf("%s | Paired: N = %d | %s", mat_txt, n_paired, de_txt)
          )
        )
      })
    })
  }

  return(out)
}
