// WF-01 "Render email" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: claim responses with status `claimed` (authoritative recipient + event from the backend).
// Output per item: { delivery_id, to, subject, html, text, idempotency_key }.
// Rules (§12.5): Arabic, RTL, short; no sensitive details beyond what the event carries; the
// details are seen after signing in, through links.primary.
const esc = (value) =>
  String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const clip = (value, max) => {
  const s = String(value === null || value === undefined ? '' : value);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const AUTHORITY = { PM: 'مدير المشروع', FINANCE: 'المدير المالي', CEO: 'الرئيس التنفيذي' };
const BLOCK = { SUPPLIER_SUSPENDED: 'إيقاف المورد', NO_ELIGIBLE_APPROVER: 'عدم وجود معتمد مؤهل' };
const FLAG = {
  POSSIBLE_DUPLICATE: 'احتمال تكرار',
  POSSIBLE_SPLIT: 'احتمال تجزئة',
  POSSIBLE_RELATED: 'طلب ذو صلة محتملة',
};
const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

const TEMPLATES = {
  'request.submitted': (d) => [
    `طلب شراء جديد: ${d.request_no}`,
    [
      `قُدّم طلب الشراء ${d.request_no} (${d.title}) لمشروع ${d.project_name} بمبلغ ${d.total_amount} ر.س.`,
    ],
  ],
  'approval.step_assigned': (d) => [
    `طلب بانتظار اعتمادك: ${d.request_no}`,
    [
      `طلب الشراء ${d.request_no} (${d.title}) بمبلغ ${d.total_amount} ر.س بانتظار قرارك في مرحلة: ${d.step_label}.`,
      d.acting_for ? `أنت تعمل نيابةً عن: ${d.acting_for}.` : null,
    ],
  ],
  'request.approved': (d) => [
    `تم اعتماد الطلب ${d.request_no}`,
    [`اكتمل اعتماد طلب الشراء ${d.request_no} (${d.title}).`],
  ],
  'request.rejected': (d) => [
    `تم رفض الطلب ${d.request_no}`,
    [
      `رُفض طلب الشراء ${d.request_no} (${d.title}) في مرحلة: ${d.step_label}.`,
      `السبب: ${clip(d.reason, 300)}`,
    ],
  ],
  'request.withdrawn': (d) => [
    `تم سحب الطلب ${d.request_no}`,
    [
      `سُحب طلب الشراء ${d.request_no} (${d.title}).`,
      d.reason ? `السبب: ${clip(d.reason, 300)}` : null,
    ],
  ],
  'request.cancelled': (d) => [
    `تم إلغاء الطلب ${d.request_no}`,
    [
      `أُلغي طلب الشراء ${d.request_no} (${d.title})${d.cancelled_after_approval ? ' بعد اعتماده' : ''}.`,
      `السبب: ${clip(d.reason, 300)}`,
    ],
  ],
  'request.resubmitted': (d) => [
    `أُعيد تقديم الطلب ${d.request_no}`,
    [`أُعيد تقديم طلب الشراء ${d.request_no} (الدورة ${d.cycle_no}).`],
  ],
  'request.blocked': (d) => [
    `الطلب ${d.request_no} متوقف`,
    [
      `توقف طلب الشراء ${d.request_no} بسبب ${BLOCK[d.block_reason] || d.block_reason}. يلزم إجراء من المختص.`,
    ],
  ],
  'approval.reminder_due': (d) => [
    `تذكير: الطلب ${d.request_no} بانتظار اعتمادك`,
    [
      `ما زال طلب الشراء ${d.request_no} بانتظار قرارك في مرحلة: ${d.step_label} منذ ${day(d.waiting_since)} (تذكير رقم ${d.reminder_no}).`,
    ],
  ],
  'approval.step_escalated': (d) => [
    `تصعيد: الطلب ${d.request_no} متأخر`,
    [
      `تأخر طلب الشراء ${d.request_no} في مرحلة: ${d.step_label} لمدة ${d.waiting_hours} ساعة.`,
      'هذا إبلاغ فقط: لا يغيّر المعتمد ولا المرحلة.',
    ],
  ],
  'delegation.activated': (d) => [
    `تفعيل تفويض: ${AUTHORITY[d.authority] || d.authority}`,
    [
      `فُعّل تفويض صلاحية ${AUTHORITY[d.authority] || d.authority} من ${day(d.starts_at)} إلى ${day(d.ends_at)}.`,
    ],
  ],
  'delegation.expiring_soon': (d) => [
    `قرب انتهاء تفويض: ${AUTHORITY[d.authority] || d.authority}`,
    [`ينتهي تفويض صلاحية ${AUTHORITY[d.authority] || d.authority} في ${day(d.ends_at)}.`],
  ],
  'delegation.ended': (d) => [
    `انتهاء تفويض: ${AUTHORITY[d.authority] || d.authority}`,
    [
      `انتهى تفويض صلاحية ${AUTHORITY[d.authority] || d.authority}${d.ended_reason === 'ENDED_EARLY' ? ' قبل موعده' : ''}.`,
    ],
  ],
  'supplier.pending_approval': (d) => [
    `مورد بانتظار الاعتماد: ${d.name}`,
    [`أُضيف المورد ${d.name} وهو بانتظار الاعتماد.`],
  ],
  'supplier.suspended': (d) => [
    `إيقاف مورد: ${d.name}`,
    [`أُوقف المورد ${d.name}. الطلبات المرتبطة به قد تتوقف.`],
  ],
  'review_flag.created': (d) => [
    `تنبيه مراجعة على الطلب ${d.request_no}`,
    [
      `يوجد تنبيه مراجعة (${FLAG[d.flag_type] || d.flag_type}) على الطلب ${d.request_no}${d.related_request_no ? ` مرتبط بالطلب ${d.related_request_no}` : ''}. هذا تنبيه للمراجعة وليس حكمًا.`,
    ],
  ],
  'audit.daily_pin': (d) => [
    `التثبيت اليومي لسجل التدقيق ${d.pin_date}`,
    [
      d.chain_valid
        ? 'سلامة سلسلة سجل التدقيق: سليمة.'
        : 'تحذير: فشل التحقق من سلامة سلسلة سجل التدقيق. يلزم تحقيق فوري.',
      `آخر تسلسل: ${d.last_seq}`,
      `البصمة (SHA-256): ${d.last_hash}`,
      'احتفظ بهذه الرسالة: تتيح اكتشاف أي إعادة كتابة لاحقة للسجل.',
    ],
  ],
  'integration.event_dead': (d) => [
    `تعذّر توصيل إشعار (${d.event_type})`,
    [
      `تعذّر توصيل الحدث ${d.event_id} من نوع ${d.event_type} بعد كل المحاولات.`,
      `آخر خطأ: ${clip(d.last_error, 300)}`,
    ],
  ],
};

return $input.all().map((item) => {
  const claim = item.json;
  if (claim.status !== 'claimed') throw new Error('Render received an unclaimed delivery');
  const template = TEMPLATES[claim.event.event_type];
  if (!template) throw new Error(`No template for ${claim.event.event_type}`);
  const [subject, lines] = template(claim.event.data || {});
  const paragraphs = lines.filter(Boolean);
  const link = claim.event.links && claim.event.links.primary;
  const safeLink = typeof link === 'string' && /^https?:\/\//.test(link) ? link : null;
  const greeting = `مرحبًا ${claim.recipient.name}،`;
  const urgent =
    claim.event.priority === 'urgent' ? '<p style="color:#b42318;font-weight:bold">عاجل</p>' : '';
  const html = [
    '<!doctype html><html lang="ar" dir="rtl"><body style="font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;line-height:1.7">',
    urgent,
    `<p>${esc(greeting)}</p>`,
    ...paragraphs.map((p) => `<p>${esc(p)}</p>`),
    safeLink ? `<p><a href="${esc(safeLink)}">عرض التفاصيل في نقش</a></p>` : '',
    '<p style="color:#667085;font-size:12px">رسالة آلية من نظام نقش للمشتريات. التفاصيل تظهر بعد تسجيل الدخول.</p>',
    '</body></html>',
  ].join('');
  const text = [greeting, ...paragraphs, safeLink ? `التفاصيل: ${safeLink}` : '']
    .filter(Boolean)
    .join('\n');
  return {
    json: {
      delivery_id: claim.delivery_id,
      to: claim.recipient.email,
      subject: clip(`نقش | ${subject}`, 180),
      html,
      text,
      idempotency_key: `naqsh-${claim.event.event_id}-${claim.delivery_id}`,
    },
    pairedItem: item.pairedItem,
  };
});
