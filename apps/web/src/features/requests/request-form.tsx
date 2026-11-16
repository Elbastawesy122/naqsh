'use client';

// Draft form (B1, §6.2): create or edit a purchase request in DRAFT or REJECTED.
// The project and department are fixed after creation (D-08, D-09); the supplier picker offers
// ACTIVE suppliers only (D-02, scenario 15). Totals shown here are a preview: the server computes
// and stores every amount. Submission for approval belongs to C1.
import {
  CreateDraftRequest,
  DepartmentDto,
  LookupResponse,
  PurchaseRequestDto,
  UpdateDraftRequest,
} from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useFieldArray } from 'react-hook-form';
import { z } from 'zod';

import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormRootError,
} from '@/components/ui/form';
import { Input, Textarea } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiRequest } from '@/lib/api';
import { applyApiError } from '@/lib/forms/server-errors';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { PRIORITY_LABELS, QUOTE_EXCEPTION_LABELS } from '@/lib/i18n/labels';

import {
  type PurchaseRequest,
  previewLineTotal,
  previewTotal,
  requestKeys,
} from './request-shared';

const DepartmentList = z.strictObject({ items: z.array(DepartmentDto) });

const ItemForm = z.strictObject({
  description: z.string().trim().min(1, 'الوصف مطلوب.').max(1000),
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,11}(\.\d{1,3})?$/, 'كمية غير صحيحة (حتى ثلاث خانات عشرية).'),
  unit: z.string().trim().min(1, 'الوحدة مطلوبة.').max(50),
  unitPrice: z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,2})?$/, 'سعر غير صحيح (حتى خانتين عشريتين).'),
});

const RequestFormSchema = z
  .strictObject({
    projectId: z.string().min(1, 'اختر المشروع.'),
    departmentId: z.string().min(1, 'اختر القسم.'),
    supplierId: z.string().min(1, 'اختر المورد.'),
    title: z.string().trim().min(1, 'العنوان مطلوب.').max(300),
    purpose: z.string().trim().max(4000),
    items: z.array(ItemForm).min(1, 'أضف صنفًا واحدًا على الأقل.').max(200),
    requestedPriority: z.enum(['URGENT', 'NORMAL', 'LOW']),
    urgencyReason: z.string().trim().max(1000),
    budget: z.enum(['UNANSWERED', 'YES', 'NO']),
    budgetReason: z.string().trim().max(1000),
    quoteException: z.enum(['NONE', 'SOLE_SOURCE', 'QUOTES_UNAVAILABLE']),
    quoteExceptionReason: z.string().trim().max(2000),
  })
  .superRefine((value, ctx) => {
    if (value.requestedPriority === 'URGENT' && value.urgencyReason === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['urgencyReason'],
        message: 'الأولوية العاجلة تتطلب سببًا.',
      });
    }
    if (value.budget === 'YES' && value.budgetReason === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['budgetReason'],
        message: 'اذكر سبب تجاوز الميزانية.',
      });
    }
    if (value.quoteException !== 'NONE' && value.quoteExceptionReason === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['quoteExceptionReason'],
        message: 'استثناء العروض يتطلب مبررًا.',
      });
    }
  });
type FormValues = z.input<typeof RequestFormSchema>;

const EMPTY_ITEM = { description: '', quantity: '1', unit: '', unitPrice: '' };

const defaultsFrom = (request: PurchaseRequest | null): FormValues => ({
  projectId: request?.projectId ?? '',
  departmentId: request?.departmentId ?? '',
  supplierId: request?.supplier.id ?? '',
  title: request?.title ?? '',
  purpose: request?.purpose ?? '',
  items: request
    ? request.items.map((item) => ({
        description: item.description,
        quantity: item.quantity.replace(/\.?0+$/, ''),
        unit: item.unit,
        unitPrice: item.unitPrice,
      }))
    : [EMPTY_ITEM],
  requestedPriority: request?.requestedPriority ?? 'NORMAL',
  urgencyReason: request?.urgencyReason ?? '',
  budget:
    request?.budgetExceeded === true
      ? 'YES'
      : request?.budgetExceeded === false
        ? 'NO'
        : 'UNANSWERED',
  budgetReason: request?.budgetReason ?? '',
  quoteException: request?.quoteException ?? 'NONE',
  quoteExceptionReason: request?.quoteExceptionReason ?? '',
});

export function RequestForm({ request }: { request: PurchaseRequest | null }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const editing = request !== null;
  const projects = useQuery({
    queryKey: ['requests', 'lookup', 'projects'],
    queryFn: ({ signal }) =>
      apiRequest('/api/lookups/projects', { schema: LookupResponse, signal }),
  });
  const suppliers = useQuery({
    queryKey: ['requests', 'lookup', 'suppliers'],
    queryFn: ({ signal }) =>
      apiRequest('/api/lookups/suppliers', { schema: LookupResponse, signal }),
  });
  const departments = useQuery({
    queryKey: ['requests', 'lookup', 'departments'],
    queryFn: ({ signal }) => apiRequest('/api/departments', { schema: DepartmentList, signal }),
  });

  const form = useZodForm(RequestFormSchema, { defaultValues: defaultsFrom(request) });
  const items = useFieldArray({ control: form.control, name: 'items' });
  const watched = form.watch();
  const total = previewTotal(watched.items);

  const submit = form.handleSubmit(async (values) => {
    const common = {
      supplierId: values.supplierId,
      title: values.title,
      ...(values.purpose === '' ? {} : { purpose: values.purpose }),
      items: values.items,
      requestedPriority: values.requestedPriority,
      ...(values.requestedPriority === 'URGENT' ? { urgencyReason: values.urgencyReason } : {}),
      ...(values.budget === 'UNANSWERED' ? {} : { budgetExceeded: values.budget === 'YES' }),
      ...(values.budget === 'YES' ? { budgetReason: values.budgetReason } : {}),
      quoteException: values.quoteException,
      ...(values.quoteException === 'NONE'
        ? {}
        : { quoteExceptionReason: values.quoteExceptionReason }),
    };
    try {
      const saved = request
        ? await apiRequest(`/api/requests/${request.requestNo}`, {
            method: 'PATCH',
            body: UpdateDraftRequest.parse({ version: request.version, ...common }),
            schema: PurchaseRequestDto,
          })
        : await apiRequest('/api/requests', {
            method: 'POST',
            body: CreateDraftRequest.parse({
              projectId: values.projectId,
              departmentId: values.departmentId,
              ...common,
            }),
            schema: PurchaseRequestDto,
          });
      await queryClient.invalidateQueries({ queryKey: requestKeys.all });
      router.push(`/requests/${saved.requestNo}`);
    } catch (error) {
      applyApiError(form.setError, error);
    }
  });

  const picker = (
    name: 'projectId' | 'departmentId' | 'supplierId',
    label: string,
    options: readonly { id: string; label: string }[] | undefined,
    disabled = false,
    description?: string,
  ) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <Select value={field.value} onValueChange={field.onChange} disabled={disabled}>
            <FormControl>
              <SelectTrigger data-testid={`request-${name}`}>
                <SelectValue placeholder="اختر" />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {(options ?? []).map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {description ? <FormDescription>{description}</FormDescription> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );

  // While editing, the saved project/department may no longer be in the pickers: keep them shown.
  const projectOptions =
    editing && !projects.data?.items.some((p) => p.id === request.projectId)
      ? [...(projects.data?.items ?? []), { id: request.projectId, label: 'المشروع الحالي' }]
      : projects.data?.items;
  const supplierOptions =
    editing && !suppliers.data?.items.some((s) => s.id === request.supplier.id)
      ? [
          ...(suppliers.data?.items ?? []),
          { id: request.supplier.id, label: `${request.supplier.name} (غير متاح الآن)` },
        ]
      : suppliers.data?.items;

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">
        {editing ? `تعديل الطلب ${request.requestNo}` : 'طلب شراء جديد'}
      </h1>
      <Form {...form}>
        <form noValidate className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <FormRootError />
          <Card>
            <CardHeader>
              <CardTitle>البيانات الأساسية</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-3">
                {picker(
                  'projectId',
                  'المشروع',
                  projectOptions,
                  editing,
                  editing ? 'لا يُنقل الطلب بين المشاريع.' : undefined,
                )}
                {picker(
                  'departmentId',
                  'القسم',
                  departments.data?.items
                    .filter((d) => d.isActive || d.id === request?.departmentId)
                    .map((d) => ({ id: d.id, label: d.name })),
                  editing,
                )}
                {picker(
                  'supplierId',
                  'المورد',
                  supplierOptions,
                  false,
                  'الموردون المعتمدون والنشطون فقط.',
                )}
              </div>
              <FormField
                control={form.control}
                name="title"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>العنوان</FormLabel>
                    <FormControl>
                      <Input {...field} data-testid="request-title" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="purpose"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>الغرض (اختياري)</FormLabel>
                    <FormControl>
                      <Textarea rows={2} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>الأصناف</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {items.fields.map((field, index) => {
                const line = previewLineTotal(
                  watched.items[index]?.quantity ?? '',
                  watched.items[index]?.unitPrice ?? '',
                );
                return (
                  <div
                    key={field.id}
                    className="grid items-start gap-2 rounded-md border p-3 sm:grid-cols-[3fr_1fr_1fr_1fr_auto_auto]"
                    data-testid="request-item"
                  >
                    {(
                      [
                        ['description', 'الوصف', false],
                        ['quantity', 'الكمية', true],
                        ['unit', 'الوحدة', false],
                        ['unitPrice', 'سعر الوحدة', true],
                      ] as const
                    ).map(([key, label, ltr]) => (
                      <FormField
                        key={key}
                        control={form.control}
                        name={`items.${String(index)}.${key}` as `items.${number}.${typeof key}`}
                        render={({ field: input }) => (
                          <FormItem>
                            <FormLabel className="text-xs">{label}</FormLabel>
                            <FormControl>
                              <Input
                                {...input}
                                {...(ltr ? { dir: 'ltr', inputMode: 'decimal' as const } : {})}
                                data-testid={`item-${key}`}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ))}
                    <div className="grid gap-2 text-sm">
                      <span className="text-xs text-muted-foreground">الإجمالي</span>
                      <Amount value={line} />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-end"
                      disabled={items.fields.length === 1}
                      onClick={() => {
                        items.remove(index);
                      }}
                    >
                      حذف
                    </Button>
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    items.append(EMPTY_ITEM);
                  }}
                >
                  إضافة صنف
                </Button>
                <span className="flex items-center gap-2 text-sm">
                  الإجمالي التقديري: <Amount value={total} className="font-semibold" />
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                يحسب الخادم الإجمالي النهائي ويحفظه؛ المبالغ شاملة ضريبة القيمة المضافة.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>الأولوية والميزانية والعروض</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="requestedPriority"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>الأولوية المقترحة</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {(['URGENT', 'NORMAL', 'LOW'] as const).map((value) => (
                            <SelectItem key={value} value={value}>
                              {PRIORITY_LABELS[value]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        للترتيب فقط؛ يحددها مدير المشروع ضمن مرحلته (قاعدة تشغيلية).
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {watched.requestedPriority === 'URGENT' ? (
                  <FormField
                    control={form.control}
                    name="urgencyReason"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>سبب الاستعجال</FormLabel>
                        <FormControl>
                          <Textarea rows={2} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="budget"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>هل يتجاوز الطلب ميزانية المشروع؟</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger data-testid="request-budget">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="UNANSWERED">لم أحدد بعد</SelectItem>
                          <SelectItem value="NO">لا</SelectItem>
                          <SelectItem value="YES">نعم</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription>الإجابة مطلوبة قبل الإرسال للاعتماد.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {watched.budget === 'YES' ? (
                  <FormField
                    control={form.control}
                    name="budgetReason"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>سبب التجاوز</FormLabel>
                        <FormControl>
                          <Textarea rows={2} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="quoteException"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>عروض الأسعار</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="NONE">ثلاثة عروض (القاعدة)</SelectItem>
                          <SelectItem value="SOLE_SOURCE">
                            {QUOTE_EXCEPTION_LABELS.SOLE_SOURCE}
                          </SelectItem>
                          <SelectItem value="QUOTES_UNAVAILABLE">
                            {QUOTE_EXCEPTION_LABELS.QUOTES_UNAVAILABLE}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        تُرفق العروض أو مستند الاستثناء من لوحة المرفقات.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {watched.quoteException !== 'NONE' ? (
                  <FormField
                    control={form.control}
                    name="quoteExceptionReason"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>مبرر الاستثناء</FormLabel>
                        <FormControl>
                          <Textarea rows={2} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}
              </div>
            </CardContent>
          </Card>

          <div className="flex gap-2">
            <Button type="submit" disabled={form.formState.isSubmitting} data-testid="request-save">
              حفظ كمسودة
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                router.back();
              }}
            >
              إلغاء
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}
