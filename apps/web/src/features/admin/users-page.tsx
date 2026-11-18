'use client';

// Users administration (A1, §4.2–§4.4, §8.2). Admin invites, disables/enables, manages REGULAR
// roles, requests SENSITIVE roles (approved by Senior Management) and issues the ND-21 access
// link. The server enforces every rule; the buttons only reflect them.
import {
  AdminRequestDto,
  InviteUserRequest,
  Page,
  REGULAR_ROLES,
  type Role,
  SENSITIVE_ROLES,
  UserSummary,
} from '@naqsh/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { ROLE_LABELS } from '@/lib/i18n/labels';
import { useSession } from '@/lib/query/use-session';

import { adminKeys } from './keys';

type User = z.output<typeof UserSummary>;
const UserPage = Page(UserSummary);
const InvitationLink = z.strictObject({ link: z.string(), expiresAt: z.string() });

const STATUS_LABELS: Record<
  User['status'],
  { label: string; variant: 'success' | 'warning' | 'danger' }
> = {
  ACTIVE: { label: 'نشط', variant: 'success' },
  INVITED: { label: 'مدعو', variant: 'warning' },
  DISABLED: { label: 'موقوف', variant: 'danger' },
};

export function UsersPage() {
  const queryClient = useQueryClient();
  const me = useSession().data?.user.id;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const disable = useDialogTarget<User>();
  const grant = useDialogTarget<User>();
  const revoke = useDialogTarget<User>();
  const [link, setLink] = useState<{ user: User; link: string; expiresAt: string } | null>(null);

  const params = { page, pageSize: 20, ...(search.trim() === '' ? {} : { q: search.trim() }) };
  const users = useQuery({
    queryKey: adminKeys.list({ kind: 'users', ...params }),
    queryFn: ({ signal }) => apiRequest('/api/users', { query: params, schema: UserPage, signal }),
    placeholderData: keepPreviousData,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.all });
  const act = useMutation({
    mutationFn: (input: { path: string; method?: 'POST' | 'DELETE'; body?: unknown }) =>
      apiRequest(input.path, { method: input.method ?? 'POST', body: input.body }),
    onSuccess: async () => {
      await refresh();
    },
    onError: (error) => {
      setNotice(formErrorsFrom(error).form);
    },
  });
  const run = (
    path: string,
    success: string,
    options: { method?: 'POST' | 'DELETE'; body?: unknown } = {},
  ) => {
    setNotice(null);
    act.mutate(
      { path, ...options },
      {
        onSuccess: () => {
          setNotice(success);
        },
      },
    );
  };

  const columns: DataTableColumn<User>[] = [
    { id: 'name', header: 'الاسم', cell: (user) => user.fullName },
    {
      id: 'email',
      header: 'البريد',
      cell: (user) => (
        <bdi dir="ltr" className="text-sm">
          {user.email}
        </bdi>
      ),
    },
    {
      id: 'status',
      header: 'الحالة',
      cell: (user) => (
        <Badge variant={STATUS_LABELS[user.status].variant}>
          {STATUS_LABELS[user.status].label}
        </Badge>
      ),
    },
    {
      id: 'roles',
      header: 'الأدوار',
      cell: (user) => (
        <span className="flex flex-wrap gap-1">
          {user.roles.map((role) => (
            <Badge key={role} variant="outline">
              {ROLE_LABELS[role]}
            </Badge>
          ))}
        </span>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (user) =>
        user.id === me ? (
          <span className="text-xs text-muted-foreground">حسابك</span>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" data-testid={`user-actions-${user.email}`}>
                إجراءات
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>الأدوار العادية</DropdownMenuLabel>
              {REGULAR_ROLES.map((role) =>
                user.roles.includes(role) ? (
                  <DropdownMenuItem
                    key={role}
                    onSelect={() => {
                      run(
                        `/api/users/${user.id}/roles/${role}`,
                        `أُزيل دور ${ROLE_LABELS[role]}.`,
                        { method: 'DELETE' },
                      );
                    }}
                  >
                    إزالة دور {ROLE_LABELS[role]}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    key={role}
                    disabled={user.status === 'DISABLED'}
                    onSelect={() => {
                      run(`/api/users/${user.id}/roles`, `مُنح دور ${ROLE_LABELS[role]}.`, {
                        body: { role },
                      });
                    }}
                  >
                    منح دور {ROLE_LABELS[role]}
                  </DropdownMenuItem>
                ),
              )}
              <DropdownMenuItem
                disabled={user.status === 'DISABLED'}
                onSelect={() => {
                  grant.open(user);
                }}
              >
                طلب دور حساس…
              </DropdownMenuItem>
              {user.roles.some((role) => (SENSITIVE_ROLES as readonly Role[]).includes(role)) ? (
                <DropdownMenuItem
                  onSelect={() => {
                    revoke.open(user);
                  }}
                >
                  طلب سحب دور حساس…
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={user.status === 'DISABLED'}
                onSelect={() => {
                  setNotice(null);
                  apiRequest(`/api/users/${user.id}/invitation-link`, {
                    method: 'POST',
                    schema: InvitationLink,
                  })
                    .then((result) => {
                      setLink({ user, ...result });
                      return refresh();
                    })
                    .catch((error: unknown) => {
                      setNotice(formErrorsFrom(error).form);
                    });
                }}
              >
                إصدار رابط دخول جديد
              </DropdownMenuItem>
              {user.status === 'DISABLED' ? (
                <DropdownMenuItem
                  onSelect={() => {
                    run(`/api/users/${user.id}/enable`, 'أُعيد تفعيل الحساب.');
                  }}
                >
                  إعادة التفعيل
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    disable.open(user);
                  }}
                >
                  إيقاف الحساب…
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ),
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">المستخدمون</h1>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Input
            placeholder="بحث بالاسم أو البريد"
            value={search}
            className="w-full sm:w-64"
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <Button
            onClick={() => {
              setInviteOpen(true);
            }}
          >
            دعوة مستخدم
          </Button>
        </div>
      </div>
      {notice !== null ? (
        <Alert data-testid="users-notice">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        caption="المستخدمون"
        columns={columns}
        rows={users.data?.items}
        getRowId={(user) => user.id}
        isLoading={users.isPending}
        error={users.error}
        emptyMessage="لا يوجد مستخدمون مطابقون."
        {...(users.data
          ? {
              pagination: {
                page: users.data.page,
                pageSize: users.data.pageSize,
                total: users.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onInvited={(user) => {
          setNotice(
            `أُرسلت الدعوة إلى ${user.email}. إن لم يكن البريد مفعّلًا فأصدر رابط دخول من قائمة الإجراءات.`,
          );
          void refresh();
        }}
      />
      <ReasonDialog
        {...disable.props}
        title={`إيقاف حساب ${disable.target?.fullName ?? ''}`}
        description="يفقد المستخدم الوصول فورًا وتُنهى كل جلساته."
        confirmLabel="إيقاف"
        destructive
        onConfirm={async (reason) => {
          if (disable.target === null) return;
          await apiRequest(`/api/users/${disable.target.id}/disable`, {
            method: 'POST',
            body: { reason },
          });
          setNotice('أُوقف الحساب.');
          await refresh();
        }}
      />
      <SensitiveRoleDialog
        user={grant.target}
        {...grant.props}
        onFiled={() => {
          setNotice('أُرسل الطلب إلى الإدارة العليا للاعتماد. لا يُفعّل الدور قبل الاعتماد.');
          void refresh();
        }}
      />
      <SensitiveRoleDialog
        mode="revoke"
        user={revoke.target}
        {...revoke.props}
        onFiled={() => {
          setNotice('أُرسل طلب السحب إلى الإدارة العليا. لا يُسحب الدور قبل الاعتماد (OD-5).');
          void refresh();
        }}
      />
      <Dialog
        open={link !== null}
        onOpenChange={(next) => {
          if (!next) setLink(null);
        }}
      >
        <DialogContent data-testid="access-link-dialog">
          <DialogHeader>
            <DialogTitle>رابط دخول لـ {link?.user.fullName}</DialogTitle>
            <DialogDescription>
              سلّم الرابط للمستخدم خارج النظام. يعمل مرة واحدة، وينتهي بعد مدة محدودة، وأُنهيت كل
              جلساته. سيعيّن كلمة مرور جديدة ويعدّ تطبيق المصادقة من جديد.
            </DialogDescription>
          </DialogHeader>
          <p
            dir="ltr"
            className="select-all break-all rounded-md border bg-muted p-3 font-mono text-xs"
          >
            {link?.link}
          </p>
          <DialogFooter>
            <Button
              onClick={() => {
                if (link !== null) void navigator.clipboard.writeText(link.link);
              }}
            >
              نسخ الرابط
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const InviteForm = z.strictObject({
  email: z.email('أدخل بريدًا إلكترونيًا صحيحًا.'),
  fullName: z.string().trim().min(1, 'الاسم مطلوب.').max(200),
  requester: z.boolean(),
  projectManager: z.boolean(),
});

function InviteDialog({
  open,
  onOpenChange,
  onInvited,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: (user: User) => void;
}) {
  const form = useZodForm(InviteForm, {
    defaultValues: { email: '', fullName: '', requester: true, projectManager: false },
  });
  const submit = form.handleSubmit(async (values) => {
    const roles: Role[] = [];
    if (values.requester) roles.push('REQUESTER');
    if (values.projectManager) roles.push('PROJECT_MANAGER');
    try {
      const user = await apiRequest('/api/users/invitations', {
        method: 'POST',
        body: InviteUserRequest.parse({ email: values.email, fullName: values.fullName, roles }),
        schema: UserSummary,
      });
      form.reset();
      onOpenChange(false);
      onInvited(user);
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="invite-dialog">
        <DialogHeader>
          <DialogTitle>دعوة مستخدم</DialogTitle>
          <DialogDescription>
            الأدوار العادية فقط. الأدوار الحساسة تُطلب لاحقًا وتعتمدها الإدارة العليا.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            <FormField
              control={form.control}
              name="fullName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الاسم الكامل</FormLabel>
                  <FormControl>
                    <Input {...field} />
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
                    <Input {...field} type="email" dir="ltr" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {(['requester', 'projectManager'] as const).map((name) => (
              <FormField
                key={name}
                control={form.control}
                name={name}
                render={({ field }) => (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={field.value}
                      onChange={(event) => {
                        field.onChange(event.target.checked);
                      }}
                    />
                    {ROLE_LABELS[name === 'requester' ? 'REQUESTER' : 'PROJECT_MANAGER']}
                  </label>
                )}
              />
            ))}
            <DialogFooter>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                إرسال الدعوة
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

const SensitiveForm = z.strictObject({
  role: z.enum(SENSITIVE_ROLES, { error: 'اختر الدور.' }),
  reason: z.string().trim().min(1, 'السبب مطلوب.').max(1000),
});

function SensitiveRoleDialog({
  mode = 'grant',
  user,
  open,
  onOpenChange,
  onFiled,
}: {
  /** OD-5: revocation follows the same maker-checker path as granting. */
  mode?: 'grant' | 'revoke';
  user: User | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFiled: () => void;
}) {
  const form = useZodForm(SensitiveForm, { defaultValues: { reason: '' } });
  const submit = form.handleSubmit(async (values) => {
    if (user === null) return;
    try {
      await apiRequest('/api/admin-requests', {
        method: 'POST',
        body: {
          type: mode === 'revoke' ? 'ROLE_REVOCATION' : 'ROLE_GRANT',
          beneficiaryUserId: user.id,
          role: values.role,
          reason: values.reason,
        },
        schema: AdminRequestDto,
      });
      form.reset();
      onOpenChange(false);
      onFiled();
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="sensitive-role-dialog">
        <DialogHeader>
          <DialogTitle>
            {mode === 'revoke' ? 'طلب سحب دور حساس من' : 'طلب دور حساس لـ'} {user?.fullName}
          </DialogTitle>
          <DialogDescription>
            يُرسل الطلب إلى الإدارة العليا. يعتمده عضو ليس مقدم الطلب ولا المستفيد، ولا يُفعّل الدور
            قبل ذلك.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
            <FormRootError />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الدور</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="اختر الدور" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {SENSITIVE_ROLES.filter((role) =>
                        mode === 'revoke'
                          ? user?.roles.includes(role)
                          : !user?.roles.includes(role),
                      ).map((role) => (
                        <SelectItem key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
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
                إرسال الطلب
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
