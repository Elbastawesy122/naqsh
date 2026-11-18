'use client';

// Department reference list (A2, §9.2, EX-05): Admin adds, renames and deactivates. Never deleted.
import { DepartmentDto } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { Input } from '@/components/ui/input';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';

import { adminKeys } from './keys';

type Department = z.output<typeof DepartmentDto>;
const DepartmentList = z.strictObject({ items: z.array(DepartmentDto) });

export function DepartmentsPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const departments = useQuery({
    queryKey: adminKeys.list({ kind: 'departments' }),
    queryFn: ({ signal }) => apiRequest('/api/departments', { schema: DepartmentList, signal }),
  });
  const run = (promise: Promise<unknown>) => {
    setNotice(null);
    promise
      .then(() => queryClient.invalidateQueries({ queryKey: adminKeys.all }))
      .catch((error: unknown) => {
        setNotice(formErrorsFrom(error).form);
      });
  };

  const columns: DataTableColumn<Department>[] = [
    { id: 'name', header: 'القسم', cell: (d) => d.name },
    {
      id: 'active',
      header: 'الحالة',
      cell: (d) => (
        <Badge variant={d.isActive ? 'success' : 'neutral'}>{d.isActive ? 'نشط' : 'غير نشط'}</Badge>
      ),
    },
    {
      id: 'toggle',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (d) => (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            run(
              apiRequest(`/api/departments/${d.id}`, {
                method: 'PATCH',
                body: { isActive: !d.isActive },
              }),
            );
          }}
        >
          {d.isActive ? 'إيقاف' : 'تفعيل'}
        </Button>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">الأقسام</h1>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() === '') return;
          run(apiRequest('/api/departments', { method: 'POST', body: { name: name.trim() } }));
          setName('');
        }}
      >
        <Input
          placeholder="اسم القسم"
          className="w-full sm:w-64"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <Button type="submit">إضافة</Button>
      </form>
      {notice !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        caption="الأقسام"
        columns={columns}
        rows={departments.data?.items}
        getRowId={(d) => d.id}
        isLoading={departments.isPending}
        error={departments.error}
        emptyMessage="لا توجد أقسام بعد."
      />
    </div>
  );
}
