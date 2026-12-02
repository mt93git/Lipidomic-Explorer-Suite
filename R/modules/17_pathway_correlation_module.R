# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/17_pathway_correlation_module.R
# Pathway Correlation Module: Calculates and visualizes pathway, subclass, structural feature, and ratio correlation scores across groups.


local({
# Pathway constants mapping lipid classes to their metabolic genes
PC_REVERSE_CLASS_MAP <- c(
  "GP_LPC"="LPC", "GP_LPE"="LPE", "GP_LPG"="LPG", "GP_LPI"="LPI", "GP_LPS"="LPS",
  "GP_PC"="PC", "GP_PE"="PE", "GP_PG"="PG", "GP_PI"="PI", "GP_PS"="PS", "GP_PA"="PA",
  "GP_LPA"="LPA", "GP_CL"="CL", "ST_CE"="CE", "SP_Cer"="Cer",
  "SP_GlcCer"="HexCer", "SP_SM"="SM", "GL_DAG"="DG", "GL_TAG"="TG", "GP_BMP"="BMP"
)

# Global Lipidomics Pathways
PC_PATHWAY_LIPID_CLASSES_GLOBAL <- list(
  "Glycerophospholipid" = c("PC", "LPC", "PE", "LPE", "PG", "LPG", "PS", "LPS", "PI", "LPI", "PA", "LPA", "CDP-DAG"),
  "Sphingolipid" = c("Cer", "SM", "LCB", "dhCer", "HexCer", "Hex2Cer", "Hex3Cer", "CerP"),
  "Ether Lipid" = c("PC", "ePC", "PE", "ePE"),
  "Cardiolipin" = c("DG", "TG", "PG", "CL")
)

PC_PATHWAY_GENES_MAP_GLOBAL <- list(
  "Glycerophospholipid" = c(
    "CDS1", "CDS2", "CDIPT", "PGS1", "PTDSS1", "PTDSS2", "CHPT1", "CEPT1", "SELENOI", "EPT1",
    "PLA2G4A", "PLA2G6", "PLA2G4C", "PLA2G1B", "PLA2G2A", "LCAT", "PLA2G4D"
  ),
  "Sphingolipid" = c(
    "SPTLC1", "SPTLC2", "SPTLC3", "CERS1", "CERS2", "CERS3", "CERS4", "CERS5", "CERS6", "SGMS1", "SGMS2",
    "DEGS1", "DEGS2", "CERK", "UGCG", "UGT8", "B4GALT5", "B4GALT6", "A4GALT"
  ),
  "Ether Lipid" = c(
    "AGPS", "FAR1", "FAR2", "GNPAT", "CHPT1", "CEPT1", "SELENOI", "EPT1"
  ),
  "Cardiolipin" = c(
    "CRLS1", "DGAT1", "DGAT2", "GPAM", "GPAT2", "GPAT3", "GPAT4", "PGS1", "LIPE", "PNPLA2"
  )
)

# Lipid Mediators Pathways
PC_PATHWAY_LIPID_CLASSES_MEDIATORS <- if (exists("PC_PATHWAY_LIPID_CLASSES_MEDIATORS_REF")) PC_PATHWAY_LIPID_CLASSES_MEDIATORS_REF else list(
  "Arachidonic Acid (AA) Pathway" = c("AA_Prostanoid", "AA_Leukotriene", "AA_Lipoxin", "AA_HETE_Oxylipin", "AA_PUFA_Precursor"),
  "Eicosapentaenoic Acid (EPA) Pathway" = c("EPA_HEPE_Oxylipin", "EPA_Lipoxin", "EPA_Resolvin_E", "EPA_PUFA_Precursor"),
  "Docosahexaenoic Acid (DHA) Pathway" = c("DHA_HDHA_Oxylipin", "DHA_Protectin", "DHA_Resolvin_D", "DHA_Maresin", "DHA_PUFA_Precursor")
)

PC_PATHWAY_GENES_MAP_MEDIATORS <- if (exists("get_mediator_pathway_genes_map", mode = "function")) {
  get_mediator_pathway_genes_map()
} else if (exists("PC_PATHWAY_GENES_MAP_MEDIATORS_REF")) {
  PC_PATHWAY_GENES_MAP_MEDIATORS_REF
} else {
  list(
    "Arachidonic Acid (AA) Pathway" = c("PLA2G4A", "PTGS1", "PTGS2", "PTGES", "ALOX5", "ALOX5AP", "LTA4H", "ALOX12", "ALOX15", "HPGD"),
    "Eicosapentaenoic Acid (EPA) Pathway" = c("PLA2G4A", "FADS1", "FADS2", "ELOVL5", "ALOX15", "ALOX5", "CYP4F3", "PTGS2"),
    "Docosahexaenoic Acid (DHA) Pathway" = c("PLA2G4A", "ELOVL2", "FADS2", "ALOX15", "ALOX12", "ALOX5", "EPHX2")
  )
}

get_pathway_lipid_classes <- function(pathway, mode = "Combined Atlas") {
  combined_map <- c(PC_PATHWAY_LIPID_CLASSES_GLOBAL, PC_PATHWAY_LIPID_CLASSES_MEDIATORS)
  combined_map[[pathway]]
}

get_pathway_genes <- function(pathway, mode = "Combined Atlas") {
  combined_map <- c(PC_PATHWAY_GENES_MAP_GLOBAL, PC_PATHWAY_GENES_MAP_MEDIATORS)
  combined_map[[pathway]]
}

pathway_correlation_ui <- function(id) {
  ns <- NS(id)
  
  layout_sidebar(
    sidebar = sidebar(
      width = 330,
      open = "desktop",
      accordion(
        open = c("1. Nomenclature & Feature Scope", "2. Correlation Model", "3. Heatmap & Display Options"),
        multiple = TRUE,
        accordion_panel(
          "1. Nomenclature & Feature Scope", icon = icon("font"),
          selectInput(
            ns("nomenclature_species"),
            tags$span("Gene Nomenclature Species:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Adapts gene symbol capitalization (Mouse MGI vs. Human HGNC) when matching pathway enzyme orthologs against the transcriptomics matrix.")),
            choices = c("Mouse" = "mouse", "Human" = "human"),
            selected = "mouse"
          ),
          selectInput(
            ns("corr_category"),
            tags$span("Correlation Category:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects the lipidomic aggregation level correlated against pathway enzyme genes: Biosynthetic Pathway classes, Lipid Subclasses, Structural Features (SFA/MUFA/PUFA/chain length), or Functional Ratios.")),
            choices = c("Biosynthetic Pathway" = "pathway",
                        "Lipid Subclass" = "subclass",
                        "Structural Feature" = "structural",
                        "Functional Ratio" = "ratio"),
            selected = "pathway"
          ),
          uiOutput(ns("dynamic_selector_ui"))
        ),
        accordion_panel(
          "2. Correlation Model", icon = icon("scale-balanced"),
          radioButtons(
            ns("corr_type"),
            tags$span("Correlation Mode:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Computes gene-lipid correlations either across individual biological replicates (Sample-level) or across group means (Merged Cohorts).")),
            choices = c("Single Replicate (or Patient Number)" = "sample",
                        "Merged Groups (Cohorts)" = "cohort"),
            selected = "sample"
          ),
          radioButtons(
            ns("corr_scope"),
            tags$span("Correlation Scope:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Includes all aligned samples across experimental groups or restricts the correlation calculation to a single selected cohort.")),
            choices = c("Across All Cohorts" = "all",
                        "Within Selected Cohort" = "single"),
            selected = "all"
          ),
          conditionalPanel(
            condition = "input.corr_scope == 'single'",
            ns = ns,
            selectInput(
              ns("corr_cohort"),
              tags$span("Select Cohort / Group:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Target experimental cohort used when Correlation Scope is set to Within Selected Cohort.")),
              choices = "All", selected = "All"
            )
          ),
          selectInput(
            ns("corr_method"),
            tags$span("Correlation Method:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects parametric Pearson linear correlation (r) or non-parametric Spearman rank-order correlation (rho).")),
            choices = c("Pearson" = "pearson", "Spearman" = "spearman"),
            selected = "spearman"
          )
        ),
        accordion_panel(
          "3. Heatmap & Display Options", icon = icon("sliders"),
          checkboxInput(
            ns("cluster_heatmap"),
            tags$span("Cluster Heatmap (Staircase Order)", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Reorders rows and columns using hierarchical Ward.D2 clustering to group co-regulated gene-lipid modules along the matrix diagonal.")),
            value = TRUE
          ),
          checkboxInput(
            ns("show_heatmap_grid"),
            tags$span("Show Grid Lines", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Toggles cell border grid lines on the heatmap (unchecked by default for publication aesthetics).")),
            value = FALSE
          ),
          selectInput(
            ns("cell_label_mode"),
            tags$span("Cell Overlay Format:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Displays significance stars (* p < 0.05, ** p < 0.01, *** p < 0.001) or correlation values inside each matrix cell.")),
            choices = c(
              "Significance Stars Only (*, **, ***)" = "stars",
              "r Values on Significant Cells (p < 0.05)" = "r_sig",
              "Numeric r Values (All Cells)" = "r_only",
              "None (Clean Cells)" = "none"
            ),
            selected = "stars"
          ),
          sliderInput(
            ns("star_size"),
            tags$span("Cell Font / Star Size:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Adjusts the font size of significance asterisks (* p < 0.05, ** p < 0.01, *** p < 0.001) overlaid on heatmap cells.")),
            min = 6, max = 16, value = 9, step = 1
          ),
          sliderInput(
            ns("r_filter"),
            tags$span("Minimum Absolute Correlation |R|:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Filters the Filtered Pathway Heatmap and ranking table to gene-lipid pairs exceeding the specified absolute correlation coefficient |r|.")),
            0.0, 0.95, 0.25, 0.05
          ),
          numericInput(
            ns("p_filter"),
            tags$span("Significance P-Value Cutoff:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Maximum two-tailed correlation p-value required in the Filtered Pathway Heatmap.")),
            value = 0.05, min = 0.0001, max = 1.0, step = 0.01
          ),
          selectInput(
            ns("heatmap_palette"),
            tags$span("Heatmap Color Palette:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects the diverging color scale for correlation values [-1, +1].")),
            choices = c(
              "Publication RdBu (#2166AC / #F7F7F7 / #B2182B)" = "RdBu_pub",
              "Teal - White - Amber (#008080 / #FFFFFF / #D95F02)" = "Teal_Amber",
              "Purple - White - Orange (#5E3C99 / #FFFFFF / #E66101)" = "PuOr"
            ),
            selected = "RdBu_pub"
          ),
          actionButton(ns("showScatterPlotModalBtn"), "Open Co-Expression Modal", class = "btn-primary w-100 mt-2", icon = icon("chart-line")),
          helpText("Select a pair in the inline ribbon or click any row in the Ranking Table below to inspect Violin & Co-Expression distributions.")
        )
      ),
      actionButton(
        ns("show_stats_detail"),
        tags$span("Show Statistic Detail", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #1D4ED8; cursor: pointer;"), "Calculates the statistical details underlying the pathway correlation matrix and displays them in the Statistics Console.")),
        icon = icon("arrow-right-long"), class = "btn-info btn-show-stats w-100 mt-3"
      )
    ),
    render_tab_intro_card(
      title = "Pathway Correlation Matrix: Enzyme Transcripts x Lipid Classes, Features & Ratios",
      subtitle = "This module computes and clusters cross-omics co-expression correlations between metabolic enzyme genes (Bulk RNA-seq) and summed lipid classes, structural features, or functional ratios:",
      bullets = list(
        tags$li(tags$strong("Unfiltered Pathway Heatmap:"), " Visualizes the complete pairwise correlation matrix (Pearson r or Spearman rho) across all mapped lipid features (rows, with right-side category annotations) and pathway enzyme genes (columns, with top catalytic family annotations) and a bottom horizontal scale bar."),
        tags$li(tags$strong("Filtered Pathway Heatmap:"), " Isolates statistically significant enzyme-lipid co-regulation modules passing the active |R| and P-value thresholds."),
        tags$li(tags$strong("Violin & Co-Expression View:"), " Vertically stacks non-overlapping cohort violin distributions (Lipid Feature, Enzyme Gene, and Coupled Ratio) above the sample-level linear regression scatter plot and biological mechanism summary.")
      ),
      collapse_id = ns("intro_collapse")
    ),
    div(
      class = "heatmap-card-tabs mb-3",
      bslib::navset_card_tab(
        id = ns("pathway_corr_tabs"),
        bslib::nav_panel(
          "Unfiltered Pathway Heatmap",
          icon = icon("table-cells"),
          uiOutput(ns("unfiltered_pathway_container"))
        ),
        bslib::nav_panel(
          "Filtered Pathway Heatmap",
          icon = icon("filter"),
          uiOutput(ns("filtered_pathway_container"))
        ),
        bslib::nav_panel(
          "Violin & Co-Expression View",
          icon = icon("scale-unbalanced"),
          uiOutput(ns("violin_coexpr_container"))
        )
      )
    ),
    card(
      class = "shadow-sm",
      card_header(
        class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
        tags$span(
          "Pathway Correlation Ranking Table (Click Row to Inspect Pair)",
          bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Ranks all evaluated gene-lipid pairs by absolute correlation magnitude |R| and two-tailed t-distribution p-value. Clicking a row updates the Violin & Co-Expression View.")
        ),
        downloadButton(ns("downloadRankingCSV"), "Export Ranking (CSV)", class = "btn-xs btn-outline-success", icon = icon("file-csv"))
      ),
      card_body(DT::dataTableOutput(ns("corrRankingTable")))
    )
  )
}

pathway_correlation_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Store clicked cell state and lazy tab mount state
    clicked_cell <- reactiveValues(
      lipid = NULL,
      gene = NULL
    )
    tab_mounted <- reactiveVal(FALSE)
    
    # Update cohort selector options based on metadata (lazy: only when tab is mounted)
    observe({
      req(tab_mounted())
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      req(meta)
      cohort_col <- if ("Dynamic_DE_Group" %in% names(meta)) "Dynamic_DE_Group" else if ("Population" %in% names(meta)) "Population" else "Condition"
      if (cohort_col %in% names(meta)) {
        cohorts <- c("All", unique(as.character(meta[[cohort_col]])))
        updateSelectInput(session, "corr_cohort", choices = cohorts, selected = "All")
      }
    })
    
    # Session restore observer
    observe({
      req(shared_data$get_restored_input)
      
      saved_species <- shared_data$get_restored_input(ns("nomenclature_species"), "mouse")
      saved_category <- shared_data$get_restored_input(ns("corr_category"), "pathway")
      saved_type <- shared_data$get_restored_input(ns("corr_type"), "sample")
      saved_scope <- shared_data$get_restored_input(ns("corr_scope"), "all")
      saved_cohort <- shared_data$get_restored_input(ns("corr_cohort"), "All")
      saved_method <- shared_data$get_restored_input(ns("corr_method"), "spearman")
      saved_r <- shared_data$get_restored_input(ns("r_filter"), 0.0)
      saved_cluster <- shared_data$get_restored_input(ns("cluster_heatmap"), TRUE)
      saved_star <- shared_data$get_restored_input(ns("star_size"), 12)
      
      updateSelectInput(session, "nomenclature_species", selected = saved_species)
      updateSelectInput(session, "corr_category", selected = saved_category)
      updateRadioButtons(session, "corr_type", selected = saved_type)
      updateRadioButtons(session, "corr_scope", selected = saved_scope)
      updateSelectInput(session, "corr_cohort", selected = saved_cohort)
      updateSelectInput(session, "corr_method", selected = saved_method)
      updateSliderInput(session, "r_filter", value = saved_r)
      updateCheckboxInput(session, "cluster_heatmap", value = as.logical(saved_cluster))
      updateSliderInput(session, "star_size", value = as.numeric(saved_star))
    })
    
    # Render dynamic UI dropdown based on active category
    output$dynamic_selector_ui <- renderUI({
      category <- input$corr_category %||% "pathway"
      
      if (category == "pathway") {
        mode <- shared_data$analysisMode() %||% "Global Lipidomics"
        choices <- if (mode == "Lipid Mediators") {
          c("Arachidonic Acid (AA) Pathway" = "Arachidonic Acid (AA) Pathway",
            "Eicosapentaenoic Acid (EPA) Pathway" = "Eicosapentaenoic Acid (EPA) Pathway",
            "Docosahexaenoic Acid (DHA) Pathway" = "Docosahexaenoic Acid (DHA) Pathway")
        } else if (mode == "Combined Atlas") {
          c("Glycerophospholipid" = "Glycerophospholipid",
            "Sphingolipid" = "Sphingolipid",
            "Ether Lipid" = "Ether Lipid",
            "Cardiolipin / Triacylglycerol" = "Cardiolipin",
            "Arachidonic Acid (AA) Pathway" = "Arachidonic Acid (AA) Pathway",
            "Eicosapentaenoic Acid (EPA) Pathway" = "Eicosapentaenoic Acid (EPA) Pathway",
            "Docosahexaenoic Acid (DHA) Pathway" = "Docosahexaenoic Acid (DHA) Pathway")
        } else {
          c("Glycerophospholipid" = "Glycerophospholipid",
            "Sphingolipid" = "Sphingolipid",
            "Ether Lipid" = "Ether Lipid",
            "Cardiolipin / Triacylglycerol" = "Cardiolipin")
        }
        saved_pathway <- shared_data$get_restored_input(ns("pathway_select"), choices[1])
        selectInput(ns("pathway_select"), "Select Biosynthetic Pathway:", choices = choices, selected = saved_pathway)
        
      } else if (category == "subclass") {
        subclasses_db <- read.csv("data/lipid_subclasses_mapping.csv", stringsAsFactors = FALSE)
        choices <- c("All Subclasses" = "all", setNames(subclasses_db$Subclass_Name, subclasses_db$Subclass_Name))
        saved_subclass <- shared_data$get_restored_input(ns("subclass_select"), "all")
        selectInput(ns("subclass_select"), "Select Lipid Subclass:", choices = choices, selected = saved_subclass)
        
      } else if (category == "structural") {
        struct_db <- read.csv("data/lipid_structural_features_mapping.csv", stringsAsFactors = FALSE)
        choices <- c("All Structural Features" = "all", setNames(struct_db$Feature_Name, struct_db$Feature_Name))
        saved_struct <- shared_data$get_restored_input(ns("structural_select"), "all")
        selectInput(ns("structural_select"), "Select Structural Feature:", choices = choices, selected = saved_struct)
        
      } else if (category == "ratio") {
        ratios_db <- read.csv("data/lipid_functional_ratios_mapping.csv", stringsAsFactors = FALSE)
        am <- tryCatch(shared_data$analysisMode(), error = function(e) "Global Lipidomics") %||% "Global Lipidomics"
        med_ratio_names <- c("PGE2_to_LXA4", "LTB4_to_RvD4", "LTB4_to_RvE1", "LTB4_to_PD1", "LTB4_to_MaR1", "PGD2_to_PGE2", "TXB2_to_PGD2", "HEPE18_to_HETE5", "HDHA17_to_HETE5", "Total_SPM_to_ProInflam", "AA_Oxylipin_Fraction", "EPA_Oxylipin_Fraction", "DHA_Oxylipin_Fraction")
        coupled_ratio_names <- c("AA_Membrane_Mobilization_Index", "EPA_Membrane_Conversion_Index", "DHA_Membrane_to_SPM_Index", "PGE2_to_Membrane_AA_Index", "LTB4_to_Membrane_AA_Index", "Lands_Hydrolysis_Oxylipin_Index", "Substrate_Normalized_SPM_Switch")
        all_r_names <- ratios_db$Ratio_Name
        if (am %in% c("Lipid Mediators", "Combined Atlas")) all_r_names <- unique(c(all_r_names, med_ratio_names))
        if (am == "Combined Atlas") all_r_names <- unique(c(all_r_names, coupled_ratio_names))
        choices <- c("All Functional Ratios" = "all", setNames(all_r_names, all_r_names))
        saved_ratio <- shared_data$get_restored_input(ns("ratio_select"), "all")
        selectInput(ns("ratio_select"), "Select Functional Ratio:", choices = choices, selected = saved_ratio)
      }
    })
    
    # Auto-reset / update clicked_cell when selectors change (lazy: only when tab is mounted)
    observe({
      req(tab_mounted())
      category <- input$corr_category %||% "pathway"
      
      lipids <- character(0)
      if (category == "pathway") {
        req(input$pathway_select)
        mode <- shared_data$analysisMode() %||% "Global Lipidomics"
        lipids <- get_pathway_lipid_classes(input$pathway_select, mode)
      } else {
        data <- aligned_data()
        req(data)
        if (category == "subclass") {
          req(input$subclass_select)
          lipids <- if (input$subclass_select == "all") rownames(data$lipid_mat) else input$subclass_select
        } else if (category == "structural") {
          req(input$structural_select)
          lipids <- if (input$structural_select == "all") rownames(data$lipid_mat) else input$structural_select
        } else if (category == "ratio") {
          req(input$ratio_select)
          lipids <- if (input$ratio_select == "all") rownames(data$lipid_mat) else input$ratio_select
        }
      }
      
      if (length(lipids) > 0) {
        # Check if current clicked lipid is valid, otherwise set default
        cur_lip <- isolate(clicked_cell$lipid)
        if (is.null(cur_lip) || !(cur_lip %in% lipids)) {
          clicked_cell$lipid <- lipids[1]
        }
      }
    })
    
    # Monitor plotly clicks (lazy: only when tab is mounted)
    observe({
      req(tab_mounted())
      click_data <- suppressWarnings(tryCatch(event_data("plotly_click", source = "pathway_corr_heatmap"), error = function(e) NULL))
      if (!is.null(click_data)) {
        clicked_cell$gene <- click_data$x
        clicked_cell$lipid <- from_pretty_class(click_data$y)
      }
    })
    
    # Processed data alignment and dynamic matrix aggregation
    aligned_data <- reactive({
      df_abund <- shared_data$data_processed()
      anno <- shared_data$annotationData()
      gene_mat <- shared_data$gene_expression_matrix()
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      
      if (is.null(df_abund) || is.null(anno) || is.null(gene_mat) || is.null(meta)) {
        return(NULL)
      }
      
      # Filter samples by active cohort scope if chosen
      scope <- input$corr_scope %||% "all"
      if (scope == "single") {
        target_coh <- input$corr_cohort %||% "All"
        if (target_coh != "All") {
          cohort_col <- if ("Dynamic_DE_Group" %in% names(meta)) "Dynamic_DE_Group" else if ("Population" %in% names(meta)) "Population" else "Condition"
          if (cohort_col %in% names(meta)) {
            meta <- meta[meta[[cohort_col]] == target_coh, , drop = FALSE]
          }
        }
      }
      
      # Align sample IDs
      samples <- intersect(colnames(df_abund), colnames(gene_mat))
      samples <- intersect(samples, meta$FullName)
      if (length(samples) < 3) return(NULL)
      
      category <- input$corr_category %||% "pathway"
      
      # 1. PATHWAY METRIC ALIGNMENT
      if (category == "pathway") {
        df_joined <- df_abund %>% dplyr::left_join(anno, by = "Lipid_Name")
        df_joined$PathwayClass <- map_lipid_to_pathway_class(df_joined$hyperclass, df_joined$subclass, PC_REVERSE_CLASS_MAP)
        df_joined <- df_joined %>% dplyr::filter(!is.na(PathwayClass))
        if (nrow(df_joined) == 0) return(NULL)
        
        df_class_abund <- df_joined %>%
          dplyr::group_by(PathwayClass) %>%
          dplyr::summarise(dplyr::across(dplyr::all_of(samples), function(x) sum(x, na.rm = TRUE)), .groups = "drop")
        lipid_mat <- as.matrix(df_class_abund %>% tibble::column_to_rownames("PathwayClass"))
        
      # 2. SUBCLASS DYNAMIC AGGREGATION
      } else if (category == "subclass") {
        subclasses_db <- read.csv("data/lipid_subclasses_mapping.csv", stringsAsFactors = FALSE)
        subclass_sums_list <- lapply(1:nrow(subclasses_db), function(i) {
          code <- subclasses_db$Lipid_Subclass_Code[i]
          matching_lipids <- anno$Lipid_Name[anno$subclass == code]
          if (length(matching_lipids) == 0) return(NULL)
          colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
        })
        names(subclass_sums_list) <- subclasses_db$Subclass_Name
        valid_subclasses <- subclass_sums_list[!sapply(subclass_sums_list, is.null)]
        if (length(valid_subclasses) == 0) return(NULL)
        lipid_mat <- do.call(rbind, valid_subclasses)
        if (is.vector(lipid_mat)) {
          lipid_mat <- matrix(lipid_mat, nrow = 1, dimnames = list(names(valid_subclasses), samples))
        }
        
      # 3. STRUCTURAL FEATURE QUERY EVALUATION
      } else if (category == "structural") {
        struct_db <- read.csv("data/lipid_structural_features_mapping.csv", stringsAsFactors = FALSE)
        struct_sums_list <- lapply(1:nrow(struct_db), function(i) {
          rule <- struct_db$Lipid_Query_Rule[i]
          matching_idx <- tryCatch({
            with(anno, eval(parse(text = rule)))
          }, error = function(e) rep(FALSE, nrow(anno)))
          matching_idx[is.na(matching_idx)] <- FALSE
          matching_lipids <- anno$Lipid_Name[matching_idx]
          if (length(matching_lipids) == 0) return(NULL)
          colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
        })
        names(struct_sums_list) <- struct_db$Feature_Name
        valid_structs <- struct_sums_list[!sapply(struct_sums_list, is.null)]
        if (length(valid_structs) == 0) return(NULL)
        lipid_mat <- do.call(rbind, valid_structs)
        if (is.vector(lipid_mat)) {
          lipid_mat <- matrix(lipid_mat, nrow = 1, dimnames = list(names(valid_structs), samples))
        }
        
      # 4. FUNCTIONAL RATIO FORMULA EVALUATION
      } else if (category == "ratio") {
        subclasses_db <- read.csv("data/lipid_subclasses_mapping.csv", stringsAsFactors = FALSE)
        subclass_sums <- lapply(1:nrow(subclasses_db), function(i) {
          code <- subclasses_db$Lipid_Subclass_Code[i]
          matching_lipids <- anno$Lipid_Name[anno$subclass == code]
          if (length(matching_lipids) == 0) return(rep(0.0, length(samples)))
          colSums(df_abund[df_abund$Lipid_Name %in% matching_lipids, samples, drop = FALSE], na.rm = TRUE)
        })
        names(subclass_sums) <- subclasses_db$Lipid_Subclass_Code
        
        # Populate env list with subclass totals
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
        
        # Add metadata and length/saturation classes to env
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
        
        # Redefine sum inside formula evaluation to handle vectors as scalar arrays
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

        valid_ratios <- ratio_sums_list[!sapply(ratio_sums_list, function(v) all(is.na(v)))]
        if (length(valid_ratios) == 0) return(NULL)
        
        lipid_mat <- do.call(rbind, valid_ratios)
        if (is.vector(lipid_mat)) {
          lipid_mat <- matrix(lipid_mat, nrow = 1, dimnames = list(names(valid_ratios), samples))
        }
      }
      
      list(
        lipid_mat = lipid_mat,
        gene_mat = gene_mat[, samples, drop = FALSE],
        samples = samples,
        meta = meta %>% dplyr::filter(FullName %in% samples)
      )
    })
    
    # Calculate Correlation Results Matrix
    correlation_results <- reactive({
      data <- aligned_data()
      req(data)
      
      category <- input$corr_category %||% "pathway"
      species <- input$nomenclature_species %||% "mouse"
      
      # 1. FILTER PATHWAY
      if (category == "pathway") {
        req(input$pathway_select)
        pathway <- input$pathway_select
        mode <- shared_data$analysisMode() %||% "Global Lipidomics"
        lipid_classes <- get_pathway_lipid_classes(pathway, mode)
        genes_list <- get_pathway_genes(pathway, mode)
        
      # 2. FILTER SUBCLASS
      } else if (category == "subclass") {
        req(input$subclass_select)
        subclass_sel <- input$subclass_select
        subclasses_db <- read.csv("data/lipid_subclasses_mapping.csv", stringsAsFactors = FALSE)
        if (subclass_sel == "all") {
          lipid_classes <- subclasses_db$Subclass_Name
          genes_list <- unique(unlist(lapply(subclasses_db$Subclass_Name, function(s) get_lipid_subclass_genes(s, species))))
        } else {
          lipid_classes <- subclass_sel
          genes_list <- get_lipid_subclass_genes(subclass_sel, species)
        }
        
      # 3. FILTER STRUCTURAL FEATURE
      } else if (category == "structural") {
        req(input$structural_select)
        struct_sel <- input$structural_select
        struct_db <- read.csv("data/lipid_structural_features_mapping.csv", stringsAsFactors = FALSE)
        if (struct_sel == "all") {
          lipid_classes <- struct_db$Feature_Name
          genes_list <- unique(unlist(lapply(struct_db$Feature_Name, function(s) get_lipid_structural_genes(s, species))))
        } else {
          lipid_classes <- struct_sel
          genes_list <- get_lipid_structural_genes(struct_sel, species)
        }
        
      # 4. FILTER FUNCTIONAL RATIO
      } else if (category == "ratio") {
        req(input$ratio_select)
        ratio_sel <- input$ratio_select
        ratios_db <- read.csv("data/lipid_functional_ratios_mapping.csv", stringsAsFactors = FALSE)
        extra_ratio_genes_map <- list(
          "PGE2_to_LXA4"                    = c("PTGS1", "PTGS2", "PTGES", "ALOX15", "ALOX5", "FPR2", "HPGD", "Ptgs1", "Ptgs2", "Ptges", "Alox15", "Alox5", "Fpr2", "Hpgd"),
          "LTB4_to_RvD4"                    = c("ALOX5", "ALOX5AP", "LTA4H", "ALOX15", "LTB4R", "FPR2", "Alox5", "Alox5ap", "Lta4h", "Alox15", "Ltb4r1", "Fpr2"),
          "LTB4_to_RvE1"                    = c("ALOX5", "ALOX5AP", "LTA4H", "CYP4F3", "CMKLR1", "LTB4R", "Alox5", "Alox5ap", "Lta4h", "Cyp4f3", "Cmklr1", "Ltb4r1"),
          "LTB4_to_PD1"                     = c("ALOX5", "ALOX5AP", "LTA4H", "ALOX15", "GPR37", "LTB4R", "Alox5", "Alox5ap", "Lta4h", "Alox15", "Gpr37", "Ltb4r1"),
          "LTB4_to_MaR1"                    = c("ALOX5", "ALOX5AP", "LTA4H", "ALOX12", "LGR6", "LTB4R", "Alox5", "Alox5ap", "Lta4h", "Alox12", "Lgr6", "Ltb4r1"),
          "PGD2_to_PGE2"                    = c("PTGS1", "PTGS2", "HPGDS", "PTGDS", "PTGES", "PTGDR", "PTGER2", "PTGER4", "Ptgs1", "Ptgs2", "Hpgds", "Ptgds", "Ptges", "Ptgdr", "Ptger2", "Ptger4"),
          "TXB2_to_PGD2"                    = c("TBXAS1", "HPGDS", "PTGS1", "PTGS2", "TBXA2R", "Tbxas1", "Hpgds", "Ptgs1", "Ptgs2", "Tbxa2r"),
          "HEPE18_to_HETE5"                 = c("PTGS2", "CYP4F3", "ALOX5", "ALOX5AP", "FADS1", "FADS2", "Ptgs2", "Cyp4f3", "Alox5", "Alox5ap", "Fads1", "Fads2"),
          "HDHA17_to_HETE5"                 = c("ALOX15", "ALOX15B", "ALOX5", "ALOX5AP", "ELOVL2", "FADS2", "Alox15", "Alox15b", "Alox5", "Alox5ap", "Elovl2", "Fads2"),
          "Total_SPM_to_ProInflam"          = c("ALOX15", "ALOX12", "ALOX5", "ALOX5AP", "LTA4H", "PTGS2", "PTGES", "HPGDS", "FPR2", "CMKLR1", "Alox15", "Alox12", "Alox5", "Alox5ap", "Lta4h", "Ptgs2", "Ptges", "Hpgds", "Fpr2", "Cmklr1"),
          "AA_Oxylipin_Fraction"            = c("PLA2G4A", "PTGS1", "PTGS2", "ALOX5", "ALOX12", "ALOX15", "LPCAT3", "FADS1", "Pla2g4a", "Ptgs1", "Ptgs2", "Alox5", "Alox12", "Alox15", "Lpcat3", "Fads1"),
          "EPA_Oxylipin_Fraction"           = c("PLA2G4A", "FADS1", "FADS2", "ELOVL5", "ALOX15", "ALOX5", "CYP4F3", "Pla2g4a", "Fads1", "Fads2", "Elovl5", "Alox15", "Alox5", "Cyp4f3"),
          "DHA_Oxylipin_Fraction"           = c("PLA2G4A", "PNPLA8", "ELOVL2", "ELOVL5", "FADS2", "ALOX15", "ALOX12", "ALOX5", "Pla2g4a", "Pnpla8", "Elovl2", "Elovl5", "Fads2", "Alox15", "Alox12", "Alox5"),
          "AA_Membrane_Mobilization_Index"  = c("PLA2G4A", "PLA2G2A", "LPCAT2", "LPCAT3", "MBOAT7", "PTGS1", "PTGS2", "ALOX5", "ALOX12", "ALOX15", "Pla2g4a", "Pla2g2a", "Lpcat2", "Lpcat3", "Mboat7", "Ptgs1", "Ptgs2", "Alox5", "Alox12", "Alox15"),
          "EPA_Membrane_Conversion_Index"   = c("PLA2G4A", "LPCAT3", "FADS1", "FADS2", "ELOVL5", "ALOX15", "ALOX5", "PTGS2", "Pla2g4a", "Lpcat3", "Fads1", "Fads2", "Elovl5", "Alox15", "Alox5", "Ptgs2"),
          "DHA_Membrane_to_SPM_Index"       = c("PLA2G4A", "PNPLA8", "LPCAT3", "LPCAT4", "ELOVL2", "FADS2", "ALOX15", "ALOX12", "ALOX5", "Pla2g4a", "Pnpla8", "Lpcat3", "Lpcat4", "Elovl2", "Fads2", "Alox15", "Alox12", "Alox5"),
          "PGE2_to_Membrane_AA_Index"       = c("PLA2G4A", "LPCAT3", "PTGS1", "PTGS2", "PTGES", "PTGES2", "PTGES3", "HPGD", "Pla2g4a", "Lpcat3", "Ptgs1", "Ptgs2", "Ptges", "Ptges2", "Ptges3", "Hpgd"),
          "LTB4_to_Membrane_AA_Index"       = c("PLA2G4A", "LPCAT2", "LPCAT3", "ALOX5", "ALOX5AP", "LTA4H", "LTB4R", "Pla2g4a", "Lpcat2", "Lpcat3", "Alox5", "Alox5ap", "Lta4h", "Ltb4r1"),
          "Lands_Hydrolysis_Oxylipin_Index" = c("PLA2G4A", "PLA2G6", "LPCAT1", "LPCAT2", "LPCAT3", "LPCAT4", "MBOAT7", "PTGS2", "ALOX5", "ALOX15", "Pla2g4a", "Pla2g6", "Lpcat1", "Lpcat2", "Lpcat3", "Lpcat4", "Mboat7", "Ptgs2", "Alox5", "Alox15"),
          "Substrate_Normalized_SPM_Switch" = c("PLA2G4A", "ALOX15", "ALOX12", "ALOX5", "ALOX5AP", "PTGS2", "FADS1", "FADS2", "ELOVL2", "LPCAT3", "Pla2g4a", "Alox15", "Alox12", "Alox5", "Alox5ap", "Ptgs2", "Fads1", "Fads2", "Elovl2", "Lpcat3")
        )
        resolve_ratio_genes <- function(r_nm) {
          g <- get_lipid_ratio_genes(r_nm, species)
          if (length(g) == 0 && r_nm %in% names(extra_ratio_genes_map)) {
            g <- extra_ratio_genes_map[[r_nm]]
          }
          g
        }
        if (ratio_sel == "all") {
          lipid_classes <- rownames(data$lipid_mat)
          genes_list <- unique(unlist(lapply(lipid_classes, resolve_ratio_genes)))
        } else {
          lipid_classes <- ratio_sel
          genes_list <- resolve_ratio_genes(ratio_sel)
        }
      }
      
      # Intersect genes list with available genes in matrix (case-insensitive)
      row_genes <- rownames(data$gene_mat)
      matched_genes <- genes_list[tolower(genes_list) %in% tolower(row_genes)]
      
      # Find original case in gene matrix
      matched_genes_orig <- sapply(matched_genes, function(g) {
        row_genes[which(tolower(row_genes) == tolower(g))[1]]
      })
      matched_genes_orig <- unname(matched_genes_orig[!is.na(matched_genes_orig)])
      matched_genes_orig <- unique(matched_genes_orig)
      
      # Filter lipid classes to available ones in matrix
      matched_lipids <- intersect(lipid_classes, rownames(data$lipid_mat))
      
      if (length(matched_genes_orig) == 0 || length(matched_lipids) == 0) {
        return(NULL)
      }
      
      # Align samples
      samples <- data$samples
      
      # Select vectors based on mode (Sample-level vs. Cohort-level means)
      if (input$corr_type == "cohort") {
        cohorts <- data$meta$Dynamic_DE_Group
        unique_cohorts <- unique(cohorts)
        if (length(unique_cohorts) < 3) {
          l_mat <- data$lipid_mat[matched_lipids, samples, drop = FALSE]
          g_mat <- data$gene_mat[matched_genes_orig, samples, drop = FALSE]
        } else {
          l_mat <- sapply(unique_cohorts, function(coh) {
            rowMeans(data$lipid_mat[matched_lipids, cohorts == coh, drop = FALSE], na.rm = TRUE)
          })
          g_mat <- sapply(unique_cohorts, function(coh) {
            rowMeans(data$gene_mat[matched_genes_orig, cohorts == coh, drop = FALSE], na.rm = TRUE)
          })
          if (length(matched_lipids) == 1) {
            l_mat <- matrix(l_mat, nrow = 1, dimnames = list(matched_lipids, unique_cohorts))
          }
          if (length(matched_genes_orig) == 1) {
            g_mat <- matrix(g_mat, nrow = 1, dimnames = list(matched_genes_orig, unique_cohorts))
          }
        }
      } else {
        l_mat <- data$lipid_mat[matched_lipids, samples, drop = FALSE]
        g_mat <- data$gene_mat[matched_genes_orig, samples, drop = FALSE]
      }
      
      # Calculate correlation matrix via vectorized C-level matrix algebra
      withProgress(message = "Pathway Correlation Matrix", value = 0.30, {
        setProgress(value = 0.65, detail = sprintf("[65/100] Computing %d x %d pairwise correlations", length(matched_lipids), length(matched_genes_orig)))
        if (exists("compute_fast_cor_and_p", mode = "function")) {
          cor_res <- compute_fast_cor_and_p(l_mat[matched_lipids, , drop = FALSE], g_mat[matched_genes_orig, , drop = FALSE], method = input$corr_method %||% "spearman")
          r_mat <- cor_res$r
          p_mat <- cor_res$p
        } else {
          r_mat <- matrix(NA_real_, nrow = length(matched_lipids), ncol = length(matched_genes_orig),
                          dimnames = list(matched_lipids, matched_genes_orig))
          p_mat <- r_mat
          for (l in matched_lipids) {
            for (g in matched_genes_orig) {
              l_vec <- l_mat[l, ]
              g_vec <- g_mat[g, ]
              valid <- is.finite(l_vec) & is.finite(g_vec)
              if (sum(valid) >= 3) {
                test_res <- tryCatch(cor.test(l_vec[valid], g_vec[valid], method = input$corr_method), error = function(e) list(estimate = NA_real_, p.value = NA_real_))
                r_mat[l, g] <- test_res$estimate
                p_mat[l, g] <- test_res$p.value
              }
            }
          }
        }
        setProgress(value = 1.0, detail = "[100/100] Pathway correlation matrix ready.")
      })
      
      list(
        r_matrix = r_mat,
        p_matrix = p_mat,
        l_matrix = l_mat,
        g_matrix = g_mat,
        samples = colnames(l_mat)
      )
    })
    
    # Synchronized Plot Height across the 2 Pathway Correlation Heatmap sub-tabs; Violin and Regression have their own independent height sliders
    rv_pc_plot_height <- reactiveVal(750)
    rv_pc_violin_height <- reactiveVal(540)
    rv_pc_scatter_height <- reactiveVal(440)
    observeEvent(input$plot_height_pc_unfilt, {
      if (!is.null(input$plot_height_pc_unfilt) && input$plot_height_pc_unfilt != rv_pc_plot_height()) {
        rv_pc_plot_height(as.numeric(input$plot_height_pc_unfilt))
        updateSliderInput(session, "plot_height_pc_filt", value = as.numeric(input$plot_height_pc_unfilt))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_pc_filt, {
      if (!is.null(input$plot_height_pc_filt) && input$plot_height_pc_filt != rv_pc_plot_height()) {
        rv_pc_plot_height(as.numeric(input$plot_height_pc_filt))
        updateSliderInput(session, "plot_height_pc_unfilt", value = as.numeric(input$plot_height_pc_filt))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_pc_violin, {
      if (!is.null(input$plot_height_pc_violin) && input$plot_height_pc_violin != rv_pc_violin_height()) {
        rv_pc_violin_height(as.numeric(input$plot_height_pc_violin))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$plot_height_pc_scatter, {
      if (!is.null(input$plot_height_pc_scatter) && input$plot_height_pc_scatter != rv_pc_scatter_height()) {
        rv_pc_scatter_height(as.numeric(input$plot_height_pc_scatter))
      }
    }, ignoreInit = TRUE)

    # Sync inline lipid/gene selectors in Violin & Co-Expression View
    observeEvent(input$inline_pc_lipid, {
      if (!is.null(input$inline_pc_lipid) && nzchar(input$inline_pc_lipid)) {
        clicked_cell$lipid <- input$inline_pc_lipid
      }
    }, ignoreInit = TRUE)
    observeEvent(input$inline_pc_gene, {
      if (!is.null(input$inline_pc_gene) && nzchar(input$inline_pc_gene)) {
        clicked_cell$gene <- input$inline_pc_gene
      }
    }, ignoreInit = TRUE)
    observeEvent(input$r_filter_inline, {
      if (!is.null(input$r_filter_inline) && !identical(as.numeric(input$r_filter_inline), as.numeric(input$r_filter))) {
        updateSliderInput(session, "r_filter", value = as.numeric(input$r_filter_inline))
      }
    }, ignoreInit = TRUE)
    observeEvent(input$p_filter_inline, {
      if (!is.null(input$p_filter_inline) && !identical(as.numeric(input$p_filter_inline), as.numeric(input$p_filter))) {
        updateNumericInput(session, "p_filter", value = as.numeric(input$p_filter_inline))
      }
    }, ignoreInit = TRUE)

    # Classify enzyme genes and lipid rows for publication annotations
    classify_enzyme_family <- function(gene_vec) {
      vapply(as.character(gene_vec), function(g) {
        gu <- toupper(g)
        if (grepl("^(PTGS|PTGES|PTGDS|HPGDS|TBXAS|HPGD)", gu)) "COX / Prostanoid"
        else if (grepl("^(ALOX|LTA4H|LTC4S|CYP4F|FPR2|CMKLR1|GPR37|LGR6)", gu)) "LOX / CYP / SPM"
        else if (grepl("^(PLA2|PNPLA|LIPE|LCAT|LPL)", gu)) "Lipase / PLA2"
        else if (grepl("^(LPCAT|MBOAT|AGPAT|GPAM|GPAT|DGAT)", gu)) "Acyltransferase / Lands"
        else if (grepl("^(SPTLC|CERS|DEGS|SGMS|UGCG|SMPD|CERK|ASAH)", gu)) "Sphingolipid Enzyme"
        else if (grepl("^(FADS|ELOVL|SCD|FAS|ACSL|ACOX|CPT)", gu)) "FA Desaturase / Elongase"
        else if (grepl("^(GNPAT|AGPS|FAR1|FAR2|PEDS)", gu)) "Ether / Plasmalogen"
        else "Phospholipid Biosynthesis"
      }, character(1), USE.NAMES = FALSE)
    }

    classify_lipid_row_group <- function(lip_vec) {
      vapply(as.character(lip_vec), function(l) {
        if (grepl("AA_|Prostanoid|Leukotriene|Lipoxin|HETE|PGE|PGD|TXB|LTB|LXA", l, ignore.case = TRUE)) "AA Oxylipin / Ratio"
        else if (grepl("EPA_|HEPE|Resolvin_E|RvE", l, ignore.case = TRUE)) "EPA Oxylipin / Ratio"
        else if (grepl("DHA_|HDHA|Resolvin_D|Protectin|Maresin|RvD|PD1|PDX|MaR", l, ignore.case = TRUE)) "DHA SPM / Ratio"
        else if (grepl("^(Cer|SM|Hex|dhCer|LCB|SP_)", l, ignore.case = TRUE)) "Sphingolipid"
        else if (grepl("^(LPC|LPE|LPI|LPG|LPS|LPA|GP_LP)|Lyso|Lands", l, ignore.case = TRUE)) "LysoPL / Remodeling"
        else if (grepl("^(DG|TG|CL|GL_)", l, ignore.case = TRUE)) "Neutral / Cardiolipin"
        else if (grepl("SFA|MUFA|PUFA|LCFA|VLCFA|Chain|Unsat", l, ignore.case = TRUE)) "Structural Feature"
        else "Glycerophospholipid"
      }, character(1), USE.NAMES = FALSE)
    }

    build_pathway_heatmap_obj <- function(filtered = FALSE) {
      if (!isolate(tab_mounted())) tab_mounted(TRUE)
      res <- correlation_results()
      if (is.null(res) || is.null(res$r_matrix) || nrow(res$r_matrix) == 0 || ncol(res$r_matrix) == 0) return(NULL)

      r_mat <- res$r_matrix
      p_mat <- res$p_matrix

      if (isTRUE(filtered)) {
        r_cut <- as.numeric(input$r_filter_inline %||% input$r_filter %||% 0.25)
        p_cut <- as.numeric(input$p_filter_inline %||% input$p_filter %||% 0.05)
        sig_mask <- !is.na(r_mat) & !is.na(p_mat) & (abs(r_mat) >= r_cut) & (p_mat <= p_cut)
        keep_r <- rowSums(sig_mask, na.rm = TRUE) > 0
        keep_c <- colSums(sig_mask, na.rm = TRUE) > 0
        if (sum(keep_r) >= 2 && sum(keep_c) >= 2) {
          r_mat <- r_mat[keep_r, keep_c, drop = FALSE]
          p_mat <- p_mat[keep_r, keep_c, drop = FALSE]
        } else {
          # Fallback to top correlated rows and cols so plot never blanks out
          row_scores <- apply(abs(r_mat), 1, max, na.rm = TRUE)
          col_scores <- apply(abs(r_mat), 2, max, na.rm = TRUE)
          kr <- head(order(row_scores, decreasing = TRUE), min(nrow(r_mat), 8))
          kc <- head(order(col_scores, decreasing = TRUE), min(ncol(r_mat), 10))
          r_mat <- r_mat[kr, kc, drop = FALSE]
          p_mat <- p_mat[kr, kc, drop = FALSE]
        }
      }

      # Ensure at least 2 rows and 2 cols for pheatmap
      if (nrow(r_mat) < 2 || ncol(r_mat) < 2) return(NULL)

      if (isTRUE(input$cluster_heatmap)) {
        r_c <- r_mat
        r_c[!is.finite(r_c)] <- 0
        if (nrow(r_c) >= 2) {
          ro <- tryCatch(stats::hclust(stats::dist(r_c), method = "ward.D2")$order, error = function(e) seq_len(nrow(r_c)))
          r_mat <- r_mat[ro, , drop = FALSE]
          p_mat <- p_mat[ro, , drop = FALSE]
        }
        if (ncol(r_c) >= 2) {
          co <- tryCatch(stats::hclust(stats::dist(t(r_c)), method = "ward.D2")$order, error = function(e) seq_len(ncol(r_c)))
          r_mat <- r_mat[, co, drop = FALSE]
          p_mat <- p_mat[, co, drop = FALSE]
        }
      }

      raw_rows <- rownames(r_mat)
      raw_cols <- colnames(r_mat)
      pretty_rows <- clean_plot_label(vapply(raw_rows, to_pretty_class, character(1)))
      pretty_cols <- clean_plot_label(raw_cols)
      rownames(r_mat) <- pretty_rows
      colnames(r_mat) <- pretty_cols
      rownames(p_mat) <- pretty_rows
      colnames(p_mat) <- pretty_cols

      row_anno <- data.frame(
        `Lipid Group` = classify_lipid_row_group(raw_rows),
        check.names = FALSE,
        row.names = pretty_rows,
        stringsAsFactors = FALSE
      )
      col_anno <- data.frame(
        `Enzyme Family` = classify_enzyme_family(raw_cols),
        check.names = FALSE,
        row.names = pretty_cols,
        stringsAsFactors = FALSE
      )

      ann_colors <- list(
        `Lipid Group` = c(
          "Glycerophospholipid"   = "#4E79A7",
          "Sphingolipid"          = "#9C755F",
          "LysoPL / Remodeling"   = "#59A14F",
          "Neutral / Cardiolipin" = "#F28E2B",
          "Structural Feature"    = "#B07AA1",
          "AA Oxylipin / Ratio"   = "#E15759",
          "EPA Oxylipin / Ratio"  = "#76B7B2",
          "DHA SPM / Ratio"       = "#2B83BA"
        ),
        `Enzyme Family` = c(
          "Phospholipid Biosynthesis" = "#4E79A7",
          "Acyltransferase / Lands"   = "#59A14F",
          "Lipase / PLA2"             = "#E15759",
          "Sphingolipid Enzyme"       = "#9C755F",
          "FA Desaturase / Elongase"  = "#B07AA1",
          "Ether / Plasmalogen"       = "#EDC948",
          "COX / Prostanoid"          = "#D95F02",
          "LOX / CYP / SPM"           = "#1B9E77"
        )
      )

      pal_id <- input$heatmap_palette %||% "RdBu_pub"
      cols_div <- switch(pal_id,
        "Teal_Amber" = c("#008080", "#FFFFFF", "#D95F02"),
        "PuOr"       = c("#5E3C99", "#F7F7F7", "#E66101"),
        c("#2166AC", "#F7F7F7", "#B2182B")
      )

      method_lbl <- if (identical(input$corr_method, "pearson")) "Pearson r" else "Spearman rho"
      title_str <- sprintf(
        "%s Pathway Correlation (%d Features x %d Enzymes | %s, N = %d)",
        if (filtered) "Filtered" else "Unfiltered",
        nrow(r_mat), ncol(r_mat), method_lbl, length(res$samples)
      )

      if (exists("generateCouplingHeatmapObject", mode = "function")) {
        generateCouplingHeatmapObject(
          r_mat = r_mat,
          p_mat = p_mat,
          title_text = title_str,
          row_anno_df = row_anno,
          col_anno_df = col_anno,
          ann_colors = ann_colors,
          scale_mode = "corr_r",
          fine_tune_colors = TRUE,
          colors_diverging = cols_div,
          cell_label_mode = input$cell_label_mode %||% "stars",
          fontsize_row = 9,
          fontsize_col = 8.5,
          fontsize_number = as.numeric(input$star_size %||% 9),
          show_grid = isTRUE(input$show_heatmap_grid),
          grid_color = "#E2E8F0",
          hide_row_names = FALSE
        )
      } else {
        NULL
      }
    }

    # Sub-Tab 1 Container: Unfiltered Pathway Heatmap
    output$unfiltered_pathway_container <- renderUI({
      h_px <- as.numeric(rv_pc_plot_height() %||% 750)
      bslib::card(
        fill = FALSE,
        class = "mb-3 border-0 bg-light-subtle shadow-xs",
        bslib::card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$strong("Unfiltered Pathway Correlation Heatmap (Lipid Features x Enzyme Genes)", style = "font-size: 1.0rem; color: #1e293b;"),
            bslib::popover(
              tags$button(
                type = "button",
                class = "btn btn-sm btn-outline-info py-0 px-2",
                icon("circle-info"), " Plot Info"
              ),
              title = "Unfiltered Pathway Correlation Heatmap",
              tags$p(
                class = "small mb-2",
                "Displays the pairwise cross-omics correlation matrix between pathway lipid classes, structural features, or functional ratios (rows) and metabolic enzyme transcripts (columns) across aligned samples."
              ),
              tags$ul(
                class = "small ps-3 mb-0",
                tags$li(tags$strong("Color Encoding:"), " Red cells indicate positive gene-lipid co-regulation (r > 0); blue cells indicate inverse regulation (r < 0)."),
                tags$li(tags$strong("Annotations:"), " Top color bar groups enzymes by catalytic family; right color bar groups rows by biochemical lipid class."),
                tags$li(tags$strong("Statistical Stars:"), " Asterisks denote two-tailed t-distribution significance (* p < 0.05, ** p < 0.01, *** p < 0.001).")
              ),
              placement = "bottom"
            )
          ),
          div(
            class = "d-flex align-items-center flex-wrap gap-1",
            downloadButton(ns("downloadHeatmapCSV"), "Matrix (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadRankingCSV"), "Ranked Pairs (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("table")),
            downloadButton(ns("downloadHeatmapPDF"), "Heatmap (PDF)", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        bslib::card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Plot Height (px):"),
              div(
                style = "width: 170px;",
                sliderInput(ns("plot_height_pc_unfilt"), label = NULL, min = 450, max = 2000, value = h_px, step = 50, width = "100%")
              )
            ),
            tags$span(
              class = "small text-muted ms-auto",
              icon("hand-pointer", class = "me-1"),
              "Select a row in the Ranking Table below or switch to Violin & Co-Expression View to inspect any gene-lipid pair."
            )
          ),
          shinyjqui::jqui_resizable(
            div(
              style = "background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px;",
              plotOutput(ns("unfilteredPathwayHeatmapPlot"), width = "100%", height = paste0(h_px, "px"))
            ),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("pc_unfiltered_stat_note"))
        )
      )
    })

    # Sub-Tab 2 Container: Filtered Pathway Heatmap
    output$filtered_pathway_container <- renderUI({
      h_px <- as.numeric(rv_pc_plot_height() %||% 750)
      r_cur <- as.numeric(input$r_filter %||% 0.25)
      p_cur <- as.numeric(input$p_filter %||% 0.05)
      bslib::card(
        fill = FALSE,
        class = "mb-3 border-0 bg-light-subtle shadow-xs",
        bslib::card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$strong("Filtered Pathway Correlation Heatmap (High-Confidence Modules)", style = "font-size: 1.0rem; color: #1e293b;"),
            bslib::popover(
              tags$button(
                type = "button",
                class = "btn btn-sm btn-outline-info py-0 px-2",
                icon("circle-info"), " Plot Info"
              ),
              title = "Filtered Pathway Correlation Heatmap",
              tags$p(
                class = "small mb-2",
                "Subsets the pathway correlation matrix to lipid features and enzyme transcripts harboring at least one correlation meeting both the minimum |R| threshold and P-value cutoff."
              ),
              tags$ul(
                class = "small ps-3 mb-0",
                tags$li(tags$strong("Dynamic Pruning:"), " Adjust Min |R| and P-Value Cutoff in the ribbon below to isolate high-confidence co-regulated modules."),
                tags$li(tags$strong("Fallback Protection:"), " If no pair meets strict cutoffs, the top correlated features and enzymes are retained automatically.")
              ),
              placement = "bottom"
            )
          ),
          div(
            class = "d-flex align-items-center flex-wrap gap-1",
            downloadButton(ns("downloadFilteredHeatmapCSV"), "Filtered Matrix (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadFilteredHeatmapPDF"), "Filtered Heatmap (PDF)", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        bslib::card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 6px 14px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "Min |R|:"),
              div(
                style = "width: 140px;",
                sliderInput(ns("r_filter_inline"), label = NULL, min = 0.0, max = 0.95, value = r_cur, step = 0.05, width = "100%")
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px;",
              tags$span(class = "small fw-semibold text-secondary", "P-Val Cutoff:"),
              div(
                style = "width: 95px;",
                numericInput(ns("p_filter_inline"), label = NULL, value = p_cur, min = 0.0001, max = 1.0, step = 0.01, width = "100%")
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Plot Height (px):"),
              div(
                style = "width: 170px;",
                sliderInput(ns("plot_height_pc_filt"), label = NULL, min = 450, max = 2000, value = h_px, step = 50, width = "100%")
              )
            )
          ),
          shinyjqui::jqui_resizable(
            div(
              style = "background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px;",
              plotOutput(ns("filteredPathwayHeatmapPlot"), width = "100%", height = paste0(h_px, "px"))
            ),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("pc_filtered_stat_note"))
        )
      )
    })

    # Sub-Tab 3 Container: Two Distinct, Independently Resizable Cards (Card 1: Violin Distributions | Card 2: Linear Regression)
    output$violin_coexpr_container <- renderUI({
      h_v <- as.numeric(rv_pc_violin_height() %||% 540)
      h_s <- as.numeric(rv_pc_scatter_height() %||% 440)
      cur_v_h <- as.numeric(isolate(rv_pc_violin_height()) %||% 540)
      cur_s_h <- as.numeric(isolate(rv_pc_scatter_height()) %||% 440)
      res <- tryCatch(correlation_results(), error = function(e) NULL)
      data <- tryCatch(aligned_data(), error = function(e) NULL)

      lip_choices <- if (!is.null(res) && !is.null(res$l_matrix)) rownames(res$l_matrix) else character(0)
      names(lip_choices) <- clean_plot_label(vapply(lip_choices, to_pretty_class, character(1)))
      gene_choices <- if (!is.null(res) && !is.null(res$g_matrix)) rownames(res$g_matrix) else character(0)

      cur_lip <- clicked_cell$lipid
      if (!is.null(cur_lip)) cur_lip <- from_pretty_class(cur_lip)
      if (is.null(cur_lip) || !(cur_lip %in% lip_choices)) cur_lip <- if (length(lip_choices) > 0) lip_choices[1] else NULL
      cur_gene <- clicked_cell$gene
      if (is.null(cur_gene) || !(cur_gene %in% gene_choices)) cur_gene <- if (length(gene_choices) > 0) gene_choices[1] else NULL

      cohorts <- if (!is.null(data) && !is.null(data$meta) && "Dynamic_DE_Group" %in% names(data$meta)) {
        unique(clean_plot_label(as.character(data$meta$Dynamic_DE_Group)))
      } else {
        "Baseline"
      }
      cur_ref <- isolate(input$pc_violin_ref) %||% cohorts[1]
      if (!(cur_ref %in% cohorts)) cur_ref <- cohorts[1]

      card_violin <- bslib::card(
        fill = FALSE,
        class = "mb-3 border-0 bg-light-subtle shadow-xs",
        bslib::card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$strong("1. Coupled Cohort Violin Distributions (Lipid Feature, Enzyme Gene & Coupled Log2 Ratio)", style = "font-size: 1.0rem; color: #1e293b;"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Displays 3-panel probability density violin distributions and interquartile boxplots for the selected Lipid Feature, Metabolic Enzyme Transcript, and their Coupled Log2(Lipid / Gene) Ratio across experimental cohorts using the Structural Violin visual grammar, with pairwise Welch's t-test significance brackets (*, **, ***) relative to Ref Group."
            )
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadViolinCoexprCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadViolinCoexprPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        bslib::card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 6px 12px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;",
            div(
              style = "display: flex; align-items: center; gap: 5px;",
              tags$span(class = "small fw-semibold text-secondary", "Lipid Feature:"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Select the pathway lipid class, structural feature, or functional ratio (Panel 1) to compare across cohorts."
              ),
              div(style = "width: 185px;", selectInput(ns("inline_pc_lipid"), label = NULL, choices = lip_choices, selected = cur_lip, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 5px;",
              tags$span(class = "small fw-semibold text-secondary", "Enzyme Gene:"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Select the metabolic enzyme transcript (Panel 2) to compare alongside the selected lipid feature."
              ),
              div(style = "width: 130px;", selectInput(ns("inline_pc_gene"), label = NULL, choices = gene_choices, selected = cur_gene, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 5px;",
              tags$span(class = "small fw-semibold text-secondary", "Ref Group:"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Reference baseline cohort used for Log2 Fold Change centering and pairwise Welch's t-test significance brackets (*, **, ***)."
              ),
              div(style = "width: 145px;", selectInput(ns("pc_violin_ref"), label = NULL, choices = cohorts, selected = cur_ref, width = "100%"))
            ),
            div(
              style = "display: flex; align-items: center; gap: 5px;",
              tags$span(class = "small fw-semibold text-secondary", "Scale:"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Choose between Log2 Abundance/Expression, Log2 Fold Change relative to Ref Group (Y=0 baseline), or Linear Abundance."
              ),
              div(
                style = "width: 135px;",
                selectInput(
                  ns("pc_violin_scale_mode"),
                  label = NULL,
                  choices = c("Log2 Abundance" = "log2", "Log2 Fold Change" = "log2fc", "Linear" = "linear"),
                  selected = isolate(input$pc_violin_scale_mode) %||% "log2",
                  width = "100%"
                )
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 5px;",
              tags$span(class = "small fw-semibold text-secondary", "Sig:"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Display pairwise Welch's t-test significance brackets as asterisks (*, **, ***), exact numeric P-values, or hide brackets."
              ),
              div(
                style = "width: 105px;",
                selectInput(
                  ns("pc_violin_sig_mode"),
                  label = NULL,
                  choices = c("Stars (*)" = "stars", "P-val" = "pval", "Hide" = "none"),
                  selected = isolate(input$pc_violin_sig_mode) %||% "stars",
                  width = "100%"
                )
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 4px;",
              checkboxInput(ns("pc_violin_show_baseline"), label = "Y=0 Line", value = isTRUE(isolate(input$pc_violin_show_baseline))),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Draw a horizontal dashed reference line at Y = 0."
              )
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Violin Height (px):"),
              bslib::tooltip(
                icon("circle-info", style = "color: #6c757d; cursor: pointer; font-size: 0.75rem;"),
                "Adjust the vertical canvas height (px) for the three 1:1 square violin panels."
              ),
              div(style = "width: 145px;", sliderInput(ns("plot_height_pc_violin"), label = NULL, min = 360, max = 1400, value = cur_v_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            div(
              style = "background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px;",
              plotOutput(ns("violinCoexprPlot"), width = "100%", height = paste0(h_v, "px"))
            ),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("pc_violin_stat_note"))
        )
      )

      card_scatter <- bslib::card(
        fill = FALSE,
        class = "mb-3 border-0 bg-light-subtle shadow-xs",
        bslib::card_header(
          class = "d-flex justify-content-between align-items-center flex-wrap gap-2",
          div(
            class = "d-flex align-items-center gap-2",
            tags$strong("2. Sample-Level Enzyme Gene -> Lipid Feature Linear Regression", style = "font-size: 1.0rem; color: #1e293b;"),
            bslib::tooltip(
              icon("circle-info", style = "color: #6c757d; cursor: pointer;"),
              "Evaluates sample-level co-expression between the selected Enzyme Transcript (X-axis) and Lipid Feature (Y-axis) across aligned samples, overlaid with an ordinary least-squares (OLS) linear regression line, correlation coefficient R, and two-tailed P-value."
            ),
            uiOutput(ns("relationship_info_ui"), style = "display: inline-block; margin-left: 4px;")
          ),
          div(
            class = "d-flex align-items-center gap-1",
            downloadButton(ns("downloadScatterCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
            downloadButton(ns("downloadScatterPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
          )
        ),
        bslib::card_body(
          div(
            class = "slate-density-ribbon mb-2",
            style = "display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 6px 12px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px;",
            tags$span(
              class = "small text-secondary",
              icon("chart-line", class = "text-primary me-1"),
              "Interactive sample regression with hover tooltips and OLS regression line."
            ),
            div(
              style = "display: flex; align-items: center; gap: 6px; margin-left: auto;",
              tags$span(class = "small fw-semibold text-secondary", "Regression Height (px):"),
              div(style = "width: 155px;", sliderInput(ns("plot_height_pc_scatter"), label = NULL, min = 300, max = 1400, value = cur_s_h, step = 20, width = "100%"))
            )
          ),
          shinyjqui::jqui_resizable(
            div(
              style = "background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px;",
              plotlyOutput(ns("corrScatterPlot"), width = "100%", height = paste0(h_s, "px"))
            ),
            options = list(handles = "s, se")
          ),
          uiOutput(ns("pc_scatter_stat_note"))
        )
      )

      tagList(card_violin, card_scatter)
    })

    output$pc_unfiltered_stat_note <- renderUI({
      res <- tryCatch(correlation_results(), error = function(e) NULL)
      meth <- toupper(input$corr_method %||% "spearman")
      lvl <- if (identical(input$corr_type, "cohort")) "cohort-mean" else "aligned sample"
      n_r <- if (!is.null(res) && !is.null(res$r_matrix)) nrow(res$r_matrix) else 0L
      n_c <- if (!is.null(res) && !is.null(res$r_matrix)) ncol(res$r_matrix) else 0L
      n_s <- if (!is.null(res) && !is.null(res$l_matrix)) ncol(res$l_matrix) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Pairwise %s correlation coefficients are computed across N = %d %s observations for %d lipid features (rows, annotated on the right by biochemical class) x %d pathway enzyme genes (columns, annotated at the top by catalytic family). Cell asterisks indicate two-tailed Student's t-distribution significance (* P < 0.05, ** P < 0.01, *** P < 0.001).",
          meth, as.integer(n_s), lvl, as.integer(n_r), as.integer(n_c)
        )
      )
    })

    output$pc_filtered_stat_note <- renderUI({
      meth <- toupper(input$corr_method %||% "spearman")
      r_cut <- as.numeric(input$r_filter %||% 0.25)
      p_cut <- as.numeric(input$p_filter %||% 0.05)
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Filtered %s correlation matrix retains only lipid features and metabolic enzyme genes harboring at least one correlation meeting |R| >= %.2f and two-tailed P <= %.4g (with automatic fallback to top-ranked features if no pair meets strict thresholds).",
          meth, r_cut, p_cut
        )
      )
    })

    output$pc_violin_stat_note <- renderUI({
      long_v <- tryCatch(pc_violin_long_df(), error = function(e) NULL)
      base_ref <- if (!is.null(long_v) && nrow(long_v) > 0) (long_v$Baseline_Reference[1] %||% "Baseline") else "Baseline"
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Three-panel probability density violins, interquartile boxplots, and sample points compare the selected Lipid Feature (Panel 1), Enzyme Gene transcript (Panel 2), and Coupled Log2(Lipid / Gene) Ratio (Panel 3) across experimental cohorts. Pairwise significance brackets are evaluated via two-sided Welch's t-test against '%s' (* P < 0.05, ** P < 0.01, *** P < 0.001).",
          clean_plot_label(base_ref)
        )
      )
    })

    output$pc_scatter_stat_note <- renderUI({
      meth <- toupper(input$corr_method %||% "spearman")
      sel_l <- clean_plot_label(to_pretty_class(clicked_cell$lipid %||% "Selected Lipid"))
      sel_g <- clean_plot_label(clicked_cell$gene %||% "Selected Gene")
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Sample-level co-expression scatter plot between %s transcript expression (X-axis) and %s abundance (Y-axis), overlaid with an Ordinary Least-Squares (OLS) linear regression line and two-tailed %s correlation significance test.",
          sel_g, sel_l, meth
        )
      )
    })

    output$unfilteredPathwayHeatmapPlot <- renderPlot({
      target_dev <- grDevices::dev.cur()
      invisible(input$unfilteredPathwayHeatmapPlot_size)
      ht_obj <- build_pathway_heatmap_obj(filtered = FALSE)
      validate(need(!is.null(ht_obj) && !is.null(ht_obj$ht), "No overlapping pathway gene or lipid class data found for the current selection."))
      if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
        grDevices::dev.set(target_dev)
      }
      grid::grid.newpage()
      grid::grid.draw(ht_obj$ht$gtable)
    }, res = 96)

    output$filteredPathwayHeatmapPlot <- renderPlot({
      target_dev <- grDevices::dev.cur()
      invisible(input$filteredPathwayHeatmapPlot_size)
      ht_obj <- build_pathway_heatmap_obj(filtered = TRUE)
      validate(need(!is.null(ht_obj) && !is.null(ht_obj$ht), "No pathway correlations available for the current selection."))
      if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
        grDevices::dev.set(target_dev)
      }
      grid::grid.newpage()
      grid::grid.draw(ht_obj$ht$gtable)
    }, res = 96)

    pc_violin_long_df <- reactive({
      res <- correlation_results()
      data <- aligned_data()
      req(res, data)

      sel_lipid <- clicked_cell$lipid
      sel_gene <- clicked_cell$gene
      if (!is.null(sel_lipid)) sel_lipid <- from_pretty_class(sel_lipid)
      if (is.null(sel_lipid) || !(sel_lipid %in% rownames(res$l_matrix))) sel_lipid <- rownames(res$l_matrix)[1]
      if (is.null(sel_gene) || !(sel_gene %in% rownames(res$g_matrix))) sel_gene <- rownames(res$g_matrix)[1]

      samps <- intersect(colnames(res$l_matrix), data$meta$FullName)
      if (length(samps) < 3) samps <- colnames(res$l_matrix)

      l_raw <- as.numeric(res$l_matrix[sel_lipid, samps])
      g_raw <- as.numeric(res$g_matrix[sel_gene, samps])
      l_log2 <- if (max(l_raw, na.rm = TRUE) > 50 && all(l_raw >= 0, na.rm = TRUE)) log2(l_raw + 1) else l_raw
      g_log2 <- if (max(g_raw, na.rm = TRUE) > 50 && all(g_raw >= 0, na.rm = TRUE)) log2(g_raw + 1) else g_raw
      rat_log2 <- l_log2 - g_log2

      grp_raw <- if (length(intersect(samps, data$meta$FullName)) == length(samps)) {
        as.character(data$meta$Dynamic_DE_Group[match(samps, data$meta$FullName)])
      } else {
        as.character(samps)
      }
      grp_clean <- clean_plot_label(grp_raw)
      grp_lvls <- unique(grp_clean)

      base_ref <- input$pc_violin_ref %||% grp_lvls[1]
      if (!(base_ref %in% grp_lvls)) base_ref <- grp_lvls[1]

      scale_mode <- input$pc_violin_scale_mode %||% "log2"
      ref_idx <- which(grp_clean == base_ref)
      if (length(ref_idx) == 0) ref_idx <- seq_along(grp_clean)

      if (identical(scale_mode, "log2fc")) {
        l_val <- l_log2 - mean(l_log2[ref_idx], na.rm = TRUE)
        g_val <- g_log2 - mean(g_log2[ref_idx], na.rm = TRUE)
        rat_val <- rat_log2 - mean(rat_log2[ref_idx], na.rm = TRUE)
      } else if (identical(scale_mode, "linear")) {
        l_val <- 2^l_log2
        g_val <- 2^g_log2
        rat_val <- 2^rat_log2
      } else {
        l_val <- l_log2
        g_val <- g_log2
        rat_val <- rat_log2
      }

      lip_lbl <- paste0("Lipid: ", clean_plot_label(to_pretty_class(sel_lipid)))
      gen_lbl <- paste0("Enzyme Gene: ", clean_plot_label(sel_gene))
      rat_lbl <- paste0("Coupled Ratio: ", clean_plot_label(to_pretty_class(sel_lipid)), " / ", clean_plot_label(sel_gene))

      long_v <- rbind(
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = lip_lbl, Plot_Value = l_val, stringsAsFactors = FALSE),
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = gen_lbl, Plot_Value = g_val, stringsAsFactors = FALSE),
        data.frame(Sample_ID = clean_plot_label(samps), GroupingVal = grp_clean, Feature = rat_lbl, Plot_Value = rat_val, stringsAsFactors = FALSE)
      )
      long_v <- long_v[is.finite(long_v$Plot_Value), , drop = FALSE]
      long_v$Feature <- factor(long_v$Feature, levels = c(lip_lbl, gen_lbl, rat_lbl))
      long_v$X_Grp <- factor(long_v$GroupingVal, levels = grp_lvls)
      long_v$GroupingVal <- long_v$X_Grp
      long_v$Significance <- "ns"
      long_v$P_Value <- NA_real_
      long_v$Baseline_Reference <- base_ref
      long_v$Scale_Mode <- scale_mode
      sig_mode <- input$pc_violin_sig_mode %||% "stars"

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
      long_v
    })

    build_pc_violin_ggplot <- reactive({
      long_v <- pc_violin_long_df()
      base_ref <- long_v$Baseline_Reference[1] %||% levels(long_v$GroupingVal)[1]
      sig_mode <- input$pc_violin_sig_mode %||% "stars"
      scale_mode <- long_v$Scale_Mode[1] %||% "log2"

      cmap <- if (exists("resolve_global_violin_colors", mode = "function")) {
        resolve_global_violin_colors(levels(long_v$GroupingVal), shared_data = shared_data, palette_name = "Set1")
      } else {
        initialize_color_map(levels(long_v$GroupingVal), palette_name = "Set1")
      }

      y_labs <- if (identical(scale_mode, "log2fc")) {
        c("Log2FC (Lipid vs Ref)", "Log2FC (Gene vs Ref)", "Log2FC (Ratio vs Ref)")
      } else if (identical(scale_mode, "linear")) {
        c("Linear Lipid Abundance", "Linear Gene Expression", "Linear (Lipid / Gene) Ratio")
      } else {
        c("Log2 Lipid Abundance", "Log2 Gene Expression", "Log2(Lipid / Gene) Ratio")
      }

      show_base <- isTRUE(input$pc_violin_show_baseline) || identical(scale_mode, "log2fc")

      if (exists("plot_logratio_violin", mode = "function")) {
        p_out <- tryCatch(
          plot_logratio_violin(
            df = long_v,
            target_features = levels(long_v$Feature),
            baseline_groups = base_ref,
            color_mapping = cmap,
            y_label = y_labs,
            show_baseline = show_base,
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
        labs(x = NULL, y = y_labs[1])
    })

    output$violinCoexprPlot <- renderPlot({
      target_dev <- grDevices::dev.cur()
      invisible(input$violinCoexprPlot_size)
      p_v <- build_pc_violin_ggplot()
      req(p_v)
      if (target_dev > 1L && target_dev %in% grDevices::dev.list() && grDevices::dev.cur() != target_dev) {
        grDevices::dev.set(target_dev)
      }
      print(p_v)
    }, res = 96)
    
    # Co-expression Scatter Plot calculation
    scatterPlotObject <- reactive({
      res <- correlation_results()
      data <- aligned_data()
      req(res, data)
      
      sel_lipid <- clicked_cell$lipid
      sel_gene <- clicked_cell$gene
      
      if (!is.null(sel_lipid)) {
        sel_lipid <- from_pretty_class(sel_lipid)
      }
      
      if (is.null(sel_lipid) || is.null(sel_gene) || !sel_lipid %in% rownames(res$l_matrix) || !sel_gene %in% rownames(res$g_matrix)) {
        # Fallback to first available pair
        sel_lipid <- rownames(res$l_matrix)[1]
        sel_gene <- rownames(res$g_matrix)[1]
      }
      
      sel_lipid_pretty <- clean_plot_label(to_pretty_class(sel_lipid))
      sel_gene_clean <- clean_plot_label(sel_gene)
      
      l_vec <- res$l_matrix[sel_lipid, ]
      g_vec <- res$g_matrix[sel_gene, ]
      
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
    
    # Co-expression Scatter Plot
    output$corrScatterPlot <- renderPlotly({
      scatterPlotObject()
    })
    
    # Modal Scatter Plot
    output$modalScatterPlot <- renderPlotly({
      scatterPlotObject()
    })
    
    # Modal Launcher
    observeEvent(input$showScatterPlotModalBtn, {
      showModal(modalDialog(
        title = "Correlation Scatter Plot Detail",
        size = "xl",
        easyClose = TRUE,
        plotlyOutput(ns("modalScatterPlot"), height = "500px"),
        hr(),
        uiOutput(ns("relationship_info_modal_ui")),
        footer = modalButton("Close")
      ))
    })
    
    # Relationship explanation info UI (Dynamic hover-over popover for main header)
    output$relationship_info_ui <- renderUI({
      res <- correlation_results()
      req(res)
      
      sel_lipid <- clicked_cell$lipid
      sel_gene <- clicked_cell$gene
      
      if (!is.null(sel_lipid)) {
        sel_lipid <- from_pretty_class(sel_lipid)
      }
      
      if (is.null(sel_lipid) || is.null(sel_gene) || !sel_lipid %in% rownames(res$l_matrix) || !sel_gene %in% rownames(res$g_matrix)) {
        sel_lipid <- rownames(res$l_matrix)[1]
        sel_gene <- rownames(res$g_matrix)[1]
      }
      
      category <- input$corr_category %||% "pathway"
      info <- get_lipid_gene_link_description(sel_gene, sel_lipid, category)
      
      bslib::tooltip(
        tags$span(class = "badge bg-info-subtle text-info-emphasis border border-info-subtle", icon("dna", class = "me-1"), "Mechanism Info"),
        info$Mechanism_Summary
      )
    })
    
    # Relationship explanation info for modal popup (static direct block)
    output$relationship_info_modal_ui <- renderUI({
      res <- correlation_results()
      req(res)
      
      sel_lipid <- clicked_cell$lipid
      sel_gene <- clicked_cell$gene
      
      if (!is.null(sel_lipid)) {
        sel_lipid <- from_pretty_class(sel_lipid)
      }
      
      if (is.null(sel_lipid) || is.null(sel_gene) || !sel_lipid %in% rownames(res$l_matrix) || !sel_gene %in% rownames(res$g_matrix)) {
        sel_lipid <- rownames(res$l_matrix)[1]
        sel_gene <- rownames(res$g_matrix)[1]
      }
      
      category <- input$corr_category %||% "pathway"
      info <- get_lipid_gene_link_description(sel_gene, sel_lipid, category)
      
      tags$div(
        class = "alert alert-info mt-2 mb-0 py-2 px-3",
        style = "font-size: 0.90em; border-left: 4px solid #0dcaf0; background-color: #f8f9fa; border-color: #dee2e6; color: #212529;",
        info$Mechanism_Summary
      )
    })
    
    # Rankings Table Rendering
    output$corrRankingTable <- DT::renderDataTable({
      if (!isolate(tab_mounted())) tab_mounted(TRUE)
      res <- correlation_results()
      req(res)
      
      r_matrix <- res$r_matrix
      p_matrix <- res$p_matrix
      category <- input$corr_category %||% "pathway"
      
      df_rows <- list()
      for (l in rownames(r_matrix)) {
        for (g in colnames(r_matrix)) {
          r_val <- r_matrix[l, g]
          p_val <- p_matrix[l, g]
          if (!is.na(r_val)) {
            df_rows[[length(df_rows) + 1]] <- data.frame(
              Category = category,
              Lipid_Or_Ratio = clean_plot_label(to_pretty_class(l)),
              Raw_Lipid = l,
              Gene_Symbol = g,
              Correlation_R = r_val,
              P_Value = p_val,
              stringsAsFactors = FALSE
            )
          }
        }
      }
      
      ranking_df <- do.call(rbind, df_rows)
      if (is.null(ranking_df) || nrow(ranking_df) == 0) return(NULL)
      
      ranking_df <- ranking_df %>% 
        dplyr::filter(abs(Correlation_R) >= (input$r_filter %||% 0)) %>%
        dplyr::arrange(desc(abs(Correlation_R))) %>%
        dplyr::select(Category, Lipid_Or_Ratio, Gene_Symbol, Correlation_R, P_Value)
      
      DT::datatable(
        ranking_df,
        options = list(pageLength = 10, order = list(3, 'desc'), scrollX = TRUE),
        rownames = FALSE,
        selection = 'single'
      ) %>%
        DT::formatSignif(columns = c("Correlation_R"), digits = 3) %>%
        DT::formatSignif(columns = c("P_Value"), digits = 4)
    })
    
    # Sync table row selection to scatter plot & violin clicked cell state
    observe({
      req(input$corrRankingTable_rows_selected)
      res <- correlation_results()
      req(res)
      
      r_matrix <- res$r_matrix
      df_rows <- list()
      for (l in rownames(r_matrix)) {
        for (g in colnames(r_matrix)) {
          r_val <- r_matrix[l, g]
          if (!is.na(r_val)) {
            df_rows[[length(df_rows) + 1]] <- data.frame(
              Raw_Lipid = l,
              Gene_Symbol = g,
              Correlation_R = r_val,
              stringsAsFactors = FALSE
            )
          }
        }
      }
      ranking_df <- do.call(rbind, df_rows) %>% 
        dplyr::filter(abs(Correlation_R) >= (input$r_filter %||% 0)) %>%
        dplyr::arrange(desc(abs(Correlation_R)))
      
      selected_idx <- input$corrRankingTable_rows_selected
      if (selected_idx <= nrow(ranking_df)) {
        clicked_cell$lipid <- ranking_df$Raw_Lipid[selected_idx]
        clicked_cell$gene <- ranking_df$Gene_Symbol[selected_idx]
        updateSelectInput(session, "inline_pc_lipid", selected = ranking_df$Raw_Lipid[selected_idx])
        updateSelectInput(session, "inline_pc_gene", selected = ranking_df$Gene_Symbol[selected_idx])
      }
    })
    
    observeEvent(input$show_stats_detail, {
      res <- correlation_results()
      n_pairs <- if (!is.null(res) && !is.null(res$r_matrix)) length(res$r_matrix) else 0L
      extra <- paste0(
        "   - Active Sub-Module        : Pathway Correlation Matrix (Gene vs. Lipid Class/Feature/Ratio)\n",
        "   - Feature Category         : ", (input$corr_category %||% "pathway"), "\n",
        "   - Correlation Estimator    : ", toupper(input$corr_method %||% "spearman"), " (", if (identical(input$corr_method, "pearson")) "Parametric linear r" else "Non-parametric rank-order rho", ")\n",
        "   - Correlation Unit & Scope : ", (input$corr_type %||% "sample"), " level | Scope: ", (input$corr_scope %||% "all"), "\n",
        "   - Significance Formulation : t = r * sqrt((N - 2) / (1 - r^2)), two-tailed Student's t-distribution (df = N - 2)\n",
        "   - Evaluated Matrix Cells   : ", n_pairs, " gene-lipid pairs | Filter cutoff: |R| >= ", (input$r_filter %||% 0.0), "\n"
      )
      msg <- if (exists("build_multiomics_stats_report", mode = "function")) {
        build_multiomics_stats_report(shared_data = shared_data, module_title = "Pathway Correlation", extra_section = extra)
      } else {
        extra
      }
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(msg)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Pathway Correlation")
    })
    
    # Download Handlers for Pathway Correlation Heatmap, Filtered Heatmap, Violins, Scatter & Ranking Table
    output$downloadHeatmapCSV <- downloadHandler(
      filename = function() sprintf("Pathway_Correlation_Matrix_%s_%s.csv", input$corr_category %||% "pathway", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        res <- correlation_results()
        req(res)
        r_df <- as.data.frame(res$r_matrix, check.names = FALSE)
        r_df <- cbind(Lipid_Feature = rownames(res$r_matrix), r_df)
        write_spreadsheet_csv(r_df, file, row.names = FALSE)
      }
    )

    output$downloadFilteredHeatmapCSV <- downloadHandler(
      filename = function() sprintf("Pathway_Correlation_Filtered_Matrix_%s_%s.csv", input$corr_category %||% "pathway", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        ht_obj <- build_pathway_heatmap_obj(filtered = TRUE)
        req(ht_obj)
        r_df <- as.data.frame(ht_obj$data, check.names = FALSE)
        r_df <- cbind(Lipid_Feature = rownames(ht_obj$data), r_df)
        write_spreadsheet_csv(r_df, file, row.names = FALSE)
      }
    )
    
    output$downloadHeatmapPDF <- downloadHandler(
      filename = function() sprintf("Pathway_Correlation_Heatmap_Unfiltered_%s_%s.pdf", input$corr_category %||% "pathway", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        ht_obj <- build_pathway_heatmap_obj(filtered = FALSE)
        req(ht_obj, ht_obj$ht)
        grDevices::pdf(file, width = 13.5, height = 8.5, useDingbats = FALSE)
        on.exit(grDevices::dev.off(), add = TRUE)
        grid::grid.newpage()
        grid::grid.draw(ht_obj$ht$gtable)
      }
    )

    output$downloadFilteredHeatmapPDF <- downloadHandler(
      filename = function() sprintf("Pathway_Correlation_Heatmap_Filtered_%s_%s.pdf", input$corr_category %||% "pathway", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        ht_obj <- build_pathway_heatmap_obj(filtered = TRUE)
        req(ht_obj, ht_obj$ht)
        grDevices::pdf(file, width = 13.5, height = 8.5, useDingbats = FALSE)
        on.exit(grDevices::dev.off(), add = TRUE)
        grid::grid.newpage()
        grid::grid.draw(ht_obj$ht$gtable)
      }
    )

    output$downloadViolinCoexprCSV <- downloadHandler(
      filename = function() sprintf("Pathway_Violin_Distribution_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df_v <- pc_violin_long_df()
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

    output$downloadViolinCoexprPDF <- downloadHandler(
      filename = function() sprintf("Pathway_Violin_Distribution_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        p_v <- build_pc_violin_ggplot()
        req(p_v)
        ggsave(file, plot = p_v, width = 12, height = 5.5, device = "pdf")
      }
    )
    
    output$downloadScatterCSV <- downloadHandler(
      filename = function() {
        g <- clicked_cell$gene %||% "Gene"
        l <- gsub("[^A-Za-z0-9_]", "_", clicked_cell$lipid %||% "Lipid")
        sprintf("Pathway_Scatter_%s_vs_%s_%s.csv", g, l, format(Sys.Date(), "%Y%m%d"))
      },
      content = function(file) {
        res <- correlation_results()
        data <- aligned_data()
        req(res, data)
        sel_lipid <- from_pretty_class(clicked_cell$lipid %||% rownames(res$l_matrix)[1])
        sel_gene <- clicked_cell$gene %||% rownames(res$g_matrix)[1]
        if (!sel_lipid %in% rownames(res$l_matrix)) sel_lipid <- rownames(res$l_matrix)[1]
        if (!sel_gene %in% rownames(res$g_matrix)) sel_gene <- rownames(res$g_matrix)[1]
        l_vec <- res$l_matrix[sel_lipid, ]
        g_vec <- res$g_matrix[sel_gene, ]
        group_info <- if (input$corr_type == "cohort") names(l_vec) else data$meta$Dynamic_DE_Group[match(names(l_vec), data$meta$FullName)]
        out_df <- data.frame(Sample = names(l_vec), Group = group_info, Gene_Symbol = sel_gene, Gene_Expression = as.numeric(g_vec), Lipid_Feature = sel_lipid, Lipid_Value = as.numeric(l_vec), stringsAsFactors = FALSE)
        write_spreadsheet_csv(out_df, file, row.names = FALSE)
      }
    )
    
    output$downloadScatterPDF <- downloadHandler(
      filename = function() {
        g <- clicked_cell$gene %||% "Gene"
        l <- gsub("[^A-Za-z0-9_]", "_", clicked_cell$lipid %||% "Lipid")
        sprintf("Pathway_Scatter_%s_vs_%s_%s.pdf", g, l, format(Sys.Date(), "%Y%m%d"))
      },
      content = function(file) {
        res <- correlation_results()
        data <- aligned_data()
        req(res, data)
        sel_lipid <- from_pretty_class(clicked_cell$lipid %||% rownames(res$l_matrix)[1])
        sel_gene <- clicked_cell$gene %||% rownames(res$g_matrix)[1]
        if (!sel_lipid %in% rownames(res$l_matrix)) sel_lipid <- rownames(res$l_matrix)[1]
        if (!sel_gene %in% rownames(res$g_matrix)) sel_gene <- rownames(res$g_matrix)[1]
        l_vec <- res$l_matrix[sel_lipid, ]
        g_vec <- res$g_matrix[sel_gene, ]
        group_info <- if (input$corr_type == "cohort") clean_plot_label(names(l_vec)) else clean_plot_label(data$meta$Dynamic_DE_Group[match(names(l_vec), data$meta$FullName)])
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
    
    output$downloadRankingCSV <- downloadHandler(
      filename = function() sprintf("Pathway_Correlation_Ranking_%s_%s.csv", input$corr_category %||% "pathway", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        res <- correlation_results()
        req(res)
        r_mat <- res$r_matrix
        p_mat <- res$p_matrix
        category <- input$corr_category %||% "pathway"
        df_rows <- list()
        for (l in rownames(r_mat)) {
          for (g in colnames(r_mat)) {
            if (!is.na(r_mat[l, g])) {
              df_rows[[length(df_rows) + 1]] <- data.frame(
                Category = category,
                Lipid_Or_Ratio = to_pretty_class(l),
                Gene_Symbol = g,
                Correlation_R = r_mat[l, g],
                P_Value = p_mat[l, g],
                stringsAsFactors = FALSE
              )
            }
          }
        }
        ranking_df <- do.call(rbind, df_rows)
        if (!is.null(ranking_df) && nrow(ranking_df) > 0) {
          ranking_df <- ranking_df %>% dplyr::filter(abs(Correlation_R) >= (input$r_filter %||% 0)) %>% dplyr::arrange(desc(abs(Correlation_R)))
        }
        write_spreadsheet_csv(ranking_df, file, row.names = FALSE)
      }
    )
    
  })
}

  assign("PC_REVERSE_CLASS_MAP", PC_REVERSE_CLASS_MAP, envir = .GlobalEnv)
  assign("pathway_correlation_ui", pathway_correlation_ui, envir = .GlobalEnv)
  assign("pathway_correlation_server", pathway_correlation_server, envir = .GlobalEnv)
})
