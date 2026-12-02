# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/18_correlation_explorer_module.R
# Correlation Explorer Module: Interactive tool to map correlations across the integrated datasets.

correlation_explorer_ui <- function(id) {
  ns <- NS(id)
  
  layout_sidebar(
    sidebar = sidebar(
      width = 330,
      open = "desktop",
      accordion(
        open = c("1. Target Pair & Nomenclature", "2. Correlation Model"),
        multiple = TRUE,
        accordion_panel(
          "1. Target Pair & Nomenclature", icon = icon("font"),
          selectInput(
            ns("nomenclature_species"),
            tags$span("Gene Nomenclature Species:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Adapts gene symbol capitalization (Mouse MGI vs. Human HGNC) when screening lipid-metabolizing enzyme orthologs.")),
            choices = c("Mouse" = "mouse", "Human" = "human"),
            selected = "mouse"
          ),
          selectizeInput(
            ns("select_lipid"),
            tags$span("Select Lipid Species/Class/Feature/Ratio:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Select any individual lipid species, summed lipid class, structural feature, or functional ratio to inspect its co-expression profile.")),
            choices = NULL, options = list(placeholder = 'Type to search')
          ),
          selectizeInput(
            ns("select_gene"),
            tags$span("Select Gene Symbol:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Select any expressed transcript symbol from the aligned Bulk RNA-seq matrix to plot against the selected lipid feature.")),
            choices = NULL, options = list(placeholder = 'Type to search gene')
          )
        ),
        accordion_panel(
          "2. Correlation Model", icon = icon("scale-balanced"),
          selectInput(
            ns("corr_type"),
            tags$span("Correlation Mode:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Evaluates correlation across individual aligned biological replicates (Sample-level) or across cohort group averages (Cohort-level).")),
            choices = c("Sample-level (Across Aligned Samples)" = "sample",
                        "Cohort-level (Across Mapped Groups)" = "cohort"),
            selected = "sample"
          ),
          selectInput(
            ns("corr_method"),
            tags$span("Correlation Method:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects parametric Pearson linear correlation (r) or non-parametric Spearman rank correlation (rho).")),
            choices = c("Pearson" = "pearson", "Spearman" = "spearman"),
            selected = "pearson"
          ),
          helpText("Tip: Click a point on the volcano plot or select a row in the rankings table to load the scatter plot.")
        )
      ),
      actionButton(
        ns("show_stats_detail"),
        tags$span("Show Statistic Detail", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #1D4ED8; cursor: pointer;"), "Calculates the statistical details underlying the global correlation volcano screening and displays them in the Statistics Console.")),
        icon = icon("arrow-right-long"), class = "btn-info btn-show-stats w-100 mt-3"
      )
    ),
    render_tab_intro_card(
      title = "Correlation Explorer: Genome-Wide Enzyme vs. Lipidome Volcano & Co-Expression",
      subtitle = "This module screens genome-wide metabolic enzyme transcripts against lipid classes, structural features, functional ratios, and individual species:",
      bullets = list(
        tags$li(tags$strong("Global Correlation Volcano (Left):"), " Plots correlation coefficient (R) on the X-axis against statistical significance (-Log10 P-value) on the Y-axis across all curated lipid-enzyme pairs."),
        tags$li(tags$strong("Violin & Co-Expression Regression (Right):"), " Click any point on the correlation volcano or row in the top-pairs table to inspect non-overlapping cohort violin distributions (Lipid Feature & Enzyme Gene) stacked above the sample-level linear regression fit.")
      ),
      collapse_id = ns("intro_collapse")
    ),
    uiOutput(ns("corr_explorer_main_container")),
    card(
      class = "mt-3 shadow-sm",
      card_header(
        class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
        tags$span(
          "Top Coregulated Pairs (Ranked by Significance - Click Row to Inspect)",
          bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Complete ranking of evaluated lipid-gene pairs ordered by ascending two-tailed correlation P-value.")
        ),
        downloadButton(ns("downloadTopPairsCSV"), "Export Top Pairs (CSV)", class = "btn-xs btn-outline-success", icon = icon("file-csv"))
      ),
      card_body(DT::dataTableOutput(ns("topPairsTable")))
    )
  )
}

correlation_explorer_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Store currently selected pair and lazy tab mount state
    selected_pair <- reactiveValues(
      lipid = NULL,
      gene = NULL
    )
    tab_mounted <- reactiveVal(FALSE)
    
    # Session restore observer
    observe({
      req(shared_data$get_restored_input)
      
      saved_species <- shared_data$get_restored_input(ns("nomenclature_species"), "mouse")
      saved_type <- shared_data$get_restored_input(ns("corr_type"), "sample")
      saved_method <- shared_data$get_restored_input(ns("corr_method"), "pearson")
      
      updateSelectInput(session, "nomenclature_species", selected = saved_species)
      updateSelectInput(session, "corr_type", selected = saved_type)
      updateSelectInput(session, "corr_method", selected = saved_method)
    })
    
    # Processed data alignment and multi-omics feature aggregation
    aligned_data <- reactive({
      df_abund <- shared_data$data_processed()
      anno <- shared_data$annotationData()
      gene_mat <- shared_data$gene_expression_matrix()
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      
      if (is.null(df_abund) || is.null(anno) || is.null(gene_mat) || is.null(meta)) {
        return(NULL)
      }
      
      # Filter samples by active cohort scope if chosen
      scope <- shared_data$corr_scope() %||% "all"
      scope <- if (is.null(scope) || length(scope) == 0) "all" else scope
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
      if (length(samples) < 3) return(NULL)
      
      # 1. Base subclasses (Glycerophospholipid, Sphingolipid, Mediators, etc.)
      df_joined <- df_abund %>% dplyr::left_join(anno, by = "Lipid_Name")
      df_joined$PathwayClass <- map_lipid_to_pathway_class(df_joined$hyperclass, df_joined$subclass, PC_REVERSE_CLASS_MAP)
      df_joined_class <- df_joined %>% dplyr::filter(!is.na(PathwayClass))
      
      base_subclass_mat <- NULL
      if (nrow(df_joined_class) > 0) {
        df_class_abund <- df_joined_class %>%
          dplyr::group_by(PathwayClass) %>%
          dplyr::summarise(dplyr::across(dplyr::all_of(samples), function(x) sum(x, na.rm = TRUE)), .groups = "drop")
        base_subclass_mat <- as.matrix(df_class_abund %>% tibble::column_to_rownames("PathwayClass"))
      }
      
      # 2. Add structural features sums
      struct_db <- read.csv("data/lipid_structural_features_mapping.csv", stringsAsFactors = FALSE)
      struct_sums_list <- lapply(1:nrow(struct_db), function(i) {
        rule <- struct_db$Lipid_Query_Rule[i]
        matching_idx <- tryCatch({
          with(anno, eval(parse(text = rule)))
        }, error = function(e) rep(FALSE, nrow(anno)))
        matching_idx[is.na(matching_idx)] <- FALSE
        matching_lipids <- anno$Lipid_Name[matching_idx]
        if (length(matching_lipids) == 0) return(rep(0.0, length(samples)))
        colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
      })
      names(struct_sums_list) <- struct_db$Feature_Name
      struct_mat <- do.call(rbind, struct_sums_list)
      
      # 3. Add functional ratios
      subclasses_db <- read.csv("data/lipid_subclasses_mapping.csv", stringsAsFactors = FALSE)
      subclass_sums <- lapply(1:nrow(subclasses_db), function(i) {
        code <- subclasses_db$Lipid_Subclass_Code[i]
        matching_lipids <- anno$Lipid_Name[anno$subclass == code]
        if (length(matching_lipids) == 0) return(rep(0.0, length(samples)))
        colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
      })
      names(subclass_sums) <- subclasses_db$Lipid_Subclass_Code
      
      env_list <- list(
        PC = subclass_sums[["GP_PC"]] %||% rep(0.0, length(samples)),
        PE = subclass_sums[["GP_PE"]] %||% rep(0.0, length(samples)),
        PE_P = subclass_sums[["GP_PE_P"]] %||% rep(0.0, length(samples)),
        PE_E = subclass_sums[["GP_PE_E"]] %||% rep(0.0, length(samples)),
        TG = subclass_sums[["GL_TAG"]] %||% rep(0.0, length(samples)),
        DG = subclass_sums[["GL_DAG"]] %||% rep(0.0, length(samples)),
        CL = subclass_sums[["GP_CL"]] %||% rep(0.0, length(samples)),
        LPC = subclass_sums[["GP_LPC"]] %||% rep(0.0, length(samples)),
        LPE = subclass_sums[["GP_LPE"]] %||% rep(0.0, length(samples)),
        LPG = subclass_sums[["GP_LPG"]] %||% rep(0.0, length(samples)),
        LPI = subclass_sums[["GP_LPI"]] %||% rep(0.0, length(samples)),
        LPS = subclass_sums[["GP_LPS"]] %||% rep(0.0, length(samples)),
        PG = subclass_sums[["GP_PG"]] %||% rep(0.0, length(samples)),
        PI = subclass_sums[["GP_PI"]] %||% rep(0.0, length(samples)),
        PS = subclass_sums[["GP_PS"]] %||% rep(0.0, length(samples)),
        PA = subclass_sums[["GP_PA"]] %||% rep(0.0, length(samples)),
        LPA = subclass_sums[["GP_LPA"]] %||% rep(0.0, length(samples)),
        Cer = subclass_sums[["SP_Cer"]] %||% rep(0.0, length(samples)),
        HexCer = subclass_sums[["SP_HexCer"]] %||% rep(0.0, length(samples)),
        Hex2Cer = subclass_sums[["SP_Hex2Cer"]] %||% rep(0.0, length(samples)),
        SM = subclass_sums[["SP_SM"]] %||% rep(0.0, length(samples)),
        CE = subclass_sums[["ST_CE"]] %||% rep(0.0, length(samples)),
        ACar = subclass_sums[["GP_ACar"]] %||% rep(0.0, length(samples))
      )
      
      get_cond_sum <- function(cond_expr) {
        matching_idx <- tryCatch({
          with(anno, eval(parse(text = cond_expr)))
        }, error = function(e) rep(FALSE, nrow(anno)))
        matching_idx[is.na(matching_idx)] <- FALSE
        matching_lipids <- anno$Lipid_Name[matching_idx]
        if (length(matching_lipids) == 0) return(rep(0.0, length(samples)))
        colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
      }
      
      env_list$Total <- colSums(df_abund[, samples, drop = FALSE], na.rm = TRUE)
      env_list$SFA <- get_cond_sum("Has_SFA == TRUE")
      env_list$MUFA <- get_cond_sum("Has_MUFA == TRUE")
      env_list$PUFA <- get_cond_sum("Has_PUFA == TRUE")
      env_list$LCFA <- get_cond_sum("Has_LCFA == TRUE")
      env_list$VLCFA <- get_cond_sum("Has_VLCFA == TRUE")
      env_list$MCFA <- get_cond_sum("Has_MCFA == TRUE")
      env_list$SCFA <- get_cond_sum("Has_SCFA == TRUE")
      env_list$AA <- get_cond_sum("Has_AA == TRUE")
      env_list$EPA <- get_cond_sum("Has_EPA == TRUE")
      env_list$DHA <- get_cond_sum("Has_DHA == TRUE")
      
      env_list$sum <- function(x) { x }
      
      ratios_db <- read.csv("data/lipid_functional_ratios_mapping.csv", stringsAsFactors = FALSE)
      ratio_sums_list <- lapply(1:nrow(ratios_db), function(i) {
        formula_r <- ratios_db$Lipid_Formula_R[i]
        vals <- tryCatch({
          eval(parse(text = formula_r), envir = env_list)
        }, error = function(e) rep(NA_real_, length(samples)))
        vals[!is.finite(vals)] <- NA_real_
        return(vals)
      })
      names(ratio_sums_list) <- ratios_db$Ratio_Name

      df_sub_samples <- df_abund[, c("Lipid_Name", samples), drop = FALSE]
      am <- tryCatch(shared_data$analysisMode(), error = function(e) "Global Lipidomics") %||% "Global Lipidomics"
      if (am %in% c("Lipid Mediators", "Combined Atlas") && exists("compute_mediator_ratios")) {
        med_r_df <- tryCatch(compute_mediator_ratios(df_sub_samples), error = function(e) NULL)
        if (!is.null(med_r_df) && nrow(med_r_df) > 0) {
          for (cn in setdiff(names(med_r_df), "Sample")) {
            v <- as.numeric(med_r_df[[cn]][match(samples, med_r_df$Sample)])
            v[!is.finite(v)] <- NA_real_
            ratio_sums_list[[cn]] <- v
          }
        }
      }
      if (am == "Combined Atlas" && exists("compute_coupled_precursor_mediator_ratios")) {
        coup_r_df <- tryCatch(compute_coupled_precursor_mediator_ratios(df_sub_samples, anno = anno), error = function(e) NULL)
        if (!is.null(coup_r_df) && nrow(coup_r_df) > 0) {
          for (cn in setdiff(names(coup_r_df), "Sample")) {
            v <- as.numeric(coup_r_df[[cn]][match(samples, coup_r_df$Sample)])
            v[!is.finite(v)] <- NA_real_
            ratio_sums_list[[cn]] <- v
          }
        }
      }

      ratio_mat <- do.call(rbind, ratio_sums_list)
      
      # Merge all subclasses, structural features, and ratios
      lipid_class_mat <- rbind(base_subclass_mat, struct_mat, ratio_mat)
      lipid_class_mat <- lipid_class_mat[rowSums(!is.na(lipid_class_mat)) > 0, , drop = FALSE]
      
      # Prepare matrix of individual lipid species
      lipid_spec_mat <- as.matrix(df_abund %>% tibble::column_to_rownames("Lipid_Name"))
      
      list(
        lipid_class_mat = lipid_class_mat,
        lipid_spec_mat = lipid_spec_mat[, samples, drop = FALSE],
        gene_mat = gene_mat[, samples, drop = FALSE],
        samples = samples,
        meta = meta %>% dplyr::filter(FullName %in% samples)
      )
    })
    
    # Populate dropdown choices dynamically (only when Correlation Explorer tab is mounted)
    observe({
      req(tab_mounted())
      req(!is.null(input$corr_method))
      data <- aligned_data()
      req(data)
      
      class_choices <- if (!is.null(data$lipid_class_mat)) rownames(data$lipid_class_mat) else character(0)
      names(class_choices) <- sapply(class_choices, to_pretty_class)
      
      spec_choices <- rownames(data$lipid_spec_mat)
      names(spec_choices) <- spec_choices
      
      lipid_choices <- c(class_choices, spec_choices)
      gene_choices <- rownames(data$gene_mat)
      
      # Retain restored value or select first choice (isolated to prevent reactive feedback loop)
      saved_lipid <- shared_data$get_restored_input(ns("select_lipid"), lipid_choices[1])
      saved_gene <- shared_data$get_restored_input(ns("select_gene"), gene_choices[1])
      cur_lip <- isolate(selected_pair$lipid)
      cur_gen <- isolate(selected_pair$gene)
      
      updateSelectizeInput(session, "select_lipid", choices = lipid_choices, 
                            selected = if (is.null(cur_lip)) saved_lipid else cur_lip,
                            server = TRUE)
      updateSelectizeInput(session, "select_gene", choices = gene_choices, 
                            selected = if (is.null(cur_gen)) saved_gene else cur_gen,
                            server = TRUE)
    })
    
    # Sync dropdown selection to reactiveValues state
    observeEvent(input$select_lipid, { selected_pair$lipid <- input$select_lipid }, ignoreInit = TRUE)
    observeEvent(input$select_gene, { selected_pair$gene <- input$select_gene }, ignoreInit = TRUE)
    
    # Monitor volcano plot clicks (only when Correlation Explorer tab is mounted)
    observe({
      req(tab_mounted())
      click_data <- suppressWarnings(tryCatch(event_data("plotly_click", source = "corr_volcano"), error = function(e) NULL))
      if (!is.null(click_data)) {
        pt <- click_data$customdata
        if (!is.null(pt) && length(pt) == 2) {
          selected_pair$lipid <- pt[[1]]
          selected_pair$gene <- pt[[2]]
          
          updateSelectizeInput(session, "select_lipid", selected = pt[[1]])
          updateSelectizeInput(session, "select_gene", selected = pt[[2]])
        }
      }
    })
    
    # Calculate all pairwise correlations for Volcano
    volcano_data <- reactive({
      data <- aligned_data()
      req(data)
      
      lipid_names <- if (!is.null(data$lipid_class_mat)) rownames(data$lipid_class_mat) else character(0)
      if (length(lipid_names) == 0) return(NULL)
      
      species <- input$nomenclature_species %||% "mouse"
      all_bio_genes <- get_all_database_genes(species)
      
      row_genes <- rownames(data$gene_mat)
      matched_genes <- all_bio_genes[tolower(all_bio_genes) %in% tolower(row_genes)]
      gene_names <- sapply(matched_genes, function(g) {
        row_genes[which(tolower(row_genes) == tolower(g))[1]]
      })
      gene_names <- unname(gene_names[!is.na(gene_names)])
      gene_names <- unique(gene_names)
      if (length(gene_names) == 0) return(NULL)
      
      samples <- data$samples
      
      if (input$corr_type == "cohort") {
        cohorts <- data$meta$Dynamic_DE_Group
        unique_cohorts <- unique(cohorts)
        if (length(unique_cohorts) < 3) {
          l_mat <- data$lipid_class_mat[lipid_names, samples, drop=FALSE]
          g_mat <- data$gene_mat[gene_names, samples, drop=FALSE]
        } else {
          l_mat <- sapply(unique_cohorts, function(coh) {
            rowMeans(data$lipid_class_mat[lipid_names, cohorts == coh, drop=FALSE], na.rm = TRUE)
          })
          g_mat <- sapply(unique_cohorts, function(coh) {
            rowMeans(data$gene_mat[gene_names, cohorts == coh, drop=FALSE], na.rm = TRUE)
          })
          if (length(lipid_names) == 1) {
            l_mat <- matrix(l_mat, nrow = 1, dimnames = list(lipid_names, unique_cohorts))
          }
          if (length(gene_names) == 1) {
            g_mat <- matrix(g_mat, nrow = 1, dimnames = list(gene_names, unique_cohorts))
          }
        }
      } else {
        l_mat <- data$lipid_class_mat[lipid_names, samples, drop=FALSE]
        g_mat <- data$gene_mat[gene_names, samples, drop=FALSE]
      }
      
      volc_df <- withProgress(message = "Correlation Explorer Volcano", value = 0.25, {
        setProgress(value = 0.60, detail = sprintf("[60/100] Screening %d x %d lipid-gene pairs", length(lipid_names), length(gene_names)))
        if (exists("compute_fast_cor_and_p", mode = "function")) {
          cor_res <- compute_fast_cor_and_p(l_mat[lipid_names, , drop = FALSE], g_mat[gene_names, , drop = FALSE], method = input$corr_method %||% "pearson")
          r_mat <- cor_res$r
          p_mat <- cor_res$p
          valid_idx <- which(!is.na(r_mat) & !is.na(p_mat), arr.ind = TRUE)
          if (nrow(valid_idx) == 0) {
            NULL
          } else {
            df_out <- data.frame(
              Lipid = rownames(r_mat)[valid_idx[, 1]],
              Gene = colnames(r_mat)[valid_idx[, 2]],
              R = as.numeric(r_mat[valid_idx]),
              P = as.numeric(p_mat[valid_idx]),
              stringsAsFactors = FALSE
            )
            setProgress(value = 1.0, detail = sprintf("[100/100] Evaluated %d pairs.", nrow(df_out)))
            df_out
          }
        } else {
          rows_list <- list()
          for (l in lipid_names) {
            for (g in gene_names) {
              l_vec <- l_mat[l, ]
              g_vec <- g_mat[g, ]
              valid <- is.finite(l_vec) & is.finite(g_vec)
              if (sum(valid) >= 3) {
                test_res <- tryCatch(cor.test(l_vec[valid], g_vec[valid], method = input$corr_method), error = function(e) list(estimate = NA_real_, p.value = NA_real_))
                if (!is.na(test_res$estimate)) {
                  rows_list[[length(rows_list) + 1]] <- data.frame(
                    Lipid = l, Gene = g, R = test_res$estimate, P = test_res$p.value, stringsAsFactors = FALSE
                  )
                }
              }
            }
          }
          do.call(rbind, rows_list)
        }
      })
      if (is.null(volc_df) || nrow(volc_df) == 0) return(NULL)
      
      volc_df$log10P <- -log10(pmax(volc_df$P, .Machine$double.xmin))
      volc_df
    })
    
    rv_ce_volcano_height <- reactiveVal(520)
    rv_ce_violin_height  <- reactiveVal(440)
    rv_ce_scatter_height <- reactiveVal(440)
    observeEvent(input$plot_height_ce_volcano, {
      if (!is.null(input$plot_height_ce_volcano) && input$plot_height_ce_volcano != rv_ce_volcano_height()) {
        rv_ce_volcano_height(as.numeric(input$plot_height_ce_volcano))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_ce_violin, {
      if (!is.null(input$plot_height_ce_violin) && input$plot_height_ce_violin != rv_ce_violin_height()) {
        rv_ce_violin_height(as.numeric(input$plot_height_ce_violin))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_ce_scatter, {
      if (!is.null(input$plot_height_ce_scatter) && input$plot_height_ce_scatter != rv_ce_scatter_height()) {
        rv_ce_scatter_height(as.numeric(input$plot_height_ce_scatter))
      }
    }, ignoreInit = TRUE)

    output$corr_explorer_main_container <- renderUI({
      h_volc <- as.numeric(rv_ce_volcano_height() %||% 520)
      h_viol <- as.numeric(rv_ce_violin_height() %||% 440)
      h_scat <- as.numeric(rv_ce_scatter_height() %||% 440)
      cur_volc_h <- as.numeric(isolate(rv_ce_volcano_height()) %||% 520)
      cur_viol_h <- as.numeric(isolate(rv_ce_violin_height()) %||% 440)
      cur_scat_h <- as.numeric(isolate(rv_ce_scatter_height()) %||% 440)
      data <- tryCatch(aligned_data(), error = function(e) NULL)
      cohorts <- if (!is.null(data) && !is.null(data$meta) && "Dynamic_DE_Group" %in% names(data$meta)) {
        unique(clean_plot_label(as.character(data$meta$Dynamic_DE_Group)))
      } else {
        "Baseline"
      }
      cur_ref <- isolate(input$ce_violin_ref) %||% cohorts[1]
      if (!(cur_ref %in% cohorts)) cur_ref <- cohorts[1]

      card_volcano <- card(
        fill = FALSE,
        class = "shadow-sm mb-3",
        card_header(
          class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$span("1. Global Correlation Volcano Plot (Click Any Point to Select Lipid-Gene Pair)"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Screens all pairwise correlations between metabolic enzyme transcripts and lipid classes, structural features, or functional ratios (R vs. -Log10 P-value). Click any point to load that pair into the Violin and Linear Regression cards below."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadVolcanoCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadVolcanoPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Volcano |R| Cutoff:"),
              div(style = "width: 130px;", sliderInput(ns("ce_r_cutoff"), label = NULL, min = 0.1, max = 0.9, value = isolate(input$ce_r_cutoff) %||% 0.4, step = 0.05, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "P-Val Cutoff:"),
              div(style = "width: 90px;", numericInput(ns("ce_p_cutoff"), label = NULL, value = isolate(input$ce_p_cutoff) %||% 0.05, min = 0.0001, max = 0.5, step = 0.01, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Volcano Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_ce_volcano"), label = NULL, min = 320, max = 1400, value = cur_volc_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            plotlyOutput(ns("volcanoPlot"), height = paste0(h_volc, "px")),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("ce_volcano_stat_note"))
        )
      )

      card_violin <- card(
        fill = FALSE,
        class = "shadow-sm mb-3",
        card_header(
          class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$span("2. Selected Lipid & Enzyme Gene Cohort Violin Distributions"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Displays non-overlapping probability density violin distributions and interquartile boxplots for the selected Lipid Feature and Enzyme Gene across experimental cohorts, with pairwise Welch's t-test significance brackets (*, **, ***) relative to Violin Ref Group."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadPairViolinCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadPairViolinPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Violin Ref Group:"),
              div(style = "width: 165px;", selectInput(ns("ce_violin_ref"), label = NULL, choices = cohorts, selected = cur_ref, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Violin Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_ce_violin"), label = NULL, min = 320, max = 1400, value = cur_viol_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            plotOutput(ns("ceViolinPlot"), height = paste0(h_viol, "px")),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("ce_violin_stat_note"))
        )
      )

      card_scatter <- card(
        fill = FALSE,
        class = "shadow-sm mb-3",
        card_header(
          class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$span("3. Sample-Level Enzyme Gene -> Lipid Feature Linear Regression"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Evaluates sample-level co-expression between the selected Enzyme Transcript (X-axis) and Lipid Feature (Y-axis) across aligned samples, overlaid with an ordinary least-squares (OLS) linear regression line, correlation coefficient R, and two-tailed P-value."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadPairScatterCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadPairScatterPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;",
            tags$span(
              class = "small text-secondary",
              icon("chart-line", class = "text-primary me-1"),
              "Interactive sample-level OLS linear regression with hover sample tooltips."
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Regression Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_ce_scatter"), label = NULL, min = 300, max = 1400, value = cur_scat_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            plotlyOutput(ns("pairScatterPlot"), height = paste0(h_scat, "px")),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("ce_scatter_stat_note"))
        )
      )

      tagList(card_volcano, card_violin, card_scatter)
    })

    output$ce_volcano_stat_note <- renderUI({
      df <- tryCatch(volcano_data(), error = function(e) NULL)
      meth <- toupper(input$corr_method %||% "pearson")
      r_cut <- as.numeric(input$ce_r_cutoff %||% 0.4)
      p_cut <- as.numeric(input$ce_p_cutoff %||% 0.05)
      n_tot <- if (!is.null(df)) nrow(df) else 0L
      n_pos <- if (!is.null(df)) sum(df$R > r_cut & df$P < p_cut, na.rm = TRUE) else 0L
      n_neg <- if (!is.null(df)) sum(df$R < -r_cut & df$P < p_cut, na.rm = TRUE) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Volcano screening across %d enzyme-lipid feature pairs using %s correlation (two-tailed Student's t-distribution significance test). At |R| > %.2f and P < %.4g: %d significant positive pairs (red) and %d significant negative pairs (blue). Click any point to inspect its cohort violin and linear regression profiles below.",
          as.integer(n_tot), meth, r_cut, p_cut, as.integer(n_pos), as.integer(n_neg)
        )
      )
    })

    output$ce_violin_stat_note <- renderUI({
      long_v <- tryCatch(ce_violin_long_df(), error = function(e) NULL)
      base_ref <- if (!is.null(long_v) && nrow(long_v) > 0) (long_v$Baseline_Reference[1] %||% "Baseline") else "Baseline"
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Non-overlapping cohort violin density and interquartile boxplot distributions for the selected Lipid Feature (left) and Enzyme Gene transcript (right), with pairwise two-sided Welch's t-test significance brackets relative to '%s' (* P < 0.05, ** P < 0.01, *** P < 0.001).",
          clean_plot_label(base_ref)
        )
      )
    })

    output$ce_scatter_stat_note <- renderUI({
      meth <- toupper(input$corr_method %||% "pearson")
      sel_l <- clean_plot_label(to_pretty_class(selected_pair$lipid %||% "Selected Lipid"))
      sel_g <- clean_plot_label(selected_pair$gene %||% "Selected Gene")
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Sample-level co-expression scatter plot between %s expression (X-axis) and %s abundance (Y-axis), fitted with an Ordinary Least-Squares (OLS) linear regression line and %s correlation coefficient.",
          sel_g, sel_l, meth
        )
      )
    })

    # Volcano Plot Rendering
    output$volcanoPlot <- renderPlotly({
      if (!isolate(tab_mounted())) tab_mounted(TRUE)
      df <- volcano_data()
      if (is.null(df)) {
        p_empty <- plot_ly(source = "corr_volcano") %>% layout(title = list(text = "No regulatory gene or lipid feature overlaps detected.", font = list(size=12)))
        return(suppressWarnings(event_register(p_empty, "plotly_click")))
      }
      
      r_cut <- as.numeric(input$ce_r_cutoff %||% 0.4)
      p_cut <- as.numeric(input$ce_p_cutoff %||% 0.05)
      df$ColorGroup <- "No correlation"
      df$ColorGroup[df$R > r_cut & df$P < p_cut] <- "Significant Positive"
      df$ColorGroup[df$R < -r_cut & df$P < p_cut] <- "Significant Negative"
      df$Lipid_Clean <- clean_plot_label(sapply(df$Lipid, to_pretty_class))
      df$Gene_Clean <- clean_plot_label(df$Gene)
      
      p <- plot_ly(
        data = df,
        x = ~R, y = ~log10P, color = ~ColorGroup,
        colors = c("Significant Positive" = "#d62728", "Significant Negative" = "#1f77b4", "No correlation" = "gray"),
        type = "scatter", mode = "markers",
        marker = list(size = 7, opacity = 0.75),
        customdata = ~mapply(list, Lipid, Gene, SIMPLIFY = FALSE),
        source = "corr_volcano",
        text = ~paste0("Lipid/Ratio: ", Lipid_Clean, "<br>Gene: ", Gene_Clean, "<br>R: ", round(R, 3), "<br>P-Val: ", format.pval(P, 3)),
        hoverinfo = "text"
      ) %>%
        layout(
          xaxis = list(title = "Correlation Coefficient (R)", range = c(-1.1, 1.1)),
          yaxis = list(title = "-Log10 P-Value"),
          shapes = list(
            list(type = "line", x0 = -1.1, x1 = 1.1, y0 = -log10(p_cut), y1 = -log10(p_cut),
                 line = list(color = "rgba(150,150,150,0.5)", dash = "dash")),
            list(type = "line", x0 = r_cut, x1 = r_cut, y0 = 0, y1 = max(df$log10P, na.rm = TRUE) * 1.05,
                 line = list(color = "rgba(180,180,180,0.4)", dash = "dot")),
            list(type = "line", x0 = -r_cut, x1 = -r_cut, y0 = 0, y1 = max(df$log10P, na.rm = TRUE) * 1.05,
                 line = list(color = "rgba(180,180,180,0.4)", dash = "dot"))
          ),
          margin = list(l = 50, r = 20, t = 20, b = 50)
        )
      p <- event_register(p, "plotly_click")
      p
    })

    ce_violin_long_df <- reactive({
      data <- aligned_data()
      req(data)

      sel_lipid <- selected_pair$lipid %||% rownames(data$lipid_class_mat)[1]
      sel_gene <- selected_pair$gene %||% rownames(data$gene_mat)[1]
      if (!is.null(sel_lipid)) sel_lipid <- from_pretty_class(sel_lipid)

      l_vec <- if (sel_lipid %in% rownames(data$lipid_class_mat)) {
        data$lipid_class_mat[sel_lipid, ]
      } else if (sel_lipid %in% rownames(data$lipid_spec_mat)) {
        data$lipid_spec_mat[sel_lipid, ]
      } else {
        data$lipid_class_mat[1, ]
      }
      if (!(sel_gene %in% rownames(data$gene_mat))) sel_gene <- rownames(data$gene_mat)[1]
      g_vec <- data$gene_mat[sel_gene, ]

      samps <- names(l_vec)
      l_val <- if (max(l_vec, na.rm = TRUE) > 50 && all(l_vec >= 0, na.rm = TRUE)) log2(l_vec + 1) else as.numeric(l_vec)
      g_val <- if (max(g_vec, na.rm = TRUE) > 50 && all(g_vec >= 0, na.rm = TRUE)) log2(g_vec + 1) else as.numeric(g_vec)

      grp_clean <- clean_plot_label(data$meta$Dynamic_DE_Group[match(samps, data$meta$FullName)])
      lip_lbl <- paste0("Lipid: ", clean_plot_label(to_pretty_class(sel_lipid)))
      gen_lbl <- paste0("Enzyme Gene: ", clean_plot_label(sel_gene))

      long_v <- rbind(
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = lip_lbl, Plot_Value = l_val, stringsAsFactors = FALSE),
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = gen_lbl, Plot_Value = g_val, stringsAsFactors = FALSE)
      )
      long_v <- long_v[is.finite(long_v$Plot_Value), , drop = FALSE]
      long_v$Feature <- factor(long_v$Feature, levels = c(lip_lbl, gen_lbl))
      long_v$X_Grp <- factor(long_v$GroupingVal, levels = unique(grp_clean))
      long_v$GroupingVal <- long_v$X_Grp
      long_v$Significance <- "ns"
      long_v$P_Value <- NA_real_

      base_ref <- input$ce_violin_ref %||% levels(long_v$GroupingVal)[1]
      if (!(base_ref %in% levels(long_v$GroupingVal))) base_ref <- levels(long_v$GroupingVal)[1]
      long_v$Baseline_Reference <- base_ref

      if (length(levels(long_v$GroupingVal)) >= 2) {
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

    build_ce_violin_ggplot <- reactive({
      long_v <- ce_violin_long_df()
      base_ref <- long_v$Baseline_Reference[1] %||% levels(long_v$GroupingVal)[1]

      cmap <- if (exists("resolve_global_violin_colors", mode = "function")) {
        resolve_global_violin_colors(levels(long_v$GroupingVal), shared_data = shared_data, palette_name = "Set1")
      } else {
        initialize_color_map(levels(long_v$GroupingVal), palette_name = "Set1")
      }
      y_labs <- c("Log2 Lipid Abundance", "Log2 Gene Expression")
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
            sig_display_type = "star",
            show_legend = FALSE,
            facet_fontsize = 11,
            sig_threshold = 0.05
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
        labs(x = NULL, y = "Log2 Abundance / Expression")
    })

    output$ceViolinPlot <- renderPlot({
      target_dev <- grDevices::dev.cur()
      invisible(input$ceViolinPlot_size)
      p_v <- build_ce_violin_ggplot()
      req(p_v)
      if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
        grDevices::dev.set(target_dev)
      }
      print(p_v)
    }, res = 96)
    
    # Selected Pair Scatter Plot Rendering
    output$pairScatterPlot <- renderPlotly({
      data <- aligned_data()
      req(data)
      
      sel_lipid <- selected_pair$lipid
      sel_gene <- selected_pair$gene
      
      if (!is.null(sel_lipid)) {
        sel_lipid <- from_pretty_class(sel_lipid)
      }
      
      if (is.null(sel_lipid) || is.null(sel_gene)) {
        return(plot_ly() %>% layout(title = list(text = "Please select a lipid and gene to plot.", font = list(size=12))))
      }
      
      sel_lipid_pretty <- clean_plot_label(to_pretty_class(sel_lipid))
      sel_gene_clean <- clean_plot_label(sel_gene)
      
      l_vec <- if (sel_lipid %in% rownames(data$lipid_class_mat)) {
        data$lipid_class_mat[sel_lipid, ]
      } else if (sel_lipid %in% rownames(data$lipid_spec_mat)) {
        data$lipid_spec_mat[sel_lipid, ]
      } else {
        return(plot_ly() %>% layout(title = list(text = "Selected lipid not found in aligned matrix.", font = list(size=12))))
      }
      
      if (!sel_gene %in% rownames(data$gene_mat)) {
        return(plot_ly() %>% layout(title = list(text = "Selected gene not found in aligned matrix.", font = list(size=12))))
      }
      
      g_vec <- data$gene_mat[sel_gene, ]
      
      if (input$corr_type == "cohort") {
        cohorts <- data$meta$Dynamic_DE_Group
        unique_cohorts <- unique(cohorts)
        if (length(unique_cohorts) >= 3) {
          l_vec <- sapply(unique_cohorts, function(coh) mean(l_vec[cohorts == coh], na.rm = TRUE))
          g_vec <- sapply(unique_cohorts, function(coh) mean(g_vec[cohorts == coh], na.rm = TRUE))
        }
      }
      
      group_info <- if (input$corr_type == "cohort") {
        clean_plot_label(names(l_vec))
      } else {
        clean_plot_label(data$meta$Dynamic_DE_Group[match(names(l_vec), data$meta$FullName)])
      }
      
      plot_df <- data.frame(
        Gene = g_vec,
        Lipid = l_vec,
        Group = group_info,
        Sample = clean_plot_label(names(l_vec)),
        stringsAsFactors = FALSE
      ) %>% dplyr::filter(is.finite(Gene) & is.finite(Lipid))
      
      if (nrow(plot_df) < 3) {
        return(plot_ly() %>% layout(title = list(text = "Not enough data points for regression.", font = list(size=12))))
      }
      
      fit <- lm(Lipid ~ Gene, data = plot_df)
      r_coef <- cor(plot_df$Gene, plot_df$Lipid, method = input$corr_method, use = "complete.obs")
      p_val <- cor.test(plot_df$Gene, plot_df$Lipid, method = input$corr_method)$p.value
      
      x_range <- seq(min(plot_df$Gene), max(plot_df$Gene), length.out = 100)
      y_pred <- predict(fit, newdata = data.frame(Gene = x_range))
      
      plot_ly() %>%
        add_trace(
          data = plot_df,
          x = ~Gene, y = ~Lipid, color = ~Group,
          type = "scatter", mode = "markers",
          marker = list(size = 10, line = list(color = "black", width = 1)),
          text = ~paste0("Sample: ", Sample, "<br>Gene (", sel_gene_clean, "): ", round(Gene, 2), "<br>Lipid (", sel_lipid_pretty, "): ", round(Lipid, 2)),
          hoverinfo = "text",
          showlegend = TRUE
        ) %>%
        add_trace(
          x = x_range, y = y_pred,
          type = "scatter", mode = "lines",
          line = list(color = "rgba(100,100,100,0.8)", width = 2, dash = "dash"),
          name = "Regression Line",
          hoverinfo = "none",
          showlegend = FALSE
        ) %>%
        layout(
          title = list(text = sprintf("<b>%s</b> vs <b>%s</b>  |  R = %+.3f, two-tailed P = %.4g", sel_gene_clean, sel_lipid_pretty, r_coef, p_val), font = list(size = 12)),
          xaxis = list(title = paste(sel_gene_clean, "Expression")),
          yaxis = list(title = paste(sel_lipid_pretty, "Abundance / Value")),
          margin = list(l = 60, r = 20, t = 45, b = 40)
        )
    })
    
    # Rankings Table Rendering
    output$topPairsTable <- DT::renderDataTable({
      df <- volcano_data()
      req(df)
      
      ranking_df <- df %>%
        dplyr::select(Lipid, Gene, R, P) %>%
        dplyr::arrange(P)
      
      ranking_df$Lipid <- clean_plot_label(sapply(ranking_df$Lipid, to_pretty_class))
      
      DT::datatable(
        ranking_df,
        options = list(pageLength = 10, order = list(3, 'asc'), scrollX = TRUE),
        rownames = FALSE,
        selection = 'single'
      ) %>%
        DT::formatSignif(columns = c("R"), digits = 3) %>%
        DT::formatSignif(columns = c("P"), digits = 4)
    })
    
    # Sync table row selection to selected_pair state
    observe({
      req(input$topPairsTable_rows_selected)
      df <- volcano_data()
      req(df)
      
      ranking_df <- df %>%
        dplyr::select(Lipid, Gene, R, P) %>%
        dplyr::arrange(P)
      
      selected_idx <- input$topPairsTable_rows_selected
      if (selected_idx <= nrow(ranking_df)) {
        selected_pair$lipid <- ranking_df$Lipid[selected_idx]
        selected_pair$gene <- ranking_df$Gene[selected_idx]
        
        updateSelectizeInput(session, "select_lipid", selected = ranking_df$Lipid[selected_idx])
        updateSelectizeInput(session, "select_gene", selected = ranking_df$Gene[selected_idx])
      }
    })
    
    observeEvent(input$show_stats_detail, {
      df <- volcano_data()
      n_pairs <- if (!is.null(df)) nrow(df) else 0L
      n_sig <- if (!is.null(df)) sum(df$P < 0.05 & abs(df$R) > 0.5, na.rm = TRUE) else 0L
      extra <- paste0(
        "   - Active Sub-Module        : Correlation Explorer (Global Correlation Volcano & Regression)\n",
        "   - Active Feature Pair      : Gene = ", (selected_pair$gene %||% "None"), " vs. Lipid Feature = ", (selected_pair$lipid %||% "None"), "\n",
        "   - Correlation Estimator    : ", toupper(input$corr_method %||% "pearson"), " (", (input$corr_type %||% "sample"), " level)\n",
        "   - Significance Formulation : t = r * sqrt((N - 2) / (1 - r^2)), two-tailed Student's t-distribution (df = N - 2)\n",
        "   - Screened Pairs           : ", n_pairs, " total enzyme-feature pairs | Significant (P < 0.05, |R| > 0.5): ", n_sig, "\n"
      )
      msg <- if (exists("build_multiomics_stats_report", mode = "function")) {
        build_multiomics_stats_report(shared_data = shared_data, module_title = "Correlation Explorer", extra_section = extra)
      } else {
        extra
      }
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(msg)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Correlation Explorer")
    })
    
    # Download Handlers for Correlation Explorer
    output$downloadVolcanoCSV <- downloadHandler(
      filename = function() sprintf("Correlation_Explorer_Volcano_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df <- volcano_data()
        req(df)
        write_spreadsheet_csv(df, file, row.names = FALSE)
      }
    )
    
    output$downloadVolcanoPDF <- downloadHandler(
      filename = function() sprintf("Correlation_Explorer_Volcano_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df <- volcano_data()
        req(df)
        r_cut <- as.numeric(input$ce_r_cutoff %||% 0.4)
        p_cut <- as.numeric(input$ce_p_cutoff %||% 0.05)
        df$ColorGroup <- "No correlation"
        df$ColorGroup[df$R > r_cut & df$P < p_cut] <- "Significant Positive"
        df$ColorGroup[df$R < -r_cut & df$P < p_cut] <- "Significant Negative"
        p_gg <- ggplot(df, aes(x = R, y = log10P, color = ColorGroup)) +
          geom_point(alpha = 0.75, size = 2.2) +
          geom_hline(yintercept = -log10(p_cut), linetype = "dashed", color = "gray50") +
          scale_color_manual(values = c("Significant Positive" = "#B2182B", "Significant Negative" = "#2166AC", "No correlation" = "gray70")) +
          theme_bw(base_size = 12) +
          labs(title = "Global Correlation Volcano Plot", x = "Correlation Coefficient (R)", y = "-Log10 P-Value", color = "Status")
        ggsave(file, plot = p_gg, width = 8, height = 6, device = "pdf")
      }
    )

    output$downloadPairViolinCSV <- downloadHandler(
      filename = function() sprintf("Correlation_Explorer_Violins_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df_v <- ce_violin_long_df()
        out_v <- data.frame(
          Sample_ID = as.character(df_v$Sample_ID),
          Cohort = as.character(df_v$GroupingVal),
          Feature_Panel = as.character(df_v$Feature),
          Log2_Value = round(as.numeric(df_v$Plot_Value), 5),
          Baseline_Reference_Cohort = as.character(df_v$Baseline_Reference),
          Welch_P_Value = signif(as.numeric(df_v$P_Value), 4),
          Significance = as.character(df_v$Significance),
          stringsAsFactors = FALSE
        )
        write_spreadsheet_csv(out_v, file, row.names = FALSE)
      }
    )

    output$downloadPairViolinPDF <- downloadHandler(
      filename = function() sprintf("Correlation_Explorer_Violins_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        p_v <- build_ce_violin_ggplot()
        req(p_v)
        ggsave(file, plot = p_v, width = 10, height = 5, device = "pdf")
      }
    )
    
    output$downloadPairScatterCSV <- downloadHandler(
      filename = function() {
        g <- selected_pair$gene %||% "Gene"
        l <- gsub("[^A-Za-z0-9_]", "_", selected_pair$lipid %||% "Lipid")
        sprintf("Correlation_Explorer_Scatter_%s_vs_%s_%s.csv", g, l, format(Sys.Date(), "%Y%m%d"))
      },
      content = function(file) {
        data <- aligned_data()
        req(data)
        sel_lipid <- from_pretty_class(selected_pair$lipid %||% rownames(data$lipid_class_mat)[1])
        sel_gene <- selected_pair$gene %||% rownames(data$gene_mat)[1]
        l_vec <- if (sel_lipid %in% rownames(data$lipid_class_mat)) data$lipid_class_mat[sel_lipid, ] else if (sel_lipid %in% rownames(data$lipid_spec_mat)) data$lipid_spec_mat[sel_lipid, ] else NULL
        req(l_vec, sel_gene %in% rownames(data$gene_mat))
        g_vec <- data$gene_mat[sel_gene, ]
        group_info <- data$meta$Dynamic_DE_Group[match(names(l_vec), data$meta$FullName)]
        out_df <- data.frame(Sample = names(l_vec), Group = group_info, Gene_Symbol = sel_gene, Gene_Expression = as.numeric(g_vec), Lipid_Feature = sel_lipid, Lipid_Value = as.numeric(l_vec), stringsAsFactors = FALSE)
        write_spreadsheet_csv(out_df, file, row.names = FALSE)
      }
    )
    
    output$downloadPairScatterPDF <- downloadHandler(
      filename = function() {
        g <- selected_pair$gene %||% "Gene"
        l <- gsub("[^A-Za-z0-9_]", "_", selected_pair$lipid %||% "Lipid")
        sprintf("Correlation_Explorer_Scatter_%s_vs_%s_%s.pdf", g, l, format(Sys.Date(), "%Y%m%d"))
      },
      content = function(file) {
        data <- aligned_data()
        req(data)
        sel_lipid <- from_pretty_class(selected_pair$lipid %||% rownames(data$lipid_class_mat)[1])
        sel_gene <- selected_pair$gene %||% rownames(data$gene_mat)[1]
        l_vec <- if (sel_lipid %in% rownames(data$lipid_class_mat)) data$lipid_class_mat[sel_lipid, ] else if (sel_lipid %in% rownames(data$lipid_spec_mat)) data$lipid_spec_mat[sel_lipid, ] else NULL
        req(l_vec, sel_gene %in% rownames(data$gene_mat))
        g_vec <- data$gene_mat[sel_gene, ]
        group_info <- clean_plot_label(data$meta$Dynamic_DE_Group[match(names(l_vec), data$meta$FullName)])
        plot_df <- data.frame(Gene = as.numeric(g_vec), Lipid = as.numeric(l_vec), Group = group_info, Sample = clean_plot_label(names(l_vec)), stringsAsFactors = FALSE) %>%
          dplyr::filter(is.finite(Gene) & is.finite(Lipid))
        p_gg <- ggplot(plot_df, aes(x = Gene, y = Lipid)) +
          geom_smooth(method = "lm", se = TRUE, color = "#334155", linetype = "dashed") +
          geom_point(aes(color = Group), size = 3.5) +
          theme_bw(base_size = 12) +
          labs(title = sprintf("%s vs. %s", clean_plot_label(sel_gene), clean_plot_label(to_pretty_class(sel_lipid))), x = paste(clean_plot_label(sel_gene), "Expression"), y = paste(clean_plot_label(to_pretty_class(sel_lipid)), "Abundance"))
        ggsave(file, plot = p_gg, width = 8, height = 6, device = "pdf")
      }
    )
    
    output$downloadTopPairsCSV <- downloadHandler(
      filename = function() sprintf("Correlation_Explorer_Top_Pairs_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df <- volcano_data()
        req(df)
        ranking_df <- df %>% dplyr::select(Lipid, Gene, R, P) %>% dplyr::arrange(P)
        write_spreadsheet_csv(ranking_df, file, row.names = FALSE)
      }
    )
    
  })
}
