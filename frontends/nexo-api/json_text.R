# The Nexo API's one parser for untrusted JSON text (P4 review, P4ASTRA-2).
# Untrusted text (a checkpoint member, an upload's settings part, an Admin answer) parsed strictly as JSON text, never
# opened (P4ASTRA-2). jsonlite::fromJSON treats a short string that is not valid JSON as a URL or a file name and reads it
# (jsonlite 2.0.0 fromJSON: url() for http(s), file() when file.exists); parse_json hands the string to the parser alone
# (parse_json -> parse_and_simplify -> parseJSON -> parse_string -> R_parse), so a path is a JSON syntax error. Raw bytes
# are decoded here; a NUL byte, invalid UTF-8 or anything but one string is an error for the caller to type. Objects come
# back as named lists and arrays as lists (simplifyVector = FALSE), as the callers read them. Its own file, sourced
# by storage.R and datasets.R, because each is also loaded alone (tests) without the session engine.
# `simplify`: jsonlite's simplification (as fromJSON's default) for callers that read simplified values.
api_json_text <- function(x, simplify = FALSE) {
  if (is.raw(x)) {
    if (any(x == as.raw(0L))) stop("JSON text contains a NUL byte.")
    x <- rawToChar(x)
  }
  if (!is.character(x) || length(x) != 1L || is.na(x) || !validUTF8(x)) stop("Expected one JSON text.")
  jsonlite::parse_json(x, simplifyVector = simplify)
}
