# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/98_system_debug_module.R
# RStudio Console Output (Live Stream) & Reactive Pipeline State Inspector
# Mirrors local RStudio launcher stdout/stderr, ingestion traces, UI click telemetry,
# and reactive pipeline diagnostics directly inside the web application when full
# diagnostics are enabled.

system_debug_ui <- function(id) {
  ns <- NS(id)
  tagList(
    div(
      class = "container-fluid py-3",
      navset_card_tab(
        id = ns("console_tabs"),
        title = tags$span(
          icon("terminal", class = "me-2 text-info"),
          strong("RStudio Console Output & Live Diagnostics")
        ),
        nav_panel(
          title = "1. RStudio Console Output (Live Stream)",
          icon = icon("terminal"),
          div(
            class = "p-2",
            div(
              class = "d-flex flex-wrap align-items-end justify-content-between gap-2 mb-3 p-2 rounded",
              style = "background: #f8fafc; border: 1px solid #e2e8f0;",
              div(
                style = "min-width: 240px; flex: 1;",
                selectInput(
                  ns("log_filter_mode"),
                  label = tags$span(icon("filter", class = "me-1"), "Stream Filter:"),
                  choices = c(
                    "All RStudio Console Output (stdout + stderr + traces)" = "all",
                    "Errors, Warnings & Exceptions Only" = "errors",
                    "Data Ingestion & Imputation Trace ([INGESTION TRACE])" = "ingestion",
                    "UI Clicks & File Events ([UI TRACE])" = "clicks",
                    "Heatmap & Reactive Diagnostics (DIAGNOSTIC / [PERF])" = "diagnostics"
                  ),
                  selected = "all",
                  width = "100%"
                )
              ),
              div(
                style = "min-width: 200px; flex: 1;",
                textInput(
                  ns("log_search_query"),
                  label = tags$span(icon("magnifying-glass", class = "me-1"), "Search Console:"),
                  placeholder = "e.g., useCols, Heatmap, ERROR, QRILC",
                  width = "100%"
                )
              ),
              div(
                style = "width: 140px;",
                selectInput(
                  ns("log_tail_lines"),
                  label = "Show Last:",
                  choices = c(
                    "150 lines" = "150",
                    "300 lines" = "300",
                    "600 lines" = "600",
                    "1500 lines" = "1500",
                    "All lines" = "all"
                  ),
                  selected = "300",
                  width = "100%"
                )
              ),
              div(
                class = "d-flex align-items-center gap-2 mb-3",
                actionButton(
                  ns("btn_refresh_log"),
                  label = tags$span(icon("rotate"), " Refresh"),
                  class = "btn-outline-primary btn-sm fw-semibold"
                ),
                actionButton(
                  ns("btn_clear_log"),
                  label = tags$span(icon("trash-can"), " Clear Console"),
                  class = "btn-outline-danger btn-sm fw-semibold"
                ),
                downloadButton(
                  ns("btn_download_log"),
                  label = "Download .log",
                  class = "btn-outline-secondary btn-sm fw-semibold"
                )
              )
            ),
            uiOutput(ns("console_status_bar")),
            tags$pre(
              id = ns("rstudio_terminal_pre"),
              style = paste(
                "background: #0f172a;",
                "color: #e2e8f0;",
                "font-family: 'JetBrains Mono', 'Fira Code', 'Menlo', 'Consolas', monospace;",
                "font-size: 0.82rem;",
                "line-height: 1.45;",
                "max-height: 66vh;",
                "min-height: 420px;",
                "overflow-y: auto;",
                "padding: 14px 16px;",
                "border-radius: 8px;",
                "border: 1px solid #334155;",
                "white-space: pre-wrap;",
                "word-break: break-word;",
                "margin-bottom: 0;"
              ),
              textOutput(ns("live_console_text"), container = tags$code)
            )
          )
        ),
        nav_panel(
          title = "2. Reactive Pipeline & State Inspector",
          icon = icon("microchip"),
          div(
            class = "p-2",
            p(
              class = "text-muted mb-2",
              "Real-time inspection of active reactive values (`rawData`, `data_processed`, `selected_cols`, `lipids_to_show_by_class`, `de_contrast_info`, and `annotationData`)."
            ),
            verbatimTextOutput(ns("debug_output"))
          )
        )
      )
    )
  )
}

system_debug_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {

    diagnostics_allowed <- function() {
      exists("lipidomic_full_diagnostics", mode = "function") && isTRUE(lipidomic_full_diagnostics())
    }

    manual_refresh_trigger <- reactiveVal(0)

    observeEvent(input$btn_refresh_log, {
      manual_refresh_trigger(manual_refresh_trigger() + 1)
    })

    observeEvent(input$btn_clear_log, {
      if (!diagnostics_allowed()) return()
      tryCatch({
        log_path <- if (exists("RSTUDIO_CONSOLE_LOG_FILE")) RSTUDIO_CONSOLE_LOG_FILE else file.path("data", "rstudio_console_live.log")
        dir.create(dirname(log_path), showWarnings = FALSE, recursive = TRUE)
        writeLines(
          sprintf("[%s] [RSTUDIO CONSOLE] Console cleared by user.", format(Sys.time(), "%Y-%m-%d %H:%M:%OS3")),
          con = log_path
        )
        manual_refresh_trigger(manual_refresh_trigger() + 1)
      }, error = function(e) NULL)
    })

    raw_log_lines <- reactivePoll(
      intervalMillis = 1000,
      session = session,
      checkFunc = function() {
        if (!diagnostics_allowed()) return(paste("disabled", manual_refresh_trigger()))
        log_path <- if (exists("RSTUDIO_CONSOLE_LOG_FILE")) RSTUDIO_CONSOLE_LOG_FILE else file.path("data", "rstudio_console_live.log")
        trace_path <- if (exists("INGESTION_LOG_FILE")) INGESTION_LOG_FILE else file.path("data", "ingestion_trace.log")
        info1 <- if (file.exists(log_path)) file.info(log_path)$size else 0
        mtime1 <- if (file.exists(log_path)) as.numeric(file.info(log_path)$mtime) else 0
        info2 <- if (file.exists(trace_path)) file.info(trace_path)$size else 0
        paste(info1, mtime1, info2, manual_refresh_trigger())
      },
      valueFunc = function() {
        if (!diagnostics_allowed()) {
          return("[RStudio Console] Live file diagnostics are disabled on hosted deployments for data privacy. Run locally or set LIPIDOMIC_FULL_DIAGNOSTICS=1 to enable stream capture.")
        }
        log_path <- if (exists("RSTUDIO_CONSOLE_LOG_FILE")) RSTUDIO_CONSOLE_LOG_FILE else file.path("data", "rstudio_console_live.log")
        trace_path <- if (exists("INGESTION_LOG_FILE")) INGESTION_LOG_FILE else file.path("data", "ingestion_trace.log")
        lines <- character(0)
        if (file.exists(log_path)) {
          lines <- tryCatch(readLines(log_path, warn = FALSE), error = function(e) character(0))
        }
        if (length(lines) <= 2 && file.exists(trace_path)) {
          trace_lines <- tryCatch(readLines(trace_path, warn = FALSE), error = function(e) character(0))
          lines <- c(lines, trace_lines)
        }
        lines
      }
    )

    filtered_log_lines <- reactive({
      lines <- raw_log_lines()
      if (length(lines) == 0) {
        return("[RStudio Console] Waiting for console stream output")
      }

      mode <- input$log_filter_mode %||% "all"
      if (mode == "errors") {
        keep <- grepl("ERROR|WARN|Warning|Exception|Failed|failed|Trace|BLOCKED", lines, ignore.case = FALSE)
        lines <- lines[keep]
      } else if (mode == "ingestion") {
        keep <- grepl("INGESTION TRACE|LOADER|IMPUTATION|PROCESS_DATA|COMPUTE_IMPUTED|RAW_DATA|PRESET", lines, ignore.case = TRUE)
        lines <- lines[keep]
      } else if (mode == "clicks") {
        keep <- grepl("\\[RSTUDIO |\\[UI TRACE |welcome_preset|quick_preset|CLICK|UPLOAD|FILE_SELECTED", lines, ignore.case = TRUE)
        lines <- lines[keep]
      } else if (mode == "diagnostics") {
        keep <- grepl("DIAGNOSTIC|\\[PERF\\]|heatmap|PCA|DE |Contrast|allLipidDE", lines, ignore.case = TRUE)
        lines <- lines[keep]
      }

      q <- trimws(input$log_search_query %||% "")
      if (nzchar(q)) {
        keep_q <- tryCatch(grepl(q, lines, ignore.case = TRUE), error = function(e) grepl(q, lines, fixed = TRUE))
        lines <- lines[keep_q]
      }

      tail_opt <- input$log_tail_lines %||% "300"
      if (tail_opt != "all") {
        n_tail <- suppressWarnings(as.integer(tail_opt))
        if (!is.na(n_tail) && length(lines) > n_tail) {
          lines <- tail(lines, n_tail)
        }
      }

      if (length(lines) == 0) {
        return("[No console lines match the current filter criteria]")
      }
      lines
    })

    output$console_status_bar <- renderUI({
      all_l <- raw_log_lines()
      shown_l <- filtered_log_lines()
      n_err <- sum(grepl("ERROR|Failed|failed", all_l))
      n_warn <- sum(grepl("Warning|WARN", all_l))
      active_flag <- diagnostics_allowed()
      div(
        class = "d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2 px-2 py-1 rounded",
        style = "background: #1e293b; color: #cbd5e1; font-size: 0.78rem;",
        div(
          class = "d-flex align-items-center gap-3",
          tags$span(
            tags$span(style = sprintf("display:inline-block; width:8px; height:8px; border-radius:50%%; background:%s; margin-right:6px;", if (active_flag) "#22c55e" else "#94a3b8")),
            strong(if (active_flag) "Live RStudio Stream Active" else "Hosted Redaction Guard Active")
          ),
          tags$span(sprintf("Showing %d / %d total lines", length(shown_l), length(all_l)))
        ),
        div(
          class = "d-flex align-items-center gap-2",
          tags$span(
            class = if (n_err > 0) "badge bg-danger" else "badge bg-secondary",
            sprintf("Errors: %d", n_err)
          ),
          tags$span(
            class = if (n_warn > 0) "badge bg-warning text-dark" else "badge bg-secondary",
            sprintf("Warnings: %d", n_warn)
          ),
          tags$span(
            style = "color: #94a3b8;",
            sprintf("Updated: %s", format(Sys.time(), "%H:%M:%S"))
          )
        )
      )
    })

    output$live_console_text <- renderText({
      paste(filtered_log_lines(), collapse = "\n")
    })

    output$btn_download_log <- downloadHandler(
      filename = function() {
        sprintf("rstudio_console_output_%s.log", format(Sys.time(), "%Y%m%d_%H%M%S"))
      },
      content = function(file) {
        writeLines(raw_log_lines(), con = file)
      }
    )

    output$debug_output <- renderPrint({
      cat("--- SYSTEM DEBUG & DOMAIN VERIFICATION ---\n")
      cat("Timestamp:", as.character(Sys.time()), "\n\n")

      cat("1. Raw Data State\n")
      rd <- tryCatch(shared_data$rawData(), error = function(e) paste("ERROR:", e$message))
      if (is.character(rd)) {
        cat("rawData() Error:", rd, "\n")
      } else if (is.null(rd) || is.null(rd$data)) {
        cat("rawData() is NULL or empty.\n")
      } else {
        cat("Rows (Lipid Species):", nrow(rd$data), "\n")
        cat("Cols (Samples + ID):", ncol(rd$data), "\n")
        cat("First 5 Lipids:", paste(head(rd$data$Lipid_Name, 5), collapse = ", "), "\n")
        cat("First 5 Cols:", paste(head(names(rd$data), 5), collapse = ", "), "\n")
      }
      cat("\n")

      cat("2. Processed Matrix (Imputation) & Selected Columns\n")
      sel_cols <- tryCatch(shared_data$selected_cols(), error = function(e) paste("ERROR:", e$message))
      if (is.character(sel_cols) && length(sel_cols) == 1 && grepl("^ERROR:", sel_cols)) {
        cat("selected_cols() Error:", sel_cols, "\n")
      } else {
        cat("selected_cols() Count:", length(sel_cols), "\n")
        cat("First 5 selected_cols():", paste(head(sel_cols, 5), collapse = ", "), "\n")
      }
      dp <- tryCatch(shared_data$data_processed(), error = function(e) paste("VALIDATION/ERROR:", e$message))
      if (is.character(dp)) {
        cat("data_processed() Status:", dp, "\n")
      } else if (is.null(dp)) {
        cat("data_processed() is NULL.\n")
      } else {
        cat(sprintf("data_processed() [OK]: %d lipids x %d columns\n", nrow(dp), ncol(dp)))
      }
      cat("\n")

      cat("3. Analysis Mode & Metadata Schema\n")
      mode <- tryCatch(shared_data$analysisMode(), error = function(e) NULL) %||% "Global Lipidomics"
      cat("Active Analysis Mode:", mode, "\n")
      meta <- tryCatch(shared_data$all_metadata(), error = function(e) paste("ERROR:", e$message))
      if (is.character(meta)) {
        cat("all_metadata() Error:", meta, "\n")
      } else if (is.null(meta)) {
        cat("all_metadata() is NULL.\n")
      } else {
        cat("Metadata Rows:", nrow(meta), "\n")
        if ("Group1" %in% names(meta)) cat("Group1 Levels:", paste(unique(meta$Group1), collapse = ", "), "\n")
        if ("Group2" %in% names(meta)) cat("Group2 Levels:", paste(unique(meta$Group2), collapse = ", "), "\n")
      }
      cat("\n")

      cat("4. Class Filters & Differential Expression State\n")
      lip_class <- tryCatch(shared_data$lipids_to_show_by_class(), error = function(e) paste("ERROR:", e$message))
      if (is.character(lip_class) && length(lip_class) == 1 && grepl("^ERROR:", lip_class)) {
        cat("lipids_to_show_by_class() Error:", lip_class, "\n")
      } else {
        cat("lipids_to_show_by_class() Count:", length(lip_class), "\n")
      }
      g_filt <- tryCatch(shared_data$global_filtered_lipids(), error = function(e) paste("ERROR:", e$message))
      if (is.character(g_filt) && length(g_filt) == 1 && grepl("^ERROR:", g_filt)) {
        cat("global_filtered_lipids() Error:", g_filt, "\n")
      } else {
        cat("global_filtered_lipids() Count:", length(g_filt), "\n")
      }
      de_info <- tryCatch(shared_data$de_contrast_info(), error = function(e) paste("ERROR:", e$message))
      if (is.character(de_info)) {
        cat("de_contrast_info() Error:", de_info, "\n")
      } else if (!is.null(de_info)) {
        cat("DE Reference Groups:", paste(de_info$ref %||% de_info$ref_groups, collapse = ", "), "\n")
        cat("DE Comparison Groups:", paste(de_info$comp %||% de_info$comp_groups, collapse = ", "), "\n")
      }
      sig_lip <- tryCatch(shared_data$significant_lipids(), error = function(e) paste("ERROR:", e$message))
      if (is.character(sig_lip) && length(sig_lip) == 1 && grepl("^ERROR:", sig_lip)) {
        cat("significant_lipids() Error:", sig_lip, "\n")
      } else {
        cat("significant_lipids() Count:", length(sig_lip), "\n")
      }
      cat("\n")

      cat("5. Annotation & Domain Diagnostics\n")
      anno <- tryCatch(shared_data$annotationData(), error = function(e) paste("ERROR:", e$message))
      if (is.character(anno)) {
        cat("annotationData() Error:", anno, "\n")
      } else if (is.null(anno)) {
        cat("annotationData() is NULL.\n")
      } else {
        cat("Annotated Rows:", nrow(anno), "\n")
        cat("Hyperclasses / Biosynthetic Origins:\n")
        print(table(anno$hyperclass, useNA = "ifany"))
        cat("\nSubclasses:\n")
        subclasses <- table(anno$subclass, useNA = "ifany")
        print(subclasses)

        mediator_classes <- c(
          "Prostanoid", "Leukotriene", "Lipoxin", "Resolvin_E", "Resolvin_D",
          "Protectin", "Maresin", "HETE_Oxylipin", "HEPE_Oxylipin", "HDHA_Oxylipin",
          "PUFA_Precursor", "Oxysterol", "Sphingoid_Phosphate", "Endocannabinoid_PAF",
          "Prostaglandin", "Hydroxy fatty acid", "Resolvin D-series", "Resolvin E-series"
        )
        detected_med_classes <- intersect(names(subclasses), mediator_classes)
        n_misc <- if ("Misc" %in% names(subclasses)) subclasses[["Misc"]] else 0

        if (length(detected_med_classes) > 0) {
          cat("\n[OK] BIOACTIVE LIPID MEDIATOR ENGINE ACTIVE:\n")
          cat("  Detected Mediator Subclasses:", paste(detected_med_classes, collapse = ", "), "\n")
          if (!is.null(shared_data$mediator_ratios)) {
            med_ratios <- tryCatch(shared_data$mediator_ratios(), error = function(e) NULL)
            cat("  Computed Pro-Resolving vs Pro-Inflammatory Ratios:",
                if (!is.null(med_ratios)) nrow(med_ratios) else 0, "\n")
          }
        } else if (n_misc == nrow(anno) && nrow(anno) > 0) {
          cat("\n[WARNING] All species were classified as 'Misc'. Check lipid nomenclature or custom remapping.\n")
        } else {
          cat("\n[OK] GLOBAL STRUCTURAL LIPIDOMICS ENGINE ACTIVE (", nrow(anno) - n_misc, "/", nrow(anno), "resolved).\n")
        }
      }

      if (!is.null(shared_data$add_transcriptomic_data)) {
        cat("\n6. Bulk RNA-seq & Multi-Omics Integration State\n")
        tx_active <- tryCatch(isTRUE(shared_data$add_transcriptomic_data()), error = function(e) FALSE)
        cat("Transcriptomics Enabled:", tx_active, "\n")
        gene_de <- tryCatch(shared_data$gene_de_results(), error = function(e) NULL)
        gene_mat <- tryCatch(shared_data$gene_expression_matrix(), error = function(e) NULL)
        cat("Gene DE Results Rows:", if (!is.null(gene_de)) nrow(gene_de) else 0, "\n")
        cat("Aligned Gene Expression Matrix:",
            if (!is.null(gene_mat)) sprintf("%d genes x %d samples", nrow(gene_mat), ncol(gene_mat)) else "None", "\n")
      }
    })
  })
}
