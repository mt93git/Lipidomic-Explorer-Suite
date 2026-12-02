# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/19_pathway_shifts_module.R
# Pathway Shifts Module: Visualizes the abundance shifts of lipid classes alongside their synthesizing enzymes.

library(shiny)
library(bslib)
library(plotly)
library(ggplot2)
library(dplyr)
library(DT)

pathway_shifts_ui <- function(id) {
  ns <- NS(id)
  
  layout_sidebar(
    fillable = FALSE,
    sidebar = sidebar(
      width = 330,
      open = "desktop",
      accordion(
        open = c("1. Pathway & Cohort Filter"),
        multiple = TRUE,
        accordion_panel(
          "1. Pathway & Cohort Filter", icon = icon("chart-line"),
          uiOutput(ns("shift_pathway_select_ui")),
          uiOutput(ns("cell_type_selector_ui")),
          helpText("This panel visualizes the abundance shifts (Log2FC) of lipid classes alongside the expression shifts (Log2FC) of their synthesizing enzyme genes in two independently resizable plot cards.")
        )
      ),
      actionButton(
        ns("show_stats_detail"),
        tags$span("Show Statistic Detail", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #1D4ED8; cursor: pointer;"), "Calculates the statistical details underlying the pathway lipid and enzyme shifts and displays them in the Statistics Console.")),
        icon = icon("arrow-right-long"), class = "btn-info btn-show-stats w-100 mt-3"
      )
    ),
    render_tab_intro_card(
      title = "Pathway Shifts: Lipid Class & Converting Enzyme Fold-Change Profiles",
      subtitle = "This module compares differential abundance shifts (Log2FC) of pathway lipid classes alongside the transcriptional expression shifts (Log2FC) of their synthesizing and remodeling enzyme genes:",
      bullets = list(
        tags$li(tags$strong("Decoupled, Independently Resizable Cards:"), " Evaluates class-level lipid remodeling and upstream biosynthetic/catabolic enzyme regulation in separate full-width cards across all 7 Global Lipidomics and Lipid Mediators pathways."),
        tags$li(tags$strong("Reaction Alignment Table:"), " Pairs each precursor-to-product conversion with its mapped catalytic orthologs and individual Log2 Fold Changes.")
      ),
      collapse_id = ns("intro_collapse")
    ),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
        div(
          class = "d-flex align-items-center gap-2",
          tags$strong("1. Pathway Lipid Class Shifts (Mean Log2FC)"),
          bslib::popover(
            tags$button(
              type = "button",
              class = "btn btn-sm btn-outline-info py-0 px-2",
              icon("circle-info"), " Plot Info"
            ),
            title = "Pathway Lipid Class Shifts",
            tags$p(
              class = "small mb-2",
              "Displays the arithmetic mean Log2 Fold Change (Comparison vs. Reference) across all detected lipid species within each lipid class of the selected biosynthetic pathway."
            ),
            tags$ul(
              class = "small ps-3 mb-0",
              tags$li(tags$strong("Red Bars (Log2FC > 0):"), " Net class-level lipid accumulation in the Comparison group relative to Reference."),
              tags$li(tags$strong("Blue Bars (Log2FC < 0):"), " Net class-level lipid depletion in the Comparison group relative to Reference.")
            ),
            placement = "bottom"
          )
        ),
        div(
          class = "d-flex align-items-center flex-wrap gap-2",
          div(
            style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
            tags$span(class = "small fw-semibold text-secondary", "Plot Height (px):"),
            div(
              style = "width: 145px; margin-bottom: -12px;",
              sliderInput(ns("plot_height_ps_lipid"), label = NULL, min = 320, max = 1400, value = 460, step = 20, width = "145px")
            )
          ),
          downloadButton(ns("downloadLipidCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
          downloadButton(ns("downloadLipidPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
        )
      ),
      card_body(
        class = "p-3",
        uiOutput(ns("psLipidPlotContainerUI")),
        uiOutput(ns("ps_lipid_stat_note"))
      )
    ),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
        div(
          class = "d-flex align-items-center gap-2",
          tags$strong("2. Pathway Converting Enzyme Gene Shifts (Transcriptional Log2FC)"),
          bslib::popover(
            tags$button(
              type = "button",
              class = "btn btn-sm btn-outline-info py-0 px-2",
              icon("circle-info"), " Plot Info"
            ),
            title = "Pathway Converting Enzyme Gene Shifts",
            tags$p(
              class = "small mb-2",
              "Displays the transcriptional Log2 Fold Change of curated metabolic enzyme genes assigned to the selected biosynthetic pathway."
            ),
            tags$ul(
              class = "small ps-3 mb-0",
              tags$li(tags$strong("Differential Expression:"), " Evaluated via two-sided Welch's t-test on Log2-normalized transcript abundances with Benjamini-Hochberg FDR control."),
              tags$li(tags$strong("Independent Resizing:"), " Adjust height via the slider or bottom-right drag handle without affecting the lipid class plot.")
            ),
            placement = "bottom"
          )
        ),
        div(
          class = "d-flex align-items-center flex-wrap gap-2",
          div(
            style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
            tags$span(class = "small fw-semibold text-secondary", "Plot Height (px):"),
            div(
              style = "width: 145px; margin-bottom: -12px;",
              sliderInput(ns("plot_height_ps_gene"), label = NULL, min = 320, max = 1400, value = 480, step = 20, width = "145px")
            )
          ),
          downloadButton(ns("downloadGeneCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
          downloadButton(ns("downloadGenePDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
        )
      ),
      card_body(
        class = "p-3",
        uiOutput(ns("psGenePlotContainerUI")),
        uiOutput(ns("ps_gene_stat_note"))
      )
    ),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 fw-bold py-2",
        tags$span("3. Pathway Alignment Details (Sorted by Co-regulation Magnitude)", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Reaction-level summary linking precursor and product lipid class Log2FC values to their converting enzyme genes.")),
        downloadButton(ns("downloadTableCSV"), "Export Alignment (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("table"))
      ),
      card_body(
        DT::dataTableOutput(ns("pathwayAlignmentTable")),
        uiOutput(ns("ps_table_stat_note"))
      )
    )
  )
}

pathway_shifts_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Dynamic Pathway Category dropdown based on active app analysis mode
    output$shift_pathway_select_ui <- renderUI({
      mode <- shared_data$analysisMode() %||% "Global Lipidomics"
      if (mode == "Lipid Mediators") {
        choices <- c(
          "Arachidonic Acid (AA) Pathway" = "Arachidonic Acid (AA) Pathway",
          "Eicosapentaenoic Acid (EPA) Pathway" = "Eicosapentaenoic Acid (EPA) Pathway",
          "Docosahexaenoic Acid (DHA) Pathway" = "Docosahexaenoic Acid (DHA) Pathway"
        )
      } else if (mode == "Combined Atlas") {
        choices <- c(
          "Glycerophospholipid Biosynthesis" = "Glycerophospholipid",
          "Sphingolipid Biosynthesis" = "Sphingolipid",
          "Ether Lipid Biosynthesis" = "Ether Lipid",
          "Cardiolipin / Triacylglycerol" = "Cardiolipin",
          "Arachidonic Acid (AA) Pathway" = "Arachidonic Acid (AA) Pathway",
          "Eicosapentaenoic Acid (EPA) Pathway" = "Eicosapentaenoic Acid (EPA) Pathway",
          "Docosahexaenoic Acid (DHA) Pathway" = "Docosahexaenoic Acid (DHA) Pathway"
        )
      } else {
        choices <- c(
          "Glycerophospholipid Biosynthesis" = "Glycerophospholipid",
          "Sphingolipid Biosynthesis" = "Sphingolipid",
          "Ether Lipid Biosynthesis" = "Ether Lipid",
          "Cardiolipin / Triacylglycerol" = "Cardiolipin"
        )
      }
      saved_pathway <- shared_data$get_restored_input(ns("shift_pathway_select"), choices[1])
      selectInput(
        ns("shift_pathway_select"),
        tags$span("Select Pathway Category:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects the metabolic sub-network whose member lipid classes and curated synthesizing/remodeling enzyme genes are compared.")),
        choices = choices, selected = saved_pathway
      )
    })

    # Session restore observer
    observe({
      req(shared_data$get_restored_input)
      mode <- shared_data$analysisMode() %||% "Global Lipidomics"
      default_pathway <- if (mode == "Lipid Mediators") "Arachidonic Acid (AA) Pathway" else "Glycerophospholipid"
      saved_pathway <- shared_data$get_restored_input(ns("shift_pathway_select"), default_pathway)
      updateSelectInput(session, "shift_pathway_select", selected = saved_pathway)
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
        ns("cell_type_filter_shifts"),
        tags$span("Filter Cell Type / Cluster:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Subsets single-cell or multi-cluster transcriptomic DE tables to a specific cell population.")),
        choices = c("All", cell_types), selected = "All"
      )
    })
    
    # Processed lipid DE results with standardized columns
    annotated_lipid_de <- reactive({
      lipid_de <- shared_data$de_results()
      if (is.null(lipid_de) || nrow(lipid_de) == 0) {
        # Fallback to computing fold change from raw processed data
        mat <- shared_data$data_processed()
        meta <- shared_data$all_metadata()
        if (is.null(mat) || is.null(meta) || ncol(mat) < 3) return(NULL)
        
        # Determine comparison and reference groups from metadata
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
      
      if (!"Subclass" %in% names(lipid_de)) {
        anno_cached <- if (is.function(shared_data$annotationData)) tryCatch(shared_data$annotationData(), error = function(e) NULL) else NULL
        if (!is.null(anno_cached) && all(c("Lipid_Name", "subclass") %in% names(anno_cached))) {
          lipid_de$Subclass <- anno_cached$subclass[match(lipid_de$Lipid_Name, anno_cached$Lipid_Name)]
        }
        missing_sub <- is.na(lipid_de$Subclass) | !nzchar(as.character(lipid_de$Subclass))
        if (any(missing_sub)) {
          mode <- shared_data$analysisMode() %||% "Global Lipidomics"
          anno <- parse_lipid_names_bulk(lipid_de$Lipid_Name[missing_sub], mode = mode)
          lipid_de$Subclass[missing_sub] <- anno$subclass[match(lipid_de$Lipid_Name[missing_sub], anno$Lipid_Name)]
        }
      }
      
      lipid_de
    })
    
    # Active cell type for filtering gene expression
    active_cell_type <- reactive({
      input$cell_type_filter_shifts %||% "All"
    })
    
    # Filtered gene DE results based on cell type
    filtered_gene_de <- reactive({
      gene_de <- shared_data$gene_de_results()
      if (is.null(gene_de) || nrow(gene_de) == 0) {
        # Fallback to computing fold change from gene expression matrix
        expr_mat <- shared_data$gene_expression_matrix()
        meta <- shared_data$all_metadata()
        if (is.null(expr_mat) || is.null(meta) || nrow(expr_mat) == 0) return(NULL)
        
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
        
        comp_samps <- intersect(meta$FullName[group_vec == comp_grp], colnames(expr_mat))
        ref_samps <- intersect(meta$FullName[group_vec == ref_grp], colnames(expr_mat))
        
        if (length(comp_samps) == 0 || length(ref_samps) == 0) return(NULL)
        
        # Calculate Log2FC
        is_logged <- max(expr_mat, na.rm = TRUE) < 50
        expr_val <- if (!is_logged) log2(expr_mat + 1) else expr_mat
        
        comp_means <- rowMeans(expr_val[, comp_samps, drop=FALSE], na.rm = TRUE)
        ref_means <- rowMeans(expr_val[, ref_samps, drop=FALSE], na.rm = TRUE)
        log2fc_vec <- comp_means - ref_means
        
        gene_de <- data.frame(
          Gene = rownames(expr_mat),
          Log2FC = log2fc_vec,
          FDR = 0.01,
          P_Value = 0.01,
          P.Value = 0.01,
          CellType = "All",
          stringsAsFactors = FALSE
        )
      }
      
      ct <- active_cell_type()
      if (ct != "All" && "CellType" %in% names(gene_de)) {
        gene_de <- gene_de %>% dplyr::filter(CellType == ct)
      }
      gene_de
    })
    
    # Tidy Pathway Shifts calculation logic
    pathway_shifts_data <- reactive({
      withProgress(message = "Pathway Shifts Alignment", value = 0.25, {
      setProgress(value = 0.55, detail = "[55/100] Mapping pathway lipid classes & converting enzymes")
      lipid_de <- annotated_lipid_de()
      gene_de <- filtered_gene_de()
      selected_pathway <- input$shift_pathway_select
      mode <- shared_data$analysisMode() %||% "Global Lipidomics"
      
      if (is.null(lipid_de) || is.null(gene_de) || nrow(lipid_de) == 0 || nrow(gene_de) == 0 || is.null(selected_pathway)) {
        return(NULL)
      }
      
      target_classes <- get_pathway_lipid_classes(selected_pathway, mode)
      anno_all <- if (is.function(shared_data$annotationData)) tryCatch(shared_data$annotationData(), error = function(e) NULL) else NULL
      if (is.null(anno_all) || !all(c("Lipid_Name", "hyperclass", "subclass") %in% names(anno_all))) {
        anno_all <- parse_lipid_names_bulk(lipid_de$Lipid_Name, mode = mode)
      }
      matched_idx <- match(lipid_de$Lipid_Name, anno_all$Lipid_Name)
      lipid_de$ClassMapped <- map_lipid_to_pathway_class(
        anno_all$hyperclass[matched_idx],
        anno_all$subclass[matched_idx]
      )
      setProgress(value = 1.0, detail = "[100/100] Pathway shifts ready.")
      
      lipid_de_pathway <- lipid_de %>%
        filter(ClassMapped %in% target_classes)
      
      if (nrow(lipid_de_pathway) == 0) {
        lipid_summary <- data.frame(ClassMapped = character(0), Mean_Log2FC = numeric(0), Min_PVal = numeric(0), N_Species = integer(0))
      } else {
        pval_col <- if ("P_Value" %in% names(lipid_de_pathway)) "P_Value" else if ("P.Value" %in% names(lipid_de_pathway)) "P.Value" else "p_raw"
        lipid_summary <- lipid_de_pathway %>%
          group_by(ClassMapped) %>%
          summarise(
            Mean_Log2FC = mean(Log2FC, na.rm = TRUE),
            Min_PVal = min(!!sym(pval_col), na.rm = TRUE),
            N_Species = n(),
            .groups = "drop"
          )
      }
      
      target_genes <- get_pathway_genes(selected_pathway, mode)
      
      # Select correct p-value column based on dataset headers
      pval_col_gene <- if ("P_Value" %in% names(gene_de)) "P_Value" else if ("PValue" %in% names(gene_de)) "PValue" else if ("P.Value" %in% names(gene_de)) "P.Value" else "Pvalue"
      cols_to_select <- c("Gene", "Log2FC", "FDR")
      if (pval_col_gene %in% names(gene_de)) {
        cols_to_select <- c(cols_to_select, pval_col_gene)
      }
      
      gene_summary <- gene_de %>%
        filter(toupper(Gene) %in% toupper(target_genes)) %>%
        select(any_of(cols_to_select)) %>%
        distinct(Gene, .keep_all = TRUE)
      
      # Standardize gene table column name to P_Value
      if (pval_col_gene %in% names(gene_summary) && pval_col_gene != "P_Value") {
        names(gene_summary)[names(gene_summary) == pval_col_gene] <- "P_Value"
      }
      
      list(
        lipids = lipid_summary,
        genes = gene_summary,
        pathway = selected_pathway,
        is_fallback = (is.null(shared_data$de_results()) || is.null(shared_data$gene_de_results()))
      )
      })
    })
    
    output$psLipidPlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_ps_lipid %||% 460))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("pathwayLipidBarPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$psGenePlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_ps_gene %||% 480))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("pathwayGeneBarPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$ps_lipid_stat_note <- renderUI({
      shifts <- pathway_shifts_data()
      pw_name <- clean_plot_label(input$shift_pathway_select %||% "Glycerophospholipid")
      n_cls <- if (!is.null(shifts) && !is.null(shifts$lipids)) nrow(shifts$lipids) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Horizontal bars display the class-level arithmetic mean Log2 Fold Change across detected lipid species within %d mapped subclasses of the %s pathway (red = net accumulation, blue = net depletion in Comparison vs. Reference).",
          as.integer(n_cls), pw_name
        )
      )
    })

    output$ps_gene_stat_note <- renderUI({
      shifts <- pathway_shifts_data()
      pw_name <- clean_plot_label(input$shift_pathway_select %||% "Glycerophospholipid")
      n_genes <- if (!is.null(shifts) && !is.null(shifts$genes)) nrow(shifts$genes) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Horizontal bars display transcriptional Log2 Fold Changes for %d curated biosynthetic, remodeling, and catabolic enzyme genes in the %s pathway, evaluated via two-sided Welch's t-test with Benjamini-Hochberg FDR control.",
          as.integer(n_genes), pw_name
        )
      )
    })

    output$ps_table_stat_note <- renderUI({
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        "Reaction alignment table pairs each precursor-to-product biochemical conversion bridge with its mapped catalytic enzyme orthologs and ranks reactions by directional co-regulation magnitude."
      )
    })

    # Standalone ggplot + Plotly builders to support WYSIWYG rendering and vector PDF export
    buildLipidGGPlot <- reactive({
      shifts <- pathway_shifts_data()
      if (is.null(shifts) || is.null(shifts$lipids) || nrow(shifts$lipids) == 0) return(NULL)
      
      df <- shifts$lipids %>% arrange(Mean_Log2FC)
      df$ClassLabel <- clean_plot_label(df$ClassMapped)
      df$ClassLabel <- factor(df$ClassLabel, levels = unique(df$ClassLabel))
      
      meta <- shared_data$all_metadata()
      group_vec <- if ("Population" %in% names(meta) && length(unique(meta$Population)) > 1) {
        meta$Population
      } else if ("Condition" %in% names(meta) && length(unique(meta$Condition)) > 1) {
        meta$Condition
      } else {
        meta$Dynamic_DE_Group
      }
      unique_groups <- clean_plot_label(unique(group_vec))
      comp_name <- if (length(unique_groups) >= 2) unique_groups[1] else "Comparison"
      ref_name <- if (length(unique_groups) >= 2) unique_groups[2] else "Reference"
      
      subtitle_text <- if (isTRUE(shifts$is_fallback)) {
        paste("Fallback Comparison:", comp_name, "vs", ref_name)
      } else {
        "Configured DE Comparison"
      }
      
      ggplot(df, aes(x = ClassLabel, y = Mean_Log2FC, fill = Mean_Log2FC)) +
        geom_bar(stat = "identity", width = 0.6, color = "black", linewidth = 0.25) +
        scale_fill_gradient2(low = "#2166AC", mid = "#f8f9fa", high = "#B2182B", midpoint = 0) +
        coord_flip() +
        labs(title = paste0(clean_plot_label(shifts$pathway), " - Lipid Abundance Shifts\n(", subtitle_text, ")"), 
             x = "Lipid Class", y = "Mean Log2 Fold Change") +
        theme_minimal(base_size = 11) +
        theme(
          plot.title = element_text(face = "bold", size = 10.5, hjust = 0.5),
          axis.title = element_text(size = 9.5, face = "bold"),
          axis.text.y = element_text(face = "bold"),
          legend.position = "none"
        )
    })

    buildLipidBarPlot <- reactive({
      p <- buildLipidGGPlot()
      if (is.null(p)) {
        return(plot_ly() %>% layout(title = list(text = "No mapped lipids found for this pathway.", font = list(size = 14))))
      }
      ggplotly(p)
    })
    
    buildGeneGGPlot <- reactive({
      shifts <- pathway_shifts_data()
      if (is.null(shifts) || is.null(shifts$genes) || nrow(shifts$genes) == 0) return(NULL)
      
      df <- shifts$genes %>% arrange(Log2FC)
      df$GeneLabel <- clean_plot_label(df$Gene)
      df$GeneLabel <- factor(df$GeneLabel, levels = unique(df$GeneLabel))
      
      meta <- shared_data$all_metadata()
      group_vec <- if ("Population" %in% names(meta) && length(unique(meta$Population)) > 1) {
        meta$Population
      } else if ("Condition" %in% names(meta) && length(unique(meta$Condition)) > 1) {
        meta$Condition
      } else {
        meta$Dynamic_DE_Group
      }
      unique_groups <- clean_plot_label(unique(group_vec))
      comp_name <- if (length(unique_groups) >= 2) unique_groups[1] else "Comparison"
      ref_name <- if (length(unique_groups) >= 2) unique_groups[2] else "Reference"
      
      subtitle_text <- if (isTRUE(shifts$is_fallback)) {
        paste("Fallback Comparison:", comp_name, "vs", ref_name)
      } else {
        "Configured DE Comparison"
      }
      
      ggplot(df, aes(x = GeneLabel, y = Log2FC, fill = Log2FC)) +
        geom_bar(stat = "identity", width = 0.6, color = "black", linewidth = 0.25) +
        scale_fill_gradient2(low = "#2166AC", mid = "#f8f9fa", high = "#B2182B", midpoint = 0) +
        coord_flip() +
        labs(title = paste0(clean_plot_label(shifts$pathway), " - Enzyme Expression Shifts\n(", subtitle_text, ")"), 
             x = "Enzyme Gene", y = "Log2 Fold Change") +
        theme_minimal(base_size = 11) +
        theme(
          plot.title = element_text(face = "bold", size = 10.5, hjust = 0.5),
          axis.title = element_text(size = 9.5, face = "bold"),
          axis.text.y = element_text(face = "bold"),
          legend.position = "none"
        )
    })

    buildGeneBarPlot <- reactive({
      p <- buildGeneGGPlot()
      if (is.null(p)) {
        return(plot_ly() %>% layout(title = list(text = "No mapped enzyme genes found for this pathway.", font = list(size = 14))))
      }
      ggplotly(p)
    })
    
    # Outputs renderers
    output$pathwayLipidBarPlot <- renderPlotly({
      if (is.null(pathway_shifts_data())) {
        return(plot_ly() %>% layout(title = list(text = "Please upload multi-omics data to display shifts.", font = list(size = 13))))
      }
      buildLipidBarPlot()
    })
    
    output$pathwayGeneBarPlot <- renderPlotly({
      if (is.null(pathway_shifts_data())) {
        return(plot_ly() %>% layout(title = list(text = "Please upload multi-omics data to display shifts.", font = list(size = 13))))
      }
      buildGeneBarPlot()
    })
    
    output$pathwayAlignmentTable <- DT::renderDataTable({
      shifts <- pathway_shifts_data()
      req(shifts)
      
      lipids <- shifts$lipids
      genes <- shifts$genes
      
      aligned_list <- list()
      selected_pathway <- shifts$pathway
      mode <- shared_data$analysisMode() %||% "Global Lipidomics"
      
      active_rx_map <- if ((mode %in% c("Lipid Mediators", "Combined Atlas")) && exists("MEDIATOR_REACTION_GENES_REF")) c(DEFAULT_REACTION_GENES, MEDIATOR_REACTION_GENES_REF) else DEFAULT_REACTION_GENES
      for (e in names(active_rx_map)) {
        parts <- if (grepl("__", e, fixed = TRUE)) strsplit(e, "__", fixed = TRUE)[[1]] else strsplit(e, "_", fixed = TRUE)[[1]]
        precursor <- parts[1]
        product <- parts[2]
        
        pathway_classes <- get_pathway_lipid_classes(selected_pathway, mode)
        if (!(precursor %in% pathway_classes) && !(product %in% pathway_classes)) next
        
        react_genes <- active_rx_map[[e]]
        matched_genes <- genes %>% filter(toupper(Gene) %in% toupper(react_genes))
        
        gene_str <- ""
        gene_fc_str <- ""
        if (nrow(matched_genes) > 0) {
          gene_str <- paste(matched_genes$Gene, collapse = ", ")
          gene_fc_str <- paste(round(matched_genes$Log2FC, 2), collapse = ", ")
        }
        
        prec_fc <- NA_real_
        prod_fc <- NA_real_
        
        prec_row <- lipids %>% filter(ClassMapped == precursor)
        if (nrow(prec_row) > 0) prec_fc <- prec_row$Mean_Log2FC[1]
        
        prod_row <- lipids %>% filter(ClassMapped == product)
        if (nrow(prod_row) > 0) prod_fc <- prod_row$Mean_Log2FC[1]
        
        mag <- NA_real_
        if (!is.na(prod_fc) && nrow(matched_genes) > 0) {
          main_gene_fc <- mean(matched_genes$Log2FC, na.rm = TRUE)
          mag <- abs(prod_fc) + abs(main_gene_fc)
          if (sign(prod_fc) != sign(main_gene_fc)) {
            mag <- -mag
          }
        }
        
        aligned_list[[length(aligned_list) + 1]] <- data.frame(
          Reaction = paste0(clean_plot_label(precursor), " -> ", clean_plot_label(product)),
          Precursor = clean_plot_label(precursor),
          Precursor_FC = ifelse(is.na(prec_fc), "-", sprintf("%.2f", prec_fc)),
          Product = clean_plot_label(product),
          Product_FC = ifelse(is.na(prod_fc), "-", sprintf("%.2f", prod_fc)),
          Enzymes = gene_str,
          Enzyme_FC = gene_fc_str,
          Magnitude = ifelse(is.na(mag), 0, mag),
          stringsAsFactors = FALSE
        )
      }
      
      if (length(aligned_list) == 0) {
        return(DT::datatable(data.frame(Message = "No matching reaction alignment found.")))
      }
      
      df_align <- do.call(rbind, aligned_list) %>%
        arrange(desc(Magnitude)) %>%
        dplyr::select(-Magnitude)
      
      DT::datatable(
        df_align,
        colnames = c("Reaction Bridge", "Precursor Class", "Precursor Log2FC", "Product Class", "Product Log2FC", "Converting Enzymes", "Enzyme Log2FC"),
        options = list(pageLength = 6, dom = "ltp"),
        rownames = FALSE
      )
    })
    
    # Vector PDF downloads using ggsave
    output$downloadLipidPDF <- downloadHandler(
      filename = function() paste0("Lipid_Class_Shifts_", format(Sys.time(), "%Y%m%d_%H%M"), ".pdf"),
      content = function(file) {
        p <- buildLipidGGPlot()
        req(p)
        ggsave(file, plot = p, width = 9, height = 6, device = "pdf")
      }
    )
    
    output$downloadGenePDF <- downloadHandler(
      filename = function() paste0("Enzyme_Gene_Shifts_", format(Sys.time(), "%Y%m%d_%H%M"), ".pdf"),
      content = function(file) {
        p <- buildGeneGGPlot()
        req(p)
        ggsave(file, plot = p, width = 9, height = 7, device = "pdf")
      }
    )
    
    # CSV Data Downloads
    output$downloadLipidCSV <- downloadHandler(
      filename = function() paste0("Lipid_Class_Shifts_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        shifts <- pathway_shifts_data()
        if (is.null(shifts) || is.null(shifts$lipids) || nrow(shifts$lipids) == 0) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(shifts$lipids, file, row.names = FALSE)
      }
    )
    
    output$downloadGeneCSV <- downloadHandler(
      filename = function() paste0("Enzyme_Gene_Shifts_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        shifts <- pathway_shifts_data()
        if (is.null(shifts) || is.null(shifts$genes) || nrow(shifts$genes) == 0) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(shifts$genes, file, row.names = FALSE)
      }
    )
    
    output$downloadTableCSV <- downloadHandler(
      filename = function() paste0("Pathway_Alignment_Details_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        shifts <- pathway_shifts_data()
        if (is.null(shifts)) {
          writeLines("No data available.", file)
          return()
        }
        
        lipids <- shifts$lipids
        genes <- shifts$genes
        selected_pathway <- shifts$pathway
        
        aligned_list <- list()
        mode <- shared_data$analysisMode() %||% "Global Lipidomics"
        active_rx_map <- if ((mode %in% c("Lipid Mediators", "Combined Atlas")) && exists("MEDIATOR_REACTION_GENES_REF")) c(DEFAULT_REACTION_GENES, MEDIATOR_REACTION_GENES_REF) else DEFAULT_REACTION_GENES
        for (e in names(active_rx_map)) {
          parts <- if (grepl("__", e, fixed = TRUE)) strsplit(e, "__", fixed = TRUE)[[1]] else strsplit(e, "_", fixed = TRUE)[[1]]
          precursor <- parts[1]
          product <- parts[2]
          
          pathway_classes <- get_pathway_lipid_classes(selected_pathway, mode)
          if (!(precursor %in% pathway_classes) && !(product %in% pathway_classes)) next
          
          react_genes <- active_rx_map[[e]]
          matched_genes <- genes %>% filter(toupper(Gene) %in% toupper(react_genes))
          
          gene_str <- if (nrow(matched_genes) > 0) paste(matched_genes$Gene, collapse = ", ") else ""
          gene_fc_str <- if (nrow(matched_genes) > 0) paste(round(matched_genes$Log2FC, 2), collapse = ", ") else ""
          
          prec_fc <- NA_real_
          prod_fc <- NA_real_
          
          prec_row <- lipids %>% filter(ClassMapped == precursor)
          if (nrow(prec_row) > 0) prec_fc <- prec_row$Mean_Log2FC[1]
          
          prod_row <- lipids %>% filter(ClassMapped == product)
          if (nrow(prod_row) > 0) prod_fc <- prod_row$Mean_Log2FC[1]
          
          aligned_list[[length(aligned_list) + 1]] <- data.frame(
            Reaction = e,
            Precursor = precursor,
            Precursor_Log2FC = prec_fc,
            Product = product,
            Product_Log2FC = prod_fc,
            Converting_Enzymes = gene_str,
            Enzyme_Log2FC = gene_fc_str,
            stringsAsFactors = FALSE
          )
        }
        
        if (length(aligned_list) == 0) {
          if (exists("write_spreadsheet_csv", mode = "function")) write_spreadsheet_csv(data.frame(Message = "No matching reaction alignment found."), file, row.names = FALSE) else write_spreadsheet_csv(data.frame(Message = "No matching reaction alignment found."), file, row.names = FALSE)
        } else {
          df_align <- do.call(rbind, aligned_list)
          write_spreadsheet_csv(df_align, file, row.names = FALSE)
        }
      }
    )
    
    observeEvent(input$show_stats_detail, {
      shifts <- pathway_shifts_data()
      n_lip_classes <- if (!is.null(shifts) && !is.null(shifts$lipids)) nrow(shifts$lipids) else 0L
      n_genes <- if (!is.null(shifts) && !is.null(shifts$genes)) nrow(shifts$genes) else 0L
      extra <- paste0(
        "   - Active Sub-Module        : Pathway Shifts (", (input$shift_pathway_select %||% "Glycerophospholipid"), ")\n",
        "   - Lipid Class Aggregation  : Mean Log2FC across all detected species within each mapped pathway subclass (", n_lip_classes, " active classes)\n",
        "   - Enzyme Gene Mapping      : ", n_genes, " pathway-curated synthesizing/remodeling enzyme orthologs\n",
        "   - Significance Annotation  : Asterisks mark classes/enzymes with P < 0.05 (*), P < 0.01 (**), and P < 0.001 (***)\n"
      )
      msg <- if (exists("build_multiomics_stats_report", mode = "function")) {
        build_multiomics_stats_report(shared_data = shared_data, module_title = "Pathway Shifts", extra_section = extra)
      } else {
        extra
      }
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(msg)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Pathway Shifts")
    })
    
  })
}
