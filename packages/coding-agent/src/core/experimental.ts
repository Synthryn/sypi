export function areExperimentalFeaturesEnabled(): boolean {
  return process.env["SYPI_EXPERIMENTAL"] === "1";
}
