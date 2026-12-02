# Multi-Omics, Transcriptomics & Bioactive Lipid Mediators: Architecture & Team Integration Guide

> **Author & Lead Architect**: Maxence Tricaud (`@mt93git`, `mtricaud.cetri@gmail.com`, `ORCID 0009-0000-0737-5110`)
> **Target Baseline**: `v13.0.0+` (`integration/libreros-guided-workflow`)
> **Scope**: Technical specification and integration contract for the verified reference dictionaries, bioactive lipid mediators engine, and Bulk RNA-seq multi-omics modules across the Dual-UI (`Classic` and `Team`) and `Nexo` (`frontends/nexo/`, `frontends/nexo-api/`) architecture.

---

## 1. Architectural Overview & Coexistence Guarantees

The **Lipidomic Explorer Suite** supports two frontend workflows over a shared analytical core (`Block A/B/C`):

1. **Classic Frontend (`R/frontends/classic/ui.R`, `preparation_policy = "classic"`)**: Full-featured exploratory workbench exposing global lipidomics, bioactive lipid mediators (`Oxylipins` / `SPMs`), combined lipidome precursor-mediator coupling (`Module 22`), and paired Bulk RNA-seq / Multi-Omics integration modules (`Modules 16-21`).
2. **Team Frontend (`R/frontends/team/`, `preparation_policy = "team"`) & Nexo (`frontends/nexo/`, `frontends/nexo-api/`)**: Guided analysis workflow, collaborative canvas, and Plumber HTTP API.

### Core Non-Regression Guarantees for Team & Nexo

To prevent regressions across `Team` or `Nexo`:

* **Zero Mutation of Shared Preparation Contracts (`Block A/B/C`)**: `R/domain/preparation/controller.R`, `R/domain/preparation/pipeline.R`, `R/domain/preparation/contracts.R`, and `R/frontends/team/` remain untouched.
* **Exact Numerical Parity (`36/36` at `0.0` Max Abs Diff)**: The QRILC imputation algorithm in `R/modules/1_shared_data_module.R` is preserved verbatim. Deterministic `1/5 min LOD` fallback for sparse mediator panels applies strictly to post-QRILC residual `NA` entries when `!identical(preparation_policy, "team")`.
* **Frontend & Server Gating (`if (!is_team)`)**: Menu `6. Integrated Analysis` (`Precursor x Mediator Coupling` plus the 6 `Lipidome x Bulk RNA-seq` panels) is declared exclusively inside `R/frontends/classic/ui.R` and instantiated in `R/server.R` inside `if (!is_team) { ... }`.
* **Lexical Namespace Isolation (`local({ ... })`)**: Modules `16_multiomics_module.R`, `17_pathway_correlation_module.R`, and `22_global_mediator_coupling_module.R` are wrapped in `local({ ... })` blocks, exporting only their UI/Server entry points and statistical report builders to `.GlobalEnv`. This prevents collisions with Module 13's `39`-node `ALL_PATHWAY_NODES` or cross-module helpers.
* **Autoload Safety (`R/core/`)**: Reference dictionaries and loaders (`R/core/utils_mediators.R`, `R/core/mediators_loader.R`, `R/core/utils_lipid_genes_map.R`, `R/core/multiomics_loader.R`) reside in `R/core/` and are sourced explicitly by `R/global.R`, satisfying `tests/test_hooks_shiny_autoload.R`.

---

## 2. Modular Integration Architecture

Changes are organized into three sequential, independently testable layers on top of the integration baseline:

| Layer | Component Area | Scope & Key Deliverables | Verification Gate |
| :--- | :--- | :--- | :--- |
| **Layer 1** | **Reference Dictionaries & Classic UX** | Updates the 12 `data/lipid_*.csv` reference tables (`LF` line endings, verified PMIDs/DOIs), adds idempotence guard in `R/utils_lipid_genes.R`, registers `GP_BMP` (`BMP`/`LBPA`) and new functional ratios (`PC/SM_Raft_Rigidity_Index`, `BMP/PG_Lysosomal_Index`), fixes Module 14 Tab 3 M1/M2 quadrant text and Module 15 citation (`PMID:29330429`), adds stratified 5-row metadata preview (`select_diverse_metadata_preview()`), adds `.plot-canvas-resize-handle`, preserves active graphics devices (`grDevices::dev.set()`) in `R/utils_vis.R`, and gates console log file I/O behind `lipidomic_full_diagnostics()`. | `compare_versions.R` (`36/36` `0.0`), `test_class_map_colors.R`, `test_c3_shared_data_team.R` |
| **Layer 2** | **Bioactive Lipid Mediators & Precursor-Mediator Coupling** | Adds `R/core/utils_mediators.R`, `R/core/mediators_loader.R`, and `R/modules/22_global_mediator_coupling_module.R` (`28` canonical eicosanoids/SPMs, auto-transposing multi-sheet loader, mode detection across `Global Lipidomics`, `Lipid Mediators`, and `Combined Atlas`, `13` intra-mediator resolution/biosynthetic ratios, `7` coupled precursor-to-mediator mobilization indices, and 6-subtab `Precursor x Mediator Coupling` suite), expands `CLASS_MAP_COLORS` to `41` unique hex colors, converts multi-sheet all-`NA` `NaN` means to `NA_real_` in `R/utils_data.R`, and expands Module 13 to `39` pathway nodes and `38` edges. | `compare_versions.R` (`36/36` `0.0`), `test_sheet_picker.R` (`28/28`), `test_pathway_logic.R` |
| **Layer 3** | **Bulk RNA-seq & Multi-Omics Integration (`Modules 16-21`)** | Adds `R/core/utils_lipid_genes_map.R`, `R/core/multiomics_loader.R`, synthetic paired demo `data/multiomics_demo_data/demo_bulk_rnaseq_counts.csv` (`128` HGNC lipid/mediator genes by `24` `Huh7` samples matching `demo_global_lipidomics.xlsx` 1:1), and Modules `16` through `21` with numbered docked sidebar controls (`1.`, `2.`, `3.`), `render_tab_intro_card()` headers, `(i)` `bslib::tooltip` explanations, `write_spreadsheet_csv()` formula-injection protection, and `Show Statistic Detail` (`show_statistics_modal()`) integration. | Full unit + integration suite (`test_recursive_syntax.R`, `compare_versions.R`, Dual-UI & guardrail suites `100% PASS`) |

---

## 2.5. Bioactive Lipid Mediator Ratios & Coupled Precursor-to-Mediator Indices (`Module 10 FLA`)

In `R/modules/10_fla_module.R` and `R/core/utils_mediators.R`, Functional Lipid Analysis (`FLA`) adapts to `shared_data$analysisMode()`:

1. **`Global Lipidomics` Mode**: Computes the structural, signaling, and bioenergetic indices on esterified membrane phospholipids, sphingolipids, neutral lipids, and acylcarnitines.
2. **`Lipid Mediators` Mode**: Computes `13` intra-mediator resolution and cascade balance ratios via `compute_mediator_ratios(df)` across two categories:
   - **`Resolution & SPM Indices` (`#1B9E77`)**: `PGE2_to_LXA4`, `LTB4_to_RvD4`, `LTB4_to_RvE1`, `LTB4_to_PD1`, `LTB4_to_MaR1`, `Total_SPM_to_ProInflam`.
   - **`Oxylipin Cascade Balance` (`#D95F02`)**: `PGD2_to_PGE2`, `TXB2_to_PGD2`, `HEPE18_to_HETE5`, `HDHA17_to_HETE5`, `AA_Oxylipin_Fraction`, `EPA_Oxylipin_Fraction`, `DHA_Oxylipin_Fraction`.
3. **`Combined Atlas` Mode (`Global + Lipid Mediators`)**:
   - **Dimensional Isolation Guarantee**: Structural denominators (`total_lipid` and acyl-chain `sat_sums`) in `R/modules/10_fla_module.R` exclude free bioactive mediator species (`!is_lipid_mediator_species(Lipid_Name)`) prior to aggregation (`df_long_struct`), ensuring picogram (`pg`) mediator values never distort molar/intensity membrane structural fractions.
   - **Coupled Precursor-to-Mediator Indices (`Precursor-to-Mediator Coupling`, `#0F766E`)**: Computes `7` algebraic cross-compartment ratios via `compute_coupled_precursor_mediator_ratios(df, anno)` coupling esterified membrane PUFA phospholipid reservoirs (`GP_PC`, `GP_PE`, `GP_PE_P`, `GP_PE_E`, `GP_PI`, `GP_PS` carrying `20:4` AA, `20:5` EPA, or `22:6` DHA chains, plus `GP_LPC`/`GP_LPE`/`GP_LPI` hydrolysis products) to free oxygenated lipid mediators:

| Index ID | Functional Name | Algebraic Formulation ($\varepsilon = 10^{-6}$) | Biological & Enzymatic Interpretation |
| :--- | :--- | :--- | :--- |
| `AA_Membrane_Mobilization_Index` | cPLA2 / COX-LOX AA Membrane Mobilization Yield | $\frac{\sum \text{Free AA Oxylipins}}{\sum \text{Membrane PL}(20:4) + \varepsilon}$ | Net mobilization of esterified membrane arachidonate (`20:4`) into free prostanoids, leukotrienes, lipoxins, and HETEs (`PLA2G4A` -> `PTGS1/2`, `ALOX5/12/15`). |
| `EPA_Membrane_Conversion_Index` | EPA Membrane-to-Oxylipin Conversion Yield | $\frac{\sum \text{Free EPA Oxylipins}}{\sum \text{Membrane PL}(20:5) + \varepsilon}$ | Conversion of membrane eicosapentaenoate (`20:5`) phospholipids into `18-HEPE`, `15-HEPE`, and E-series resolvins (`RvE1-RvE4`). |
| `DHA_Membrane_to_SPM_Index` | DHA Membrane-to-SPM Biosynthetic Yield | $\frac{\sum (\text{RvD} + \text{PD} + \text{MaR})}{\sum \text{Membrane PL}(22:6) + \varepsilon}$ | Conversion of membrane docosahexaenoate (`22:6`) phospholipids into D-series resolvins (`RvD1-RvD6`), protectins (`PD1/PDX`), and maresins (`MaR1/MaR2`). |
| `PGE2_to_Membrane_AA_Index` | Membrane AA-to-PGE2 Prostanoid Yield | $\frac{\text{Free PGE}_2}{\sum \text{Membrane PL}(20:4) + \varepsilon}$ | Specific COX-1/2 and mPGES-1 (`PTGS1/2` / `PTGES`) conversion efficiency normalized by the membrane AA-phospholipid substrate pool. |
| `LTB4_to_Membrane_AA_Index` | Membrane AA-to-LTB4 Leukotriene Yield | $\frac{\text{Free LTB}_4}{\sum \text{Membrane PL}(20:4) + \varepsilon}$ | Specific 5-LOX / FLAP / LTA4H (`ALOX5` / `ALOX5AP` / `LTA4H`) conversion efficiency normalized by membrane AA-PL substrate. |
| `Lands_Hydrolysis_Oxylipin_Index` | Coupled Lands Cycle Cleavage-Oxylipin Index | $\frac{\sum (\text{LPC} + \text{LPE} + \text{LPI})}{\sum \text{Diacyl PL} + \varepsilon} \times \frac{\sum \text{Free Oxylipins}}{\sum \text{Membrane PL}(\text{PUFA}) + \varepsilon}$ | Couples membrane `PLA2` cleavage footprint (lysophospholipid-to-diacyl ratio) with substrate-normalized free oxylipin output. |
| `Substrate_Normalized_SPM_Switch` | Substrate-Normalized SPM Class-Switch Efficiency | $\frac{\text{Total SPM} / (\text{Pro-Inflam} + \varepsilon)}{(\text{Membrane DHA} + \text{EPA}) / (\text{Membrane AA} + \varepsilon)}$ | Separates enzymatic pro-resolving class-switching (`15-LOX` / `5-LOX` SPM dominance) from passive shifts in structural n-3/n-6 membrane composition. |

---

## 2.6. Intra-Lipidomic Precursor-to-Mediator Coupling Suite (`Module 22` in `6. Integrated Analysis`)

`R/modules/22_global_mediator_coupling_module.R` (`gm_coupling_tab`) is mounted as the first panel (`Precursor x Mediator Coupling`) inside top-level navbar menu **`6. Integrated Analysis`** with **6 sub-tabs**:

1. **Sub-Tab 1 (`Unfiltered Coupling Heatmap`)**: Vectorized pairwise `Spearman` or `Pearson` correlations (`compute_fast_cor_and_p()`) between `L1` membrane precursor reservoirs (`13` biochemical pools, parent subclasses, or top-variance PUFA-phospholipids) and `L2` free bioactive lipid mediators, with `Correlation r`, `Fisher Z`, or `Absolute |r|` scaling.
2. **Sub-Tab 2 (`Filtered Coupling Heatmap`)**: Prunes the coupling matrix to precursor rows and mediator columns harboring at least one pair meeting both `Min |r|` and `P-value / BH-FDR` thresholds.
3. **Sub-Tab 3 (`Multi-Group & Timecourse Profiles`)**: Compares cohort mean abundance and stoichiometric conversion ratios `Log2(L2 / L1)` across experimental conditions (`Group1`) and tissues/compartments (`Group2`) with Welch's t-test significance markers against reference baseline.
4. **Sub-Tab 4 (`Differential Coupling Rewiring`)**: Quantifies pair-by-pair correlation rewiring between `Focal Group A` and `Reference Group B` via Fisher-Steiger Z-tests:
   $$\Delta r = r(\text{Group A}) - r(\text{Group B}), \quad Z_{\text{diff}} = \frac{\operatorname{atanh}(r_A) - \operatorname{atanh}(r_B)}{\sqrt{\frac{1}{n_A - 3} + \frac{1}{n_B - 3}}}$$
5. **Sub-Tab 5 (`Violin View`)**: Renders a 3-panel 1:1 cohort distribution figure (`L1 Precursor`, `L2 Mediator`, and `Coupled Ratio Log2(L2 / L1)`) using `plot_logratio_violin()`.
6. **Sub-Tab 6 (`Sample Regression`)**: Renders sample-level `L1 (X) -> L2 (Y)` OLS regression with `95% CI` ribbon and optional `Group1`/`Group2` faceting.

---

## 3. Reactive Data Bus & Pure `R/core/` Entry Points for `frontends/nexo-api/`

### 3.1 Reactive Slots Attached to `shared_data` (Classic Mode)

`R/core/multiomics_loader.R` (`attach_multiomics_acl("multiomics_acl", shared_data)`) attaches read-only reactive getters to `shared_data` without modifying `1_shared_data_module.R`'s return contract:

| Reactive Slot on `shared_data` | Return Type & Contract | Consumed By |
| :--- | :--- | :--- |
| `shared_data$gene_expression_matrix()` | Numeric `matrix` (`Genes x Samples`, rownames = HGNC/MGI symbols, colnames = aligned lipidomic `FullName` sample IDs). | Modules `16-21` |
| `shared_data$gene_raw_data()` | Raw uploaded or preloaded `data.frame` / `matrix` prior to normalization. | Module `16` |
| `shared_data$gene_de_results()` | Standardized `data.frame` (`Gene`, `Log2FC`, `P_Value`, `FDR`, optional `CellType`). | Modules `16-21` |
| `shared_data$analysisMode()` | Character scalar: `"Global Lipidomics"`, `"Lipid Mediators"`, or `"Combined Atlas"`. | Modules `1, 7, 9, 10, 13, 16-22` |

### 3.2 Pure Stateless `R/core/` Functions Ready for `frontends/nexo-api/`

All biochemical parsing, ratio computation, transcriptomic normalization, and correlation routines are implemented as **pure, stateless R functions in `R/core/`** (zero Shiny reactivity or DOM dependency) so `frontends/nexo-api/` routes can call them directly from Plumber workers and serialize standard `data.frame` / `list` outputs to JSON:

| File in `R/core/` | Stateless Function Signature | Input -> Output Contract for `nexo-api` |
| :--- | :--- | :--- |
| `utils_mediators.R` | `is_lipid_mediator_species(lipid_names)` | `character` vector -> `logical` vector classifying free oxylipins/SPMs vs structural membrane lipids. |
| `utils_mediators.R` | `detect_lipidomic_dataset_mode(lipid_names)` | `character` vector -> `"Global Lipidomics"`, `"Lipid Mediators"`, or `"Combined Atlas"`. |
| `utils_mediators.R` | `annotate_mediator_species(lipid_names)` | `character` vector -> `data.frame` (`Lipid_Name`, `Canonical_Mediator`, `subclass`, `hyperclass`, `Precursor_PUFA`, `Enzymatic_Cascade`, `Primary_Receptors`). |
| `utils_mediators.R` | `compute_mediator_ratios(df_processed, eps = 1e-6)` | Processed `Lipid_Name x Samples` `data.frame` -> `Samples x 14` `data.frame` (`Sample` + `13` intra-mediator resolution & cascade ratios). |
| `utils_mediators.R` | `compute_coupled_precursor_mediator_ratios(df_processed, anno = NULL, eps = 1e-6)` | Combined `Lipid_Name x Samples` `data.frame` + optional `annotationData` -> `Samples x 8` `data.frame` (`Sample` + `7` coupled precursor-to-mediator mobilization indices). |
| `utils_mediators.R` | `compute_fast_cor_and_p(X, Y, method = "pearson")` | Numeric matrices `X` (`p x n`) and `Y` (`q x n`) -> `list(r, p, n)` (`p x q` correlation, two-tailed p-value, and pairwise sample count matrices). |
| `mediators_loader.R` | `load_mediator_spreadsheet_clean(filepath, sheet = NULL)` | Workbook path (`.xlsx` / `.csv`) -> auto-transposed `list(data, metadata, mode)` standardized to `Lipid_Name x Samples`. |
| `multiomics_loader.R` | `load_transcriptomics_file_clean(filepath, filename = NULL)` | Counts or DE table path -> `list(data, type = "expression_matrix" | "de_table")` with Ensembl-to-HGNC symbol harmonization. |
| `multiomics_loader.R` | `normalize_rnaseq_matrix(raw_mat, method = "cpm_log2")` | Raw `Genes x Samples` numeric `matrix` -> normalized `matrix` (`"cpm_log2"`, `"vst"`, `"zscore"`, or `"none"`). |
| `multiomics_loader.R` | `compute_bulk_rnaseq_welch_de(expr_mat, ctrl_samples, trt_samples)` | Normalized `Genes x Samples` `matrix` + sample ID vectors -> vectorized Welch-Satterthwaite `data.frame` (`Gene`, `Log2FC`, `P_Value`, `FDR`, `BaseMean`). |
| `utils_lipid_genes_map.R` | `load_lipid_gene_mappings(force = FALSE)` | Returns cached reference lipid-gene ontology tables, signed enzymatic roles, and substrate-specific AA/EPA/DHA pathway gene maps. |

---

## 4. Pre-PR Verification Checklist

Run the following deterministic checks from the repository root prior to opening or merging any Pull Request for these modules:

```bash
# 1. Recursive R syntax & AST parse check across the entire repository
Rscript --vanilla tests/test_recursive_syntax.R

# 2. Classic vs Team numerical parity suite (must report 36/36 PASS, 0.0 max abs diff)
Rscript --vanilla tests/integration/compare_versions.R

# 3. Shiny loadSupport() top-level R/*.R isolation check
Rscript --vanilla tests/test_hooks_shiny_autoload.R

# 4. Color palette uniqueness & dual-file identity (R/global.R == R/utils_colors.R)
Rscript --vanilla tests/test_class_map_colors.R

# 5. Multi-sheet workbook ingestion & byte-identity suite (28/28 assertions)
Rscript --vanilla tests/test_sheet_picker.R

# 6. Shared preparation controller, Team UI & Git guardrail suites
Rscript --vanilla tests/test_preparation.R
Rscript --vanilla tests/test_c3_shared_data_team.R
Rscript --vanilla tests/test_c3_qc_team.R
bash tests/test_git_guardrails.sh
```
