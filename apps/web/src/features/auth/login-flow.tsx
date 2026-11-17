'use client';

// Sign-in (F3, §14.2): password step, then MFA. One screen with steps:
//   password → totp (default) → email (fallback, D-39) or recovery (lost authenticator, ND-13)
//   password → enroll (no authenticator yet: invitation just accepted, or after recovery)
// The server keeps the state (pre-MFA session cookie); this component only follows it.
import {
  EmailOtpVerifyRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
  TotpEnrollConfirmRequest,
  TotpEnrollResponse,
  TotpVerifyRequest,
} from '@naqsh/contracts';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { adoptSession, apiRequest, isApiError, type Session } from '@/lib/api';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { sessionQueryKey } from '@/lib/query/keys';
import { FORGOT_PASSWORD_PATH, safeReturnPath, SIGNUP_PATH } from '@/lib/routes';

import { AuthCard, CodeField, CodeSchema, groupSecret, PasswordField } from './auth-ui';

type Step =
  | { kind: 'password' }
  | { kind: 'totp' }
  | { kind: 'email'; sent: boolean }
  | { kind: 'recovery'; sent: boolean }
  | { kind: 'enroll'; otpauthUri: string | null };

const PasswordForm = z.strictObject({
  email: z.email('أدخل بريدًا إلكترونيًا صحيحًا.'),
  password: z.string().min(1, 'أدخل كلمة المرور.'),
});

export function LoginFlow() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const next = safeReturnPath(params.get('next'));

  const finish = (session: Session) => {
    adoptSession(session);
    queryClient.setQueryData(sessionQueryKey, session);
    router.replace(next);
  };

  /** The pre-MFA session ended (expired, too many attempts): start again from the password. */
  const restartOn = (error: unknown) => {
    if (isApiError(error) && error.code === 'UNAUTHENTICATED') setStep({ kind: 'password' });
  };

  switch (step.kind) {
    case 'password':
      return (
        <PasswordStep
          onDone={(response) => {
            if (response.totpEnrolled) setStep({ kind: 'totp' });
            else setStep({ kind: 'enroll', otpauthUri: null });
          }}
        />
      );
    case 'totp':
      return (
        <AuthCard
          title="التحقق بخطوتين"
          description="أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة."
          testId="login-totp"
        >
          <CodeStep
            path="/api/auth/mfa/totp/verify"
            schema={TotpVerifyRequest}
            onDone={finish}
            onError={restartOn}
          />
          <div className="mt-4 grid gap-2 text-sm">
            <Button
              variant="link"
              className="justify-start px-0"
              onClick={() => {
                setStep({ kind: 'email', sent: false });
              }}
            >
              لا أستطيع الوصول إلى التطبيق الآن: أرسل رمزًا إلى بريدي
            </Button>
            <Button
              variant="link"
              className="justify-start px-0"
              onClick={() => {
                setStep({ kind: 'recovery', sent: false });
              }}
            >
              فقدت تطبيق المصادقة: استعادة المصادقة الثنائية
            </Button>
          </div>
        </AuthCard>
      );
    case 'email':
    case 'recovery': {
      const recovery = step.kind === 'recovery';
      return (
        <AuthCard
          title={recovery ? 'استعادة المصادقة الثنائية' : 'رمز عبر البريد'}
          description={
            recovery
              ? 'سنرسل رمزًا إلى بريدك. بعد التحقق ستعدّ تطبيق مصادقة جديدًا، وستُنهى كل جلساتك الأخرى.'
              : 'وسيلة احتياطية فقط. سنرسل رمزًا صالحًا لمدة 10 دقائق إلى بريدك المسجل.'
          }
          testId={recovery ? 'login-recovery' : 'login-email-otp'}
        >
          {step.sent && recovery ? (
            <CodeStep
              path="/api/auth/mfa/recovery"
              schema={EmailOtpVerifyRequest}
              responseSchema={TotpEnrollResponse}
              onDone={(result) => {
                setStep({ kind: 'enroll', otpauthUri: result.otpauthUri });
              }}
              onError={restartOn}
            />
          ) : step.sent ? (
            <CodeStep
              path="/api/auth/mfa/email-otp/verify"
              schema={EmailOtpVerifyRequest}
              responseSchema={MeResponse}
              onDone={finish}
              onError={restartOn}
            />
          ) : (
            <SendCode
              onSent={() => {
                setStep({ kind: step.kind, sent: true });
              }}
              onError={restartOn}
            />
          )}
          <Button
            variant="link"
            className="mt-4 px-0 text-sm"
            onClick={() => {
              setStep({ kind: 'totp' });
            }}
          >
            العودة إلى رمز التطبيق
          </Button>
        </AuthCard>
      );
    }
    case 'enroll':
      return (
        <EnrollStep
          otpauthUri={step.otpauthUri}
          onUri={(uri) => {
            setStep({ kind: 'enroll', otpauthUri: uri });
          }}
          onDone={finish}
          onError={restartOn}
        />
      );
  }
}

function PasswordStep({ onDone }: { onDone: (response: z.output<typeof LoginResponse>) => void }) {
  const form = useZodForm(PasswordForm, { defaultValues: { email: '', password: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      onDone(
        await apiRequest('/api/auth/login', {
          method: 'POST',
          body: LoginRequest.parse(values),
          schema: LoginResponse,
        }),
      );
    } catch (error) {
      applyApiError(form.setError, error);
      if (isApiError(error) && error.code === 'UNAUTHENTICATED') {
        form.setError('root.server', {
          type: 'server',
          message: 'البريد أو كلمة المرور غير صحيحة.',
        });
      }
    }
  });
  return (
    <AuthCard title="تسجيل الدخول" description="نظام نقش لإدارة المشتريات" testId="login-password">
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
          <PasswordField
            control={form.control}
            name="password"
            label="كلمة المرور"
            autoComplete="current-password"
          />
          <Button type="submit" disabled={form.formState.isSubmitting}>
            متابعة
          </Button>
          <Link
            href={FORGOT_PASSWORD_PATH}
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            نسيت كلمة المرور؟
          </Link>
          <Link
            href={SIGNUP_PATH}
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            إنشاء حساب تجريبي
          </Link>
        </form>
      </Form>
    </AuthCard>
  );
}

function CodeStep<R>({
  path,
  schema,
  responseSchema,
  onDone,
  onError,
  submitLabel = 'تحقق',
}: {
  path: string;
  schema: z.ZodType<{ code: string }>;
  responseSchema?: z.ZodType<R>;
  onDone: (result: R) => void;
  onError: (error: unknown) => void;
  submitLabel?: string;
}) {
  const form = useZodForm(CodeSchema, { defaultValues: { code: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      const result = await apiRequest(path, {
        method: 'POST',
        body: schema.parse(values),
        schema: (responseSchema ?? MeResponse) as z.ZodType<R>,
      });
      onDone(result);
    } catch (error) {
      applyApiError(form.setError, error);
      form.resetField('code', { keepError: true });
      onError(error);
    }
  });
  return (
    <Form {...form}>
      <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
        <FormRootError />
        <CodeField control={form.control} name="code" />
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {submitLabel}
        </Button>
      </form>
    </Form>
  );
}

function SendCode({ onSent, onError }: { onSent: () => void; onError: (error: unknown) => void }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="grid gap-3">
      {message !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
      <Button
        disabled={pending}
        onClick={() => {
          setPending(true);
          setMessage(null);
          apiRequest('/api/auth/mfa/email-otp/request', { method: 'POST' })
            .then(onSent)
            .catch((error: unknown) => {
              setMessage(isApiError(error) ? error.userMessage : 'تعذّر إرسال الرمز.');
              onError(error);
            })
            .finally(() => {
              setPending(false);
            });
        }}
      >
        إرسال الرمز إلى بريدي
      </Button>
    </div>
  );
}

function EnrollStep({
  otpauthUri,
  onUri,
  onDone,
  onError,
}: {
  otpauthUri: string | null;
  onUri: (uri: string) => void;
  onDone: (session: Session) => void;
  onError: (error: unknown) => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const secret = otpauthUri === null ? null : new URL(otpauthUri).searchParams.get('secret');

  return (
    <AuthCard
      title="إعداد تطبيق المصادقة"
      description="المصادقة الثنائية إلزامية. استخدم تطبيقًا مثل Microsoft Authenticator أو Google Authenticator."
      testId="login-enroll"
    >
      {otpauthUri === null || secret === null ? (
        <div className="grid gap-3">
          {message !== null ? (
            <Alert variant="destructive">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}
          <Button
            disabled={pending}
            onClick={() => {
              setPending(true);
              apiRequest('/api/auth/mfa/totp/enroll', {
                method: 'POST',
                schema: TotpEnrollResponse,
              })
                .then((result) => {
                  onUri(result.otpauthUri);
                })
                .catch((error: unknown) => {
                  setMessage(isApiError(error) ? error.userMessage : 'تعذّر بدء الإعداد.');
                  onError(error);
                })
                .finally(() => {
                  setPending(false);
                });
            }}
          >
            بدء الإعداد
          </Button>
        </div>
      ) : (
        <div className="grid gap-4">
          <ol className="grid list-decimal gap-2 ps-5 text-sm">
            <li>
              افتح تطبيق المصادقة وأضف حسابًا جديدًا بإدخال المفتاح يدويًا (نوع الحساب: حسب الوقت).
              على الهاتف يمكنك أيضًا{' '}
              <a href={otpauthUri} className="text-primary underline">
                فتح الرابط في التطبيق مباشرة
              </a>
              .
            </li>
            <li>أدخل الرمز المكوّن من 6 أرقام الذي يظهر في التطبيق.</li>
          </ol>
          <p
            dir="ltr"
            data-testid="totp-secret"
            className="select-all rounded-md border bg-muted p-3 text-center font-mono text-sm tracking-wider"
          >
            {groupSecret(secret)}
          </p>
          <CodeStep
            path="/api/auth/mfa/totp/enroll/confirm"
            schema={TotpEnrollConfirmRequest}
            onDone={onDone}
            onError={onError}
            submitLabel="تأكيد وتسجيل الدخول"
          />
        </div>
      )}
    </AuthCard>
  );
}
