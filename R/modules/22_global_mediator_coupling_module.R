# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/22_global_mediator_coupling_module.R
# Cross-Lipidome Integration Module: Esterified Membrane Precursor Pools (Global Lipidomics, L1)
# coupled with Bioactive Lipid Mediators (Oxylipins & SPMs, L2).
# Engineered to match the exact visual, aesthetic (pheatmap + gtable horizontal bottom scale bar,
# row/column annotation tracks, staircase sorting), and functional architecture of Module 4 (Heatmap).

local({

  # Format display labels for plots by removing underscores
  clean_plot_label <- function(x) {
    if (is.null(x)) return(character(0))
    trimws(gsub("_+", " ", as.character(x)))
  }

  # Clean display labels for the 13 canonical membrane precursor pools (zero underscores)
  PRECURSOR_POOL_LABELS <- c(
    "Membrane_AA_PL_Pool (20:4)"              = "Membrane AA-PL Pool (20:4)",
    "Membrane_EPA_PL_Pool (20:5)"             = "Membrane EPA-PL Pool (20:5)",
    "Membrane_DHA_PL_Pool (22:6)"             = "Membrane DHA-PL Pool (22:6)",
    "PI_AA_Pool [cPLA2a Canonical (20:4)]"    = "PI-AA Pool (cPLA2a 20:4)",
    "PC_PUFA_Membrane_Pool"                   = "PC-PUFA Membrane Pool",
    "PE_PUFA_Membrane_Pool"                   = "PE-PUFA Membrane Pool",
    "Plasmalogen_Ether_PUFA_Pool"             = "Plasmalogen / Ether PUFA Pool",
    "Total_Cleaved_LysoPL (LPC+LPE+LPI)"      = "Total Cleaved LysoPL (LPC+LPE+LPI)",
    "Cleaved_LPC_Pool"                        = "Cleaved LPC Pool",
    "Cleaved_LPE_Pool"                        = "Cleaved LPE Pool",
    "Cleaved_LPI_Pool"                        = "Cleaved LPI Pool",
    "Lands_Cleavage_Ratio (Lyso/Diacyl)"      = "Lands Cleavage Ratio (Lyso/Diacyl)",
    "Membrane_Omega3_to_Omega6_Ratio"         = "Membrane n-3 / n-6 PUFA Ratio"
  )

  # Map each of the 13 pools to its biochemical category & hyperclass for row annotation bars
  PRECURSOR_POOL_META <- data.frame(
    Lipid_Name = unname(PRECURSOR_POOL_LABELS),
    Pool_Key = names(PRECURSOR_POOL_LABELS),
    subclass = c(
      "AA Precursor Pool (n-6)",
      "EPA Precursor Pool (n-3)",
      "DHA Precursor Pool (n-3)",
      "AA Precursor Pool (n-6)",
      "Glycerophospholipid PUFA",
      "Glycerophospholipid PUFA",
      "Plasmalogen / Ether PUFA",
      "Lands Cycle LysoPL",
      "Lands Cycle LysoPL",
      "Lands Cycle LysoPL",
      "Lands Cycle LysoPL",
      "Remodeling & Flux Index",
      "Remodeling & Flux Index"
    ),
    hyperclass = c(
      "AA", "EPA", "DHA", "AA",
      "GP", "GP", "GP",
      "LysoPL", "LysoPL", "LysoPL", "LysoPL",
      "Index", "Index"
    ),
    Total_Carbons = c(20, 20, 22, 20, 38, 38, 38, 18, 16, 18, 18, 0, 0),
    Total_DB = c(4, 5, 6, 4, 4, 4, 4, 1, 0, 1, 0, 0, 0),
    stringsAsFactors = FALSE
  )

  PRECURSOR_SUBCLASS_COLORS <- c(
    "AA Precursor Pool (n-6)"   = "#E15759",
    "EPA Precursor Pool (n-3)"  = "#76B7B2",
    "DHA Precursor Pool (n-3)"  = "#EDC948",
    "Glycerophospholipid PUFA"  = "#B07AA1",
    "Plasmalogen / Ether PUFA"  = "#9C755F",
    "Lands Cycle LysoPL"        = "#59A14F",
    "Remodeling & Flux Index"   = "#4E79A7"
  )

  PRECURSOR_HYPERCLASS_COLORS <- c(
    "AA"     = "#E15759",
    "EPA"    = "#76B7B2",
    "DHA"    = "#EDC948",
    "GP"     = "#4E79A7",
    "LysoPL" = "#59A14F",
    "Index"  = "#9C755F",
    "SP"     = "#B07AA1",
    "GL"     = "#F1C40F",
    "FA"     = "#59A14F",
    "ST"     = "#C7C7C7"
  )

  MEDIATOR_CASCADE_COLORS <- c(
    "AA Cascade (20:4 n-6)"  = "#E15759",
    "EPA Cascade (20:5 n-3)" = "#76B7B2",
    "DHA Cascade (22:6 n-3)" = "#2B83BA",
    "Bioactive Oxylipin"     = "#B07AA1"
  )

  MEDIATOR_FAMILY_COLORS <- c(
    "Prostanoid (COX)"        = "#D95F02",
    "Leukotriene (5-LOX)"     = "#E7298A",
    "Lipoxin (AA SPM)"        = "#66A61E",
    "HETE (AA LOX/CYP)"       = "#E6AB02",
    "HEPE (EPA LOX/CYP)"      = "#66C2A5",
    "Resolvin E (EPA SPM)"    = "#1B9E77",
    "HDHA (DHA LOX)"          = "#3288BD",
    "Resolvin D (DHA SPM)"    = "#2B83BA",
    "Protectin (DHA SPM)"     = "#7570B3",
    "Maresin (DHA SPM)"       = "#008080",
    "Other Oxylipin"          = "#94A3B8"
  )

  classify_mediator_cascade <- function(med_names) {
    vapply(as.character(med_names), function(m) {
      if (grepl("^PG[DEFGIJ]|6[_ ]keto[_ ]PG|^TX|LT[BCDE]|6[_ ]trans|LX[AB]4|HETE|diHETE|^AA$|20:4", m, ignore.case = TRUE)) {
        "AA Cascade (20:4 n-6)"
      } else if (grepl("RvE|HEPE|^EPA$|20:5|LX[AB]5", m, ignore.case = TRUE)) {
        "EPA Cascade (20:5 n-3)"
      } else if (grepl("RvD|PDX|PD1|NPD1|Protectin|MaR|Maresin|HDHA|^DHA$|22:6", m, ignore.case = TRUE)) {
        "DHA Cascade (22:6 n-3)"
      } else {
        "Bioactive Oxylipin"
      }
    }, character(1), USE.NAMES = FALSE)
  }

  classify_mediator_family <- function(med_names) {
    vapply(as.character(med_names), function(m) {
      if (grepl("^PG[DEFGIJ]|6[_ ]keto[_ ]PG|^TX", m, ignore.case = TRUE)) {
        "Prostanoid (COX)"
      } else if (grepl("LTB|LTC|LTD|LTE|6[_ ]trans", m, ignore.case = TRUE)) {
        "Leukotriene (5-LOX)"
      } else if (grepl("^LX|15[_ ]epi[_ ]LX", m, ignore.case = TRUE)) {
        "Lipoxin (AA SPM)"
      } else if (grepl("HETE", m, ignore.case = TRUE)) {
        "HETE (AA LOX/CYP)"
      } else if (grepl("HEPE", m, ignore.case = TRUE)) {
        "HEPE (EPA LOX/CYP)"
      } else if (grepl("RvE", m, ignore.case = TRUE)) {
        "Resolvin E (EPA SPM)"
      } else if (grepl("HDHA", m, ignore.case = TRUE)) {
        "HDHA (DHA LOX)"
      } else if (grepl("RvD", m, ignore.case = TRUE)) {
        "Resolvin D (DHA SPM)"
      } else if (grepl("PDX|PD1|NPD1|Protectin", m, ignore.case = TRUE)) {
        "Protectin (DHA SPM)"
      } else if (grepl("MaR|Maresin", m, ignore.case = TRUE)) {
        "Maresin (DHA SPM)"
      } else {
        "Other Oxylipin"
      }
    }, character(1), USE.NAMES = FALSE)
  }

  # Build the 13 biochemical precursor pools + constituent species list for formulas modal
  build_precursor_pool_details <- function(df_global, samp_cols) {
    if (is.null(df_global) || nrow(df_global) == 0 || length(samp_cols) == 0) return(NULL)
    lip_names <- as.character(df_global$Lipid_Name)
    mat_num <- as.matrix(df_global[, samp_cols, drop = FALSE])
    storage.mode(mat_num) <- "double"

    idx_list <- list(
      "Membrane AA-PL Pool (20:4)"          = which(grepl("^(PC|PE|PI|PS|PG|PA)", lip_names, ignore.case = TRUE) & grepl("20:4", lip_names)),
      "Membrane EPA-PL Pool (20:5)"         = which(grepl("^(PC|PE|PI|PS|PG|PA)", lip_names, ignore.case = TRUE) & grepl("20:5", lip_names)),
      "Membrane DHA-PL Pool (22:6)"         = which(grepl("^(PC|PE|PI|PS|PG|PA)", lip_names, ignore.case = TRUE) & grepl("22:6", lip_names)),
      "PI-AA Pool (cPLA2a 20:4)"            = which(grepl("^PI", lip_names, ignore.case = TRUE) & grepl("20:4", lip_names)),
      "PC-PUFA Membrane Pool"               = which(grepl("^PC", lip_names, ignore.case = TRUE) & grepl("20:4|20:5|22:5|22:6|18:2|18:3|20:3", lip_names)),
      "PE-PUFA Membrane Pool"               = which(grepl("^PE", lip_names, ignore.case = TRUE) & grepl("20:4|20:5|22:5|22:6|18:2|18:3|20:3", lip_names)),
      "Plasmalogen / Ether PUFA Pool"       = which(grepl("\\(P-|\\(O-|_P|_E|Plasmalogen", lip_names, ignore.case = TRUE) & grepl("20:4|20:5|22:5|22:6", lip_names)),
      "Total Cleaved LysoPL (LPC+LPE+LPI)"  = which(grepl("^(LPC|LPE|LPI|LPG|LPS|LPA)", lip_names, ignore.case = TRUE)),
      "Cleaved LPC Pool"                    = which(grepl("^LPC", lip_names, ignore.case = TRUE)),
      "Cleaved LPE Pool"                    = which(grepl("^LPE", lip_names, ignore.case = TRUE)),
      "Cleaved LPI Pool"                    = which(grepl("^LPI", lip_names, ignore.case = TRUE))
    )

    sum_idx <- function(idx) {
      if (length(idx) == 0) return(rep(NA_real_, length(samp_cols)))
      colSums(mat_num[idx, , drop = FALSE], na.rm = TRUE)
    }

    aa_pl   <- sum_idx(idx_list[["Membrane AA-PL Pool (20:4)"]])
    epa_pl  <- sum_idx(idx_list[["Membrane EPA-PL Pool (20:5)"]])
    dha_pl  <- sum_idx(idx_list[["Membrane DHA-PL Pool (22:6)"]])
    pi_aa   <- sum_idx(idx_list[["PI-AA Pool (cPLA2a 20:4)"]])
    pc_pufa <- sum_idx(idx_list[["PC-PUFA Membrane Pool"]])
    pe_pufa <- sum_idx(idx_list[["PE-PUFA Membrane Pool"]])
    plas_pl <- sum_idx(idx_list[["Plasmalogen / Ether PUFA Pool"]])
    lyso_pl <- sum_idx(idx_list[["Total Cleaved LysoPL (LPC+LPE+LPI)"]])
    lpc_tot <- sum_idx(idx_list[["Cleaved LPC Pool"]])
    lpe_tot <- sum_idx(idx_list[["Cleaved LPE Pool"]])
    lpi_tot <- sum_idx(idx_list[["Cleaved LPI Pool"]])

    diacyl_idx <- which(grepl("^(PC|PE|PI|PS|PG)", lip_names, ignore.case = TRUE) & !grepl("^(LPC|LPE|LPI|LPG|LPS)", lip_names, ignore.case = TRUE))
    diacyl_pl <- sum_idx(diacyl_idx)
    lands_ratio <- ifelse(is.finite(diacyl_pl) & diacyl_pl > 0, lyso_pl / diacyl_pl, NA_real_)
    n3_to_n6_pl <- ifelse(is.finite(aa_pl) & aa_pl > 0, (epa_pl + dha_pl) / aa_pl, NA_real_)

    pool_mat <- rbind(
      "Membrane AA-PL Pool (20:4)"          = aa_pl,
      "Membrane EPA-PL Pool (20:5)"         = epa_pl,
      "Membrane DHA-PL Pool (22:6)"         = dha_pl,
      "PI-AA Pool (cPLA2a 20:4)"            = pi_aa,
      "PC-PUFA Membrane Pool"               = pc_pufa,
      "PE-PUFA Membrane Pool"               = pe_pufa,
      "Plasmalogen / Ether PUFA Pool"       = plas_pl,
      "Total Cleaved LysoPL (LPC+LPE+LPI)"  = lyso_pl,
      "Cleaved LPC Pool"                    = lpc_tot,
      "Cleaved LPE Pool"                    = lpe_tot,
      "Cleaved LPI Pool"                    = lpi_tot,
      "Lands Cleavage Ratio (Lyso/Diacyl)"  = lands_ratio,
      "Membrane n-3 / n-6 PUFA Ratio"       = n3_to_n6_pl
    )
    colnames(pool_mat) <- samp_cols
    keep <- apply(pool_mat, 1, function(r) {
      fin <- r[is.finite(r)]
      length(fin) >= 3 && stats::sd(fin) > 0
    })
    pool_mat <- pool_mat[keep, , drop = FALSE]

    constituents <- lapply(idx_list, function(idx) sort(clean_plot_label(lip_names[idx])))
    constituents[["Lands Cleavage Ratio (Lyso/Diacyl)"]] <- c(
      sprintf("Numerator: %d LysoPL species", length(idx_list[["Total Cleaved LysoPL (LPC+LPE+LPI)"]])),
      sprintf("Denominator: %d Diacyl-PL species", length(diacyl_idx))
    )
    constituents[["Membrane n-3 / n-6 PUFA Ratio"]] <- c(
      sprintf("Numerator: %d EPA-PL + %d DHA-PL species", length(idx_list[["Membrane EPA-PL Pool (20:5)"]]), length(idx_list[["Membrane DHA-PL Pool (22:6)"]])),
      sprintf("Denominator: %d AA-PL species", length(idx_list[["Membrane AA-PL Pool (20:4)"]]))
    )

    list(
      mat = pool_mat,
      constituents = constituents
    )
  }

  # Dedicated pheatmap + gtable generator matching generateHeatmapObject in R/utils_vis.R
  generateCouplingHeatmapObject <- function(
    r_mat,
    p_mat,
    title_text,
    row_anno_df = NULL,
    col_anno_df = NULL,
    ann_colors = list(),
    scale_mode = "corr_r",          # "corr_r", "fisher_z", "abs_r", "zscore_row", "delta_log2fc", "delta_r", "fisher_diff_z"
    fine_tune_colors = FALSE,
    colors_diverging = c("#2166AC", "#F7F7F7", "#B2182B"),
    colors_sequential = c("#FFFFCC", "#800026"),
    cell_label_mode = "stars",      # "stars", "r_sig", "r_only", "none"
    fontsize_row = 9,
    fontsize_col = 8.5,
    fontsize_number = 8,
    show_grid = FALSE,
    grid_color = "#E2E8F0",
    hide_row_names = FALSE,
    custom_legend_title = NULL
  ) {
    if (is.null(r_mat) || nrow(r_mat) < 2 || ncol(r_mat) < 2) return(NULL)

    # Ensure display matrix and annotations have zero underscores on the rendered figure
    clean_rows <- clean_plot_label(rownames(r_mat))
    clean_cols <- clean_plot_label(colnames(r_mat))
    rownames(r_mat) <- clean_rows
    colnames(r_mat) <- clean_cols
    if (!is.null(p_mat)) {
      rownames(p_mat) <- clean_rows
      colnames(p_mat) <- clean_cols
    }
    if (!is.null(row_anno_df) && nrow(row_anno_df) == length(clean_rows)) {
      rownames(row_anno_df) <- clean_rows
      for (cn in colnames(row_anno_df)) {
        row_anno_df[[cn]] <- clean_plot_label(row_anno_df[[cn]])
      }
    }
    if (!is.null(col_anno_df) && nrow(col_anno_df) == length(clean_cols)) {
      rownames(col_anno_df) <- clean_cols
      for (cn in colnames(col_anno_df)) {
        col_anno_df[[cn]] <- clean_plot_label(col_anno_df[[cn]])
      }
    }
    if (length(ann_colors) > 0) {
      ann_colors <- lapply(ann_colors, function(cmap) {
        if (!is.null(names(cmap))) names(cmap) <- clean_plot_label(names(cmap))
        cmap
      })
    }

    is_diverging <- !identical(scale_mode, "abs_r")
    if (isTRUE(fine_tune_colors)) {
      palette_generator <- if (is_diverging) {
        grDevices::colorRampPalette(colors_diverging)
      } else {
        grDevices::colorRampPalette(colors_sequential)
      }
    } else {
      palette_generator <- if (is_diverging) {
        grDevices::colorRampPalette(rev(RColorBrewer::brewer.pal(n = 7, name = "RdBu")))
      } else {
        grDevices::colorRampPalette(RColorBrewer::brewer.pal(n = 9, name = "YlOrRd"))
      }
    }

    pheatmap_args <- list()
    pheatmap_args$color <- palette_generator(100)
    font_color_matrix <- matrix("black", nrow = nrow(r_mat), ncol = ncol(r_mat))

    if (identical(scale_mode, "corr_r")) {
      matrix_to_plot <- r_mat
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      matrix_to_plot[matrix_to_plot > 1] <- 1
      matrix_to_plot[matrix_to_plot < -1] <- -1
      font_color_matrix[abs(matrix_to_plot) > 0.55] <- "white"
      pheatmap_args$breaks <- seq(-1, 1, length.out = 101)
      pheatmap_args$legend_breaks <- c(-1, -0.5, 0, 0.5, 1)
      pheatmap_args$legend_labels <- c("-1.0", "-0.5", "0.0", "+0.5", "+1.0")
      leg_title_text <- "Cross-Lipidome Correlation (r)"
    } else if (identical(scale_mode, "fisher_z")) {
      r_clipped <- pmin(pmax(r_mat, -0.995), 0.995)
      matrix_to_plot <- atanh(r_clipped)
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      lim <- max(1.0, min(2.5, ceiling(max(abs(matrix_to_plot), na.rm = TRUE) * 2) / 2))
      matrix_to_plot[matrix_to_plot > lim] <- lim
      matrix_to_plot[matrix_to_plot < -lim] <- -lim
      font_color_matrix[abs(matrix_to_plot) > (0.58 * lim)] <- "white"
      pheatmap_args$breaks <- seq(-lim, lim, length.out = 101)
      pheatmap_args$legend_breaks <- round(seq(-lim, lim, length.out = 5), 2)
      pheatmap_args$legend_labels <- as.character(pheatmap_args$legend_breaks)
      leg_title_text <- "Fisher Z-Transformed Coupling (atanh r)"
    } else if (identical(scale_mode, "zscore_row")) {
      matrix_to_plot <- r_mat
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      lim <- max(1.5, min(3.0, ceiling(max(abs(matrix_to_plot), na.rm = TRUE) * 2) / 2))
      matrix_to_plot[matrix_to_plot > lim] <- lim
      matrix_to_plot[matrix_to_plot < -lim] <- -lim
      font_color_matrix[abs(matrix_to_plot) > (0.58 * lim)] <- "white"
      pheatmap_args$breaks <- seq(-lim, lim, length.out = 101)
      pheatmap_args$legend_breaks <- round(seq(-lim, lim, length.out = 5), 2)
      pheatmap_args$legend_labels <- ifelse(pheatmap_args$legend_breaks > 0, paste0("+", pheatmap_args$legend_breaks, " SD"), paste0(pheatmap_args$legend_breaks, " SD"))
      leg_title_text <- "Relative Cohort Profile (Row Z-Score SD)"
    } else if (identical(scale_mode, "delta_log2fc")) {
      matrix_to_plot <- r_mat
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      lim <- max(1.0, min(4.0, ceiling(max(abs(matrix_to_plot), na.rm = TRUE) * 2) / 2))
      matrix_to_plot[matrix_to_plot > lim] <- lim
      matrix_to_plot[matrix_to_plot < -lim] <- -lim
      font_color_matrix[abs(matrix_to_plot) > (0.58 * lim)] <- "white"
      pheatmap_args$breaks <- seq(-lim, lim, length.out = 101)
      pheatmap_args$legend_breaks <- round(seq(-lim, lim, length.out = 5), 2)
      pheatmap_args$legend_labels <- ifelse(pheatmap_args$legend_breaks > 0, sprintf("+%.2f", pheatmap_args$legend_breaks), sprintf("%.2f", pheatmap_args$legend_breaks))
      leg_title_text <- "Within-Compartment Shift vs Reference State (Delta Log2FC)"
    } else if (identical(scale_mode, "delta_r")) {
      matrix_to_plot <- r_mat
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      lim <- max(0.6, min(1.6, ceiling(max(abs(matrix_to_plot), na.rm = TRUE) * 5) / 5))
      matrix_to_plot[matrix_to_plot > lim] <- lim
      matrix_to_plot[matrix_to_plot < -lim] <- -lim
      font_color_matrix[abs(matrix_to_plot) > (0.58 * lim)] <- "white"
      pheatmap_args$breaks <- seq(-lim, lim, length.out = 101)
      pheatmap_args$legend_breaks <- round(seq(-lim, lim, length.out = 5), 2)
      pheatmap_args$legend_labels <- ifelse(pheatmap_args$legend_breaks > 0, sprintf("+%.2f", pheatmap_args$legend_breaks), sprintf("%.2f", pheatmap_args$legend_breaks))
      leg_title_text <- "Differential Coupling Shift (Delta r = r_A - r_B)"
    } else if (identical(scale_mode, "fisher_diff_z")) {
      matrix_to_plot <- r_mat
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      lim <- max(2.0, min(4.5, ceiling(max(abs(matrix_to_plot), na.rm = TRUE) * 2) / 2))
      matrix_to_plot[matrix_to_plot > lim] <- lim
      matrix_to_plot[matrix_to_plot < -lim] <- -lim
      font_color_matrix[abs(matrix_to_plot) > (0.58 * lim)] <- "white"
      pheatmap_args$breaks <- seq(-lim, lim, length.out = 101)
      pheatmap_args$legend_breaks <- round(seq(-lim, lim, length.out = 5), 2)
      pheatmap_args$legend_labels <- ifelse(pheatmap_args$legend_breaks > 0, sprintf("+%.2f Z", pheatmap_args$legend_breaks), sprintf("%.2f Z", pheatmap_args$legend_breaks))
      leg_title_text <- "Fisher-Steiger Differential Rewiring Score (Z_diff)"
    } else {
      matrix_to_plot <- abs(r_mat) * 100
      matrix_to_plot[!is.finite(matrix_to_plot)] <- 0
      font_color_matrix[matrix_to_plot > 60] <- "white"
      pheatmap_args$breaks <- seq(0, 100, length.out = 101)
      pheatmap_args$legend_breaks <- c(0, 25, 50, 75, 100)
      pheatmap_args$legend_labels <- c("0%", "25%", "50%", "75%", "100%")
      leg_title_text <- "Absolute Coupling Magnitude (|r| %)"
    }
    if (!is.null(custom_legend_title) && nzchar(custom_legend_title)) {
      leg_title_text <- as.character(custom_legend_title)
    }

    pheatmap_args$na_col <- "grey80"

    # Build display_numbers matrix according to cell_label_mode
    display_matrix <- FALSE
    if (!identical(cell_label_mode, "none")) {
      disp_mat <- matrix("", nrow = nrow(r_mat), ncol = ncol(r_mat), dimnames = dimnames(r_mat))
      for (i in seq_len(nrow(r_mat))) {
        for (j in seq_len(ncol(r_mat))) {
          rv <- r_mat[i, j]
          pv <- p_mat[i, j]
          stars <- if (!is.na(pv) && pv < 0.001) "***" else if (!is.na(pv) && pv < 0.01) "**" else if (!is.na(pv) && pv < 0.05) "*" else ""
          disp_mat[i, j] <- switch(cell_label_mode,
            "stars"  = stars,
            "r_sig"  = if (nzchar(stars) && is.finite(rv)) sprintf("%.2f", rv) else "",
            "r_only" = if (is.finite(rv)) sprintf("%.2f", rv) else "",
            stars
          )
        }
      }
      display_matrix <- disp_mat
    }

    common_args <- list(
      mat = matrix_to_plot,
      cluster_rows = FALSE,
      cluster_cols = FALSE,
      border_color = if (isTRUE(show_grid)) grid_color else NA,
      show_rownames = !isTRUE(hide_row_names),
      main = title_text,
      fontsize_row = fontsize_row,
      fontsize_col = fontsize_col,
      angle_col = 45,
      annotation_row = row_anno_df,
      annotation_col = col_anno_df,
      annotation_colors = ann_colors,
      display_numbers = display_matrix,
      fontsize_number = fontsize_number,
      number_color = font_color_matrix,
      silent = TRUE,
      legend = FALSE
    )

    caller_dev <- grDevices::dev.cur()
    on.exit({
      if (caller_dev > 1L && caller_dev %in% grDevices::dev.list() && grDevices::dev.cur() != caller_dev) {
        try(grDevices::dev.set(caller_dev), silent = TRUE)
      }
    }, add = TRUE)

    ht <- tryCatch({
      do.call(pheatmap::pheatmap, c(pheatmap_args, common_args, list(scale = "none")))
    }, error = function(e) {
      warning("[Coupling Heatmap] pheatmap error: ", e$message)
      NULL
    })
    if (caller_dev > 1L && caller_dev %in% grDevices::dev.list() && grDevices::dev.cur() != caller_dev) {
      try(grDevices::dev.set(caller_dev), silent = TRUE)
    }
    if (is.null(ht)) return(NULL)

    # Apply left-aligned title, swap row_names (left) and Precursor Class row_annotation (right),
    # place col_annotation_names ('PUFA Cascade', 'Mediator Family') on the left of the top bars
    # so col 4 is compact (22 bigpts) and the 28-column matrix gets maximum horizontal width with zero overlap.
    if (!is.null(ht$gtable)) {
      gt <- ht$gtable

      idx_main <- which(gt$layout$name == "main")
      idx_rn   <- which(gt$layout$name == "row_names")
      idx_ra   <- which(gt$layout$name == "row_annotation")
      idx_ran  <- which(gt$layout$name == "row_annotation_names")
      idx_can  <- which(gt$layout$name == "col_annotation_names")

      if (length(idx_rn) > 0 && length(idx_ra) > 0) {
        gt$layout$l[idx_rn] <- 2
        gt$layout$r[idx_rn] <- 2
        gt$grobs[[idx_rn]]$x <- grid::unit(1, "npc") - grid::unit(6, "bigpts")
        gt$grobs[[idx_rn]]$hjust <- 1

        gt$layout$l[idx_ra] <- 4
        gt$layout$r[idx_ra] <- 4
        gt$grobs[[idx_ra]]$x <- grid::unit(8, "bigpts")

        if (length(idx_ran) > 0) {
          gt$layout$l[idx_ran] <- 4
          gt$layout$r[idx_ran] <- 4
          gt$grobs[[idx_ran]]$x <- grid::unit(15, "bigpts")
        }

        if (length(idx_can) > 0) {
          gt$layout$l[idx_can] <- 2
          gt$layout$r[idx_can] <- 2
          gt$grobs[[idx_can]]$x <- grid::unit(1, "npc") - grid::unit(6, "bigpts")
          gt$grobs[[idx_can]]$hjust <- 1
        }

        w_rn_actual <- grid::grobWidth(gt$grobs[[idx_rn]]) + grid::unit(12, "bigpts")
        w_rn_min <- grid::grobWidth(grid::textGrob("Total Cleaved LysoPL (LPC+LPE+LPI)", gp = grid::gpar(fontsize = fontsize_row))) + grid::unit(12, "bigpts")
        w_rn <- grid::unit.pmax(w_rn_actual, w_rn_min)
        gt$widths[1] <- grid::unit(8, "bigpts")
        gt$widths[2] <- w_rn
        gt$widths[4] <- grid::unit(22, "bigpts")

        other_cols <- setdiff(seq_along(gt$widths), 3)
        rem_w <- grid::unit(1, "npc") - grid::unit(6, "bigpts")
        for (oc in other_cols) {
          rem_w <- rem_w - gt$widths[oc]
        }
        gt$widths[3] <- rem_w
      }

      if (length(idx_main) > 0) {
        gt$layout$l[idx_main] <- 2
        gt$layout$r[idx_main] <- ncol(gt)
        gt$grobs[[idx_main]]$x <- grid::unit(0, "npc")
        gt$grobs[[idx_main]]$hjust <- 0
        gt$grobs[[idx_main]]$gp$fontsize <- 12
      }

      # Ensure generous vertical separation between main title bar and top PUFA Cascade / legend bar
      if (length(gt$heights) >= 2) {
        gt$heights[2] <- grid::unit(1.2, "lines")
      }

      leg_colors <- pheatmap_args$color
      leg_labels <- pheatmap_args$legend_labels

      leg_title <- grid::textGrob(
        as.character(leg_title_text),
        x = 0.5, y = 0.9, just = "center",
        gp = grid::gpar(fontsize = 12, fontface = "bold", col = "black")
      )

      num_colors <- length(leg_colors)
      rect_w <- 0.8 / num_colors
      x_positions <- seq(0.1, 0.9 - rect_w, length.out = num_colors)
      label_x_pos <- seq(0.1, 0.9, length.out = length(leg_labels))

      leg_text <- grid::textGrob(
        as.character(leg_labels),
        x = label_x_pos, y = 0.75, just = "center",
        gp = grid::gpar(fontsize = 10, fontface = "plain", col = "black")
      )

      leg_rects <- grid::rectGrob(
        x = x_positions, y = 0.6, width = rect_w, height = 0.15,
        just = c("left", "center"),
        gp = grid::gpar(col = NA, fill = as.character(leg_colors))
      )

      leg_grob <- grid::gTree(children = grid::gList(leg_title, leg_text, leg_rects))

      gt <- gtable::gtable_add_rows(gt, grid::unit(0.8, "lines"), 0)
      gt <- gtable::gtable_add_rows(gt, grid::unit(8.0, "lines"), -1)

      matrix_row_idx <- which(gt$layout$name == "matrix")
      if (length(matrix_row_idx) > 0) {
        t_mat <- gt$layout$t[matrix_row_idx[1]]
        gt$heights[t_mat] <- gt$heights[t_mat] - grid::unit(10.0, "lines")
      }

      matrix_col <- gt$layout$l[gt$layout$name == "matrix"]
      if (length(matrix_col) == 0) matrix_col <- 3

      gt <- gtable::gtable_add_grob(
        gt, leg_grob,
        t = nrow(gt), l = matrix_col[1], b = nrow(gt), r = matrix_col[1],
        name = "custom_horizontal_legend", clip = "off"
      )
      ht$gtable <- gt
    }

    list(ht = ht, data = r_mat, p_data = p_mat, ann_colors = ann_colors)
  }

  global_mediator_coupling_ui <- function(id) {
    ns <- shiny::NS(id)
    shiny::tagList(
      bslib::layout_sidebar(
        fillable = FALSE,
        sidebar = bslib::sidebar(
          width = 350,
          open = "desktop",
          bslib::accordion(
            open = c("0. Precursor & Mediator Scope", "2. Heatmap Settings"),
            multiple = TRUE,

            # Panel 0: Precursor & Mediator Scope (mirrors 0. Sample Grouping & Nomenclature in Module 4)
            bslib::accordion_panel(
              "0. Precursor & Mediator Scope",
              icon = shiny::icon("layer-group"),
              shiny::selectInput(
                ns("precursor_mode"),
                shiny::tags$span(
                  "Precursor Granularity (Rows, L1):",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Selects how Global Lipidomics membrane precursors (L1) are represented on heatmap rows: 13 Biochemical Precursor Pools (AA/EPA/DHA-PL, PI-AA, LysoPLs, Lands Ratio), Condensed Global Lipid Subclasses, or Top 25 Variable PUFA-PL & LysoPL Species."
                  )
                ),
                choices = c(
                  "Biochemical Precursor Pools (13 Reservoirs)" = "pools",
                  "Global Lipid Main Classes (Condensed L1)"    = "subclasses",
                  "Top 25 PUFA-PL & LysoPL Species (L1)"        = "species"
                ),
                selected = "pools",
                width = "100%"
              ),
              shiny::selectInput(
                ns("mediator_cascade_filter"),
                shiny::tags$span(
                  "Mediator Cascade Filter (Columns, L2):",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Filters bioactive lipid mediator columns (L2) to all cascades or to a specific enzymatic cascade (AA 20:4, EPA 20:5, or DHA 22:6)."
                  )
                ),
                choices = c(
                  "All Bioactive Mediators (AA + EPA + DHA)" = "all",
                  "Arachidonic Acid Cascade (AA 20:4)"       = "AA",
                  "Eicosapentaenoic Acid Cascade (EPA 20:5)" = "EPA",
                  "Docosahexaenoic Acid Cascade (DHA 22:6)"  = "DHA"
                ),
                selected = "all",
                width = "100%"
              ),
              shiny::hr(),
              shiny::radioButtons(
                ns("cor_method"),
                shiny::tags$span(
                  "Correlation Estimator:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Spearman rank-order correlation (rho) is robust to non-linear enzymatic mobilization; Pearson (r) measures linear proportionality."
                  )
                ),
                choices = c(
                  "Spearman Rank Correlation (rho)" = "spearman",
                  "Pearson Linear Correlation (r)"  = "pearson"
                ),
                selected = "spearman"
              ),
              shiny::radioButtons(
                ns("sig_metric"),
                shiny::tags$span(
                  "Significance Testing Mode:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Chooses whether cell stars (*, **, ***) and the Filtered Heatmap threshold use unadjusted two-tailed P-values or Benjamini-Hochberg FDR."
                  )
                ),
                choices = c(
                  "Raw Two-Tailed P-Value (p < 0.05)" = "pval",
                  "Benjamini-Hochberg Adjusted FDR"   = "fdr"
                ),
                selected = "pval"
              ),
              shiny::uiOutput(ns("cohort_subset_selectors_ui"))
            ),

            # Panel 1: Row & Column Annotations (mirrors 1. Column Annotation in Module 4)
            bslib::accordion_panel(
              "1. Row & Column Annotation",
              icon = shiny::icon("pen-to-square"),
              shiny::checkboxInput(
                ns("activateColAnnotation"),
                shiny::tags$span(
                  "Activate Column Annotation (Cascade & Family)",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Annotates each bioactive mediator column by its upstream PUFA substrate cascade (AA 20:4, EPA 20:5, DHA 22:6) and enzymatic oxylipin/SPM family (Prostanoid, Leukotriene, Lipoxin, HETE, HEPE, Resolvin, Protectin, Maresin)."
                  )
                ),
                value = TRUE
              ),
              shiny::checkboxInput(
                ns("activateRowAnnotation"),
                shiny::tags$span(
                  "Activate Row Annotation (Precursor Category)",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Annotates each membrane precursor row by its structural phospholipid class or biochemical reservoir category."
                  )
                ),
                value = TRUE
              )
            ),

            # Panel 2: Heatmap Settings (mirrors 2. Heatmap Settings in Module 4)
            bslib::accordion_panel(
              "2. Heatmap Settings",
              icon = shiny::icon("sliders"),
              shiny::radioButtons(
                ns("sortMode"),
                shiny::tags$span(
                  "Row & Column Sorting Mode:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Staircase Sort orders membrane precursors along the diagonal according to their dominant correlated mediator cascade; Hierarchical Clustering groups rows and columns by correlation profile similarity; Canonical Order preserves the biochemical AA -> EPA -> DHA sequence."
                  )
                ),
                choices = c(
                  "Staircase Sort (Class-First Peak Diagonal)" = "staircase",
                  "Hierarchical Clustering (Complete Linkage)" = "hclust",
                  "Canonical Biochemical Order (AA -> EPA -> DHA)" = "canonical"
                ),
                selected = "staircase"
              ),
              shiny::actionButton(
                ns("show_condensed_formulas"),
                "Show Precursor Pool Formulas in Statistics Tab",
                icon = shiny::icon("circle-info"),
                class = "btn-secondary btn-sm w-100 mt-1 mb-2"
              ),
              shiny::hr(),
              shiny::uiOutput(ns("mediatorDisplayColumnSelectorUI")),
              shiny::hr(),
              shiny::radioButtons(
                ns("heatmapScaleMode"),
                shiny::tags$span(
                  "Scaling & Color Mode:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Selects the mathematical transformation of pairwise precursor-mediator correlations: direct correlation coefficient r (-1 to +1), variance-stabilized Fisher Z-transformation atanh(r), or unsigned coupling magnitude |r| (0-100%)."
                  )
                ),
                choiceNames = list(
                  shiny::tags$span("Correlation r (-1 to +1)", bslib::tooltip(shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Displays pairwise correlation coefficients centered at r = 0 (-1 = inverse coupling / substrate depletion, +1 = coordinate precursor-product accumulation).")),
                  shiny::tags$span("Fisher Z (atanh r)", bslib::tooltip(shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Applies Fisher variance-stabilizing transformation z = 0.5 * ln((1+r)/(1-r)) to resolve differences among high-magnitude correlations.")),
                  shiny::tags$span("Absolute |r| (0-100%)", bslib::tooltip(shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Scales absolute correlation strength |r| from 0% to 100% to compare overall coupling intensity irrespective of direction."))
                ),
                choiceValues = c("corr_r", "fisher_z", "abs_r"),
                selected = "corr_r"
              ),
              shiny::checkboxInput(ns("fineTuneColors"), "Custom Colors", FALSE),
              shiny::conditionalPanel(
                "input.fineTuneColors == true && input.heatmapScaleMode != 'abs_r'",
                ns = ns,
                colourpicker::colourInput(ns("gz_low"), "Low (-r / -Z)", "#2166AC"),
                colourpicker::colourInput(ns("gz_mid"), "Mid (0)", "#F7F7F7"),
                colourpicker::colourInput(ns("gz_high"), "High (+r / +Z)", "#B2182B")
              ),
              shiny::conditionalPanel(
                "input.fineTuneColors == true && input.heatmapScaleMode == 'abs_r'",
                ns = ns,
                colourpicker::colourInput(ns("seq_low"), "Low (0%)", "#FFFFCC"),
                colourpicker::colourInput(ns("seq_high"), "High (100%)", "#800026")
              ),
              shiny::selectInput(
                ns("cell_label_mode"),
                shiny::tags$span(
                  "Cell Overlay Format:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Displays statistical significance asterisks (* p < 0.05, ** p < 0.01, *** p < 0.001) or numerical correlation values directly inside each matrix cell."
                  )
                ),
                choices = c(
                  "Significance Stars Only (*, **, ***)"          = "stars",
                  "r Values on Significant Cells Only (p < 0.05)" = "r_sig",
                  "Numeric r Values (All Cells)"                  = "r_only",
                  "None (Clean Heatmap Cells)"                    = "none"
                ),
                selected = "stars",
                width = "100%"
              ),
              shiny::sliderInput(
                ns("cell_text_size"),
                shiny::tags$span(
                  "Cell Font / Star Size:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Adjusts the font size of significance stars or correlation values displayed inside heatmap cells."
                  )
                ),
                min = 6, max = 16, value = 8, step = 1, width = "100%"
              ),
              colourpicker::colourInput(ns("heatmapGridColor"), "Grid Color", "#E2E8F0"),
              shiny::checkboxInput(ns("hideHeatmapRowNames"), "Hide Row Names", FALSE),
              shiny::checkboxInput(ns("showHeatmapGrid"), "Show Grid", FALSE)
            ),

            # Panel 3: Inspect Coupled Pair in Regression & Violin View (mirrors 3. Check Output in Violin View in Module 4)
            bslib::accordion_panel(
              "3. Check Output in Regression & Violin View",
              icon = shiny::icon("chart-line"),
              shiny::p(
                "Select a coupled Precursor (L1) and Mediator (L2) pair or click any row in the Ranked Table to inspect sample-level regression and group violin distributions.",
                class = "text-muted small mb-2"
              ),
              shiny::selectInput(
                ns("scatter_precursor"),
                shiny::tags$span(
                  "Membrane Precursor (L1, X-Axis):",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Selects the membrane phospholipid precursor pool, subclass, or species for Regression and Violin View."
                  )
                ),
                choices = NULL, width = "100%"
              ),
              shiny::selectInput(
                ns("scatter_mediator"),
                shiny::tags$span(
                  "Bioactive Lipid Mediator (L2, Y-Axis):",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Selects the bioactive lipid mediator (oxylipin or SPM) for Regression and Violin View."
                  )
                ),
                choices = NULL, width = "100%"
              ),
              shiny::div(
                class = "d-flex flex-wrap gap-1 mb-2",
                shiny::actionButton(
                  ns("btn_top_sig_pair"),
                  label = shiny::tags$span(shiny::icon("bolt", class = "me-1"), "Top |r| Pair"),
                  class = "btn-sm btn-outline-primary flex-fill fw-semibold"
                ),
                shiny::actionButton(
                  ns("btn_goto_violin"),
                  label = shiny::tags$span(shiny::icon("scale-unbalanced", class = "me-1"), "Violin View"),
                  class = "btn-sm btn-primary flex-fill fw-semibold"
                ),
                shiny::actionButton(
                  ns("btn_goto_regression"),
                  label = shiny::tags$span(shiny::icon("braille", class = "me-1"), "Regression View"),
                  class = "btn-sm btn-outline-secondary flex-fill fw-semibold"
                )
              ),
              shiny::hr(class = "my-2"),
              shiny::checkboxInput(ns("scatter_show_ci"), "Show 95% Confidence Interval Ribbon", value = TRUE),
              shiny::checkboxInput(ns("scatter_show_labels"), "Show Sample IDs on Regression (ggrepel)", value = FALSE),
              shiny::selectInput(
                ns("scatter_facet"),
                "Regression Faceting:",
                choices = c(
                  "Single Unified Panel"            = "none",
                  "Facet by Tissue / Compartment (Group2)" = "Group2",
                  "Facet by Condition (Group1)"      = "Group1"
                ),
                selected = "none", width = "100%"
              ),
              shiny::hr(class = "my-2"),
              shiny::selectInput(
                ns("violin_baseline_group"),
                shiny::tags$span(
                  "Violin Baseline Reference Group:",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Reference group for pairwise Welch's t-test significance brackets (*, **, ***) in Violin View."
                  )
                ),
                choices = NULL, selected = NULL, width = "100%"
              ),
              shiny::checkboxInput(
                ns("show_violin_sig"),
                shiny::tags$span(
                  "Show Significance Bars & Stars (*, **, ***)",
                  bslib::tooltip(
                    shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                    "Displays pairwise Welch's t-test significance brackets comparing each cohort against the baseline reference group."
                  )
                ),
                value = TRUE
              )
            )
          ),
          shiny::actionButton(
            ns("show_stats_detail"),
            shiny::tags$span(
              "Show Statistic Detail",
              bslib::tooltip(
                shiny::icon("circle-info", style = "margin-left: 5px; color: #1D4ED8; cursor: pointer;"),
                "Calculates the statistical details underlying the Precursor x Mediator coupling matrix and displays them in the Statistics Console."
              )
            ),
            icon = shiny::icon("arrow-right-long"),
            class = "btn-info btn-show-stats w-100 mt-3"
          ),
          shiny::tags$button(
            type = "button",
            class = "btn btn-outline-primary btn-sm w-100 mt-2",
            onclick = sprintf("var acc = document.getElementById('%s'); if(acc){ acc.scrollIntoView({behavior:'smooth'}); var btn = acc.querySelector('.accordion-button.collapsed'); if(btn) btn.click(); }", ns("coupling_advanced_aesthetics_accordion")),
            shiny::icon("layer-group"), " Bottom Menu: Advanced Aesthetics"
          )
        ),

        # Main Panel matching Module 4 (per-plot jqui_resizable + render_tab_intro_card + 5 sub-tabs + bottom Advanced Aesthetics accordion)
        shiny::div(
          style = "min-height: 450px; padding-bottom: 12px; margin-bottom: 15px; position: relative;",
          render_tab_intro_card(
            title = "Cross-Lipidome Integration: Precursor Pools x Bioactive Lipid Mediators",
            subtitle = "This module quantifies and clusters cross-layer biochemical mobilization between esterified membrane phospholipid precursor pools (Global Lipidomics, L1) and free oxygenated lipid mediators (Oxylipins & SPMs, L2) across paired samples and experimental groups:",
            bullets = list(
              shiny::tags$li(shiny::tags$strong("Unfiltered Coupling Heatmap:"), " Visualize pairwise correlation coefficients (r or Fisher Z) and clustering patterns across all membrane phospholipid precursor reservoirs (rows) and bioactive lipid mediators (columns) to map global precursor-product mobilization."),
              shiny::tags$li(shiny::tags$strong("Filtered Coupling Heatmap:"), " Focus exclusively on statistically significant precursor-mediator couplings (following the active |r| and P-value / FDR thresholds) to isolate coordinated enzymatic cleavage and oxylipin/SPM synthesis signatures."),
              shiny::tags$li(shiny::tags$strong("Multi-Group & Timecourse Profiles:"), " Compare membrane precursor pools (L1), bioactive mediators (L2), and stoichiometric conversion ratios Log2(L2 / L1) across experimental states/timepoints (Group1) within each tissue (Group2), across tissues for a fixed state, or via within-tissue Delta Log2FC relative to a reference baseline state."),
              shiny::tags$li(shiny::tags$strong("Differential Coupling Rewiring:"), " Quantify how the Precursor (L1) x Mediator (L2) co-regulation matrix rewires (Delta r = r_A - r_B and Fisher-Steiger Z_diff) between any two experimental states/timepoints (Group1) or between any two tissues/compartments (Group2)."),
              shiny::tags$li(shiny::tags$strong("Violin View:"), " Evaluate cohort abundance distributions for the selected Membrane Precursor (L1), Bioactive Mediator (L2), and their Coupled Mobilization Ratio Log2(L2 / L1) with pairwise Welch's t-test significance brackets."),
              shiny::tags$li(shiny::tags$strong("Sample Regression:"), " Inspect sample-level Precursor (L1, X-axis) -> Mediator (L2, Y-axis) linear regression, 95% confidence interval ribbons, and tissue/condition faceting.")
            ),
            collapse_id = ns("intro_collapse")
          ),
          shiny::uiOutput(ns("coupling_status_banner")),
          shiny::div(
            class = "heatmap-card-tabs",
            bslib::navset_card_tab(
              id = ns("coupling_tabs"),
              bslib::nav_panel(
                "Unfiltered Coupling Heatmap",
                icon = shiny::icon("table-cells"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Access:"),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '2. Heatmap Settings', event);", ns("heatmapScaleMode")),
                    title = "Switch between Direct Correlation r, Fisher Z, or Absolute |r| (0-100%)",
                    shiny::icon("sliders"), "Scaling Mode (r / Fisher Z / |r|)"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '0. Precursor & Mediator Scope', event);", ns("precursor_mode")),
                    title = "Switch between 13 Precursor Pools, Condensed Subclasses, or Top 25 PUFA Species",
                    shiny::icon("layer-group"), "Precursor Granularity (Pools / Classes / Species)"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '2. Heatmap Settings', event);", ns("sortMode")),
                    title = "Switch between Staircase Sort, Hierarchical Clustering, or Canonical Order",
                    shiny::icon("arrow-down-wide-short"), "Sorting Mode (Staircase / HClust)"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("var acc = document.getElementById('%s'); if(acc){ acc.scrollIntoView({behavior:'smooth'}); var btn = acc.querySelector('.accordion-button.collapsed'); if(btn) btn.click(); }", ns("coupling_advanced_aesthetics_accordion")),
                    title = "Bottom Menu: Re-order Precursor rows and Mediator columns via drag & drop below plot",
                    shiny::icon("layer-group"), "Bottom Menu: Advanced Aesthetics"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("Unfiltered Precursor x Mediator Coupling Heatmap", style = "font-size: 1.05rem; color: #1e293b; margin-right: 6px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Quantifies pairwise co-variation between esterified membrane phospholipid precursors (L1, rows) and free bioactive lipid mediators (L2, columns) across paired samples. Positive correlations (red) indicate coordinate precursor-product mobilization or shared pool expansion; negative correlations (blue) reflect substrate reservoir depletion accompanying downstream oxylipin/SPM generation. Asterisks denote statistical significance (* p < 0.05, ** p < 0.01, *** p < 0.001)."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-unfiltered-pill",
                        shiny::textOutput(ns("unfiltered_summary_text"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadUnfilteredMatrixCSV"), "CSV (Matrix)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadUnfilteredPairsCSV"), "CSV (Pairs)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadUnfilteredHeatmapPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.82rem; min-height: 40px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$span(
                            class = "d-flex align-items-center justify-content-center rounded bg-primary-subtle text-primary",
                            style = "width: 22px; height: 22px; font-size: 11px; flex-shrink: 0;",
                            shiny::icon("table-cells")
                          ),
                          shiny::tags$span(
                            class = "text-secondary fw-medium",
                            "Displaying complete Precursor (L1) x Mediator (L2) coupling matrix. Focus on statistically significant pairs via:"
                          ),
                          shiny::actionButton(
                            ns("btn_switch_to_filtered_inline"),
                            label = shiny::tags$span(shiny::icon("filter", class = "me-1"), "Switch to Filtered Heatmap"),
                            class = "btn btn-sm btn-outline-primary py-0 px-2.5 shadow-xs",
                            style = "height: 28px; font-size: 0.78rem; font-weight: 600;"
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 1080px;",
                        shiny::plotOutput(ns("unfilteredCouplingPlot"), height = "750px")
                      )
                    ),
                    shiny::uiOutput(ns("unfiltered_coupling_stat_note"))
                  )
                )
              ),
              bslib::nav_panel(
                "Filtered Coupling Heatmap",
                icon = shiny::icon("filter"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Access:"),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '0. Precursor & Mediator Scope', event);", ns("sig_metric")),
                    title = "Switch between Raw Two-Tailed P-Value and Benjamini-Hochberg FDR",
                    shiny::icon("check-double"), "Significance Mode (Raw P / BH-FDR)"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '2. Heatmap Settings', event);", ns("heatmapScaleMode")),
                    title = "Adjust Heatmap Scaling (Correlation r, Fisher Z, Absolute |r|) & Palette",
                    shiny::icon("palette"), "Heatmap Settings & Scaling"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("var acc = document.getElementById('%s'); if(acc){ acc.scrollIntoView({behavior:'smooth'}); var btn = acc.querySelector('.accordion-button.collapsed'); if(btn) btn.click(); }", ns("coupling_advanced_aesthetics_accordion")),
                    title = "Bottom Menu: Re-order Precursor rows and Mediator columns via drag & drop below plot",
                    shiny::icon("layer-group"), "Bottom Menu: Advanced Aesthetics"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("Filtered Significant Precursor x Mediator Coupling Heatmap", style = "font-size: 1.05rem; color: #1e293b; margin-right: 6px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Isolates the subset of membrane phospholipid precursors (L1, rows) and bioactive lipid mediators (L2, columns) sharing at least one statistically significant coupling passing the active |r| and P-value / FDR cutoffs to highlight dominant enzymatic mobilization pathways."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-filtered-pill",
                        shiny::textOutput(ns("filtered_summary_text"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadFilteredMatrixCSV"), "CSV (Matrix)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadFilteredHeatmapPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.82rem; min-height: 40px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$span(
                            class = "d-flex align-items-center justify-content-center rounded bg-primary-subtle text-primary",
                            style = "width: 22px; height: 22px; font-size: 11px; flex-shrink: 0;",
                            shiny::icon("sliders")
                          ),
                          shiny::tags$span(
                            class = "text-secondary fw-medium",
                            "Filter significant Precursor x Mediator blocks by ",
                            shiny::tags$strong(class = "text-dark", "|r|"),
                            " and ",
                            shiny::tags$strong(class = "text-dark", "P / FDR"),
                            ":"
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1 ms-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.80rem;", "|r| >="),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Minimum absolute correlation magnitude |r| required to retain a precursor row and mediator column in the filtered matrix."
                            ),
                            shiny::numericInput(ns("inline_r_cutoff"), label = NULL, value = 0.30, min = 0, max = 0.95, step = 0.05, width = "68px")
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.80rem;", "P / FDR <"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Maximum two-tailed P-value or Benjamini-Hochberg FDR threshold required for statistical significance."
                            ),
                            shiny::numericInput(ns("inline_p_cutoff"), label = NULL, value = 0.05, min = 0.001, max = 1.0, step = 0.01, width = "74px")
                          ),
                          shiny::actionButton(
                            ns("apply_inline_coupling_cutoffs"),
                            "Apply",
                            class = "btn btn-sm btn-primary py-0 px-2 shadow-xs",
                            style = "height: 28px; font-size: 0.78rem; font-weight: 600;"
                          ),
                          shiny::tags$span(
                            class = "threshold-badge badge bg-light text-primary-emphasis border border-primary-subtle rounded-pill px-2.5 py-1 fw-semibold",
                            shiny::textOutput(ns("filtered_threshold_badge_text"), inline = TRUE)
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 1080px;",
                        shiny::plotOutput(ns("filteredCouplingPlot"), height = "750px")
                      )
                    ),
                    shiny::uiOutput(ns("filtered_coupling_stat_note"))
                  )
                )
              ),
              bslib::nav_panel(
                "Multi-Group & Timecourse Profiles",
                icon = shiny::icon("layer-group"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Presets:"),
                  shiny::actionButton(
                    ns("btn_mg_preset_niche_time"),
                    label = shiny::tags$span(shiny::icon("timeline", class = "me-1"), "States / Timecourse per Compartment (Group2 -> Group1)"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_mg_preset_state_bones"),
                    label = shiny::tags$span(shiny::icon("layer-group", class = "me-1"), "Compare Compartments per State (Group1 -> Group2)"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_mg_preset_delta_baseline"),
                    label = shiny::tags$span(shiny::icon("scale-balanced", class = "me-1"), "Within-Compartment Delta Log2FC vs Baseline"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_mg_preset_ratios"),
                    label = shiny::tags$span(shiny::icon("divide", class = "me-1"), "Stoichiometric Conversion Ratios Log2(L2 / L1)"),
                    class = "btn-quick-access"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("Multi-Group & Timecourse Profiles: Precursor Pools (L1), Mediators (L2) & Conversion Ratios", style = "font-size: 1.05rem; color: #1e293b; margin-right: 6px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Compares membrane phospholipid precursor pools (L1), bioactive lipid mediators (L2), or stoichiometric conversion ratios Log2(L2 / L1) across experimental states/timepoints (Group1) and tissues/compartments (Group2). Asterisks (* p < 0.05, ** p < 0.01, *** p < 0.001) indicate two-tailed Welch's t-test significance relative to the selected Reference State within each compartment."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-unfiltered-pill",
                        shiny::textOutput(ns("multigroup_summary_text"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadMultigroupMatrixCSV"), "CSV (Matrix)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadMultigroupStatsCSV"), "CSV (Group Stats)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadMultigroupHeatmapPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.81rem; min-height: 44px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Columns:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Choose how experimental cohorts are ordered along the heatmap columns: within each tissue across states/timepoints (Group2 -> Group1), within each state across tissues (Group1 -> Group2), or pooled by Group1 or Group2."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_col_lens"),
                                label = NULL,
                                choices = c(
                                  "Within Each Tissue Across States/Time (Group2 -> Group1)" = "niche_first",
                                  "Within Each State Across Tissues (Group1 -> Group2)"      = "state_first",
                                  "States / Timecourse Only (Group1 Pooled)"                 = "group1_pooled",
                                  "Tissues / Compartments Only (Group2 Pooled)"              = "group2_pooled"
                                ),
                                selected = "niche_first",
                                width = "315px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Rows:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select the biochemical feature layer displayed as heatmap rows: Joint Precursor Pools (L1) + Mediators (L2), Stoichiometric Conversion Ratios Log2(L2 / L1), Membrane Precursor Pools Only (L1), or Bioactive Mediators Only (L2)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_row_layer"),
                                label = NULL,
                                choices = c(
                                  "Joint Precursor Pools (L1) + Mediators (L2)"        = "joint_l1_l2",
                                  "Conversion Ratios Log2(Mediator L2 / Precursor L1)" = "conversion_ratios",
                                  "Membrane Precursor Pools Only (L1)"                 = "l1_only",
                                  "Bioactive Lipid Mediators Only (L2)"                = "l2_only"
                                ),
                                selected = "joint_l1_l2",
                                width = "270px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Scale:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Choose whether color intensity encodes row-standardized Z-scores across all displayed cohort groups or within-tissue differential shifts (Delta Log2FC) relative to the selected Ref State."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_scale_mode"),
                                label = NULL,
                                choices = c(
                                  "Row Z-Score (-2.5 to +2.5 SD)"           = "zscore_row",
                                  "Within-Tissue Delta Log2FC vs Ref State" = "delta_log2fc"
                                ),
                                selected = "zscore_row",
                                width = "225px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Ref State:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Reference Condition / Timepoint (Group1 baseline, e.g. Baseline or Control) used to compute within-tissue Delta Log2FC shifts and two-tailed Welch's t-test significance stars (* p < 0.05, ** p < 0.01, *** p < 0.001)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("mg_ref_state"), label = NULL, choices = c("Baseline" = "Baseline"), selected = "Baseline", width = "125px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Tissue Filter:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Filter the profile heatmap to a single Tissue / Compartment (Group2) to inspect its state/timecourse trajectory in isolation, or keep 'All Tissues' to compare all compartments side by side."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_focus_group2"),
                                label = NULL,
                                choices = c("All Tissues" = "ALL"),
                                selected = "ALL",
                                width = "125px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "State Filter:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Filter the profile heatmap to a single Condition / Timepoint (Group1) to compare tissues/compartments within that state alone, or keep 'All States' to view the full trajectory."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_focus_group1"),
                                label = NULL,
                                choices = c("All States" = "ALL"),
                                selected = "ALL",
                                width = "125px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Row Sort:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Order rows by Canonical Biochemical Cascade (AA -> EPA -> DHA), Peak Cohort Diagonal (staircase sorting by peak group), or Hierarchical Clustering (complete linkage)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("mg_row_sort"),
                                label = NULL,
                                choices = c(
                                  "Canonical Cascade"       = "canonical",
                                  "Peak Cohort Diagonal"    = "peak_group",
                                  "Hierarchical Clustering" = "hclust"
                                ),
                                selected = "canonical",
                                width = "145px"
                              )
                            )
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 1080px;",
                        shiny::plotOutput(ns("multigroupProfilePlot"), height = "750px")
                      )
                    ),
                    shiny::uiOutput(ns("multigroup_profile_stat_note"))
                  )
                )
              ),
              bslib::nav_panel(
                "Differential Coupling Rewiring",
                icon = shiny::icon("code-compare"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Contrasts:"),
                  shiny::actionButton(
                    ns("btn_rewire_resolution"),
                    label = shiny::tags$span(shiny::icon("code-branch", class = "me-1"), "Late vs Early State (Group1)"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_rewire_pdac"),
                    label = shiny::tags$span(shiny::icon("disease", class = "me-1"), "Perturbed vs Basal (Group1)"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_rewire_acute"),
                    label = shiny::tags$span(shiny::icon("fire", class = "me-1"), "Primary Contrast (Group1)"),
                    class = "btn-quick-access"
                  ),
                  shiny::actionButton(
                    ns("btn_rewire_niche"),
                    label = shiny::tags$span(shiny::icon("layer-group", class = "me-1"), "Tissue / Compartment Contrast (Group2)"),
                    class = "btn-quick-access"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("1. Differential Precursor x Mediator Coupling Rewiring Heatmap (Group A vs Group B)", style = "font-size: 1.05rem; color: #1e293b; margin-right: 6px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Quantifies how pairwise Precursor (L1) x Mediator (L2) correlations rewire between Focal Group A and Reference Group B (Delta r = r_A - r_B and Fisher-Steiger variance-stabilized Z_diff test). Red cells indicate couplings that strengthen or turn positive in Group A relative to Group B; blue cells indicate couplings that weaken, invert, or shift toward substrate depletion in Group A."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-filtered-pill",
                        shiny::textOutput(ns("rewiring_summary_text"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadRewiringMatrixCSV"), "CSV (Delta Matrix)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadRewiringPairsCSV"), "CSV (Rewired Pairs)", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadRewiringHeatmapPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.81rem; min-height: 44px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Contrast Axis:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select whether to compare Precursor x Mediator correlation matrices between two States / Timepoints (Group1) or between two Tissues / Compartments (Group2)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("rewire_axis"),
                                label = NULL,
                                choices = c(
                                  "Compare Two States / Timepoints (Group1)"      = "Group1",
                                  "Compare Two Tissues / Compartments (Group2)"   = "Group2"
                                ),
                                selected = "Group1",
                                width = "265px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-primary", style = "font-size: 0.78rem; white-space: nowrap;", "Focal Group A:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Focal experimental group (Group A) whose correlation matrix r_A is contrasted against Reference Group B (Delta r = r_A - r_B)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("rewire_group_a"), label = NULL, choices = c("Treated" = "Treated"), selected = "Treated", width = "140px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "vs Ref Group B:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Reference baseline group (Group B) subtracted from Focal Group A (Delta r = r_A - r_B)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("rewire_group_b"), label = NULL, choices = c("Baseline" = "Baseline"), selected = "Baseline", width = "140px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Context Filter:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Optionally restrict the Group A vs Group B comparison to a specific orthogonal subgroup (e.g. a single tissue when comparing states, or a single state when comparing tissues; requires N >= 3 per group)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("rewire_context_filter"),
                                label = NULL,
                                choices = c("All Orthogonal Groups (Pooled)" = "ALL"),
                                selected = "ALL",
                                width = "205px"
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Metric:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Display either the direct correlation shift Delta r = r_A - r_B or the Fisher-Steiger variance-stabilized Z_diff score = [atanh(r_A) - atanh(r_B)] / sqrt[1/(n_A - 3) + 1/(n_B - 3)]."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("rewire_scale_mode"),
                                label = NULL,
                                choices = c(
                                  "Delta r (r_A - r_B)"          = "delta_r",
                                  "Fisher-Steiger Z_diff Score" = "fisher_diff_z"
                                ),
                                selected = "delta_r",
                                width = "190px"
                              )
                            )
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 1080px;",
                        shiny::plotOutput(ns("differentialRewiringPlot"), height = "750px")
                      )
                    ),
                    shiny::uiOutput(ns("differential_rewiring_stat_note"))
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  full_screen = TRUE,
                  class = "mt-3 border-0 shadow-xs",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::icon("code-compare", class = "text-primary me-1"),
                      shiny::tags$strong("2. Ranked Differential Coupling Rewiring Table (Click Any Row to Inspect in Violin or Regression View)", style = "font-size: 0.96rem; color: #1e293b;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                        "Ranks all Membrane Precursor (L1) x Bioactive Mediator (L2) pairs by absolute coupling shift |Delta r| between Group A and Group B, reporting r(Group A), r(Group B), Delta r, Fisher-Steiger Z_diff, two-tailed P_diff, and Rewiring Regime. Click any row to load that pair into Violin View and Sample Regression."
                      )
                    ),
                    shiny::downloadButton(ns("downloadRewiringTableCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0 btn-download-csv")
                  ),
                  bslib::card_body(
                    DT::dataTableOutput(ns("rewiring_ranking_table"))
                  )
                )
              ),
              bslib::nav_panel(
                "Violin View",
                icon = shiny::icon("scale-unbalanced"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Access:"),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '3. Check Output in Regression & Violin View', event);", ns("violin_baseline_group")),
                    title = "Set reference baseline cohort for pairwise significance brackets in Violin View",
                    shiny::icon("flag-checkered"), "Baseline Reference Cohort"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '3. Check Output in Regression & Violin View', event);", ns("scatter_precursor")),
                    title = "Select Precursor (L1) and Mediator (L2) pair or jump to Top |r| Pair",
                    shiny::icon("bolt"), "Precursor & Mediator Pair"
                  ),
                  shiny::actionButton(
                    ns("btn_switch_to_regression"),
                    label = shiny::tags$span(shiny::icon("braille", class = "me-1"), "Switch to Sample Regression ->"),
                    class = "btn-quick-access"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("var acc = document.getElementById('%s'); if(acc){ acc.scrollIntoView({behavior:'smooth'}); var btn = acc.querySelector('.accordion-button.collapsed'); if(btn) btn.click(); }", ns("coupling_advanced_aesthetics_accordion")),
                    title = "Bottom Menu: Re-order Precursor rows and Mediator columns via drag & drop below plot",
                    shiny::icon("layer-group"), "Bottom Menu: Advanced Aesthetics"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle shadow-xs",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("Coupled Cohort Violin Distributions (L1, L2 & Coupled Log2 Ratio)", style = "font-size: 1.05rem; color: #1e293b; margin-right: 4px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Displays 3 square (1:1 aspect ratio) probability density violin distributions and embedded interquartile boxplots comparing the selected membrane phospholipid precursor (L1), bioactive mediator (L2), and their coupled mobilization ratio Log2(L2 / L1) across experimental cohorts, with pairwise Welch's t-test significance brackets (*, **, ***) relative to the selected baseline reference cohort."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-unfiltered-pill",
                        shiny::textOutput(ns("active_pair_summary_text"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadViolinCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadViolinPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.82rem; min-height: 42px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "L1:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select the Membrane Phospholipid Precursor pool, subclass, or species (Layer 1) to inspect."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("inline_scatter_precursor"), label = NULL, choices = character(0), width = "210px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "L2:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select the Bioactive Lipid Mediator / Oxylipin / SPM (Layer 2) to inspect alongside L1."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("inline_scatter_mediator"), label = NULL, choices = character(0), width = "155px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Ref:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Reference baseline cohort used for pairwise two-tailed Welch's t-test significance brackets (*, **, ***) across the three violin panels."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("violin_baseline_group_header"), label = NULL, choices = character(0), width = "155px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1 ms-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem;", "Scale:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Toggle between Log2-transformed abundance/ratio values and linear-scale abundance/ratio values."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::radioButtons(
                                ns("violin_scale_mode"),
                                label = NULL,
                                choices = c("Log2" = "log2", "Linear" = "linear"),
                                selected = "log2",
                                inline = TRUE
                              )
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1 ms-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem;", "Sig:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Display pairwise significance brackets as asterisks (* p < 0.05, ** p < 0.01, *** p < 0.001) or exact numeric P-values."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::radioButtons(
                                ns("violin_sig_display_type"),
                                label = NULL,
                                choices = c("Stars (*)" = "star", "P-val" = "pvalue"),
                                selected = "star",
                                inline = TRUE
                              )
                            )
                          )
                        ),
                        shiny::tags$div(
                          class = "d-flex align-items-center gap-2",
                          shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.80rem; white-space: nowrap;", "Focus Zoom (%):"),
                          bslib::tooltip(
                            shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                            "Proportionally zooms the 3 violin panels in both X and Y while preserving a strict 1:1 square aspect ratio for each violin box."
                          ),
                          shiny::div(
                            style = "width: 155px; margin-bottom: -14px;",
                            shiny::sliderInput(ns("violin_focus_zoom"), label = NULL, min = 50, max = 200, value = 100, step = 5, width = "155px")
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 980px;",
                        shiny::plotOutput(ns("coupling_violin_plot"), height = "430px")
                      )
                    ),
                    shiny::uiOutput(ns("violin_only_stat_note"))
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  full_screen = TRUE,
                  class = "mt-3 border-0 shadow-xs",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::icon("table-list", class = "text-primary me-1"),
                      shiny::tags$strong("Ranked Precursor-Mediator Coupling Table (Click Any Row to Inspect in Violin View)", style = "font-size: 0.96rem; color: #1e293b;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                        "Lists all evaluated membrane precursor (L1) and bioactive mediator (L2) pairs ranked by absolute correlation magnitude |r|, including two-tailed P-values and Benjamini-Hochberg FDR q-values. Click any row to load that pair into the Violin plot above."
                      )
                    ),
                    shiny::downloadButton(ns("downloadTableCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0 btn-download-csv")
                  ),
                  bslib::card_body(
                    DT::dataTableOutput(ns("coupling_ranking_table"))
                  )
                )
              ),
              bslib::nav_panel(
                "Sample Regression",
                icon = shiny::icon("braille"),
                shiny::div(
                  class = "quick-access-strip",
                  shiny::tags$span(class = "quick-access-label", shiny::icon("bolt", class = "text-warning"), "Quick Access:"),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '3. Check Output in Regression & Violin View', event);", ns("scatter_precursor")),
                    title = "Select Precursor (L1) and Mediator (L2) pair or jump to Top |r| Pair",
                    shiny::icon("bolt"), "Precursor & Mediator Pair"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("window.pointToElement && window.pointToElement('#%s', 'plot_controls', '3. Check Output in Regression & Violin View', event);", ns("scatter_facet")),
                    title = "Facet regression plot by Tissue / Compartment (Group2) or Condition (Group1)",
                    shiny::icon("table-columns"), "Regression Faceting"
                  ),
                  shiny::actionButton(
                    ns("btn_switch_to_violin"),
                    label = shiny::tags$span(shiny::icon("scale-unbalanced", class = "me-1"), "<- Switch to Violin View"),
                    class = "btn-quick-access"
                  ),
                  shiny::tags$button(
                    type = "button",
                    class = "btn-quick-access",
                    onclick = sprintf("var acc = document.getElementById('%s'); if(acc){ acc.scrollIntoView({behavior:'smooth'}); var btn = acc.querySelector('.accordion-button.collapsed'); if(btn) btn.click(); }", ns("coupling_advanced_aesthetics_accordion")),
                    title = "Bottom Menu: Re-order Precursor rows and Mediator columns via drag & drop below plot",
                    shiny::icon("layer-group"), "Bottom Menu: Advanced Aesthetics"
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  class = "mb-3 border-0 bg-light-subtle shadow-xs",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-2",
                      shiny::tags$strong("Sample-Level Precursor (L1) -> Mediator (L2) Linear Regression", style = "font-size: 1.05rem; color: #1e293b; margin-right: 4px;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
                        "Evaluates sample-level co-variation between the selected membrane phospholipid precursor (L1, X-axis) and free bioactive lipid mediator (L2, Y-axis) across all paired biological samples, overlaid with an ordinary least-squares (OLS) linear regression line, 95% confidence interval ribbon, and two-tailed correlation metrics."
                      ),
                      shiny::tags$span(
                        class = "badge-summary-pill badge-unfiltered-pill",
                        shiny::textOutput(ns("active_pair_summary_text_reg"), inline = TRUE)
                      )
                    ),
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::downloadButton(ns("downloadScatterCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0 btn-download-csv", style = "margin-right: 4px;"),
                      shiny::downloadButton(ns("downloadScatterPDF"), "PDF", class = "btn-sm btn-outline-secondary py-0 btn-download-pdf")
                    )
                  ),
                  bslib::card_body(
                    shiny::tags$div(
                      class = "slate-density-ribbon mb-2 p-1 rounded-lg border shadow-xs bg-light-subtle",
                      style = "border-color: #e2e8f0 !important;",
                      shiny::tags$div(
                        class = "bg-white border rounded px-3 py-1.5 d-flex flex-wrap align-items-center justify-content-between gap-2 shadow-xs",
                        style = "border-color: #e2e8f0 !important; font-size: 0.82rem; min-height: 42px;",
                        shiny::tags$div(
                          class = "d-flex flex-wrap align-items-center gap-2 text-secondary",
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "L1:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select the Membrane Phospholipid Precursor pool, subclass, or species (Layer 1, X-axis)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("inline_reg_precursor"), label = NULL, choices = character(0), width = "210px")
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "L2:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Select the Bioactive Lipid Mediator / Oxylipin / SPM (Layer 2, Y-axis)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(ns("inline_reg_mediator"), label = NULL, choices = character(0), width = "155px")
                            )
                          ),
                          shiny::div(
                            style = "margin-bottom: -12px; margin-left: 4px;",
                            shiny::checkboxInput(
                              ns("inline_scatter_show_ci"),
                              "Show 95% CI Ribbon",
                              value = TRUE
                            )
                          ),
                          shiny::div(
                            style = "margin-bottom: -12px;",
                            shiny::checkboxInput(
                              ns("inline_scatter_show_labels"),
                              "Show Sample IDs (ggrepel)",
                              value = FALSE
                            )
                          ),
                          shiny::tags$div(
                            class = "d-flex align-items-center gap-1",
                            shiny::tags$span(class = "fw-semibold text-secondary", style = "font-size: 0.78rem; white-space: nowrap;", "Faceting:"),
                            bslib::tooltip(
                              shiny::icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                              "Display all paired samples in a single unified regression panel, or facet into separate sub-panels by Tissue / Compartment (Group2) or Condition / Timepoint (Group1)."
                            ),
                            shiny::div(
                              style = "margin-bottom: -14px;",
                              shiny::selectInput(
                                ns("inline_scatter_facet"),
                                label = NULL,
                                choices = c(
                                  "Single Unified Panel"             = "none",
                                  "Facet by Tissue / Compartment (Group2)" = "Group2",
                                  "Facet by Condition (Group1)"      = "Group1"
                                ),
                                selected = "none",
                                width = "210px"
                              )
                            )
                          )
                        )
                      )
                    ),
                    shiny::div(
                      style = "width: 100%; overflow-x: auto;",
                      shiny::div(
                        style = "min-width: 820px;",
                        shiny::plotOutput(ns("coupling_scatter_plot"), height = "500px")
                      )
                    ),
                    shiny::uiOutput(ns("scatter_only_stat_note"))
                  )
                ),
                bslib::card(
                  fill = FALSE,
                  full_screen = TRUE,
                  class = "mt-3 border-0 shadow-xs",
                  bslib::card_header(
                    class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
                    shiny::tags$div(
                      class = "d-flex align-items-center gap-1",
                      shiny::icon("table-list", class = "text-primary me-1"),
                      shiny::tags$strong("Ranked Precursor-Mediator Coupling Table (Click Any Row to Inspect in Sample Regression)", style = "font-size: 0.96rem; color: #1e293b;"),
                      bslib::tooltip(
                        shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                        "Lists all evaluated membrane precursor (L1) and bioactive mediator (L2) pairs ranked by absolute correlation magnitude |r|, including two-tailed P-values and Benjamini-Hochberg FDR q-values. Click any row to load that pair into the Sample Regression plot above."
                      )
                    ),
                    shiny::downloadButton(ns("downloadTableCSVReg"), "CSV", class = "btn-sm btn-outline-secondary py-0 btn-download-csv")
                  ),
                  bslib::card_body(
                    DT::dataTableOutput(ns("coupling_ranking_table_reg"))
                  )
                )
              )
            )
          )
        ),
        bslib::accordion(
          id = ns("coupling_advanced_aesthetics_accordion"),
          open = FALSE,
          class = "mt-3 shadow-sm border border-primary-subtle",
          bslib::accordion_panel(
            "Advanced Aesthetics & Ordering",
            icon = shiny::icon("layer-group"),
            shiny::uiOutput(ns("dragDropOrderingUI"))
          )
        )
      )
    )
  }

  global_mediator_coupling_server <- function(id, shared_data, global_color_map = NULL) {
    shiny::moduleServer(id, function(input, output, session) {
      ns <- session$ns

      rv_cols <- shiny::reactiveValues(hidden = character(0))
      rv_ordering <- shiny::reactiveValues(custom_row = NULL, custom_col = NULL, customize_enabled = FALSE)
      rv_filter <- shiny::reactiveValues(r_cutoff = 0.30, p_cutoff = 0.05)

      # Identify Global Lipidomics (L1) vs Bioactive Mediators (L2)
      split_layers <- shiny::reactive({
        df <- tryCatch(shared_data$data_processed(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(df) || nrow(df) == 0 || !("Lipid_Name" %in% names(df))) return(NULL)
        samp_cols <- setdiff(names(df), "Lipid_Name")
        if (length(samp_cols) < 3) return(NULL)

        lip <- as.character(df$Lipid_Name)
        is_med <- if (exists("is_lipid_mediator_species", mode = "function")) {
          as.logical(is_lipid_mediator_species(lip))
        } else {
          grepl("^(PG[DEFGIJ][123]|6_keto_PG|TX[AB]|LT[BCDE]|6_trans|LX[AB]|15_epi_LX|RvE|RvD|17_epi_RvD|PDX|PD1|NPD1|MaR|Maresin|[0-9]+_HETE|[0-9]+_HEPE|[0-9]+_HDHA|[0-9]+_[0-9]+_diHETE)", lip, ignore.case = TRUE)
        }

        list(
          df = df,
          samp_cols = samp_cols,
          is_med = is_med,
          n_global = sum(!is_med),
          n_med = sum(is_med),
          has_both = (sum(!is_med) > 0 && sum(is_med) > 0)
        )
      })

      # Resilient sample metadata resolver: catches shiny.silent.error from grouped_metadata()
      # and falls back to lexical sample-name parsing when metadata authorization has not fired yet
      resolve_coupling_sample_metadata <- function(samp_cols, shared_data) {
        if (length(samp_cols) == 0) {
          return(data.frame(Sample = character(0), Group1 = character(0), Group2 = character(0), Cohort = character(0), stringsAsFactors = FALSE))
        }

        lex_list <- lapply(as.character(samp_cols), function(nm) {
          toks <- unlist(strsplit(nm, "[_.-]+"))
          toks <- trimws(toks)
          toks <- toks[nzchar(toks)]
          if (length(toks) >= 4L && grepl("^([0-9]+\\.?[0-9]*(h|hr|m|min|d|day)|[tT][0-9]+)$", toks[2L], ignore.case = TRUE)) {
            g1 <- clean_plot_label(paste(toks[1L], toks[2L]))
            g2 <- clean_plot_label(toks[3L])
          } else if (length(toks) >= 2L) {
            g1 <- clean_plot_label(toks[1L])
            g2 <- clean_plot_label(toks[2L])
          } else if (length(toks) == 1L) {
            g1 <- clean_plot_label(toks[1L])
            g2 <- "Unspecified"
          } else {
            g1 <- "Condition"
            g2 <- "Unspecified"
          }
          c(g1 = g1, g2 = g2)
        })
        lex_mat <- do.call(rbind, lex_list)
        lex_g1 <- as.character(lex_mat[, "g1"])
        lex_g2 <- as.character(lex_mat[, "g2"])

        samp_meta <- data.frame(
          Sample = samp_cols,
          Group1 = lex_g1,
          Group2 = lex_g2,
          Cohort = lex_g1,
          stringsAsFactors = FALSE
        )

        meta <- tryCatch(shared_data$grouped_metadata(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(meta) || !is.data.frame(meta) || nrow(meta) == 0) {
          meta <- tryCatch(shared_data$all_metadata(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        }

        dyn_grp <- rep(NA_character_, length(samp_cols))
        if (!is.null(meta) && is.data.frame(meta) && nrow(meta) > 0) {
          meta_s_col <- intersect(c("FullName", "Sample", "SampleID", "Sample_ID"), names(meta))[1]
          meta_samples <- if (!is.na(meta_s_col)) as.character(meta[[meta_s_col]]) else rownames(meta)
          idx <- match(samp_cols, meta_samples)
          if ("Group1" %in% names(meta)) {
            m_g1 <- clean_plot_label(as.character(meta$Group1[idx]))
            valid_g1 <- !is.na(m_g1) & nzchar(m_g1) & !(m_g1 %in% c("Unspecified", "Condition"))
            if (length(unique(m_g1[valid_g1])) >= 2L || length(unique(lex_g1)) < 2L) {
              samp_meta$Group1 <- ifelse(valid_g1, m_g1, lex_g1)
            }
          }
          if ("Group2" %in% names(meta)) {
            m_g2 <- clean_plot_label(as.character(meta$Group2[idx]))
            valid_g2 <- !is.na(m_g2) & nzchar(m_g2) & !(m_g2 %in% c("Unspecified", "Tissue"))
            if (length(unique(m_g2[valid_g2])) >= 2L || length(unique(lex_g2[lex_g2 != "Unspecified"])) < 2L) {
              samp_meta$Group2 <- ifelse(valid_g2, m_g2, lex_g2)
            }
          }
          if ("Dynamic_DE_Group" %in% names(meta)) {
            dyn_grp <- clean_plot_label(as.character(meta$Dynamic_DE_Group[idx]))
          }
        }

        samp_meta$Group1[is.na(samp_meta$Group1) | !nzchar(samp_meta$Group1)] <- "Unspecified"
        samp_meta$Group2[is.na(samp_meta$Group2) | !nzchar(samp_meta$Group2)] <- "Unspecified"

        valid_dyn <- !is.na(dyn_grp) & nzchar(dyn_grp) & !(dyn_grp %in% c("Unspecified", "Cohort", "All Samples"))
        if (length(unique(dyn_grp[valid_dyn])) >= 2L) {
          samp_meta$Cohort <- ifelse(valid_dyn, dyn_grp, samp_meta$Group1)
        } else if (length(unique(samp_meta$Group2[samp_meta$Group2 != "Unspecified"])) > 1L) {
          samp_meta$Cohort <- paste0(samp_meta$Group1, " ", samp_meta$Group2)
        } else {
          samp_meta$Cohort <- samp_meta$Group1
        }

        samp_meta
      }

      # Dynamic cohort subset selectors (Group1 and Group2)
      output$cohort_subset_selectors_ui <- shiny::renderUI({
        sl <- split_layers()
        if (is.null(sl) || length(sl$samp_cols) == 0) return(NULL)
        s_meta <- resolve_coupling_sample_metadata(sl$samp_cols, shared_data)
        if (nrow(s_meta) == 0) return(NULL)

        g1_choices <- c("All Conditions" = "ALL")
        g1_vals <- unique(as.character(s_meta$Group1))
        g1_vals <- g1_vals[!is.na(g1_vals) & nzchar(g1_vals) & g1_vals != "Unspecified"]
        if (length(g1_vals) > 0) g1_choices <- c(g1_choices, stats::setNames(g1_vals, g1_vals))

        g2_choices <- c("All Tissues / Compartments" = "ALL")
        g2_vals <- unique(as.character(s_meta$Group2))
        g2_vals <- g2_vals[!is.na(g2_vals) & nzchar(g2_vals) & g2_vals != "Unspecified"]
        if (length(g2_vals) > 0) g2_choices <- c(g2_choices, stats::setNames(g2_vals, g2_vals))

        shiny::tagList(
          shiny::hr(),
          shiny::selectInput(
            ns("condition_subset"),
            shiny::tags$span(
              "Primary Condition Subset (Group1):",
              bslib::tooltip(
                shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Compute correlations across all experimental conditions or restrict to a single Group1 condition."
              )
            ),
            choices = g1_choices,
            selected = shiny::isolate(input$condition_subset) %||% "ALL",
            width = "100%"
          ),
          shiny::selectInput(
            ns("niche_subset"),
            shiny::tags$span(
              "Tissue / Compartment Subset (Group2):",
              bslib::tooltip(
                shiny::icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Compute correlations across all tissues/compartments or isolate a specific Group2 compartment."
              )
            ),
            choices = g2_choices,
            selected = shiny::isolate(input$niche_subset) %||% "ALL",
            width = "100%"
          )
        )
      })

      # Status banner with 1-click navigation to Coupled Ratios (Violin) and Coupled Biomarkers Table
      output$coupling_status_banner <- shiny::renderUI({
        sl <- split_layers()
        if (is.null(sl) || !sl$has_both) {
          return(
            shiny::div(
              class = "alert alert-warning d-flex align-items-center justify-content-between py-2 px-3 mb-2",
              shiny::div(
                shiny::icon("circle-exclamation", class = "me-2"),
                shiny::tags$strong("Precursor x Mediator Coupling requires both Global Lipidomics and Lipid Mediators."),
                shiny::tags$span(
                  class = "ms-2 small",
                  "Select Global Lipidomics + Lipid Mediators in Data Loading (or upload both workbooks) to activate this workspace."
                )
              )
            )
          )
        }

        pm <- tryCatch(precursor_and_mediator_matrices(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        n_active_samp <- if (!is.null(pm)) length(pm$samp_cols) else length(sl$samp_cols)

        shiny::div(
          class = "d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2 px-3 py-2 rounded",
          style = "background: #f8fafc; border: 1px solid #cbd5e1; border-left: 4px solid #1e40af;",
          shiny::div(
            class = "d-flex align-items-center gap-2 flex-wrap",
            shiny::span(
              class = "badge",
              style = "background: #1e40af; color: #ffffff; font-size: 0.76rem; padding: 4px 8px;",
              shiny::icon("link", class = "me-1"),
              "Cross-Lipidome Integration Active"
            ),
            shiny::span(
              style = "font-size: 0.83rem; font-weight: 600; color: #0f172a;",
              sprintf("%d Global Lipids (L1) x %d Bioactive Mediators (L2) across %d Paired Samples", sl$n_global, sl$n_med, n_active_samp)
            )
          ),
          shiny::div(
            class = "d-flex align-items-center gap-2",
            shiny::tags$button(
              type = "button",
              class = "btn btn-xs btn-outline-primary fw-semibold",
              style = "font-size: 0.76rem; padding: 3px 9px;",
              onclick = "var t = document.querySelector('#main_navbar a[data-value=\"Functional Ratios\"]'); if(t){ t.click(); setTimeout(function(){ if(window.applyFlaDomainLens) window.applyFlaDomainLens('coupled_7'); }, 220); }",
              shiny::icon("scale-unbalanced", class = "me-1"),
              "View 7 Coupled Ratios (Violin)"
            ),
            shiny::tags$button(
              type = "button",
              class = "btn btn-xs btn-outline-secondary fw-semibold",
              style = "font-size: 0.76rem; padding: 3px 9px;",
              onclick = "var t = document.querySelector('#main_navbar a[data-value=\"Volcano Plot\"]'); if(t) t.click();",
              shiny::icon("mountain-sun", class = "me-1"),
              "Coupled Volcano & DE ->"
            )
          )
        )
      })

      # Precursor (L1) and Mediator (L2) matrices + constituent pool details
      precursor_and_mediator_matrices <- shiny::reactive({
        sl <- split_layers()
        shiny::req(sl, sl$has_both)
        df <- sl$df
        samp_cols <- sl$samp_cols

        s_meta <- resolve_coupling_sample_metadata(samp_cols, shared_data)
        if (nrow(s_meta) > 0) {
          if (!is.null(input$condition_subset) && input$condition_subset != "ALL") {
            keep_g1 <- s_meta$Sample[as.character(s_meta$Group1) == input$condition_subset]
            samp_cols <- intersect(samp_cols, keep_g1)
          }
          if (!is.null(input$niche_subset) && input$niche_subset != "ALL") {
            keep_g2 <- s_meta$Sample[as.character(s_meta$Group2) == input$niche_subset]
            samp_cols <- intersect(samp_cols, keep_g2)
          }
        }
        shiny::req(length(samp_cols) >= 3)

        df_med <- df[sl$is_med, c("Lipid_Name", samp_cols), drop = FALSE]
        mat_med <- as.matrix(df_med[, samp_cols, drop = FALSE])
        storage.mode(mat_med) <- "double"
        rownames(mat_med) <- clean_plot_label(as.character(df_med$Lipid_Name))
        keep_m <- apply(mat_med, 1, function(r) {
          fin <- r[is.finite(r)]
          length(fin) >= 3 && stats::sd(fin) > 0
        })
        mat_med <- mat_med[keep_m, , drop = FALSE]

        casc_filter <- input$mediator_cascade_filter %||% "all"
        if (!identical(casc_filter, "all") && nrow(mat_med) > 0) {
          casc_vec <- classify_mediator_cascade(rownames(mat_med))
          keep_casc <- grepl(paste0("^", casc_filter, " "), casc_vec, ignore.case = TRUE)
          if (any(keep_casc)) mat_med <- mat_med[keep_casc, , drop = FALSE]
        }

        df_glob <- df[!sl$is_med, c("Lipid_Name", samp_cols), drop = FALSE]
        pool_details <- build_precursor_pool_details(df_glob, samp_cols)
        mode_sel <- input$precursor_mode %||% "pools"

        if (identical(mode_sel, "species")) {
          lip_g <- as.character(df_glob$Lipid_Name)
          is_pufa_or_lyso <- grepl("20:4|20:5|22:6|18:2|^LPC|^LPE|^LPI", lip_g, ignore.case = TRUE)
          df_sub <- if (sum(is_pufa_or_lyso) >= 5) df_glob[is_pufa_or_lyso, , drop = FALSE] else df_glob
          mat_g <- as.matrix(df_sub[, samp_cols, drop = FALSE])
          storage.mode(mat_g) <- "double"
          raw_species_names <- as.character(df_sub$Lipid_Name)
          rownames(mat_g) <- clean_plot_label(raw_species_names)
          vars <- apply(mat_g, 1, function(r) stats::var(r[is.finite(r)], na.rm = TRUE))
          vars[!is.finite(vars)] <- -1
          ord <- order(vars, decreasing = TRUE)
          top_k <- head(ord[vars[ord] > 0], 25)
          mat_prec <- mat_g[top_k, , drop = FALSE]
          raw_top_names <- raw_species_names[top_k]

          anno <- tryCatch(shared_data$annotationData(), error = function(e) NULL)
          if (!is.null(anno) && "Lipid_Name" %in% names(anno)) {
            row_anno_meta <- anno[match(raw_top_names, anno$Lipid_Name), c("Lipid_Name", "subclass", "hyperclass", "Total_Carbons", "Total_DB"), drop = FALSE]
            row_anno_meta$Lipid_Name <- rownames(mat_prec)
            row_anno_meta$subclass <- clean_plot_label(get_full_class_name(row_anno_meta$subclass %||% "GP_PC"))
          } else {
            row_anno_meta <- data.frame(
              Lipid_Name = rownames(mat_prec),
              subclass = "PUFA-PL / LysoPL Species",
              hyperclass = "GP",
              Total_Carbons = 38,
              Total_DB = 4,
              stringsAsFactors = FALSE
            )
          }
        } else if (identical(mode_sel, "subclasses")) {
          anno <- tryCatch(shared_data$annotationData(), error = function(e) NULL)
          if (!is.null(anno) && all(c("Lipid_Name", "subclass") %in% names(anno))) {
            df_j <- dplyr::left_join(df_glob, anno[, c("Lipid_Name", "subclass", "hyperclass")], by = "Lipid_Name")
            df_j$subclass <- ifelse(is.na(df_j$subclass) | !nzchar(df_j$subclass), "Misc", as.character(df_j$subclass))
            sub_df <- df_j %>%
              dplyr::group_by(subclass) %>%
              dplyr::summarise(dplyr::across(dplyr::all_of(samp_cols), function(x) sum(x, na.rm = TRUE)), .groups = "drop")
            mat_prec <- as.matrix(sub_df[, samp_cols, drop = FALSE])
            storage.mode(mat_prec) <- "double"
            full_names <- clean_plot_label(get_full_class_name(sub_df$subclass))
            rownames(mat_prec) <- full_names
            keep_p <- apply(mat_prec, 1, function(r) {
              fin <- r[is.finite(r)]
              length(fin) >= 3 && stats::sd(fin) > 0
            })
            mat_prec <- mat_prec[keep_p, , drop = FALSE]
            sub_codes <- sub_df$subclass[keep_p]
            row_anno_meta <- data.frame(
              Lipid_Name = rownames(mat_prec),
              subclass = rownames(mat_prec),
              hyperclass = vapply(sub_codes, function(sc) REVERSE_HYPERCLASS_MAP[[sc]] %||% "GP", character(1)),
              Total_Carbons = 36,
              Total_DB = 2,
              stringsAsFactors = FALSE
            )
          } else {
            mat_prec <- pool_details$mat
            rownames(mat_prec) <- clean_plot_label(rownames(mat_prec))
            row_anno_meta <- PRECURSOR_POOL_META[match(rownames(mat_prec), PRECURSOR_POOL_META$Lipid_Name), , drop = FALSE]
          }
        } else {
          mat_prec <- pool_details$mat
          rownames(mat_prec) <- clean_plot_label(rownames(mat_prec))
          row_anno_meta <- PRECURSOR_POOL_META[match(rownames(mat_prec), PRECURSOR_POOL_META$Lipid_Name), , drop = FALSE]
        }

        shiny::req(!is.null(mat_prec), nrow(mat_prec) >= 2, nrow(mat_med) >= 2)
        list(
          mat_prec = mat_prec,
          mat_med = mat_med,
          samp_cols = samp_cols,
          row_anno_meta = row_anno_meta,
          pool_constituents = pool_details$constituents
        )
      })

      # Display Column Selector UI (mirrors heatmapDisplayColumnSelectorUI in Module 4)
      output$mediatorDisplayColumnSelectorUI <- shiny::renderUI({
        pm <- tryCatch(precursor_and_mediator_matrices(), error = function(e) NULL)
        shiny::req(pm)
        cols <- rownames(pm$mat_med)
        current_selected <- setdiff(cols, shiny::isolate(rv_cols$hidden))
        if (length(current_selected) == 0) current_selected <- cols

        shiny::tags$div(
          style = "max-height: 185px; overflow-y: auto; border: 1px solid #e9ecef; padding: 8px 10px; border-radius: 5px;",
          shiny::checkboxGroupInput(
            ns("mediatorDisplayColumns"),
            "Display Mediator Columns (Subset):",
            choices = cols,
            selected = current_selected
          )
        )
      })

      shiny::observeEvent(input$mediatorDisplayColumns, {
        pm <- tryCatch(precursor_and_mediator_matrices(), error = function(e) NULL)
        if (is.null(pm)) return()
        all_cols <- rownames(pm$mat_med)
        sel <- input$mediatorDisplayColumns
        rv_cols$hidden <- setdiff(all_cols, sel)
      }, ignoreNULL = FALSE)

      # Core correlation matrix & sorting calculation
      coupling_cor_results <- shiny::reactive({
        pm <- precursor_and_mediator_matrices()
        shiny::req(pm)

        visible_meds <- setdiff(rownames(pm$mat_med), rv_cols$hidden)
        if (length(visible_meds) < 2) visible_meds <- rownames(pm$mat_med)
        mat_prec <- pm$mat_prec
        mat_med  <- pm$mat_med[visible_meds, , drop = FALSE]

        method <- input$cor_method %||% "spearman"
        if (exists("compute_fast_cor_and_p", mode = "function")) {
          res <- compute_fast_cor_and_p(mat_prec, mat_med, method = method)
          r_mat <- res$r
          p_mat <- res$p
        } else {
          X <- t(mat_prec)
          Y <- t(mat_med)
          r_mat <- stats::cor(X, Y, use = "pairwise.complete.obs", method = method)
          n_s <- nrow(X)
          t_stat <- r_mat * sqrt(pmax(1, n_s - 2) / pmax(1e-12, 1 - r_mat^2))
          p_mat <- 2 * stats::pt(-abs(t_stat), df = pmax(1, n_s - 2))
        }

        fdr_vec <- stats::p.adjust(as.vector(p_mat), method = "BH")
        fdr_mat <- matrix(fdr_vec, nrow = nrow(p_mat), ncol = ncol(p_mat), dimnames = dimnames(p_mat))

        # Apply sorting mode (Staircase Sort from R/utils_vis.R, Hierarchical Clustering, or Canonical)
        sort_mode <- input$sortMode %||% "staircase"
        row_meta <- pm$row_anno_meta[match(rownames(r_mat), pm$row_anno_meta$Lipid_Name), , drop = FALSE]

        if (isTRUE(input$customizeCouplingOrder) && !is.null(input$custom_row_order)) {
          r_ord <- intersect(input$custom_row_order, rownames(r_mat))
          r_ord <- c(r_ord, setdiff(rownames(r_mat), r_ord))
          r_mat <- r_mat[r_ord, , drop = FALSE]
          p_mat <- p_mat[r_ord, , drop = FALSE]
          fdr_mat <- fdr_mat[r_ord, , drop = FALSE]
        } else if (identical(sort_mode, "staircase") && exists("class_first_staircase_sort", mode = "function")) {
          sres <- tryCatch(
            class_first_staircase_sort(
              full_anno_df = row_meta,
              mat_in = r_mat,
              secondary_sort_mode = "class",
              sort_cols = c("subclass", "Total_Carbons", "Total_DB"),
              fixed_class_order = names(PRECURSOR_SUBCLASS_COLORS),
              fixed_origin_order = names(PRECURSOR_HYPERCLASS_COLORS)
            ),
            error = function(e) NULL
          )
          if (!is.null(sres) && length(sres$final_order) == nrow(r_mat)) {
            r_mat <- r_mat[sres$final_order, , drop = FALSE]
            p_mat <- p_mat[sres$final_order, , drop = FALSE]
            fdr_mat <- fdr_mat[sres$final_order, , drop = FALSE]
          }
        } else if (identical(sort_mode, "hclust")) {
          if (nrow(r_mat) >= 2) {
            r_row <- r_mat; r_row[!is.finite(r_row)] <- 0
            row_ord <- tryCatch(stats::hclust(stats::dist(r_row), method = "complete")$order, error = function(e) seq_len(nrow(r_mat)))
            r_mat <- r_mat[row_ord, , drop = FALSE]
            p_mat <- p_mat[row_ord, , drop = FALSE]
            fdr_mat <- fdr_mat[row_ord, , drop = FALSE]
          }
          if (ncol(r_mat) >= 2) {
            r_col <- r_mat; r_col[!is.finite(r_col)] <- 0
            col_ord <- tryCatch(stats::hclust(stats::dist(t(r_col)), method = "complete")$order, error = function(e) seq_len(ncol(r_mat)))
            r_mat <- r_mat[, col_ord, drop = FALSE]
            p_mat <- p_mat[, col_ord, drop = FALSE]
            fdr_mat <- fdr_mat[, col_ord, drop = FALSE]
          }
        }

        if (isTRUE(input$customizeCouplingOrder) && !is.null(input$custom_col_order)) {
          c_ord <- intersect(input$custom_col_order, colnames(r_mat))
          c_ord <- c(c_ord, setdiff(colnames(r_mat), c_ord))
          r_mat <- r_mat[, c_ord, drop = FALSE]
          p_mat <- p_mat[, c_ord, drop = FALSE]
          fdr_mat <- fdr_mat[, c_ord, drop = FALSE]
        }

        sig_mode <- input$sig_metric %||% "pval"
        active_sig_mat <- if (identical(sig_mode, "fdr")) fdr_mat else p_mat

        long_df <- expand.grid(
          Precursor = rownames(r_mat),
          Mediator = colnames(r_mat),
          stringsAsFactors = FALSE
        )
        long_df$Precursor_Category <- row_meta$subclass[match(long_df$Precursor, row_meta$Lipid_Name)]
        long_df$Mediator_Cascade   <- classify_mediator_cascade(long_df$Mediator)
        long_df$Mediator_Family    <- classify_mediator_family(long_df$Mediator)
        long_df$r          <- as.vector(r_mat)
        long_df$p_value    <- as.vector(p_mat)
        long_df$FDR        <- as.vector(fdr_mat)
        long_df$Active_Sig <- as.vector(active_sig_mat)
        long_df$N_Samples  <- length(pm$samp_cols)
        long_df$Stars <- ifelse(
          is.na(long_df$Active_Sig), "",
          ifelse(long_df$Active_Sig < 0.001, "***",
            ifelse(long_df$Active_Sig < 0.01, "**",
              ifelse(long_df$Active_Sig < 0.05, "*", "")
            )
          )
        )

        list(
          r_mat = r_mat,
          p_mat = p_mat,
          fdr_mat = fdr_mat,
          active_sig_mat = active_sig_mat,
          long_df = long_df,
          row_meta = row_meta,
          n_samples = length(pm$samp_cols)
        )
      })

      # Helper to build row & column annotations and colors for pheatmap
      build_coupling_annotations <- function(r_mat, row_meta) {
        row_anno_df <- NULL
        col_anno_df <- NULL
        ann_colors <- list()

        if (isTRUE(input$activateRowAnnotation) && !is.null(row_meta)) {
          rm_ord <- row_meta[match(rownames(r_mat), row_meta$Lipid_Name), , drop = FALSE]
          row_anno_df <- data.frame(
            `Precursor Class` = as.character(rm_ord$subclass),
            check.names = FALSE,
            row.names = rownames(r_mat),
            stringsAsFactors = FALSE
          )
          u_row <- unique(row_anno_df[["Precursor Class"]])
          base_r_cols <- c(PRECURSOR_SUBCLASS_COLORS, get_full_class_name_colors())
          matched_r <- base_r_cols[names(base_r_cols) %in% u_row]
          missing_r <- setdiff(u_row, names(matched_r))
          if (length(missing_r) > 0) {
            fb <- RColorBrewer::brewer.pal(max(3, min(8, length(missing_r))), "Set2")[seq_along(missing_r)]
            names(fb) <- missing_r
            matched_r <- c(matched_r, fb)
          }
          ann_colors[["Precursor Class"]] <- matched_r
        }

        if (isTRUE(input$activateColAnnotation)) {
          med_cols <- colnames(r_mat)
          col_anno_df <- data.frame(
            `Mediator Family` = classify_mediator_family(med_cols),
            `PUFA Cascade`    = classify_mediator_cascade(med_cols),
            check.names = FALSE,
            row.names = med_cols,
            stringsAsFactors = FALSE
          )
          u_fam <- unique(col_anno_df[["Mediator Family"]])
          u_cas <- unique(col_anno_df[["PUFA Cascade"]])
          keep_fam <- union(names(MEDIATOR_FAMILY_COLORS)[names(MEDIATOR_FAMILY_COLORS) != "Other Oxylipin"], u_fam)
          keep_cas <- union(names(MEDIATOR_CASCADE_COLORS)[names(MEDIATOR_CASCADE_COLORS) != "Bioactive Oxylipin"], u_cas)
          ann_colors[["Mediator Family"]] <- MEDIATOR_FAMILY_COLORS[names(MEDIATOR_FAMILY_COLORS) %in% keep_fam]
          ann_colors[["PUFA Cascade"]]    <- MEDIATOR_CASCADE_COLORS[names(MEDIATOR_CASCADE_COLORS) %in% keep_cas]
        }

        list(row_anno_df = row_anno_df, col_anno_df = col_anno_df, ann_colors = ann_colors)
      }

      get_full_class_name_colors <- function() {
        cm <- if (exists("CLASS_MAP_COLORS")) CLASS_MAP_COLORS else character(0)
        if (length(cm) > 0 && exists("get_full_class_name", mode = "function")) {
          names(cm) <- get_full_class_name(names(cm))
        }
        cm
      }

      # 1. Unfiltered Coupling Heatmap Object (pheatmap + gtable)
      unfilteredCouplingHeatmapObj <- shiny::reactive({
        res <- coupling_cor_results()
        shiny::req(res)
        r_mat <- res$r_mat
        p_mat <- res$active_sig_mat

        ann_info <- build_coupling_annotations(r_mat, res$row_meta)
        cor_lbl <- if (identical(input$cor_method %||% "spearman", "pearson")) "Pearson r" else "Spearman rho"
        title_txt <- sprintf(
          "Unfiltered Precursor x Mediator Coupling (%d Precursors x %d Mediators | %s, N = %d)",
          nrow(r_mat), ncol(r_mat), cor_lbl, res$n_samples
        )

        generateCouplingHeatmapObject(
          r_mat = r_mat,
          p_mat = p_mat,
          title_text = title_txt,
          row_anno_df = ann_info$row_anno_df,
          col_anno_df = ann_info$col_anno_df,
          ann_colors = ann_info$ann_colors,
          scale_mode = input$heatmapScaleMode %||% "corr_r",
          fine_tune_colors = isTRUE(input$fineTuneColors),
          colors_diverging = c(input$gz_low %||% "#2166AC", input$gz_mid %||% "#F7F7F7", input$gz_high %||% "#B2182B"),
          colors_sequential = c(input$seq_low %||% "#FFFFCC", input$seq_high %||% "#800026"),
          cell_label_mode = input$cell_label_mode %||% "stars",
          fontsize_row = 9,
          fontsize_col = 8.5,
          fontsize_number = as.numeric(input$cell_text_size %||% 8),
          show_grid = isTRUE(input$showHeatmapGrid),
          grid_color = input$heatmapGridColor %||% "#E2E8F0",
          hide_row_names = isTRUE(input$hideHeatmapRowNames)
        )
      })

      # 2. Filtered Coupling Heatmap Object (only rows & cols with at least 1 significant pair passing |r| >= r_cutoff & P/FDR < p_cutoff)
      filteredCouplingHeatmapObj <- shiny::reactive({
        res <- coupling_cor_results()
        shiny::req(res)
        r_mat <- res$r_mat
        p_mat <- res$active_sig_mat

        r_cut <- as.numeric(rv_filter$r_cutoff %||% 0.30)
        p_cut <- as.numeric(rv_filter$p_cutoff %||% 0.05)

        pass_mask <- !is.na(r_mat) & !is.na(p_mat) & (abs(r_mat) >= r_cut) & (p_mat < p_cut)
        keep_rows <- rowSums(pass_mask, na.rm = TRUE) > 0
        keep_cols <- colSums(pass_mask, na.rm = TRUE) > 0

        shiny::validate(
          shiny::need(
            sum(keep_rows) >= 2 && sum(keep_cols) >= 2,
            sprintf("Fewer than 2 Precursor rows or Mediator columns passed |r| >= %.2f and P < %.3g. Lower the thresholds in the ribbon above.", r_cut, p_cut)
          )
        )

        r_sub <- r_mat[keep_rows, keep_cols, drop = FALSE]
        p_sub <- p_mat[keep_rows, keep_cols, drop = FALSE]

        ann_info <- build_coupling_annotations(r_sub, res$row_meta)
        sig_lbl <- if (identical(input$sig_metric %||% "pval", "fdr")) "FDR" else "P"
        title_txt <- sprintf(
          "Filtered Precursor x Mediator Coupling (%d Precursors x %d Mediators | |r| >= %.2f, %s < %.3g)",
          nrow(r_sub), ncol(r_sub), r_cut, sig_lbl, p_cut
        )

        generateCouplingHeatmapObject(
          r_mat = r_sub,
          p_mat = p_sub,
          title_text = title_txt,
          row_anno_df = ann_info$row_anno_df,
          col_anno_df = ann_info$col_anno_df,
          ann_colors = ann_info$ann_colors,
          scale_mode = input$heatmapScaleMode %||% "corr_r",
          fine_tune_colors = isTRUE(input$fineTuneColors),
          colors_diverging = c(input$gz_low %||% "#2166AC", input$gz_mid %||% "#F7F7F7", input$gz_high %||% "#B2182B"),
          colors_sequential = c(input$seq_low %||% "#FFFFCC", input$seq_high %||% "#800026"),
          cell_label_mode = input$cell_label_mode %||% "stars",
          fontsize_row = 9,
          fontsize_col = 8.5,
          fontsize_number = as.numeric(input$cell_text_size %||% 8),
          show_grid = isTRUE(input$showHeatmapGrid),
          grid_color = input$heatmapGridColor %||% "#E2E8F0",
          hide_row_names = isTRUE(input$hideHeatmapRowNames)
        )
      })

      shiny::observeEvent(input$apply_inline_coupling_cutoffs, {
        if (!is.null(input$inline_r_cutoff) && is.finite(as.numeric(input$inline_r_cutoff))) {
          rv_filter$r_cutoff <- max(0, min(0.95, as.numeric(input$inline_r_cutoff)))
        }
        if (!is.null(input$inline_p_cutoff) && is.finite(as.numeric(input$inline_p_cutoff))) {
          rv_filter$p_cutoff <- max(0.0001, min(1.0, as.numeric(input$inline_p_cutoff)))
        }
      })

      # Violin Focus Zoom (%): proportionally scales width and height while preserving 1:1 square violin facets
      shiny::observeEvent(input$violin_focus_zoom, {
        z <- as.numeric(input$violin_focus_zoom %||% 100)
        if (!is.finite(z)) z <- 100
        z <- max(50, min(200, z))
        new_h <- round(430 * z / 100)
        session$sendCustomMessage(
          "setPlotFocusSize",
          list(
            id = ns("coupling_violin_plot"),
            width = sprintf("%d%%", round(z)),
            height = sprintf("%dpx", new_h)
          )
        )
      }, ignoreInit = TRUE)

      # Trigger immediate resize notification when switching sub-tabs so plots render on first click
      shiny::observeEvent(input$coupling_tabs, {
        session$sendCustomMessage("triggerResizeForActiveTab", list(tab = input$coupling_tabs))
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$btn_switch_to_filtered_inline, {
        bslib::nav_select("coupling_tabs", "Filtered Coupling Heatmap")
      })

      # Build journal statistical note matching Module 4
      build_coupling_journal_note <- function(is_filtered = FALSE) {
        cor_lbl <- if (identical(input$cor_method %||% "spearman", "pearson")) "Pearson linear correlation (r)" else "Spearman rank-order correlation (rho)"
        sig_lbl <- if (identical(input$sig_metric %||% "pval", "fdr")) "Benjamini-Hochberg FDR-adjusted q-values" else "two-tailed Student's t-distribution p-values"
        scale_mode <- input$heatmapScaleMode %||% "corr_r"
        scale_desc <- if (identical(scale_mode, "fisher_z")) {
          "Fisher variance-stabilized Z-transformation z = atanh(r) = 0.5 * ln((1 + r) / (1 - r))"
        } else if (identical(scale_mode, "abs_r")) {
          "absolute coupling magnitude |r| scaled to 0-100%"
        } else {
          "pairwise correlation coefficient r in [-1.0, +1.0]"
        }

        txt <- sprintf(
          "Cross-lipidome mobilization matrix quantifying pairwise %s between esterified membrane phospholipid precursor pools (L1, rows) and free bioactive lipid mediators (L2, columns). Color gradient intensity encodes %s. Significance stars (* p < 0.05, ** p < 0.01, *** p < 0.001) reflect %s. Positive correlations (red) indicate coordinate precursor-product mobilization; negative correlations (blue) indicate substrate pool depletion accompanying oxylipin/SPM generation.",
          cor_lbl, scale_desc, sig_lbl
        )
        if (is_filtered) {
          txt <- paste0(
            sprintf("[Filtered Significant View: |r| >= %.2f, P/FDR < %.3g] ", rv_filter$r_cutoff, rv_filter$p_cutoff),
            txt
          )
        }
        shiny::tags$div(
          style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px;",
          txt
        )
      }

      # Engine 3 & 4: Multi-Group / Timecourse Profiles & Differential Rewiring
      order_group1_canonically <- function(g1_vals) {
        u <- unique(as.character(g1_vals))
        u <- u[!is.na(u) & nzchar(u)]
        if (length(u) <= 1) return(u)
        score_fn <- function(v) {
          if (grepl("^(Baseline|Control|Ctrl|WT|Untreated|Naive|0h|t0|Day 0|d0)", v, ignore.case = TRUE)) return(-1000)
          if (grepl("([0-9]+\\.?[0-9]*)\\s*(min|m)\\b", v, ignore.case = TRUE)) {
            num <- suppressWarnings(as.numeric(sub(".*?([0-9]+\\.?[0-9]*)\\s*(min|m)\\b.*", "\\1", v, ignore.case = TRUE)))
            if (is.finite(num)) return(num / 60)
          }
          if (grepl("([0-9]+\\.?[0-9]*)\\s*(hr|h|hour)", v, ignore.case = TRUE)) {
            num <- suppressWarnings(as.numeric(sub(".*?([0-9]+\\.?[0-9]*)\\s*(hr|h|hour).*", "\\1", v, ignore.case = TRUE)))
            if (is.finite(num)) return(num)
          }
          if (grepl("([0-9]+\\.?[0-9]*)\\s*(day|d|wk|w)\\b", v, ignore.case = TRUE)) {
            num <- suppressWarnings(as.numeric(sub(".*?([0-9]+\\.?[0-9]*)\\s*(day|d|wk|w)\\b.*", "\\1", v, ignore.case = TRUE)))
            if (is.finite(num)) return(num * 24)
          }
          5000
        }
        scores <- vapply(u, score_fn, numeric(1))
        u[order(scores, seq_along(u))]
      }

      full_coupled_dataset <- shiny::reactive({
        sl <- split_layers()
        shiny::req(sl, sl$has_both)
        df <- sl$df
        samp_cols <- sl$samp_cols
        shiny::req(length(samp_cols) >= 3)

        samp_meta <- resolve_coupling_sample_metadata(samp_cols, shared_data)

        df_glob <- df[!sl$is_med, c("Lipid_Name", samp_cols), drop = FALSE]
        pool_details <- build_precursor_pool_details(df_glob, samp_cols)
        mat_l1_raw <- pool_details$mat
        rownames(mat_l1_raw) <- clean_plot_label(rownames(mat_l1_raw))

        df_med <- df[sl$is_med, c("Lipid_Name", samp_cols), drop = FALSE]
        mat_l2_raw <- as.matrix(df_med[, samp_cols, drop = FALSE])
        storage.mode(mat_l2_raw) <- "double"
        rownames(mat_l2_raw) <- clean_plot_label(as.character(df_med$Lipid_Name))
        keep_m <- apply(mat_l2_raw, 1, function(r) {
          fin <- r[is.finite(r)]
          length(fin) >= 3 && stats::sd(fin) > 0
        })
        mat_l2_raw <- mat_l2_raw[keep_m, , drop = FALSE]

        casc_filter <- input$mediator_cascade_filter %||% "all"
        if (!identical(casc_filter, "all") && nrow(mat_l2_raw) > 0) {
          casc_vec <- classify_mediator_cascade(rownames(mat_l2_raw))
          keep_casc <- grepl(paste0("^", casc_filter, " "), casc_vec, ignore.case = TRUE)
          if (any(keep_casc)) mat_l2_raw <- mat_l2_raw[keep_casc, , drop = FALSE]
        }

        to_log2_row <- function(mat, is_l1 = FALSE) {
          out <- mat
          for (i in seq_len(nrow(mat))) {
            v <- as.numeric(mat[i, ])
            rn <- rownames(mat)[i]
            if (any(v < 0, na.rm = TRUE)) {
              out[i, ] <- v
            } else if (is_l1 && grepl("Ratio", rn, ignore.case = TRUE)) {
              out[i, ] <- log2(pmax(v, 1e-6))
            } else {
              out[i, ] <- log2(pmax(0, v) + 1)
            }
          }
          out
        }

        mat_l1_log2 <- to_log2_row(mat_l1_raw, is_l1 = TRUE)
        mat_l2_log2 <- to_log2_row(mat_l2_raw, is_l1 = FALSE)

        # Build Stoichiometric Conversion Ratios Log2(Mediator L2 / Precursor Pool L1)
        canonical_pairs <- list(
          c("PGE2", "PI-AA Pool (cPLA2a 20:4)", "PGE2 / PI-AA Pool (cPLA2a-COX2)"),
          c("PGD2", "PI-AA Pool (cPLA2a 20:4)", "PGD2 / PI-AA Pool (COX Prostanoid)"),
          c("PGF2a", "Membrane AA-PL Pool (20:4)", "PGF2a / AA-PL Pool (COX Prostanoid)"),
          c("TXB2", "Membrane AA-PL Pool (20:4)", "TXB2 / AA-PL Pool (Thromboxane)"),
          c("LTB4", "Membrane AA-PL Pool (20:4)", "LTB4 / AA-PL Pool (5-LOX Leukotriene)"),
          c("6 trans LTB4", "Membrane AA-PL Pool (20:4)", "6 trans LTB4 / AA-PL Pool (5-LOX)"),
          c("LXA4", "Membrane AA-PL Pool (20:4)", "LXA4 / AA-PL Pool (AA Lipoxin SPM)"),
          c("LXB4", "Membrane AA-PL Pool (20:4)", "LXB4 / AA-PL Pool (AA Lipoxin SPM)"),
          c("5 HETE", "Membrane AA-PL Pool (20:4)", "5 HETE / AA-PL Pool (5-LOX Turnover)"),
          c("12 HETE", "PE-PUFA Membrane Pool", "12 HETE / PE-PUFA Pool (12-LOX)"),
          c("15 HETE", "PE-PUFA Membrane Pool", "15 HETE / PE-PUFA Pool (15-LOX)"),
          c("5 15 diHETE", "Membrane AA-PL Pool (20:4)", "5 15 diHETE / AA-PL Pool (Dual LOX)"),
          c("RvE1", "Membrane EPA-PL Pool (20:5)", "RvE1 / EPA-PL Pool (EPA Resolvin E)"),
          c("RvE2", "Membrane EPA-PL Pool (20:5)", "RvE2 / EPA-PL Pool (EPA Resolvin E)"),
          c("RvE4", "Membrane EPA-PL Pool (20:5)", "RvE4 / EPA-PL Pool (EPA Resolvin E)"),
          c("LXA5", "Membrane EPA-PL Pool (20:5)", "LXA5 / EPA-PL Pool (EPA Lipoxin)"),
          c("5 HEPE", "Membrane EPA-PL Pool (20:5)", "5 HEPE / EPA-PL Pool (5-LOX EPA)"),
          c("12 HEPE", "Membrane EPA-PL Pool (20:5)", "12 HEPE / EPA-PL Pool (12-LOX EPA)"),
          c("15 HEPE", "Membrane EPA-PL Pool (20:5)", "15 HEPE / EPA-PL Pool (15-LOX EPA)"),
          c("18 HEPE", "Membrane EPA-PL Pool (20:5)", "18 HEPE / EPA-PL Pool (EPA Pre-SPM)"),
          c("RvD4", "Membrane DHA-PL Pool (22:6)", "RvD4 / DHA-PL Pool (DHA Resolvin D)"),
          c("RvD5", "Membrane DHA-PL Pool (22:6)", "RvD5 / DHA-PL Pool (DHA Resolvin D)"),
          c("PDX", "Membrane DHA-PL Pool (22:6)", "PDX / DHA-PL Pool (DHA Protectin)"),
          c("Maresin 1", "Membrane DHA-PL Pool (22:6)", "Maresin 1 / DHA-PL Pool (DHA Maresin)"),
          c("Maresin 2", "Membrane DHA-PL Pool (22:6)", "Maresin 2 / DHA-PL Pool (DHA Maresin)"),
          c("14 HDHA", "Membrane DHA-PL Pool (22:6)", "14 HDHA / DHA-PL Pool (12-LOX DHA)"),
          c("17 HDHA", "Membrane DHA-PL Pool (22:6)", "17 HDHA / DHA-PL Pool (15-LOX DHA)"),
          c("Cleaved LPI Pool", "PI-AA Pool (cPLA2a 20:4)", "Cleaved LPI / PI-AA Pool (cPLA2a Cleavage)"),
          c("Cleaved LPC Pool", "PC-PUFA Membrane Pool", "Cleaved LPC / PC-PUFA Pool (Lands PC)"),
          c("Cleaved LPE Pool", "PE-PUFA Membrane Pool", "Cleaved LPE / PE-PUFA Pool (Lands PE)")
        )

        ratio_rows <- list()
        ratio_class <- character(0)
        for (cp in canonical_pairs) {
          num_nm <- cp[1]
          den_nm <- cp[2]
          lbl_nm <- cp[3]
          v_num <- if (num_nm %in% rownames(mat_l2_log2)) {
            mat_l2_log2[num_nm, ]
          } else if (num_nm %in% rownames(mat_l1_log2)) {
            mat_l1_log2[num_nm, ]
          } else {
            NULL
          }
          v_den <- if (den_nm %in% rownames(mat_l1_log2)) mat_l1_log2[den_nm, ] else NULL
          if (!is.null(v_num) && !is.null(v_den)) {
            ratio_rows[[lbl_nm]] <- as.numeric(v_num) - as.numeric(v_den)
            ratio_class[[lbl_nm]] <- if (num_nm %in% rownames(mat_l2_log2)) {
              classify_mediator_family(num_nm)
            } else {
              "Lands Cycle LysoPL"
            }
          }
        }
        mat_ratios_log2 <- if (length(ratio_rows) >= 2) {
          m_r <- do.call(rbind, ratio_rows)
          colnames(m_r) <- samp_cols
          m_r
        } else {
          mat_l2_log2
        }

        g1_levels <- order_group1_canonically(samp_meta$Group1)
        g2_levels <- unique(samp_meta$Group2)
        g2_levels <- g2_levels[!is.na(g2_levels) & nzchar(g2_levels)]

        list(
          samp_cols = samp_cols,
          samp_meta = samp_meta,
          g1_levels = g1_levels,
          g2_levels = g2_levels,
          mat_l1_log2 = mat_l1_log2,
          mat_l2_log2 = mat_l2_log2,
          mat_ratios_log2 = mat_ratios_log2,
          ratio_class = ratio_class
        )
      })

      # Sub-Tab 3 Reactive Engine: Multi-Group & Timecourse Profiles
      multigroup_profile_results <- shiny::reactive({
        fcd <- full_coupled_dataset()
        shiny::req(fcd)

        samp_meta <- fcd$samp_meta
        g1_levels <- fcd$g1_levels
        g2_levels <- fcd$g2_levels
        has_g2 <- length(g2_levels) > 1 && !identical(g2_levels, "Unspecified")

        col_lens   <- input$mg_col_lens %||% (if (has_g2) "niche_first" else "group1_pooled")
        focus_g2   <- input$mg_focus_group2 %||% "ALL"
        focus_g1   <- input$mg_focus_group1 %||% "ALL"
        row_layer  <- input$mg_row_layer %||% "joint_l1_l2"
        scale_mode <- input$mg_scale_mode %||% "zscore_row"
        ref_state  <- input$mg_ref_state %||% g1_levels[1]
        if (!(ref_state %in% g1_levels)) ref_state <- g1_levels[1]

        # Select base feature matrix and row class annotations
        if (identical(row_layer, "l1_only")) {
          base_mat <- fcd$mat_l1_log2
          row_class <- PRECURSOR_POOL_META$subclass[match(rownames(base_mat), PRECURSOR_POOL_META$Lipid_Name)]
          row_class[is.na(row_class)] <- "AA Precursor Pool (n-6)"
          layer_label <- "Membrane Precursor Pools (L1)"
        } else if (identical(row_layer, "l2_only")) {
          base_mat <- fcd$mat_l2_log2
          row_class <- classify_mediator_family(rownames(base_mat))
          layer_label <- "Bioactive Lipid Mediators (L2)"
        } else if (identical(row_layer, "conversion_ratios")) {
          base_mat <- fcd$mat_ratios_log2
          row_class <- unname(fcd$ratio_class[rownames(base_mat)])
          row_class[is.na(row_class) | !nzchar(row_class)] <- "Prostanoid (COX)"
          layer_label <- "Stoichiometric Conversion Ratios Log2(L2 / L1)"
        } else {
          m1 <- fcd$mat_l1_log2
          m2 <- fcd$mat_l2_log2
          c1 <- PRECURSOR_POOL_META$subclass[match(rownames(m1), PRECURSOR_POOL_META$Lipid_Name)]
          c1[is.na(c1)] <- "AA Precursor Pool (n-6)"
          c2 <- classify_mediator_family(rownames(m2))
          base_mat <- rbind(m1, m2)
          row_class <- c(c1, c2)
          layer_label <- "Joint Precursor Pools (L1) + Bioactive Mediators (L2)"
        }

        # Filter samples according to optional focus selectors
        keep_idx <- seq_len(nrow(samp_meta))
        if (!identical(focus_g2, "ALL") && focus_g2 %in% samp_meta$Group2) {
          keep_idx <- intersect(keep_idx, which(samp_meta$Group2 == focus_g2))
        }
        if (!identical(focus_g1, "ALL") && focus_g1 %in% samp_meta$Group1) {
          keep_idx <- intersect(keep_idx, which(samp_meta$Group1 == focus_g1))
        }
        shiny::req(length(keep_idx) >= 3)
        sub_meta <- samp_meta[keep_idx, , drop = FALSE]

        # Build ordered cohort groups according to col_lens
        cohort_defs <- list()
        active_g1 <- intersect(g1_levels, unique(sub_meta$Group1))
        active_g2 <- intersect(g2_levels, unique(sub_meta$Group2))

        if (identical(col_lens, "group1_pooled") || !has_g2) {
          for (g1 in active_g1) {
            s_ids <- sub_meta$Sample[sub_meta$Group1 == g1]
            if (length(s_ids) > 0) {
              cohort_defs[[g1]] <- list(
                label = g1,
                g1 = g1,
                g2 = if (!identical(focus_g2, "ALL")) focus_g2 else "All Tissues",
                samples = s_ids,
                ref_samples = sub_meta$Sample[sub_meta$Group1 == ref_state]
              )
            }
          }
        } else if (identical(col_lens, "group2_pooled")) {
          ref_g2 <- active_g2[1]
          for (g2 in active_g2) {
            s_ids <- sub_meta$Sample[sub_meta$Group2 == g2]
            if (length(s_ids) > 0) {
              cohort_defs[[g2]] <- list(
                label = g2,
                g1 = if (!identical(focus_g1, "ALL")) focus_g1 else "All States",
                g2 = g2,
                samples = s_ids,
                ref_samples = sub_meta$Sample[sub_meta$Group2 == ref_g2]
              )
            }
          }
        } else if (identical(col_lens, "state_first")) {
          for (g1 in active_g1) {
            for (g2 in active_g2) {
              s_ids <- sub_meta$Sample[sub_meta$Group1 == g1 & sub_meta$Group2 == g2]
              if (length(s_ids) > 0) {
                lbl <- if (length(active_g1) == 1) g2 else paste0(g1, " - ", g2)
                ref_s <- samp_meta$Sample[samp_meta$Group1 == ref_state & samp_meta$Group2 == g2]
                if (length(ref_s) == 0) ref_s <- samp_meta$Sample[samp_meta$Group1 == ref_state]
                cohort_defs[[lbl]] <- list(
                  label = lbl,
                  g1 = g1,
                  g2 = g2,
                  samples = s_ids,
                  ref_samples = ref_s
                )
              }
            }
          }
        } else {
          # Default: "niche_first" (Within Each Tissue Across States / Timecourse)
          for (g2 in active_g2) {
            for (g1 in active_g1) {
              s_ids <- sub_meta$Sample[sub_meta$Group1 == g1 & sub_meta$Group2 == g2]
              if (length(s_ids) > 0) {
                lbl <- if (length(active_g2) == 1) g1 else paste0(g2, " - ", g1)
                ref_s <- samp_meta$Sample[samp_meta$Group1 == ref_state & samp_meta$Group2 == g2]
                if (length(ref_s) == 0) ref_s <- samp_meta$Sample[samp_meta$Group1 == ref_state]
                cohort_defs[[lbl]] <- list(
                  label = lbl,
                  g1 = g1,
                  g2 = g2,
                  samples = s_ids,
                  ref_samples = ref_s
                )
              }
            }
          }
        }

        shiny::validate(
          shiny::need(length(cohort_defs) >= 2, "At least 2 experimental groups are required for Multi-Group Profile comparison. Broaden the Group1 / Group2 focus filters above.")
        )

        col_names <- names(cohort_defs)
        mean_mat  <- matrix(NA_real_, nrow = nrow(base_mat), ncol = length(cohort_defs), dimnames = list(rownames(base_mat), col_names))
        delta_mat <- matrix(NA_real_, nrow = nrow(base_mat), ncol = length(cohort_defs), dimnames = list(rownames(base_mat), col_names))
        pval_mat  <- matrix(1.0,      nrow = nrow(base_mat), ncol = length(cohort_defs), dimnames = list(rownames(base_mat), col_names))

        for (j in seq_along(cohort_defs)) {
          cd <- cohort_defs[[j]]
          s_grp <- intersect(cd$samples, colnames(base_mat))
          s_ref <- intersect(cd$ref_samples, colnames(base_mat))
          for (i in seq_len(nrow(base_mat))) {
            vg <- as.numeric(base_mat[i, s_grp])
            vg <- vg[is.finite(vg)]
            vr <- as.numeric(base_mat[i, s_ref])
            vr <- vr[is.finite(vr)]
            if (length(vg) > 0) {
              mean_mat[i, j] <- mean(vg, na.rm = TRUE)
            }
            if (length(vg) > 0 && length(vr) > 0) {
              delta_mat[i, j] <- mean(vg, na.rm = TRUE) - mean(vr, na.rm = TRUE)
              if (!identical(s_grp, s_ref) && length(vg) >= 2 && length(vr) >= 2 && (stats::sd(vg) > 0 || stats::sd(vr) > 0)) {
                tt <- suppressWarnings(tryCatch(stats::t.test(vg, vr), error = function(e) NULL))
                if (!is.null(tt) && is.finite(tt$p.value)) {
                  pval_mat[i, j] <- tt$p.value
                }
              }
            }
          }
        }

        # Compute Row Z-score across the displayed cohort group means
        z_mat <- t(apply(mean_mat, 1, function(r) {
          s <- stats::sd(r, na.rm = TRUE)
          m <- mean(r, na.rm = TRUE)
          if (!is.finite(s) || s < 1e-9) return(rep(0, length(r)))
          (r - m) / s
        }))
        dimnames(z_mat) <- dimnames(mean_mat)

        plot_mat <- if (identical(scale_mode, "delta_log2fc")) delta_mat else z_mat

        # Optional row clustering / staircase ordering
        if (identical(input$mg_row_sort %||% "canonical", "hclust") && nrow(plot_mat) >= 3) {
          pm_clean <- plot_mat
          pm_clean[!is.finite(pm_clean)] <- 0
          ord_r <- tryCatch(stats::hclust(stats::dist(pm_clean), method = "complete")$order, error = function(e) seq_len(nrow(plot_mat)))
          plot_mat  <- plot_mat[ord_r, , drop = FALSE]
          mean_mat  <- mean_mat[ord_r, , drop = FALSE]
          delta_mat <- delta_mat[ord_r, , drop = FALSE]
          pval_mat  <- pval_mat[ord_r, , drop = FALSE]
          row_class <- row_class[ord_r]
        } else if (identical(input$mg_row_sort %||% "canonical", "peak_group") && nrow(plot_mat) >= 3) {
          peak_col <- apply(plot_mat, 1, function(r) {
            if (all(!is.finite(r))) return(1L)
            which.max(r)
          })
          ord_r <- order(peak_col, -apply(plot_mat, 1, max, na.rm = TRUE))
          plot_mat  <- plot_mat[ord_r, , drop = FALSE]
          mean_mat  <- mean_mat[ord_r, , drop = FALSE]
          delta_mat <- delta_mat[ord_r, , drop = FALSE]
          pval_mat  <- pval_mat[ord_r, , drop = FALSE]
          row_class <- row_class[ord_r]
        }

        # Build row & column annotation data frames and palettes
        row_anno_df <- data.frame(
          `Biochemical Class` = as.character(row_class),
          check.names = FALSE,
          row.names = rownames(plot_mat),
          stringsAsFactors = FALSE
        )
        all_class_colors <- c(PRECURSOR_SUBCLASS_COLORS, MEDIATOR_FAMILY_COLORS)
        u_rc <- unique(row_anno_df[["Biochemical Class"]])
        rc_map <- all_class_colors[names(all_class_colors) %in% u_rc]
        miss_rc <- setdiff(u_rc, names(rc_map))
        if (length(miss_rc) > 0) {
          fb_rc <- RColorBrewer::brewer.pal(max(3, min(8, length(miss_rc))), "Set2")[seq_along(miss_rc)]
          names(fb_rc) <- miss_rc
          rc_map <- c(rc_map, fb_rc)
        }

        col_g1 <- vapply(cohort_defs, function(x) x$g1, character(1))
        col_g2 <- vapply(cohort_defs, function(x) x$g2, character(1))
        col_anno_df <- data.frame(
          `State / Time (Group1)` = col_g1,
          `Tissue / Compartment (Group2)` = col_g2,
          check.names = FALSE,
          row.names = col_names,
          stringsAsFactors = FALSE
        )

        u_g1 <- unique(col_g1)
        g1_pal_base <- c("#0F766E", "#D97706", "#2563EB", "#DC2626", "#7C3AED", "#059669", "#DB2777", "#4F46E5")
        g1_map <- stats::setNames(g1_pal_base[seq_along(u_g1)], u_g1)

        u_g2 <- unique(col_g2)
        g2_pal_base <- c("#1E293B", "#0284C7", "#B45309", "#6D28D9", "#15803D", "#BE123C", "#334155", "#0369A1")
        g2_map <- stats::setNames(g2_pal_base[seq_along(u_g2)], u_g2)

        ann_colors <- list(
          `Biochemical Class` = rc_map,
          `State / Time (Group1)` = g1_map,
          `Tissue / Compartment (Group2)` = g2_map
        )

        # Long summary table for CSV download
        long_stats <- expand.grid(
          Feature = rownames(plot_mat),
          Cohort_Group = col_names,
          stringsAsFactors = FALSE
        )
        long_stats$Biochemical_Class  <- row_anno_df[long_stats$Feature, "Biochemical Class"]
        long_stats$Group1_State       <- col_anno_df[long_stats$Cohort_Group, "State / Time (Group1)"]
        long_stats$Group2_Compartment <- col_anno_df[long_stats$Cohort_Group, "Tissue / Compartment (Group2)"]
        long_stats$Mean_Log2         <- round(as.vector(mean_mat), 4)
        long_stats$Row_Z_Score       <- round(as.vector(z_mat[rownames(plot_mat), , drop = FALSE]), 4)
        long_stats$Delta_Log2FC_vs_Ref <- round(as.vector(delta_mat), 4)
        long_stats$Welch_P_vs_Ref    <- signif(as.vector(pval_mat), 4)
        long_stats$Reference_State   <- ref_state

        list(
          plot_mat = plot_mat,
          mean_mat = mean_mat,
          delta_mat = delta_mat,
          pval_mat = pval_mat,
          row_anno_df = row_anno_df,
          col_anno_df = col_anno_df,
          ann_colors = ann_colors,
          scale_mode = scale_mode,
          layer_label = layer_label,
          ref_state = ref_state,
          col_lens = col_lens,
          long_stats = long_stats
        )
      })

      multigroupProfileHeatmapObj <- shiny::reactive({
        res <- multigroup_profile_results()
        shiny::req(res)

        scale_lbl <- if (identical(res$scale_mode, "delta_log2fc")) {
          sprintf("Within-Compartment Shift vs %s (Delta Log2FC)", res$ref_state)
        } else {
          sprintf("Row Z-Score Profile (Welch * vs %s)", res$ref_state)
        }
        title_txt <- sprintf(
          "Multi-Group & Timecourse Profile: %s (%d Features x %d Cohort Groups | %s)",
          res$layer_label, nrow(res$plot_mat), ncol(res$plot_mat), scale_lbl
        )

        generateCouplingHeatmapObject(
          r_mat = res$plot_mat,
          p_mat = res$pval_mat,
          title_text = title_txt,
          row_anno_df = if (isTRUE(input$activateRowAnnotation)) res$row_anno_df else NULL,
          col_anno_df = if (isTRUE(input$activateColAnnotation)) res$col_anno_df else NULL,
          ann_colors = res$ann_colors,
          scale_mode = res$scale_mode,
          fine_tune_colors = isTRUE(input$fineTuneColors),
          colors_diverging = c(input$gz_low %||% "#2166AC", input$gz_mid %||% "#F7F7F7", input$gz_high %||% "#B2182B"),
          colors_sequential = c(input$seq_low %||% "#FFFFCC", input$seq_high %||% "#800026"),
          cell_label_mode = input$cell_label_mode %||% "stars",
          fontsize_row = 8.8,
          fontsize_col = 8.8,
          fontsize_number = as.numeric(input$cell_text_size %||% 8),
          show_grid = isTRUE(input$showHeatmapGrid),
          grid_color = input$heatmapGridColor %||% "#E2E8F0",
          hide_row_names = isTRUE(input$hideHeatmapRowNames),
          custom_legend_title = scale_lbl
        )
      })

      # Populate Multi-Group & Differential Rewiring dropdown choices whenever full_coupled_dataset() updates
      shiny::observe({
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd)) return()
        g1_choices <- fcd$g1_levels
        g2_choices <- fcd$g2_levels

        if (length(g1_choices) > 0) {
          cur_ref <- shiny::isolate(input$mg_ref_state)
          sel_ref <- if (!is.null(cur_ref) && cur_ref %in% g1_choices) cur_ref else g1_choices[1]
          shiny::updateSelectInput(session, "mg_ref_state", choices = g1_choices, selected = sel_ref)

          cur_fg1 <- shiny::isolate(input$mg_focus_group1)
          sel_fg1 <- if (!is.null(cur_fg1) && cur_fg1 %in% c("ALL", g1_choices)) cur_fg1 else "ALL"
          shiny::updateSelectInput(session, "mg_focus_group1", choices = c("All States" = "ALL", stats::setNames(g1_choices, g1_choices)), selected = sel_fg1)
        }

        if (length(g2_choices) > 0) {
          cur_fg2 <- shiny::isolate(input$mg_focus_group2)
          sel_fg2 <- if (!is.null(cur_fg2) && cur_fg2 %in% c("ALL", g2_choices)) cur_fg2 else "ALL"
          shiny::updateSelectInput(session, "mg_focus_group2", choices = c("All Tissues" = "ALL", stats::setNames(g2_choices, g2_choices)), selected = sel_fg2)
        }

        sel_axis <- shiny::isolate(input$rewire_axis) %||% "Group1"
        active_lvls <- if (identical(sel_axis, "Group2")) g2_choices else g1_choices
        orth_lvls   <- if (identical(sel_axis, "Group2")) g1_choices else g2_choices

        if (length(active_lvls) >= 2) {
          def_b <- active_lvls[1]
          def_a <- active_lvls[length(active_lvls)]
          cur_a <- shiny::isolate(input$rewire_group_a)
          cur_b <- shiny::isolate(input$rewire_group_b)
          sel_a <- if (!is.null(cur_a) && cur_a %in% active_lvls) cur_a else def_a
          sel_b <- if (!is.null(cur_b) && cur_b %in% active_lvls) cur_b else def_b
          shiny::updateSelectInput(session, "rewire_group_a", choices = active_lvls, selected = sel_a)
          shiny::updateSelectInput(session, "rewire_group_b", choices = active_lvls, selected = sel_b)
        }

        cur_ctx <- shiny::isolate(input$rewire_context_filter)
        sel_ctx <- if (!is.null(cur_ctx) && cur_ctx %in% c("ALL", orth_lvls)) cur_ctx else "ALL"
        shiny::updateSelectInput(
          session,
          "rewire_context_filter",
          choices = c("All Orthogonal Groups (Pooled)" = "ALL", stats::setNames(orth_lvls, orth_lvls)),
          selected = sel_ctx
        )
      })

      shiny::observeEvent(input$btn_mg_preset_niche_time, {
        shiny::updateSelectInput(session, "mg_col_lens", selected = "niche_first")
        shiny::updateSelectInput(session, "mg_focus_group1", selected = "ALL")
      })

      shiny::observeEvent(input$btn_mg_preset_state_bones, {
        shiny::updateSelectInput(session, "mg_col_lens", selected = "state_first")
        shiny::updateSelectInput(session, "mg_focus_group2", selected = "ALL")
      })

      shiny::observeEvent(input$btn_mg_preset_delta_baseline, {
        shiny::updateSelectInput(session, "mg_scale_mode", selected = "delta_log2fc")
        shiny::updateSelectInput(session, "mg_col_lens", selected = "niche_first")
      })

      shiny::observeEvent(input$btn_mg_preset_ratios, {
        shiny::updateSelectInput(session, "mg_row_layer", selected = "conversion_ratios")
      })

      # Sub-Tab 4 Reactive Engine: Differential Coupling Rewiring (Group A vs Group B)
      differential_rewiring_results <- shiny::reactive({
        fcd <- full_coupled_dataset()
        shiny::req(fcd)

        samp_meta <- fcd$samp_meta
        axis_mode <- input$rewire_axis %||% "Group1"
        ctx_filt  <- input$rewire_context_filter %||% "ALL"

        if (identical(axis_mode, "Group2")) {
          avail_lvls <- fcd$g2_levels
          grp_vec <- samp_meta$Group2
          orth_vec <- samp_meta$Group1
        } else {
          avail_lvls <- fcd$g1_levels
          grp_vec <- samp_meta$Group1
          orth_vec <- samp_meta$Group2
        }
        shiny::req(length(avail_lvls) >= 2)

        default_b <- avail_lvls[1]
        default_a <- if (length(avail_lvls) >= 2) {
          avail_lvls[length(avail_lvls)]
        } else {
          avail_lvls[1]
        }

        grp_a <- input$rewire_group_a %||% default_a
        grp_b <- input$rewire_group_b %||% default_b
        if (!(grp_a %in% avail_lvls)) grp_a <- default_a
        if (!(grp_b %in% avail_lvls)) grp_b <- default_b

        keep_orth <- if (!identical(ctx_filt, "ALL") && ctx_filt %in% orth_vec) {
          orth_vec == ctx_filt
        } else {
          rep(TRUE, nrow(samp_meta))
        }

        samps_a <- samp_meta$Sample[grp_vec == grp_a & keep_orth]
        samps_b <- samp_meta$Sample[grp_vec == grp_b & keep_orth]

        shiny::validate(
          shiny::need(
            length(samps_a) >= 3 && length(samps_b) >= 3,
            sprintf("Differential Coupling Rewiring requires at least 3 samples in Focal Group A (%s: N = %d) and Reference Group B (%s: N = %d). Set Context Filter to 'ALL' or select two distinct groups.", grp_a, length(samps_a), grp_b, length(samps_b))
          ),
          shiny::need(
            !identical(grp_a, grp_b),
            "Select two distinct groups (Focal Group A != Reference Group B) to compute Differential Coupling Rewiring."
          )
        )

        mat_l1 <- fcd$mat_l1_log2
        visible_meds <- setdiff(rownames(fcd$mat_l2_log2), rv_cols$hidden)
        if (length(visible_meds) < 2) visible_meds <- rownames(fcd$mat_l2_log2)
        mat_l2 <- fcd$mat_l2_log2[visible_meds, , drop = FALSE]

        method <- input$cor_method %||% "spearman"
        comp_cor <- function(m_x, m_y, s_ids) {
          X <- t(m_x[, s_ids, drop = FALSE])
          Y <- t(m_y[, s_ids, drop = FALSE])
          r_m <- suppressWarnings(stats::cor(X, Y, use = "pairwise.complete.obs", method = method))
          r_m[!is.finite(r_m)] <- 0
          n_s <- length(s_ids)
          t_s <- r_m * sqrt(pmax(1, n_s - 2) / pmax(1e-12, 1 - r_m^2))
          p_m <- 2 * stats::pt(-abs(t_s), df = pmax(1, n_s - 2))
          list(r = r_m, p = p_m, n = n_s)
        }

        res_a <- comp_cor(mat_l1, mat_l2, samps_a)
        res_b <- comp_cor(mat_l1, mat_l2, samps_b)

        delta_r <- res_a$r - res_b$r
        z_a <- atanh(pmin(pmax(res_a$r, -0.992), 0.992))
        z_b <- atanh(pmin(pmax(res_b$r, -0.992), 0.992))
        se_diff <- sqrt(1 / max(1, res_a$n - 3) + 1 / max(1, res_b$n - 3))
        z_diff  <- (z_a - z_b) / se_diff
        p_diff  <- 2 * stats::pnorm(-abs(z_diff))
        fdr_diff <- matrix(stats::p.adjust(as.vector(p_diff), method = "BH"), nrow = nrow(p_diff), ncol = ncol(p_diff), dimnames = dimnames(p_diff))

        row_meta <- PRECURSOR_POOL_META[match(rownames(delta_r), PRECURSOR_POOL_META$Lipid_Name), , drop = FALSE]
        ann_info <- build_coupling_annotations(delta_r, row_meta)

        long_df <- expand.grid(
          Precursor = rownames(delta_r),
          Mediator = colnames(delta_r),
          stringsAsFactors = FALSE
        )
        long_df$Precursor_Class  <- row_meta$subclass[match(long_df$Precursor, row_meta$Lipid_Name)]
        long_df$PUFA_Cascade     <- classify_mediator_cascade(long_df$Mediator)
        long_df$Mediator_Family  <- classify_mediator_family(long_df$Mediator)
        long_df$r_GroupA         <- round(as.vector(res_a$r), 4)
        long_df$r_GroupB         <- round(as.vector(res_b$r), 4)
        long_df$Delta_r          <- round(as.vector(delta_r), 4)
        long_df$Fisher_Z_diff    <- round(as.vector(z_diff), 4)
        long_df$P_diff           <- signif(as.vector(p_diff), 4)
        long_df$BH_FDR_diff      <- signif(as.vector(fdr_diff), 4)
        long_df$Rewiring_Regime  <- ifelse(
          long_df$r_GroupA > 0.25 & long_df$r_GroupB < -0.25,
          sprintf("Sign Switch (+ in %s / - in %s)", grp_a, grp_b),
          ifelse(
            long_df$r_GroupA < -0.25 & long_df$r_GroupB > 0.25,
            sprintf("Sign Switch (- in %s / + in %s)", grp_a, grp_b),
            ifelse(
              long_df$Delta_r >= 0.30,
              sprintf("Gained Positive Coupling in %s", grp_a),
              ifelse(
                long_df$Delta_r <= -0.30,
                sprintf("Gained Inverse/Depletion Coupling in %s", grp_a),
                "Stable / Conserved Coupling"
              )
            )
          )
        )
        long_df <- long_df[order(abs(long_df$Delta_r), decreasing = TRUE), , drop = FALSE]

        list(
          delta_r = delta_r,
          z_diff = z_diff,
          p_diff = p_diff,
          fdr_diff = fdr_diff,
          r_a = res_a$r,
          r_b = res_b$r,
          n_a = res_a$n,
          n_b = res_b$n,
          grp_a = grp_a,
          grp_b = grp_b,
          axis_mode = axis_mode,
          ctx_filt = ctx_filt,
          ann_info = ann_info,
          long_df = long_df
        )
      })

      differentialRewiringHeatmapObj <- shiny::reactive({
        res <- differential_rewiring_results()
        shiny::req(res)

        metric_mode <- input$rewire_scale_mode %||% "delta_r"
        mat_in <- if (identical(metric_mode, "fisher_diff_z")) res$z_diff else res$delta_r
        sig_in <- if (identical(input$sig_metric %||% "pval", "fdr")) res$fdr_diff else res$p_diff

        metric_lbl <- if (identical(metric_mode, "fisher_diff_z")) {
          sprintf("Fisher-Steiger Differential Z (%s vs %s)", res$grp_a, res$grp_b)
        } else {
          sprintf("Differential Coupling Shift Delta r = r(%s) - r(%s)", res$grp_a, res$grp_b)
        }
        ctx_lbl <- if (!identical(res$ctx_filt, "ALL")) sprintf(" | Filter: %s", res$ctx_filt) else ""
        title_txt <- sprintf(
          "Differential Coupling Rewiring: %s (N = %d) vs %s (N = %d)%s",
          res$grp_a, res$n_a, res$grp_b, res$n_b, ctx_lbl
        )

        generateCouplingHeatmapObject(
          r_mat = mat_in,
          p_mat = sig_in,
          title_text = title_txt,
          row_anno_df = res$ann_info$row_anno_df,
          col_anno_df = res$ann_info$col_anno_df,
          ann_colors = res$ann_info$ann_colors,
          scale_mode = metric_mode,
          fine_tune_colors = isTRUE(input$fineTuneColors),
          colors_diverging = c(input$gz_low %||% "#2166AC", input$gz_mid %||% "#F7F7F7", input$gz_high %||% "#B2182B"),
          colors_sequential = c(input$seq_low %||% "#FFFFCC", input$seq_high %||% "#800026"),
          cell_label_mode = input$cell_label_mode %||% "stars",
          fontsize_row = 9,
          fontsize_col = 8.5,
          fontsize_number = as.numeric(input$cell_text_size %||% 8),
          show_grid = isTRUE(input$showHeatmapGrid),
          grid_color = input$heatmapGridColor %||% "#E2E8F0",
          hide_row_names = isTRUE(input$hideHeatmapRowNames),
          custom_legend_title = metric_lbl
        )
      })

      shiny::observeEvent(input$rewire_axis, {
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd)) return()
        lvls <- if (identical(input$rewire_axis, "Group2")) fcd$g2_levels else fcd$g1_levels
        orth <- if (identical(input$rewire_axis, "Group2")) fcd$g1_levels else fcd$g2_levels
        if (length(lvls) >= 2) {
          shiny::updateSelectInput(session, "rewire_group_b", choices = lvls, selected = lvls[1])
          shiny::updateSelectInput(session, "rewire_group_a", choices = lvls, selected = lvls[length(lvls)])
        }
        shiny::updateSelectInput(
          session,
          "rewire_context_filter",
          choices = c("All Orthogonal Groups (Pooled)" = "ALL", stats::setNames(orth, orth)),
          selected = "ALL"
        )
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$btn_rewire_resolution, {
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd)) return()
        lvls <- fcd$g1_levels
        shiny::updateSelectInput(session, "rewire_axis", selected = "Group1")
        g72 <- lvls[grepl("72", lvls, ignore.case = TRUE)][1] %||% lvls[length(lvls)]
        g4  <- lvls[grepl("4h", lvls, ignore.case = TRUE)][1] %||% lvls[1]
        shiny::updateSelectInput(session, "rewire_group_a", choices = lvls, selected = g72)
        shiny::updateSelectInput(session, "rewire_group_b", choices = lvls, selected = g4)
      })

      shiny::observeEvent(input$btn_rewire_pdac, {
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd)) return()
        lvls <- fcd$g1_levels
        shiny::updateSelectInput(session, "rewire_axis", selected = "Group1")
        gp <- lvls[grepl("Treat|Perturb|Chall|Stim", lvls, ignore.case = TRUE)][1] %||% lvls[length(lvls)]
        gb <- lvls[grepl("Base|Ctrl|Control", lvls, ignore.case = TRUE)][1] %||% lvls[1]
        shiny::updateSelectInput(session, "rewire_group_a", choices = lvls, selected = gp)
        shiny::updateSelectInput(session, "rewire_group_b", choices = lvls, selected = gb)
      })

      shiny::observeEvent(input$btn_rewire_acute, {
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd)) return()
        lvls <- fcd$g1_levels
        shiny::updateSelectInput(session, "rewire_axis", selected = "Group1")
        g4 <- lvls[grepl("4h", lvls, ignore.case = TRUE)][1] %||% lvls[min(2, length(lvls))]
        gb <- lvls[grepl("Base|Ctrl|Control", lvls, ignore.case = TRUE)][1] %||% lvls[1]
        shiny::updateSelectInput(session, "rewire_group_a", choices = lvls, selected = g4)
        shiny::updateSelectInput(session, "rewire_group_b", choices = lvls, selected = gb)
      })

      shiny::observeEvent(input$btn_rewire_niche, {
        fcd <- tryCatch(full_coupled_dataset(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(fcd) || length(fcd$g2_levels) < 2) return()
        lvls <- fcd$g2_levels
        shiny::updateSelectInput(session, "rewire_axis", selected = "Group2")
        shiny::updateSelectInput(session, "rewire_group_a", choices = lvls, selected = lvls[1])
        shiny::updateSelectInput(session, "rewire_group_b", choices = lvls, selected = lvls[min(3, length(lvls))])
      })

      # Bottom Accordion: Drag & Drop Ordering UI (mirrors dragDropOrderingUI in Module 4)
      output$dragDropOrderingUI <- shiny::renderUI({
        res <- tryCatch(coupling_cor_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        shiny::req(res)
        row_items <- rownames(res$r_mat)
        col_items <- colnames(res$r_mat)

        shiny::tagList(
          shiny::checkboxInput(
            ns("customizeCouplingOrder"),
            "Enable Custom Drag-and-Drop Row & Column Ordering",
            value = isTRUE(shiny::isolate(input$customizeCouplingOrder))
          ),
          shiny::conditionalPanel(
            condition = "input.customizeCouplingOrder == true",
            ns = ns,
            bslib::layout_columns(
              col_widths = c(6, 6),
              shiny::div(
                shiny::h6("1. Order Precursor Rows (Top to Bottom):", class = "fw-bold text-primary mb-2"),
                sortable::rank_list(
                  text = "",
                  labels = row_items,
                  input_id = ns("custom_row_order")
                )
              ),
              shiny::div(
                shiny::h6("2. Order Mediator Columns (Left to Right):", class = "fw-bold text-primary mb-2"),
                sortable::rank_list(
                  text = "",
                  labels = col_items,
                  input_id = ns("custom_col_order")
                )
              )
            )
          )
        )
      })

      # Summary text badges
      output$unfiltered_summary_text <- shiny::renderText({
        res <- tryCatch(coupling_cor_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(res)) return("Awaiting Combined Dataset")
        sprintf("Displaying %d Precursors x %d Mediators (%d Pairs)", nrow(res$r_mat), ncol(res$r_mat), length(res$r_mat))
      })

      output$filtered_summary_text <- shiny::renderText({
        obj <- tryCatch(filteredCouplingHeatmapObj(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(obj) || is.null(obj$data)) return("Adjust Cutoffs Above")
        sprintf("Displaying %d Significant Precursors x %d Mediators", nrow(obj$data), ncol(obj$data))
      })

      output$multigroup_summary_text <- shiny::renderText({
        res <- tryCatch(multigroup_profile_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(res) || is.null(res$plot_mat)) return("Awaiting Combined Dataset")
        sprintf("%d Features x %d Cohort Groups (Ref: %s)", nrow(res$plot_mat), ncol(res$plot_mat), res$ref_state)
      })

      output$rewiring_summary_text <- shiny::renderText({
        res <- tryCatch(differential_rewiring_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(res) || is.null(res$delta_r)) return("Select Two Groups Above")
        n_sig <- sum(res$p_diff < 0.05, na.rm = TRUE)
        sprintf("%s (N=%d) vs %s (N=%d) | %d Rewired Pairs (p < 0.05)", res$grp_a, res$n_a, res$grp_b, res$n_b, n_sig)
      })

      output$active_pair_summary_text <- shiny::renderText({
        p_nm <- input$scatter_precursor %||% ""
        m_nm <- input$scatter_mediator %||% ""
        if (!nzchar(p_nm) || !nzchar(m_nm)) return("Select Precursor & Mediator")
        sprintf("%s x %s", p_nm, m_nm)
      })

      output$active_pair_summary_text_reg <- shiny::renderText({
        p_nm <- input$scatter_precursor %||% ""
        m_nm <- input$scatter_mediator %||% ""
        if (!nzchar(p_nm) || !nzchar(m_nm)) return("Select Precursor & Mediator")
        sprintf("%s x %s", p_nm, m_nm)
      })

      output$filtered_threshold_badge_text <- shiny::renderText({
        sig_lbl <- if (identical(input$sig_metric %||% "pval", "fdr")) "FDR" else "P"
        sprintf("|r| >= %.2f | %s < %.3g", rv_filter$r_cutoff, sig_lbl, rv_filter$p_cutoff)
      })

      output$unfiltered_coupling_stat_note <- shiny::renderUI({
        build_coupling_journal_note(is_filtered = FALSE)
      })

      output$filtered_coupling_stat_note <- shiny::renderUI({
        build_coupling_journal_note(is_filtered = TRUE)
      })

      output$multigroup_profile_stat_note <- shiny::renderUI({
        res <- tryCatch(multigroup_profile_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        ref_lbl <- if (!is.null(res)) res$ref_state else (input$mg_ref_state %||% "Baseline")
        layer_lbl <- if (!is.null(res)) res$layer_label else "Joint Precursor Pools (L1) + Bioactive Mediators (L2)"
        scale_desc <- if (!is.null(res) && identical(res$scale_mode, "delta_log2fc")) {
          sprintf("within-compartment differential shift Delta Log2FC = Mean_Log2(State, Tissue) - Mean_Log2(%s, Tissue)", ref_lbl)
        } else {
          "row-standardized Z-score (Z = (x - mu) / sigma) across displayed cohort group means"
        }
        shiny::tags$div(
          style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px;",
          sprintf(
            "Multi-group and timecourse trajectory heatmap displaying %s across experimental cohorts structured by Condition/Timepoint (Group1) and Tissue/Compartment (Group2). Color intensity encodes %s. Significance stars (* p < 0.05, ** p < 0.01, *** p < 0.001) report two-tailed Welch's t-tests comparing each cohort against the matched reference state '%s'.",
            layer_lbl, scale_desc, ref_lbl
          )
        )
      })

      output$differential_rewiring_stat_note <- shiny::renderUI({
        res <- tryCatch(differential_rewiring_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        grp_a <- if (!is.null(res)) res$grp_a else "Group A"
        grp_b <- if (!is.null(res)) res$grp_b else "Group B"
        cor_lbl <- if (identical(input$cor_method %||% "spearman", "pearson")) "Pearson linear r" else "Spearman rank rho"
        shiny::tags$div(
          style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px;",
          sprintf(
            "Differential coupling rewiring matrix comparing %s Precursor (L1) x Mediator (L2) correlations between Focal Group '%s' and Reference Group '%s': Delta r = r(%s) - r(%s) and Fisher-Steiger variance-stabilized Z_diff = [atanh(r_A) - atanh(r_B)] / sqrt[1/(n_A - 3) + 1/(n_B - 3)]. Significance stars (* p < 0.05, ** p < 0.01, *** p < 0.001) denote two-tailed Fisher Z_diff test p-values.",
            cor_lbl, grp_a, grp_b, grp_a, grp_b
          )
        )
      })

      output$violin_only_stat_note <- shiny::renderUI({
        scale_lbl <- if (identical(input$violin_scale_mode %||% "log2", "linear")) "Linear Abundance" else "Log2 Abundance"
        base_lbl  <- input$violin_baseline_group %||% "Baseline"
        shiny::tags$div(
          style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #198754; padding: 8px 12px; margin-top: 10px; border-radius: 4px;",
          sprintf(
            "Violin kernel densities and embedded interquartile boxplots depict cohort distributions for the selected Membrane Precursor (L1), Bioactive Mediator (L2), and their Coupled Mobilization Ratio Log2(L2 / L1) (%s scale; pairwise Welch's t-test brackets relative to reference group '%s': * p < 0.05, ** p < 0.01, *** p < 0.001).",
            scale_lbl, base_lbl
          )
        )
      })

      output$scatter_only_stat_note <- shiny::renderUI({
        method_lbl <- if (identical(input$cor_method %||% "spearman", "pearson")) "Pearson linear r" else "Spearman rank rho"
        shiny::tags$div(
          style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px;",
          sprintf(
            "Sample-level co-variation between Log2(Membrane Precursor + 1) [L1, X-axis] and Log2(Bioactive Mediator + 1) [L2, Y-axis] across paired biological samples, overlaid with an ordinary least-squares (OLS) linear regression line, 95%% confidence interval ribbon, and two-tailed %s significance test.",
            method_lbl
          )
        )
      })

      # Render pheatmap gtable plots (preserving Shiny active graphics device across pheatmap internal pdf(NULL)/dev.off())
      output$unfilteredCouplingPlot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$unfilteredCouplingPlot_size)
        obj <- unfilteredCouplingHeatmapObj()
        shiny::req(obj)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        grid::grid.newpage()
        grid::grid.draw(obj$ht$gtable)
      }, res = 84)

      output$filteredCouplingPlot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$filteredCouplingPlot_size)
        obj <- filteredCouplingHeatmapObj()
        shiny::req(obj)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        grid::grid.newpage()
        grid::grid.draw(obj$ht$gtable)
      }, res = 84)

      output$multigroupProfilePlot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$multigroupProfilePlot_size)
        obj <- multigroupProfileHeatmapObj()
        shiny::req(obj)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        grid::grid.newpage()
        grid::grid.draw(obj$ht$gtable)
      }, res = 84)

      output$differentialRewiringPlot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$differentialRewiringPlot_size)
        obj <- differentialRewiringHeatmapObj()
        shiny::req(obj)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        grid::grid.newpage()
        grid::grid.draw(obj$ht$gtable)
      }, res = 84)

      # Populate Scatter & Violin dropdowns + Baseline Reference Group (synced between sidebar & inline ribbons)
      shiny::observe({
        pm <- tryCatch(precursor_and_mediator_matrices(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(pm)) return()
        prec_names <- rownames(pm$mat_prec)
        med_names  <- rownames(pm$mat_med)

        res <- tryCatch(coupling_cor_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        default_p <- prec_names[1]
        default_m <- med_names[1]
        if (!is.null(res) && nrow(res$long_df) > 0) {
          ord <- order(abs(res$long_df$r), decreasing = TRUE, na.last = TRUE)
          default_p <- as.character(res$long_df$Precursor[ord[1]])
          default_m <- as.character(res$long_df$Mediator[ord[1]])
        }

        cur_p <- shiny::isolate(input$scatter_precursor)
        cur_m <- shiny::isolate(input$scatter_mediator)
        sel_p <- if (!is.null(cur_p) && cur_p %in% prec_names) cur_p else default_p
        sel_m <- if (!is.null(cur_m) && cur_m %in% med_names)  cur_m else default_m

        shiny::updateSelectInput(session, "scatter_precursor", choices = prec_names, selected = sel_p)
        shiny::updateSelectInput(session, "scatter_mediator",  choices = med_names,  selected = sel_m)
        shiny::updateSelectInput(session, "inline_scatter_precursor", choices = prec_names, selected = sel_p)
        shiny::updateSelectInput(session, "inline_scatter_mediator",  choices = med_names,  selected = sel_m)
        shiny::updateSelectInput(session, "inline_reg_precursor",     choices = prec_names, selected = sel_p)
        shiny::updateSelectInput(session, "inline_reg_mediator",      choices = med_names,  selected = sel_m)

        s_meta <- resolve_coupling_sample_metadata(pm$samp_cols, shared_data)
        grps <- unique(as.character(s_meta$Cohort))
        grps <- grps[!is.na(grps) & nzchar(grps)]
        if (length(grps) > 0) {
          cur_b <- shiny::isolate(input$violin_baseline_group)
          sel_b <- if (!is.null(cur_b) && cur_b %in% grps) cur_b else grps[1]
          shiny::updateSelectInput(session, "violin_baseline_group", choices = grps, selected = sel_b)
          shiny::updateSelectInput(session, "violin_baseline_group_header", choices = grps, selected = sel_b)
        }
      })

      sync_precursor_inputs <- function(val) {
        if (is.null(val) || !nzchar(val)) return()
        for (id_nm in c("scatter_precursor", "inline_scatter_precursor", "inline_reg_precursor")) {
          if (!identical(val, input[[id_nm]])) {
            shiny::updateSelectInput(session, id_nm, selected = val)
          }
        }
      }

      sync_mediator_inputs <- function(val) {
        if (is.null(val) || !nzchar(val)) return()
        for (id_nm in c("scatter_mediator", "inline_scatter_mediator", "inline_reg_mediator")) {
          if (!identical(val, input[[id_nm]])) {
            shiny::updateSelectInput(session, id_nm, selected = val)
          }
        }
      }

      shiny::observeEvent(input$scatter_precursor,        { sync_precursor_inputs(input$scatter_precursor) }, ignoreInit = TRUE)
      shiny::observeEvent(input$inline_scatter_precursor, { sync_precursor_inputs(input$inline_scatter_precursor) }, ignoreInit = TRUE)
      shiny::observeEvent(input$inline_reg_precursor,     { sync_precursor_inputs(input$inline_reg_precursor) }, ignoreInit = TRUE)

      shiny::observeEvent(input$scatter_mediator,         { sync_mediator_inputs(input$scatter_mediator) }, ignoreInit = TRUE)
      shiny::observeEvent(input$inline_scatter_mediator,  { sync_mediator_inputs(input$inline_scatter_mediator) }, ignoreInit = TRUE)
      shiny::observeEvent(input$inline_reg_mediator,      { sync_mediator_inputs(input$inline_reg_mediator) }, ignoreInit = TRUE)

      shiny::observeEvent(input$violin_baseline_group, {
        val <- input$violin_baseline_group
        if (!is.null(val) && !identical(val, input$violin_baseline_group_header)) {
          shiny::updateSelectInput(session, "violin_baseline_group_header", selected = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$violin_baseline_group_header, {
        val <- input$violin_baseline_group_header
        if (!is.null(val) && !identical(val, input$violin_baseline_group)) {
          shiny::updateSelectInput(session, "violin_baseline_group", selected = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$scatter_show_ci, {
        val <- isTRUE(input$scatter_show_ci)
        if (!identical(val, isTRUE(input$inline_scatter_show_ci))) {
          shiny::updateCheckboxInput(session, "inline_scatter_show_ci", value = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$inline_scatter_show_ci, {
        val <- isTRUE(input$inline_scatter_show_ci)
        if (!identical(val, isTRUE(input$scatter_show_ci))) {
          shiny::updateCheckboxInput(session, "scatter_show_ci", value = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$scatter_show_labels, {
        val <- isTRUE(input$scatter_show_labels)
        if (!identical(val, isTRUE(input$inline_scatter_show_labels))) {
          shiny::updateCheckboxInput(session, "inline_scatter_show_labels", value = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$inline_scatter_show_labels, {
        val <- isTRUE(input$inline_scatter_show_labels)
        if (!identical(val, isTRUE(input$scatter_show_labels))) {
          shiny::updateCheckboxInput(session, "scatter_show_labels", value = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$scatter_facet, {
        val <- input$scatter_facet
        if (!is.null(val) && !identical(val, input$inline_scatter_facet)) {
          shiny::updateSelectInput(session, "inline_scatter_facet", selected = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$inline_scatter_facet, {
        val <- input$inline_scatter_facet
        if (!is.null(val) && !identical(val, input$scatter_facet)) {
          shiny::updateSelectInput(session, "scatter_facet", selected = val)
        }
      }, ignoreInit = TRUE)

      shiny::observeEvent(input$btn_top_sig_pair, {
        res <- tryCatch(coupling_cor_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(res) || nrow(res$long_df) == 0) return()
        ord <- order(abs(res$long_df$r), decreasing = TRUE, na.last = TRUE)
        p_top <- as.character(res$long_df$Precursor[ord[1]])
        m_top <- as.character(res$long_df$Mediator[ord[1]])
        sync_precursor_inputs(p_top)
        sync_mediator_inputs(m_top)
      })

      shiny::observeEvent(input$btn_goto_violin, {
        bslib::nav_select("coupling_tabs", "Violin View")
      })

      shiny::observeEvent(input$btn_goto_regression, {
        bslib::nav_select("coupling_tabs", "Sample Regression")
      })

      shiny::observeEvent(input$btn_switch_to_regression, {
        bslib::nav_select("coupling_tabs", "Sample Regression")
      })

      shiny::observeEvent(input$btn_switch_to_violin, {
        bslib::nav_select("coupling_tabs", "Violin View")
      })

      # Sync table row selection to scatter/violin dropdowns
      shiny::observeEvent(input$coupling_ranking_table_rows_selected, {
        idx <- input$coupling_ranking_table_rows_selected
        tbl <- tryCatch(ranked_table_df(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(tbl) || length(idx) == 0 || idx[1] > nrow(tbl)) return()
        p_sel <- as.character(tbl$Precursor[idx[1]])
        m_sel <- as.character(tbl$Mediator[idx[1]])
        sync_precursor_inputs(p_sel)
        sync_mediator_inputs(m_sel)
      })

      shiny::observeEvent(input$coupling_ranking_table_reg_rows_selected, {
        idx <- input$coupling_ranking_table_reg_rows_selected
        tbl <- tryCatch(ranked_table_df(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(tbl) || length(idx) == 0 || idx[1] > nrow(tbl)) return()
        p_sel <- as.character(tbl$Precursor[idx[1]])
        m_sel <- as.character(tbl$Mediator[idx[1]])
        sync_precursor_inputs(p_sel)
        sync_mediator_inputs(m_sel)
      })

      # Show Precursor Pool Formulas in Statistics Console (identical to show_condensed_formulas in Module 4)
      shiny::observeEvent(input$show_condensed_formulas, {
        pm <- tryCatch(precursor_and_mediator_matrices(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        shiny::req(pm, pm$pool_constituents)

        ui_elements <- lapply(names(pm$pool_constituents), function(pool_name) {
          lipids <- pm$pool_constituents[[pool_name]]
          n_lipids <- length(lipids)
          formula_str <- if (grepl("Ratio", pool_name, ignore.case = TRUE)) {
            paste(lipids, collapse = " / ")
          } else if (n_lipids > 4) {
            sprintf("%s = sum( %s, [%d more species] )", pool_name, paste(head(lipids, 4), collapse = " + "), n_lipids - 4)
          } else if (n_lipids > 0) {
            sprintf("%s = sum( %s )", pool_name, paste(lipids, collapse = " + "))
          } else {
            sprintf("%s = 0 (no matching species in active dataset)", pool_name)
          }

          shiny::tags$div(
            style = "margin-bottom: 12px; padding: 10px; border-radius: 6px; background-color: #f8f9fa; border-left: 4px solid #0072B2; box-shadow: 0 1px 3px rgba(0,0,0,0.05);",
            shiny::tags$div(
              style = "margin-bottom: 5px;",
              shiny::tags$strong(pool_name, style = "font-size: 1.05rem; color: #212529; margin-right: 15px;"),
              shiny::tags$span(style = "font-size: 0.85rem; color: #0072B2; font-family: monospace; font-weight: bold;", formula_str)
            ),
            if (n_lipids > 0) {
              shiny::tags$details(
                style = "margin-top: 5px;",
                shiny::tags$summary(
                  style = "cursor: pointer; font-size: 0.85rem; color: #0072B2; font-weight: 600;",
                  sprintf("Show constituent lipid species detail (N = %d)", n_lipids)
                ),
                shiny::tags$div(
                  style = "padding: 8px 12px; background-color: #ffffff; border-radius: 4px; border: 1px solid #dee2e6; margin-top: 5px;",
                  shiny::tags$ul(
                    style = "margin-bottom: 0; padding-left: 20px; font-size: 0.84rem; color: #495057;",
                    lapply(lipids, shiny::tags$li)
                  )
                )
              )
            }
          )
        })

        html_report <- shiny::tagList(
          shiny::h4("Membrane Precursor Pool Biochemical Formulas (L1)", style = "font-weight: bold; color: #0072B2; margin-bottom: 12px;"),
          shiny::p(class = "text-muted", "This report lists the exact mathematical summation/ratio formulas and constituent Global Lipidomics species (L1) aggregated into each membrane precursor reservoir."),
          shiny::div(ui_elements)
        )

        if (is.function(shared_data$stats_detail_type)) shared_data$stats_detail_type("heatmap_formulas")
        if (is.function(shared_data$stats_detail_html)) shared_data$stats_detail_html(html_report)
        parent_sess <- if (!is.null(session$parent)) session$parent else session
        if (exists("show_statistics_modal", mode = "function")) {
          show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Precursor x Mediator Coupling")
        }
      })

      # Sample Regression Data & ggplot
      scatter_pair_df <- shiny::reactive({
        pm <- precursor_and_mediator_matrices()
        p_sel <- input$scatter_precursor %||% input$inline_scatter_precursor %||% input$inline_reg_precursor %||% rownames(pm$mat_prec)[1]
        m_sel <- input$scatter_mediator  %||% input$inline_scatter_mediator  %||% input$inline_reg_mediator  %||% rownames(pm$mat_med)[1]
        shiny::req(pm, p_sel, m_sel)
        if (!(p_sel %in% rownames(pm$mat_prec))) p_sel <- rownames(pm$mat_prec)[1]
        if (!(m_sel %in% rownames(pm$mat_med)))  m_sel <- rownames(pm$mat_med)[1]

        x_raw <- as.numeric(pm$mat_prec[p_sel, pm$samp_cols])
        y_raw <- as.numeric(pm$mat_med[m_sel, pm$samp_cols])

        x_val <- if (any(x_raw < 0, na.rm = TRUE)) x_raw else log2(pmax(0, x_raw) + 1)
        y_val <- if (any(y_raw < 0, na.rm = TRUE)) y_raw else log2(pmax(0, y_raw) + 1)

        s_meta <- resolve_coupling_sample_metadata(pm$samp_cols, shared_data)

        df_pts <- data.frame(
          Sample = clean_plot_label(pm$samp_cols),
          Precursor_Name = p_sel,
          Mediator_Name = m_sel,
          Precursor_Log2 = x_val,
          Mediator_Log2 = y_val,
          Coupled_Ratio_Log2 = y_val - x_val,
          Group1 = s_meta$Group1,
          Group2 = s_meta$Group2,
          Cohort = s_meta$Cohort,
          stringsAsFactors = FALSE
        )
        df_pts <- df_pts[is.finite(df_pts$Precursor_Log2) & is.finite(df_pts$Mediator_Log2), , drop = FALSE]
        shiny::req(nrow(df_pts) >= 3)
        df_pts
      })

      build_scatter_ggplot <- shiny::reactive({
        df_pts <- scatter_pair_df()
        p_nm <- df_pts$Precursor_Name[1]
        m_nm <- df_pts$Mediator_Name[1]
        method <- input$cor_method %||% "spearman"
        ct <- suppressWarnings(tryCatch(
          stats::cor.test(df_pts$Precursor_Log2, df_pts$Mediator_Log2, method = method),
          error = function(e) list(estimate = NA_real_, p.value = NA_real_)
        ))
        r_est <- as.numeric(ct$estimate)
        p_est <- as.numeric(ct$p.value)

        p <- ggplot2::ggplot(df_pts, ggplot2::aes(x = Precursor_Log2, y = Mediator_Log2)) +
          ggplot2::geom_smooth(
            method = "lm",
            se = isTRUE(input$scatter_show_ci),
            color = "#1e293b",
            fill = "#cbd5e1",
            alpha = 0.28,
            linetype = "dashed",
            linewidth = 0.9
          ) +
          ggplot2::geom_point(
            ggplot2::aes(fill = Cohort, shape = Group2),
            color = "#0f172a",
            size = 3.5,
            stroke = 0.65,
            alpha = 0.92
          ) +
          ggplot2::scale_shape_manual(values = c(21, 22, 23, 24, 25, 21, 22, 23))

        cmap <- if (is.function(global_color_map)) tryCatch(global_color_map(), shiny.silent.error = function(e) NULL, error = function(e) NULL) else NULL
        if (!is.null(cmap) && length(cmap) > 0) names(cmap) <- clean_plot_label(names(cmap))
        if (is.null(cmap) || !all(unique(df_pts$Cohort) %in% names(cmap))) {
          cmap <- initialize_color_map(unique(df_pts$Cohort), palette_name = "Set1")
        }
        p <- p + ggplot2::scale_fill_manual(values = cmap)

        if (isTRUE(input$scatter_show_labels) && requireNamespace("ggrepel", quietly = TRUE)) {
          p <- p + ggrepel::geom_text_repel(
            ggplot2::aes(label = Sample),
            size = 2.8, color = "#1e293b", max.overlaps = 18
          )
        }

        facet_mode <- input$scatter_facet %||% "none"
        if (identical(facet_mode, "Group2") && length(unique(df_pts$Group2)) > 1) {
          p <- p + ggplot2::facet_wrap(~ Group2, scales = "free")
        } else if (identical(facet_mode, "Group1") && length(unique(df_pts$Group1)) > 1) {
          p <- p + ggplot2::facet_wrap(~ Group1, scales = "free")
        }

        p +
          ggplot2::labs(
            title = sprintf(
              "Sample-Level Regression: %s (L1, X) -> %s (L2, Y)  |  %s r = %+.3f, two-tailed p = %.3g (n = %d)",
              p_nm, m_nm, tools::toTitleCase(method), r_est, p_est, nrow(df_pts)
            ),
            x = sprintf("Log2(%s + 1) [Membrane Precursor, L1]", p_nm),
            y = sprintf("Log2(%s + 1) [Bioactive Mediator, L2]", m_nm),
            fill = "Cohort",
            shape = "Tissue / Compartment"
          ) +
          ggplot2::theme_bw(base_size = 11) +
          ggplot2::theme(
            plot.title = ggplot2::element_text(face = "bold", size = 11.5, color = "#0f172a"),
            axis.title = ggplot2::element_text(face = "bold", size = 10),
            legend.position = "right",
            legend.box = "vertical",
            panel.grid.minor = ggplot2::element_blank(),
            plot.margin = ggplot2::margin(t = 8, r = 10, b = 6, l = 10)
          ) +
          ggplot2::guides(fill = ggplot2::guide_legend(override.aes = list(shape = 21, size = 3.4)))
      })

      # Cohort Violin Long Data & Distribution Plot (Precursor L1, Mediator L2, and Coupled Ratio L2/L1 with Welch t-test stars)
      violin_long_df <- shiny::reactive({
        df_pts <- scatter_pair_df()
        p_nm <- df_pts$Precursor_Name[1]
        m_nm <- df_pts$Mediator_Name[1]
        is_linear <- identical(input$violin_scale_mode %||% "log2", "linear")
        scale_mode_lbl <- if (is_linear) "Linear" else "Log2"

        v_prec <- if (is_linear) 2^(df_pts$Precursor_Log2) else df_pts$Precursor_Log2
        v_med  <- if (is_linear) 2^(df_pts$Mediator_Log2)  else df_pts$Mediator_Log2
        v_rat  <- if (is_linear) 2^(df_pts$Coupled_Ratio_Log2) else df_pts$Coupled_Ratio_Log2

        prec_lbl <- paste0("L1 Precursor: ", p_nm)
        med_lbl  <- paste0("L2 Mediator: ", m_nm)
        rat_lbl  <- if (is_linear) paste0("Coupled Ratio: ", m_nm, " / L1") else paste0("Coupled Ratio: Log2(", m_nm, " / L1)")

        long_v <- rbind(
          data.frame(Sample_ID = df_pts$Sample, GroupingVal = df_pts$Cohort, Group1 = df_pts$Group1, Group2 = df_pts$Group2, Feature = prec_lbl, Scale_Mode = scale_mode_lbl, Plot_Value = v_prec, stringsAsFactors = FALSE),
          data.frame(Sample_ID = df_pts$Sample, GroupingVal = df_pts$Cohort, Group1 = df_pts$Group1, Group2 = df_pts$Group2, Feature = med_lbl,  Scale_Mode = scale_mode_lbl, Plot_Value = v_med,  stringsAsFactors = FALSE),
          data.frame(Sample_ID = df_pts$Sample, GroupingVal = df_pts$Cohort, Group1 = df_pts$Group1, Group2 = df_pts$Group2, Feature = rat_lbl,  Scale_Mode = scale_mode_lbl, Plot_Value = v_rat,  stringsAsFactors = FALSE)
        )
        long_v$Feature <- factor(long_v$Feature, levels = c(prec_lbl, med_lbl, rat_lbl))
        long_v$X_Grp <- factor(long_v$GroupingVal, levels = unique(df_pts$Cohort))
        long_v$GroupingVal <- long_v$X_Grp
        long_v$Significance <- "ns"
        long_v$P_Value <- NA_real_

        base_ref <- input$violin_baseline_group_header %||% input$violin_baseline_group %||% levels(long_v$GroupingVal)[1]
        if (!(base_ref %in% levels(long_v$GroupingVal))) base_ref <- levels(long_v$GroupingVal)[1]
        long_v$Baseline_Reference <- base_ref

        if (isTRUE(input$show_violin_sig %||% TRUE) && length(levels(long_v$GroupingVal)) >= 2) {
          for (ft in levels(long_v$Feature)) {
            b_vals <- long_v$Plot_Value[long_v$Feature == ft & long_v$GroupingVal == base_ref]
            for (cg in setdiff(levels(long_v$GroupingVal), base_ref)) {
              c_vals <- long_v$Plot_Value[long_v$Feature == ft & long_v$GroupingVal == cg]
              if (length(b_vals) >= 2 && length(c_vals) >= 2) {
                pv <- tryCatch(stats::t.test(b_vals, c_vals)$p.value, error = function(e) NA_real_)
                if (!is.na(pv)) {
                  st <- if (pv < 0.001) "***" else if (pv < 0.01) "**" else if (pv < 0.05) "*" else "ns"
                  idx_m <- which(long_v$Feature == ft & long_v$GroupingVal == cg)
                  long_v$P_Value[idx_m] <- pv
                  long_v$Significance[idx_m] <- st
                }
              }
            }
          }
        }
        long_v
      })

      build_violin_ggplot <- shiny::reactive({
        long_v <- violin_long_df()
        is_linear <- identical(input$violin_scale_mode %||% "log2", "linear")
        base_ref <- long_v$Baseline_Reference[1] %||% levels(long_v$GroupingVal)[1]

        cmap <- if (is.function(global_color_map)) tryCatch(global_color_map(), error = function(e) NULL) else NULL
        if (!is.null(cmap) && length(cmap) > 0) names(cmap) <- clean_plot_label(names(cmap))
        if (is.null(cmap) || !all(levels(long_v$GroupingVal) %in% names(cmap))) {
          cmap <- initialize_color_map(levels(long_v$GroupingVal), palette_name = "Set1")
        }

        y_labs <- if (is_linear) {
          c("Linear Abundance (L1)", "Linear Abundance (L2)", "Linear Ratio (L2 / L1)")
        } else {
          c("Log2 Abundance (L1)", "Log2 Abundance (L2)", "Log2(L2 / L1) Ratio")
        }

        if (exists("plot_logratio_violin", mode = "function")) {
          p_out <- tryCatch(
            plot_logratio_violin(
              df = long_v,
              target_features = levels(long_v$Feature),
              baseline_groups = base_ref,
              color_mapping = cmap,
              y_label = y_labs,
              show_baseline = FALSE,
              return_list = FALSE,
              sig_display_type = input$violin_sig_display_type %||% "star",
              show_legend = FALSE,
              facet_fontsize = 11,
              sig_threshold = 0.05
            ),
            error = function(e) NULL
          )
          if (!is.null(p_out)) return(p_out)
        }

        ggplot2::ggplot(long_v, ggplot2::aes(x = GroupingVal, y = Plot_Value, fill = GroupingVal)) +
          ggplot2::geom_violin(alpha = 0.65, trim = FALSE) +
          ggplot2::geom_boxplot(width = 0.18, fill = "white", outlier.shape = NA) +
          ggplot2::geom_jitter(width = 0.12, size = 1.8, alpha = 0.85) +
          ggplot2::scale_fill_manual(values = cmap) +
          ggplot2::facet_wrap(~ Feature, scales = "free_y", ncol = 3) +
          ggplot2::theme_bw(base_size = 11) +
          ggplot2::theme(aspect.ratio = 1, axis.text.x = ggplot2::element_text(angle = 45, hjust = 1, face = "bold"), legend.position = "none") +
          ggplot2::labs(x = NULL, y = y_labs[1])
      })

      output$coupling_violin_plot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$coupling_violin_plot_size)
        p_v <- build_violin_ggplot()
        shiny::req(p_v)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        print(p_v)
      }, res = 84)

      output$coupling_scatter_plot <- shiny::renderPlot({
        target_dev <- grDevices::dev.cur()
        invisible(input$coupling_tabs)
        invisible(input$coupling_scatter_plot_size)
        p_s <- build_scatter_ggplot()
        shiny::req(p_s)
        if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
          grDevices::dev.set(target_dev)
        }
        print(p_s)
      }, res = 84)

      # Ranked Coupling Table
      ranked_table_df <- shiny::reactive({
        res <- coupling_cor_results()
        shiny::req(res)
        df <- res$long_df
        df <- df[!is.na(df$r), , drop = FALSE]
        df <- df[order(abs(df$r), decreasing = TRUE), , drop = FALSE]
        data.frame(
          Precursor = as.character(df$Precursor),
          Precursor_Class = as.character(df$Precursor_Category),
          Mediator = as.character(df$Mediator),
          PUFA_Cascade = as.character(df$Mediator_Cascade),
          Mediator_Family = as.character(df$Mediator_Family),
          r = round(df$r, 4),
          P_Value = signif(df$p_value, 4),
          BH_FDR = signif(df$FDR, 4),
          Stars = df$Stars,
          N = df$N_Samples,
          stringsAsFactors = FALSE
        )
      })

      output$coupling_ranking_table <- DT::renderDataTable({
        tbl <- ranked_table_df()
        DT::datatable(
          tbl,
          rownames = FALSE,
          selection = "single",
          options = list(pageLength = 12, scrollX = TRUE, dom = "frtip")
        )
      })

      output$coupling_ranking_table_reg <- DT::renderDataTable({
        tbl <- ranked_table_df()
        DT::datatable(
          tbl,
          rownames = FALSE,
          selection = "single",
          options = list(pageLength = 12, scrollX = TRUE, dom = "frtip")
        )
      })

      output$rewiring_ranking_table <- DT::renderDataTable({
        res <- differential_rewiring_results()
        shiny::req(res)
        DT::datatable(
          res$long_df,
          rownames = FALSE,
          selection = "single",
          options = list(pageLength = 12, scrollX = TRUE, dom = "frtip")
        )
      })

      shiny::observeEvent(input$rewiring_ranking_table_rows_selected, {
        idx <- input$rewiring_ranking_table_rows_selected
        res <- tryCatch(differential_rewiring_results(), shiny.silent.error = function(e) NULL, error = function(e) NULL)
        if (is.null(res) || length(idx) == 0 || idx[1] > nrow(res$long_df)) return()
        p_sel <- as.character(res$long_df$Precursor[idx[1]])
        m_sel <- as.character(res$long_df$Mediator[idx[1]])
        sync_precursor_inputs(p_sel)
        sync_mediator_inputs(m_sel)
      })

      # Statistics Console Integration
      shiny::observeEvent(input$show_stats_detail, {
        res <- tryCatch(coupling_cor_results(), error = function(e) NULL)
        if (is.null(res)) return()
        n_sig_p   <- sum(res$long_df$p_value < 0.05, na.rm = TRUE)
        n_sig_fdr <- sum(res$long_df$FDR < 0.05, na.rm = TRUE)
        ord <- order(abs(res$long_df$r), decreasing = TRUE, na.last = TRUE)
        top_df <- head(res$long_df[ord, , drop = FALSE], 15)
        top_lines <- paste(
          sprintf("   %2d. %-36s x %-18s : r = %+.3f (p = %.3g, FDR = %.3g) %s",
                  seq_len(nrow(top_df)), top_df$Precursor, top_df$Mediator,
                  top_df$r, top_df$p_value, top_df$FDR, top_df$Stars),
          collapse = "\n"
        )

        report_txt <- paste0(
          "================================================================================\n",
          "  CROSS-LIPIDOME COUPLING REPORT: PRECURSOR POOLS (L1) x MEDIATORS (L2)\n",
          "================================================================================\n",
          sprintf("  - Precursor Granularity (L1) : %s (%d features)\n", input$precursor_mode %||% "pools", nrow(res$r_mat)),
          sprintf("  - Bioactive Mediators (L2)   : %d species (Cascade filter: %s)\n", ncol(res$r_mat), input$mediator_cascade_filter %||% "all"),
          sprintf("  - Paired Biological Samples  : N = %d (Condition: %s | Compartment: %s)\n", res$n_samples, input$condition_subset %||% "ALL", input$niche_subset %||% "ALL"),
          sprintf("  - Correlation Estimator      : %s\n", toupper(input$cor_method %||% "spearman")),
          sprintf("  - Heatmap Scaling Mode       : %s | Sorting: %s\n", input$heatmapScaleMode %||% "corr_r", input$sortMode %||% "staircase"),
          sprintf("  - Significant Couplings      : %d pairs at p < 0.05 | %d pairs at BH-FDR < 0.05 (out of %d)\n\n", n_sig_p, n_sig_fdr, nrow(res$long_df)),
          "  TOP 15 STRONGEST PRECURSOR-MEDIATOR COUPLINGS:\n",
          top_lines, "\n",
          "================================================================================\n"
        )

        if (is.function(shared_data$stats_detail_type)) shared_data$stats_detail_type("text")
        if (is.function(shared_data$stats_detail_text)) shared_data$stats_detail_text(report_txt)
        parent_sess <- if (!is.null(session$parent)) session$parent else session
        if (exists("show_statistics_modal", mode = "function")) {
          show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Precursor x Mediator Coupling")
        }
      })

      # Download Handlers (matching Module 4 PDF gtable drawing + CSV exports)
      output$downloadUnfilteredMatrixCSV <- shiny::downloadHandler(
        filename = function() sprintf("Unfiltered_Precursor_Mediator_Correlation_Matrix_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- coupling_cor_results()
          shiny::req(res)
          out_df <- cbind(data.frame(Precursor_L1 = rownames(res$r_mat), stringsAsFactors = FALSE), as.data.frame(round(res$r_mat, 4), check.names = FALSE))
          write_spreadsheet_csv(out_df, file, row.names = FALSE)
        }
      )

      output$downloadUnfilteredPairsCSV <- shiny::downloadHandler(
        filename = function() sprintf("Unfiltered_Precursor_Mediator_Coupling_Pairs_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          write_spreadsheet_csv(ranked_table_df(), file, row.names = FALSE)
        }
      )

      output$downloadUnfilteredHeatmapPDF <- shiny::downloadHandler(
        filename = function() sprintf("Unfiltered_Precursor_Mediator_Coupling_Heatmap_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          obj <- unfilteredCouplingHeatmapObj()
          shiny::req(obj)
          grDevices::pdf(file, width = 13.5, height = 9.0)
          grid::grid.newpage()
          grid::grid.draw(obj$ht$gtable)
          grDevices::dev.off()
        },
        contentType = "application/pdf"
      )

      output$downloadFilteredMatrixCSV <- shiny::downloadHandler(
        filename = function() sprintf("Filtered_Precursor_Mediator_Correlation_Matrix_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          obj <- filteredCouplingHeatmapObj()
          shiny::req(obj)
          out_df <- cbind(data.frame(Precursor_L1 = rownames(obj$data), stringsAsFactors = FALSE), as.data.frame(round(obj$data, 4), check.names = FALSE))
          write_spreadsheet_csv(out_df, file, row.names = FALSE)
        }
      )

      output$downloadFilteredHeatmapPDF <- shiny::downloadHandler(
        filename = function() sprintf("Filtered_Precursor_Mediator_Coupling_Heatmap_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          obj <- filteredCouplingHeatmapObj()
          shiny::req(obj)
          grDevices::pdf(file, width = 13.5, height = 9.0)
          grid::grid.newpage()
          grid::grid.draw(obj$ht$gtable)
          grDevices::dev.off()
        },
        contentType = "application/pdf"
      )

      output$downloadScatterCSV <- shiny::downloadHandler(
        filename = function() sprintf("Precursor_Mediator_Sample_Regression_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          write_spreadsheet_csv(scatter_pair_df(), file, row.names = FALSE)
        }
      )

      output$downloadScatterPDF <- shiny::downloadHandler(
        filename = function() sprintf("Precursor_Mediator_Sample_Regression_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          ggplot2::ggsave(file, plot = build_scatter_ggplot(), width = 9.5, height = 6.2, device = "pdf")
        }
      )

      output$downloadViolinCSV <- shiny::downloadHandler(
        filename = function() sprintf("Precursor_Mediator_Coupled_Violin_Data_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          df_v <- violin_long_df()
          out_v <- data.frame(
            Sample_ID = as.character(df_v$Sample_ID),
            Cohort = as.character(df_v$GroupingVal),
            Condition_Group1 = as.character(df_v$Group1),
            Compartment_Group2 = as.character(df_v$Group2),
            Feature_Panel = as.character(df_v$Feature),
            Scale_Mode = as.character(df_v$Scale_Mode),
            Value = round(as.numeric(df_v$Plot_Value), 5),
            Baseline_Reference_Cohort = as.character(df_v$Baseline_Reference),
            Welch_P_Value = signif(as.numeric(df_v$P_Value), 4),
            Significance = as.character(df_v$Significance),
            stringsAsFactors = FALSE
          )
          write_spreadsheet_csv(out_v, file, row.names = FALSE)
        }
      )

      output$downloadViolinPDF <- shiny::downloadHandler(
        filename = function() sprintf("Precursor_Mediator_Coupled_Violin_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          ggplot2::ggsave(file, plot = build_violin_ggplot(), width = 11.5, height = 6.2, device = "pdf")
        }
      )

      output$downloadTableCSV <- shiny::downloadHandler(
        filename = function() sprintf("Ranked_Precursor_Mediator_Coupling_Table_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          write_spreadsheet_csv(ranked_table_df(), file, row.names = FALSE)
        }
      )

      output$downloadTableCSVReg <- shiny::downloadHandler(
        filename = function() sprintf("Ranked_Precursor_Mediator_Coupling_Table_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          write_spreadsheet_csv(ranked_table_df(), file, row.names = FALSE)
        }
      )

      output$downloadMultigroupMatrixCSV <- shiny::downloadHandler(
        filename = function() sprintf("MultiGroup_Timecourse_Coupled_Profile_Matrix_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- multigroup_profile_results()
          shiny::req(res)
          out_df <- cbind(
            data.frame(Feature = rownames(res$plot_mat), Biochemical_Class = res$row_anno_df[["Biochemical Class"]], stringsAsFactors = FALSE),
            as.data.frame(round(res$plot_mat, 4), check.names = FALSE)
          )
          write_spreadsheet_csv(out_df, file, row.names = FALSE)
        }
      )

      output$downloadMultigroupStatsCSV <- shiny::downloadHandler(
        filename = function() sprintf("MultiGroup_Timecourse_Coupled_Group_Statistics_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- multigroup_profile_results()
          shiny::req(res)
          write_spreadsheet_csv(res$long_stats, file, row.names = FALSE)
        }
      )

      output$downloadMultigroupHeatmapPDF <- shiny::downloadHandler(
        filename = function() sprintf("MultiGroup_Timecourse_Coupled_Profile_Heatmap_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          obj <- multigroupProfileHeatmapObj()
          shiny::req(obj)
          grDevices::pdf(file, width = 14.0, height = 9.5)
          grid::grid.newpage()
          grid::grid.draw(obj$ht$gtable)
          grDevices::dev.off()
        },
        contentType = "application/pdf"
      )

      output$downloadRewiringMatrixCSV <- shiny::downloadHandler(
        filename = function() sprintf("Differential_Coupling_Rewiring_Matrix_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- differential_rewiring_results()
          shiny::req(res)
          out_df <- cbind(
            data.frame(Precursor_L1 = rownames(res$delta_r), stringsAsFactors = FALSE),
            as.data.frame(round(res$delta_r, 4), check.names = FALSE)
          )
          write_spreadsheet_csv(out_df, file, row.names = FALSE)
        }
      )

      output$downloadRewiringPairsCSV <- shiny::downloadHandler(
        filename = function() sprintf("Differential_Coupling_Rewiring_Pairs_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- differential_rewiring_results()
          shiny::req(res)
          write_spreadsheet_csv(res$long_df, file, row.names = FALSE)
        }
      )

      output$downloadRewiringTableCSV <- shiny::downloadHandler(
        filename = function() sprintf("Ranked_Differential_Coupling_Rewiring_Table_%s.csv", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          res <- differential_rewiring_results()
          shiny::req(res)
          write_spreadsheet_csv(res$long_df, file, row.names = FALSE)
        }
      )

      output$downloadRewiringHeatmapPDF <- shiny::downloadHandler(
        filename = function() sprintf("Differential_Coupling_Rewiring_Heatmap_%s.pdf", format(Sys.Date(), "%Y%m%d")),
        content = function(file) {
          obj <- differentialRewiringHeatmapObj()
          shiny::req(obj)
          grDevices::pdf(file, width = 13.5, height = 9.0)
          grid::grid.newpage()
          grid::grid.draw(obj$ht$gtable)
          grDevices::dev.off()
        },
        contentType = "application/pdf"
      )
    })
  }

  assign("generateCouplingHeatmapObject", generateCouplingHeatmapObject, envir = .GlobalEnv)
  assign("global_mediator_coupling_ui", global_mediator_coupling_ui, envir = .GlobalEnv)
  assign("global_mediator_coupling_server", global_mediator_coupling_server, envir = .GlobalEnv)
})
