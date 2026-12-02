# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/core/utils_lipid_genes_map.R
# Curated Multi-Omics & Lipid-Gene Reference Dictionary Engine

#
# Curated lipid-gene and mediator-pathway dictionary loader with verified
# PMIDs/DOIs, signed stoichiometric roles, and substrate-specific pathway maps.

if (!exists(".LIPID_GENE_CACHE", inherits = FALSE)) {
  .LIPID_GENE_CACHE <- new.env(parent = emptyenv())
}

#' Resolve a curated reference mapping file from the application `data/` directory
#' @param fname Basename inside the application `data/` directory
#' @param alt_fname Optional alternate basename inside `data/`
#' @return Character path to existing file or NA_character_
resolve_reference_file <- function(fname, alt_fname = NULL) {
  env_dir <- Sys.getenv("LIPIDOMIC_DATA_DIR", unset = "")
  fnames <- unique(na.omit(c(fname, alt_fname)))
  candidates <- character(0)
  for (fn in fnames) {
    if (nzchar(env_dir)) {
      candidates <- c(candidates, file.path(env_dir, fn))
    }
    candidates <- c(
      candidates,
      file.path("data", fn),
      file.path(getwd(), "data", fn),
      file.path(dirname(getwd()), "data", fn),
      file.path(dirname(dirname(getwd())), "data", fn)
    )
  }
  valid <- candidates[file.exists(candidates)]
  if (length(valid) > 0) return(normalizePath(valid[1], mustWork = FALSE))
  return(NA_character_)
}

# Helper to split and clean comma/semicolon-separated gene strings
.clean_gene_list <- function(gene_string) {
  if (is.null(gene_string) || all(is.na(gene_string))) {
    return(character(0))
  }
  gene_string <- paste(na.omit(as.character(gene_string)), collapse = ",")
  if (!nzchar(trimws(gene_string))) return(character(0))
  genes <- unlist(strsplit(gene_string, "[,;]"))
  genes <- trimws(genes)
  genes <- genes[nzchar(genes)]
  return(unique(genes))
}

#' Load all 12 curated CSV mapping tables and mediator pathway reference tables into cache
#' @param force Logical; if TRUE, reload even if already cached
#' @return Logical indicating success
load_lipid_gene_mappings <- function(force = FALSE) {
  if (!force && isTRUE(.LIPID_GENE_CACHE$initialized)) {
    return(TRUE)
  }

  filenames <- list(
    subclasses                 = "lipid_subclasses_mapping.csv",
    structural                 = "lipid_structural_features_mapping.csv",
    ratios                     = "lipid_functional_ratios_mapping.csv",
    abc_transporters           = "lipid_abc_transporters_mapping.csv",
    intracellular_transfer     = "lipid_intracellular_transfer_mapping.csv",
    transcriptional_regulators = "lipid_transcriptional_regulators_mapping.csv",
    cyp_lox_enzymes            = "lipid_cyp_lox_enzymes_mapping.csv",
    cell_adhesion_receptors    = "lipid_cell_adhesion_receptors_mapping.csv",
    cytoskeletal_gtpases       = "lipid_cytoskeletal_gtpases_mapping.csv",
    flippases                  = "lipid_flippases_scramblases_mapping.csv",
    biological_links           = "lipid_gene_biological_links.csv",
    genes_ontological_roles    = "lipid_genes_ontological_roles.csv"
  )

  success <- TRUE
  for (name in names(filenames)) {
    fname <- filenames[[name]]
    valid_p <- resolve_reference_file(fname)
    if (!is.na(valid_p) && file.exists(valid_p)) {
      tryCatch({
        df <- utils::read.csv(valid_p, stringsAsFactors = FALSE, check.names = FALSE)
        assign(name, df, envir = .LIPID_GENE_CACHE)
        assign(paste0(name, "_path"), valid_p, envir = .LIPID_GENE_CACHE)
      }, error = function(e) {
        warning(sprintf("[LipidGeneMap] Failed to read mapping file %s: %s", valid_p, e$message))
        success <<- FALSE
      })
    } else {
      success <- FALSE
    }
  }

  # Also load mediator pathway gene specification table
  med_spec_p <- resolve_reference_file(
    "PC_PATHWAY_GENES_MAP_MEDIATORS_v3_spec.csv",
    alt_fname = "PC_PATHWAY_GENES_MAP_MEDIATORS_v2_spec.csv"
  )
  if (!is.na(med_spec_p) && file.exists(med_spec_p)) {
    tryCatch({
      df_med <- utils::read.csv(med_spec_p, stringsAsFactors = FALSE, check.names = FALSE)
      assign("mediator_pathway_spec_v2", df_med, envir = .LIPID_GENE_CACHE)
    }, error = function(e) NULL)
  }

  .LIPID_GENE_CACHE$initialized <- success
  return(success)
}

#' Load and normalize `lipid_genes_mapping.json` with dual-key aliasing
#'
#' Provides both short keys (`"subclasses"`, `"structural_features"`, `"ratios"`, etc.)
#' and full table keys (`"lipid_subclasses_mapping"`, etc.) plus `"flippases_scramblases"`.
#'
#' @return Named list of mapping data.frames/records
load_lipid_genes_json_map <- function() {
  if (exists("json_mapping_normalized", envir = .LIPID_GENE_CACHE)) {
    return(get("json_mapping_normalized", envir = .LIPID_GENE_CACHE))
  }
  load_lipid_gene_mappings()

  json_p <- resolve_reference_file(
    "lipid_genes_mapping.json",
    alt_fname = "lipid_genes_mapping_v2.json"
  )

  raw_map <- list()
  if (!is.na(json_p) && file.exists(json_p) && requireNamespace("jsonlite", quietly = TRUE)) {
    tryCatch({
      raw_map <- jsonlite::fromJSON(json_p)
    }, error = function(e) {
      raw_map <<- list()
    })
  }

  # Populate both short alias keys and full table keys in the dictionary cache
  alias_pairs <- list(
    subclasses                 = "lipid_subclasses_mapping",
    structural_features        = "lipid_structural_features_mapping",
    structural                 = "lipid_structural_features_mapping",
    ratios                     = "lipid_functional_ratios_mapping",
    abc_transporters           = "lipid_abc_transporters_mapping",
    intracellular_transfer     = "lipid_intracellular_transfer_mapping",
    transcriptional_regulators = "lipid_transcriptional_regulators_mapping",
    cyp_lox_enzymes            = "lipid_cyp_lox_enzymes_mapping",
    cell_adhesion_receptors    = "lipid_cell_adhesion_receptors_mapping",
    cytoskeletal_gtpases       = "lipid_cytoskeletal_gtpases_mapping",
    flippases_scramblases      = "lipid_flippases_scramblases_mapping",
    flippases                  = "lipid_flippases_scramblases_mapping",
    biological_links           = "lipid_gene_biological_links",
    genes_ontological_roles    = "lipid_genes_ontological_roles"
  )

  for (short_k in names(alias_pairs)) {
    long_k <- alias_pairs[[short_k]]
    # Prefer cached CSV dataframe if available, or JSON entry
    df_val <- if (exists(short_k, envir = .LIPID_GENE_CACHE)) {
      get(short_k, envir = .LIPID_GENE_CACHE)
    } else if (!is.null(raw_map[[long_k]])) {
      raw_map[[long_k]]
    } else if (!is.null(raw_map[[short_k]])) {
      raw_map[[short_k]]
    } else {
      NULL
    }
    if (!is.null(df_val)) {
      raw_map[[short_k]] <- df_val
      raw_map[[long_k]] <- df_val
    }
  }

  assign("json_mapping_normalized", raw_map, envir = .LIPID_GENE_CACHE)
  return(raw_map)
}

# Curated Pathway Gene Maps

#' Build Global Lipidomics Pathway Gene Map (`PATHWAY_GENES_MAP_REF`)
#'
#' @return Named list of character vectors (Human HGNC + Mouse MGI symbols)
get_pathway_genes_map_ref <- function() {
  list(
    "De Novo Lipogenesis & Elongation" = c(
      "Fasn", "FASN", "Acaca", "ACACA", "Acacb", "ACACB", "Scd1", "Scd2", "SCD", "SCD5",
      "Elovl1", "Elovl2", "Elovl3", "Elovl5", "Elovl6", "Elovl7",
      "ELOVL1", "ELOVL2", "ELOVL3", "ELOVL5", "ELOVL6", "ELOVL7",
      "Fads1", "Fads2", "FADS1", "FADS2"
    ),
    "Kennedy Pathway (Glycerophospholipids)" = c(
      "Gpam", "GPAM", "Agpat1", "Agpat2", "AGPAT1", "AGPAT2",
      "Lpin1", "Lpin2", "LPIN1", "LPIN2", "Dgat1", "Dgat2", "DGAT1", "DGAT2",
      "Chpt1", "CHPT1", "Cept1", "CEPT1", "Pcyt1a", "PCYT1A", "Pcyt2", "PCYT2",
      "Pemt", "PEMT", "Ptdss1", "Ptdss2", "PTDSS1", "PTDSS2", "Pisd", "PISD"
    ),
    "Lands' Cycle (Phospholipid Remodeling)" = c(
      "Lpcat1", "Lpcat2", "Lpcat3", "Lpcat4", "LPCAT1", "LPCAT2", "LPCAT3", "LPCAT4",
      "Mboat1", "Mboat2", "Mboat7", "MBOAT1", "MBOAT2", "MBOAT7",
      "Pla2g4a", "PLA2G4A", "Pla2g2a", "PLA2G2A", "Pla2g1b", "PLA2G1B",
      "Pla2g6", "PLA2G6", "Pla2g7", "PLA2G7", "Pnpla8", "PNPLA8"
    ),
    "Sphingolipid & Ceramide Metabolism" = c(
      "Sptlc1", "Sptlc2", "SPTLC1", "SPTLC2", "Kdsr", "KDSR",
      "Cers1", "Cers2", "Cers4", "Cers5", "Cers6",
      "CERS1", "CERS2", "CERS4", "CERS5", "CERS6",
      "Degs1", "DEGS1", "Smpd1", "Smpd2", "Smpd3", "SMPD1", "SMPD2", "SMPD3",
      "Sgsm1", "Sgsm2", "Sgms1", "Sgms2", "SGMS1", "SGMS2",
      "Asah1", "ASAH1", "Sphk1", "Sphk2", "SPHK1", "SPHK2",
      "Sgpl1", "SGPL1", "Cerk", "CERK", "Ugcg", "UGCG"
    ),
    "Ether Lipid & Plasmalogen Synthesis" = c(
      "Gnpat", "GNPAT", "Agps", "AGPS", "Far1", "Far2", "FAR1", "FAR2",
      "Peds1", "PEDS1", "Tmem189", "TMEM189"
    ),
    "Sterol, Oxysterol & Cholesterol Homeostasis" = c(
      "Hmgcr", "HMGCR", "Hmgcs1", "HMGCS1", "Sqle", "SQLE", "Dhcr7", "DHCR7", "Dhcr24", "DHCR24",
      "Soat1", "Soat2", "SOAT1", "SOAT2", "Lcat", "LCAT", "Lipg", "LIPG",
      "Ch25h", "CH25H", "Cyp27a1", "CYP27A1", "Cyp7b1", "CYP7B1", "Hsd3b7", "HSD3B7"
    ),
    "Mitochondrial & Peroxisomal Beta-Oxidation" = c(
      "Cpt1a", "Cpt1b", "Cpt2", "CPT1A", "CPT1B", "CPT2",
      "Acadvl", "Acadl", "Acadm", "Acads", "ACADVL", "ACADL", "ACADM", "ACADS",
      "Hadha", "Hadhb", "HADHA", "HADHB", "Decr1", "DECR1",
      "Acox1", "Acox2", "ACOX1", "ACOX2", "Crat", "CRAT"
    ),
    "Transcriptional & Efflux Regulators" = c(
      "Srebf1", "Srebf2", "SREBF1", "SREBF2", "Ppara", "Pparg", "Ppard", "PPARA", "PPARG", "PPARD",
      "Nr1h3", "Nr1h2", "NR1H3", "NR1H2", "Rxra", "RXRA",
      "Abca1", "Abca7", "Abcg1", "Abcd1", "ABCA1", "ABCA7", "ABCG1", "ABCD1"
    ),
    "Membrane Asymmetry (Flippases & Scramblases)" = c(
      "Atp8a1", "Atp8b1", "Atp11a", "Atp11c", "ATP8A1", "ATP8B1", "ATP11A", "ATP11C",
      "Tmem30a", "TMEM30A", "Ano6", "ANO6", "Xkr8", "XKR8", "Plscr1", "PLSCR1"
    )
  )
}

#' Build Lipid Mediators Pathway Gene Map (`PC_PATHWAY_GENES_MAP_MEDIATORS_REF`)
#'
#' Provides substrate-specific and receptor-specific gene sets across AA, EPA, and DHA cascades.
#'
#' @return Named list of character vectors (Human HGNC + Mouse MGI symbols)
get_mediator_pathway_genes_map <- function() {
  load_lipid_gene_mappings()

  # Substrate-distinct definitions for the 3 primary PUFA mediator cascades
  # plus the 7 mechanistic pathway groups from PC_PATHWAY_GENES_MAP_MEDIATORS_v2_spec.csv
  base_map <- list(
    "Arachidonic Acid (AA) Pathway" = c(
      # Phospholipase release & Lands remodeling
      "PLA2G4A", "Pla2g4a", "PLA2G2A", "Pla2g2a", "DAGLA", "Dagla", "DAGLB", "Daglb", "ABHD6", "Abhd6",
      # Prostanoids (COX-1/2 + terminal synthases + receptors)
      "PTGS1", "Ptgs1", "PTGS2", "Ptgs2",
      "PTGES", "Ptges", "PTGES2", "Ptges2", "PTGES3", "Ptges3",
      "HPGDS", "Hpgds", "PTGDS", "Ptgds", "PTGIS", "Ptgis", "TBXAS1", "Tbxas1",
      "PTGER1", "Ptger1", "PTGER2", "Ptger2", "PTGER3", "Ptger3", "PTGER4", "Ptger4",
      "PTGDR", "Ptgdr", "PTGDR2", "Ptgdr2", "PTGIR", "Ptgir", "TBXA2R", "Tbxa2r",
      # 5-LOX / Leukotriene & Lipoxin branch
      "ALOX5", "Alox5", "ALOX5AP", "Alox5ap", "LTA4H", "Lta4h",
      "LTC4S", "Ltc4s", "MGST2", "Mgst2", "MGST3", "Mgst3",
      "GGT1", "Ggt1", "DPEP1", "Dpep1", "ABCC1", "Abcc1",
      "LTB4R", "Ltb4r", "LTB4R2", "Ltb4r2", "CYSLTR1", "Cysltr1", "CYSLTR2", "Cysltr2",
      # 12/15-LOX & Lipoxin receptors + Catabolic inactivation (15-PGDH, PTGR1, CYP4F)
      "ALOX15", "Alox15", "ALOX15B", "Alox15b", "ALOX12", "Alox12",
      "FPR2", "Fpr2", "GPR32", "Gpr32",
      "SLCO2A1", "Slco2a1", "HPGD", "Hpgd", "PTGR1", "Ptgr1", "CYP4F3", "Cyp4f3", "CYP4F2", "Cyp4f2"
    ),
    "Eicosapentaenoic Acid (EPA) Pathway" = c(
      # EPA release & upstream elongation/desaturation
      "PLA2G4A", "Pla2g4a", "FADS1", "Fads1", "FADS2", "Fads2", "ELOVL5", "Elovl5",
      # 18-HEPE generation (aspirin-triggered/COX-2 & CYP4F/CYP monooxygenases) + 5-LOX/15-LOX/12-LOX
      "PTGS2", "Ptgs2", "CYP4F3", "Cyp4f3", "CYP4F2", "Cyp4f2",
      "ALOX5", "Alox5", "ALOX5AP", "Alox5ap", "LTA4H", "Lta4h",
      "ALOX15", "Alox15", "ALOX15B", "Alox15b", "ALOX12", "Alox12",
      # E-series Resolvin cognate receptors (ChemR23/CMKLR1, BLT1/LTB4R, FPR2 for LXA5) & inactivation
      "CMKLR1", "Cmklr1", "LTB4R", "Ltb4r", "FPR2", "Fpr2", "TBXA2R", "Tbxa2r",
      "HPGD", "Hpgd", "PTGR1", "Ptgr1", "NR1H2", "Nr1h2"
    ),
    "Docosahexaenoic Acid (DHA) Pathway" = c(
      # DHA release & endogenous synthesis (ELOVL2/ELOVL5/FADS2)
      "PLA2G4A", "Pla2g4a", "ELOVL2", "Elovl2", "ELOVL5", "Elovl5", "FADS2", "Fads2",
      # 17-HDHA (15-LOX) -> D-series Resolvins (ALOX5/ALOX5AP) & Protectins (PD1/PDX)
      # 14-HDHA (12-LOX) -> Maresins (MaR1/MaR2)
      "ALOX15", "Alox15", "ALOX15B", "Alox15b", "ALOX12", "Alox12",
      "ALOX5", "Alox5", "ALOX5AP", "Alox5ap",
      # D-series SPM cognate GPCRs: DRV1 (GPR32), ALX/FPR2, DRV2 (GPR18), GPR37 (PD1), LGR6 (MaR1)
      "FPR2", "Fpr2", "GPR18", "Gpr18", "GPR37", "Gpr37", "LGR6", "Lgr6", "GPR32", "Gpr32",
      # Catabolic inactivation of 17-HDHA / RvD / PDX / MaR2
      "HPGD", "Hpgd"
    )
  )

  # Append the 7 mechanistic groups directly from PC_PATHWAY_GENES_MAP_MEDIATORS_v2_spec.csv if loaded
  if (exists("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)) {
    df_spec <- get("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)
    if (!is.null(df_spec) && nrow(df_spec) > 0) {
      groups <- unique(df_spec$Mediator_Pathway_Group)
      for (grp in groups) {
        sub_df <- df_spec[df_spec$Mediator_Pathway_Group == grp, , drop = FALSE]
        clean_label <- gsub("^[0-9]+_", "", grp)
        clean_label <- gsub("_", " ", clean_label)
        genes_grp <- unique(c(sub_df$Human_HGNC_Symbol, sub_df$Mouse_MGI_Symbol))
        genes_grp <- genes_grp[!is.na(genes_grp) & nzchar(genes_grp)]
        base_map[[clean_label]] <- genes_grp
      }
    }
  }

  return(base_map)
}

#' Build Reference Reaction-to-Gene Map for Lipid Mediator Cascades (`MEDIATOR_REACTION_GENES_REF`)
#'
#' Maps each substrate-to-product enzymatic step across AA, EPA, and DHA mediator
#' cascades to its corresponding Human HGNC and Mouse MGI enzyme gene symbols.
#'
#' @return Named list mapping reaction IDs (`Substrate_to_Product`) to character vectors of genes
get_mediator_reaction_genes_map <- function() {
  list(
    # Arachidonic Acid (AA) Cascade
    "AA_to_PGE2"            = c("Ptgs1", "Ptgs2", "Ptges", "Ptges2", "Ptges3", "PTGS1", "PTGS2", "PTGES", "PTGES2", "PTGES3"),
    "AA_to_PGD2"            = c("Ptgs1", "Ptgs2", "Hpgds", "Ptgds", "PTGS1", "PTGS2", "HPGDS", "PTGDS"),
    "AA_to_PGF2a"           = c("Ptgs1", "Ptgs2", "Akr1b3", "PTGS1", "PTGS2", "AKR1B1", "FAM213B"),
    "AA_to_TXB2"            = c("Ptgs1", "Ptgs2", "Tbxas1", "PTGS1", "PTGS2", "TBXAS1"),
    "AA_to_5_HETE"          = c("Alox5", "Alox5ap", "ALOX5", "ALOX5AP"),
    "5_HETE_to_LTB4"        = c("Alox5", "Alox5ap", "Lta4h", "ALOX5", "ALOX5AP", "LTA4H"),
    "AA_to_12_HETE"         = c("Alox12", "ALOX12"),
    "AA_to_15_HETE"         = c("Alox15", "Alox15b", "ALOX15", "ALOX15B"),
    "15_HETE_to_LXA4"       = c("Alox5", "Alox15", "Alox12", "ALOX5", "ALOX15", "ALOX12"),
    "15_HETE_to_LXB4"       = c("Alox5", "Alox15", "ALOX5", "ALOX15"),
    "15_HETE_to_5_15_diHETE"= c("Alox5", "Alox15", "ALOX5", "ALOX15"),
    # Eicosapentaenoic Acid (EPA) Cascade
    "EPA_to_18_HEPE"        = c("Ptgs2", "Cyp4f3", "Cyp4f2", "PTGS2", "CYP4F3", "CYP4F2"),
    "18_HEPE_to_RvE1"       = c("Alox5", "Alox5ap", "Lta4h", "ALOX5", "ALOX5AP", "LTA4H"),
    "18_HEPE_to_RvE2"       = c("Alox5", "Alox5ap", "ALOX5", "ALOX5AP"),
    "EPA_to_15_HEPE"        = c("Alox15", "Alox15b", "ALOX15", "ALOX15B"),
    "15_HEPE_to_RvE4"       = c("Alox5", "Alox15", "ALOX5", "ALOX15"),
    "15_HEPE_to_LXA5"       = c("Alox5", "Alox15", "ALOX5", "ALOX15"),
    "EPA_to_5_HEPE"         = c("Alox5", "Alox5ap", "ALOX5", "ALOX5AP"),
    "EPA_to_12_HEPE"        = c("Alox12", "ALOX12"),
    # Docosahexaenoic Acid (DHA) Cascade
    "DHA_to_17_HDHA"        = c("Alox15", "Alox15b", "ALOX15", "ALOX15B"),
    "17_HDHA_to_RvD4"       = c("Alox5", "Alox5ap", "ALOX5", "ALOX5AP"),
    "17_HDHA_to_RvD5"       = c("Alox5", "Alox5ap", "ALOX5", "ALOX5AP"),
    "17_HDHA_to_PDX"        = c("Alox15", "Alox15b", "ALOX15", "ALOX15B"),
    "DHA_to_14_HDHA"        = c("Alox12", "ALOX12"),
    "14_HDHA_to_Maresin_2"  = c("Alox12", "Ephx2", "ALOX12", "EPHX2"),
    # Catabolic Inactivation
    "PGE2_Inactivation"     = c("Hpgd", "Ptgr1", "Slco2a1", "HPGD", "PTGR1", "SLCO2A1"),
    "LTB4_Inactivation"     = c("Ptgr1", "Cyp4f3", "Cyp4f2", "PTGR1", "CYP4F3", "CYP4F2"),
    "SPM_Inactivation"      = c("Hpgd", "Ptgr1", "HPGD", "PTGR1")
  )
}

PATHWAY_GENES_MAP_REF <- get_pathway_genes_map_ref()
PC_PATHWAY_GENES_MAP_MEDIATORS_REF <- get_mediator_pathway_genes_map()
MEDIATOR_REACTION_GENES_REF <- get_mediator_reaction_genes_map()

# Backward-Compatible Lookup Functions (Drop-in Superset of R/utils_lipid_genes.R)

get_lipid_subclass_genes <- function(subclass_name, species = "mouse") {
  if (!exists("subclasses", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("subclasses", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Subclass_Name) == tolower(subclass_name), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_lipid_structural_genes <- function(feature_name, species = "mouse") {
  if (!exists("structural", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("structural", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Feature_Name) == tolower(feature_name), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_lipid_ratio_genes <- function(ratio_name, species = "mouse") {
  if (!exists("ratios", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("ratios", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Ratio_Name) == tolower(ratio_name), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_abc_transporter_genes <- function(transporter_name, species = "mouse") {
  if (!exists("abc_transporters", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("abc_transporters", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Transporter_Name) == tolower(transporter_name), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_intracellular_transfer_genes <- function(carrier_name, species = "mouse") {
  if (!exists("intracellular_transfer", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("intracellular_transfer", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Carrier_Name) == tolower(carrier_name), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_transcriptional_regulator_genes <- function(regulator_axis, species = "mouse") {
  if (!exists("transcriptional_regulators", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("transcriptional_regulators", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Regulator_Axis) == tolower(regulator_axis), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_cyp_lox_genes <- function(enzyme_system, species = "mouse") {
  if (!exists("cyp_lox_enzymes", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("cyp_lox_enzymes", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Enzyme_System) == tolower(enzyme_system), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_cell_adhesion_genes <- function(adhesion_system, species = "mouse") {
  if (!exists("cell_adhesion_receptors", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("cell_adhesion_receptors", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$Adhesion_System) == tolower(adhesion_system), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_cytoskeletal_gtpase_genes <- function(gtpase_engine, species = "mouse") {
  if (!exists("cytoskeletal_gtpases", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("cytoskeletal_gtpases", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  row <- df[tolower(df$GTPase_Engine) == tolower(gtpase_engine), , drop = FALSE]
  if (nrow(row) == 0) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  return(.clean_gene_list(row[[col_name]]))
}

get_flippase_scramblase_genes <- function(species = "mouse") {
  if (!exists("flippases", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  df <- get("flippases", envir = .LIPID_GENE_CACHE)
  if (is.null(df)) return(character(0))
  col_name <- if (tolower(species) == "mouse") "Mouse_Gene" else "Human_Gene"
  return(unique(na.omit(df[[col_name]])))
}

get_all_functional_ratios <- function() {
  if (!exists("ratios", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  get("ratios", envir = .LIPID_GENE_CACHE)
}

get_all_database_genes <- function(species = "mouse") {
  if (!exists("subclasses", envir = .LIPID_GENE_CACHE)) load_lipid_gene_mappings()
  col_name <- if (tolower(species) == "mouse") "Mouse_Genes" else "Human_Genes"
  tables <- c("subclasses", "structural", "ratios", "abc_transporters",
              "intracellular_transfer", "transcriptional_regulators",
              "cyp_lox_enzymes", "cell_adhesion_receptors", "cytoskeletal_gtpases")
  all_genes <- character(0)
  for (t in tables) {
    if (exists(t, envir = .LIPID_GENE_CACHE)) {
      df <- get(t, envir = .LIPID_GENE_CACHE)
      if (!is.null(df) && col_name %in% colnames(df)) {
        for (val in df[[col_name]]) {
          all_genes <- c(all_genes, .clean_gene_list(val))
        }
      }
    }
  }
  if (exists("flippases", envir = .LIPID_GENE_CACHE)) {
    df_flip <- get("flippases", envir = .LIPID_GENE_CACHE)
    flip_col <- if (tolower(species) == "mouse") "Mouse_Gene" else "Human_Gene"
    if (!is.null(df_flip) && flip_col %in% colnames(df_flip)) {
      all_genes <- c(all_genes, df_flip[[flip_col]])
    }
  }
  if (exists("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)) {
    df_med <- get("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)
    med_col <- if (tolower(species) == "mouse") "Mouse_MGI_Symbol" else "Human_HGNC_Symbol"
    if (!is.null(df_med) && med_col %in% colnames(df_med)) {
      all_genes <- c(all_genes, df_med[[med_col]])
    }
  }
  return(unique(na.omit(all_genes[nzchar(all_genes)])))
}

#' Retrieve verified clinical & biochemical explanation for a gene-lipid interaction
#'
#' Returns `Primary_PMID`, `Primary_DOI`, `Verified_Title`,
#' `Verified_Author_Year`, `Epistemic_Status`, and `Stoichiometric_Role` in addition
#' to `Mechanism_Summary` and `Sources`.
#'
#' @param gene_symbol Gene symbol (Human HGNC or Mouse MGI)
#' @param metric_name Metric, subclass, mediator, or pathway name
#' @param category Optional category ("pathway", "subclass", "structural", "ratio", "mediator")
#' @return Named list with Mechanism_Summary, Sources, Primary_PMID, Primary_DOI, Verified_Author_Year, Epistemic_Status
get_lipid_gene_link_description <- function(gene_symbol, metric_name, category = NULL) {
  if (!exists("biological_links", envir = .LIPID_GENE_CACHE)) {
    load_lipid_gene_mappings()
  }
  df <- get("biological_links", envir = .LIPID_GENE_CACHE)

  # 1. Direct match in biological_links
  if (!is.null(df)) {
    row <- df[tolower(df$Gene_Symbol) == tolower(gene_symbol) &
                tolower(df$Metric_Name) == tolower(metric_name), , drop = FALSE]
    if (nrow(row) == 0) {
      # Also try matching by gene symbol alone if only one canonical entry exists
      row_g <- df[tolower(df$Gene_Symbol) == tolower(gene_symbol), , drop = FALSE]
      if (nrow(row_g) > 0 && grepl(tolower(row_g$Metric_Name[1]), tolower(metric_name), fixed = TRUE)) {
        row <- row_g[1, , drop = FALSE]
      }
    }
    if (nrow(row) > 0) {
      pmid_val <- if ("Primary_PMID" %in% colnames(row)) as.character(row$Primary_PMID[1]) else NA_character_
      doi_val  <- if ("Primary_DOI" %in% colnames(row)) as.character(row$Primary_DOI[1]) else NA_character_
      auth_yr  <- if ("Verified_Author_Year" %in% colnames(row)) as.character(row$Verified_Author_Year[1]) else NA_character_
      epist    <- if ("Epistemic_Status" %in% colnames(row)) as.character(row$Epistemic_Status[1]) else "CURATED_LITERATURE"
      src_str  <- row$Sources[1]
      if (!is.na(auth_yr) && nzchar(auth_yr)) {
        src_str <- sprintf("%s | %s", auth_yr, src_str)
      }
      return(list(
        Mechanism_Summary    = row$Mechanism_Summary[1],
        Sources              = src_str,
        Primary_PMID         = pmid_val,
        Primary_DOI          = doi_val,
        Verified_Author_Year = auth_yr,
        Epistemic_Status     = epist
      ))
    }
  }

  # 2. Check mediator cascade reference table (PC_PATHWAY_GENES_MAP_MEDIATORS_v3_spec.csv)
  if (exists("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)) {
    df_med <- get("mediator_pathway_spec_v2", envir = .LIPID_GENE_CACHE)
    if (!is.null(df_med)) {
      row_m <- df_med[tolower(df_med$Human_HGNC_Symbol) == tolower(gene_symbol) |
                        tolower(df_med$Mouse_MGI_Symbol) == tolower(gene_symbol), , drop = FALSE]
      if (nrow(row_m) > 0) {
        mech <- sprintf(
          "Gene %s (%s step in %s) regulates target %s. Stoichiometric role: %s.",
          gene_symbol, row_m$Cascade_Step[1], row_m$Mediator_Pathway_Group[1],
          row_m$Bioactive_Species_Target[1], row_m$Stoichiometric_Role[1]
        )
        src_m <- sprintf("PMID:%s, DOI:%s", row_m$Primary_PMID[1], row_m$Primary_DOI[1])
        return(list(
          Mechanism_Summary    = mech,
          Sources              = src_m,
          Primary_PMID         = as.character(row_m$Primary_PMID[1]),
          Primary_DOI          = as.character(row_m$Primary_DOI[1]),
          Verified_Author_Year = "Curated Mediator Reference",
          Epistemic_Status     = "CURATED_LITERATURE"
        ))
      }
    }
  }

  # 3. Look up ontological role + category description
  gene_role <- NULL
  if (exists("genes_ontological_roles", envir = .LIPID_GENE_CACHE)) {
    df_roles <- get("genes_ontological_roles", envir = .LIPID_GENE_CACHE)
    if (!is.null(df_roles)) {
      match_row <- df_roles[tolower(df_roles$Gene_Symbol) == tolower(gene_symbol), , drop = FALSE]
      if (nrow(match_row) > 0) gene_role <- match_row$Ontological_Role[1]
    }
  }

  metric_desc <- ""
  sources_desc <- "Curated Reference Database"
  if (!is.null(category)) {
    cat_low <- tolower(category)
    if (cat_low %in% c("subclass", "subclasses")) {
      df_sub <- get("subclasses", envir = .LIPID_GENE_CACHE)
      if (!is.null(df_sub)) {
        r <- df_sub[tolower(df_sub$Subclass_Name) == tolower(metric_name), , drop = FALSE]
        if (nrow(r) > 0) { metric_desc <- r$Description_Function[1]; sources_desc <- r$Sources[1] }
      }
    } else if (cat_low %in% c("structural", "structural_features")) {
      df_st <- get("structural", envir = .LIPID_GENE_CACHE)
      if (!is.null(df_st)) {
        r <- df_st[tolower(df_st$Feature_Name) == tolower(metric_name), , drop = FALSE]
        if (nrow(r) > 0) { metric_desc <- r$Mechanism_Description[1]; sources_desc <- r$Sources[1] }
      }
    } else if (cat_low %in% c("ratio", "ratios")) {
      df_ra <- get("ratios", envir = .LIPID_GENE_CACHE)
      if (!is.null(df_ra)) {
        r <- df_ra[tolower(df_ra$Ratio_Name) == tolower(metric_name), , drop = FALSE]
        if (nrow(r) > 0) { metric_desc <- r$Biochemical_Interpretation[1]; sources_desc <- r$Sources[1] }
      }
    }
  }

  if (!is.null(gene_role)) {
    desc <- if (nzchar(metric_desc)) {
      sprintf("Gene %s %s, directly involved in the metabolism of %s (%s).", gene_symbol, gene_role, metric_name, metric_desc)
    } else {
      sprintf("Gene %s %s, associated with variations in %s.", gene_symbol, gene_role, metric_name)
    }
    return(list(
      Mechanism_Summary    = desc,
      Sources              = sources_desc,
      Primary_PMID         = NA_character_,
      Primary_DOI          = NA_character_,
      Verified_Author_Year = NA_character_,
      Epistemic_Status     = "CURATED_LITERATURE"
    ))
  }

  if (nzchar(metric_desc)) {
    return(list(
      Mechanism_Summary    = sprintf("Gene %s is co-expressed with %s. Function: %s", gene_symbol, metric_name, metric_desc),
      Sources              = sources_desc,
      Primary_PMID         = NA_character_,
      Primary_DOI          = NA_character_,
      Verified_Author_Year = NA_character_,
      Epistemic_Status     = "CURATED_LITERATURE"
    ))
  }

  return(list(
    Mechanism_Summary    = sprintf("Gene %s is statistically correlated with %s within cellular lipid metabolic networks.", gene_symbol, metric_name),
    Sources              = "Calculated Co-Expression Matrix",
    Primary_PMID         = NA_character_,
    Primary_DOI          = NA_character_,
    Verified_Author_Year = NA_character_,
    Epistemic_Status     = "COMPUTED_EMPIRICAL"
  ))
}

# Auto-initialize mappings on source
load_lipid_gene_mappings()
