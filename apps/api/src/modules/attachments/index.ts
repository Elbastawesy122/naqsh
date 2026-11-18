// Attachments module (B2). Public surface for the module route builder and later phases
// (C1 counts quotations at submission; C2 and D2 reuse the file checks and storage).
export { createAttachmentRoutes } from './attachments.routes.js';
export { buildDirectUploadRouter, DIRECT_UPLOAD_PREFIX } from './direct-upload.router.js';
// D2 reads the EX-10 workbook (XLSX) with the same hardened ZIP reader.
export { readZipEntries, readZipEntry, ZipError, type ZipEntry } from './zip.js';
export { readUpload, type Upload } from './multipart.js';
export { consumeUploadToken, issueUploadToken, UPLOAD_TOKEN_HEADER } from './upload-token.js';
export {
  attachmentFactsOf,
  canViewAttachments,
  countQuotations,
  toAttachmentDto,
} from './attachments.service.js';
export {
  inspectFile,
  MIME_OF,
  REJECTION_MESSAGES,
  sanitizeFileName,
  type FileType,
  type RejectionCode,
} from './file-inspection.js';
