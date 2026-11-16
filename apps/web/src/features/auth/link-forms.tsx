'use client';

// Invitation acceptance, forgotten password and password reset (F3, §14.2, D-41, D-49).
import {
  AcceptInvitationRequest,
  ForgotPasswordRequest,
  ResetPasswordRequest,
} from '@naqsh/contracts';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormRootError,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest, isApiError } from '@/lib/api';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { LOGIN_PATH } from '@/lib/routes';

import { AuthCard, NewPasswordSchema, PasswordField, useFragmentToken } from './auth-ui';

const PASSWORD_HINT =
  '12 حرفًا على الأقل. استخدم عبارة طويلة يسهل تذكرها؛ تُرفض كلمات المرور الشائعة أو المتسلسلة.';

function InvalidLink({ title }: { title: string }) {
  return (
    <AuthCard title={title} testId="link-invalid">
      <Alert variant="destructive">
        <AlertTitle>الرابط غير صالح</AlertTitle>
        <AlertDescription>
          افتح الرابط كاملًا كما وصلك. إن انتهت صلاحيته فاطلب رابطًا جديدًا من مسؤول النظام أو من
          صفحة استعادة كلمة المرور.
        </AlertDescription>
      </Alert>
    </AuthCard>
  );
}

function Done({ title, message }: { title: string; message: string }) {
  return (
    <AuthCard title={title} testId="link-done">
      <div className="grid gap-4">
        <Alert>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
        <Button asChild>
          <Link href={LOGIN_PATH}>الذهاب إلى تسجيل الدخول</Link>
        </Button>
      </div>
    </AuthCard>
  );
}

function SetPasswordForm({
  title,
  description,
  path,
  token,
  contract,
  doneMessage,
  testId,
}: {
  title: string;
  description: string;
  path: string;
  token: string;
  contract: typeof AcceptInvitationRequest | typeof ResetPasswordRequest;
  doneMessage: string;
  testId: string;
}) {
  const [done, setDone] = useState(false);
  const form = useZodForm(NewPasswordSchema, { defaultValues: { password: '', confirm: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      await apiRequest(path, {
        method: 'POST',
        body: contract.parse({ token, password: values.password }),
      });
      setDone(true);
    } catch (error) {
      applyApiError(form.setError, error);
      // A bad or expired link is reported on the token, which has no field here: show it on top.
      const tokenIssue = isApiError(error)
        ? error.details.find((d) => d.path === 'token')
        : undefined;
      if (tokenIssue !== undefined) {
        form.setError('root.server', { type: 'server', message: tokenIssue.message });
      }
    }
  });

  if (done) return <Done title={title} message={doneMessage} />;
  return (
    <AuthCard title={title} description={description} testId={testId}>
      <Form {...form}>
        <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <FormRootError />
          <PasswordField
            control={form.control}
            name="password"
            label="كلمة المرور الجديدة"
            autoComplete="new-password"
          />
          <p className="text-xs text-muted-foreground">{PASSWORD_HINT}</p>
          <PasswordField
            control={form.control}
            name="confirm"
            label="تأكيد كلمة المرور"
            autoComplete="new-password"
          />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            حفظ كلمة المرور
          </Button>
        </form>
      </Form>
    </AuthCard>
  );
}

export function AcceptInvitation() {
  const { token, ready } = useFragmentToken();
  if (!ready) return <Skeleton className="m-auto h-64 w-full max-w-md" />;
  if (token === null) return <InvalidLink title="قبول الدعوة" />;
  return (
    <SetPasswordForm
      title="مرحبًا بك في نقش"
      description="عيّن كلمة المرور لحسابك. بعدها ستسجل الدخول وتعدّ تطبيق المصادقة قبل أي وصول."
      path="/api/auth/invitations/accept"
      token={token}
      contract={AcceptInvitationRequest}
      doneMessage="تم تعيين كلمة المرور. سجّل الدخول الآن لإعداد تطبيق المصادقة."
      testId="invite-form"
    />
  );
}

export function ResetPassword() {
  const { token, ready } = useFragmentToken();
  if (!ready) return <Skeleton className="m-auto h-64 w-full max-w-md" />;
  if (token === null) return <InvalidLink title="إعادة تعيين كلمة المرور" />;
  return (
    <SetPasswordForm
      title="إعادة تعيين كلمة المرور"
      description="اختر كلمة مرور جديدة. ستُنهى كل جلساتك المفتوحة."
      path="/api/auth/password/reset"
      token={token}
      contract={ResetPasswordRequest}
      doneMessage="تم تغيير كلمة المرور وإنهاء كل الجلسات. سجّل الدخول بكلمة المرور الجديدة."
      testId="reset-form"
    />
  );
}

const ForgotForm = z.strictObject({ email: z.email('أدخل بريدًا إلكترونيًا صحيحًا.') });

export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const form = useZodForm(ForgotForm, { defaultValues: { email: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      await apiRequest('/api/auth/password/forgot', {
        method: 'POST',
        body: ForgotPasswordRequest.parse(values),
      });
      setSent(true);
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });

  if (sent) {
    return (
      <Done
        title="تحقق من بريدك"
        message="إذا كان البريد مسجلًا فستصلك رسالة برابط لإعادة التعيين صالح لمدة محدودة. إن لم تصلك فتواصل مع مسؤول النظام."
      />
    );
  }
  return (
    <AuthCard
      title="نسيت كلمة المرور"
      description="أدخل بريدك المسجل وسنرسل إليك رابطًا لإعادة التعيين."
      testId="forgot-form"
    >
      <Form {...form}>
        <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <FormRootError />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>البريد الإلكتروني</FormLabel>
                <FormControl>
                  <Input {...field} type="email" dir="ltr" autoComplete="username" autoFocus />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            إرسال الرابط
          </Button>
          <Link
            href={LOGIN_PATH}
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            العودة إلى تسجيل الدخول
          </Link>
        </form>
      </Form>
    </AuthCard>
  );
}
