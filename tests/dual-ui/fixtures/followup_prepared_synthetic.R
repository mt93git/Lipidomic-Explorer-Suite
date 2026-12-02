# Team's prepared-data interface with invented measurements and visit metadata.
followup_prepared_fixture <- function() {
  visit <- expand.grid(patient = sprintf("P%02d", seq_len(6L)),
    timepoint = c("BL", "D7", "D28"), stringsAsFactors = FALSE)
  visit <- visit[-18L, ] # P06 has no D28.
  visit <- rbind(visit, data.frame(patient = c("P01", "P02", "001"),
    timepoint = c("Crisis", "Crisis", "D7")))
  sample <- paste(visit$patient, visit$timepoint, sep = "_")
  visit$patient[visit$patient == "P01" & visit$timepoint == "D7"] <- "p0001"
  prepared <- data.frame(Lipid_Name = c("PC 34:1", "PC 36:2", "PE 36:2"),
    rbind(c(4, 8, 4, 8, 4, 8,   8, 32, 4, 16, 32, 4,    16, 8, NA, 32, 8,   8, 16, 32),
          c(3, 4, 7, 8, 3, 8,   7, 16, 7, 20, 3, 4,    9, 4,  8, 16, 3,   2, 9, 16),
          c(2, 4, 8, 2, 4, 8,   4,  2, 8,  4, 8, 2,    4, 8,  4,  2, 8,   8, 4,  4)),
    check.names = FALSE)
  names(prepared)[-1L] <- sample
  list(prepared = prepared,
    metadata = data.frame(FullName = sample, PatientNumber = visit$patient, TimePoint = visit$timepoint),
    annotation = data.frame(Lipid_Name = rev(prepared$Lipid_Name),
      subclass = c("PE", "PC ether", "PC"), hyperclass = c("PE", "PC", "PC")),
    mappings = list(PatientNumber = "Study subject", TimePoint = "Study visit"))
}
