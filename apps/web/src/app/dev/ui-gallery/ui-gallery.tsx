'use client';

// Gallery content (F4, T-10). Sample values below are illustrative only, not business data.
// The "API client" section drives the CSRF and re-auth paths against the Playwright stub API
// (`/api/__e2e/*`); against a real backend those routes do not exist and show the error state.
import { Money, type Priority, type RequestStatus } from '@naqsh/contracts';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable, type DataTableColumn, type DataTableSort } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormRootError,
} from '@/components/ui/form';
import { AlertIcon, ChevronDownIcon } from '@/components/ui/icons';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { ExceptionBadge, PriorityBadge, RequestStatusBadge } from '@/components/ui/status-badges';
import { apiRequest, isApiError } from '@/lib/api';
import { useZodForm } from '@/lib/forms/use-zod-form';
import { PRIORITY_LABELS } from '@/lib/i18n/labels';

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description !== undefined && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  );
}

interface SampleRow {
  readonly id: string;
  readonly number: string;
  readonly title: string;
  readonly status: RequestStatus;
  readonly priority: Priority;
  readonly total: string;
  readonly createdAt: string;
}

const SAMPLE_ROWS: readonly SampleRow[] = [
  {
    id: '1',
    number: 'PR-2026-00001',
    title: 'عينة أولى',
    status: 'PENDING_APPROVAL',
    priority: 'URGENT',
    total: '48250.00',
    createdAt: '2026-11-02T06:15:00Z',
  },
  {
    id: '2',
    number: 'PR-2026-00002',
    title: 'عينة ثانية',
    status: 'APPROVED',
    priority: 'NORMAL',
    total: '9999.99',
    createdAt: '2026-11-05T09:40:00Z',
  },
  {
    id: '3',
    number: 'PR-2026-00003',
    title: 'عينة ثالثة',
    status: 'DRAFT',
    priority: 'LOW',
    total: '1250000.50',
    createdAt: '2026-11-09T13:05:00Z',
  },
  {
    id: '4',
    number: 'PR-2026-00004',
    title: 'عينة رابعة',
    status: 'REJECTED',
    priority: 'NORMAL',
    total: '50000.00',
    createdAt: '2026-11-11T18:30:00Z',
  },
  {
    id: '5',
    number: 'PR-2026-00005',
    title: 'عينة خامسة',
    status: 'CANCELLED',
    priority: 'LOW',
    total: '0.50',
    createdAt: '2026-11-12T21:55:00Z',
  },
];

const COLUMNS: readonly DataTableColumn<SampleRow>[] = [
  {
    id: 'number',
    header: 'رقم الطلب',
    cell: (row) => <bdi className="font-mono text-xs">{row.number}</bdi>,
    sortable: true,
  },
  { id: 'title', header: 'الوصف', cell: (row) => row.title },
  { id: 'status', header: 'الحالة', cell: (row) => <RequestStatusBadge status={row.status} /> },
  { id: 'priority', header: 'الأولوية', cell: (row) => <PriorityBadge priority={row.priority} /> },
  {
    id: 'total',
    header: 'الإجمالي',
    cell: (row) => <Amount value={row.total} />,
    align: 'end',
    sortable: true,
  },
  {
    id: 'createdAt',
    header: 'تاريخ الإنشاء',
    cell: (row) => <DateTime value={row.createdAt} dateStyle="date" />,
    sortable: true,
  },
];

function compareRows(a: SampleRow, b: SampleRow, sort: DataTableSort): number {
  const key = sort.columnId as keyof SampleRow;
  const result = key === 'total' ? Number(a.total) - Number(b.total) : a[key].localeCompare(b[key]);
  return sort.direction === 'asc' ? result : -result;
}

function TableSection() {
  const [sort, setSort] = useState<DataTableSort>({ columnId: 'createdAt', direction: 'desc' });
  const [page, setPage] = useState(1);
  const pageSize = 3;
  const sorted = [...SAMPLE_ROWS].sort((a, b) => compareRows(a, b, sort));
  const rows = sorted.slice((page - 1) * pageSize, page * pageSize);
  return (
    <Section
      title="الجدول"
      description="ترتيب وتنقل بين الصفحات، والحالات الفارغة والتحميل والخطأ."
    >
      <div data-testid="sample-table">
        <DataTable
          caption="جدول عينة"
          columns={COLUMNS}
          rows={rows}
          getRowId={(row) => row.id}
          sort={sort}
          onSortChange={setSort}
          pagination={{ page, pageSize, total: SAMPLE_ROWS.length, onPageChange: setPage }}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <DataTable
          caption="جدول فارغ"
          columns={COLUMNS.slice(0, 3)}
          rows={[]}
          getRowId={(row) => row.id}
        />
        <DataTable
          caption="جدول قيد التحميل"
          columns={COLUMNS.slice(0, 3)}
          rows={undefined}
          getRowId={(row) => row.id}
          isLoading
        />
        <DataTable
          caption="جدول بخطأ"
          columns={COLUMNS.slice(0, 3)}
          rows={undefined}
          getRowId={(row) => row.id}
          error={new Error('sample')}
        />
      </div>
    </Section>
  );
}

const SampleForm = z.strictObject({
  title: z.string().trim().min(3, 'أدخل 3 أحرف على الأقل.'),
  total: Money,
  priority: z.enum(['URGENT', 'NORMAL', 'LOW']),
  notes: z.string().max(200).optional(),
  confirm: z.boolean().refine((value) => value, 'يجب التأكيد قبل المتابعة.'),
});

function FormSection() {
  const [submitted, setSubmitted] = useState(false);
  const form = useZodForm(SampleForm, {
    defaultValues: { title: '', total: '', priority: 'NORMAL', notes: '', confirm: false },
  });
  const submit = form.handleSubmit(() => {
    setSubmitted(true);
  });
  return (
    <Section title="النماذج" description="التحقق برسائل عربية، وربط الحقول بالوصف ورسائل الخطأ.">
      <Form {...form}>
        <form
          noValidate
          data-testid="sample-form"
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <FormRootError className="md:col-span-2" />
          <FormField
            control={form.control}
            name="title"
            render={({ field }) => (
              <FormItem>
                <FormLabel>العنوان</FormLabel>
                <FormControl>
                  <Input placeholder="مثال: أدوات مكتبية" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="total"
            render={({ field }) => (
              <FormItem>
                <FormLabel>المبلغ (ر.س)</FormLabel>
                <FormControl>
                  <Input dir="ltr" inputMode="decimal" placeholder="1234.50" {...field} />
                </FormControl>
                <FormDescription>رقمان عشريان بالضبط، شامل الضريبة.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="priority"
            render={({ field }) => (
              <FormItem>
                <FormLabel>الأولوية</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger data-testid="priority-select">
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
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="notes"
            render={({ field }) => (
              <FormItem>
                <FormLabel>ملاحظات</FormLabel>
                <FormControl>
                  <Textarea rows={2} {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="confirm"
            render={({ field }) => (
              <FormItem className="md:col-span-2">
                <div className="flex items-center gap-2">
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={(value) => {
                        field.onChange(value === true);
                      }}
                    />
                  </FormControl>
                  <FormLabel>أؤكد صحة البيانات</FormLabel>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="flex items-center gap-3 md:col-span-2">
            <Button type="submit">حفظ</Button>
            {submitted && (
              <span data-testid="form-success" className="text-sm text-success-foreground">
                تم التحقق من النموذج.
              </span>
            )}
          </div>
        </form>
      </Form>
    </Section>
  );
}

function ApiClientSection() {
  const [result, setResult] = useState<string>('');
  const run = async (path: string) => {
    setResult('…');
    try {
      await apiRequest(path, { method: 'POST', body: { sample: true } });
      setResult('نجح الطلب.');
    } catch (error) {
      setResult(isApiError(error) ? `${error.code}: ${error.userMessage}` : 'خطأ غير متوقع');
    }
  };
  return (
    <Section
      title="عميل الـ API"
      description="للاختبارات الآلية: طلب يغيّر البيانات (رمز CSRF) وعملية حساسة (إعادة المصادقة)."
    >
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          data-testid="api-mutation"
          onClick={() => void run('/api/__e2e/mutation')}
        >
          طلب يغيّر البيانات
        </Button>
        <Button
          variant="outline"
          data-testid="api-sensitive"
          onClick={() => void run('/api/__e2e/sensitive')}
        >
          عملية حساسة
        </Button>
      </div>
      <output data-testid="api-result" className="min-h-5 text-sm">
        {result}
      </output>
    </Section>
  );
}

export function UiGallery() {
  return (
    <main className="mx-auto grid w-full max-w-6xl gap-6 p-4 md:p-6" data-testid="ui-gallery">
      <div>
        <h1 className="text-2xl font-bold">معرض المكونات</h1>
        <p className="text-muted-foreground">
          مراجعة المكونات المشتركة بالاتجاه من اليمين إلى اليسار (T-10).
        </p>
      </div>

      <Section title="الأزرار">
        <div className="flex flex-wrap gap-2">
          <Button>أساسي</Button>
          <Button variant="secondary">ثانوي</Button>
          <Button variant="outline">محدد</Button>
          <Button variant="ghost">شفاف</Button>
          <Button variant="destructive">حذف</Button>
          <Button variant="link">رابط</Button>
          <Button disabled>معطل</Button>
        </div>
      </Section>

      <Section title="الشارات" description="الحالة والأولوية والاستثناءات.">
        <div className="flex flex-wrap gap-2" data-testid="status-badges">
          {(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED'] as const).map(
            (status) => (
              <RequestStatusBadge key={status} status={status} />
            ),
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {(['URGENT', 'NORMAL', 'LOW'] as const).map((priority) => (
            <PriorityBadge key={priority} priority={priority} />
          ))}
        </div>
        <div className="flex flex-wrap gap-2" data-testid="exception-badges">
          <ExceptionBadge kind="quote_exception" value="SOLE_SOURCE" />
          <ExceptionBadge kind="quote_exception" value="QUOTES_UNAVAILABLE" />
          <ExceptionBadge kind="budget_overrun" />
          <ExceptionBadge kind="frozen" reason="SUPPLIER_SUSPENDED" />
          <ExceptionBadge kind="frozen" reason="NO_ELIGIBLE_APPROVER" />
          <ExceptionBadge kind="delegated" />
          <Badge variant="outline">محايد</Badge>
        </div>
      </Section>

      <Section title="المبالغ والتواريخ">
        <dl className="grid gap-2 sm:grid-cols-2" data-testid="amounts">
          <dt className="text-muted-foreground">مبلغ</dt>
          <dd data-testid="amount-sample">
            <Amount value="1234567.50" />
          </dd>
          <dt className="text-muted-foreground">حد السياسة</dt>
          <dd>
            <Amount value="50000.00" />
          </dd>
          <dt className="text-muted-foreground">قيمة غير صالحة</dt>
          <dd>
            <Amount value="12.5" />
          </dd>
          <dt className="text-muted-foreground">تاريخ ووقت (الرياض)</dt>
          <dd data-testid="date-sample">
            <DateTime value="2026-11-15T09:30:00Z" />
          </dd>
          <dt className="text-muted-foreground">تاريخ فقط</dt>
          <dd>
            <DateTime value="2026-01-01T00:00:00Z" dateStyle="date" />
          </dd>
        </dl>
      </Section>

      <TableSection />
      <FormSection />

      <Section title="النوافذ والقوائم">
        <div className="flex flex-wrap gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline" data-testid="open-dialog">
                نافذة حوار
              </Button>
            </DialogTrigger>
            <DialogContent data-testid="sample-dialog">
              <DialogHeader>
                <DialogTitle>عنوان النافذة</DialogTitle>
                <DialogDescription>
                  نص توضيحي داخل النافذة لاختبار المحاذاة من اليمين.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-2">
                <Label htmlFor="dialog-reason">السبب</Label>
                <Input id="dialog-reason" placeholder="اكتب السبب" />
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">إلغاء</Button>
                </DialogClose>
                <Button>تأكيد</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" data-testid="open-sheet">
                لوحة جانبية
              </Button>
            </SheetTrigger>
            <SheetContent data-testid="sample-sheet">
              <SheetHeader>
                <SheetTitle>لوحة جانبية</SheetTitle>
                <SheetDescription>تفتح من جهة البداية (اليمين).</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" data-testid="open-menu">
                قائمة منسدلة
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" data-testid="sample-menu">
              <DropdownMenuLabel>إجراءات</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem>عرض</DropdownMenuItem>
              <DropdownMenuItem>تعديل</DropdownMenuItem>
              <DropdownMenuItem variant="destructive">إلغاء</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Alert>
          <AlertIcon />
          <AlertTitle>تنبيه</AlertTitle>
          <AlertDescription>رسالة تنبيه عامة بمحاذاة البداية.</AlertDescription>
        </Alert>
        <Alert variant="destructive">
          <AlertIcon />
          <AlertTitle>خطأ</AlertTitle>
          <AlertDescription>رسالة خطأ عامة دون تفاصيل تقنية.</AlertDescription>
        </Alert>
      </Section>

      <ApiClientSection />
    </main>
  );
}
