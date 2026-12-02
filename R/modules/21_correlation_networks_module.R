# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/21_correlation_networks_module.R
# Correlation Networks Module: Displays a network representing co-expression correlation pairs between lipid classes and enzyme genes.

library(shiny)
library(bslib)
library(plotly)
library(ggplot2)
library(dplyr)
library(DT)
library(igraph)

correlation_networks_ui <- function(id) {
  ns <- NS(id)
  
  layout_sidebar(
    fillable = FALSE,
    sidebar = sidebar(
      width = 330,
      title = "Correlation Networks Settings",
      accordion(
        open = c("1. Network Topology & Filtering"),
        multiple = TRUE,
        accordion_panel(
          "1. Network Topology & Filtering",
          icon = icon("circle-nodes"),
          sliderInput(
            ns("network_threshold"),
            tagList(
              "Correlation Threshold (|r|):",
              bslib::tooltip(
                icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Minimum absolute correlation magnitude (|r| or |rho|) required to draw a co-expression edge between a lipid class node and a metabolic enzyme gene node."
              )
            ),
            0.50, 0.95, 0.75, 0.05
          ),
          selectInput(
            ns("network_corr_method"),
            tagList(
              "Correlation Method:",
              bslib::tooltip(
                icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Pearson (r) computes linear co-variation across paired samples; Spearman (rho) computes rank-order correlation."
              )
            ),
            choices = c("Pearson (Linear)" = "pearson", "Spearman (Rank)" = "spearman"),
            selected = "pearson"
          ),
          sliderInput(
            ns("max_network_nodes"),
            tagList(
              "Max Display Edges:",
              bslib::tooltip(
                icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
                "Caps the maximum number of top-ranked bipartite edges rendered in the Fruchterman-Reingold force-directed layout to preserve visual legibility."
              )
            ),
            20, 150, 50, 5
          ),
          uiOutput(ns("cell_type_selector_ui")),
          helpText(class = "small text-muted mb-0", "Constructs a bipartite co-expression graph linking quantified lipid classes (blue nodes) and curated pathway enzyme genes (orange nodes).")
        )
      ),
      actionButton(ns("show_stats_detail"), "Show Statistic Detail", icon = icon("clipboard-list"), class = "btn-info btn-show-stats w-100 mt-3")
    ),
    div(
      class = "p-2",
      render_tab_intro_card(
        title = "Correlation Networks: Bipartite Lipid-Enzyme Graph",
        subtitle = "Force-directed bipartite network linking lipid classes and pathway enzyme genes whose cross-sample abundances co-vary above the chosen |r| threshold.",
        bullets = list(
          tags$li(tags$strong("Bipartite Node Encoding:"), "Blue nodes represent summed lipid classes/subclasses; orange nodes represent curated lipid-metabolic enzyme genes."),
          tags$li(tags$strong("Edge Polarity & Weight:"), "Red edges indicate positive co-expression (r >= threshold); blue edges indicate inverse co-expression (r <= -threshold), with line thickness proportional to |r|."),
          tags$li(tags$strong("Fruchterman-Reingold Layout:"), "Automatically clusters tightly co-regulated lipid-enzyme modules into spatial neighborhoods alongside a downloadable edge table below.")
        ),
        collapse_id = ns("intro_correlation_networks")
      )
    ),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
        div(
          class = "d-flex align-items-center gap-2",
          tags$strong("1. Metabolic Regulation Bipartite Correlation Network"),
          bslib::popover(
            tags$button(
              type = "button",
              class = "btn btn-sm btn-outline-info py-0 px-2",
              icon("circle-info"), " Plot Info"
            ),
            title = "Bipartite Lipid-Enzyme Correlation Network",
            tags$p(
              class = "small mb-2",
              "Force-directed Fruchterman-Reingold bipartite graph connecting summed lipid classes (blue nodes) and curated pathway enzyme genes (orange nodes) whose cross-sample abundances co-vary above the active |r| threshold."
            ),
            tags$ul(
              class = "small ps-3 mb-0",
              tags$li(tags$strong("Red Edges:"), " Positive co-expression (r >= threshold)."),
              tags$li(tags$strong("Blue Edges:"), " Inverse co-expression (r <= -threshold), with line thickness proportional to |r|.")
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
              style = "width: 150px; margin-bottom: -12px;",
              sliderInput(ns("plot_height_net"), label = NULL, min = 450, max = 1600, value = 680, step = 50, width = "150px")
            )
          ),
          downloadButton(ns("downloadNetworkCSV"), "CSV", class = "btn-sm btn-outline-secondary py-0", icon = icon("file-csv")),
          downloadButton(ns("downloadNetworkPDF"), "PDF", class = "btn-sm btn-outline-primary py-0", icon = icon("file-pdf"))
        )
      ),
      card_body(
        class = "p-3",
        uiOutput(ns("netPlotContainerUI")),
        uiOutput(ns("networkCaptionUI"))
      )
    ),
    card(
      fill = FALSE,
      class = "shadow-sm mb-3",
      card_header(
        class = "d-flex justify-content-between align-items-center flex-wrap gap-2 fw-bold py-2",
        span(
          "2. Co-expression Network Connections",
          bslib::tooltip(
            icon("circle-info", style = "margin-left: 6px; color: #6c757d; cursor: pointer;"),
            "Tabular edge list of all displayed lipid class (Source) to enzyme gene (Target) connections ranked by descending absolute correlation coefficient."
          )
        ),
        downloadButton(ns("downloadTableCSV"), "Export Edges (CSV)", class = "btn-sm btn-outline-secondary py-0", icon = icon("table"))
      ),
      card_body(
        DT::dataTableOutput(ns("networkTable"))
      )
    )
  )
}

correlation_networks_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Cell type selector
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
        ns("cell_type_filter_net"),
        tagList(
          "Filter Cell Type / Cluster:",
          bslib::tooltip(
            icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"),
            "Filters transcriptomics annotations to a specific cell cluster when cluster-stratified DE tables are loaded."
          )
        ),
        choices = c("All", cell_types), selected = "All"
      )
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
    
    # Aligned class-level data (pre-summed lipid subclasses)
    aligned_class_data <- reactive({
      data <- aligned_data_global()
      req(data)
      
      df_joined <- data$df_abund %>% 
        tibble::rownames_to_column("Lipid_Name") %>%
        dplyr::left_join(data$anno, by = "Lipid_Name")
      
      df_joined$PathwayClass <- map_lipid_to_pathway_class(df_joined$hyperclass, df_joined$subclass, PC_REVERSE_CLASS_MAP)
      
      df_joined_class <- df_joined %>% dplyr::filter(!is.na(PathwayClass))
      if (nrow(df_joined_class) == 0) return(NULL)
      
      df_class_abund <- df_joined_class %>%
        dplyr::group_by(PathwayClass) %>%
        dplyr::summarise(dplyr::across(dplyr::all_of(data$samples), function(x) sum(x, na.rm = TRUE)), .groups = "drop")
      
      class_mat <- as.matrix(df_class_abund %>% tibble::column_to_rownames("PathwayClass"))
      
      list(
        lipid_class_mat = class_mat,
        lipid_spec_mat = as.matrix(data$df_abund),
        gene_mat = data$gene_mat,
        samples = data$samples,
        meta = data$meta
      )
    })
    
    # Active cell type for filtering gene expression
    active_cell_type <- reactive({
      input$cell_type_filter_net %||% "All"
    })
    
    # Computed networks edge list (Fully reactive)
    network_edges <- reactive({
      data <- aligned_class_data()
      if (is.null(data)) return(NULL)
      
      method <- input$network_corr_method %||% "pearson"
      threshold <- input$network_threshold %||% 0.75
      max_nodes <- input$max_network_nodes %||% 50
      
      l_mat <- data$lipid_class_mat
      g_mat <- data$gene_mat
      
      if (is.null(l_mat) || is.null(g_mat)) return(NULL)
      
      mode <- shared_data$analysisMode() %||% "Global Lipidomics"
      pathway_genes <- c()
      pathway_list <- if (mode == "Lipid Mediators") {
        PC_PATHWAY_GENES_MAP_MEDIATORS
      } else if (mode == "Combined Atlas") {
        c(PATHWAY_GENES_MAP, PC_PATHWAY_GENES_MAP_MEDIATORS)
      } else {
        PATHWAY_GENES_MAP
      }
      for (p in names(pathway_list)) {
        pathway_genes <- union(pathway_genes, pathway_list[[p]])
      }
      matched_genes <- rownames(g_mat)[tolower(rownames(g_mat)) %in% tolower(pathway_genes)]
      if (length(matched_genes) == 0) matched_genes <- head(rownames(g_mat), 25)
      
      withProgress(message = "Bipartite Correlation Network", value = 0.30, {
        setProgress(value = 0.65, detail = sprintf("[65/100] Computing %d x %d bipartite correlations", nrow(l_mat), length(matched_genes)))
        if (exists("compute_fast_cor_and_p", mode = "function")) {
          cor_res <- compute_fast_cor_and_p(l_mat, g_mat[matched_genes, , drop = FALSE], method = method)
          r_mat <- cor_res$r
          keep_idx <- which(!is.na(r_mat) & abs(r_mat) >= threshold, arr.ind = TRUE)
          if (nrow(keep_idx) == 0) return(NULL)
          df_edges <- data.frame(
            Source = clean_plot_label(sapply(rownames(r_mat)[keep_idx[, 1]], to_pretty_class)),
            Target = clean_plot_label(colnames(r_mat)[keep_idx[, 2]]),
            Correlation = as.numeric(r_mat[keep_idx]),
            stringsAsFactors = FALSE
          ) %>% arrange(desc(abs(Correlation))) %>% head(max_nodes)
          setProgress(value = 1.0, detail = "[100/100] Network topology ready.")
          return(df_edges)
        }
        edges <- list()
        for (l in rownames(l_mat)) {
          for (g in matched_genes) {
            l_vec <- l_mat[l, ]
            g_vec <- g_mat[g, ]
            sd_l <- sd(l_vec, na.rm = TRUE)
            sd_g <- sd(g_vec, na.rm = TRUE)
            if (is.na(sd_l) || is.na(sd_g) || sd_l == 0 || sd_g == 0) next
            
            r_val <- cor(l_vec, g_vec, method = method, use = "complete.obs")
            if (abs(r_val) >= threshold) {
              edges[[length(edges) + 1]] <- data.frame(
                Source = clean_plot_label(to_pretty_class(l)),
                Target = clean_plot_label(g),
                Correlation = r_val,
                stringsAsFactors = FALSE
              )
            }
          }
        }
        
        if (length(edges) == 0) return(NULL)
        
        df_edges <- do.call(rbind, edges) %>% arrange(desc(abs(Correlation))) %>% head(max_nodes)
        setProgress(value = 1.0, detail = "[100/100] Network topology ready.")
        df_edges
      })
    })

    output$netPlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_net %||% 680))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("networkPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })
    
    # Standalone Plotly network plot builder
    buildNetworkPlot <- reactive({
      df_edges <- network_edges()
      data <- aligned_class_data()
      
      if (is.null(df_edges) || nrow(df_edges) == 0 || is.null(data)) {
        return(plot_ly() %>% layout(title = list(text = "No connections found at this threshold level. Try reducing the threshold.", font = list(size = 14))))
      }
      
      # Build igraph network and compute layouts
      set.seed(42)
      g_net <- igraph::graph_from_data_frame(df_edges, directed = FALSE)
      lay <- igraph::layout_with_fr(g_net)
      
      node_names <- V(g_net)$name
      pretty_classes <- clean_plot_label(sapply(rownames(data$lipid_class_mat), to_pretty_class))
      node_types <- ifelse(node_names %in% pretty_classes, "Lipid Class", "Enzyme Gene")
      
      p <- plot_ly()
      
      # Draw network edges
      for (i in seq_len(nrow(df_edges))) {
        node_a <- df_edges$Source[i]
        node_b <- df_edges$Target[i]
        idx_a <- which(node_names == node_a)
        idx_b <- which(node_names == node_b)
        
        edge_col <- if (df_edges$Correlation[i] > 0) "rgba(178,24,43,0.55)" else "rgba(33,102,172,0.55)"
        
        p <- p %>% add_trace(
          x = c(lay[idx_a, 1], lay[idx_b, 1]), y = c(lay[idx_a, 2], lay[idx_b, 2]),
          type = "scatter", mode = "lines",
          line = list(color = edge_col, width = abs(df_edges$Correlation[i]) * 4.0),
          showlegend = FALSE, hoverinfo = "none"
        )
      }
      
      # Draw network nodes
      p <- p %>% add_trace(
        x = lay[, 1], y = lay[, 2],
        type = "scatter", mode = "markers+text",
        marker = list(
          color = ifelse(node_types == "Lipid Class", "#4E79A7", "#F28E2B"),
          size = 20,
          line = list(color = "black", width = 1)
        ),
        text = node_names, textposition = "top center",
        hovertext = paste0("Node: ", node_names, "<br>Type: ", node_types),
        hoverinfo = "text", showlegend = FALSE
      ) %>% layout(
        title = list(text = "Metabolic Regulation Correlation Network", font = list(size = 14, face = "bold")),
        xaxis = list(showgrid = FALSE, zeroline = FALSE, visible = FALSE),
        yaxis = list(showgrid = FALSE, zeroline = FALSE, visible = FALSE),
        margin = list(t = 55)
      )
      
      p
    })
    
    # Renderers
    output$networkPlot <- renderPlotly({
      if (is.null(aligned_class_data())) {
        return(plot_ly() %>% layout(title = list(text = "Please upload multi-omics data to display regulation network.", font = list(size = 13))))
      }
      buildNetworkPlot()
    })
    
    output$networkTable <- DT::renderDataTable({
      df_edges <- network_edges()
      req(df_edges)
      
      DT::datatable(
        df_edges %>% mutate(Correlation = round(Correlation, 3)),
        colnames = c("Source Node (Lipid Class)", "Target Node (Enzyme Gene)", "Correlation Coefficient (r)"),
        options = list(pageLength = 6, dom = "ltp"),
        rownames = FALSE
      )
    })
    
    output$networkCaptionUI <- renderUI({
      threshold <- input$network_threshold %||% 0.75
      meth <- if (identical(input$network_corr_method, "spearman")) "Spearman rank correlation (rho)" else "Pearson linear correlation (r)"
      df_edges <- network_edges()
      n_edges <- if (!is.null(df_edges)) nrow(df_edges) else 0L
      n_pos <- if (!is.null(df_edges) && nrow(df_edges) > 0) sum(df_edges$Correlation > 0, na.rm = TRUE) else 0L
      n_neg <- if (!is.null(df_edges) && nrow(df_edges) > 0) sum(df_edges$Correlation < 0, na.rm = TRUE) else 0L
      
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Bipartite co-expression network (Fruchterman-Reingold force-directed layout) connects summed lipid classes (blue nodes) and curated pathway enzyme genes (orange nodes) passing |r| >= %.2f via %s (%d active edges: %d positive in red, %d negative in blue; edge stroke width proportional to |r|).",
          as.numeric(threshold), meth, as.integer(n_edges), as.integer(n_pos), as.integer(n_neg)
        )
      )
    })
    
    # Vector PDF download using ggplot2 + igraph coordinates
    output$downloadNetworkPDF <- downloadHandler(
      filename = function() paste0("Correlation_Network_", format(Sys.time(), "%Y%m%d_%H%M"), ".pdf"),
      content = function(file) {
        df_edges <- network_edges()
        data <- aligned_class_data()
        req(df_edges, nrow(df_edges) > 0, data)
        set.seed(42)
        g_net <- igraph::graph_from_data_frame(df_edges, directed = FALSE)
        lay <- igraph::layout_with_fr(g_net)
        node_names <- V(g_net)$name
        pretty_classes <- clean_plot_label(sapply(rownames(data$lipid_class_mat), to_pretty_class))
        node_df <- data.frame(
          name = node_names,
          x = lay[, 1],
          y = lay[, 2],
          NodeType = ifelse(node_names %in% pretty_classes, "Lipid Class", "Enzyme Gene"),
          stringsAsFactors = FALSE
        )
        edge_df <- df_edges
        edge_df$x1 <- node_df$x[match(edge_df$Source, node_df$name)]
        edge_df$y1 <- node_df$y[match(edge_df$Source, node_df$name)]
        edge_df$x2 <- node_df$x[match(edge_df$Target, node_df$name)]
        edge_df$y2 <- node_df$y[match(edge_df$Target, node_df$name)]
        edge_df$Polarity <- ifelse(edge_df$Correlation > 0, "Positive (r > 0)", "Negative (r < 0)")

        p_net <- ggplot() +
          geom_segment(
            data = edge_df,
            aes(x = x1, y = y1, xend = x2, yend = y2, color = Polarity, linewidth = abs(Correlation)),
            alpha = 0.65
          ) +
          geom_point(
            data = node_df,
            aes(x = x, y = y, fill = NodeType),
            shape = 21, size = 7, color = "black", stroke = 0.7
          ) +
          geom_text(
            data = node_df,
            aes(x = x, y = y, label = name),
            vjust = -1.2, size = 3.2, fontface = "bold"
          ) +
          scale_color_manual(values = c("Positive (r > 0)" = "#B2182B", "Negative (r < 0)" = "#2166AC")) +
          scale_fill_manual(values = c("Lipid Class" = "#4E79A7", "Enzyme Gene" = "#F28E2B")) +
          scale_linewidth_continuous(range = c(0.6, 2.2), guide = "none") +
          theme_void(base_size = 12) +
          theme(
            plot.title = element_text(face = "bold", size = 14, hjust = 0.5, margin = margin(b = 10)),
            legend.position = "bottom",
            plot.margin = margin(15, 15, 15, 15)
          ) +
          labs(title = "Metabolic Regulation Correlation Network", fill = "Node Class", color = "Edge Polarity")
        ggsave(file, plot = p_net, width = 11, height = 8, device = "pdf")
      }
    )
    
    # CSV Data Downloads
    output$downloadNetworkCSV <- downloadHandler(
      filename = function() paste0("Correlation_Network_Edges_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        df_edges <- network_edges()
        if (is.null(df_edges)) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(df_edges, file, row.names = FALSE)
      }
    )
    
    output$downloadTableCSV <- downloadHandler(
      filename = function() paste0("Correlation_Network_Edges_", format(Sys.time(), "%Y%m%d_%H%M"), ".csv"),
      content = function(file) {
        df_edges <- network_edges()
        if (is.null(df_edges)) {
          writeLines("No data available.", file)
          return()
        }
        write_spreadsheet_csv(df_edges, file, row.names = FALSE)
      }
    )

    observeEvent(input$show_stats_detail, {
      data <- aligned_class_data()
      df_edges <- network_edges()
      extra_lines <- c(
        sprintf("   - Active Sub-Module        : Correlation Networks (Bipartite Lipid Class - Enzyme Gene Graph)"),
        sprintf("   - Graph Layout Engine      : igraph Fruchterman-Reingold force-directed layout"),
        sprintf("   - Correlation Estimator    : %s", if ((input$network_corr_method %||% "pearson") == "pearson") "Pearson Linear (r)" else "Spearman Rank (rho)"),
        sprintf("   - Edge Pruning Threshold   : |r| >= %.2f (Max Display Edges: %d)", input$network_threshold %||% 0.75, input$max_network_nodes %||% 50),
        sprintf("   - Aligned Paired Samples   : %d", if (!is.null(data)) length(data$samples) else 0L),
        sprintf("   - Active Bipartite Edges   : %d", if (!is.null(df_edges)) nrow(df_edges) else 0L)
      )
      if (!is.null(df_edges) && nrow(df_edges) > 0) {
        extra_lines <- c(
          extra_lines,
          sprintf("   - Active Node Counts       : Lipid Class Nodes: %d | Enzyme Gene Nodes: %d",
                  length(unique(df_edges$Source)), length(unique(df_edges$Target))),
          sprintf("   - Edge Polarity Split      : Positive (r > 0): %d | Negative (r < 0): %d",
                  sum(df_edges$Correlation > 0, na.rm = TRUE),
                  sum(df_edges$Correlation < 0, na.rm = TRUE))
        )
      }
      report_txt <- if (exists("build_multiomics_stats_report", mode = "function")) {
        build_multiomics_stats_report(shared_data, module_title = "Correlation Networks", extra_lines = extra_lines)
      } else {
        paste(extra_lines, collapse = "\n")
      }
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(report_txt)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = "Correlation Networks")
    })
  })
}
