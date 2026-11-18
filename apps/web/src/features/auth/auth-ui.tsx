'use client';

// Shared pieces of the F3 screens: the centred card, a 6-digit code field, a password field and
// the one-time token read from the URL fragment (links are `/invite#token=…`, so the token never
// reaches server logs or the Referer header).
import { useEffect, useState, type ReactNode } from 'react';
import type { Control, FieldValues, Path } from 'react-hook-form';
import { z } from 'zod';

import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';

export function AuthCard({
  title,
  description,
  children,
  testId,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 p-4" id="main">
      <div className="grid w-full max-w-md gap-4">
        <p className="flex items-center justify-center gap-2 text-xl font-bold text-primary">
          <span className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground">
            ن
          </span>
          نقش
        </p>
        <Card data-testid={testId}>
          <CardHeader>
            {/* The page heading itself (CardTitle is an h2; nesting an h1 in it broke hydration). */}
            <h1 data-slot="card-title" className="text-xl leading-none font-bold">
              {title}
            </h1>
            {description !== undefined ? <CardDescription>{description}</CardDescription> : null}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}

export const CodeSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'أدخل رمزًا من 6 أرقام.'),
});

/** Matches the server rule's length (§14.2); the server also checks the common-password list. */
export const NewPasswordSchema = z
  .strictObject({
    password: z
      .string()
      .min(12, 'كلمة المرور يجب ألا تقل عن 12 حرفًا.')
      .max(256, 'كلمة المرور طويلة جدًا.'),
    confirm: z.string(),
  })
  .refine((value) => value.password === value.confirm, {
    path: ['confirm'],
    message: 'كلمتا المرور غير متطابقتين.',
  });

export function CodeField<T extends FieldValues>({
  control,
  name,
  label = 'رمز التحقق',
}: {
  control: Control<T>;
  name: Path<T>;
  label?: string;
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              {...field}
              inputMode="numeric"
              autoComplete="one-time-code"
              dir="ltr"
              maxLength={6}
              autoFocus
              className="text-center tracking-[0.5em]"
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

export function PasswordField<T extends FieldValues>({
  control,
  name,
  label,
  autoComplete,
}: {
  control: Control<T>;
  name: Path<T>;
  label: string;
  autoComplete: 'current-password' | 'new-password';
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input {...field} type="password" dir="ltr" autoComplete={autoComplete} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** Reads `#token=…` once on mount and removes it from the address bar. */
export function useFragmentToken(): { token: string | null; ready: boolean } {
  const [state, setState] = useState<{ token: string | null; ready: boolean }>({
    token: null,
    ready: false,
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = params.get('token');
    if (token !== null) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    // The fragment exists only in the browser, after hydration: syncing it into state here is the
    // intended use of an effect (an external, browser-only value read once).
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    setState({ token, ready: true });
  }, []);
  return state;
}

/** Splits an authenticator secret into groups of four for manual entry. */
export const groupSecret = (secret: string): string => secret.replace(/(.{4})/g, '$1 ').trim();
