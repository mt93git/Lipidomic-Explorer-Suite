# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/20_target_cross_explorer_module.R
# Target Cross-Explorer Module: Pairs candidate genes against their most correlated individual lipid species.

library(shiny)
library(bslib)
library(plotly)
library(ggplot2)
library(dplyr)
library(DT)

target_cross_explorer_ui <- function(id) {
  ns <- NS(id)
  
  layout_sidebar(
    fillable = FALSE,
    sidebar = sidebar(
      width = 330,
      title = "Target Cross-Explorer Settings",
      accordion(
        open = c("1. Target Gene & Metric"),
        multiple = TRUE,
        accordion_panel(
          "1. Target Gene & Metric",
          icon = icon("crosshairs"),
          uiOutput(ns("target_gene_ui")),
          selectInput(
            ns("corr_metric"),
            tagList(
              "Correlation Metric:",
              bslib::tooltip(
                icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Pearson (r) measures linear co-variation between the selected candidate gene and every individual lipid species across aligned samples. Spearman (rho) evaluates monotonic rank-order relationships."
              )
            ),
            choices = c("Pearson (Linear)" = "pearson", "Spearman (Rank)" = "spearman"),
            selected = "pearson"
          ),
          uiOutput(ns("cell_type_selector_ui")),
          helpText(class = "small text-muted mb-0", "Pairs a single candidate gene against all quantified individual lipid species to rank top positive and negative metabolic associations.")
        )
      ),
      actionButton(ns("show_stats_detail"), "Show Statistic Detail", icon = icon("clipboard-list"), class = "btn-info btn-show-stats w-100 mt-3")
    ),
    div(
      class = "p-2",
      render_tab_intro_card(
        title = "Target Cross-Explorer: Gene-to-Species Screening",
        subtitle = "Screens a single candidate metabolic gene against the entire quantified lipidome at individual molecular species resolution.",
        bullets = list(
          tags$li(tags$strong("1. Target Gene & Paired Species Violins:"), "Displays non-overlapping cohort violin and interquartile boxplot distributions for the selected Target Gene and its top correlated (or table-selected) Lipid Species."),
          tags$li(tags$strong("2. Top Correlated Species Barplot:"), "Highlights the strongest positively correlated (red) and negatively correlated (blue) individual lipid species paired with the target gene."),
          tags$li(tags$strong("3. Complete Species Ranking Table:"), "Interactive table ranking all lipid species by absolute correlation magnitude (|r| or |rho|) alongside their differential abundance p-values.")
        ),
        collapse_id = ns("intro_target_cross_explorer")
      )
    ),
    uiOutput(ns("tce_cards_container_ui")),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 fw-bold py-2",
        span(
          "3. Lipid-Gene Correlation Rankings (Click Row to Update Paired Species Violin)",
          bslib::tooltip(
            icon("circle-info", style = "margin-left: 6px; color: #6c757d; cursor: pointer;"),
            "Complete ranked table of individual lipid species sorted by descending absolute correlation magnitude (|r| or |rho|) with the selected target gene."
          )
        ),
        downloadButton(ns("downloadTableCSV"), "Export Table (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("table"))
      ),
      card_body(
        DT::dataTableOutput(ns("lipidCorrTable")),
        uiOutput(ns("crossExplorerCaptionUI"))
      )
    )
  )
}

target_cross_explorer_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Dynamic target gene list populated based on available genes in transcriptomics expression matrix
    output$target_gene_ui <- renderUI({
      gene_mat <- shared_data$gene_expression_matrix()
      label_ui <- tagList(
        "Select Target Gene Symbol:",
        bslib::tooltip(
          icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
          "Select any gene from the loaded transcriptomics matrix to evaluate its expression distribution and correlation against every quantified individual lipid species."
        )
      )
      if (is.null(gene_mat) || nrow(gene_mat) == 0) {
        return(selectInput(ns("target_gene"), label_ui, choices = "None available", selected = "None available"))
      }
      
      avail_genes <- sort(rownames(gene_mat))
      
      # Select default gene if available
      default_gene <- intersect(c("PTGS2", "ALOX5", "FADS1", "FADS2", "SCD", "GPAM", "CERS2", "CRLS1", "DEGS1"), avail_genes)
      selected_gene <- if (length(default_gene) > 0) default_gene[1] else avail_genes[1]
      
      saved_gene <- shared_data$get_restored_input(ns("target_gene"), selected_gene)
      selectInput(ns("target_gene"), label_ui, choices = avail_genes, selected = saved_gene)
    })
    
    # Render cell type selector dynamically based on transcriptomics DE results
    output$cell_type_selector_ui <- renderUI({
      gene_de <- shared_data$gene_de_results()
      if (is.null(gene_de) || !"CellType" %in% names(gene_de)) {
        return(NULL)
      }
      cell_types <- unique(gene_de$CellType)
      cell_types <- cell_types[!is.na(cell_types) & cell_types != ""]
      if (length(cell_types) <= 1) {
        return(NULL)
      }
      selectInput(
        ns("cell_type_filter_cross"),
        tagList(
          "Filter Cell Type / Cluster:",
          bslib::tooltip(
            icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
            "Restricts transcriptomics fold-change context to a specific cell cluster when scRNA-seq / cluster-annotated DE tables are loaded."
          )
        ),
        choices = c("All", cell_types), selected = "All"
      )
    })
    
    # Processed lipid DE results with fallback fold change calculation from raw tables if de_results is NULL
    annotated_lipid_de <- reactive({
      lipid_de <- shared_data$de_results()
      if (is.null(lipid_de) || nrow(lipid_de) == 0) {
        mat <- shared_data$data_processed()
        meta <- shared_data$all_metadata()
        if (is.null(mat) || is.null(meta) || ncol(mat) < 3) return(NULL)
        
        group_vec <- if ("Population" %in% names(meta) && length(unique(meta$Population)) > 1) {
          meta$Population
        } else if ("Condition" %in% names(meta) && length(unique(meta$Condition)) > 1) {
          meta$Condition
        } else {
          meta$Dynamic_DE_Group
        }
        
        if (is.null(group_vec) || length(unique(group_vec)) < 2) return(NULL)
        
        unique_groups <- unique(group_vec)
        comp_grp <- unique_groups[1]
        ref_grp <- unique_groups[2]
        
        comp_samps <- intersect(meta$FullName[group_vec == comp_grp], colnames(mat))
        ref_samps <- intersect(meta$FullName[group_vec == ref_grp], colnames(mat))
        
        if (length(comp_samps) == 0 || length(ref_samps) == 0) return(NULL)
        
        mat_num <- mat %>% tibble::column_to_rownames("Lipid_Name") %>% as.matrix()
        
        # Calculate Log2FC
        is_logged <- max(mat_num, na.rm = TRUE) < 50
        if (!is_logged) {
          mat_num <- log2(mat_num + 1)
        }
        
        comp_means <- rowMeans(mat_num[, comp_samps, drop=FALSE], na.rm = TRUE)
        ref_means <- rowMeans(mat_num[, ref_samps, drop=FALSE], na.rm = TRUE)
        log2fc_vec <- comp_means - ref_means
        
        lipid_de <- data.frame(
          Lipid_Name = rownames(mat_num),
          Log2FC = log2fc_vec,
          P_Value = 0.01,
          P.Value = 0.01,
          stringsAsFactors = FALSE
        )
      } else {
        if ("log2FC" %in% names(lipid_de)) {
          lipid_de$Log2FC <- lipid_de$log2FC
        }
        if ("p_raw" %in% names(lipid_de)) {
          lipid_de$P_Value <- lipid_de$p_raw
          lipid_de$P.Value <- lipid_de$p_raw
        }
      }
      
      lipid_de
    })
    
    # Aligned data global reactive
    aligned_data_global <- reactive({
      df_abund <- shared_data$data_processed()
      anno <- shared_data$annotationData()
      gene_mat <- shared_data$gene_expression_matrix()
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      
      if (is.null(df_abund) || is.null(anno) || is.null(gene_mat) || is.null(meta)) {
        return(NULL)
      }
      
      scope <- shared_data$corr_scope() %||% "all"
      if (scope == "single") {
        target_coh <- shared_data$corr_cohort()
        if (!is.null(target_coh) && target_coh != "All") {
          if ("Population" %in% names(meta)) {
            meta <- meta %>% dplyr::filter(Population == target_coh)
          } else if ("Condition" %in% names(meta)) {
            meta <- meta %>% dplyr::filter(Condition == target_coh)
          } else if ("Cluster" %in% names(meta)) {
            meta <- meta %>% dplyr::filter(Cluster == target_coh)
          }
        }
      }
      
      samples <- intersect(colnames(df_abund), colnames(gene_mat))
      samples <- intersect(samples, meta$FullName)
      if (length(samples) < 3) {
        return(NULL)
      }
      if ("Lipid_Name" %in% colnames(df_abund)) {
        df_abund <- df_abund %>% tibble::column_to_rownames("Lipid_Name")
      }
      
      list(
        df_abund = df_abund[, samples, drop = FALSE],
        anno = anno,
        gene_mat = gene_mat[, samples, drop = FALSE],
        meta = meta %>% dplyr::filter(FullName %in% samples),
        samples = samples
      )
    })
    
    # Active cell type for filtering gene expression
    active_cell_type <- reactive({
      input$cell_type_filter_cross %||% "All"
    })
    
    # Tidy Rankings calculation logic (Fully reactive, updates instantly)
    corr_rankings <- reactive({
      data <- aligned_data_global()
      if (is.null(data)) return(NULL)
      
      target <- input$target_gene
      req(target)
      if (target == "None available") return(NULL)
      
      g_idx <- which(toupper(rownames(data$gene_mat)) == toupper(target))[1]
      if (is.na(g_idx)) return(NULL)
      
      g_vec <- data$gene_mat[g_idx, ]
      
      # Convert df_abund to numeric matrix
      mat <- data$df_abund
      if (is.null(mat) || nrow(mat) == 0) return(NULL)
      
      if ("Lipid_Name" %in% names(mat)) {
        l_mat <- mat %>% tibble::column_to_rownames("Lipid_Name") %>% as.matrix()
      } else {
        l_mat <- as.matrix(mat)
      }
      
      method <- input$corr_metric %||% "pearson"
      lipid_metrics <- annotated_lipid_de()
      
      withProgress(message = "Target Cross-Explorer", value = 0.30, {
        setProgress(value = 0.65, detail = sprintf("[65/100] Correlating %s against %d lipid species", target, nrow(l_mat)))
        if (exists("compute_fast_cor_and_p", mode = "function")) {
          g_mat_single <- matrix(as.numeric(g_vec), nrow = 1, dimnames = list(target, names(g_vec)))
          cor_res <- compute_fast_cor_and_p(l_mat, g_mat_single, method = method)
          r_vec <- as.numeric(cor_res$r[, 1])
          valid_mask <- !is.na(r_vec)
          if (!any(valid_mask)) return(NULL)
          
          l_names_valid <- rownames(l_mat)[valid_mask]
          r_valid <- r_vec[valid_mask]
          l_de_pval <- rep(NA_real_, length(l_names_valid))
          if (!is.null(lipid_metrics) && "Lipid_Name" %in% names(lipid_metrics) && "P_Value" %in% names(lipid_metrics)) {
            m_idx <- match(tolower(l_names_valid), tolower(lipid_metrics$Lipid_Name))
            l_de_pval <- lipid_metrics$P_Value[m_idx]
          }
          df_res <- data.frame(
            Lipid = l_names_valid,
            Correlation = r_valid,
            P_Value = l_de_pval,
            stringsAsFactors = FALSE
          )
        } else {
          res_list <- list()
          for (l_name in rownames(l_mat)) {
            l_vec <- l_mat[l_name, ]
            sd_l <- sd(l_vec, na.rm = TRUE)
            sd_g <- sd(g_vec, na.rm = TRUE)
            if (is.na(sd_l) || is.na(sd_g) || sd_l == 0 || sd_g == 0) next
            ctest <- tryCatch(cor.test(l_vec, g_vec, method = method, use = "complete.obs"), error = function(e) NULL)
            if (is.null(ctest)) next
            l_de_pval <- NA_real_
            if (!is.null(lipid_metrics)) {
              match_idx <- which(tolower(lipid_metrics$Lipid_Name) == tolower(l_name))[1]
              if (!is.na(match_idx)) l_de_pval <- lipid_metrics$P_Value[match_idx]
            }
            res_list[[length(res_list) + 1]] <- data.frame(
              Lipid = l_name, Correlation = as.numeric(ctest$estimate), P_Value = l_de_pval, stringsAsFactors = FALSE
            )
          }
          if (length(res_list) == 0) return(NULL)
          df_res <- do.call(rbind, res_list)
        }
        
        df_res <- df_res %>% dplyr::arrange(desc(abs(Correlation)))
        df_res$Method <- if (method == "pearson") "Pearson (r)" else "Spearman (rho)"
        scope <- shared_data$corr_scope() %||% "all"
        cohort <- shared_data$corr_cohort() %||% "All"
        df_res$Mode <- if (scope == "single") paste("Within", cohort) else "Across All Cohorts"
        setProgress(value = 1.0, detail = "[100/100] Target Cross-Explorer ready.")
        df_res
      })
    })
    
    rv_tce_lipid <- reactiveVal(NULL)

    observeEvent(input$lipidCorrTable_rows_selected, {
      rankings <- corr_rankings()
      req(rankings, input$lipidCorrTable_rows_selected)
      idx <- input$lipidCorrTable_rows_selected[1]
      if (idx <= nrow(rankings)) {
        rv_tce_lipid(rankings$Lipid[idx])
      }
    })

    rv_tce_violin_height <- reactiveVal(460)
    rv_tce_bar_height    <- reactiveVal(480)
    observeEvent(input$plot_height_tce_violin, {
      if (!is.null(input$plot_height_tce_violin) && input$plot_height_tce_violin != rv_tce_violin_height()) {
        rv_tce_violin_height(as.numeric(input$plot_height_tce_violin))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_tce_bar, {
      if (!is.null(input$plot_height_tce_bar) && input$plot_height_tce_bar != rv_tce_bar_height()) {
        rv_tce_bar_height(as.numeric(input$plot_height_tce_bar))
      }
    }, ignoreInit = TRUE)

    output$tce_cards_container_ui <- renderUI({
      h_v <- as.numeric(rv_tce_violin_height() %||% 460)
      h_b <- as.numeric(rv_tce_bar_height() %||% 480)
      cur_v_h <- as.numeric(isolate(rv_tce_violin_height()) %||% 460)
      cur_b_h <- as.numeric(isolate(rv_tce_bar_height()) %||% 480)
      data <- tryCatch(aligned_data_global(), error = function(e) NULL)
      cohorts <- if (!is.null(data) && !is.null(data$meta) && "Dynamic_DE_Group" %in% names(data$meta)) {
        unique(clean_plot_label(as.character(data$meta$Dynamic_DE_Group)))
      } else {
        "Baseline"
      }
      cur_ref <- isolate(input$tce_violin_ref) %||% cohorts[1]
      if (!(cur_ref %in% cohorts)) cur_ref <- cohorts[1]

      card_violin <- card(
        fill = FALSE,
        class = "shadow-sm mb-3",
        card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2 fw-bold py-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$span("1. Target Gene & Paired Lipid Species Cohort Violin Distributions"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Non-overlapping cohort violin, boxplot, and sample-level jitter distributions for the selected Target Gene and its top correlated (or table-selected) Lipid Species with Welch's t-test significance brackets."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadGeneCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadGenePDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Violin Ref Group:"),
              div(style = "width: 155px;", selectInput(ns("tce_violin_ref"), label = NULL, choices = cohorts, selected = cur_ref, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Sig:"),
              div(
                style = "width: 110px;",
                selectInput(
                  ns("tce_sig_mode"),
                  label = NULL,
                  choices = c("Stars (*)" = "stars", "P-val" = "pval", "Hide" = "none"),
                  selected = isolate(input$tce_sig_mode) %||% "stars",
                  width = "100%"
                )
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Violin Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_tce_violin"), label = NULL, min = 320, max = 1400, value = cur_v_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            plotOutput(ns("geneExprPlot"), height = paste0(h_v, "px")),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("tce_violin_stat_note"))
        )
      )

      card_bar <- card(
        fill = FALSE,
        class = "shadow-sm mb-3",
        card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2 fw-bold py-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$span("2. Top Positively & Negatively Correlated Lipid Species Barplot"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Horizontal bar chart of the top positively correlated (red) and top negatively correlated (blue) individual lipid species for the target gene."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadLipidCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadLipidPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Top K Bars:"),
              div(style = "width: 130px;", sliderInput(ns("tce_top_k"), label = NULL, min = 3, max = 15, value = isolate(input$tce_top_k) %||% 6, step = 1, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Barplot Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_tce_bar"), label = NULL, min = 320, max = 1400, value = cur_b_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            plotlyOutput(ns("lipidCorrBarPlot"), height = paste0(h_b, "px")),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("tce_bar_stat_note"))
        )
      )

      tagList(card_violin, card_bar)
    })

    output$tce_violin_stat_note <- renderUI({
      target <- clean_plot_label(input$target_gene %||% "Target Gene")
      rankings <- tryCatch(corr_rankings(), error = function(e) NULL)
      sel_lip <- rv_tce_lipid()
      if (is.null(sel_lip) && !is.null(rankings) && nrow(rankings) > 0) sel_lip <- rankings$Lipid[1]
      base_ref <- clean_plot_label(input$tce_violin_ref %||% "Baseline")
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Non-overlapping cohort violin density and interquartile boxplot distributions compare normalized transcript abundance of %s (left) alongside Log2 abundance of paired lipid species %s (right), with pairwise two-sided Welch's t-test significance brackets relative to '%s' (* P < 0.05, ** P < 0.01, *** P < 0.001).",
          target, clean_plot_label(sel_lip %||% "Top Correlated Species"), base_ref
        )
      )
    })

    output$tce_bar_stat_note <- renderUI({
      target <- clean_plot_label(input$target_gene %||% "Target Gene")
      meth <- if (identical(input$corr_metric, "spearman")) "Spearman rank correlation (rho)" else "Pearson linear correlation (r)"
      k_top <- as.integer(input$tce_top_k %||% 6)
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Horizontal bars display the top %d positively correlated (red) and top %d negatively correlated (blue) individual molecular lipid species paired with %s across aligned samples using %s.",
          k_top, k_top, target, meth
        )
      )
    })

    # Non-overlapping ggplot violin builder for Target Gene + Top/Selected Lipid Species
    buildGeneExprGGPlot <- reactive({
      data <- aligned_data_global()
      if (is.null(data)) return(NULL)
      
      target <- input$target_gene
      req(target)
      if (target == "None available") return(NULL)
      
      idx <- which(toupper(rownames(data$gene_mat)) == toupper(target))[1]
      if (is.na(idx)) return(NULL)

      rankings <- tryCatch(corr_rankings(), error = function(e) NULL)
      sel_lip <- rv_tce_lipid()
      if (is.null(sel_lip) || !(sel_lip %in% rownames(data$df_abund))) {
        sel_lip <- if (!is.null(rankings) && nrow(rankings) > 0 && rankings$Lipid[1] %in% rownames(data$df_abund)) {
          rankings$Lipid[1]
        } else {
          rownames(data$df_abund)[1]
        }
      }

      samps <- data$samples
      g_raw <- as.numeric(data$gene_mat[idx, samps])
      l_raw <- as.numeric(data$df_abund[sel_lip, samps])
      g_val <- if (max(g_raw, na.rm = TRUE) > 50 && all(g_raw >= 0, na.rm = TRUE)) log2(g_raw + 1) else g_raw
      l_val <- if (max(l_raw, na.rm = TRUE) > 50 && all(l_raw >= 0, na.rm = TRUE)) log2(l_raw + 1) else l_raw

      group_col <- if ("Dynamic_DE_Group" %in% names(data$meta) && length(unique(data$meta$Dynamic_DE_Group)) > 1) {
        "Dynamic_DE_Group"
      } else if ("Population" %in% names(data$meta) && length(unique(data$meta$Population)) > 1) {
        "Population"
      } else if ("Condition" %in% names(data$meta) && length(unique(data$meta$Condition)) > 1) {
        "Condition"
      } else {
        "DisplayLabel"
      }
      grp_clean <- clean_plot_label(as.character(data$meta[[group_col]][match(samps, data$meta$FullName)]))

      gen_lbl <- paste0("Target Gene: ", clean_plot_label(target))
      lip_lbl <- paste0("Paired Species: ", clean_plot_label(sel_lip))

      long_v <- rbind(
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = gen_lbl, Plot_Value = g_val, stringsAsFactors = FALSE),
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = lip_lbl, Plot_Value = l_val, stringsAsFactors = FALSE)
      )
      long_v <- long_v[is.finite(long_v$Plot_Value), , drop = FALSE]
      long_v$Feature <- factor(long_v$Feature, levels = c(gen_lbl, lip_lbl))
      long_v$X_Grp <- factor(long_v$GroupingVal, levels = unique(grp_clean))
      long_v$GroupingVal <- long_v$X_Grp
      long_v$Significance <- "ns"
      long_v$P_Value <- NA_real_

      base_ref <- input$tce_violin_ref %||% levels(long_v$GroupingVal)[1]
      if (!(base_ref %in% levels(long_v$GroupingVal))) base_ref <- levels(long_v$GroupingVal)[1]
      sig_mode <- input$tce_sig_mode %||% "stars"

      if (!identical(sig_mode, "none") && length(levels(long_v$GroupingVal)) >= 2) {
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

      cmap <- if (exists("resolve_global_violin_colors", mode = "function")) {
        resolve_global_violin_colors(levels(long_v$GroupingVal), shared_data = shared_data, palette_name = "Set1")
      } else {
        initialize_color_map(levels(long_v$GroupingVal), palette_name = "Set1")
      }
      y_labs <- c("Log2 Gene Expression", "Log2 Lipid Abundance")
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
            sig_display_type = if (identical(sig_mode, "pval")) "pvalue" else "star",
            show_legend = FALSE,
            facet_fontsize = 11,
            sig_threshold = if (identical(sig_mode, "none")) -1 else 0.05
          ),
          error = function(e) NULL
        )
        if (!is.null(p_out)) return(p_out)
      }

      ggplot(long_v, aes(x = GroupingVal, y = Plot_Value, fill = GroupingVal)) +
        geom_violin(trim = FALSE, color = "black", linewidth = 0.2, alpha = 0.8) +
        geom_boxplot(width = 0.2, fill = "white", color = "black", outlier.shape = NA, linewidth = 0.2) +
        geom_jitter(width = 0.1, shape = 21, color = "black", size = 2, fill = "white", stroke = 1) +
        facet_wrap(~ Feature, scales = "free_y", nrow = 1) +
        scale_fill_manual(values = cmap) +
        theme_classic(base_size = 14) +
        theme(legend.position = "none", aspect.ratio = 0.95, axis.text.x = element_text(size = 12, angle = 45, hjust = 1, face = "bold")) +
        labs(x = NULL, y = "Log2 Expression / Abundance")
    })
    
    buildLipidCorrGGPlot <- reactive({
      rankings <- corr_rankings()
      if (is.null(rankings) || nrow(rankings) == 0) return(NULL)
      
      k_top <- as.integer(input$tce_top_k %||% 6)
      top_pos <- head(rankings %>% dplyr::filter(Correlation > 0), k_top)
      top_neg <- head(rankings %>% dplyr::filter(Correlation < 0) %>% dplyr::arrange(Correlation), k_top)
      plot_df <- rbind(top_pos, top_neg)
      if (nrow(plot_df) == 0) plot_df <- head(rankings, k_top * 2)
      plot_df <- plot_df[!duplicated(plot_df$Lipid), ]
      
      plot_df <- plot_df %>% arrange(Correlation)
      plot_df$LipidLabel <- clean_plot_label(plot_df$Lipid)
      plot_df$LipidLabel <- factor(plot_df$LipidLabel, levels = unique(plot_df$LipidLabel))
      
      ggplot(plot_df, aes(x = LipidLabel, y = Correlation, fill = Correlation)) +
        geom_bar(stat = "identity", width = 0.65, color = "black", linewidth = 0.25) +
        scale_fill_gradient2(low = "#2166AC", mid = "#f8f9fa", high = "#B2182B", midpoint = 0, limits = c(-1, 1)) +
        coord_flip() +
        labs(title = paste("Top Correlated Lipids with", clean_plot_label(input$target_gene)), x = NULL, y = rankings$Method[1]) +
        theme_minimal(base_size = 11) +
        theme(
          plot.title = element_text(face = "bold", size = 11, hjust = 0.5),
          axis.title = element_text(size = 9.5, face = "bold"),
          axis.text.y = element_text(face = "bold"),
          legend.position = "none"
        )
    })

    buildLipidCorrBarPlot <- reactive({
      p <- buildLipidCorrGGPlot()
      if (is.null(p)) {
        return(plot_ly() %>% layout(title = list(text = "No correlation rankings available.", font = list(size = 14))))
      }
      ggplotly(p)
    })
    
    # Outputs renderers
    output$geneExprPlot <- renderPlot({
      target_dev <- grDevices::dev.cur()
      invisible(input$geneExprPlot_size)
      p_v <- buildGeneExprGGPlot()
      validate(need(!is.null(p_v), "Please upload multi-omics data to display gene and species violin distributions."))
      if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
        grDevices::dev.set(target_dev)
      }
      print(p_v)
    }, res = 96)
    
    output$lipidCorrBarPlot <- renderPlotly({
      if (is.null(corr_rankings())) {
        return(plot_ly() %>% layout(title = list(text = "Please upload multi-omics data to display correlated lipids.", font = list(size = 13))))
      }
      buildLipidCorrBarPlot()
    })
    
    output$lipidCorrTable <- DT::renderDataTable({
      rankings <- corr_rankings()
      req(rankings)
      
      DT::datatable(
        rankings %>% dplyr::select(Lipid, Correlation, P_Value, Mode) %>% 
          mutate(Lipid = clean_plot_label(Lipid),
                 Correlation = round(Correlation, 3), 
                 P_Value = ifelse(is.na(P_Value), "-", sprintf("%.4g", P_Value))),
        colnames = c("Lipid Species Name", rankings$Method[1], "Lipid DE P-value", "Correlation Mode"),
        options = list(pageLength = 6, dom = "ltp"),
        selection = "single",
        rownames = FALSE
      )
    })
    
    output$crossExplorerCaptionUI <- renderUI({
      target <- input$target_gene
      rankings <- corr_rankings()
      
      if (is.null(rankings) || nrow(rankings) == 0) {
        return(NULL)
      }
      
      pos_corr <- sum(rankings$Correlation > 0, na.rm=TRUE)
      neg_corr <- sum(rankings$Correlation < 0, na.rm=TRUE)
      
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Species-level co-expression screening evaluated %d quantified lipid species against %s (%s): %d positively correlated species and %d negatively correlated species. Click any row in the ranking table to update the paired species violin above.",
          as.integer(nrow(rankings)), clean_plot_label(target), rankings$Method[1], as.integer(pos_corr), as.integer(neg_corr)
        )
      )
    })
    
    # Vector PDF downloads using ggsave
    output$downloadGenePDF <- downloadHandler(
      filename = function() paste0("Gene_And_Species_Violins_", format(Sys.time(), "%Y%m%d_%H%M"), ".pdf"),
      content = function(file) {
        p_v <- buildGeneExprGGPlot()
        req(p_v)
        ggsave(file, plot = p_v, width = 10.5, height = 5.5, device = "pdf")
      }
    )
    
    output$downloadLipidPDF <- downloadHandler(
      filename = function() paste0("Top_Correlated_Lipids_", format(Sys.time(), "%Y%m%d_%H%M"), ".pdf"),
      content = function(file) {
        p_b <- buildLipidCorrGGPlot()
        req(p_b)
        ggsave(file, plot = p_b, width = 9, height = 6.5, device = "pdf")
      }
    )
    
    # CSV Data Downloads
    output$downloadGeneCSV <- downloadHandler(
      filename = function() paste0("Gene_Expression_Distribution_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        data <- aligned_data_global()
        if (is.null(data)) {
          writeLines("No data available.", file)
          return()
        }
        target <- input$target_gene
        req(target)
        idx <- which(toupper(rownames(data$gene_mat)) == toupper(target))[1]
        if (is.na(idx)) {
          writeLines("No data available.", file)
          return()
        }
        df <- data.frame(
          Sample = data$samples,
          Expression = data$gene_mat[idx, ],
          Group = data$meta$DisplayLabel[match(data$samples, data$meta$FullName)],
          stringsAsFactors = FALSE
        )
        write_spreadsheet_csv(df, file, row.names = FALSE)
      }
    )
    
    output$downloadLipidCSV <- downloadHandler(
      filename = function() paste0("Top_Correlated_Lipids_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        rankings <- corr_rankings()
        if (is.null(rankings) || nrow(rankings) == 0) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(rankings, file, row.names = FALSE)
      }
    )
    
    output$downloadTableCSV <- downloadHandler(
      filename = function() paste0("Lipid_Gene_Correlation_Rankings_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        rankings <- corr_rankings()
        if (is.null(rankings) || nrow(rankings) == 0) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(rankings, file, row.names = FALSE)
      }
    )

    observeEvent(input$show_stats_detail, {
      data <- aligned_data_global()
      rankings <- corr_rankings()
      extra_lines <- c(
        sprintf("   - Active Sub-Module        : Target Cross-Explorer (Gene-to-Species Screen)"),
        sprintf("   - Selected Target Gene     : %s", input$target_gene %||% "N/A"),
        sprintf("   - Correlation Estimator    : %s", if ((input$corr_metric %||% "pearson") == "pearson") "Pearson Linear (r)" else "Spearman Rank (rho)"),
        sprintf("   - Aligned Paired Samples   : %d", if (!is.null(data)) length(data$samples) else 0L),
        sprintf("   - Screened Lipid Species   : %d", if (!is.null(rankings)) nrow(rankings) else 0L)
      )
      if (!is.null(rankings) && nrow(rankings) > 0) {
        top_row <- rankings[1, , drop = FALSE]
        extra_lines <- c(
          extra_lines,
          sprintf("   - Strongest Association    : %s (r = %.4f, Lipid DE P = %s)",
                  top_row$Lipid, top_row$Correlation,
                  ifelse(is.na(top_row$P_Value), "N/A", sprintf("%.4g", top_row$P_Value))),
          sprintf("   - Directionality Split     : Positive (r > 0): %d | Negative (r < 0): %d",
                  sum(rankings$Correlation > 0, na.rm = TRUE),
                  sum(rankings$Correlation < 0, na.rm = TRUE))
        )
      }
      report_txt <- if (exists("build_multiomics_stats_report", mode = "function")) {
        build_multiomics_stats_report(shared_data, module_title = "Target Cross-Explorer", extra_lines = extra_lines)
      } else {
        paste(extra_lines, collapse = "\n")
      }
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(report_txt)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Target Cross-Explorer")
    })
    
  })
}
