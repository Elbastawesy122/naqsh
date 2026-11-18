'use client';

// Projects (A2, §9.2): list within the user's scope; Admin creates, renames, archives and manages
// members; Senior Management assigns the primary and backup PM (step-up); reactivation goes through
// an admin request. Never deleted.
import { CreateProjectRequest, LookupResponse, Page, ProjectDto, Uuid } from '@naqsh/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { ReasonDialog } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import {
  Dialog,
  DialogContent,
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
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api';
import { applyApiError, formErrorsFrom } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

type Project = z.output<typeof ProjectDto>;
const projectKeys = createQueryKeys('projects');
const ProjectPage = Page(ProjectDto);
const ProjectDetailSchema = ProjectDto.extend({
  members: z.array(z.strictObject({ userId: Uuid, fullName: z.string() })),
});

const STATUS = {
  ACTIVE: { label: 'نشط', variant: 'success' },
  ARCHIVED: { label: 'مؤرشف', variant: 'neutral' },
} as const;

export function ProjectsPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const params = { page, pageSize: 20, ...(search.trim() === '' ? {} : { q: search.trim() }) };
  const projects = useQuery({
    queryKey: projectKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/projects', { query: params, schema: ProjectPage, signal }),
    placeholderData: keepPreviousData,
  });

  const columns: DataTableColumn<Project>[] = [
    { id: 'code', header: 'الرمز', cell: (p) => <bdi dir="ltr">{p.code}</bdi> },
    {
      id: 'name',
      header: 'المشروع',
      cell: (p) => (
        <Link href={`/projects/${p.id}`} className="font-medium text-primary hover:underline">
          {p.name}
        </Link>
      ),
    },
    {
      id: 'status',
      header: 'الحالة',
      cell: (p) => <Badge variant={STATUS[p.status].variant}>{STATUS[p.status].label}</Badge>,
    },
    {
      id: 'created',
      header: 'أُنشئ',
      cell: (p) => <DateTime value={p.createdAt} dateStyle="date" />,
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">المشاريع</h1>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Input
            placeholder="بحث بالاسم أو الرمز"
            className="w-full sm:w-56"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          {can('projects.manage') ? (
            <Button
              onClick={() => {
                setCreating(true);
              }}
            >
              مشروع جديد
            </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        caption="المشاريع"
        columns={columns}
        rows={projects.data?.items}
        getRowId={(p) => p.id}
        isLoading={projects.isPending}
        error={projects.error}
        emptyMessage="لا توجد مشاريع ضمن نطاقك."
        {...(projects.data
          ? {
              pagination: {
                page: projects.data.page,
                pageSize: projects.data.pageSize,
                total: projects.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />
      {creating ? (
        <CreateProjectDialog
          onClose={() => {
            setCreating(false);
          }}
          onCreated={() => queryClient.invalidateQueries({ queryKey: projectKeys.all })}
        />
      ) : null}
    </div>
  );
}

const CreateForm = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,31}$/, 'حروف إنجليزية كبيرة وأرقام وشرطة (2 إلى 32).'),
  name: z.string().trim().min(1, 'الاسم مطلوب.').max(200),
});

function CreateProjectDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => Promise<unknown>;
}) {
  const form = useZodForm(CreateForm, { defaultValues: { code: '', name: '' } });
  const submit = form.handleSubmit(async (values) => {
    try {
      await apiRequest('/api/projects', {
        method: 'POST',
        body: CreateProjectRequest.parse(values),
        schema: ProjectDto,
      });
      await onCreated();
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
          <DialogTitle>مشروع جديد</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            <FormField
              control={form.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الرمز</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      dir="ltr"
                      onChange={(event) => {
                        field.onChange(event.target.value.toUpperCase());
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الاسم</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                إنشاء
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------

export function ProjectDetail({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [notice, setNotice] = useState<string | null>(null);
  const [reactivate, setReactivate] = useState(false);
  const project = useQuery({
    queryKey: projectKeys.detail(projectId),
    queryFn: ({ signal }) =>
      apiRequest(`/api/projects/${projectId}`, { schema: ProjectDetailSchema, signal }),
  });
  const managers = useQuery({
    queryKey: projectKeys.list({ kind: 'pm-lookup' }),
    queryFn: ({ signal }) =>
      apiRequest('/api/lookups/project-managers', { schema: LookupResponse, signal }),
    enabled: can('projects.assign_managers'),
  });
  const users = useQuery({
    queryKey: projectKeys.list({ kind: 'user-lookup' }),
    queryFn: ({ signal }) => apiRequest('/api/lookups/users', { schema: LookupResponse, signal }),
    enabled: can('projects.manage') && can('users.manage'),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: projectKeys.all });
  const run = (promise: Promise<unknown>, success: string) => {
    setNotice(null);
    promise
      .then(async () => {
        setNotice(success);
        await refresh();
      })
      .catch((error: unknown) => {
        setNotice(formErrorsFrom(error).form);
      });
  };

  const [primary, setPrimary] = useState<string>('');
  const [backup, setBackup] = useState<string>('');
  const [member, setMember] = useState<string>('');

  if (project.isPending) return <Skeleton className="h-48 w-full" />;
  if (project.error)
    return <p className="text-destructive">{formErrorsFrom(project.error).form}</p>;
  const data = project.data;
  const nameOf = (id: string | null) =>
    id === null
      ? '—'
      : (managers.data?.items.find((item) => item.id === id)?.label ??
        data.members.find((m) => m.userId === id)?.fullName ??
        'مدير مُعيَّن');

  return (
    <div className="grid gap-4">
      <Link href="/projects" className="text-sm text-primary hover:underline">
        ← المشاريع
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-2xl font-bold">
          {data.name}
          <bdi dir="ltr" className="text-base text-muted-foreground">
            {data.code}
          </bdi>
          <Badge variant={STATUS[data.status].variant}>{STATUS[data.status].label}</Badge>
        </h1>
        {can('projects.manage') ? (
          data.status === 'ACTIVE' ? (
            <Button
              variant="outline"
              onClick={() => {
                run(
                  apiRequest(`/api/projects/${projectId}/archive`, { method: 'POST' }),
                  'أُرشف المشروع.',
                );
              }}
            >
              أرشفة
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setReactivate(true);
              }}
            >
              طلب إعادة التفعيل
            </Button>
          )
        ) : null}
      </div>
      {notice !== null ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>مديرو المشروع</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p>الأساسي: {nameOf(data.primaryPmId)}</p>
            <p>البديل (يعتمد بتفويض ساري فقط): {nameOf(data.backupPmId)}</p>
            {can('projects.assign_managers') && data.status === 'ACTIVE' ? (
              <div className="grid gap-2 border-t pt-3">
                <PmSelect
                  label="الأساسي"
                  value={primary}
                  onChange={setPrimary}
                  items={managers.data?.items ?? []}
                />
                <PmSelect
                  label="البديل"
                  value={backup}
                  onChange={setBackup}
                  items={managers.data?.items ?? []}
                />
                <Button
                  disabled={primary === '' || backup === ''}
                  onClick={() => {
                    run(
                      apiRequest(`/api/projects/${projectId}/managers`, {
                        method: 'PUT',
                        body: { primaryPmId: primary, backupPmId: backup },
                      }),
                      'عُيّن المديران.',
                    );
                  }}
                >
                  تعيين المديرين
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>الأعضاء ({data.members.length})</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <ul className="grid gap-1">
              {data.members.map((m) => (
                <li key={m.userId} className="flex items-center justify-between">
                  {m.fullName}
                  {can('projects.manage') ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        run(
                          apiRequest(`/api/projects/${projectId}/members/${m.userId}`, {
                            method: 'DELETE',
                          }),
                          'أُزيل العضو.',
                        );
                      }}
                    >
                      إزالة
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {can('projects.manage') && data.status === 'ACTIVE' && users.data ? (
              <div className="flex gap-2 border-t pt-3">
                <Select value={member} onValueChange={setMember}>
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="اختر مستخدمًا" />
                  </SelectTrigger>
                  <SelectContent>
                    {users.data.items
                      .filter((item) => !data.members.some((m) => m.userId === item.id))
                      .map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <Button
                  disabled={member === ''}
                  onClick={() => {
                    run(
                      apiRequest(`/api/projects/${projectId}/members`, {
                        method: 'POST',
                        body: { userId: member },
                      }),
                      'أُضيف العضو.',
                    );
                    setMember('');
                  }}
                >
                  إضافة
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
      <ReasonDialog
        open={reactivate}
        onOpenChange={setReactivate}
        title="طلب إعادة تفعيل المشروع"
        description="يُرسل الطلب إلى الإدارة العليا للاعتماد."
        confirmLabel="إرسال الطلب"
        onConfirm={async (reason) => {
          await apiRequest('/api/admin-requests', {
            method: 'POST',
            body: { type: 'PROJECT_REACTIVATION', projectId, reason },
          });
          setNotice('أُرسل طلب إعادة التفعيل إلى الإدارة العليا.');
        }}
      />
    </div>
  );
}

function PmSelect({
  label,
  value,
  onChange,
  items,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  items: readonly { id: string; label: string }[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={`المدير ${label}`}>
        <SelectValue placeholder={`اختر المدير ${label}`} />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
