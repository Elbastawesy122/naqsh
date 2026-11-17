/* global $json -- n8n Run Once for Each Item global */
// WF-02 "Render report" (n8n Code node, Run Once for Each Item). Plain JS, no require().
// Input: the period figures from GET /integrations/v1/reports/{period} ($json), paired with the
// claim of one recipient ($('Claim delivery').item.json). Aggregates only (§12.4): no attachments,
// no personal details. Output: { delivery_id, to, subject, html, text, idempotency_key }.
const esc = (value) =>
  String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const STATUS = {
  DRAFT: 'مسودة',
  PENDING_APPROVAL: 'بانتظار الاعتماد',
  APPROVED: 'معتمد',
  REJECTED: 'مرفوض',
  CANCELLED: 'ملغى',
};
const claim = $('Claim delivery').item.json;
const report = $json;
if (claim.status !== 'claimed' || !claim.event)
  throw new Error('Render received an unclaimed delivery');
const period = String(report.period);
const weekly = period.startsWith('weekly-');
const title = weekly ? `التقرير الأسبوعي ${period.slice(7)}` : `التقرير الشهري ${period.slice(8)}`;
const rows = (list, cells) =>
  list
    .map(
      (r) =>
        `<tr>${cells(r)
          .map((c) => `<td style="padding:4px 8px;border:1px solid #d0d5dd">${esc(c)}</td>`)
          .join('')}</tr>`,
    )
    .join('');
const head = (cols) =>
  `<tr>${cols.map((c) => `<th style="padding:4px 8px;border:1px solid #d0d5dd;background:#f2f4f7">${esc(c)}</th>`).join('')}</tr>`;
const table = (cols, body) =>
  `<table style="border-collapse:collapse;margin:8px 0">${head(cols)}${body}</table>`;
const hours =
  report.average_approval_hours === null ? '—' : `${report.average_approval_hours} ساعة`;
const indicators = [
  ['متوسط زمن الاعتماد', hours],
  ['مراحل متأخرة', report.overdue_steps],
  ['تجاوزات الميزانية', report.budget_exceeded_count],
  ['استثناءات عروض الأسعار', report.quote_exception_count],
];
const link = claim.event.links && claim.event.links.primary;
const safeLink = typeof link === 'string' && /^https?:\/\//.test(link) ? link : null;
const html = [
  '<!doctype html><html lang="ar" dir="rtl"><body style="font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;line-height:1.7">',
  `<p>مرحبًا ${esc(claim.recipient.name)}،</p>`,
  `<h2 style="font-size:18px">${esc(title)}</h2>`,
  '<h3 style="font-size:15px">حسب الحالة</h3>',
  table(
    ['الحالة', 'العدد', 'الإجمالي (ر.س)'],
    rows(report.by_status, (r) => [STATUS[r.status] || r.status, r.count, r.total_amount]),
  ),
  '<h3 style="font-size:15px">حسب المشروع</h3>',
  table(
    ['المشروع', 'العدد', 'الإجمالي (ر.س)'],
    rows(report.by_project, (r) => [r.project_code, r.count, r.total_amount]),
  ),
  '<h3 style="font-size:15px">مؤشرات</h3>',
  table(
    ['المؤشر', 'القيمة'],
    rows(indicators, (r) => r),
  ),
  safeLink ? `<p><a href="${esc(safeLink)}">فتح التقارير في نقش</a></p>` : '',
  '<p style="color:#667085;font-size:12px">رسالة آلية من نظام نقش للمشتريات. أرقام مجمعة فقط، والتفاصيل بعد تسجيل الدخول.</p>',
  '</body></html>',
].join('');
const text = [
  `مرحبًا ${claim.recipient.name}،`,
  title,
  ...report.by_status.map(
    (r) => `${STATUS[r.status] || r.status}: ${r.count} (${r.total_amount} ر.س)`,
  ),
  ...indicators.map(([k, v]) => `${k}: ${v}`),
  safeLink ? `التقارير: ${safeLink}` : '',
]
  .filter(Boolean)
  .join('\n');
return {
  json: {
    delivery_id: claim.delivery_id,
    to: claim.recipient.email,
    subject: `نقش | ${title}`,
    html,
    text,
    idempotency_key: `naqsh-${claim.event.event_id}-${claim.delivery_id}`,
  },
};
