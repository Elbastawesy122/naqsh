// Authentication email (F3, D-49: OTP and recovery mail is sent by the backend via Resend, never
// by n8n). Arabic templates, plain text plus a minimal HTML version with escaped values.
//
// Without RESEND_API_KEY and MAIL_FROM the mailer is disabled: nothing is sent and a warning names
// the template only (ND-21 fallback until EX-08 provides a verified company domain; admins use
// the assisted invitation link instead). Message bodies, links and codes are never logged.
import type { Logger } from '../../core/index.js';

export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /** Template name, for logs only. */
  readonly template: string;
}

export interface Mailer {
  readonly enabled: boolean;
  /** Best effort: resolves false on failure (logged without content), never throws. */
  send(message: MailMessage): Promise<boolean>;
}

export const createResendMailer = (options: {
  apiKey: string;
  from: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
}): Mailer => {
  const doFetch = options.fetchImpl ?? fetch;
  return {
    enabled: true,
    send: async (message) => {
      try {
        const response = await doFetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: options.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          options.logger.warn('auth email rejected by provider', {
            template: message.template,
            status: response.status,
          });
          return false;
        }
        return true;
      } catch (error) {
        options.logger.warn('auth email not sent', {
          template: message.template,
          error: error instanceof Error ? error.name : 'unknown',
        });
        return false;
      }
    },
  };
};

export const createDisabledMailer = (logger: Logger): Mailer => ({
  enabled: false,
  send: (message) => {
    logger.warn('auth email not sent: mail is not configured (ND-21)', {
      template: message.template,
    });
    return Promise.resolve(false);
  },
});

/** Test double: keeps every message in memory. */
export const createMemoryMailer = (): Mailer & { readonly sent: MailMessage[] } => {
  const sent: MailMessage[] = [];
  return {
    enabled: true,
    sent,
    send: (message) => {
      sent.push(message);
      return Promise.resolve(true);
    },
  };
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const render = (
  template: string,
  to: string,
  subject: string,
  paragraphs: readonly string[],
  link?: string,
): MailMessage => {
  const text = [...paragraphs, ...(link ? [link] : []), '', 'نقش — نظام إدارة المشتريات'].join(
    '\n\n',
  );
  const body = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('');
  const button = link
    ? `<p><a href="${escapeHtml(link)}" dir="ltr">${escapeHtml(link)}</a></p>`
    : '';
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="font-family:Tahoma,Arial,sans-serif;line-height:1.7">${body}${button}<p style="color:#666">نقش — نظام إدارة المشتريات</p></body></html>`;
  return { to, subject, text, html, template };
};

export const templates = {
  invitation: (to: string, fullName: string, link: string, hours: number) =>
    render(
      'invitation',
      to,
      'دعوة للانضمام إلى نقش',
      [
        `مرحبًا ${fullName}،`,
        'تمت دعوتك لاستخدام نظام نقش لإدارة المشتريات. افتح الرابط التالي لتعيين كلمة المرور ثم إعداد تطبيق المصادقة.',
        `الرابط صالح لمدة ${String(hours)} ساعة ولمرة واحدة فقط. إذا لم تكن تتوقع هذه الدعوة فتجاهل هذه الرسالة.`,
      ],
      link,
    ),
  passwordReset: (to: string, link: string, minutes: number) =>
    render(
      'password_reset',
      to,
      'إعادة تعيين كلمة المرور في نقش',
      [
        'وصلنا طلب لإعادة تعيين كلمة المرور لحسابك.',
        `افتح الرابط التالي خلال ${String(minutes)} دقيقة. سيُستخدم مرة واحدة، وستُنهى كل جلساتك المفتوحة بعد التغيير.`,
        'إذا لم تطلب ذلك فتجاهل هذه الرسالة؛ كلمة المرور الحالية تبقى كما هي.',
      ],
      link,
    ),
  emailOtp: (to: string, code: string, minutes: number) =>
    render('email_otp', to, 'رمز التحقق في نقش', [
      `رمز التحقق الخاص بك: ${code}`,
      `صالح لمدة ${String(minutes)} دقائق. لا تشاركه مع أحد؛ لن يطلبه منك أي موظف.`,
      'إذا لم تحاول تسجيل الدخول فغيّر كلمة المرور فورًا.',
    ]),
  passwordChanged: (to: string) =>
    render('password_changed', to, 'تم تغيير كلمة المرور في نقش', [
      'تم تغيير كلمة المرور لحسابك وإنهاء كل الجلسات المفتوحة.',
      'إذا لم تقم بذلك فتواصل مع مسؤول النظام فورًا.',
    ]),
  mfaRecovered: (to: string) =>
    render('mfa_recovered', to, 'تمت استعادة المصادقة الثنائية في نقش', [
      'تمت استعادة المصادقة الثنائية لحسابك عبر رمز البريد، وأُنهيت كل الجلسات الأخرى.',
      'إذا لم تقم بذلك فتواصل مع مسؤول النظام فورًا.',
    ]),
  mfaRecoveredForManagement: (to: string, subjectName: string) =>
    render('mfa_recovered_management', to, 'تنبيه: استعادة مصادقة لحامل دور مالي', [
      `استعاد المستخدم ${subjectName} (حامل دور مالي) المصادقة الثنائية لحسابه عبر رمز البريد.`,
      'هذا إخطار رقابي فقط ولا يتطلب موافقة (ND-13). راجع سجل التدقيق إن لزم.',
    ]),
} as const;
