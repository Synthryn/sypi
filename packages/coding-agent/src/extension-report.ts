/** Safe report persistence primitives for optional extensions. */
export {
  appendReport,
  appendStructuredReport,
  archivedReports,
  openReports,
  readReports,
  readStoredReports,
  reportsPath,
  writeReports,
  type ReportRecord,
  type ReportStore,
  type ReportStoreOptions,
  type StoredReportRecord,
} from "./core/report-store.ts";
