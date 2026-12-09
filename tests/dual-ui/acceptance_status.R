# How run_acceptance.R records a job (W4e review ASTR8): FAIL on a non-zero status; SKIP when the job ended with status 0
# after saying it skipped ("SKIP <test>: <why>", as api_skip_unless_team_ready and the package checks print) and
# without passing any check ("PASS ..."); PASS otherwise. A skipped test is never credited as passed.
# Second review (ASTR8-E): a SKIP said on stderr (message()) is read too, and the permission tests (acceptance_required)
# must pass: one that skipped, or ended without any PASS, is FAIL.
# W4c review ASTR12: the QC/signers contract may not pass by skipping either.
acceptance_required <- c("tests/dual-ui/test_api_dataset_lab_prepares.R", "tests/dual-ui/test_api_prepare_permission.R",
  "tests/dual-ui/test_api_dataset_qc_signers.R")
acceptance_status <- function(status, stdout_lines, stderr_lines = character(), job = NULL) {
  if (!identical(as.integer(status), 0L)) return("FAIL")
  passed <- any(grepl("^PASS", stdout_lines))
  skipped <- any(grepl("^SKIP ", c(stdout_lines, stderr_lines))) && !passed
  if (!is.null(job) && job %in% acceptance_required && (skipped || !passed)) return("FAIL")
  if (skipped) "SKIP" else "PASS"
}
