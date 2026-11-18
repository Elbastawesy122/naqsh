'use client';

// Configurable values (§16.3, CFG-02…CFG-15; F2 endpoints GET /api/settings and
// PATCH /api/settings/{key}). Every change needs a reason and a fresh MFA code (step-up) and is
// audited. The server validates each value against its F5 schema; this screen edits JSON.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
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
import { Input } from '@/components/ui/input';
import { apiRequest } from '@/lib/api';
import { formatJsonForReading } from '@/lib/format';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';

import { adminKeys } from './keys';

const Setting = z.object({
  key: z.string(),
  value: z.unknown(),
  defaultValue: z.unknown(),
  isDefault: z.boolean(),
  description: z.string(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
type Setting = z.output<typeof Setting>;
const SettingsResponse = z.object({ items: z.array(Setting) });

/** Compact JSON for the edit field (round-trips through JSON.parse). */
const show = (value: unknown) => JSON.stringify(value);

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Setting | null>(null);
  const settings = useQuery({
    queryKey: adminKeys.list({ kind: 'settings' }),
    queryFn: ({ signal }) => apiRequest('/api/settings', { schema: SettingsResponse, signal }),
  });

  const columns: DataTableColumn<Setting>[] = [
    {
      id: 'key',
      header: 'المعرّف',
      cell: (setting) => (
        <bdi dir="ltr" className="font-mono text-xs">
          {setting.key}
        </bdi>
      ),
    },
    {
      id: 'description',
      header: 'الوصف',
      // Sentences wrap instead of forcing the table wider than the screen.
      className: 'min-w-48 whitespace-normal',
      cell: (setting) => setting.description,
    },
    {
      id: 'value',
      header: 'القيمة',
      // Wrap at the spaces showForReading adds; break inside a token only when one alone is
      // wider than the column (a long string value), never mid-number in a normal list.
      className: 'min-w-32 max-w-72 whitespace-normal',
      cell: (setting) => (
        <span className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
            {formatJsonForReading(setting.value)}
          </bdi>
          {setting.isDefault ? <Badge variant="outline">افتراضي</Badge> : null}
        </span>
      ),
    },
    {
      id: 'updated',
      header: 'آخر تعديل',
      cell: (setting) => <DateTime value={setting.updatedAt} />,
    },
    {
      id: 'edit',
      header: <span className="sr-only">تعديل</span>,
      align: 'end',
      cell: (setting) => (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(setting);
          }}
        >
          تعديل
        </Button>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">الإعدادات القابلة للضبط</h1>
      <p className="text-sm text-muted-foreground">
        كل تغيير يتطلب سببًا وتأكيد الهوية، ويُسجَّل في سجل التدقيق. حدود مصفوفة الاعتماد ليست من
        هذه الإعدادات.
      </p>
      <DataTable
        caption="الإعدادات"
        columns={columns}
        rows={settings.data?.items}
        getRowId={(setting) => setting.key}
        isLoading={settings.isPending}
        error={settings.error}
      />
      {editing !== null ? (
        <EditSetting
          setting={editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={() => queryClient.invalidateQueries({ queryKey: adminKeys.all })}
        />
      ) : null}
    </div>
  );
}

const EditForm = z.strictObject({
  value: z.string().trim().min(1, 'القيمة مطلوبة.'),
  reason: z.string().trim().min(1, 'السبب مطلوب.').max(1000),
});

function EditSetting({
  setting,
  onClose,
  onSaved,
}: {
  setting: Setting;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const form = useZodForm(EditForm, { defaultValues: { value: show(setting.value), reason: '' } });
  const submit = form.handleSubmit(async (values) => {
    let value: unknown;
    try {
      value = JSON.parse(values.value);
    } catch {
      form.setError('value', { type: 'parse', message: 'القيمة ليست JSON صالحًا.' });
      return;
    }
    try {
      await apiRequest(`/api/settings/${encodeURIComponent(setting.key)}`, {
        method: 'PATCH',
        body: { value, reason: values.reason },
      });
      await onSaved();
      onClose();
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            تعديل{' '}
            <bdi dir="ltr" className="[overflow-wrap:anywhere]">
              {setting.key}
            </bdi>
          </DialogTitle>
          <DialogDescription>
            {setting.description} — الافتراضي:{' '}
            <bdi dir="ltr" className="[overflow-wrap:anywhere]">
              {formatJsonForReading(setting.defaultValue)}
            </bdi>
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            <FormField
              control={form.control}
              name="value"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>القيمة (JSON)</FormLabel>
                  <FormControl>
                    <Input {...field} dir="ltr" className="font-mono" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>السبب</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                حفظ
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
