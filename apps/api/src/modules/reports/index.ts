// Reports module (E2). periodSummary is the period-summary function WF-02 uses through N2.
export { createReportRoutes } from './reports.routes.js';
export {
  approverPerformance,
  buildSummary,
  periodSummary,
  reportScope,
} from './reports.service.js';
