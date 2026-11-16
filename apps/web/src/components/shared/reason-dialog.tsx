'use client';

// Shared dialog for actions that need a written reason (spec: "with a reason" everywhere: reject,
// disable, suspend, cancel...). Server field errors land on the field; others on the form.
import { useState, type ReactNode } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormRootError,
} from '@/components/ui/form';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';

const ReasonForm = z.strictObject({
  reason: z.string().trim().min(1, 'السبب مطلوب.').max(1000, 'السبب طويل جدًا.'),
});

export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = false,
  optional = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** When true an empty reason is allowed (sent as undefined). */
  optional?: boolean;
  onConfirm: (reason: string | undefined) => Promise<void>;
}) {
  const schema = optional
    ? z.strictObject({ reason: z.string().trim().max(1000, 'السبب طويل جدًا.') })
    : ReasonForm;
  const form = useZodForm(schema, { defaultValues: { reason: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      await onConfirm(values.reason === '' ? undefined : values.reason);
      form.reset();
      onOpenChange(false);
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) form.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent data-testid="reason-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description !== undefined ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{optional ? 'ملاحظة (اختيارية)' : 'السبب'}</FormLabel>
                  <FormControl>
                    <textarea
                      {...field}
                      rows={3}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onOpenChange(false);
                }}
              >
                إلغاء
              </Button>
              <Button
                type="submit"
                variant={destructive ? 'destructive' : 'default'}
                disabled={form.formState.isSubmitting}
              >
                {confirmLabel}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** Small state helper: which row (if any) a dialog is open for. */
export function useDialogTarget<T>() {
  const [target, setTarget] = useState<T | null>(null);
  return {
    target,
    open: (value: T) => {
      setTarget(value);
    },
    props: {
      open: target !== null,
      onOpenChange: (next: boolean) => {
        if (!next) setTarget(null);
      },
    },
  };
}
