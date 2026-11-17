// Legacy module (D2): EX-10 historical import and read-only access (§20.1, §20.2).
export { EX10 } from './ex10.js';
export {
  applyImport,
  planImport,
  type ApplyResult,
  type ImportPlan,
  type ImportReport,
} from './import.service.js';
export { excelSerialToDate, halalasToMoney, matchKey, normalizeAmount } from './normalize.js';
export { readWorkbook } from './workbook.js';
export { createLegacyRoutes, LEGACY_EXCERPT_MAX } from './legacy.routes.js';
export { planFromWorkbook, type ImportSpec } from './import.service.js';
export type { SheetRow, Workbook } from './workbook.js';
