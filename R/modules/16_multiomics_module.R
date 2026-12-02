# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/modules/16_multiomics_module.R
# Consolidated Multi-Omics Integration module for transcriptome-lipidome analysis

library(shiny)
library(bslib)
library(plotly)
library(ggplot2)
library(dplyr)
library(DT)
library(igraph)
library(tidygraph)
library(ggraph)

local({

clean_plot_label <- function(x) {
  if (is.null(x)) return(character(0))
  trimws(gsub("_+", " ", as.character(x)))
}

# Helper functions for reaction edge and color mapping in Pathway Overlay
resolve_edge_val <- function(edge_name, gene_de, agg_method = "mean") {
  if (is.null(gene_de) || nrow(gene_de) == 0) return(NA_real_)
  genes <- DEFAULT_REACTION_GENES[[edge_name]]
  if (is.null(genes) || length(genes) == 0) return(NA_real_)
  
  # Find matching rows in gene_de (case-insensitive)
  matched_rows <- gene_de[tolower(gene_de$Gene) %in% tolower(genes), ]
  if (nrow(matched_rows) == 0) return(NA_real_)
  
  vals <- matched_rows$Log2FC
  vals <- vals[is.finite(vals)]
  if (length(vals) == 0) return(NA_real_)
  
  if (agg_method == "mean") {
    mean(vals, na.rm = TRUE)
  } else if (agg_method == "max") {
    vals[which.max(abs(vals))]
  } else if (agg_method == "min") {
    vals[which.min(abs(vals))]
  } else {
    mean(vals, na.rm = TRUE)
  }
}

resolve_edge_sig <- function(edge_name, gene_de) {
  if (is.null(gene_de) || nrow(gene_de) == 0) return(NA_real_)
  genes <- DEFAULT_REACTION_GENES[[edge_name]]
  if (is.null(genes) || length(genes) == 0) return(NA_real_)
  
  matched_rows <- gene_de[tolower(gene_de$Gene) %in% tolower(genes), ]
  if (nrow(matched_rows) == 0) return(NA_real_)
  
  # Use FDR if available, otherwise P_Value
  sig_vals <- if ("FDR" %in% names(matched_rows)) matched_rows$FDR else matched_rows$P_Value
  sig_vals <- sig_vals[is.finite(sig_vals)]
  if (length(sig_vals) == 0) return(NA_real_)
  
  min(sig_vals, na.rm = TRUE)
}

get_edge_color <- function(val, max_val) {
  if (is.null(val) || is.na(val) || !is.finite(val)) return("#BDC3C7") # Gray
  if (max_val <= 0) max_val <- 1.0
  norm_val <- val / max_val
  norm_val <- max(-1.0, min(1.0, norm_val)) # Clamp to [-1, 1]
  
  # Divergent color scale: Blue (-1) to Light Gray (0) to Red (+1)
  if (norm_val < 0) {
    w <- abs(norm_val)
    r <- round(236 * (1 - w) + 41 * w)
    g <- round(239 * (1 - w) + 128 * w)
    b <- round(241 * (1 - w) + 185 * w)
    sprintf("rgb(%d,%d,%d)", r, g, b)
  } else {
    w <- norm_val
    r <- round(236 * (1 - w) + 231 * w)
    g <- round(239 * (1 - w) + 76 * w)
    b <- round(241 * (1 - w) + 60 * w)
    sprintf("rgb(%d,%d,%d)", r, g, b)
  }
}

# Curated layout constants for the 28 lipid classes
ALL_PATHWAY_NODES <- list(
  'TG'      = list(x=0.0, y=0.0, label='TAG', lx=-2.5, ly=-1.5),
  'DG'      = list(x=0.0, y=5.0, label='DAG', lx=-4.0, ly=5.5),
  'PA'      = list(x=0.0, y=10.0, label='PA', lx=-3.0, ly=9.5),
  'LPA'     = list(x=0.0, y=15.0, label='LPA', lx=-2.5, ly=14.0),
  'LCB'     = list(x=-10.0, y=15.0, label='LCBs', lx=-13.0, ly=15.0),
  'Cer'     = list(x=-10.0, y=10.0, label='Cer', lx=-12.5, ly=10.0),
  'SM'      = list(x=-10.0, y=5.0, label='SM', lx=-13.0, ly=4.0),
  'PE'      = list(x=4.33, y=-2.5, label='PE', lx=2.5, ly=-1.5),
  'LPE'     = list(x=8.66, y=-5.0, label='LPE', lx=9.5, ly=-6.0),
  'PC'      = list(x=-4.33, y=-2.5, label='PC', lx=-4.0, ly=-2.0),
  'LPC'     = list(x=-8.66, y=-5.0, label='LPC', lx=-12.5, ly=-6.5),
  'PI'      = list(x=10.0, y=15.0, label='PI', lx=11.5, ly=15.5),
  'LPI'     = list(x=13.54, y=18.54, label='LPI', lx=14.5, ly=19.0),
  'CDP-DAG' = list(x=5.0, y=10.0, label='CDP-DAG', lx=2.0, ly=11.5),
  'PG'      = list(x=10.0, y=10.0, label='PG', lx=11.0, ly=9.5),
  'LPG'     = list(x=15.0, y=10.0, label='LPG', lx=16.0, ly=9.5),
  'PS'      = list(x=10.0, y=5.0, label='PS', lx=11.5, ly=4.0),
  'LPS'     = list(x=13.54, y=1.46, label='LPS', lx=14.5, ly=1.0),
  'MAG'     = list(x=0.0, y=-5.0, label='MAG', lx=-1.5, ly=-7.0),
  'dhCer'   = list(x=-10.0, y=12.5, label='dhCer', lx=-9.0, ly=11.5),
  'CerP'    = list(x=-14.0, y=12.0, label='CerP', lx=-18.0, ly=12.0),
  'HexCer'  = list(x=-14.0, y=2.0, label='HexCer', lx=-20.0, ly=3.0),
  'Hex2Cer' = list(x=-18.0, y=-1.0, label='Hex2Cer', lx=-24.5, ly=0.0),
  'Hex3Cer' = list(x=-22.0, y=-4.0, label='Hex3Cer', lx=-24.0, ly=-6.0),
  'ePC'     = list(x=-10.0, y=18.0, label='ePC', lx=-12.5, ly=18.0),
  'ePE'     = list(x=-2.0, y=19.0, label='ePE', lx=-4.5, ly=20.5),
  'CL'      = list(x=17.0, y=13.0, label='CL', lx=18.5, ly=13.0),
  'CE'      = list(x=-5.0, y=16.0, label='CE', lx=-7.5, ly=16.0)
)

ALL_PATHWAY_EDGES <- list(
  c('TG', 'DG'), c('DG', 'PA'), c('PA', 'LPA'),
  c('LCB', 'Cer'), c('Cer', 'SM'),
  c('PA', 'CDP-DAG'), c('CDP-DAG', 'PI'), c('CDP-DAG', 'PG'), c('CDP-DAG', 'PS'),
  c('DG', 'PC'), c('DG', 'PE'), c('PE', 'PS'),
  c('PC', 'LPC'), c('PE', 'LPE'), c('PI', 'LPI'), c('PG', 'LPG'), c('PS', 'LPS'),
  c('DG', 'MAG'), c('LCB', 'dhCer'), c('dhCer', 'Cer'),
  c('Cer', 'CerP'), c('Cer', 'HexCer'), c('HexCer', 'Hex2Cer'),
  c('Hex2Cer', 'Hex3Cer'), c('PG', 'CL')
)

DEFAULT_PATHWAY_CLASSES <- c(
  'TG', 'DG', 'PA', 'LPA', 'LCB', 'Cer', 'SM',
  'PE', 'LPE', 'PC', 'LPC', 'PI', 'LPI',
  'CDP-DAG', 'PG', 'LPG', 'PS', 'LPS'
)

# Case-insensitive human/mouse enzyme gene symbols mapping for standard edges
DEFAULT_REACTION_GENES <- list(
  "TG_DG" = c("PNPLA2", "LIPE", "DAGLA", "DAGLB", "Pnpla2", "Lipe", "Dagla", "Daglb"),
  "DG_PA" = c("DGKA", "DGKB", "DGKD", "DGKE", "DGKH", "DGKI", "DGKK", "DGKQ", "Dgka", "Dgkb", "Dgkd", "Dgke", "Dgkh", "Dgki", "Dgkk", "Dgkq"),
  "PA_LPA" = c("PLA2G4A", "PLA2G6", "PLA2G4C", "PLA2G1B", "PLA2G2A", "Pla2g4a", "Pla2g6", "Pla2g4c", "Pla2g1b", "Pla2g2a"),
  "LCB_Cer" = c("CERS1", "CERS2", "CERS3", "CERS4", "CERS5", "CERS6", "Cers1", "Cers2", "Cers3", "Cers4", "Cers5", "Cers6"),
  "Cer_SM" = c("SGMS1", "SGMS2", "Sgms1", "Sgms2"),
  "PA_CDP-DAG" = c("CDS1", "CDS2", "Cds1", "Cds2"),
  "CDP-DAG_PI" = c("CDIPT", "PISD", "Cdipt", "Pisd"),
  "CDP-DAG_PG" = c("PGS1", "Pgs1"),
  "CDP-DAG_PS" = c("PTDSS1", "PTDSS2", "Ptdss1", "Ptdss2"),
  "DG_PC" = c("CHPT1", "CEPT1", "Chpt1", "Cept1"),
  "DG_PE" = c("SELENOI", "EPT1", "CEPT1", "Selenoi", "Ept1", "Cept1"),
  "PE_PS" = c("PTDSS2", "Ptdss2"),
  "PC_LPC" = c("PLA2G4A", "LCAT", "PLA2G6", "PLA2G4C", "Pla2g4a", "Lcat", "Pla2g6", "Pla2g4c"),
  "PE_LPE" = c("PLA2G4A", "PLA2G6", "PLA2G4C", "Pla2g4a", "Pla2g6", "Pla2g4c"),
  "PI_LPI" = c("PLA2G4A", "PLA2G6", "PLA2G4D", "Pla2g4a", "Pla2g6", "Pla2g4d"),
  "PG_LPG" = c("PLA2G4A", "PLA2G6", "Pla2g4a", "Pla2g6"),
  "PS_LPS" = c("PLA1A", "PLA2G4A", "PLA2G6", "Pla1a", "Pla2g4a", "Pla2g6"),
  "DG_MAG" = c("DAGLA", "DAGLB", "LIPE", "Dagla", "Daglb", "Lipe"),
  "LCB_dhCer" = c("CERS1", "CERS2", "CERS3", "CERS4", "CERS5", "CERS6", "Cers1", "Cers2", "Cers3", "Cers4", "Cers5", "Cers6"),
  "dhCer_Cer" = c("DEGS1", "DEGS2", "Degs1", "Degs2"),
  "Cer_CerP" = c("CERK", "Cerk"),
  "Cer_HexCer" = c("UGCG", "UGT8", "Ugcg", "Ugt8"),
  "HexCer_Hex2Cer" = c("B4GALT5", "B4GALT6", "B4galt5", "B4galt6"),
  "Hex2Cer_Hex3Cer" = c("A4GALT", "A4galt"),
  "PG_CL" = c("CRLS1", "Crls1")
)

EXTRA_REACTION_GENES <- list(
  "G3P_LPA" = c("GPAM", "GPAT2", "GPAT3", "GPAT4", "Gpam", "Gpat2", "Gpat3", "Gpat4"),
  "FA_LCB" = c("SPTLC1", "SPTLC2", "SPTLC3", "Sptlc1", "Sptlc2", "Sptlc3"),
  "PC_ePC" = c("AGPS", "FAR1", "FAR2", "GNPAT", "Agps", "Far1", "Far2", "Gnpat"),
  "PE_ePE" = c("AGPS", "FAR1", "FAR2", "GNPAT", "Agps", "Far1", "Far2", "Gnpat"),
  "PC_CE" = c("SOAT1", "SOAT2", "LCAT", "Soat1", "Soat2", "Lcat")
)

REVERSE_CLASS_MAP <- c(
  "GP_LPC"="LPC", "GP_LPE"="LPE", "GP_LPG"="LPG", "GP_LPI"="LPI", "GP_LPS"="LPS",
  "GP_PC"="PC", "GP_PE"="PE", "GP_PG"="PG", "GP_PI"="PI", "GP_PS"="PS", "GP_PA"="PA",
  "GP_LPA"="LPA", "GP_CL"="CL", "ST_CE"="CE", "SP_Cer"="Cer",
  "SP_GlcCer"="HexCer", "SP_SM"="SM", "GL_DAG"="DG", "GL_TAG"="TG", "GP_BMP"="BMP"
)

PATHWAY_LIPID_CLASSES <- list(
  "Glycerophospholipid" = c("PC", "LPC", "PE", "LPE", "PG", "LPG", "PS", "LPS", "PI", "LPI", "PA", "LPA", "CDP-DAG"),
  "Sphingolipid" = c("Cer", "SM", "LCB", "dhCer", "HexCer", "Hex2Cer", "Hex3Cer", "CerP"),
  "Ether Lipid" = c("PC", "ePC", "PE", "ePE"),
  "Cardiolipin" = c("DG", "TG", "PG", "CL")
)

PATHWAY_GENES_MAP <- list(
  "Glycerophospholipid" = c(
    "CDS1", "CDS2", "CDIPT", "PGS1", "PTDSS1", "PTDSS2", "CHPT1", "CEPT1", "SELENOI", "EPT1",
    "PLA2G4A", "PLA2G6", "PLA2G4C", "PLA2G1B", "PLA2G2A", "LCAT", "PLA2G4D",
    "Cds1", "Cds2", "Cdipt", "Pgs1", "Ptdss1", "Ptdss2", "Chpt1", "Cept1", "Selenoi", "Ept1",
    "Pla2g4a", "Pla2g6", "Pla2g4c", "Pla2g1b", "Pla2g2a", "Lcat", "Pla2g4d"
  ),
  "Sphingolipid" = c(
    "SPTLC1", "SPTLC2", "SPTLC3", "CERS1", "CERS2", "CERS3", "CERS4", "CERS5", "CERS6", "SGMS1", "SGMS2",
    "DEGS1", "DEGS2", "CERK", "UGCG", "UGT8", "B4GALT5", "B4GALT6", "A4GALT",
    "Sptlc1", "Sptlc2", "Sptlc3", "Cers1", "Cers2", "Cers3", "Cers4", "Cers5", "Cers6", "Sgms1", "Sgms2",
    "Degs1", "Degs2", "Cerk", "Ugcg", "Ugt8", "B4galt5", "B4galt6", "A4galt"
  ),
  "Ether Lipid" = c(
    "AGPS", "FAR1", "FAR2", "GNPAT", "CHPT1", "CEPT1", "SELENOI", "EPT1",
    "Agps", "Far1", "Far2", "Gnpat", "Chpt1", "Cept1", "Selenoi", "Ept1"
  ),
  "Cardiolipin" = c(
    "CRLS1", "DGAT1", "DGAT2", "GPAM", "GPAT2", "GPAT3", "GPAT4", "PGS1", "LIPE", "PNPLA2",
    "Crls1", "Dgat1", "Dgat2", "Gpam", "Gpat2", "Gpat3", "Gpat4", "Pgs1", "Lipe", "Pnpla2"
  )
)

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
  combined_map <- c(PATHWAY_LIPID_CLASSES, PC_PATHWAY_LIPID_CLASSES_MEDIATORS)
  combined_map[[pathway]]
}

get_pathway_genes <- function(pathway, mode = "Combined Atlas") {
  combined_map <- c(PATHWAY_GENES_MAP, PC_PATHWAY_GENES_MAP_MEDIATORS)
  combined_map[[pathway]]
}

# helper to adjust gene symbol nomenclature based on human/mouse selection
adjust_gene_symbol <- function(gene, species = "mouse") {
  if (species == "mouse") {
    # Convert to Title Case e.g., Ptgs2, Degs1
    paste0(substring(gene, 1, 1), tolower(substring(gene, 2)))
  } else {
    # Convert to Upper Case e.g., PTGS2, DEGS1
    toupper(gene)
  }
}

find_enzyme_reactions <- function(gene_symbol) {
  reactions <- c()
  for (rx in names(DEFAULT_REACTION_GENES)) {
    if (toupper(gene_symbol) %in% toupper(DEFAULT_REACTION_GENES[[rx]])) {
      reactions <- c(reactions, rx)
    }
  }
  for (rx in names(EXTRA_REACTION_GENES)) {
    if (toupper(gene_symbol) %in% toupper(EXTRA_REACTION_GENES[[rx]])) {
      reactions <- c(reactions, rx)
    }
  }
  if (exists("MEDIATOR_REACTION_GENES_REF")) {
    for (rx in names(MEDIATOR_REACTION_GENES_REF)) {
      if (toupper(gene_symbol) %in% toupper(MEDIATOR_REACTION_GENES_REF[[rx]])) {
        reactions <- c(reactions, rx)
      }
    }
  }
  if (length(reactions) == 0) return("Other/Derived")
  paste(reactions, collapse = ", ")
}

# UI Definition
multiomics_ui <- function(id) {
  ns <- NS(id)
  tagList(
    if (exists("multiomics_acl_ui", mode = "function")) multiomics_acl_ui("multiomics_acl") else NULL,
    uiOutput(ns("mainPanelUI"))
  )
}

# Server Definition
multiomics_server <- function(id, shared_data) {
  moduleServer(id, function(input, output, session) {
    ns <- session$ns
    
    # Reactives to resolve multi-omics contrast selection, falling back to main DE or mapped_cohorts if not set
    mo_ref_groups <- reactive({
      choices <- mapped_cohorts()
      val <- input$mo_deReferenceGroups
      if (is.null(val) || length(val) == 0) {
        val <- tryCatch(shared_data$de_contrast_info()$ref, error = function(e) NULL)
      }
      if (!is.null(choices) && length(choices) > 0 && !(length(choices) == 1 && choices[1] == "All")) {
        valid_val <- intersect(as.character(val), as.character(choices))
        if (length(valid_val) > 0) return(valid_val)
        return(choices[1])
      }
      val
    })
    
    mo_comp_groups <- reactive({
      choices <- mapped_cohorts()
      val <- input$mo_deComparisonGroups
      if (is.null(val) || length(val) == 0) {
        val <- tryCatch(shared_data$de_contrast_info()$comp, error = function(e) NULL)
      }
      if (!is.null(choices) && length(choices) > 1 && !(length(choices) == 1 && choices[1] == "All")) {
        valid_val <- intersect(as.character(val), as.character(choices))
        if (length(valid_val) > 0) return(valid_val)
        ref_cur <- mo_ref_groups()
        rem <- setdiff(as.character(choices), as.character(ref_cur))
        if (length(rem) > 0) return(rem)
        return(choices[2:length(choices)])
      }
      val
    })
    
    mo_de_method <- reactive({
      val <- input$mo_deMethod
      if (is.null(val) || val == "") {
        (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$de_method %||% "auto"
      } else {
        val
      }
    })
    
    mo_p_value_type <- reactive({
      val <- input$mo_pValueType
      if (is.null(val) || val == "") {
        (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$p_value_type %||% "adjusted"
      } else {
        val
      }
    })
    
    mo_p_filter_threshold <- reactive({
      val <- input$mo_pFilterThreshold
      if (is.null(val)) {
        (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$p_threshold %||% 0.05
      } else {
        val
      }
    })
    
    mo_log2fc_threshold <- reactive({
      val <- input$mo_log2fcThreshold
      if (is.null(val)) {
        (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$log2fc_threshold %||% 1.0
      } else {
        val
      }
    })
    
    mo_contrast_info <- reactive({
      ref_gps <- mo_ref_groups()
      comp_gps <- mo_comp_groups()
      if (is.null(ref_gps) || length(ref_gps) == 0 || is.null(comp_gps) || length(comp_gps) == 0) return(NULL)
      list(
        ref = ref_gps,
        comp = comp_gps,
        str = construct_contrast_string(ref_gps, comp_gps)
      )
    })
    
    # Helper to construct detailed subtitle showing contrast parameters
    get_mo_plot_subtitle <- function(contrast) {
      if (is.null(contrast)) return("")
      ref_text <- paste(contrast$ref, collapse = ", ")
      comp_text <- paste(contrast$comp, collapse = ", ")
      method_text <- mo_de_method() %||% "auto"
      pval_type <- mo_p_value_type() %||% "adjusted"
      pval_label <- if (pval_type == "adjusted") "FDR" else "P-value"
      p_thresh <- mo_p_filter_threshold() %||% 0.05
      log2fc_val <- mo_log2fc_threshold() %||% 1.0
      sprintf("Ref: %s, Comp: %s | %s < %s, |Log2FC| >= %s, Method: %s", 
              ref_text, comp_text, pval_label, p_thresh, log2fc_val, method_text)
    }
    
    # Processed local multi-omics lipid DE analysis
    mo_lipid_de_output <- reactive({
      mat <- shared_data$data_processed()
      if (is.null(mat) || ncol(mat) < 3) return(NULL)
      
      mat_num <- mat %>% tibble::column_to_rownames("Lipid_Name") %>% as.matrix()
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata()) %>% dplyr::filter(FullName %in% colnames(mat_num))
      if (is.null(meta) || nrow(meta) < 2) return(NULL)
      
      ref_gps <- mo_ref_groups()
      comp_gps <- mo_comp_groups()
      if (is.null(ref_gps) || length(ref_gps) == 0 || is.null(comp_gps) || length(comp_gps) == 0) return(NULL)
      
      de_params <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())
      parts <- list()
      if (isTRUE(de_params$orient_condition)) parts$Condition <- meta$Condition
      if (isTRUE(de_params$orient_population)) parts$Population <- meta$Population
      if (isTRUE(de_params$orient_timepoint) && "TimePoint" %in% names(meta)) {
        tps <- meta$TimePoint
        if (any(!is.na(tps) & tps != "" & tps != "Unspecified")) parts$TimePoint <- tps
      }
      if (length(parts) == 0 && "Condition" %in% names(meta) && length(unique(meta$Condition)) >= 2) {
        parts$Condition <- meta$Condition
      }
      
      meta$Dynamic_DE_Group <- if (length(parts) == 0) "All" else do.call(paste, c(parts, list(sep = "_")))
      if (!any(meta$Dynamic_DE_Group %in% ref_gps) || !any(meta$Dynamic_DE_Group %in% comp_gps)) {
        for (cand_col in c("Condition", "Population", "Group1", "Group2")) {
          if (cand_col %in% names(meta) && any(meta[[cand_col]] %in% ref_gps) && any(meta[[cand_col]] %in% comp_gps)) {
            meta$Dynamic_DE_Group <- as.character(meta[[cand_col]])
            break
          }
        }
      }
      
      contrast_str <- construct_contrast_string(ref_gps, comp_gps)
      
      mat_log <- log2(mat_num)
      mat_log[!is.finite(mat_log)] <- NA
      
      method_to_run <- mo_de_method() %||% "limma"
      if (method_to_run == "auto") {
        method_to_run <- auto_route_statistical_method(mat_log, meta, "Dynamic_DE_Group")
      }
      
      de_out <- tryCatch({
        if (method_to_run == "non_parametric") {
          perform_non_parametric_analysis(mat_log, meta, "Dynamic_DE_Group", contrast_str)
        } else {
          perform_limma_analysis(mat_log, meta, "Dynamic_DE_Group", contrast_str)
        }
      }, error = function(e) NULL)
      de_out
    })
    
    # Processed local multi-omics gene DE analysis
    mo_gene_de_results <- reactive({
      gene_de <- shared_data$gene_de_results()
      if (is.null(gene_de)) return(NULL)
      
      df_gene <- if (is.function(shared_data$gene_raw_data)) shared_data$gene_raw_data() else NULL
      if (is.null(df_gene)) return(gene_de)
      
      cols_upper <- toupper(names(df_gene))
      has_logfc <- any(grepl("LOG.*FC", cols_upper) | grepl("^FC$", cols_upper) | grepl("FOLD.*CHANGE", cols_upper))
      if (has_logfc) {
        return(gene_de)
      }
      
      expr_mat <- shared_data$gene_expression_matrix()
      if (is.null(expr_mat) || nrow(expr_mat) == 0) return(gene_de)
      
      ref_gps <- mo_ref_groups()
      comp_gps <- mo_comp_groups()
      if (is.null(ref_gps) || is.null(comp_gps) || length(ref_gps) == 0 || length(comp_gps) == 0) return(gene_de)
      
      meta_grouped <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      if (is.null(meta_grouped) || nrow(meta_grouped) == 0) return(gene_de)
      parts <- list()
      de_params <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())
      if (isTRUE(de_params$orient_condition)) parts$Condition <- meta_grouped$Condition
      if (isTRUE(de_params$orient_population)) parts$Population <- meta_grouped$Population
      if (isTRUE(de_params$orient_timepoint) && "TimePoint" %in% names(meta_grouped)) {
        tps <- meta_grouped$TimePoint
        if (any(!is.na(tps) & tps != "" & tps != "Unspecified")) parts$TimePoint <- tps
      }
      if (length(parts) == 0 && "Condition" %in% names(meta_grouped) && length(unique(meta_grouped$Condition)) >= 2) {
        parts$Condition <- meta_grouped$Condition
      }
      
      meta_grouped$Dynamic_DE_Group <- if (length(parts) == 0) "All" else do.call(paste, c(parts, list(sep = "_")))
      if (!any(meta_grouped$Dynamic_DE_Group %in% ref_gps) || !any(meta_grouped$Dynamic_DE_Group %in% comp_gps)) {
        for (cand_col in c("Condition", "Population", "Group1", "Group2")) {
          if (cand_col %in% names(meta_grouped) && any(meta_grouped[[cand_col]] %in% ref_gps) && any(meta_grouped[[cand_col]] %in% comp_gps)) {
            meta_grouped$Dynamic_DE_Group <- as.character(meta_grouped[[cand_col]])
            break
          }
        }
      }
      
      sample_cols <- colnames(expr_mat)
      ref_samples <- intersect(meta_grouped$FullName[meta_grouped$Dynamic_DE_Group %in% ref_gps], sample_cols)
      comp_samples <- intersect(meta_grouped$FullName[meta_grouped$Dynamic_DE_Group %in% comp_gps], sample_cols)
      
      if (length(ref_samples) < 1 || length(comp_samples) < 1) return(gene_de)
      
      genes <- rownames(expr_mat)
      n_ref <- length(ref_samples)
      n_comp <- length(comp_samples)
      
      mean_ref <- rowMeans(expr_mat[, ref_samples, drop = FALSE], na.rm = TRUE)
      mean_comp <- rowMeans(expr_mat[, comp_samples, drop = FALSE], na.rm = TRUE)
      log2_fc <- mean_comp - mean_ref
      
      var_ref <- if (n_ref > 1) {
        rowSums((expr_mat[, ref_samples, drop = FALSE] - mean_ref)^2, na.rm = TRUE) / (n_ref - 1)
      } else {
        rep(0, nrow(expr_mat))
      }
      
      var_comp <- if (n_comp > 1) {
        rowSums((expr_mat[, comp_samples, drop = FALSE] - mean_comp)^2, na.rm = TRUE) / (n_comp - 1)
      } else {
        rep(0, nrow(expr_mat))
      }
      
      se <- sqrt(var_comp/n_comp + var_ref/n_ref)
      se_nonzero <- se
      se_nonzero[se == 0] <- 1.0
      
      t_stat <- (mean_comp - mean_ref) / se_nonzero
      
      df_num <- (var_comp/n_comp + var_ref/n_ref)^2
      df_den_val <- (var_comp/n_comp)^2 / (n_comp - 1) + (var_ref/n_ref)^2 / (n_ref - 1)
      df_den_val[df_den_val == 0] <- 1.0
      df <- df_num / df_den_val
      df[df < 1] <- 1
      
      p_values <- 2 * pt(-abs(t_stat), df = df)
      p_values[se == 0] <- NA_real_
      p_values[!is.finite(p_values)] <- NA_real_
      
      p_adj <- p.adjust(p_values, method = "BH")
      
      res_df <- data.frame(
        Gene = genes,
        Log2FC = log2_fc,
        P_Value = p_values,
        FDR = p_adj,
        CellType = "Bulk",
        stringsAsFactors = FALSE
      )
      res_df[!is.na(res_df$Gene) & !is.na(res_df$Log2FC), ]
    })
    
    # Helper to build the Contrast Settings accordion panel for the multi-omics sidebar
    get_mo_contrast_panel <- function(ns, choices) {
      restored_ref <- isolate(input$mo_deReferenceGroups)
      if (length(restored_ref) == 0) {
        restored_ref <- shared_data$de_contrast_info()$ref
      }
      restored_comp <- isolate(input$mo_deComparisonGroups)
      if (length(restored_comp) == 0) {
        restored_comp <- shared_data$de_contrast_info()$comp
      }
      
      restored_method <- isolate(input$mo_deMethod)
      if (is.null(restored_method) || restored_method == "") {
        restored_method <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$de_method %||% "auto"
      }
      
      restored_pval_type <- isolate(input$mo_pValueType)
      if (is.null(restored_pval_type) || restored_pval_type == "") {
        restored_pval_type <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$p_value_type %||% "adjusted"
      }
      
      restored_p_threshold <- isolate(input$mo_pFilterThreshold)
      if (is.null(restored_p_threshold)) {
        restored_p_threshold <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$p_threshold %||% 0.05
      }
      
      restored_log2fc <- isolate(input$mo_log2fcThreshold)
      if (is.null(restored_log2fc)) {
        restored_log2fc <- (if (!is.null(shared_data$de_settings)) shared_data$de_settings() else shared_data$de_params())$log2fc_threshold %||% 1.0
      }
      
      selected_ref <- intersect(restored_ref, choices)
      if (length(selected_ref) == 0 && length(choices) > 0) {
        selected_ref <- choices[1]
      }
      
      selected_comp <- intersect(restored_comp, choices)
      if (length(selected_comp) == 0 && length(choices) > 1) {
        selected_comp <- choices[2:length(choices)]
      }
      
      accordion_panel(
        "1. Contrast Settings", icon = icon("scale-balanced"),
        selectInput(
          ns("mo_deReferenceGroups"),
          tags$span("Reference:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Select the baseline control group(s) used as the denominator (log2FC = Comp - Ref) for both lipidomics and transcriptomics differential expression.")),
          choices = choices, selected = selected_ref, multiple = TRUE
        ),
        selectInput(
          ns("mo_deComparisonGroups"),
          tags$span("Comparison:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Select the experimental or treated group(s) compared against the baseline reference cohort.")),
          choices = choices, selected = selected_comp, multiple = TRUE
        ),
        selectInput(
          ns("mo_deMethod"),
          tags$span("Method:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects the statistical engine for lipid differential abundance: empirical Bayes moderated t-test (limma), rank-based Wilcoxon test, or automatic selection based on residual skewness.")),
          choices = c("Automatic (limma vs Wilcoxon)" = "auto",
                      "limma package (parametric)" = "limma", 
                      "Standard Non-Parametric" = "non_parametric"), 
          selected = restored_method
        ),
        radioButtons(
          ns("mo_pValueType"),
          tags$span("P-value Type:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Determines whether significance filtering uses Benjamini-Hochberg False Discovery Rate (BH-FDR) adjusted p-values or unadjusted raw p-values.")),
          choices = c("Adjusted (BH-FDR)" = "adjusted", "Raw (uncorrected)" = "raw"),
          selected = restored_pval_type, inline = TRUE
        ),
        div(style="display: flex; gap: 5px;",
          div(style="flex: 1;", numericInput(
            ns("mo_pFilterThreshold"),
            tags$span("P threshold", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Statistical significance cutoff (alpha) applied to lipid species and converting enzyme genes.")),
            restored_p_threshold, step = 0.01
          )),
          div(style="flex: 1;", numericInput(
            ns("mo_log2fcThreshold"),
            tags$span("|Log2FC| >=", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Minimum absolute log2 fold-change magnitude required to classify a lipid or enzyme shift as biologically regulated.")),
            restored_log2fc, step = 0.1
          ))
        )
      )
    }
    
    # Track plot dimensions for PDF rendering parity
    plot_dims <- reactiveValues(
      overlay = list(width = 800, height = 700),
      cross = list(width = 800, height = 600),
      network = list(width = 800, height = 700),
      quadrant = list(width = 800, height = 600)
    )
    
    # Listen to panel sizes
    observeEvent(input$overlayPlot_size, { plot_dims$overlay <- input$overlayPlot_size })
    observeEvent(input$crossPlot_size, { plot_dims$cross <- input$crossPlot_size })
    observeEvent(input$networkPlot_size, { plot_dims$network <- input$networkPlot_size })
    observeEvent(input$quadrantPlot_size, { plot_dims$quadrant <- input$quadrantPlot_size })
    
    # Active selected pair in Correlation Explorer
    selected_pair <- reactiveValues(
      lipid = NULL,
      gene = NULL
    )
    
    # Active selected pair in Pathway Correlation
    pathway_selected_pair <- reactiveValues(
      lipid = NULL,
      gene = NULL
    )
    
    # MAPPED COHORTS DYNAMIC CHOICES
    mapped_cohorts <- reactive({
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      if (is.null(meta) || nrow(meta) == 0) return("All")
      if ("Dynamic_DE_Group" %in% names(meta)) {
        vals <- unique(as.character(meta$Dynamic_DE_Group))
        vals <- vals[!is.na(vals) & nzchar(vals) & vals != "All"]
        if (length(vals) >= 2) return(vals)
      }
      for (col in c("Condition", "Group1", "Population", "Group2", "Cluster")) {
        if (col %in% names(meta)) {
          vals <- unique(as.character(meta[[col]]))
          vals <- vals[!is.na(vals) & nzchar(vals) & !(vals %in% c("All", "Unspecified", "-"))]
          if (length(vals) >= 2) return(vals)
        }
      }
      if ("Dynamic_DE_Group" %in% names(meta)) return(unique(as.character(meta$Dynamic_DE_Group)))
      "All"
    })
    
    # SHARED GLOBAL MULTI-OMICS SAMPLE ALIGNMENT
    aligned_data_global <- reactive({
      df_abund <- shared_data$data_processed()
      anno <- shared_data$annotationData()
      gene_mat <- shared_data$gene_expression_matrix()
      meta <- ensure_bidirectional_metadata_columns(shared_data$grouped_metadata())
      
      if (is.null(df_abund) || is.null(anno) || is.null(gene_mat) || is.null(meta)) {
        return(NULL)
      }
      
      # Filter samples by active cohort scope if chosen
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
    
    # Aligned class data (pre-summed lipid subclasses)
    aligned_class_data <- reactive({
      data <- aligned_data_global()
      req(data)
      
      # Sum lipid class abundance per sample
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
    
    # UI CONDITIONAL LANDING
    output$mainPanelUI <- renderUI({
      if (!isTRUE(shared_data$add_transcriptomic_data())) {
        return(
          card(
            class = "shadow-sm m-4",
            card_header(class = "bg-light d-flex align-items-center",
                        icon("cubes", class="me-2 text-primary"), 
                        tags$h4(class="mb-0 fw-bold", "Multi-Omics Platform Integration")),
            card_body(
              div(
                class = "text-center py-5",
                icon("circle-nodes", class = "text-muted mb-4", style = "font-size: 5rem;"),
                tags$h4(class = "fw-bold", "Transcriptome-Lipidome Data Integration"),
                p(class = "text-muted mx-auto", style = "max-width: 600px;",
                  "Enable advanced multi-omics analytics by checking the optional 'Add Transcriptomic Data' box in the primary Data Loading sidebar, then upload a gene expression matrix or pre-computed DE results table."),
                hr(style = "max-width: 400px;", class="mx-auto my-4"),
                tags$div(
                  class = "d-flex justify-content-center gap-3 text-start mx-auto",
                  style = "max-width: 600px;",
                  tags$ul(
                    tags$li(tags$strong("Pathway Correlation:"), " Heatmap and rank matrices of metabolic co-regulation."),
                    tags$li(tags$strong("Correlation Explorer:"), " Volcano and co-expression scatter plots."),
                    tags$li(tags$strong("Pathway Overlay:"), " Biochemical reactions colored by fold changes."),
                    tags$li(tags$strong("Target Cross-Explorer:"), " Pairs candidate genes against their most correlated lipids.")
                  )
                )
              )
            )
          )
        )
      }
      
      # Full Multiomics Panel with natural main-window scrolling & independent plot cards
      layout_sidebar(
        fillable = FALSE,
        sidebar = sidebar(
          width = 350,
          open = "desktop",
          uiOutput(ns("dynamicSidebarUI"))
        ),
        render_tab_intro_card(
          title = "Multi-Omics Integration Hub (Pathway Overlay, Shifts, Quadrant & Coregulation)",
          subtitle = "This hub integrates class-level and species-level lipidomics fold changes with converting enzyme transcriptomics across four complementary views:",
          bullets = list(
            tags$li(tags$strong("Pathway Overlay & Shifts:"), " Projects lipid class abundance shifts and catalytic enzyme gene fold changes onto canonical metabolic graphs and decoupled bar charts."),
            tags$li(tags$strong("Quadrant Co-Regulation & Organelle JCS:"), " Partitions concordant vs. discordant lipid-enzyme pairs and ranks functional organelle flux indices via the Joint Coregulation Score (JCS).")
          ),
          collapse_id = ns("intro_multiomics_hub_collapse")
        ),
        navset_card_tab(
          id = ns("multiomicsTabs"),
          
          # Tab 1: Pathway Overlay
          nav_panel(
            title = tags$span("Pathway Overlay", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Maps metabolizing enzymes and lipid classes onto a biochemical pathway layout. Colors show fold changes.")),
            value = "Pathway Overlay",
            card(
              fill = FALSE,
              class = "shadow-sm mb-3",
              card_header(
                class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
                tags$div(
                  class = "d-flex align-items-center gap-2",
                  tags$span(class = "fw-bold", "Biochemical Reaction Graph Overlay (Lipid Class Nodes & Enzyme Reaction Edges)"),
                  bslib::popover(
                    trigger = actionButton(
                      ns("info_mo_overlay"),
                      label = NULL,
                      icon = icon("info"),
                      class = "btn-sm",
                      style = "border-radius: 50%; width: 22px; height: 22px; padding: 0; display: inline-flex; align-items: center; justify-content: center; background-color: #0284c7; color: #ffffff; border: none; box-shadow: 0 2px 4px rgba(2,132,199,0.3); font-size: 11px;"
                    ),
                    title = "Pathway Overlay: Visual & Statistical Guide",
                    placement = "bottom",
                    tags$div(
                      style = "font-size: 12px; max-width: 380px; line-height: 1.45; color: #1e293b;",
                      tags$p(class = "mb-2", tags$strong("What this plot shows:"), " Projects multi-omics fold-change shifts onto a canonical 28-node biochemical reaction topology linking glycerophospholipids, sphingolipids, ether lipids, and neutral lipids."),
                      tags$ul(
                        class = "ps-3 mb-0",
                        tags$li(tags$strong("Circular Nodes (Lipidome):"), " Colored by the mean Log2 Fold Change (Comparison vs. Reference) of detected species in each lipid class (Red = accumulation, Blue = depletion)."),
                        tags$li(tags$strong("Directed Arrows (Transcriptome):"), " Colored by the aggregated Log2 Fold Change of enzyme genes catalyzing each precursor-to-product conversion."),
                        tags$li(tags$strong("Edge Thickness:"), " Highlighted thicker arrows denote reactions where at least one converting enzyme gene achieves statistical significance below the active FDR threshold.")
                      )
                    )
                  )
                ),
                tags$div(
                  class = "d-flex align-items-center flex-wrap gap-2",
                  tags$div(
                    style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
                    tags$span("Plot Height (px):", style = "font-size: 11px; font-weight: 700; color: #334155;"),
                    tags$div(
                      style = "width: 140px; margin-bottom: -12px;",
                      sliderInput(ns("plot_height_mo_overlay"), label = NULL, min = 450, max = 1600, value = 700, step = 50, width = "140px")
                    )
                  ),
                  downloadButton(ns("downloadOverlayCSV"), "CSV", class = "btn-sm btn-outline-primary"),
                  downloadButton(ns("downloadOverlayPDF"), "PDF", class = "btn-sm btn-primary")
                )
              ),
              card_body(
                class = "p-3",
                uiOutput(ns("overlayPlotContainerUI")),
                uiOutput(ns("overlayCaptionUI"))
              )
            )
          ),
          
          # Tab 2: Pathway Shifts
          nav_panel(
            title = tags$span("Pathway Shifts", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Visualizes the abundance shift (Log2FC) of lipid classes alongside their synthesizing enzymes.")),
            value = "Pathway Shifts",
            card(
              fill = FALSE,
              class = "shadow-sm mb-3",
              card_header(
                class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
                tags$div(
                  class = "d-flex align-items-center gap-2",
                  tags$span(class = "fw-bold", "1. Pathway Lipid Class Shifts (Mean Log2FC)"),
                  bslib::popover(
                    trigger = actionButton(
                      ns("info_mo_shifts_lipid"),
                      label = NULL,
                      icon = icon("info"),
                      class = "btn-sm",
                      style = "border-radius: 50%; width: 22px; height: 22px; padding: 0; display: inline-flex; align-items: center; justify-content: center; background-color: #0284c7; color: #ffffff; border: none; box-shadow: 0 2px 4px rgba(2,132,199,0.3); font-size: 11px;"
                    ),
                    title = "Pathway Lipid Class Shifts: Visual & Statistical Guide",
                    placement = "bottom",
                    tags$div(
                      style = "font-size: 12px; max-width: 380px; line-height: 1.45; color: #1e293b;",
                      tags$p(class = "mb-2", tags$strong("What this plot shows:"), " Ranked horizontal bar chart of arithmetic mean Log2 Fold Change across all detected lipid species belonging to each lipid subclass in the selected biochemical pathway."),
                      tags$ul(
                        class = "ps-3 mb-0",
                        tags$li(tags$strong("Positive Bars (Red):"), " Net class-level lipid accumulation in the Comparison group relative to Reference."),
                        tags$li(tags$strong("Negative Bars (Blue):"), " Net class-level lipid depletion in the Comparison group relative to Reference.")
                      )
                    )
                  )
                ),
                tags$div(
                  class = "d-flex align-items-center flex-wrap gap-2",
                  tags$div(
                    style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
                    tags$span("Plot Height (px):", style = "font-size: 11px; font-weight: 700; color: #334155;"),
                    tags$div(
                      style = "width: 140px; margin-bottom: -12px;",
                      sliderInput(ns("plot_height_mo_shifts_lipid"), label = NULL, min = 320, max = 1400, value = 460, step = 20, width = "140px")
                    )
                  ),
                  downloadButton(ns("downloadShiftsLipidCSV"), "CSV", class = "btn-sm btn-outline-secondary"),
                  downloadButton(ns("downloadShiftsLipidPDF"), "PDF", class = "btn-sm btn-outline-danger")
                )
              ),
              card_body(
                class = "p-3",
                uiOutput(ns("shiftsLipidPlotContainerUI")),
                uiOutput(ns("shifts_lipid_stat_note"))
              )
            ),
            card(
              fill = FALSE,
              class = "shadow-sm mb-3",
              card_header(
                class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
                tags$div(
                  class = "d-flex align-items-center gap-2",
                  tags$span(class = "fw-bold", "2. Pathway Converting Enzyme Gene Shifts (Transcriptional Log2FC)"),
                  bslib::popover(
                    trigger = actionButton(
                      ns("info_mo_shifts_gene"),
                      label = NULL,
                      icon = icon("info"),
                      class = "btn-sm",
                      style = "border-radius: 50%; width: 22px; height: 22px; padding: 0; display: inline-flex; align-items: center; justify-content: center; background-color: #0284c7; color: #ffffff; border: none; box-shadow: 0 2px 4px rgba(2,132,199,0.3); font-size: 11px;"
                    ),
                    title = "Pathway Enzyme Gene Shifts: Visual & Statistical Guide",
                    placement = "bottom",
                    tags$div(
                      style = "font-size: 12px; max-width: 380px; line-height: 1.45; color: #1e293b;",
                      tags$p(class = "mb-2", tags$strong("What this plot shows:"), " Ranked horizontal bar chart of transcriptional Log2 Fold Change for curated biosynthetic, remodeling, and catabolic enzymes mapped to the selected pathway."),
                      tags$ul(
                        class = "ps-3 mb-0",
                        tags$li(tags$strong("Differential Expression:"), " Computed via two-sided Welch's t-test on Log2-normalized transcript abundances with Benjamini-Hochberg FDR control."),
                        tags$li(tags$strong("Independent Resizing:"), " Adjust height via the slider or bottom-right drag handle without affecting the lipid class plot.")
                      )
                    )
                  )
                ),
                tags$div(
                  class = "d-flex align-items-center flex-wrap gap-2",
                  tags$div(
                    style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
                    tags$span("Plot Height (px):", style = "font-size: 11px; font-weight: 700; color: #334155;"),
                    tags$div(
                      style = "width: 140px; margin-bottom: -12px;",
                      sliderInput(ns("plot_height_mo_shifts_gene"), label = NULL, min = 320, max = 1400, value = 480, step = 20, width = "140px")
                    )
                  ),
                  downloadButton(ns("downloadShiftsGeneCSV"), "CSV", class = "btn-sm btn-outline-secondary"),
                  downloadButton(ns("downloadShiftsGenePDF"), "PDF", class = "btn-sm btn-primary")
                )
              ),
              card_body(
                class = "p-3",
                uiOutput(ns("shiftsGenePlotContainerUI")),
                uiOutput(ns("shifts_gene_stat_note"))
              )
            ),
            card(
              fill = FALSE,
              class = "shadow-sm mt-2",
              card_header(
                class = "fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
                tags$span("3. Pathway Alignment Details & Joint Coregulation Score (JCS)", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Reaction-level summary linking precursor and product lipid class Log2FC values to their converting enzyme genes.")),
                downloadButton(ns("downloadShiftsAlignmentCSV"), "Alignment (CSV)", class = "btn-sm btn-outline-primary")
              ),
              card_body(
                DT::dataTableOutput(ns("pathwayAlignmentTable")),
                uiOutput(ns("shifts_alignment_stat_note"))
              )
            )
          ),
          
          # Tab 3: Quadrant Scatter Plot
          nav_panel(
            title = tags$span("Quadrant Scatter Plot", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Plots lipid fold change vs converting enzyme gene fold change.")),
            value = "Quadrant Scatter Plot",
            card(
              fill = FALSE,
              class = "shadow-sm mb-3",
              card_header(
                class = "d-flex justify-content-between align-items-center flex-wrap gap-2 py-2",
                tags$div(
                  class = "d-flex align-items-center gap-2",
                  tags$span(class = "fw-bold", "4-Quadrant Lipid vs. Lead Converting Enzyme Co-Regulation Plot"),
                  bslib::popover(
                    trigger = actionButton(
                      ns("info_mo_quadrant"),
                      label = NULL,
                      icon = icon("info"),
                      class = "btn-sm",
                      style = "border-radius: 50%; width: 22px; height: 22px; padding: 0; display: inline-flex; align-items: center; justify-content: center; background-color: #0284c7; color: #ffffff; border: none; box-shadow: 0 2px 4px rgba(2,132,199,0.3); font-size: 11px;"
                    ),
                    title = "Quadrant Scatter Plot: Visual & Statistical Guide",
                    placement = "bottom",
                    tags$div(
                      style = "font-size: 12px; max-width: 380px; line-height: 1.45; color: #1e293b;",
                      tags$p(class = "mb-2", tags$strong("What this plot shows:"), " Maps each lipid species shift (X-axis) against the transcriptional shift of its lead converting enzyme (Y-axis, selected by lowest BH-FDR)."),
                      tags$ul(
                        class = "ps-3 mb-0",
                        tags$li(tags$strong("Q1 (Upper-Right, +/+):"), " Synergistic accumulation of both lipid product and its synthesizing enzyme."),
                        tags$li(tags$strong("Q3 (Lower-Left, -/-):"), " Coordinated depletion of lipid product and downregulation of its synthesizing enzyme."),
                        tags$li(tags$strong("Q2 / Q4 (Discordant):"), " Inverse regulation indicative of substrate exhaustion, catabolic clearance, or post-transcriptional buffering.")
                      )
                    )
                  )
                ),
                tags$div(
                  class = "d-flex align-items-center flex-wrap gap-2",
                  tags$div(
                    style = "display: flex; align-items: center; gap: 6px; margin-right: 6px;",
                    tags$span("Plot Height (px):", style = "font-size: 11px; font-weight: 700; color: #334155;"),
                    tags$div(
                      style = "width: 140px; margin-bottom: -12px;",
                      sliderInput(ns("plot_height_mo_quadrant"), label = NULL, min = 450, max = 1600, value = 650, step = 50, width = "140px")
                    )
                  ),
                  downloadButton(ns("downloadQuadrantCSV"), "CSV", class = "btn-sm btn-outline-primary"),
                  downloadButton(ns("downloadQuadrantPDF"), "PDF", class = "btn-sm btn-primary")
                )
              ),
              card_body(
                class = "p-3",
                uiOutput(ns("quadrantPlotContainerUI")),
                uiOutput(ns("quadrantCaptionUI"))
              )
            )
          ),
          
          # Tab 4: Coregulation Dashboard
          nav_panel(
            title = tags$span("Coregulation Dashboard", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Dashboard summarizing derived organelle-lipid indices and Joint Coregulation Scores.")),
            value = "Coregulation Dashboard", icon = icon("calculator"),
            layout_columns(
              col_widths = c(4, 8),
              card(
                fill = FALSE,
                card_header(class="fw-bold bg-primary text-white", "Settings & Nomenclature"),
                card_body(
                  selectInput(
                    ns("nomenclature_species"),
                    tags$span("Gene Nomenclature Species:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Adapts gene symbol capitalization (Title-case for Mouse MGI symbols vs. UPPERCASE for Human HGNC symbols) during ortholog lookup.")),
                    choices = c("Mouse (Ptgs2, Alox5)" = "mouse", "Human (PTGS2, ALOX5)" = "human"),
                    selected = "mouse"
                  ),
                  helpText("Converts gene symbols case to align with standard ortholog matching patterns."),
                  hr(),
                  uiOutput(ns("coregConditionInfoUI"))
                )
              ),
              card(
                fill = FALSE,
                card_header(
                  class="fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
                  tags$span("Organelle & Derived Lipid Indices", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Evaluates composite biochemical product/substrate Log2FC shifts alongside the Log2FC and BH-FDR of their rate-limiting regulator gene.")),
                  downloadButton(ns("downloadIndicesCSV"), "CSV", class = "btn-xs btn-outline-success", icon = icon("file-csv"))
                ),
                card_body(
                  DT::dataTableOutput(ns("lipidIndicesTable"))
                )
              )
            ),
            card(
              fill = FALSE,
              class = "mt-3",
              card_header(
                class="fw-bold d-flex justify-content-between align-items-center flex-wrap gap-2",
                tags$span("Top Targeted Coregulated Pairs", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Ranks the top differentially abundant lipid species paired with their lead reaction enzyme (lowest FDR) by absolute Joint Coregulation Score |JCS|.")),
                downloadButton(ns("downloadTargetedCoregCSV"), "CSV", class = "btn-xs btn-outline-success", icon = icon("file-csv"))
              ),
              card_body(
                DT::dataTableOutput(ns("targetedCoregTable")),
                uiOutput(ns("coreg_stat_note"))
              )
            )
          )
        )
      )
    })
    
    # DYNAMIC SIDEBAR RENDERER
    output$dynamicSidebarUI <- renderUI({
      active_tab <- input$multiomicsTabs %||% "Pathway Overlay"
      
      df_g_raw <- if (is.function(shared_data$gene_raw_data)) tryCatch(shared_data$gene_raw_data(), error = function(e) NULL) else NULL
      cell_types <- if (!is.null(df_g_raw) && "CellType" %in% names(df_g_raw)) unique(df_g_raw$CellType) else "All"
      cell_types <- cell_types[!is.na(cell_types)]
      
      choices <- mapped_cohorts()
      if (is.null(choices) || length(choices) == 0 || (length(choices) == 1 && choices[1] == "All")) {
        choices <- "All"
      }
      
      # 2. Specific tab parameters
      ctrls <- if (active_tab == "Pathway Overlay") {
        # Tab 3 settings
        accordion(
          open = c("1. Contrast Settings", "2. Pathway Parameters"), multiple = TRUE,
          get_mo_contrast_panel(ns, choices),
          accordion_panel("2. Pathway Parameters", icon = icon("gears"),
            selectInput(
              ns("edge_agg_method"),
              tags$span("Enzyme Aggregation Method:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Summarizes expression fold changes when multiple isozyme genes catalyze the same lipid conversion edge (Mean, Median, Max absolute magnitude, or Minimum Log2FC).")),
              choices = c("Mean Log2FC" = "mean", "Median Log2FC" = "median", "Max Magnitude" = "max", "Min Log2FC" = "min"),
              selected = "mean"
            ),
            if (length(cell_types) > 1) {
              selectInput(
                ns("cell_type_filter"),
                tags$span("Filter Cell Type / Cluster:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Subsets single-cell or multi-cluster transcriptomic DE tables to a specific cell population before mapping reaction edges.")),
                choices = cell_types, selected = cell_types[1]
              )
            } else {
              NULL
            },
            sliderInput(
              ns("edge_width"),
              tags$span("Reaction Edge Line Width:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Controls the stroke thickness of biochemical conversion arrows connecting precursor and product lipid classes.")),
              1.5, 6.0, 3.5, 0.5
            ),
            checkboxInput(
              ns("show_sig_edges"),
              tags$span("Highlight Significant Reactions", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Renders enzymatic reactions with at least one significantly regulated gene (FDR below cutoff) as solid high-contrast lines and non-significant reactions as dashed lines.")),
              TRUE
            ),
            conditionalPanel(
              condition = "input.show_sig_edges == true", ns = ns,
              sliderInput(
                ns("edge_sig_cutoff"),
                tags$span("FDR Cutoff Threshold:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Benjamini-Hochberg adjusted p-value threshold below which a reaction's lead enzyme is marked as statistically significant on the pathway map.")),
                0.01, 0.20, 0.05, 0.01
              )
            ),
            actionButton(ns("run_pathway_btn"), "Run Pathway Analysis", icon = icon("play"), class = "btn-primary w-100 mt-3")
          )
        )
      } else if (active_tab == "Pathway Shifts") {
        # Tab 4 settings
        accordion(
          open = c("1. Contrast Settings", "2. Pathway Shifts Settings"), multiple = TRUE,
          get_mo_contrast_panel(ns, choices),
          accordion_panel("2. Pathway Shifts Settings", icon = icon("chart-line"),
            selectInput(
              ns("shift_pathway_select"),
              tags$span("Select Pathway Category:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Selects the metabolic sub-network whose member lipid classes and curated synthesizing/remodeling enzyme genes are compared.")),
              choices = c(
                "Glycerophospholipid Biosynthesis" = "Glycerophospholipid",
                "Sphingolipid Biosynthesis" = "Sphingolipid",
                "Ether Lipid Biosynthesis" = "Ether Lipid",
                "Cardiolipin / Triacylglycerol" = "Cardiolipin",
                "Arachidonic Acid (AA) Pathway" = "Arachidonic Acid (AA) Pathway",
                "Eicosapentaenoic Acid (EPA) Pathway" = "Eicosapentaenoic Acid (EPA) Pathway",
                "Docosahexaenoic Acid (DHA) Pathway" = "Docosahexaenoic Acid (DHA) Pathway"
              ),
              selected = "Glycerophospholipid"
            ),
            if (length(cell_types) > 1) {
              selectInput(
                ns("cell_type_filter_shifts"),
                tags$span("Filter Cell Type / Cluster:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Subsets single-cell or multi-cluster transcriptomic DE tables to a specific cell population.")),
                choices = cell_types, selected = cell_types[1]
              )
            } else {
              NULL
            },
            actionButton(ns("run_shifts_btn"), "Run Shifts Analysis", icon = icon("play"), class = "btn-primary w-100 mt-3")
          )
        )
      } else if (active_tab == "Quadrant Scatter Plot") {
        # Tab 7 settings
        accordion(
          open = c("1. Contrast Settings", "2. Scatter Parameters"), multiple = TRUE,
          get_mo_contrast_panel(ns, choices),
          accordion_panel("2. Scatter Parameters", icon = icon("circle"),
            if (length(cell_types) > 1) {
              selectInput(
                ns("cell_type_filter_quad"),
                tags$span("Filter Cell Type / Cluster:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Subsets single-cell or multi-cluster transcriptomic DE tables to a specific cell population.")),
                choices = cell_types, selected = cell_types[1]
              )
            } else {
              NULL
            },
            checkboxInput(
              ns("quad_show_names"),
              tags$span("Show Lipid Names on Plot", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Displays text labels identifying each lipid class and its associated converting enzyme group directly next to the scatter points.")),
              TRUE
            ),
            sliderInput(
              ns("quad_point_size"),
              tags$span("Point Size:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Adjusts the marker radius of lipid-enzyme pairs on the 4-quadrant co-regulation scatter plot.")),
              3, 10, 6, 1
            ),
            actionButton(ns("run_quadrant_btn"), "Run Quadrant Analysis", icon = icon("play"), class = "btn-primary w-100 mt-3")
          )
        )
      } else if (active_tab == "Coregulation Dashboard") {
        # Tab 8 settings
        accordion(
          open = c("1. Contrast Settings", "2. Coregulation Settings"), multiple = TRUE,
          get_mo_contrast_panel(ns, choices),
          accordion_panel("2. Coregulation Settings", icon = icon("calculator"),
            if (length(cell_types) > 1) {
              selectInput(
                ns("cell_type_filter_coreg"),
                tags$span("Filter Cell Type / Cluster:", bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #6c757d; cursor: pointer;"), "Subsets single-cell or multi-cluster transcriptomic DE tables to a specific cell population before computing Joint Coregulation Scores.")),
                choices = cell_types, selected = cell_types[1]
              )
            } else {
              NULL
            },
            actionButton(ns("run_dashboard_btn"), "Run Dashboard Analysis", icon = icon("play"), class = "btn-primary w-100 mt-3")
          )
        )
      }
      
      tagList(
        ctrls,
        hr(),
        actionButton(ns("show_stats_detail"), tags$span("Show Statistic Detail", 
                     bslib::tooltip(icon("circle-info", style = "margin-left: 5px; color: #1D4ED8; cursor: pointer;"), "Calculates the statistical details underlying the multi-omics integration and displays them in the Statistics Console.")), 
                     icon = icon("arrow-right-long"), class = "btn-info btn-show-stats w-100 mt-3")
      )
    })
    
    # Helper to retrieve active cell type filter dynamically
    active_cell_type <- reactive({
      active_tab <- input$multiomicsTabs
      if (is.null(active_tab)) return("All")
      
      if (active_tab == "Pathway Overlay") {
        input$cell_type_filter %||% "All"
      } else if (active_tab == "Pathway Shifts") {
        input$cell_type_filter_shifts %||% "All"
      } else if (active_tab == "Target Cross-Explorer") {
        input$cell_type_filter_cross %||% "All"
      } else if (active_tab == "Correlation Networks") {
        input$cell_type_filter_net %||% "All"
      } else if (active_tab == "Quadrant Scatter Plot") {
        input$cell_type_filter_quad %||% "All"
      } else if (active_tab == "Coregulation Dashboard") {
        input$cell_type_filter_coreg %||% "All"
      } else {
        "All"
      }
    })
    
    # Filtered gene DE results based on cell type
    filtered_gene_de <- reactive({
      gene_de <- mo_gene_de_results()
      if (is.null(gene_de)) return(NULL)
      
      ct <- active_cell_type()
      if (ct != "All" && "CellType" %in% names(gene_de)) {
        gene_de <- gene_de %>% dplyr::filter(CellType == ct)
      }
      gene_de
    })
    
    # Annotated lipid DE results with standardized columns
    annotated_lipid_de <- reactive({
      lipid_de <- if (!is.null(mo_lipid_de_output())) mo_lipid_de_output()$results else NULL
      if (is.null(lipid_de) || nrow(lipid_de) == 0) {
        lipid_de <- if (is.function(shared_data$de_results)) tryCatch(shared_data$de_results(), error = function(e) NULL) else NULL
      }
      if (is.null(lipid_de) || nrow(lipid_de) == 0) return(NULL)
      
      # Standardize column names
      if ("log2FC" %in% names(lipid_de)) {
        lipid_de$Log2FC <- lipid_de$log2FC
      }
      if ("p_raw" %in% names(lipid_de)) {
        lipid_de$P_Value <- lipid_de$p_raw
        lipid_de$P.Value <- lipid_de$p_raw
      }
      
      # Match subclass if not present (fast lookup via shared_data$annotationData first)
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
      
      if (!"Fold_Change" %in% names(lipid_de)) {
        lipid_de$Fold_Change <- 2^(lipid_de$Log2FC %||% 0)
      }
      if (!"Ref_Abundance" %in% names(lipid_de)) {
        lipid_de$Ref_Abundance <- NA_real_
      }
      if (!"Comp_Abundance" %in% names(lipid_de)) {
        lipid_de$Comp_Abundance <- NA_real_
      }
      
      lipid_de
    })
    

    
    # TAB 3: PATHWAY OVERLAY SERVER LOGIC
    
    buildPathwayOverlayPlot <- reactive({
      input$run_pathway_btn
      withProgress(message = "Multi-Omics Pathway Overlay", value = 0.20, {
      setProgress(value = 0.35, detail = "[35/100] Aligning lipid & enzyme DE fold changes")
      gene_de <- filtered_gene_de()
      lipid_metrics <- annotated_lipid_de()
      contrast <- mo_contrast_info()
      
      if (is.null(lipid_metrics) || is.null(contrast)) {
        return(plot_ly() %>% layout(title = "Please run analysis and select comparison groups."))
      }
      setProgress(value = 0.70, detail = "[70/100] Mapping enzymatic reaction edges & lipid nodes")
      
      agg_method <- input$edge_agg_method %||% "mean"
      edge_w <- input$edge_width %||% 3.5
      show_sig_e <- isTRUE(input$show_sig_edges)
      sig_cutoff <- input$edge_sig_cutoff %||% 0.05
      
      max_abs_gene_fc <- 1.0
      if (!is.null(gene_de) && nrow(gene_de) > 0) {
        edge_vals <- sapply(names(DEFAULT_REACTION_GENES), function(n) resolve_edge_val(n, gene_de, agg_method))
        edge_vals <- edge_vals[is.finite(edge_vals)]
        if (length(edge_vals) > 0) {
          max_abs_gene_fc <- max(abs(edge_vals), na.rm = TRUE)
        }
      }
      if (is.na(max_abs_gene_fc) || max_abs_gene_fc <= 0) max_abs_gene_fc <- 1.0
      
      p <- plot_ly()
      
      # 1. DRAW EDGES
      edge_colors <- c()
      shapes_list <- list()
      for (e in ALL_PATHWAY_EDGES) {
        pos_a <- ALL_PATHWAY_NODES[[e[1]]]
        pos_b <- ALL_PATHWAY_NODES[[e[2]]]
        if (is.null(pos_a) || is.null(pos_b)) next
        
        edge_name <- paste0(e[1], "_", e[2])
        e_val <- resolve_edge_val(edge_name, gene_de, agg_method)
        edge_c <- get_edge_color(e_val, max_abs_gene_fc)
        edge_colors <- c(edge_colors, edge_c)
        
        is_sig <- FALSE
        if (show_sig_e && !is.null(gene_de)) {
          genes <- DEFAULT_REACTION_GENES[[edge_name]]
          gene_rows <- gene_de[toupper(gene_de$Gene) %in% toupper(genes), ]
          if (nrow(gene_rows) > 0) {
            min_fdr <- min(gene_rows$FDR, na.rm = TRUE)
            if (!is.na(min_fdr) && min_fdr <= sig_cutoff) is_sig <- TRUE
          }
        }
        
        dx <- pos_b$x - pos_a$x
        dy <- pos_b$y - pos_a$y
        len <- sqrt(dx^2 + dy^2)
        ux <- dx / len
        uy <- dy / len
        
        offset_start <- 0.7
        offset_end <- 0.7
        x_start <- pos_a$x + offset_start * ux
        y_start <- pos_a$y + offset_start * uy
        x_end <- pos_b$x - offset_end * ux
        y_end <- pos_b$y - offset_end * uy
        
        shapes_list[[length(shapes_list) + 1]] <- list(
          type = "line",
          x0 = x_start, y0 = y_start,
          x1 = x_end, y1 = y_end,
          line = list(color = edge_c, width = if (is_sig) edge_w + 2.0 else edge_w),
          layer = "below"
        )
        
        ax <- x_end - 0.35 * ux
        ay = y_end - 0.35 * uy
        shapes_list[[length(shapes_list) + 1]] <- list(
          type = "path",
          path = sprintf("M %f %f L %f %f L %f %f Z", x_end, y_end, ax + 0.18*(-uy), ay + 0.18*ux, ax - 0.18*(-uy), ay - 0.18*ux),
          fillcolor = edge_c, line = list(color = edge_c),
          layer = "below"
        )
      }
      
      # 2. DRAW NODES
      node_xs <- c()
      node_ys <- c()
      node_colors <- c()
      hover_texts <- c()
      label_annotations <- list()
      
      max_abs_lipid_fc <- max(abs(lipid_metrics$Log2FC), na.rm = TRUE)
      if (is.na(max_abs_lipid_fc) || max_abs_lipid_fc <= 0) max_abs_lipid_fc <- 1.0
      
      for (n in names(ALL_PATHWAY_NODES)) {
        pos <- ALL_PATHWAY_NODES[[n]]
        node_xs <- c(node_xs, pos$x)
        node_ys <- c(node_ys, pos$y)
        
        # Find matching lipid class metrics
        subclasses <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == n]
        matched_metrics <- lipid_metrics[lipid_metrics$Subclass %in% subclasses, ]
        has_lipid_data <- nrow(matched_metrics) > 0
        
        lipid_fc_val <- if (has_lipid_data) mean(matched_metrics$Log2FC, na.rm = TRUE) else 0
        p_val <- if (has_lipid_data) min(matched_metrics$P_Value, na.rm = TRUE) else NA_real_
        ref_abund <- if (has_lipid_data) mean(matched_metrics$Ref_Abundance, na.rm = TRUE) else 0
        comp_abund <- if (has_lipid_data) mean(matched_metrics$Comp_Abundance, na.rm = TRUE) else 0
        
        node_colors <- c(node_colors, lipid_fc_val)
        hover_texts <- c(hover_texts, paste0(
          "<b>", pos$label, "</b><br>",
          "Abundance Log2FC: ", if (has_lipid_data) sprintf("%+.3f", lipid_fc_val) else "No data", "<br>",
          "Min P-value: ", if (is.na(p_val)) "N/A" else sprintf("%.4g", p_val), "<br>",
          "Mean Ref Abund: ", if (has_lipid_data) round(ref_abund, 1) else "N/A", "<br>",
          "Mean Comp Abund: ", if (has_lipid_data) round(comp_abund, 1) else "N/A"
        ))
        
        r_fc <- 0.55
        fill_c <- get_edge_color(lipid_fc_val, max_abs_lipid_fc)
        
        shapes_list[[length(shapes_list) + 1]] <- list(
          type = "circle",
          x0 = pos$x - r_fc, x1 = pos$x + r_fc,
          y0 = pos$y - r_fc, y1 = pos$y + r_fc,
          line = list(color = if (has_lipid_data) "black" else "gray", width = 1.5, dash = if (has_lipid_data) "solid" else "dash"),
          fillcolor = if (has_lipid_data) fill_c else "rgba(240,240,240,0.8)",
          layer = "above"
        )
        
        label_annotations[[length(label_annotations) + 1]] <- list(
          x = pos$lx, y = pos$ly, text = paste0("<b>", pos$label, "</b>"), showarrow = FALSE,
          font = list(size = 13, color = if (has_lipid_data) "black" else "gray"),
          xanchor = "left", yanchor = "middle"
        )
      }
      
      p <- p %>% add_trace(
        x = node_xs, y = node_ys,
        type = "scatter", mode = "markers",
        marker = list(size = 25, opacity = 0, color = node_colors, colorscale = "RdBu", reversescale = TRUE, cmin = -max_abs_lipid_fc, cmax = max_abs_lipid_fc),
        text = hover_texts, hoverinfo = "text", showlegend = FALSE
      )
      
      # Enzyme scale colorbar
      p <- p %>% add_trace(
        x = c(NA), y = c(NA),
        type = "scatter", mode = "markers",
        marker = list(
          color = c(0),
          colorscale = list(c(0, "#1f77b4"), c(0.5, "#f7f7f7"), c(1, "#d62728")),
          cmin = -max_abs_gene_fc, cmax = max_abs_gene_fc,
          showscale = TRUE,
          colorbar = list(
            title = list(text = "Enzyme Log2FC", font = list(size = 12)),
            tickfont = list(size = 10),
            len = 0.5, y = 0.5
          )
        ),
        showlegend = FALSE, hoverinfo = "none"
      )
      
      x_range <- c(min(node_xs) - 4.0, max(node_xs) + 4.0)
      y_range <- c(min(node_ys) - 4.0, max(node_ys) + 4.0)
      
      contrast_details <- get_mo_plot_subtitle(contrast)
      p <- p %>% layout(
        title = list(text = paste0("Multi-Omics Metabolic Pathway Overlay<br><sub>", contrast_details, "</sub>"), font = list(size = 13)),
        xaxis = list(range = x_range, scaleanchor = "y", scaleratio = 1, showgrid = FALSE, zeroline = FALSE, visible = FALSE),
        yaxis = list(range = y_range, showgrid = FALSE, zeroline = FALSE, visible = FALSE),
        shapes = shapes_list,
        annotations = label_annotations,
        margin = list(l = 20, r = 20, t = 75, b = 20)
      )
      
      setProgress(value = 1.0, detail = "[100/100] Pathway overlay ready.")
      p
      })
    })
    
    output$overlayPlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_mo_overlay %||% 700))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("overlayPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$shiftsLipidPlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_mo_shifts_lipid %||% 460))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("pathwayLipidBarPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$shiftsGenePlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_mo_shifts_gene %||% 480))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("pathwayGeneBarPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$quadrantPlotContainerUI <- renderUI({
      h_px <- sprintf("%dpx", as.integer(input$plot_height_mo_quadrant %||% 650))
      shinyjqui::jqui_resizable(
        plotlyOutput(ns("quadrantPlot"), height = h_px),
        options = list(handles = "s, se")
      )
    })

    output$overlayPlot <- renderPlotly({
      buildPathwayOverlayPlot()
    })
    
    output$overlayCaptionUI <- renderUI({
      ct <- active_cell_type()
      contrast <- mo_contrast_info()
      comp_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$comp, collapse = ", ")) else "Comparison"
      ref_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$ref, collapse = ", ")) else "Reference"
      agg_method <- toupper(input$edge_agg_method %||% "mean")
      sig_cutoff <- input$edge_sig_cutoff %||% 0.05
      lipid_de <- annotated_lipid_de()
      n_lipids <- if (!is.null(lipid_de)) sum(lipid_de$Subclass %in% names(REVERSE_CLASS_MAP)) else 0L
      n_reactions <- length(DEFAULT_REACTION_GENES)
      
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Circular lipid class nodes display the arithmetic mean Log2 Fold Change (%s vs. %s) across %d mapped species, while directed biochemical conversion arrows display the %s transcriptional Log2 Fold Change across curated catalytic enzyme orthologs (%d canonical reactions; solid high-contrast arrows indicate minimum enzyme Benjamini-Hochberg FDR <= %.2f; active cluster filter: %s).",
          comp_name, ref_name, as.integer(n_lipids), agg_method, as.integer(n_reactions), as.numeric(sig_cutoff), clean_plot_label(ct)
        )
      )
    })

    output$shifts_lipid_stat_note <- renderUI({
      shifts <- pathway_shifts_data()
      contrast <- mo_contrast_info()
      comp_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$comp, collapse = ", ")) else "Comparison"
      ref_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$ref, collapse = ", ")) else "Reference"
      pw_name <- clean_plot_label(input$shift_pathway_select %||% "Glycerophospholipid")
      n_cls <- if (!is.null(shifts) && !is.null(shifts$lipids)) nrow(shifts$lipids) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Horizontal bars display the class-level arithmetic mean Log2 Fold Change (%s vs. %s) across detected lipid species within %d mapped lipid subclasses of the %s pathway (red = net accumulation, blue = net depletion).",
          comp_name, ref_name, as.integer(n_cls), pw_name
        )
      )
    })

    output$shifts_gene_stat_note <- renderUI({
      shifts <- pathway_shifts_data()
      contrast <- mo_contrast_info()
      comp_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$comp, collapse = ", ")) else "Comparison"
      ref_name <- if (!is.null(contrast)) clean_plot_label(paste(contrast$ref, collapse = ", ")) else "Reference"
      pw_name <- clean_plot_label(input$shift_pathway_select %||% "Glycerophospholipid")
      n_genes <- if (!is.null(shifts) && !is.null(shifts$genes)) nrow(shifts$genes) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Horizontal bars display transcriptional Log2 Fold Changes (%s vs. %s) for %d curated biosynthetic, remodeling, and catabolic enzyme genes in the %s pathway, evaluated via two-sided Welch's t-test with Benjamini-Hochberg FDR control.",
          comp_name, ref_name, as.integer(n_genes), pw_name
        )
      )
    })

    output$shifts_alignment_stat_note <- renderUI({
      df_edges <- pathway_alignment_edges_df()
      n_edges <- if (!is.null(df_edges)) nrow(df_edges) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Reaction alignment table ranks %d precursor-to-product enzymatic conversions by absolute Joint Coregulation Score, defined as JCS = (Product_Log2FC - Precursor_Log2FC) * Enzyme_Log2FC.",
          as.integer(n_edges)
        )
      )
    })
    
    # TAB 4: PATHWAY SHIFTS SERVER LOGIC (supports all 7 Global + Mediator pathways)
    pathway_shifts_data <- reactive({
      input$run_shifts_btn
      withProgress(message = "Multi-Omics Pathway Shifts", value = 0.30, {
      setProgress(value = 0.45, detail = "[45/100] Summarizing lipid class & enzyme shifts")
      lipid_de <- annotated_lipid_de()
      gene_de <- filtered_gene_de()
      selected_pathway <- input$shift_pathway_select %||% "Glycerophospholipid"
      mode <- tryCatch(shared_data$analysisMode(), error = function(e) "Combined Atlas") %||% "Combined Atlas"
      
      if (is.null(lipid_de) || is.null(gene_de) || nrow(lipid_de) == 0 || nrow(gene_de) == 0) {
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
        anno_all$subclass[matched_idx],
        REVERSE_CLASS_MAP
      )
      
      lipid_de_pathway <- lipid_de %>%
        filter(ClassMapped %in% target_classes)
      
      if (nrow(lipid_de_pathway) == 0) {
        lipid_summary <- data.frame(ClassMapped = character(0), Mean_Log2FC = numeric(0), Min_PVal = numeric(0), N_Species = integer(0), stringsAsFactors = FALSE)
      } else {
        lipid_summary <- lipid_de_pathway %>%
          group_by(ClassMapped) %>%
          summarise(
            Mean_Log2FC = mean(Log2FC, na.rm = TRUE),
            Min_PVal = min(P_Value, na.rm = TRUE),
            N_Species = n(),
            .groups = "drop"
          )
      }
      
      target_genes <- get_pathway_genes(selected_pathway, mode)
      
      gene_summary <- gene_de %>%
        filter(toupper(Gene) %in% toupper(target_genes)) %>%
        dplyr::select(Gene, Log2FC, FDR, tidyselect::any_of(c("PValue", "P_Value"))) %>%
        distinct(Gene, .keep_all = TRUE)
      
      setProgress(value = 1.0, detail = "[100/100] Pathway shifts ready.")
      list(
        lipids = lipid_summary,
        genes = gene_summary,
        pathway = selected_pathway
      )
      })
    })
    
    output$pathwayLipidBarPlot <- renderPlotly({
      shifts <- pathway_shifts_data()
      if (is.null(shifts) || nrow(shifts$lipids) == 0) {
        return(plot_ly() %>% layout(title = "No mapped lipids found for this pathway."))
      }
      
      df <- shifts$lipids %>% arrange(Mean_Log2FC)
      df$ClassDisplay <- clean_plot_label(df$ClassMapped)
      df$ClassDisplay <- factor(df$ClassDisplay, levels = unique(df$ClassDisplay))
      
      contrast <- mo_contrast_info()
      contrast_details <- clean_plot_label(get_mo_plot_subtitle(contrast))
      
      p <- ggplot(df, aes(x = ClassDisplay, y = Mean_Log2FC, fill = Mean_Log2FC)) +
        geom_bar(stat = "identity", width = 0.6, color = "#1e293b", linewidth = 0.25) +
        scale_fill_gradient2(low = "#2166AC", mid = "#F7F7F7", high = "#B2182B", midpoint = 0) +
        coord_flip() +
        labs(x = NULL, y = "Mean Log2 Fold Change") +
        theme_minimal(base_size = 12) +
        theme(legend.position = "none")
      
      ggplotly(p) %>% layout(
        title = list(
          text = paste0("Lipid Class Shifts<br><sub>", contrast_details, "</sub>"),
          font = list(size = 12)
        ),
        margin = list(t = 60)
      )
    })
    
    output$pathwayGeneBarPlot <- renderPlotly({
      shifts <- pathway_shifts_data()
      if (is.null(shifts) || nrow(shifts$genes) == 0) {
        return(plot_ly() %>% layout(title = "No mapped enzyme genes found for this pathway."))
      }
      
      df <- shifts$genes %>% arrange(Log2FC)
      df$GeneDisplay <- clean_plot_label(df$Gene)
      df$GeneDisplay <- factor(df$GeneDisplay, levels = unique(df$GeneDisplay))
      
      contrast <- mo_contrast_info()
      contrast_details <- clean_plot_label(get_mo_plot_subtitle(contrast))
      
      p <- ggplot(df, aes(x = GeneDisplay, y = Log2FC, fill = Log2FC)) +
        geom_bar(stat = "identity", width = 0.6, color = "#1e293b", linewidth = 0.25) +
        scale_fill_gradient2(low = "#2166AC", mid = "#F7F7F7", high = "#B2182B", midpoint = 0) +
        coord_flip() +
        labs(x = NULL, y = "Enzyme Gene Log2FC") +
        theme_minimal(base_size = 12) +
        theme(legend.position = "none")
      
      ggplotly(p) %>% layout(
        title = list(
          text = paste0("Enzyme Gene Shifts<br><sub>", contrast_details, "</sub>"),
          font = list(size = 12)
        ),
        margin = list(t = 60)
      )
    })
    
    pathway_alignment_edges_df <- reactive({
      shifts <- pathway_shifts_data()
      if (is.null(shifts)) return(NULL)
      
      pathway <- shifts$pathway
      mode <- tryCatch(shared_data$analysisMode(), error = function(e) "Combined Atlas") %||% "Combined Atlas"
      pathway_classes <- get_pathway_lipid_classes(pathway, mode)
      active_rx_map <- if (exists("MEDIATOR_REACTION_GENES_REF")) c(DEFAULT_REACTION_GENES, MEDIATOR_REACTION_GENES_REF) else DEFAULT_REACTION_GENES
      
      edges <- list()
      for (edge_name in names(active_rx_map)) {
        parts <- strsplit(edge_name, "_")[[1]]
        if (length(parts) < 2) next
        pre_c <- parts[1]
        prod_c <- paste(parts[-1], collapse = "_")
        
        if (pre_c %in% pathway_classes || prod_c %in% pathway_classes) {
          genes <- active_rx_map[[edge_name]]
          gene_rows <- shifts$genes %>% filter(toupper(Gene) %in% toupper(genes))
          
          fc_a <- shifts$lipids$Mean_Log2FC[shifts$lipids$ClassMapped == pre_c][1] %||% NA_real_
          fc_b <- shifts$lipids$Mean_Log2FC[shifts$lipids$ClassMapped == prod_c][1] %||% NA_real_
          
          if (nrow(gene_rows) > 0) {
            for (g in seq_len(nrow(gene_rows))) {
              gr <- gene_rows[g, ]
              precursor_fc <- if (is.na(fc_a)) 0 else fc_a
              product_fc <- if (is.na(fc_b)) 0 else fc_b
              delta_lipid <- product_fc - precursor_fc
              jcs <- delta_lipid * gr$Log2FC
              
              edges[[length(edges) + 1]] <- data.frame(
                Precursor = clean_plot_label(pre_c),
                `Precursor Log2FC` = fc_a,
                Product = clean_plot_label(prod_c),
                `Product Log2FC` = fc_b,
                `Reaction Enzyme` = gr$Gene,
                `Enzyme Log2FC` = gr$Log2FC,
                `Enzyme FDR` = gr$FDR,
                `Joint Coregulation Score` = jcs,
                check.names = FALSE,
                stringsAsFactors = FALSE
              )
            }
          }
        }
      }
      if (length(edges) == 0) return(NULL)
      do.call(rbind, edges) %>%
        arrange(desc(abs(`Joint Coregulation Score`)))
    })

    output$pathwayAlignmentTable <- DT::renderDataTable({
      df_edges <- pathway_alignment_edges_df()
      if (is.null(df_edges) || nrow(df_edges) == 0) {
        return(DT::datatable(data.frame(Message = "No reaction alignments found for this pathway.")))
      }
      DT::datatable(df_edges,
                    options = list(pageLength = 6, dom = "ltp"),
                    rownames = FALSE) %>%
        DT::formatRound(columns = c("Precursor Log2FC", "Product Log2FC", "Enzyme Log2FC", "Enzyme FDR", "Joint Coregulation Score"), digits = 3)
    })
    
    # TAB 7: QUADRANT SCATTER PLOT SERVER LOGIC
    quadrant_data <- reactive({
      input$run_quadrant_btn
      withProgress(message = "Multi-Omics Quadrant Plot", value = 0.30, {
      setProgress(value = 0.50, detail = "[50/100] Pairing lipid products & lead reaction enzymes")
      lipid_de <- annotated_lipid_de()
      gene_de <- filtered_gene_de()
      
      if (is.null(lipid_de) || is.null(gene_de) || nrow(lipid_de) == 0 || nrow(gene_de) == 0) {
        return(NULL)
      }
      
      gene_de_upper <- gene_de
      gene_de_upper$Gene_Upper <- toupper(gene_de_upper$Gene)
      
      quad_list <- list()
      for (e in names(DEFAULT_REACTION_GENES)) {
        parts <- strsplit(e, "_")[[1]]
        precursor <- parts[1]
        product <- parts[2]
        
        subclass_pre <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == precursor]
        subclass_prod <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == product]
        
        lipids_a <- lipid_de[lipid_de$Subclass %in% subclass_pre, ]
        lipids_b <- lipid_de[lipid_de$Subclass %in% subclass_prod, ]
        
        if (nrow(lipids_b) > 0) {
          genes <- DEFAULT_REACTION_GENES[[e]]
          genes_upper <- toupper(genes)
          gene_rows <- gene_de_upper[gene_de_upper$Gene_Upper %in% genes_upper, ]
          
          if (nrow(gene_rows) > 0) {
            lead_gene_row <- gene_rows[which.min(gene_rows$FDR), ]
            for (j in seq_len(nrow(lipids_b))) {
              lip <- lipids_b[j, ]
              quad_list[[length(quad_list) + 1]] <- data.frame(
                Lipid = lip$Lipid_Name,
                Lipid_FC = lip$Log2FC,
                Lipid_Pval = lip$P_Value,
                Gene = lead_gene_row$Gene,
                Gene_FC = lead_gene_row$Log2FC,
                Gene_FDR = lead_gene_row$FDR,
                Reaction = gsub("_", " -> ", e),
                stringsAsFactors = FALSE
              )
            }
          }
        }
      }
      
      setProgress(value = 1.0, detail = "[100/100] Quadrant co-regulation ready.")
      if (length(quad_list) == 0) return(NULL)
      do.call(rbind, quad_list)
      })
    })
    
    output$quadrantPlot <- renderPlotly({
      df <- quadrant_data()
      if (is.null(df)) {
        return(ggplotly(generate_empty_plot_message("No quadrant alignment available. Check input datasets.")))
      }
      
      show_names <- isTRUE(input$quad_show_names)
      pt_size <- input$quad_point_size %||% 6
      df$LipidDisplay <- clean_plot_label(df$Lipid)
      
      contrast <- mo_contrast_info()
      contrast_details <- clean_plot_label(get_mo_plot_subtitle(contrast))
      
      p <- ggplot(df, aes(x = Lipid_FC, y = Gene_FC)) +
        geom_hline(yintercept = 0, linetype = "dashed", color = "gray") +
        geom_vline(xintercept = 0, linetype = "dashed", color = "gray") +
        geom_point(aes(color = Reaction, text = paste("Lipid:", LipidDisplay, "<br>Gene:", Gene, "<br>Reaction:", Reaction, "<br>Lipid Log2FC:", round(Lipid_FC, 2), "<br>Gene Log2FC:", round(Gene_FC, 2))), size = pt_size) +
        labs(
          x = "Lipid Product Log2 Fold Change",
          y = "Converting Enzyme Gene Log2 Fold Change"
        ) +
        theme_minimal(base_size = 12)
      
      if (show_names) {
        p <- p + geom_text(aes(label = LipidDisplay), check_overlap = TRUE, size = 3, vjust = 1.5)
      }
      
      ggplotly(p, tooltip = "text") %>% layout(
        title = list(
          text = paste0("Multi-Omics Quadrant Plot<br><sub>", contrast_details, "</sub>"),
          font = list(size = 12)
        ),
        margin = list(t = 60)
      )
    })
    
    output$quadrantCaptionUI <- renderUI({
      df <- quadrant_data()
      if (is.null(df)) return(NULL)
      
      q1 <- sum(df$Lipid_FC > 0 & df$Gene_FC > 0)
      q2 <- sum(df$Lipid_FC < 0 & df$Gene_FC > 0)
      q3 <- sum(df$Lipid_FC < 0 & df$Gene_FC < 0)
      q4 <- sum(df$Lipid_FC > 0 & df$Gene_FC < 0)
      
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "4-quadrant co-regulation map pairs each detected lipid product Log2FC (X-axis) with the transcriptional Log2FC of its most statistically significant converting enzyme (Y-axis, selected by lowest BH-FDR): Q1 Concordant Up (+/+): %d pairs | Q3 Concordant Down (-/-): %d pairs | Q2/Q4 Discordant / Feedback Buffering: %d pairs.",
          as.integer(q1), as.integer(q3), as.integer(q2 + q4)
        )
      )
    })

    output$coreg_stat_note <- renderUI({
      df_ind <- lipid_indices_data()
      df_trg <- targeted_coreg_data()
      n_ind <- if (!is.null(df_ind)) nrow(df_ind) else 0L
      n_trg <- if (!is.null(df_trg)) nrow(df_trg) else 0L
      shiny::div(
        style = "font-size: 0.82rem; color: #495057; background-color: #f8f9fa; border-left: 3px solid #0072B2; padding: 8px 12px; margin-top: 10px; border-radius: 4px; line-height: 1.45;",
        shiny::tags$strong("Statistical & Methodological Note: "),
        sprintf(
          "Joint Coregulation Score is computed as JCS = Lipid_Log2FC * Gene_Log2FC * Direction, where Direction = +1 for anabolic synthases/desaturases/elongases and -1 for catabolic lipases (PLA2, LIPE, PNPLA2), across %d composite organelle lipid indices and %d top-ranked lipid-enzyme pairs.",
          as.integer(n_ind), as.integer(n_trg)
        )
      )
    })
    
    # TAB 8: COREGULATION DASHBOARD SERVER LOGIC
    output$coregConditionInfoUI <- renderUI({
      contrast <- mo_contrast_info()
      if (is.null(contrast)) {
        return(tags$p(class="text-danger fw-bold", "No active contrast selected. Please run analysis in sidebar first."))
      }
      tags$div(
        tags$p(tags$strong("Selected Contrast:"), clean_plot_label(contrast$str)),
        tags$p(tags$strong("Comparison Cohort(s):"), clean_plot_label(paste(contrast$comp, collapse = ", "))),
        tags$p(tags$strong("Reference Cohort(s):"), clean_plot_label(paste(contrast$ref, collapse = ", ")))
      )
    })
    
    # Processed organelle ratios and primary regulator gene fold changes
    lipid_indices_data <- reactive({
      input$run_dashboard_btn
      withProgress(message = "Multi-Omics Coregulation Dashboard", value = 0.35, {
      setProgress(value = 0.65, detail = "[65/100] Computing organelle indices & Joint Coregulation Scores")
      lipid_de <- annotated_lipid_de()
      gene_de <- filtered_gene_de()
      species <- input$nomenclature_species %||% "mouse"
      
      if (is.null(lipid_de) || is.null(gene_de) || nrow(lipid_de) == 0 || nrow(gene_de) == 0) {
        return(NULL)
      }
      
      anno <- tryCatch(shared_data$annotationData(), error = function(e) NULL)
      lipid_de_joined <- lipid_de
      if (!is.null(anno)) {
        lipid_de_joined <- lipid_de %>% left_join(anno, by = "Lipid_Name")
      }
      
      # 1. Plasmalogen-to-Ether Index
      pe_p <- lipid_de_joined[lipid_de_joined$Subclass.x %in% c("GP_PE_P", "PE-P", "PE(P-)") | grepl("P-", lipid_de_joined$Lipid_Name), ]
      pe_o <- lipid_de_joined[lipid_de_joined$Subclass.x %in% c("GP_PE_E", "PE-O", "PE(O-)") | grepl("O-", lipid_de_joined$Lipid_Name), ]
      p_fc <- if(nrow(pe_p) > 0) mean(pe_p$Log2FC, na.rm = TRUE) else 0
      o_fc <- if(nrow(pe_o) > 0) mean(pe_o$Log2FC, na.rm = TRUE) else 0
      plas_ether_index_fc <- p_fc - o_fc
      
      tmem_gene <- adjust_gene_symbol("TMEM189", species)
      tmem_de <- gene_de[gene_de$Gene == tmem_gene, ]
      tmem_fc <- if(nrow(tmem_de) > 0) tmem_de$Log2FC[1] else NA_real_
      tmem_pval <- if(nrow(tmem_de) > 0) tmem_de$FDR[1] else NA_real_
      tmem_score <- if(!is.na(tmem_fc)) plas_ether_index_fc * tmem_fc else NA_real_
      
      # 2. Dihydroceramide-to-Ceramide Index
      cer_dh <- lipid_de_joined[lipid_de_joined$Subclass.x %in% c("SP_Cer_dh", "dhCer") | grepl("dhCer", lipid_de_joined$Lipid_Name), ]
      cer_m <- lipid_de_joined[lipid_de_joined$Subclass.x %in% c("SP_Cer", "Cer") | (grepl("Cer", lipid_de_joined$Lipid_Name) & !grepl("dhCer", lipid_de_joined$Lipid_Name)), ]
      dh_fc <- if(nrow(cer_dh) > 0) mean(cer_dh$Log2FC, na.rm = TRUE) else 0
      m_fc <- if(nrow(cer_m) > 0) mean(cer_m$Log2FC, na.rm = TRUE) else 0
      cer_index_fc <- m_fc - dh_fc
      
      degs_gene <- adjust_gene_symbol("DEGS1", species)
      degs_de <- gene_de[gene_de$Gene == degs_gene, ]
      degs_fc <- if(nrow(degs_de) > 0) degs_de$Log2FC[1] else NA_real_
      degs_pval <- if(nrow(degs_de) > 0) degs_de$FDR[1] else NA_real_
      degs_score <- if(!is.na(degs_fc)) cer_index_fc * degs_fc else NA_real_
      
      # 3. Desaturation Index (PUFA)
      if ("Total_DB" %in% names(lipid_de_joined)) {
        pufa_df <- lipid_de_joined[lipid_de_joined$Total_DB >= 2, ]
        sfa_df <- lipid_de_joined[lipid_de_joined$Total_DB == 0, ]
      } else {
        pufa_df <- lipid_de_joined[grepl(":\\d+", lipid_de_joined$Lipid_Name) & !grepl(":0", lipid_de_joined$Lipid_Name) & !grepl(":1", lipid_de_joined$Lipid_Name), ]
        sfa_df <- lipid_de_joined[grepl(":0", lipid_de_joined$Lipid_Name), ]
      }
      pufa_fc <- if(nrow(pufa_df) > 0) mean(pufa_df$Log2FC, na.rm = TRUE) else 0
      sfa_fc <- if(nrow(sfa_df) > 0) mean(sfa_df$Log2FC, na.rm = TRUE) else 0
      desat_index_fc <- pufa_fc - sfa_fc
      
      fads_gene <- adjust_gene_symbol("FADS1", species)
      fads_de <- gene_de[gene_de$Gene == fads_gene, ]
      fads_fc <- if(nrow(fads_de) > 0) fads_de$Log2FC[1] else NA_real_
      fads_pval <- if(nrow(fads_de) > 0) fads_de$FDR[1] else NA_real_
      desat_score <- if(!is.na(fads_fc)) desat_index_fc * fads_fc else NA_real_
      
      # 4. SCD Desaturation Index (MUFA/SFA)
      if ("Total_DB" %in% names(lipid_de_joined)) {
        mufa_df <- lipid_de_joined[lipid_de_joined$Total_DB == 1, ]
      } else {
        mufa_df <- lipid_de_joined[grepl(":1", lipid_de_joined$Lipid_Name), ]
      }
      mufa_fc <- if(nrow(mufa_df) > 0) mean(mufa_df$Log2FC, na.rm = TRUE) else 0
      scd_index_fc <- mufa_fc - sfa_fc
      
      scd_gene <- adjust_gene_symbol(if (species == "mouse") "Scd1" else "SCD", species)
      scd_de <- gene_de[gene_de$Gene == scd_gene, ]
      scd_fc <- if(nrow(scd_de) > 0) scd_de$Log2FC[1] else NA_real_
      scd_pval <- if(nrow(scd_de) > 0) scd_de$FDR[1] else NA_real_
      scd_score <- if(!is.na(scd_fc)) scd_index_fc * scd_fc else NA_real_
      
      # 5. Elongase 6 Index (C18 / C16)
      if ("Total_Carbons" %in% names(lipid_de_joined)) {
        c18_df <- lipid_de_joined[lipid_de_joined$Total_Carbons == 18, ]
        c16_df <- lipid_de_joined[lipid_de_joined$Total_Carbons == 16, ]
      } else {
        c18_df <- lipid_de_joined[grepl("18:\\d+", lipid_de_joined$Lipid_Name), ]
        c16_df <- lipid_de_joined[grepl("16:\\d+", lipid_de_joined$Lipid_Name), ]
      }
      c18_fc <- if(nrow(c18_df) > 0) mean(c18_df$Log2FC, na.rm = TRUE) else 0
      c16_fc <- if(nrow(c16_df) > 0) mean(c16_df$Log2FC, na.rm = TRUE) else 0
      elo6_index_fc <- c18_fc - c16_fc
      
      elovl6_gene <- adjust_gene_symbol("ELOVL6", species)
      elovl6_de <- gene_de[gene_de$Gene == elovl6_gene, ]
      elovl6_fc <- if(nrow(elovl6_de) > 0) elovl6_de$Log2FC[1] else NA_real_
      elovl6_pval <- if(nrow(elovl6_de) > 0) elovl6_de$FDR[1] else NA_real_
      elo6_score <- if(!is.na(elovl6_fc)) elo6_index_fc * elovl6_fc else NA_real_
      
      # 6. VLCFA Synthesis Index (VLCFA / LCFA)
      if ("Total_Carbons" %in% names(lipid_de_joined)) {
        vlcfa_df <- lipid_de_joined[lipid_de_joined$Total_Carbons >= 20, ]
        lcfa_df <- lipid_de_joined[lipid_de_joined$Total_Carbons <= 18, ]
      } else {
        vlcfa_df <- lipid_de_joined[grepl("20:\\d+|22:\\d+|24:\\d+", lipid_de_joined$Lipid_Name), ]
        lcfa_df <- lipid_de_joined[!grepl("20:\\d+|22:\\d+|24:\\d+", lipid_de_joined$Lipid_Name), ]
      }
      vlcfa_fc <- if(nrow(vlcfa_df) > 0) mean(vlcfa_df$Log2FC, na.rm = TRUE) else 0
      lcfa_fc <- if(nrow(lcfa_df) > 0) mean(lcfa_df$Log2FC, na.rm = TRUE) else 0
      vlcfa_index_fc <- vlcfa_fc - lcfa_fc
      
      elovl1_gene <- adjust_gene_symbol("ELOVL1", species)
      elovl1_de <- gene_de[gene_de$Gene == elovl1_gene, ]
      elovl1_fc <- if(nrow(elovl1_de) > 0) elovl1_de$Log2FC[1] else NA_real_
      elovl1_pval <- if(nrow(elovl1_de) > 0) elovl1_de$FDR[1] else NA_real_
      vlcfa_score <- if(!is.na(elovl1_fc)) vlcfa_index_fc * elovl1_fc else NA_real_
      
      # 7. De Novo Lipogenesis (Total TG + DG)
      tg_dg_df <- lipid_de_joined[lipid_de_joined$Subclass.x %in% c("GL_TAG", "GL_DAG", "TG", "DG", "TAG", "DAG"), ]
      tg_dg_fc <- if(nrow(tg_dg_df) > 0) mean(tg_dg_df$Log2FC, na.rm = TRUE) else 0
      
      srebf1_gene <- adjust_gene_symbol("SREBF1", species)
      srebf1_de <- gene_de[gene_de$Gene == srebf1_gene, ]
      srebf1_fc <- if(nrow(srebf1_de) > 0) srebf1_de$Log2FC[1] else NA_real_
      srebf1_pval <- if(nrow(srebf1_de) > 0) srebf1_de$FDR[1] else NA_real_
      srebf_score <- if(!is.na(srebf1_fc)) tg_dg_fc * srebf1_fc else NA_real_
      
      df_indices <- data.frame(
        `Derived Index` = c(
          "Plasmalogen Ratio (PE-P/PE-O)", 
          "Ceramide Desaturation (Cer/dhCer)", 
          "Desaturation Index (PUFA/SFA)",
          "SCD Desaturation Index (MUFA/SFA)",
          "Elongation Index (C18/C16)",
          "VLCFA Synthesis (VLCFA/LCFA)",
          "De Novo Lipogenesis (TG+DG)"
        ),
        `Index Log2FC` = c(plas_ether_index_fc, cer_index_fc, desat_index_fc, scd_index_fc, elo6_index_fc, vlcfa_index_fc, tg_dg_fc),
        `Primary Regulator Gene` = c(tmem_gene, degs_gene, fads_gene, scd_gene, elovl6_gene, elovl1_gene, srebf1_gene),
        `Gene Log2FC` = c(tmem_fc, degs_fc, fads_fc, scd_fc, elovl6_fc, elovl1_fc, srebf1_fc),
        `Gene FDR` = c(tmem_pval, degs_pval, fads_pval, scd_pval, elovl6_pval, elovl1_pval, srebf1_pval),
        `Coregulation Score (JCS)` = c(tmem_score, degs_score, desat_score, scd_score, elo6_score, vlcfa_score, srebf_score),
        check.names = FALSE,
        stringsAsFactors = FALSE
      )
      
      setProgress(value = 1.0, detail = "[100/100] Coregulation indices ready.")
      df_indices
      })
    })
    
    output$lipidIndicesTable <- DT::renderDataTable({
      df_indices <- lipid_indices_data()
      if (is.null(df_indices)) {
        return(DT::datatable(data.frame(Message = "Please click 'Run Dashboard Analysis' in the sidebar to calculate results.")))
      }
      
      DT::datatable(df_indices, 
                    options = list(dom = 't', ordering = FALSE),
                    rownames = FALSE) %>%
        DT::formatRound(columns = c("Index Log2FC", "Gene Log2FC", "Gene FDR", "Coregulation Score (JCS)"), digits = 3)
    })
    
    targeted_coreg_data <- reactive({
      input$run_dashboard_btn
      lipid_de <- annotated_lipid_de()
      gene_de <- filtered_gene_de()
      species <- input$nomenclature_species %||% "mouse"
      
      if (is.null(lipid_de) || is.null(gene_de) || nrow(lipid_de) == 0 || nrow(gene_de) == 0) {
        return(NULL)
      }
      
      gene_de_upper <- gene_de
      gene_de_upper$Gene_Upper <- toupper(gene_de_upper$Gene)
      
      target_lipids <- lipid_de %>%
        dplyr::filter(!is.na(Log2FC)) %>%
        dplyr::arrange(P.Value) %>%
        head(40)
      
      targeted_mapped <- data.frame(
        Lipid = character(),
        Subclass = character(),
        `Lipid Log2FC` = numeric(),
        `Lipid P-Value` = numeric(),
        Gene = character(),
        `Gene Log2FC` = numeric(),
        `Gene FDR` = numeric(),
        `Reaction Type` = character(),
        `Coregulation Score (JCS)` = numeric(),
        check.names = FALSE,
        stringsAsFactors = FALSE
      )
      
      for (i in seq_len(nrow(target_lipids))) {
        lip <- target_lipids[i, ]
        lip_name <- clean_plot_label(lip$Lipid_Name)
        lip_class <- clean_plot_label(lip$Subclass)
        lip_fc <- lip$Log2FC
        lip_pval <- lip$P.Value
        
        for (e in names(DEFAULT_REACTION_GENES)) {
          parts <- strsplit(e, "_")[[1]]
          precursor_class <- parts[1]
          product_class <- parts[2]
          
          subclasses <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP %in% c(precursor_class, product_class)]
          if (lip$Subclass %in% subclasses) {
            genes <- DEFAULT_REACTION_GENES[[e]]
            genes_upper <- toupper(genes)
            
            gene_rows <- gene_de_upper[gene_de_upper$Gene_Upper %in% genes_upper, ]
            if (nrow(gene_rows) > 0) {
              lead_gene_row <- gene_rows[which.min(gene_rows$FDR), ]
              lead_gene <- lead_gene_row$Gene
              lead_gene_fc <- lead_gene_row$Log2FC
              lead_gene_fdr <- lead_gene_row$FDR
              
              is_catabolic <- any(grepl("PLA2", lead_gene_row$Gene_Upper) | grepl("LIPE", lead_gene_row$Gene_Upper) | grepl("PNPLA2", lead_gene_row$Gene_Upper))
              direction <- if (is_catabolic) -1 else 1
              
              jcs_score <- lip_fc * lead_gene_fc * direction
              
              targeted_mapped <- add_row(targeted_mapped,
                Lipid = lip_name,
                Subclass = lip_class,
                `Lipid Log2FC` = lip_fc,
                `Lipid P-Value` = lip_pval,
                Gene = lead_gene,
                `Gene Log2FC` = lead_gene_fc,
                `Gene FDR` = lead_gene_fdr,
                `Reaction Type` = if(is_catabolic) "Catabolic" else "Anabolic",
                `Coregulation Score (JCS)` = jcs_score
              )
            }
          }
        }
      }
      
      if (nrow(targeted_mapped) > 0) {
        targeted_mapped <- targeted_mapped %>%
          dplyr::distinct(Lipid, Gene, .keep_all = TRUE) %>%
          dplyr::arrange(desc(abs(`Coregulation Score (JCS)`)))
      }
      
      targeted_mapped
    })
    
    output$targetedCoregTable <- DT::renderDataTable({
      targeted_mapped <- targeted_coreg_data()
      if (is.null(targeted_mapped)) {
        return(DT::datatable(data.frame(Message = "Please click 'Run Dashboard Analysis' in the sidebar to calculate results.")))
      }
      
      DT::datatable(targeted_mapped,
                    options = list(pageLength = 10, order = list(list(8, "desc"))),
                    rownames = FALSE) %>%
        DT::formatRound(columns = c("Lipid Log2FC", "Lipid P-Value", "Gene Log2FC", "Gene FDR", "Coregulation Score (JCS)"), digits = 3)
    })
    
    observeEvent(input$show_stats_detail, {
      active_tab <- input$multiomicsTabs %||% "Pathway Overlay"
      contrast <- mo_contrast_info()
      de_out <- mo_lipid_de_output()
      method_used <- if (!is.null(de_out) && !is.null(de_out$method_used)) de_out$method_used else (input$mo_deMethod %||% "limma")
      pval_type <- input$mo_pValueType %||% "adjusted"
      p_thresh <- input$mo_pFilterThreshold %||% 0.05
      fc_thresh <- input$mo_log2fcThreshold %||% 1.0
      
      extra <- if (active_tab == "Pathway Overlay") {
        paste0(
          "   - Active Sub-Module        : Pathway Overlay (Biochemical Reaction Graph)\n",
          "   - Enzyme Aggregation Rule  : ", toupper(input$edge_agg_method %||% "mean"), " Log2FC across isozyme orthologs per reaction edge\n",
          "   - Reaction Edge Significance: Highlighted when min(Enzyme BH-FDR) < ", (input$edge_sig_cutoff %||% 0.05), "\n",
          "   - Node Color & Size Mapping: Node color = Mean Lipid Class Log2FC; Node size = Detected species count (n)\n"
        )
      } else if (active_tab == "Pathway Shifts") {
        paste0(
          "   - Active Sub-Module        : Pathway Shifts (", (input$shift_pathway_select %||% "Glycerophospholipid"), ")\n",
          "   - Lipid Class Aggregation  : Arithmetic mean Log2FC across all detected species within each pathway subclass\n",
          "   - Enzyme Ortholog Filtering: Curated pathway enzyme genes ranked by Log2FC magnitude and Welch t-test BH-FDR\n"
        )
      } else if (active_tab == "Quadrant Scatter Plot") {
        paste0(
          "   - Active Sub-Module        : 4-Quadrant Co-Regulation Scatter Plot\n",
          "   - X-Axis (Transcriptome)   : Mean Converting Enzyme Log2FC per lipid class\n",
          "   - Y-Axis (Lipidome)        : Mean Lipid Class Log2FC (", contrast$comp_name %||% "Comparison", " vs. ", contrast$ref_name %||% "Reference", ")\n",
          "   - Quadrant Partitioning    : Q1 (+/+ Concordant Up), Q3 (-/- Concordant Down), Q2/Q4 (Discordant / Post-Transcriptional)\n"
        )
      } else {
        paste0(
          "   - Active Sub-Module        : Coregulation Dashboard (Derived Organelle Indices & JCS)\n",
          "   - Joint Coregulation Score : JCS = Lipid_Log2FC * Gene_Log2FC * Direction\n",
          "   - Enzymatic Directionality : +1 for anabolic synthases/desaturases/elongases; -1 for catabolic lipases (PLA2, LIPE, PNPLA2)\n",
          "   - Derived Indices Evaluated: Plasmalogen Ratio (TMEM189), Ceramide Desaturation (DEGS1), PUFA/SFA (FADS2),\n",
          "                                MUFA/SFA (SCD), Elongation C18/C16 (ELOVL6), VLCFA Synthesis (ELOVL1), De Novo Lipogenesis (SREBF1)\n"
        )
      }
      
      msg <- build_multiomics_stats_report(
        shared_data = shared_data,
        module_title = paste0("Multi-Omics Hub - ", active_tab),
        contrast = contrast,
        lipid_method = method_used,
        pval_type = pval_type,
        p_thresh = p_thresh,
        fc_thresh = fc_thresh,
        extra_section = extra
      )
      
      shared_data$stats_detail_type("text")
      shared_data$stats_detail_text(msg)
      parent_sess <- if (!is.null(session$parent)) session$parent else session
      show_statistics_modal(session = parent_sess, shared_data = shared_data, origin_tab_name = paste0("Multi-Omics Hub (", active_tab, ")"))
    })
    
    # Download Handlers for Multi-Omics Hub Sub-Tabs
    output$downloadOverlayCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Overlay_Reactions_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        gene_de <- filtered_gene_de()
        lipid_metrics <- annotated_lipid_de()
        agg_method <- input$edge_agg_method %||% "mean"
        rows_out <- list()
        for (e in ALL_PATHWAY_EDGES) {
          edge_name <- paste0(e[1], "_", e[2])
          e_val <- resolve_edge_val(edge_name, gene_de, agg_method)
          e_sig <- resolve_edge_sig(edge_name, gene_de)
          sub_a <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == e[1]]
          sub_b <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == e[2]]
          fc_a <- if (!is.null(lipid_metrics) && any(lipid_metrics$Subclass %in% sub_a)) mean(lipid_metrics$Log2FC[lipid_metrics$Subclass %in% sub_a], na.rm = TRUE) else NA_real_
          fc_b <- if (!is.null(lipid_metrics) && any(lipid_metrics$Subclass %in% sub_b)) mean(lipid_metrics$Log2FC[lipid_metrics$Subclass %in% sub_b], na.rm = TRUE) else NA_real_
          rows_out[[length(rows_out) + 1]] <- data.frame(
            Reaction = paste0(e[1], " -> ", e[2]),
            Precursor_Class = e[1],
            Precursor_Mean_Log2FC = round(fc_a, 4),
            Product_Class = e[2],
            Product_Mean_Log2FC = round(fc_b, 4),
            Enzyme_Aggregated_Log2FC = round(e_val, 4),
            Enzyme_Min_FDR = signif(e_sig, 4),
            Mapped_Orthologs = paste(DEFAULT_REACTION_GENES[[edge_name]], collapse = "; "),
            stringsAsFactors = FALSE
          )
        }
        write_spreadsheet_csv(do.call(rbind, rows_out), file, row.names = FALSE)
      }
    )

    output$downloadOverlayPDF <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Overlay_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        gene_de <- filtered_gene_de()
        lipid_metrics <- annotated_lipid_de()
        agg_method <- input$edge_agg_method %||% "mean"
        nd_df <- do.call(rbind, lapply(names(ALL_PATHWAY_NODES), function(n) {
          pos <- ALL_PATHWAY_NODES[[n]]
          subs <- names(REVERSE_CLASS_MAP)[REVERSE_CLASS_MAP == n]
          fc_v <- if (!is.null(lipid_metrics) && any(lipid_metrics$Subclass %in% subs)) mean(lipid_metrics$Log2FC[lipid_metrics$Subclass %in% subs], na.rm = TRUE) else 0
          data.frame(Node = n, Label = pos$label, x = pos$x, y = pos$y, Log2FC = fc_v, stringsAsFactors = FALSE)
        }))
        ed_df <- do.call(rbind, lapply(ALL_PATHWAY_EDGES, function(e) {
          pa <- ALL_PATHWAY_NODES[[e[1]]]
          pb <- ALL_PATHWAY_NODES[[e[2]]]
          enm <- paste0(e[1], "_", e[2])
          ev <- resolve_edge_val(enm, gene_de, agg_method)
          data.frame(x0 = pa$x, y0 = pa$y, x1 = pb$x, y1 = pb$y, Enzyme_FC = ifelse(is.na(ev), 0, ev), stringsAsFactors = FALSE)
        }))
        p_gg <- ggplot() +
          geom_segment(data = ed_df, aes(x = x0, y = y0, xend = x1, yend = y1, color = Enzyme_FC),
                       linewidth = 1.2, arrow = grid::arrow(length = grid::unit(0.22, "cm"), type = "closed")) +
          geom_point(data = nd_df, aes(x = x, y = y, fill = Log2FC), shape = 21, size = 9, color = "#0f172a", stroke = 0.8) +
          geom_text(data = nd_df, aes(x = x, y = y + 1.15, label = Label), fontface = "bold", size = 3.4, color = "#0f172a") +
          scale_fill_gradient2(low = "#2166AC", mid = "#F7F7F7", high = "#B2182B", midpoint = 0, name = "Lipid Class Log2FC") +
          scale_color_gradient2(low = "#2166AC", mid = "#CBD5E1", high = "#B2182B", midpoint = 0, name = "Enzyme Gene Log2FC") +
          theme_void(base_size = 12) +
          theme(legend.position = "bottom", plot.title = element_text(face = "bold", hjust = 0.5, size = 14), plot.margin = margin(15, 15, 15, 15)) +
          labs(title = "Multi-Omics Metabolic Pathway Overlay (Lipid Class Nodes & Enzyme Reaction Edges)")
        ggsave(file, plot = p_gg, width = 12, height = 8.5, device = "pdf")
      }
    )

    output$downloadShiftsLipidCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Lipid_Shifts_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        shifts <- pathway_shifts_data()
        req(shifts)
        write_spreadsheet_csv(shifts$lipids, file, row.names = FALSE)
      }
    )
    output$downloadShiftsLipidPDF <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Lipid_Shifts_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        shifts <- pathway_shifts_data()
        req(shifts)
        df <- shifts$lipids %>% arrange(Mean_Log2FC)
        df$ClassDisplay <- clean_plot_label(df$ClassMapped)
        df$ClassDisplay <- factor(df$ClassDisplay, levels = unique(df$ClassDisplay))
        p_gg <- ggplot(df, aes(x = ClassDisplay, y = Mean_Log2FC, fill = Mean_Log2FC)) +
          geom_bar(stat = "identity", width = 0.6, color = "#1e293b", linewidth = 0.25) +
          scale_fill_gradient2(low = "#2166AC", mid = "#F7F7F7", high = "#B2182B", midpoint = 0) +
          coord_flip() + theme_bw(base_size = 12) + labs(title = "Lipid Class Shifts", x = NULL, y = "Mean Log2 Fold Change")
        ggsave(file, plot = p_gg, width = 7.5, height = 5.5, device = "pdf")
      }
    )
    output$downloadShiftsGeneCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Gene_Shifts_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        shifts <- pathway_shifts_data()
        req(shifts)
        write_spreadsheet_csv(shifts$genes, file, row.names = FALSE)
      }
    )
    output$downloadShiftsGenePDF <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Gene_Shifts_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        shifts <- pathway_shifts_data()
        req(shifts)
        df <- shifts$genes %>% arrange(Log2FC)
        df$GeneDisplay <- clean_plot_label(df$Gene)
        df$GeneDisplay <- factor(df$GeneDisplay, levels = unique(df$GeneDisplay))
        p_gg <- ggplot(df, aes(x = GeneDisplay, y = Log2FC, fill = Log2FC)) +
          geom_bar(stat = "identity", width = 0.6, color = "#1e293b", linewidth = 0.25) +
          scale_fill_gradient2(low = "#2166AC", mid = "#F7F7F7", high = "#B2182B", midpoint = 0) +
          coord_flip() + theme_bw(base_size = 12) + labs(title = "Enzyme Gene Shifts", x = NULL, y = "Enzyme Gene Log2FC")
        ggsave(file, plot = p_gg, width = 7.5, height = 5.5, device = "pdf")
      }
    )
    output$downloadShiftsAlignmentCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Pathway_Alignment_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df_edges <- pathway_alignment_edges_df()
        if (is.null(df_edges)) {
          write_spreadsheet_csv(data.frame(Message = "No reaction alignments found."), file, row.names = FALSE)
        } else {
          write_spreadsheet_csv(df_edges, file, row.names = FALSE)
        }
      }
    )
    output$downloadQuadrantCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Quadrant_Pairs_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df <- quadrant_data()
        req(df)
        write_spreadsheet_csv(df, file, row.names = FALSE)
      }
    )
    output$downloadQuadrantPDF <- downloadHandler(
      filename = function() sprintf("MultiOmics_Quadrant_Plot_%s.pdf", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df <- quadrant_data()
        req(df)
        df$LipidDisplay <- clean_plot_label(df$Lipid)
        p_gg <- ggplot(df, aes(x = Lipid_FC, y = Gene_FC, color = Reaction)) +
          geom_hline(yintercept = 0, linetype = "dashed", color = "gray50") +
          geom_vline(xintercept = 0, linetype = "dashed", color = "gray50") +
          geom_point(size = 3.5) +
          theme_bw(base_size = 12) +
          labs(title = "Multi-Omics 4-Quadrant Co-Regulation Plot", x = "Lipid Product Log2 Fold Change", y = "Converting Enzyme Gene Log2 Fold Change")
        ggsave(file, plot = p_gg, width = 8.5, height = 6.5, device = "pdf")
      }
    )
    output$downloadIndicesCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Organelle_Indices_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        df_indices <- lipid_indices_data()
        req(df_indices)
        write_spreadsheet_csv(df_indices, file, row.names = FALSE)
      }
    )
    output$downloadTargetedCoregCSV <- downloadHandler(
      filename = function() sprintf("MultiOmics_Targeted_Coregulated_Pairs_%s.csv", format(Sys.Date(), "%Y%m%d")),
      content = function(file) {
        targeted_mapped <- targeted_coreg_data()
        req(targeted_mapped)
        write_spreadsheet_csv(targeted_mapped, file, row.names = FALSE)
      }
    )
    
  })
}

build_multiomics_stats_report <- function(shared_data, module_title, contrast = NULL, lipid_method = NULL, pval_type = "adjusted", p_thresh = 0.05, fc_thresh = 1.0, extra_section = NULL, extra_lines = NULL) {
  if (is.null(extra_section) && !is.null(extra_lines)) {
    extra_section <- paste0("   - ", paste(extra_lines, collapse = "\n   - "), "\n")
  }
  mode <- tryCatch(shared_data$analysisMode(), error = function(e) "Global Lipidomics") %||% "Global Lipidomics"
  df_abund <- tryCatch(shared_data$data_processed(), error = function(e) NULL)
  gene_mat <- if (is.function(shared_data$gene_expression_matrix)) tryCatch(shared_data$gene_expression_matrix(), error = function(e) NULL) else NULL
  gene_de <- if (is.function(shared_data$gene_de_results)) tryCatch(shared_data$gene_de_results(), error = function(e) NULL) else NULL
  meta <- tryCatch(ensure_bidirectional_metadata_columns(shared_data$grouped_metadata()), error = function(e) NULL)
  
  if (is.null(contrast) && is.function(shared_data$de_contrast_info)) {
    contrast <- tryCatch(shared_data$de_contrast_info(), error = function(e) NULL)
  }
  if (is.null(lipid_method) && is.function(shared_data$de_settings)) {
    lipid_method <- tryCatch(shared_data$de_settings()$de_method, error = function(e) "limma") %||% "limma"
  }
  
  n_lipids <- if (!is.null(df_abund)) nrow(df_abund) else 0L
  lipid_samps <- if (!is.null(df_abund)) setdiff(colnames(df_abund), "Lipid_Name") else character(0)
  rna_samps <- if (!is.null(gene_mat)) colnames(gene_mat) else character(0)
  n_genes <- if (!is.null(gene_mat)) nrow(gene_mat) else if (!is.null(gene_de)) nrow(gene_de) else 0L
  aligned_samps <- if (length(lipid_samps) > 0 && length(rna_samps) > 0) intersect(lipid_samps, rna_samps) else character(0)
  
  ref_str <- if (!is.null(contrast) && !is.null(contrast$ref_name)) contrast$ref_name else if (!is.null(contrast) && !is.null(contrast$ref)) paste(contrast$ref, collapse = " + ") else "Baseline Reference"
  comp_str <- if (!is.null(contrast) && !is.null(contrast$comp_name)) contrast$comp_name else if (!is.null(contrast) && !is.null(contrast$comp)) paste(contrast$comp, collapse = " + ") else "Comparison Group"
  
  msg <- paste0(
    "=== MULTI-OMICS STATISTICAL INTEGRATION REPORT ===\n",
    "Module: ", module_title, "\n",
    "==================================================\n\n",
    "1. MULTI-OMICS DATA & SAMPLE ALIGNMENT:\n",
    "   - Active Analysis Mode      : ", mode, "\n",
    "   - Lipidomics Matrix         : ", n_lipids, " lipid species across ", length(lipid_samps), " samples\n",
    "   - Transcriptomics Dataset   : ", n_genes, " genes",
    if (length(rna_samps) > 0) paste0(" across ", length(rna_samps), " Bulk RNA-seq samples\n") else " (Pre-computed Differential Expression Table)\n",
    "   - Cross-Omics Aligned Cohort: ", length(aligned_samps), " matched sample IDs (S_lipid intersect S_RNA)\n",
    "   - Active Contrast           : ", comp_str, " (Comparison) vs. ", ref_str, " (Reference)\n\n",
    "2. LIPIDOMICS DIFFERENTIAL ABUNDANCE ENGINE:\n",
    "   - Statistical Test Selected : ",
    if (identical(lipid_method, "non_parametric")) "Two-sided Wilcoxon Rank-Sum / Mann-Whitney U Test" else "Empirical Bayes Moderated t-test (limma package, OLS + eBayes variance shrinkage)", "\n",
    "   - Multiple Testing Control  : ", if (identical(pval_type, "adjusted")) "Benjamini-Hochberg False Discovery Rate (BH-FDR)" else "Raw Unadjusted P-value", "\n",
    "   - Significance Cutoffs      : P < ", p_thresh, " and |Log2FC| >= ", fc_thresh, "\n\n",
    "3. TRANSCRIPTOMICS NORMALIZATION & DIFFERENTIAL ENGINE:\n",
    "   - Abundance Transformation  : Log2(x + 1) stabilized expression scale (Smart Auto-Detect for counts/TPM > 50)\n",
    "   - Differential Gene Testing : Two-sided Welch's t-test with Satterthwaite degrees of freedom:\n",
    "          t_g = (Mean_Comp - Mean_Ref) / sqrt(Var_Comp / n_Comp + Var_Ref / n_Ref)\n",
    "   - Multiple Testing Control  : Benjamini-Hochberg False Discovery Rate (BH-FDR) across all expressed genes\n\n",
    "4. MULTI-OMICS INTEGRATION MODEL & PARAMETERS:\n",
    extra_section %||% "   - Standard cross-omics pathway and co-expression alignment.\n",
    "\n==================================================\n"
  )
  
  if (exists("get_stats_console_method_summary", mode = "function")) {
    summary_txt <- tryCatch(get_stats_console_method_summary(shared_data), error = function(e) "")
    if (nzchar(summary_txt)) {
      msg <- paste0(msg, "\n", summary_txt)
    }
  }
  msg
}

  assign("clean_plot_label", clean_plot_label, envir = .GlobalEnv)
  assign("multiomics_ui", multiomics_ui, envir = .GlobalEnv)
  assign("multiomics_server", multiomics_server, envir = .GlobalEnv)
  assign("build_multiomics_stats_report", build_multiomics_stats_report, envir = .GlobalEnv)
  assign("DEFAULT_REACTION_GENES", DEFAULT_REACTION_GENES, envir = .GlobalEnv)
  assign("PATHWAY_GENES_MAP", PATHWAY_GENES_MAP, envir = .GlobalEnv)
  assign("PC_PATHWAY_LIPID_CLASSES_MEDIATORS", PC_PATHWAY_LIPID_CLASSES_MEDIATORS, envir = .GlobalEnv)
  assign("PC_PATHWAY_GENES_MAP_MEDIATORS", PC_PATHWAY_GENES_MAP_MEDIATORS, envir = .GlobalEnv)
  assign("get_pathway_lipid_classes", get_pathway_lipid_classes, envir = .GlobalEnv)
  assign("get_pathway_genes", get_pathway_genes, envir = .GlobalEnv)
})
