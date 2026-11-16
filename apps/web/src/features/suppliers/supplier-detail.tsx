'use client';

import { SupplierDto } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTime } from '@/components/ui/date-time';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';

import { SUPPLIER_STATUS, SupplierActions, SupplierForm, supplierKeys } from './suppliers-page';

export function SupplierDetail({ supplierId }: { supplierId: string }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const supplier = useQuery({
    queryKey: supplierKeys.detail(supplierId),
    queryFn: ({ signal }) =>
      apiRequest(`/api/suppliers/${supplierId}`, { schema: SupplierDto, signal }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: supplierKeys.all });

  if (supplier.isPending) return <Skeleton className="h-48 w-full" />;
  if (supplier.error)
    return <p className="text-destructive">{formErrorsFrom(supplier.error).form}</p>;
  const data = supplier.data;
  const rows: [string, React.ReactNode][] = [
    [
      'السجل التجاري',
      <bdi key="cr" dir="ltr">
        {data.crNumber ?? '—'}
      </bdi>,
    ],
    [
      'الرقم الضريبي',
      <bdi key="vat" dir="ltr">
        {data.vatNumber ?? '—'}
      </bdi>,
    ],
    ['جهة التواصل', data.contact?.person ?? '—'],
    [
      'الهاتف',
      <bdi key="phone" dir="ltr">
        {data.contact?.phone ?? '—'}
      </bdi>,
    ],
    [
      'البريد',
      <bdi key="email" dir="ltr">
        {data.contact?.email ?? '—'}
      </bdi>,
    ],
    ['تاريخ الاعتماد', <DateTime key="approved" value={data.approvedAt} />],
    ['سبب الحالة', data.statusReason ?? '—'],
  ];
  return (
    <div className="grid gap-4">
      <Link href="/suppliers" className="text-sm text-primary hover:underline">
        ← الموردون
      </Link>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-3">
            <h1 className="text-xl font-bold">{data.name}</h1>
            <Badge variant={SUPPLIER_STATUS[data.status].variant}>
              {SUPPLIER_STATUS[data.status].label}
            </Badge>
          </CardTitle>
          <SupplierActions
            supplier={data}
            onChanged={refresh}
            onEdit={() => {
              setEditing(true);
            }}
          />
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-2">
            {rows.map(([label, value]) => (
              <div key={label} className="grid gap-1">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {editing ? (
        <SupplierForm
          supplier={data}
          onClose={() => {
            setEditing(false);
          }}
          onSaved={refresh}
        />
      ) : null}
    </div>
  );
}
