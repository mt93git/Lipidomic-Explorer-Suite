# Dataset kind (decision G1, docs/integration/nexo-behaviour/P0-ANSWERS.md): the Nexo API derives a dataset's kind from
# which Admin lookup answered its row (api_dataset_kind_of), never from a column of the row and never from the session field
# kind (legacy or collab). Today's four lipid lookups are lipidomics; their requests and the Admin answers the API reads are
# exactly today's, and GET /datasets adds datasetKind to its own answer. A behaviour row (a synthetic lookup registered here
# as phase P3 will) answers 422 kind_not_supported after the client-workspace check and before any download, wherever the
# caller opens lipid datasets only (every caller of api_dataset_admin but the open route, from phase P4).
# Synthetic workbook, fake Admin boundary; the checks read the fixture's bytes only (no Excel package).
# A missing dependency is a failure, never a pass.
for (pkg in c("jsonlite", "digest"))
  if (!requireNamespace(pkg, quietly = TRUE)) stop("Missing test dependency: ", pkg)
checks <- 0L
pass <- function(text) { checks <<- checks + 1L; cat("PASS ", text, "\n", sep = "") }
`%||%` <- function(x, y) if (is.null(x)) y else x
source("frontends/nexo-api/datasets.R")
# The open route's collaboration step is not under test: no collab body, no collab caller.
api_collab_open <- function(req, collab) NULL
if (!exists("api_sessions")) api_sessions <- new.env(parent = emptyenv())
# The engine's capacity check (session.R), which a behaviour open now runs before reading the workbook (P4R2ASTRA-1): not
# under test here, and never reached by a refused read.
if (!exists("api_session_make_room")) api_session_make_room <- function(strict = FALSE) invisible()
for (fn in c("api_dataset_kind_of", "api_dataset_lookups", "api_dataset_kind_refused"))
  if (!exists(fn)) stop("Missing in frontends/nexo-api/datasets.R: ", fn)

fixture <- "tests/dual-ui/fixtures/admin-dataset-v1-synthetic.xlsx"
bytes <- readBin(fixture, "raw", file.info(fixture)$size)
admin_id <- "12345678-1234-4234-8234-123456789abc"
actor <- "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
person <- "Bearer synthetic-person"
Sys.setenv(LIPIDOMIC_ADMIN_SUPABASE_URL = "https://admin.invalid", LIPIDOMIC_ADMIN_ANON_KEY = "synthetic-anon",
  LIPIDOMIC_ADMIN_NEXO_TOKEN = "synthetic-token")
lipid_lookups <- api_dataset_lookups
# What phase P3 adds beside the lipid lookups (names as in P0-ANSWERS.md, G1). Registered only inside behaviour_on().
behaviour_lookups <- c(reader = "nexo_behaviour_dataset", caller = "nexo_behaviour_dataset_for_caller",
  reopen = "nexo_behaviour_dataset_reopen", list = "nexo_behaviour_datasets_for_caller")
behaviour_on <- function() api_dataset_lookups <<- c(lipid_lookups, list(behaviour = behaviour_lookups))
behaviour_off <- function() api_dataset_lookups <<- lipid_lookups

# 1. The helper: each of today's four lipid lookups is lipidomics; a behaviour lookup is behaviour once registered; an
#    unknown lookup is an error, never a default kind.
stopifnot(identical(names(lipid_lookups), "lipidomics"),
  setequal(unname(lipid_lookups$lipidomics), c("nexo_dataset", "nexo_dataset_for_caller", "nexo_dataset_reopen", "nexo_datasets_for_caller")),
  all(vapply(lipid_lookups$lipidomics, api_dataset_kind_of, character(1)) == "lipidomics"),
  inherits(tryCatch(api_dataset_kind_of("nexo_behaviour_dataset_for_caller"), error = identity), "error"),
  inherits(tryCatch(api_dataset_kind_of("lipidomics"), error = identity), "error"))
behaviour_on()
stopifnot(all(vapply(behaviour_lookups, api_dataset_kind_of, character(1)) == "behaviour"),
  all(vapply(lipid_lookups$lipidomics, api_dataset_kind_of, character(1)) == "lipidomics"))
behaviour_off()
pass("api_dataset_kind_of: the four lipid lookups are lipidomics, a registered behaviour lookup behaviour, an unknown one an error")

# The fake Admin. answer(lookup) gives the rows a lookup answers (list() = no row); every request is recorded whole.
base_row <- list(dataset_id = admin_id, order_code = "SYN041", version = 1L, storage_path = "released/SYN041/v1.xlsx",
  sha256 = digest::digest(bytes, algo = "sha256", serialize = FALSE), client_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
caller_fields <- list(caller = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", caller_view = "staff", members_prepare = FALSE)
row_for <- function(lookup, extra = list()) c(if (grepl("for_caller$", lookup)) c(base_row, caller_fields) else base_row, extra)
requests <- list()
serve <- function(answer, raw = NULL) options(lipidomic.admin.http_fetcher = function(method, url, headers, body = NULL) {
  requests[[length(requests) + 1L]] <<- list(method = method, url = url, headers = headers, body = if (is.null(body)) NULL else as.character(body))
  if (grepl("/rest/v1/rpc/", url, fixed = TRUE)) {
    lookup <- sub(".*/rest/v1/rpc/", "", url)
    return(list(status = 200L, body = if (is.null(raw)) charToRaw(jsonlite::toJSON(answer(lookup), auto_unbox = TRUE)) else raw))
  }
  stopifnot(method == "GET", grepl("/storage/v1/object/authenticated/admin-files/", url, fixed = TRUE))
  list(status = 200L, body = bytes)
})
lipid_only <- function(extra = list()) function(lookup) if (lookup %in% lipid_lookups$lipidomics) list(row_for(lookup, extra)) else list()
behaviour_only <- function(lookup) if (lookup %in% behaviour_lookups) list(row_for(lookup)) else list()
who <- list(person = list(authorization = person, service = NULL, reopen = FALSE),
  reader = list(authorization = NULL, service = list(service = TRUE), reopen = FALSE),
  reopen = list(authorization = NULL, service = list(service = TRUE, actor = actor), reopen = TRUE))
open_admin <- function(w) {
  requests <<- list()
  target <- tempfile(fileext = ".xlsx"); on.exit(unlink(target))
  result <- tryCatch(list(provenance = api_dataset_admin(admin_id, target, w$authorization, w$service, reopen = w$reopen)),
    api_dataset_choices = function(e) list(refusal = e), api_dataset_admin_error = function(e) list(error = e))
  result$downloaded <- file.exists(target) && identical(readBin(target, "raw", file.info(target)$size), bytes)
  result
}
# Today's requests, written out: one RPC to the lipid lookup with today's headers and body, then the workbook download.
anon <- Sys.getenv("LIPIDOMIC_ADMIN_ANON_KEY")  # the synthetic values set above
admin_headers <- c(apikey = anon, Authorization = paste("Bearer", Sys.getenv("LIPIDOMIC_ADMIN_NEXO_TOKEN")), `Content-Profile` = "admin",
  `Accept-Profile` = "admin", `Content-Type` = "application/json")
expected_rpc <- list(
  person = list(method = "POST", url = "https://admin.invalid/rest/v1/rpc/nexo_dataset_for_caller",
    headers = replace(admin_headers, "Authorization", person), body = sprintf('{"p_dataset_id":"%s"}', admin_id)),
  reader = list(method = "POST", url = "https://admin.invalid/rest/v1/rpc/nexo_dataset", headers = admin_headers,
    body = sprintf('{"p_dataset_id":"%s"}', admin_id)),
  reopen = list(method = "POST", url = "https://admin.invalid/rest/v1/rpc/nexo_dataset_reopen", headers = admin_headers,
    body = sprintf('{"p_dataset_id":"%s","p_actor":"%s"}', admin_id, actor)))
expected_get <- list(method = "GET", url = "https://admin.invalid/storage/v1/object/authenticated/admin-files/released/SYN041/v1.xlsx",
  headers = admin_headers, body = NULL)
expected_provenance <- list(
  person = list(adminDatasetId = admin_id, orderCode = "SYN041", version = 1L,
    openedBy = list(userId = caller_fields$caller, view = "staff", clientId = base_row$client_id)),
  reader = list(adminDatasetId = admin_id, orderCode = "SYN041", version = 1L),
  reopen = list(adminDatasetId = admin_id, orderCode = "SYN041", version = 1L))

# 2. A lipid lookup's row: the same request as today and the same provenance (nothing about a kind in it), the workbook
#    downloaded. Also with the behaviour lookups registered (P3): a lipid row is still answered by its first request.
for (registered in c(FALSE, TRUE)) {
  if (registered) behaviour_on()
  for (w in names(who)) {
    serve(lipid_only())
    opened <- open_admin(who[[w]])
    stopifnot(is.null(opened$refusal), is.null(opened$error), opened$downloaded,
      identical(opened$provenance, expected_provenance[[w]]),
      identical(requests, list(expected_rpc[[w]], expected_get)))
  }
  behaviour_off()
}
pass("a lipid lookup's row opens with today's requests and today's provenance (person, reader, staff reopen)")

# 3. The row's own fields never say the kind: a lipid row that carries dataset_kind or kind = behaviour opens as lipidomics.
serve(lipid_only(list(dataset_kind = "behaviour", kind = "behaviour", datasetKind = "behaviour")))
odd <- open_admin(who$person)
stopifnot(is.null(odd$refusal), odd$downloaded, identical(odd$provenance, expected_provenance$person))
pass("a field named dataset_kind, kind or datasetKind in a lipid row is never read as the dataset kind")

# 4. A behaviour row (from a behaviour lookup): 422 kind_not_supported, nothing downloaded, so nothing read either.
behaviour_on()
for (w in names(who)) {
  serve(behaviour_only)
  refused <- open_admin(who[[w]])
  lookup <- behaviour_lookups[[if (w == "person") "caller" else w]]
  stopifnot(inherits(refused$refusal, "api_dataset_kind"), is.null(refused$provenance), !refused$downloaded,
    identical(refused$refusal$payload, list(error = "unprocessable", reason = "kind_not_supported",
      message = "This dataset is not a lipidomics dataset. Nexo cannot open this kind of dataset yet.")),
    length(requests) == 2L, identical(requests[[1L]], expected_rpc[[w]]),
    identical(requests[[2L]], replace(expected_rpc[[w]], "url", list(paste0("https://admin.invalid/rest/v1/rpc/", lookup)))))
}
pass("a behaviour lookup's row answers 422 kind_not_supported before any download (person, reader, staff reopen)")

# 5. The client-workspace check comes first: another client's behaviour dataset is a 404 for a client workspace's
#    project, as any other dataset, so the 422 never tells anyone its kind. The dataset's own client gets the 422.
serve(behaviour_only)
other <- open_admin(list(authorization = NULL, service = list(service = TRUE, workspaces = "nexo-client-cccccccc-cccc-4ccc-8ccc-cccccccccccc"), reopen = FALSE))
own <- open_admin(list(authorization = NULL, service = list(service = TRUE, workspaces = paste0("nexo-client-", base_row$client_id)), reopen = FALSE))
stopifnot(inherits(other$error, "api_dataset_admin_error"), other$error$status == 404L, is.null(other$refusal), !other$downloaded,
  inherits(own$refusal, "api_dataset_kind"), !own$downloaded)
# No row from any lookup is still a 404 (two requests once behaviour is registered, one today).
serve(function(lookup) list())
none <- open_admin(who$person)
stopifnot(inherits(none$error, "api_dataset_admin_error"), none$error$status == 404L, length(requests) == 2L)
behaviour_off()
serve(function(lookup) list())
none <- open_admin(who$person)
stopifnot(inherits(none$error, "api_dataset_admin_error"), none$error$status == 404L, identical(requests, list(expected_rpc$person)))
pass("another client's behaviour dataset answers 404 before the kind check; no row anywhere is 404")

# 6. The routes. Phase P4: POST /datasets/sessions opens a behaviour lookup's row with the behaviour reader (here the
#    bytes served are a lipid workbook, so the reader refuses it: 422 dataset_invalid, check provenance_keys, named by the
#    row as other 422s); in a shared project (the collaboration sidecar) it still answers kind_not_supported before any
#    download. POST /datasets/preview (lipid detection) keeps the 422 kind_not_supported. No session opens.
behaviour_on()
# Decision G8.2: behaviour routes exist only in scoped mode (LIPIDOMIC_ADMIN_REQUIRE_USER=1). The behaviour lookup is asked
# outside the request lock (CANDASTRA-16): the route answers through a pending answer, settled here.
Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1")
settle_pending <- function(out) {
  while (inherits(out, "api_pending")) {
    done <- FALSE; value <- NULL
    promises::then(out$promise, function(v) { value <<- v; done <<- TRUE })
    while (!done) later::run_now(0.05)
    out <- out$then(value)
  }
  out
}
api_dataset_route_now <- function(req, res) settle_pending(api_dataset_route(req, res))
serve(behaviour_only)
res <- new.env(); res$status <- 200L
request <- function(body) { req <- new.env(); req$HTTP_CONTENT_TYPE <- "application/json"; req$HTTP_X_NEXO_ADMIN_TOKEN <- "synthetic-person"; req$body <- body; req }
sessions_before <- ls(api_sessions)
answer <- api_dataset_route_now(request(list(adminDatasetId = admin_id)), res)
stopifnot(res$status == 422L, identical(answer$reason, "dataset_invalid"), identical(answer$check, "provenance_keys"),
  identical(answer$orderCode, "SYN041"), identical(answer$version, 1L), identical(ls(api_sessions), sessions_before),
  any(vapply(requests, function(r) identical(r$method, "GET"), logical(1))))
refused_body <- list(error = "unprocessable", reason = "kind_not_supported",
  message = "This dataset is not a lipidomics dataset. Nexo cannot open this kind of dataset yet.")
api_collab_open <- function(req, collab) if (is.null(collab)) NULL else list(service = TRUE, workspaces = collab$workspace)
res$status <- 200L; requests <- list()
shared <- api_dataset_route_now(request(list(adminDatasetId = admin_id, collab = list(workspace = "nexo-pilot", project = "p1"))), res)
stopifnot(res$status == 422L, identical(shared, refused_body), identical(ls(api_sessions), sessions_before),
  !any(vapply(requests, function(r) identical(r$method, "GET"), logical(1))))
api_collab_open <- function(req, collab) NULL
res$status <- 200L
preview <- api_dataset_preview_route(request(list(adminDatasetId = admin_id, samples = list("A"), minDetectionPct = 0,
  detectionScope = "global", dropNonDetected = TRUE)), res)
stopifnot(res$status == 422L, identical(preview, refused_body))
Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")
behaviour_off()
pass("open route: a behaviour row is read by the behaviour reader (shared projects and the preview refuse kind_not_supported)")

# 7. GET /datasets: the same request to the Admin as today, the same Admin rows read, each mapped as today plus
#    datasetKind = lipidomics in the API's own answer. Fields named kind or dataset_kind in a row change nothing.
list_row <- list(dataset_id = admin_id, order_code = "SYN041", version = 1L, client_id = base_row$client_id,
  client_name = "Synthetic lab", released_at = "2026-01-01T00:00:00Z", members_prepare = FALSE)
list_requests <- list()
listed <- function(body) {
  rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
  list_requests <<- list()
  options(lipidomic.admin.http_fetcher = function(method, url, headers, body_sent = NULL) {
    list_requests[[length(list_requests) + 1L]] <<- list(method = method, url = url, headers = headers, body = body_sent)
    list(status = 200L, body = if (endsWith(url, "/rpc/nexo_caller")) charToRaw("[]") else body)
  })
  tryCatch(api_datasets_list(person)$datasets, api_dataset_admin_error = identity)
}
today <- function(row) list(adminDatasetId = row$dataset_id, orderCode = row$order_code, version = row$version,
  clientId = row$client_id, clientName = row$client_name, releasedAt = row$released_at, membersPrepare = row$members_prepare)
second <- replace(list_row, c("dataset_id", "order_code"), list("12345678-1234-4234-8234-123456789abd", "SYN042"))
rows <- list(list_row, c(second, list(kind = "behaviour", dataset_kind = "behaviour")))
# Today's requests, the whole sequence: the lipid list, then nexo_caller (membersPrepare). Any extra request fails.
person_headers <- c(apikey = anon, Authorization = person, `Content-Profile` = "admin", `Accept-Profile` = "admin",
  `Content-Type` = "application/json")
rpc_request <- function(lookup) list(method = "POST", url = paste0("https://admin.invalid/rest/v1/rpc/", lookup),
  headers = person_headers, body = "{}")
today_list_requests <- list(rpc_request("nexo_datasets_for_caller"), rpc_request("nexo_caller"))
got <- listed(charToRaw(jsonlite::toJSON(rows, auto_unbox = TRUE)))
stopifnot(identical(got, list(c(today(list_row), datasetKind = "lipidomics"), c(today(second), datasetKind = "lipidomics"))),
  identical(list_requests, today_list_requests),
  length(listed(charToRaw("[]"))) == 0L, identical(list_requests, today_list_requests))
pass("GET /datasets sends exactly today's requests and answers today's rows plus datasetKind lipidomics")

# 8. The 64 KiB caps are unchanged: an Admin answer of exactly 64 KiB (padded JSON) is read, one byte more is refused
#    (503), for the list and for the dataset lookup alike.
padded <- function(json, size) charToRaw(paste0(json, strrep(" ", size - nchar(json, type = "bytes"))))
row_json <- as.character(jsonlite::toJSON(list(list_row), auto_unbox = TRUE))
stopifnot(identical(listed(padded(row_json, 64 * 1024)), list(c(today(list_row), datasetKind = "lipidomics"))))
over <- listed(padded(row_json, 64 * 1024 + 1))
stopifnot(inherits(over, "api_dataset_admin_error"), over$status == 503L)
open_json <- as.character(jsonlite::toJSON(list(row_for("nexo_dataset_for_caller")), auto_unbox = TRUE))
serve(NULL, raw = padded(open_json, 64 * 1024))
stopifnot(identical(open_admin(who$person)$provenance, expected_provenance$person))
serve(NULL, raw = padded(open_json, 64 * 1024 + 1))
too_big <- open_admin(who$person)
stopifnot(inherits(too_big$error, "api_dataset_admin_error"), too_big$error$status == 503L)
pass("the 64 KiB caps of the list and of the dataset lookup are unchanged")

# 9. GET /datasets with a second kind registered (a synthetic behaviour list, as phase P3 will add): each kind's list is
#    requested in the registry's order (the lipid request first and unchanged), then nexo_caller; each row says the kind of
#    the list that answered it; each list is read under its own 64 KiB cap (two lists of exactly 64 KiB are both read, one
#    byte more in either is a 503).
behaviour_row <- replace(list_row, c("dataset_id", "order_code"), list("12345678-1234-4234-8234-123456789abe", "SYN043"))
# `answers`: each lookup's body, or an HTTP status. `whole`: the whole answer (datasets and any unavailableKinds).
listed_by_kind <- function(answers, whole = FALSE, shared = FALSE) {
  rm(list = ls(api_admin_caller_cache), envir = api_admin_caller_cache)
  list_requests <<- list()
  options(lipidomic.admin.http_fetcher = function(method, url, headers, body_sent = NULL) {
    list_requests[[length(list_requests) + 1L]] <<- list(method = method, url = url, headers = headers, body = body_sent)
    lookup <- sub(".*/rest/v1/rpc/", "", url)
    answer <- if (lookup == "nexo_caller") charToRaw("[]") else answers[[lookup]]
    if (is.numeric(answer)) list(status = as.integer(answer), body = raw()) else list(status = 200L, body = answer)
  })
  # Decision G8.2: the behaviour list only in scoped mode; it is read outside the request lock (CANDASTRA-16), after the
  # lipid list and nexo_caller, as a pending answer settled here.
  if (!shared) { Sys.setenv(LIPIDOMIC_ADMIN_REQUIRE_USER = "1"); on.exit(Sys.unsetenv("LIPIDOMIC_ADMIN_REQUIRE_USER")) }
  tryCatch({ out <- settle_pending(api_datasets_list(person)); if (whole) out else out$datasets }, api_dataset_admin_error = identity)
}
behaviour_on()
behaviour_json <- as.character(jsonlite::toJSON(list(behaviour_row), auto_unbox = TRUE))
two_list_requests <- list(rpc_request("nexo_datasets_for_caller"), rpc_request("nexo_caller"),
  rpc_request("nexo_behaviour_datasets_for_caller"))
# Shared mode (no LIPIDOMIC_ADMIN_REQUIRE_USER): the lipid list alone, as on lab/main, whatever is registered (G8.2).
alone <- listed_by_kind(list(nexo_datasets_for_caller = charToRaw(row_json), nexo_behaviour_datasets_for_caller = charToRaw(behaviour_json)), shared = TRUE)
stopifnot(identical(alone, list(c(today(list_row), datasetKind = "lipidomics"))),
  identical(list_requests, list(rpc_request("nexo_datasets_for_caller"), rpc_request("nexo_caller"))))
both <- listed_by_kind(list(nexo_datasets_for_caller = charToRaw(row_json), nexo_behaviour_datasets_for_caller = charToRaw(behaviour_json)))
stopifnot(identical(both, list(c(today(list_row), datasetKind = "lipidomics"), c(today(behaviour_row), datasetKind = "behaviour"))),
  identical(list_requests, two_list_requests))
# A row a behaviour list answers is behaviour whatever its own fields say; an empty list adds nothing.
odd_behaviour <- listed_by_kind(list(nexo_datasets_for_caller = charToRaw("[]"),
  nexo_behaviour_datasets_for_caller = charToRaw(jsonlite::toJSON(list(c(behaviour_row, list(kind = "lipidomics", dataset_kind = "lipidomics"))), auto_unbox = TRUE))))
stopifnot(identical(odd_behaviour, list(c(today(behaviour_row), datasetKind = "behaviour"))))
full <- listed_by_kind(list(nexo_datasets_for_caller = padded(row_json, 64 * 1024),
  nexo_behaviour_datasets_for_caller = padded(behaviour_json, 64 * 1024)))
stopifnot(identical(full, both), identical(list_requests, two_list_requests))
# The lipid list over its cap fails the route as before; a behaviour list that fails (over its cap, or an Admin error) is
# left out and named, the lipid rows kept (decision G6.6, P4R2SOL-7, P4R2ASTRA-18).
over_lipid <- listed_by_kind(list(nexo_datasets_for_caller = padded(row_json, 64 * 1024 + 1),
  nexo_behaviour_datasets_for_caller = padded(behaviour_json, 64 * 1024)))
stopifnot(inherits(over_lipid, "api_dataset_admin_error"), over_lipid$status == 503L)
for (failing in list(padded(behaviour_json, 64 * 1024 + 1), 503L)) {
  kept <- listed_by_kind(list(nexo_datasets_for_caller = padded(row_json, 64 * 1024), nexo_behaviour_datasets_for_caller = failing), whole = TRUE)
  stopifnot(identical(kept$datasets, list(c(today(list_row), datasetKind = "lipidomics"))), identical(as.character(kept$unavailableKinds), "behaviour"))
}
behaviour_off()
# Back to the lipid kind alone: exactly today's requests again.
stopifnot(identical(listed(charToRaw(row_json)), list(c(today(list_row), datasetKind = "lipidomics"))),
  identical(list_requests, today_list_requests))
pass("GET /datasets merges every registered kind's list, each under its own 64 KiB cap, the lipid request unchanged")

# Every check above ran (a check that does not run is a failure, not a pass).
stopifnot(checks == 9L)
cat("PASS all", checks, "dataset kind checks\n")
