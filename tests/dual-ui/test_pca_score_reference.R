# PCA score analysis, "Compare against" (pcs_ref): with reference groups chosen, only the pairs between a reference group
# and a non-reference group are tested (for example each microbe against each TLR agonist, not microbe vs microbe nor
# TLR vs TLR), and the multiple-testing correction runs over those pairs only. With no reference (the default), every
# pair is tested as before. The omnibus test still covers every chosen group. Synthetic data only. ASCII only.
for (pkg in c("shiny", "plotly", "htmltools")) if (!requireNamespace(pkg, quietly = TRUE)) {
  cat("SKIP test_pca_score_reference: package", pkg, "not installed\n"); quit(status = 0)
}
suppressPackageStartupMessages(library(shiny))
source("R/frontends/team/results_dashboard.R")
checks <- character()
check <- function(label, condition) { if (!isTRUE(condition)) stop(paste("FAIL:", label)); checks <<- c(checks, label) }

set.seed(20261130)
lev <- c("Microbe_A", "Microbe_B", "Microbe_C", "Agonist_1", "Agonist_2")
group <- rep(lev, each = 6); score <- rnorm(length(group), rep(c(0, 0.5, 1, 3, 3.5), each = 6), 0.5)
pair_ids <- function(res) sort(paste(pmin(res$pairs$A, res$pairs$B), pmax(res$pairs$A, res$pairs$B), sep = "|"))

all <- rd_pca_score_stats(score, group, test = "rank", correction = "BH")
check("no reference: every pair is tested", nrow(all$pairs) == choose(5, 2))
check("reference argument is optional and NULL keeps every pair", nrow(rd_pca_score_stats(score, group, "rank", "BH", reference = NULL)$pairs) == 10L)

ref <- rd_pca_score_stats(score, group, test = "rank", correction = "BH", reference = c("Agonist_1", "Agonist_2"))
expected <- sort(as.vector(outer(c("Microbe_A", "Microbe_B", "Microbe_C"), c("Agonist_1", "Agonist_2"), function(a, b) paste(pmin(a, b), pmax(a, b), sep = "|"))))
check("with references: only reference vs non-reference pairs (3 x 2)", identical(pair_ids(ref), expected))
check("no pair between two non-reference groups", !any(!ref$pairs$A %in% c("Agonist_1", "Agonist_2") & !ref$pairs$B %in% c("Agonist_1", "Agonist_2")))
check("no pair between two reference groups", !any(ref$pairs$A %in% c("Agonist_1", "Agonist_2") & ref$pairs$B %in% c("Agonist_1", "Agonist_2")))
check("the correction runs over the tested pairs only", isTRUE(all.equal(ref$pairs$p_adj, stats::p.adjust(ref$pairs$p_raw, "BH"))))
check("raw p-values of a pair do not change", isTRUE(all.equal(
  ref$pairs$p_raw[ref$pairs$A == "Microbe_A" & ref$pairs$B == "Agonist_1"],
  all$pairs$p_raw[all$pairs$A == "Microbe_A" & all$pairs$B == "Agonist_1"])))
check("the omnibus test still covers every chosen group", isTRUE(all.equal(ref$omnibus$p, all$omnibus$p)))
check("the result says which references it used", identical(ref$reference, c("Agonist_1", "Agonist_2")))
check("a reference that is not a chosen group is ignored", nrow(rd_pca_score_stats(score, group, "rank", "BH", reference = c("Agonist_1", "Absent"))$pairs) == 4L)
check("references covering every group fall back to every pair", nrow(rd_pca_score_stats(score, group, "rank", "BH", reference = lev)$pairs) == 10L)

# The card's control, after "Groups to compare", and the server passing it on.
ui <- as.character(rd_pca_score_ui(shiny::NS("rd")))
check("the PCA score controls include Compare against (pcs_ref)", grepl('id="rd-pcs_ref"', ui, fixed = TRUE))
check("Compare against sits after Groups to compare", regexpr('id="rd-pcs_ref"', ui, fixed = TRUE) > regexpr('id="rd-pcs_groups"', ui, fixed = TRUE))
src <- paste(readLines("R/frontends/team/results_dashboard.R", warn = FALSE), collapse = "\n")
check("the server offers the chosen groups as references", grepl('updateCheckboxGroupInput(session, "pcs_ref"', src, fixed = TRUE))
check("the server passes the references to the statistics", grepl("reference = intersect(chosen, input$pcs_ref", src, fixed = TRUE))

# The card's brackets follow the tested pairs.
r <- list(res = ref, k = 1L, ve = 19.9, score = score, group = group, sample = paste0(group, "_", seq_along(group)), levels = lev, colors = as.list(setNames(grDevices::hcl.colors(5), lev)))
fig <- plotly::plotly_build(rd_pca_score_figure(r))
brackets <- Filter(function(s) identical(s$type, "path"), fig$x$layout$shapes)
check("one bracket per tested pair", length(brackets) == nrow(ref$pairs))

cat("PASS:", length(checks), "PCA score reference checks\n")
