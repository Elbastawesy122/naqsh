'use client';

// Re-authentication (step-up) foundation (F4; spec §14.3, §17 "one dialog opened on a 401 that
// needs re-authentication", ND-11). The API client calls `requestReauth()` on REAUTH_REQUIRED;
// this provider opens the dialog, posts the MFA code to `POST /api/auth/reauth` (implemented in
// F3), and resolves true so the client retries the original request once. Cancelling resolves
// false and the original request fails with REAUTH_REQUIRED.
import { ReauthRequest } from '@naqsh/contracts';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { z } from 'zod';

import { apiRequest, registerApiHandlers } from '@/lib/api';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { sessionQueryKey } from '@/lib/query/keys';

import { Button } from './button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormRootError,
} from './form';
import { Input } from './input';

export const REAUTH_PATH = '/api/auth/reauth';

/** Same shape as the F1 `ReauthRequest`, with an Arabic message for the form. */
const ReauthForm = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'أدخل رمزًا من 6 أرقام.'),
});

type RequestReauth = () => Promise<boolean>;
const ReauthContext = createContext<RequestReauth | null>(null);

/** Opens the re-auth dialog on demand (e.g. before a known sensitive action). */
export function useRequestReauth(): RequestReauth {
  const value = use(ReauthContext);
  if (value === null) throw new Error('useRequestReauth must be used inside <ReauthProvider>');
  return value;
}

interface Pending {
  readonly promise: Promise<boolean>;
  readonly resolve: (confirmed: boolean) => void;
}

export function ReauthProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pending = useRef<Pending | null>(null);

  const requestReauth = useCallback<RequestReauth>(() => {
    // Several requests may need step-up at once: they share one dialog and one answer.
    if (pending.current !== null) return pending.current.promise;
    let resolve: (confirmed: boolean) => void = () => undefined;
    const promise = new Promise<boolean>((done) => {
      resolve = done;
    });
    pending.current = { promise, resolve };
    setOpen(true);
    return promise;
  }, []);

  const settle = useCallback((confirmed: boolean) => {
    const current = pending.current;
    pending.current = null;
    setOpen(false);
    current?.resolve(confirmed);
  }, []);

  useEffect(() => registerApiHandlers({ requestReauth }), [requestReauth]);

  return (
    <ReauthContext value={requestReauth}>
      {children}
      <ReauthDialog open={open} onSettled={settle} />
    </ReauthContext>
  );
}

export function ReauthDialog({
  open,
  onSettled,
}: {
  open: boolean;
  onSettled: (confirmed: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const form = useZodForm(ReauthForm, { defaultValues: { code: '' } });

  const close = (confirmed: boolean) => {
    form.reset();
    onSettled(confirmed);
  };

  const submit = form.handleSubmit(async (values) => {
    try {
      await apiRequest(REAUTH_PATH, {
        method: 'POST',
        body: ReauthRequest.parse(values),
        allowReauth: false,
      });
      await queryClient.invalidateQueries({ queryKey: sessionQueryKey });
      close(true);
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close(false);
      }}
    >
      <DialogContent data-testid="reauth-dialog">
        <DialogHeader>
          <DialogTitle>تأكيد الهوية</DialogTitle>
          <DialogDescription>
            هذه العملية حساسة. أدخل رمز التحقق المكوّن من 6 أرقام من تطبيق المصادقة.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            noValidate
            className="grid gap-4"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            <FormRootError />
            <FormField
              control={form.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>رمز التحقق</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      dir="ltr"
                      maxLength={6}
                      className="text-center tracking-[0.5em]"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  close(false);
                }}
              >
                إلغاء
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                تأكيد
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
