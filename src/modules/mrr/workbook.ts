/**
 * Classeurs du module MRR : même format que celui déposé dans la Base de facturation.
 * Import : lecteurs de la Base de facturation (`workbook-import.ts`) ; export : `workbook-export.ts`.
 */
export {
  exportFileName,
  exportMrr,
  exportWarnings,
  scenarioSheetName,
  summaryPeriods,
} from "./workbook-export";
export { type ImportedMrr, importMrr, parseMrrWorkbook } from "./workbook-import";
