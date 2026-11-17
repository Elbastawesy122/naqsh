// WF-03 "Render alert" (n8n Code node, Run Once for All Items). Plain JS, no require().
// Input: alert claims ({ status: 'claimed', delivery_id, recipient, alert }). Arabic, RTL, short.
const esc = (value) =>
  String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const TITLES = {
  OUTBOX_DEAD: 'إشعارات تعذّر توصيلها',
  OUTBOX_BACKLOG: 'تأخر في طابور الإشعارات',
  BACKUP_FAILED: 'فشل النسخة الاحتياطية',
  WORKFLOW_FAILED: 'فشل Workflow في n8n',
  REVIEW_FLAG_OPEN: 'تنبيهات مراجعة مفتوحة',
  AUDIT_HASH_PIN: 'تثبيت سجل التدقيق',
};
return $input.all().map((item) => {
  const claim = item.json;
  if (claim.status !== 'claimed' || !claim.alert)
    throw new Error('Render received an unclaimed alert');
  const title = TITLES[claim.alert.type] || claim.alert.type;
  const html = [
    '<!doctype html><html lang="ar" dir="rtl"><body style="font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;line-height:1.7">',
    `<p>مرحبًا ${esc(claim.recipient.name)}،</p>`,
    `<p><strong>${esc(title)}</strong></p>`,
    `<p>${esc(claim.alert.summary)}</p>`,
    '<p style="color:#667085;font-size:12px">تنبيه آلي من نظام نقش. يتكرر كل 24 ساعة ما دام الاستثناء مفتوحًا.</p>',
    '</body></html>',
  ].join('');
  return {
    json: {
      delivery_id: claim.delivery_id,
      to: claim.recipient.email,
      subject: `نقش | تنبيه: ${title}`,
      html,
      text: `مرحبًا ${claim.recipient.name}،\n${title}\n${claim.alert.summary}`,
      idempotency_key: `naqsh-${claim.alert.alert_key}-${claim.delivery_id}`,
    },
    pairedItem: item.pairedItem,
  };
});
