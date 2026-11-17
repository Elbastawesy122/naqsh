// EX-10 facts for the D2 import, in one reviewed place. Sources: the owner-confirmed workbook
// (D:\Procurement-Challenge\طلبات_الشراء.xlsx, R0 readiness §10) and the discovery audit
// (audit-output/DISCOVERY_AUDIT_REPORT_AR.md §2, §3.6, §5.4), which §20.1 cites for the flags.
// The importer REFUSES to write when the file doesn't reconcile with these figures.

export const EX10 = {
  sheetName: 'الطلبات',
  /** Column → header, compared with matchKey (diacritics ignored). */
  headers: {
    A: 'رقم الطلب',
    B: 'التاريخ',
    C: 'الطالب',
    D: 'المشروع',
    E: 'الصنف',
    F: 'الكمية',
    G: 'المبلغ',
    H: 'المورد',
    I: 'المعتمد',
    J: 'الحالة',
    K: 'ملاحظات',
  },
  /** §20.1 / §23.6 D2 acceptance: 299 requests, 8.71 million SAR. */
  expectedRows: 299,
  expectedTotal: '8711339.82',
  /** SHA-256 of the confirmed workbook (read 2026-11-17). A different file is refused. */
  sha256: '2785557793e56f85291a4d12f5af17355b4fe5326b7d94d1b27a8ad354b46384',
  /** §20.1 "APPROVAL_EVIDENCE_INCOMPLETE (including PR-0044 and PR-0103)" — audit §2 rows 1–2. */
  approvalEvidenceIncomplete: ['PR-2026-0044', 'PR-2026-0103'],
  /** §20.1 "DELEGATION_DOC_NEEDED (requests of 20–31 October)": signed by the undocumented delegate. */
  delegationWindow: { from: '2026-10-20', to: '2026-10-31', approver: /سعد/ },
  /**
   * IDENTITY_UNVERIFIED: the approver is written as a nickname or title, not a name (audit §3.5:
   * three spellings for one PM, two names for the CEO), so no person can be tied to it.
   */
  identityAlias: /(^|\/\s*|:\s*)(أبو |م\. |الرئيس التنفيذي)/,
} as const;
