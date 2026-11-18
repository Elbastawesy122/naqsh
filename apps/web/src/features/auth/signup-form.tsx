'use client';

// Demo self-registration (owner decision 2026-11-17; demonstration environment only). The server
// decides whether signup is open (DEMO_OPEN_SIGNUP) and which real roles can be chosen; this page only
// shows what GET /api/auth/signup returns. After signup the user signs in normally: password, then
// the mandatory authenticator enrollment (MFA), then the role's real permissions apply.
import { type Role, SignupOptionsResponse, SignupRequest, SignupResponse } from '@naqsh/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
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
import { apiRequest } from '@/lib/api';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { ROLE_LABELS } from '@/lib/i18n/labels';
import { LOGIN_PATH } from '@/lib/routes';

import { AuthCard, PasswordField } from './auth-ui';

const SignupForm = z
  .strictObject({
    fullName: z.string().trim().min(2, 'أدخل الاسم الكامل.').max(200),
    email: z.email('أدخل بريدًا إلكترونيًا صحيحًا.'),
    password: z.string().min(12, 'كلمة المرور يجب ألا تقل عن 12 حرفًا.').max(256),
    confirm: z.string(),
    role: z.string().min(1, 'اختر الدور.'),
  })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'كلمتا المرور غير متطابقتين.',
  });

export function SignupFlow() {
  const options = useQuery({
    queryKey: ['auth', 'signup-options'],
    queryFn: ({ signal }) =>
      apiRequest('/api/auth/signup', { schema: SignupOptionsResponse, signal }),
  });
  const [done, setDone] = useState<{ role: Role } | null>(null);
  const form = useZodForm(SignupForm, {
    defaultValues: { fullName: '', email: '', password: '', confirm: '', role: '' },
  });
  const submit = form.handleSubmit(async (values) => {
    try {
      const created = await apiRequest('/api/auth/signup', {
        method: 'POST',
        body: SignupRequest.parse({
          fullName: values.fullName,
          email: values.email,
          password: values.password,
          role: values.role,
        }),
        schema: SignupResponse,
      });
      setDone({ role: created.role });
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });

  if (done) {
    return (
      <AuthCard title="تم إنشاء الحساب" testId="signup-done">
        <div className="grid gap-4">
          <p>
            أُنشئ حسابك بدور <strong>{ROLE_LABELS[done.role]}</strong> وهو مفعّل الآن.
          </p>
          <p className="text-sm text-muted-foreground">
            عند أول تسجيل دخول ستربط تطبيق مصادقة (مثل Google Authenticator) لإكمال التحقق الثنائي.
          </p>
          <Button asChild>
            <Link href={LOGIN_PATH}>تسجيل الدخول</Link>
          </Button>
        </div>
      </AuthCard>
    );
  }
  if (options.data && !options.data.enabled) {
    return (
      <AuthCard title="إنشاء حساب" testId="signup-closed">
        <p>التسجيل الذاتي غير متاح. اطلب دعوة من مسؤول النظام.</p>
        <Link href={LOGIN_PATH} className="text-sm text-primary underline">
          تسجيل الدخول
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title="إنشاء حساب تجريبي"
      description="اختر أي دور لتجربة صلاحياته الفعلية في البيئة التجريبية."
      testId="signup"
    >
      <Form {...form}>
        <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <FormRootError />
          {options.isError ? (
            <Alert variant="destructive">
              <AlertDescription>تعذّر تحميل خيارات التسجيل. حاول لاحقًا.</AlertDescription>
            </Alert>
          ) : null}
          <FormField
            control={form.control}
            name="fullName"
            render={({ field }) => (
              <FormItem>
                <FormLabel>الاسم الكامل</FormLabel>
                <FormControl>
                  <Input {...field} autoComplete="name" autoFocus />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>البريد الإلكتروني</FormLabel>
                <FormControl>
                  <Input {...field} type="email" dir="ltr" autoComplete="username" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <PasswordField
            control={form.control}
            name="password"
            label="كلمة المرور"
            autoComplete="new-password"
          />
          <PasswordField
            control={form.control}
            name="confirm"
            label="تأكيد كلمة المرور"
            autoComplete="new-password"
          />
          <FormField
            control={form.control}
            name="role"
            render={({ field }) => (
              <FormItem>
                <FormLabel>الدور</FormLabel>
                <FormControl>
                  <select
                    {...field}
                    data-testid="signup-role"
                    // w-full min-w-0: a native select is otherwise as wide as its longest option.
                    className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
                    disabled={!options.data}
                  >
                    <option value="">— اختر الدور —</option>
                    {(options.data?.roles ?? []).map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABELS[role]} ({role})
                      </option>
                    ))}
                  </select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" disabled={form.formState.isSubmitting || !options.data}>
            إنشاء الحساب
          </Button>
          <Link
            href={LOGIN_PATH}
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            لديك حساب؟ تسجيل الدخول
          </Link>
        </form>
      </Form>
    </AuthCard>
  );
}
