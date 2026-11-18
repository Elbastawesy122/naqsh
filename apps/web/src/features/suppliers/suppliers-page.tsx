'use client';

// Suppliers (A2, §9.1): Admin enters and edits; the Finance Manager approves or rejects (step-up,
// never the person who entered it); the Finance Manager or Senior Management suspends and
// reactivates with a reason. No deletion exists.
import { CreateSupplierRequest, Page, SupplierDto } from '@naqsh/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiRequest } from '@/lib/api';
import { applyApiError, formErrorsFrom } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

export type Supplier = z.output<typeof SupplierDto>;
type SupplierStatus = Supplier['status'];
export const supplierKeys = createQueryKeys('suppliers');
const SupplierPage = Page(SupplierDto);

export const SUPPLIER_STATUS: Record<
  SupplierStatus,
  { label: string; variant: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  PENDING_APPROVAL: { label: 'بانتظار الاعتماد', variant: 'warning' },
  ACTIVE: { label: 'معتمد', variant: 'success' },
  SUSPENDED: { label: 'موقوف', variant: 'danger' },
  REJECTED: { label: 'مرفوض', variant: 'neutral' },
};

type Action = 'approve' | 'reject' | 'suspend' | 'reactivate';
const ACTIONS: Record<Action, { label: string; needsReason: boolean; destructive: boolean }> = {
  approve: { label: 'اعتماد', needsReason: false, destructive: false },
  reject: { label: 'رفض', needsReason: true, destructive: true },
  suspend: { label: 'إيقاف', needsReason: true, destructive: true },
  reactivate: { label: 'إعادة تفعيل', needsReason: true, destructive: false },
};

/** Action buttons for one supplier, filtered by status and the user's permissions. */
export function SupplierActions({
  supplier,
  onChanged,
  onEdit,
}: {
  supplier: Supplier;
  onChanged: () => Promise<unknown>;
  onEdit?: () => void;
}) {
  const { can } = usePermissions();
  const dialog = useDialogTarget<Action>();
  const [error, setError] = useState<string | null>(null);
  const available: Action[] = [];
  if (supplier.status === 'PENDING_APPROVAL' && can('suppliers.approve'))
    available.push('approve', 'reject');
  if (supplier.status === 'ACTIVE' && can('suppliers.suspend')) available.push('suspend');
  if (supplier.status === 'SUSPENDED' && can('suppliers.suspend')) available.push('reactivate');

  const send = async (action: Action, reason?: string) => {
    await apiRequest(`/api/suppliers/${supplier.id}/${action}`, {
      method: 'POST',
      ...(reason === undefined ? {} : { body: { reason } }),
    });
    await onChanged();
  };

  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {error !== null ? <span className="text-xs text-destructive">{error}</span> : null}
      {onEdit !== undefined && can('suppliers.manage') && supplier.status !== 'REJECTED' ? (
        <Button size="sm" variant="outline" onClick={onEdit}>
          تعديل
        </Button>
      ) : null}
      {available.map((action) => (
        <Button
          key={action}
          size="sm"
          variant={ACTIONS[action].destructive ? 'outline' : 'default'}
          data-testid={`supplier-${action}`}
          onClick={() => {
            setError(null);
            if (ACTIONS[action].needsReason) {
              dialog.open(action);
            } else {
              send(action).catch((caught: unknown) => {
                setError(formErrorsFrom(caught).form);
              });
            }
          }}
        >
          {ACTIONS[action].label}
        </Button>
      ))}
      <ReasonDialog
        {...dialog.props}
        title={`${dialog.target ? ACTIONS[dialog.target].label : ''}: ${supplier.name}`}
        confirmLabel={dialog.target ? ACTIONS[dialog.target].label : ''}
        destructive={dialog.target ? ACTIONS[dialog.target].destructive : false}
        onConfirm={async (reason) => {
          if (dialog.target !== null) await send(dialog.target, reason);
        }}
      />
    </span>
  );
}

export function SuppliersPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [status, setStatus] = useState<'ALL' | SupplierStatus>('ALL');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);

  const params = {
    page,
    pageSize: 20,
    ...(status === 'ALL' ? {} : { status }),
    ...(search.trim() === '' ? {} : { q: search.trim() }),
  };
  const suppliers = useQuery({
    queryKey: supplierKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/suppliers', { query: params, schema: SupplierPage, signal }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: supplierKeys.all });

  const columns: DataTableColumn<Supplier>[] = [
    {
      id: 'name',
      header: 'المورد',
      cell: (supplier) => (
        <Link
          href={`/suppliers/${supplier.id}`}
          className="font-medium text-primary hover:underline"
        >
          {supplier.name}
        </Link>
      ),
    },
    {
      id: 'cr',
      header: 'السجل التجاري',
      cell: (supplier) => <bdi dir="ltr">{supplier.crNumber ?? '—'}</bdi>,
    },
    {
      id: 'vat',
      header: 'الرقم الضريبي',
      cell: (supplier) => <bdi dir="ltr">{supplier.vatNumber ?? '—'}</bdi>,
    },
    {
      id: 'status',
      header: 'الحالة',
      cell: (supplier) => (
        <Badge variant={SUPPLIER_STATUS[supplier.status].variant}>
          {SUPPLIER_STATUS[supplier.status].label}
        </Badge>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (supplier) => (
        <SupplierActions
          supplier={supplier}
          onChanged={refresh}
          onEdit={() => {
            setEditing(supplier);
          }}
        />
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">الموردون</h1>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Input
            placeholder="بحث بالاسم أو الرقم"
            className="w-full sm:w-56"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value as typeof status);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">كل الحالات</SelectItem>
              {(Object.keys(SUPPLIER_STATUS) as SupplierStatus[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {SUPPLIER_STATUS[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {can('suppliers.manage') ? (
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              إدخال مورد
            </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        caption="الموردون"
        columns={columns}
        rows={suppliers.data?.items}
        getRowId={(supplier) => supplier.id}
        isLoading={suppliers.isPending}
        error={suppliers.error}
        emptyMessage="لا يوجد موردون مطابقون."
        {...(suppliers.data
          ? {
              pagination: {
                page: suppliers.data.page,
                pageSize: suppliers.data.pageSize,
                total: suppliers.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />
      {editing !== null ? (
        <SupplierForm
          supplier={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={refresh}
        />
      ) : null}
    </div>
  );
}

const SupplierFormSchema = z.strictObject({
  name: z.string().trim().min(1, 'الاسم مطلوب.').max(300),
  crNumber: z.string().trim().max(50),
  vatNumber: z.string().trim().max(50),
  person: z.string().trim().max(200),
  phone: z.string().trim().max(50),
  email: z.union([z.literal(''), z.email('بريد غير صحيح.')]),
});

export function SupplierForm({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: Supplier | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const form = useZodForm(SupplierFormSchema, {
    defaultValues: {
      name: supplier?.name ?? '',
      crNumber: supplier?.crNumber ?? '',
      vatNumber: supplier?.vatNumber ?? '',
      person: supplier?.contact?.person ?? '',
      phone: supplier?.contact?.phone ?? '',
      email: supplier?.contact?.email ?? '',
    },
  });
  const submit = form.handleSubmit(async (values) => {
    const contact = {
      ...(values.person ? { person: values.person } : {}),
      ...(values.phone ? { phone: values.phone } : {}),
      ...(values.email ? { email: values.email } : {}),
    };
    const payload = CreateSupplierRequest.parse({
      name: values.name,
      ...(values.crNumber ? { crNumber: values.crNumber } : {}),
      ...(values.vatNumber ? { vatNumber: values.vatNumber } : {}),
      ...(Object.keys(contact).length > 0 ? { contact } : {}),
    });
    try {
      const saved = await apiRequest(
        supplier ? `/api/suppliers/${supplier.id}` : '/api/suppliers',
        {
          method: supplier ? 'PATCH' : 'POST',
          body: payload,
          schema: SupplierDto,
        },
      );
      await onSaved();
      if (
        supplier &&
        supplier.status !== 'PENDING_APPROVAL' &&
        saved.status === 'PENDING_APPROVAL'
      ) {
        setNotice('تغيّر السجل التجاري أو الرقم الضريبي، فأُعيد المورد لاعتماد المدير المالي.');
        return;
      }
      onClose();
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });
  const text = (
    name: 'name' | 'crNumber' | 'vatNumber' | 'person' | 'phone' | 'email',
    label: string,
    ltr = false,
  ) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input {...field} {...(ltr ? { dir: 'ltr' } : {})} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent data-testid="supplier-form">
        <DialogHeader>
          <DialogTitle>{supplier ? `تعديل ${supplier.name}` : 'إدخال مورد'}</DialogTitle>
          <DialogDescription>
            يُرسل المورد الجديد لاعتماد المدير المالي، ولا يظهر في الطلبات قبل اعتماده.
          </DialogDescription>
        </DialogHeader>
        {notice !== null ? (
          <Alert>
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        ) : null}
        <Form {...form}>
          <form noValidate className="grid gap-3" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            {text('name', 'الاسم')}
            <div className="grid gap-3 sm:grid-cols-2">
              {text('crNumber', 'السجل التجاري', true)}
              {text('vatNumber', 'الرقم الضريبي', true)}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {text('person', 'جهة التواصل')}
              {text('phone', 'الهاتف', true)}
              {text('email', 'البريد', true)}
            </div>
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
