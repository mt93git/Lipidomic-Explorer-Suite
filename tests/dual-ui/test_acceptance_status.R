# W4e review ASTR8 (Codex astra): a test that skips (a missing package, Team not ready) ends with status 0 before any
# check; run_acceptance.R must record it as SKIP, never as PASS. Pure R, no Team.
source("tests/dual-ui/acceptance_status.R")
stopifnot(
  identical(acceptance_status(0L, c("PASS one", "PASS two")), "PASS"),
  identical(acceptance_status(0L, "SKIP test_api_dataset_lab_prepares: package plumber not installed"), "SKIP"),
  identical(acceptance_status(0L, c("some trace", "SKIP test_x: needs the production Team port")), "SKIP"),
  # A test that ran its checks and skipped only an optional part still passed.
  identical(acceptance_status(0L, c("PASS core", "SKIP optional part: plumber not installed")), "PASS"),
  identical(acceptance_status(1L, c("PASS one", "Error: boom")), "FAIL"),
  identical(acceptance_status(127L, character()), "FAIL"),
  # A quiet script with status 0 (a reference comparison) keeps passing as before.
  identical(acceptance_status(0L, character()), "PASS"))
cat("PASS a skipped test is recorded as SKIP, never PASS\n")
# Second review (ASTR8-E): a SKIP said on stderr (message()) is a skip too, and the permission tests must pass: skipped,
# or ending without any PASS, they fail the acceptance.
stopifnot(
  identical(acceptance_status(0L, character(), "SKIP test_lipid_parse_memo.R: missing package(s) readxl"), "SKIP"),
  identical(acceptance_status(0L, character(), "SKIP test_x: reason", job = "tests/dual-ui/test_other.R"), "SKIP"),
  identical(acceptance_status(0L, "SKIP test_api_dataset_lab_prepares: package plumber not installed", job = "tests/dual-ui/test_api_dataset_lab_prepares.R"), "FAIL"),
  identical(acceptance_status(0L, character(), "SKIP test_api_prepare_permission: Team not ready", job = "tests/dual-ui/test_api_prepare_permission.R"), "FAIL"),
  identical(acceptance_status(0L, character(), job = "tests/dual-ui/test_api_prepare_permission.R"), "FAIL"),
  identical(acceptance_status(0L, "PASS checks", job = "tests/dual-ui/test_api_dataset_lab_prepares.R"), "PASS"),
  all(c("tests/dual-ui/test_api_dataset_lab_prepares.R", "tests/dual-ui/test_api_prepare_permission.R") %in% acceptance_required),
  # W4c review ASTR12: the QC/signers contract cannot pass by skipping.
  "tests/dual-ui/test_api_dataset_qc_signers.R" %in% acceptance_required,
  identical(acceptance_status(0L, "SKIP test_api_dataset_qc_signers: package plumber not installed", job = "tests/dual-ui/test_api_dataset_qc_signers.R"), "FAIL"))
cat("PASS a SKIP on stderr is a skip, and the permission tests must pass\n")
