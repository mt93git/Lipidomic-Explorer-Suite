# storage.R stands alone for the lipid checkpoint paths (decision G1): with datasets.R not loaded, the shared-mode
# checkpoint filter answers without reaching behaviour code, with the behaviour switch off and on (G8.2).
source("frontends/nexo-api/storage_files.R")
source("frontends/nexo-api/storage.R")
stopifnot(!exists("api_behaviour_setting"))
upload <- list(source_dataset_id = "upload-standalone")
Sys.unsetenv("LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS")
stopifnot(isTRUE(api_checkpoint_shared_ok(upload, caller = NULL, workspace = NULL)))
cat("PASS switch off: the filter answers without datasets.R\n")
Sys.setenv(LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS = "1")
stopifnot(isTRUE(api_checkpoint_shared_ok(upload, caller = NULL, workspace = NULL)))
cat("PASS switch on: an upload's checkpoint stays listed without datasets.R\n")
cat("PASS test_api_storage_standalone\n")
