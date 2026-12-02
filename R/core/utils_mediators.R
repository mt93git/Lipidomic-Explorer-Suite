# Author: Maxence Tricaud (@mt93git, ORCID 0009-0000-0737-5110)
# R/core/utils_mediators.R
# Bioactive Lipid Mediators Nomenclature Parser, Color Palettes,
# and Enzymatic Ratio Engine for Lipidomic Explorer Suite.


resolve_mediators_cascades_csv_path <- function() {
  env_override <- Sys.getenv("LIPIDOMIC_MEDIATORS_CASCADES_CSV", unset = "")
  candidates <- c(
    if (nzchar(env_override)) env_override else character(0),
    file.path("data", "bioactive_lipid_mediators_cascades.csv"),
    file.path(getwd(), "data", "bioactive_lipid_mediators_cascades.csv")
  )
  for (p in candidates) {
    if (nzchar(p) && file.exists(p)) return(normalizePath(p, mustWork = FALSE))
  }
  return(NULL)
}

MEDIATOR_SUBCLASS_COLORS <- c(
  "Prostanoid"          = "#D95F02",
  "Leukotriene"         = "#E41A1C",
  "Lipoxin"             = "#1B9E77",
  "Resolvin_E"          = "#377EB8",
  "Resolvin_D"          = "#2B8cbe",
  "Protectin"           = "#4DAF4A",
  "Maresin"             = "#008837",
  "HETE_Oxylipin"       = "#FB8072",
  "HEPE_Oxylipin"       = "#80B1D3",
  "HDHA_Oxylipin"       = "#66C2A5",
  "PUFA_Precursor"      = "#7570B3",
  "Oxysterol"           = "#E6AB02",
  "Sphingoid_Phosphate" = "#A6761D",
  "Endocannabinoid_PAF" = "#984EA3"
)

MEDIATOR_ORIGIN_COLORS <- c(
  "AA"        = "#E15759",
  "EPA"       = "#76B7B2",
  "DHA"       = "#EDC948",
  "DPA"       = "#F28E2B",
  "Sterol"    = "#9C755F",
  "Sphingoid" = "#B07AA1"
)

MEDIATOR_IMMUNE_ROLE_COLORS <- c(
  "Pro-resolving"     = "#1B9E77",
  "Pro-inflammatory"  = "#D95F02",
  "Pathway_Precursor" = "#377EB8",
  "Ambivalent"        = "#7570B3",
  "Structural"        = "#999999"
)

MEDIATOR_KNOWN_METADATA <- list(
  "PGE2"                = list(subclass = "Prostanoid",      origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "PTGS1/PTGS2/PTGES"),
  "PGD2"                = list(subclass = "Prostanoid",      origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "PTGS1/PTGS2/HPGDS"),
  "PGF2A"               = list(subclass = "Prostanoid",      origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "PTGS1/PTGS2/AKR1B1"),
  "PGF2ALPHA"           = list(subclass = "Prostanoid",      origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "PTGS1/PTGS2/AKR1B1"),
  "PGI2"                = list(subclass = "Prostanoid",      origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "PTGS1/PTGS2/PTGIS"),
  "6_KETO_PGF1A"        = list(subclass = "Prostanoid",      origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "PTGIS"),
  "TXB2"                = list(subclass = "Prostanoid",      origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "TBXAS1"),
  "TXA2"                = list(subclass = "Prostanoid",      origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "TBXAS1"),
  "LTB4"                = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX5/ALOX5AP/LTA4H"),
  "20_OH_LTB4"          = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "CYP4F3"),
  "20_COOH_LTB4"        = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "CYP4F3"),
  "6_TRANS_LTB4"        = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX5"),
  "6_TRANS_12_EPI_LTB4" = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX5"),
  "LTC4"                = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX5/LTC4S"),
  "LTD4"                = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "GGT1/GGT5"),
  "LTE4"                = list(subclass = "Leukotriene",     origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "DPEP1/DPEP2"),
  "LXA4"                = list(subclass = "Lipoxin",         origin = "AA",  role = "Pro-resolving",     c = 20, db = 4, enzyme = "ALOX5/ALOX15/ALOX12"),
  "LXB4"                = list(subclass = "Lipoxin",         origin = "AA",  role = "Pro-resolving",     c = 20, db = 4, enzyme = "ALOX5/ALOX15"),
  "15_EPI_LXA4"         = list(subclass = "Lipoxin",         origin = "AA",  role = "Pro-resolving",     c = 20, db = 4, enzyme = "PTGS2/ALOX5"),
  "15_EPI_LXB4"         = list(subclass = "Lipoxin",         origin = "AA",  role = "Pro-resolving",     c = 20, db = 4, enzyme = "PTGS2/ALOX5"),
  "LXA5"                = list(subclass = "Lipoxin",         origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "ALOX5/ALOX15"),
  "LXB5"                = list(subclass = "Lipoxin",         origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "ALOX5/ALOX15"),
  "5_15_DIHETE"         = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pathway_Precursor", c = 20, db = 4, enzyme = "ALOX5/ALOX15"),
  "5_HETE"              = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX5"),
  "8_HETE"              = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "ALOX15B"),
  "11_HETE"             = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Ambivalent",        c = 20, db = 4, enzyme = "PTGS1/PTGS2"),
  "12_HETE"             = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "ALOX12"),
  "15_HETE"             = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pathway_Precursor", c = 20, db = 4, enzyme = "ALOX15"),
  "20_HETE"             = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "CYP4A11/CYP4F2"),
  "5_OXO_ETE"           = list(subclass = "HETE_Oxylipin",   origin = "AA",  role = "Pro-inflammatory",  c = 20, db = 4, enzyme = "OXER1"),
  "RVE1"                = list(subclass = "Resolvin_E",      origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "CYP450/ALOX5/LTA4H"),
  "RVE2"                = list(subclass = "Resolvin_E",      origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "CYP450/ALOX5"),
  "RVE3"                = list(subclass = "Resolvin_E",      origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "ALOX15"),
  "RVE4"                = list(subclass = "Resolvin_E",      origin = "EPA", role = "Pro-resolving",     c = 20, db = 5, enzyme = "ALOX15/ALOX5"),
  "5_HEPE"              = list(subclass = "HEPE_Oxylipin",   origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "ALOX5"),
  "11_HEPE"             = list(subclass = "HEPE_Oxylipin",   origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "PTGS2"),
  "12_HEPE"             = list(subclass = "HEPE_Oxylipin",   origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "ALOX12"),
  "15_HEPE"             = list(subclass = "HEPE_Oxylipin",   origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "ALOX15"),
  "18_HEPE"             = list(subclass = "HEPE_Oxylipin",   origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "CYP450/PTGS2"),
  "RVD1"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "RVD2"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "RVD3"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "RVD4"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "RVD5"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "RVD6"                = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15/ALOX5"),
  "17_EPI_RVD1"         = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "PTGS2/ALOX5"),
  "17_EPI_RVD3"         = list(subclass = "Resolvin_D",      origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "PTGS2/ALOX5"),
  "PD1"                 = list(subclass = "Protectin",       origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15"),
  "NPD1"                = list(subclass = "Protectin",       origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15"),
  "PDX"                 = list(subclass = "Protectin",       origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15"),
  "10S_17S_DIHDHA"      = list(subclass = "Protectin",       origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX15"),
  "MAR1"                = list(subclass = "Maresin",         origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX12"),
  "MARESIN_1"           = list(subclass = "Maresin",         origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX12"),
  "MAR2"                = list(subclass = "Maresin",         origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX12/EPHX2"),
  "MARESIN_2"           = list(subclass = "Maresin",         origin = "DHA", role = "Pro-resolving",     c = 22, db = 6, enzyme = "ALOX12/EPHX2"),
  "4_HDHA"              = list(subclass = "HDHA_Oxylipin",   origin = "DHA", role = "Pathway_Precursor", c = 22, db = 6, enzyme = "ALOX5"),
  "7_HDHA"              = list(subclass = "HDHA_Oxylipin",   origin = "DHA", role = "Pathway_Precursor", c = 22, db = 6, enzyme = "ALOX5"),
  "14_HDHA"             = list(subclass = "HDHA_Oxylipin",   origin = "DHA", role = "Pathway_Precursor", c = 22, db = 6, enzyme = "ALOX12"),
  "17_HDHA"             = list(subclass = "HDHA_Oxylipin",   origin = "DHA", role = "Pathway_Precursor", c = 22, db = 6, enzyme = "ALOX15"),
  "AA"                  = list(subclass = "PUFA_Precursor",  origin = "AA",  role = "Pathway_Precursor", c = 20, db = 4, enzyme = "PLA2G4A"),
  "EPA"                 = list(subclass = "PUFA_Precursor",  origin = "EPA", role = "Pathway_Precursor", c = 20, db = 5, enzyme = "PLA2G4A"),
  "DHA"                 = list(subclass = "PUFA_Precursor",  origin = "DHA", role = "Pathway_Precursor", c = 22, db = 6, enzyme = "PLA2G4A/PNPLA8"),
  "DPA"                 = list(subclass = "PUFA_Precursor",  origin = "DPA", role = "Pathway_Precursor", c = 22, db = 5, enzyme = "ELOVL2"),
  "S1P"                 = list(subclass = "Sphingoid_Phosphate", origin = "Sphingoid", role = "Ambivalent", c = 18, db = 1, enzyme = "SPHK1/SPHK2"),
  "C1P"                 = list(subclass = "Sphingoid_Phosphate", origin = "Sphingoid", role = "Ambivalent", c = 18, db = 1, enzyme = "CERK"),
  "PAF"                 = list(subclass = "Endocannabinoid_PAF", origin = "AA", role = "Pro-inflammatory", c = 18, db = 0, enzyme = "LPCAT2"),
  "2_AG"                = list(subclass = "Endocannabinoid_PAF", origin = "AA", role = "Ambivalent",       c = 20, db = 4, enzyme = "DAGLA/DAGLB"),
  "AEA"                 = list(subclass = "Endocannabinoid_PAF", origin = "AA", role = "Ambivalent",       c = 20, db = 4, enzyme = "NAPEPLD")
)

normalize_mediator_key <- function(x) {
  if (is.null(x) || is.na(x)) return("")
  s <- trimws(as.character(x))
  s <- gsub("[[:space:]_-]+", "_", s)
  s <- gsub("[^A-Za-z0-9_]", "", s)
  toupper(s)
}

load_mediators_cascades_table <- local({
  cache <- NULL
  function() {
    if (!is.null(cache)) return(cache)
    p <- resolve_mediators_cascades_csv_path()
    if (!is.null(p) && file.exists(p)) {
      cache <<- tryCatch(
        read.csv(p, stringsAsFactors = FALSE, check.names = FALSE),
        error = function(e) NULL
      )
    }
    cache
  }
})

is_lipid_mediator_species <- function(lipid_name) {
  if (is.null(lipid_name) || length(lipid_name) == 0) return(logical(0))
  sapply(lipid_name, function(nm) {
    if (is.na(nm) || !nzchar(trimws(nm))) return(FALSE)
    key <- normalize_mediator_key(nm)
    if (key %in% names(MEDIATOR_KNOWN_METADATA)) return(TRUE)
    if (grepl("^(PG[DEFGI][123]|TX[AB][23]|LT[BCDE][345]|LX[AB][45]|RVD[1-6]|RVE[1-4]|MAR[12]|MARESIN|PD1|NPD1|PDX)", key)) return(TRUE)
    if (grepl("(HETE|HEPE|HDHA|DIHETE|HPETE|HPEPE|HPDHA|OXO_ETE|EET|DIHOME|EPOME|OXYSTEROL|OHC)$", key)) return(TRUE)
    FALSE
  })
}

parse_lipid_name_mediator <- function(lipid_name) {
  raw <- if (is.null(lipid_name) || is.na(lipid_name)) "" else trimws(as.character(lipid_name))
  key <- normalize_mediator_key(raw)

  info <- MEDIATOR_KNOWN_METADATA[[key]]
  if (is.null(info)) {
    if (grepl("RVD|HDHA|PD1|NPD1|PDX|MAR", key)) {
      sub_cls <- if (grepl("RVD", key)) "Resolvin_D" else if (grepl("MAR", key)) "Maresin" else if (grepl("PD", key)) "Protectin" else "HDHA_Oxylipin"
      role <- if (grepl("HDHA", key)) "Pathway_Precursor" else "Pro-resolving"
      info <- list(subclass = sub_cls, origin = "DHA", role = role, c = 22, db = 6, enzyme = "ALOX15/ALOX12/ALOX5")
    } else if (grepl("RVE|HEPE|LXA5|LXB5", key)) {
      sub_cls <- if (grepl("RVE", key)) "Resolvin_E" else if (grepl("LX", key)) "Lipoxin" else "HEPE_Oxylipin"
      role <- if (grepl("HEPE", key)) "Pathway_Precursor" else "Pro-resolving"
      info <- list(subclass = sub_cls, origin = "EPA", role = role, c = 20, db = 5, enzyme = "CYP450/ALOX15/ALOX5")
    } else if (grepl("LX[AB]4", key)) {
      info <- list(subclass = "Lipoxin", origin = "AA", role = "Pro-resolving", c = 20, db = 4, enzyme = "ALOX5/ALOX15")
    } else if (grepl("PG[DEFGI]|TX[AB]", key)) {
      info <- list(subclass = "Prostanoid", origin = "AA", role = "Pro-inflammatory", c = 20, db = 4, enzyme = "PTGS1/PTGS2")
    } else if (grepl("LT[BCDE]", key)) {
      info <- list(subclass = "Leukotriene", origin = "AA", role = "Pro-inflammatory", c = 20, db = 4, enzyme = "ALOX5/LTA4H/LTC4S")
    } else if (grepl("HETE|DIHETE|EET|OXO_ETE", key)) {
      role <- if (grepl("15_HETE|5_15", key)) "Pathway_Precursor" else "Pro-inflammatory"
      info <- list(subclass = "HETE_Oxylipin", origin = "AA", role = role, c = 20, db = 4, enzyme = "ALOX5/ALOX12/ALOX15")
    } else if (grepl("OHC|OXYSTEROL", key)) {
      info <- list(subclass = "Oxysterol", origin = "Sterol", role = "Ambivalent", c = 27, db = 1, enzyme = "CH25H/CYP27A1")
    } else {
      info <- list(subclass = "HETE_Oxylipin", origin = "AA", role = "Ambivalent", c = 20, db = 4, enzyme = "Unassigned")
    }
  }

  c_num <- as.numeric(info$c)
  db_num <- as.numeric(info$db)
  len_cls <- if (c_num <= 21) "LCFA" else "VLCFA"
  sat_cls <- if (db_num == 0) "SFA" else if (db_num == 1) "MUFA" else "PUFA"
  comp_cls <- paste0(len_cls, "-", sat_cls)

  list(
    Lipid_Name = raw,
    Clean_Name = raw,
    is_internal_standard = FALSE,
    standard_tag = NA_character_,
    adduct = NA_character_,
    subclass = as.character(info$subclass),
    hyperclass = as.character(info$origin),
    lipid_class = as.character(info$subclass),
    modification = "standard",
    resolution_tier = "Tier 4: Molecular Species",
    parsing_status = "fully_resolved",
    suggested_candidates = "",
    nCchain1 = c_num,
    DBchain1 = db_num,
    nCchain2 = NA_real_,
    DBchain2 = NA_real_,
    Chain1_Class = comp_cls,
    Chain2_Class = NA_character_,
    Composite_Class = comp_cls,
    Total_Carbons = c_num,
    Total_DB = db_num,
    Has_SCFA = FALSE,
    Has_MCFA = FALSE,
    Has_LCFA = (c_num >= 13 && c_num <= 21),
    Has_VLCFA = (c_num > 21),
    Has_SFA = (db_num == 0),
    Has_MUFA = (db_num == 1),
    Has_PUFA = (db_num >= 2),
    Has_AA = (info$origin == "AA"),
    Has_EPA = (info$origin == "EPA"),
    Has_DHA = (info$origin == "DHA"),
    Immune_Role = as.character(info$role),
    Biosynthetic_Origin = as.character(info$origin)
  )
}

get_mediator_color_map <- function(level = c("subclass", "hyperclass", "Immune_Role")) {
  level <- match.arg(level)
  if (level == "subclass") return(MEDIATOR_SUBCLASS_COLORS)
  if (level == "hyperclass") return(MEDIATOR_ORIGIN_COLORS)
  MEDIATOR_IMMUNE_ROLE_COLORS
}

compute_mediator_ratios <- function(df_processed, eps = 1e-6) {
  if (is.null(df_processed) || !is.data.frame(df_processed) || nrow(df_processed) == 0) return(NULL)
  lip_col <- if ("Lipid_Name" %in% names(df_processed)) "Lipid_Name" else names(df_processed)[1]
  sample_cols <- setdiff(names(df_processed), lip_col)
  if (length(sample_cols) == 0) return(NULL)

  norm_keys <- sapply(df_processed[[lip_col]], normalize_mediator_key)
  get_med <- function(candidates) {
    cand_norm <- toupper(candidates)
    idx <- which(norm_keys %in% cand_norm)
    if (length(idx) == 0) return(rep(0, length(sample_cols)))
    mat <- as.matrix(df_processed[idx, sample_cols, drop = FALSE])
    colSums(mat, na.rm = TRUE)
  }

  pge2   <- get_med(c("PGE2"))
  pgd2   <- get_med(c("PGD2"))
  pgf2a  <- get_med(c("PGF2A", "PGF2ALPHA"))
  txb2   <- get_med(c("TXB2", "TXA2"))
  ltb4   <- get_med(c("LTB4"))
  lxa4   <- get_med(c("LXA4", "15_EPI_LXA4"))
  lxb4   <- get_med(c("LXB4", "15_EPI_LXB4"))
  lxa5   <- get_med(c("LXA5"))
  rve1   <- get_med(c("RVE1"))
  rve2   <- get_med(c("RVE2"))
  rve4   <- get_med(c("RVE4"))
  rvd1   <- get_med(c("RVD1", "17_EPI_RVD1"))
  rvd2   <- get_med(c("RVD2"))
  rvd3   <- get_med(c("RVD3", "17_EPI_RVD3"))
  rvd4   <- get_med(c("RVD4"))
  rvd5   <- get_med(c("RVD5"))
  pd1    <- get_med(c("PD1", "NPD1", "PDX", "10S_17S_DIHDHA"))
  mar1   <- get_med(c("MAR1", "MARESIN_1", "MAR2", "MARESIN_2"))
  hete5  <- get_med(c("5_HETE"))
  hete12 <- get_med(c("12_HETE"))
  hete15 <- get_med(c("15_HETE"))
  hepe18 <- get_med(c("18_HEPE"))
  hdha14 <- get_med(c("14_HDHA"))
  hdha17 <- get_med(c("17_HDHA"))

  spm_total <- lxa4 + lxb4 + lxa5 + rve1 + rve2 + rve4 + rvd1 + rvd2 + rvd3 + rvd4 + rvd5 + pd1 + mar1
  proinflam_total <- ltb4 + pge2 + pgd2 + pgf2a + txb2 + hete5

  aa_pool  <- pge2 + pgd2 + pgf2a + txb2 + ltb4 + lxa4 + lxb4 + hete5 + hete12 + hete15 + get_med(c("AA", "5_15_DIHETE", "6_TRANS_LTB4", "6_TRANS_12_EPI_LTB4", "LTD4"))
  epa_pool <- lxa5 + rve1 + rve2 + rve4 + hepe18 + get_med(c("EPA", "5_HEPE", "11_HEPE", "12_HEPE", "15_HEPE"))
  dha_pool <- rvd1 + rvd2 + rvd3 + rvd4 + rvd5 + pd1 + mar1 + hdha14 + hdha17 + get_med(c("DHA"))
  total_ox <- pmax(aa_pool + epa_pool + dha_pool, eps)

  out <- data.frame(
    Sample                 = sample_cols,
    PGE2_to_LXA4           = (pge2 + eps) / (lxa4 + eps),
    LTB4_to_RvD4           = (ltb4 + eps) / (rvd4 + eps),
    LTB4_to_RvE1           = (ltb4 + eps) / (rve1 + eps),
    LTB4_to_PD1            = (ltb4 + eps) / (pd1 + eps),
    LTB4_to_MaR1           = (ltb4 + eps) / (mar1 + eps),
    PGD2_to_PGE2           = (pgd2 + eps) / (pge2 + eps),
    TXB2_to_PGD2           = (txb2 + eps) / (pgd2 + eps),
    HEPE18_to_HETE5        = (hepe18 + eps) / (hete5 + eps),
    HDHA17_to_HETE5        = (hdha17 + eps) / (hete5 + eps),
    Total_SPM_to_ProInflam = (spm_total + eps) / (proinflam_total + eps),
    AA_Oxylipin_Fraction   = aa_pool / total_ox,
    EPA_Oxylipin_Fraction  = epa_pool / total_ox,
    DHA_Oxylipin_Fraction  = dha_pool / total_ox,
    stringsAsFactors = FALSE
  )
  out
}

compute_coupled_precursor_mediator_ratios <- function(df_processed, anno = NULL, eps = 1e-6) {
  if (is.null(df_processed) || !is.data.frame(df_processed) || nrow(df_processed) == 0) return(NULL)
  lip_col <- if ("Lipid_Name" %in% names(df_processed)) "Lipid_Name" else names(df_processed)[1]
  sample_cols <- setdiff(names(df_processed), lip_col)
  if (length(sample_cols) == 0) return(NULL)

  lip_names <- as.character(df_processed[[lip_col]])
  is_med <- is_lipid_mediator_species(lip_names)
  if (sum(is_med) == 0 || sum(!is_med) == 0) return(NULL)

  norm_keys <- sapply(lip_names, normalize_mediator_key)
  get_med <- function(candidates) {
    cand_norm <- toupper(candidates)
    idx <- which(is_med & (norm_keys %in% cand_norm))
    if (length(idx) == 0) return(rep(0, length(sample_cols)))
    mat <- as.matrix(df_processed[idx, sample_cols, drop = FALSE])
    colSums(mat, na.rm = TRUE)
  }

  pge2   <- get_med(c("PGE2"))
  pgd2   <- get_med(c("PGD2"))
  pgf2a  <- get_med(c("PGF2A", "PGF2ALPHA"))
  txb2   <- get_med(c("TXB2", "TXA2"))
  ltb4   <- get_med(c("LTB4"))
  lxa4   <- get_med(c("LXA4", "15_EPI_LXA4"))
  lxb4   <- get_med(c("LXB4", "15_EPI_LXB4"))
  lxa5   <- get_med(c("LXA5"))
  rve1   <- get_med(c("RVE1"))
  rve2   <- get_med(c("RVE2"))
  rve4   <- get_med(c("RVE4"))
  rvd1   <- get_med(c("RVD1", "17_EPI_RVD1"))
  rvd2   <- get_med(c("RVD2"))
  rvd3   <- get_med(c("RVD3", "17_EPI_RVD3"))
  rvd4   <- get_med(c("RVD4"))
  rvd5   <- get_med(c("RVD5"))
  pd1    <- get_med(c("PD1", "NPD1", "PDX", "10S_17S_DIHDHA"))
  mar1   <- get_med(c("MAR1", "MARESIN_1", "MAR2", "MARESIN_2"))
  hete5  <- get_med(c("5_HETE"))
  hete12 <- get_med(c("12_HETE"))
  hete15 <- get_med(c("15_HETE"))
  hepe18 <- get_med(c("18_HEPE"))
  hdha14 <- get_med(c("14_HDHA"))
  hdha17 <- get_med(c("17_HDHA"))

  spm_total <- lxa4 + lxb4 + lxa5 + rve1 + rve2 + rve4 + rvd1 + rvd2 + rvd3 + rvd4 + rvd5 + pd1 + mar1
  proinflam_total <- ltb4 + pge2 + pgd2 + pgf2a + txb2 + hete5

  aa_ox_pool  <- pge2 + pgd2 + pgf2a + txb2 + ltb4 + lxa4 + lxb4 + hete5 + hete12 + hete15 +
                 get_med(c("5_15_DIHETE", "6_TRANS_LTB4", "6_TRANS_12_EPI_LTB4", "LTD4"))
  epa_ox_pool <- lxa5 + rve1 + rve2 + rve4 + hepe18 + get_med(c("5_HEPE", "11_HEPE", "12_HEPE", "15_HEPE"))
  dha_ox_pool <- rvd1 + rvd2 + rvd3 + rvd4 + rvd5 + pd1 + mar1 + hdha14 + hdha17
  total_ox    <- aa_ox_pool + epa_ox_pool + dha_ox_pool

  struct_df <- df_processed[!is_med, , drop = FALSE]
  struct_mat <- as.matrix(struct_df[, sample_cols, drop = FALSE])
  struct_names <- as.character(struct_df[[lip_col]])

  if (!is.null(anno) && is.data.frame(anno) && "Lipid_Name" %in% names(anno)) {
    m_idx <- match(struct_names, as.character(anno$Lipid_Name))
    sub_vec  <- as.character(anno$subclass[m_idx])
    has_aa   <- as.logical(anno$Has_AA[m_idx]);   has_aa[is.na(has_aa)]   <- FALSE
    has_epa  <- as.logical(anno$Has_EPA[m_idx]);  has_epa[is.na(has_epa)]  <- FALSE
    has_dha  <- as.logical(anno$Has_DHA[m_idx]);  has_dha[is.na(has_dha)]  <- FALSE
    has_pufa <- as.logical(anno$Has_PUFA[m_idx]); has_pufa[is.na(has_pufa)] <- FALSE
  } else {
    sub_vec  <- rep(NA_character_, length(struct_names))
    has_aa   <- grepl("20:4", struct_names)
    has_epa  <- grepl("20:5", struct_names)
    has_dha  <- grepl("22:6", struct_names)
    has_pufa <- has_aa | has_epa | has_dha | grepl(":([2-9]|1[0-2])", struct_names)
  }

  pl_diacyl_classes <- c("GP_PC", "GP_PC_E", "GP_PC_P", "GP_PE", "GP_PE_E", "GP_PE_P", "GP_PI", "GP_PS", "GP_PG", "GP_PA", "GP_BMP")
  lyso_pl_classes   <- c("GP_LPC", "GP_LPE", "GP_LPI", "GP_LPS", "GP_LPG", "GP_LPA")
  lands_pl_classes  <- c("GP_PC", "GP_PC_E", "GP_PC_P", "GP_PE", "GP_PE_E", "GP_PE_P", "GP_PI")
  lands_lyso_classes <- c("GP_LPC", "GP_LPE", "GP_LPI")

  sum_rows <- function(mask) {
    idx <- which(mask)
    if (length(idx) == 0) return(rep(0, length(sample_cols)))
    colSums(struct_mat[idx, , drop = FALSE], na.rm = TRUE)
  }

  is_pl <- !is.na(sub_vec) & (sub_vec %in% pl_diacyl_classes)
  pl_aa_pool <- sum_rows(is_pl & has_aa)
  if (sum(pl_aa_pool, na.rm = TRUE) == 0) pl_aa_pool <- sum_rows(has_aa)

  pl_epa_pool <- sum_rows(is_pl & has_epa)
  if (sum(pl_epa_pool, na.rm = TRUE) == 0) pl_epa_pool <- sum_rows(has_epa)

  pl_dha_pool <- sum_rows(is_pl & has_dha)
  if (sum(pl_dha_pool, na.rm = TRUE) == 0) pl_dha_pool <- sum_rows(has_dha)

  pl_pufa_pool <- sum_rows(is_pl & has_pufa)
  if (sum(pl_pufa_pool, na.rm = TRUE) == 0) pl_pufa_pool <- sum_rows(has_pufa)

  diacyl_pl_pool <- sum_rows(!is.na(sub_vec) & (sub_vec %in% lands_pl_classes))
  if (sum(diacyl_pl_pool, na.rm = TRUE) == 0) diacyl_pl_pool <- sum_rows(is_pl)

  lyso_pl_pool <- sum_rows(!is.na(sub_vec) & (sub_vec %in% lands_lyso_classes))
  if (sum(lyso_pl_pool, na.rm = TRUE) == 0) lyso_pl_pool <- sum_rows(!is.na(sub_vec) & (sub_vec %in% lyso_pl_classes))

  out <- data.frame(
    Sample                          = sample_cols,
    AA_Membrane_Mobilization_Index  = (aa_ox_pool + eps) / (pl_aa_pool + eps),
    EPA_Membrane_Conversion_Index   = (epa_ox_pool + eps) / (pl_epa_pool + eps),
    DHA_Membrane_to_SPM_Index       = (dha_ox_pool + eps) / (pl_dha_pool + eps),
    PGE2_to_Membrane_AA_Index       = (pge2 + eps) / (pl_aa_pool + eps),
    LTB4_to_Membrane_AA_Index       = (ltb4 + eps) / (pl_aa_pool + eps),
    Lands_Hydrolysis_Oxylipin_Index = ((lyso_pl_pool + eps) / (diacyl_pl_pool + eps)) * ((total_ox + eps) / (pl_pufa_pool + eps)),
    Substrate_Normalized_SPM_Switch = ((spm_total + eps) / (proinflam_total + eps)) / ((pl_dha_pool + pl_epa_pool + eps) / (pl_aa_pool + eps)),
    stringsAsFactors = FALSE
  )
  out
}

PC_PATHWAY_GENES_MAP_MEDIATORS_REF <- list(
  "Arachidonic Acid (AA) Pathway" = c(
    "PLA2G4A", "Pla2g4a", "PLA2G2A", "Pla2g2a", "PTGS1", "Ptgs1", "PTGS2", "Ptgs2",
    "PTGES", "Ptges", "PTGES2", "Ptges2", "PTGES3", "Ptges3", "HPGDS", "Hpgds",
    "PTGDS", "Ptgds", "PTGIS", "Ptgis", "TBXAS1", "Tbxas1", "ALOX5", "Alox5",
    "ALOX5AP", "Alox5ap", "LTA4H", "Lta4h", "LTC4S", "Ltc4s", "MGST2", "Mgst2",
    "MGST3", "Mgst3", "ALOX15", "Alox15", "ALOX15B", "Alox15b", "ALOX12", "Alox12",
    "HPGD", "Hpgd", "PTGR1", "Ptgr1", "CYP4F3", "Cyp4f3", "CYP4F2", "Cyp4f2",
    "SLCO2A1", "Slco2a1", "ABCC1", "Abcc1", "GGT1", "Ggt1", "DPEP1", "Dpep1",
    "PTGER1", "Ptger1", "PTGER2", "Ptger2", "PTGER3", "Ptger3", "PTGER4", "Ptger4",
    "PTGDR", "Ptgdr", "PTGDR2", "Ptgdr2", "PTGIR", "Ptgir", "TBXA2R", "Tbxa2r",
    "LTB4R", "Ltb4r", "LTB4R2", "Ltb4r2", "CYSLTR1", "Cysltr1", "CYSLTR2", "Cysltr2",
    "FPR2", "Fpr2"
  ),
  "Eicosapentaenoic Acid (EPA) Pathway" = c(
    "PLA2G4A", "Pla2g4a", "PTGS1", "Ptgs1", "PTGS2", "Ptgs2", "ALOX5", "Alox5",
    "ALOX5AP", "Alox5ap", "LTA4H", "Lta4h", "ALOX15", "Alox15", "ALOX15B", "Alox15b",
    "ALOX12", "Alox12", "CYP4F3", "Cyp4f3", "CYP4F2", "Cyp4f2", "HPGD", "Hpgd",
    "PTGR1", "Ptgr1", "CMKLR1", "Cmklr1", "LTB4R", "Ltb4r", "FPR2", "Fpr2",
    "TBXA2R", "Tbxa2r", "NR1H2", "Nr1h2"
  ),
  "Docosahexaenoic Acid (DHA) Pathway" = c(
    "PLA2G4A", "Pla2g4a", "ALOX15", "Alox15", "ALOX15B", "Alox15b", "ALOX12", "Alox12",
    "ALOX5", "Alox5", "ALOX5AP", "Alox5ap", "HPGD", "Hpgd", "FPR2", "Fpr2",
    "GPR18", "Gpr18", "GPR37", "Gpr37", "LGR6", "Lgr6", "GPR32", "Gpr32",
    "TBXA2R", "Tbxa2r", "LTB4R", "Ltb4r"
  )
)

get_mediator_pathway_genes_map <- function() {
  PC_PATHWAY_GENES_MAP_MEDIATORS_REF
}

PC_PATHWAY_LIPID_CLASSES_MEDIATORS_REF <- list(
  "Arachidonic Acid (AA) Pathway" = c(
    "AA_Prostanoid", "AA_Leukotriene", "AA_Lipoxin", "AA_HETE_Oxylipin", "AA_PUFA_Precursor",
    "AA_Prostaglandin", "AA_Thromboxane metabolite", "AA_Hydroxy fatty acid", "AA_Dihydroxy fatty acid", "AA_PUFA Precursor"
  ),
  "Eicosapentaenoic Acid (EPA) Pathway" = c(
    "EPA_HEPE_Oxylipin", "EPA_Lipoxin", "EPA_Resolvin_E", "EPA_PUFA_Precursor",
    "EPA_Hydroxy fatty acid", "EPA_Resolvin E-series", "EPA_PUFA Precursor"
  ),
  "Docosahexaenoic Acid (DHA) Pathway" = c(
    "DHA_HDHA_Oxylipin", "DHA_Protectin", "DHA_Resolvin_D", "DHA_Maresin", "DHA_PUFA_Precursor",
    "DHA_Hydroxy fatty acid", "DHA_Resolvin D-series", "DHA_PUFA Precursor"
  )
)

map_lipid_to_pathway_class <- function(hyperclass_vec, subclass_vec, reverse_map = NULL) {
  if (is.null(reverse_map)) {
    reverse_map <- c(
      "GP_LPC" = "LPC", "GP_LPE" = "LPE", "GP_LPG" = "LPG", "GP_LPI" = "LPI", "GP_LPS" = "LPS",
      "GP_PC" = "PC", "GP_PC_E" = "ePC", "GP_PC_P" = "ePC",
      "GP_PE" = "PE", "GP_PE_E" = "ePE", "GP_PE_P" = "ePE",
      "GP_PG" = "PG", "GP_PI" = "PI", "GP_PS" = "PS", "GP_PA" = "PA",
      "GP_LPA" = "LPA", "GP_CL" = "CL", "GP_BMP" = "PG",
      "ST_CE" = "CE", "SP_Cer" = "Cer", "SP_HexCer" = "HexCer", "SP_GlcCer" = "HexCer",
      "SP_LacCer" = "Hex2Cer", "SP_SM" = "SM", "GL_DAG" = "DG", "GL_TAG" = "TG",
      "FA_ACar" = "ACar"
    )
  }
  vapply(seq_along(subclass_vec), function(i) {
    sub_val <- as.character(subclass_vec[i])
    hyp_val <- as.character(hyperclass_vec[i])
    if (is.na(sub_val) || !nzchar(sub_val)) return(NA_character_)
    if (!is.na(hyp_val) && hyp_val %in% c("AA", "EPA", "DHA", "DPA", "Sterol", "Sphingoid")) {
      return(paste0(hyp_val, "_", sub_val))
    }
    if (sub_val %in% names(MEDIATOR_SUBCLASS_COLORS)) {
      return(paste0(ifelse(is.na(hyp_val) || !nzchar(hyp_val), "AA", hyp_val), "_", sub_val))
    }
    if (sub_val %in% names(reverse_map)) return(unname(reverse_map[[sub_val]]))
    if (sub_val %in% reverse_map) return(sub_val)
    NA_character_
  }, character(1))
}

to_pretty_class <- function(x) {
  if (is.null(x)) return(NULL)
  sapply(x, function(val) {
    if (!is.na(val) && grepl("^(AA|EPA|DHA|DPA)_", val)) {
      prefix <- sub("^([A-Z]+)_.*$", "\\1", val)
      suffix <- sub("^[A-Z]+_(.*)$", "\\1", val)
      paste0(suffix, " (", prefix, ")")
    } else {
      val
    }
  }, USE.NAMES = FALSE)
}

from_pretty_class <- function(x) {
  if (is.null(x)) return(NULL)
  sapply(x, function(val) {
    if (!is.na(val) && grepl(" \\([A-Z]+\\)$", val)) {
      prefix <- sub("^.* \\(([A-Z]+)\\)$", "\\1", val)
      suffix <- sub("^(.*) \\([A-Z]+\\)$", "\\1", val)
      paste0(prefix, "_", suffix)
    } else {
      val
    }
  }, USE.NAMES = FALSE)
}

if (!exists("compute_fast_cor_and_p", mode = "function")) {
  compute_fast_cor_and_p <- function(X, Y, method = "pearson") {
    if (is.null(X) || is.null(Y) || nrow(X) == 0 || nrow(Y) == 0) return(NULL)
    X_mat <- as.matrix(X); Y_mat <- as.matrix(Y)
    storage.mode(X_mat) <- "double"; storage.mode(Y_mat) <- "double"
    r_mat <- suppressWarnings(stats::cor(t(X_mat), t(Y_mat), method = method, use = "pairwise.complete.obs"))
    if (!is.matrix(r_mat)) {
      r_mat <- matrix(r_mat, nrow = nrow(X_mat), ncol = nrow(Y_mat), dimnames = list(rownames(X_mat), rownames(Y_mat)))
    }
    fin_x <- is.finite(X_mat) * 1.0; fin_y <- is.finite(Y_mat) * 1.0
    n_mat <- tcrossprod(fin_x, fin_y)
    valid <- is.finite(r_mat) & (n_mat >= 3)
    df_mat <- pmax(n_mat - 2, 1)
    r_clamped <- pmin(pmax(r_mat, -0.99999999), 0.99999999)
    t_mat <- r_clamped * sqrt(df_mat / pmax(1 - r_clamped^2, 1e-15))
    p_mat <- 2 * stats::pt(-abs(t_mat), df = df_mat)
    p_mat[abs(r_mat) >= 0.99999999 & valid] <- 0.0
    r_mat[!valid] <- NA_real_; p_mat[!valid] <- NA_real_
    list(r = r_mat, p = p_mat, n = n_mat)
  }
}
