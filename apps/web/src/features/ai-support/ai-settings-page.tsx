'use client';

// AI capability switches, caps and usage (AI1, §13.2, CFG-14). Admin only (ai.manage_capabilities);
// every change needs a reason and a fresh MFA code (the shared re-authentication dialog) and is
// audited. Everything is off by default. The server refuses to enable a capability before the AI
// release gate (I5: EX-13 provider terms, EX-18 cost cap) and without a monthly cost cap.
import type { AiSettingDto } from '@naqsh/contracts';
import { AiSettingsResponse } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';

const aiKeys = createQueryKeys('ai-support');
type Setting = z.output<typeof AiSettingDto>;

const CAPABILITY_LABELS: Record<Setting['capability'], { title: string; detail: string }> = {
  DOC: { title: 'تحليل المستندات', detail: 'استخراج بيانات عروض الأسعار (AG1)' },
  REVIEW: { title: 'مراجعة الامتثال والمخاطر', detail: 'ملاحظات على الطلب المقدَّم (AG2)' },
  ASSIST: { title: 'مساعد المشتريات', detail: 'إجابات للقراءة فقط بصلاحيات السائل (AG3)' },
  INSIGHT: { title: 'ملخصات التقارير والأعطال', detail: 'سرد عربي للتقارير وتصنيف الأعطال (AG4)' },
};

const REASONS: Record<NonNullable<Setting['unavailableReason']>, string> = {
  NOT_RELEASED: 'لم يُعتمد الإطلاق بعد (I5)',
  DISABLED: 'معطّلة',
  COST_CAP_UNSET: 'لا يوجد سقف مالي (EX-18)',
  DAILY_RUN_CAP_REACHED: 'بلغت السقف اليومي',
  MONTHLY_RUN_CAP_REACHED: 'بلغت السقف الشهري للتشغيلات',
  MONTHLY_COST_CAP_REACHED: 'بلغت السقف المالي الشهري',
  GLOBAL_COST_CAP_REACHED: 'بلغ السقف المالي الكلي (EX-18)',
};

export function AiSettingsPage() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Setting | null>(null);
  const settings = useQuery({
    queryKey: aiKeys.list(),
    queryFn: ({ signal }) => apiRequest('/api/ai/settings', { schema: AiSettingsResponse, signal }),
  });

  const columns: DataTableColumn<Setting>[] = [
    {
      id: 'capability',
      header: 'القدرة',
      className: 'min-w-48 whitespace-normal',
      cell: (s) => (
        <span className="grid gap-0.5">
          <span className="font-medium">{CAPABILITY_LABELS[s.capability].title}</span>
          <span className="text-xs text-muted-foreground">
            {CAPABILITY_LABELS[s.capability].detail}
          </span>
        </span>
      ),
    },
    {
      id: 'state',
      header: 'الحالة',
      className: 'whitespace-normal',
      cell: (s) =>
        s.available ? (
          <Badge variant="success">تعمل</Badge>
        ) : (
          <Badge variant={s.enabled ? 'warning' : 'neutral'}>
            {s.unavailableReason ? REASONS[s.unavailableReason] : 'متوقفة'}
          </Badge>
        ),
    },
    {
      id: 'caps',
      header: 'السقوف (يومي / شهري / مالي)',
      cell: (s) => (
        <bdi dir="ltr" className="tabular-nums">
          {s.dailyRunCap} / {s.monthlyRunCap} /{' '}
          {s.monthlyCostCapUsd ? `$${s.monthlyCostCapUsd}` : '—'}
        </bdi>
      ),
    },
    {
      id: 'usage',
      header: 'الاستهلاك (اليوم / الشهر / التكلفة)',
      cell: (s) => (
        <bdi dir="ltr" className="tabular-nums">
          {s.usage.runsToday} / {s.usage.runsThisMonth} / ${s.usage.costThisMonthUsd}
        </bdi>
      ),
    },
    {
      id: 'edit',
      header: <span className="sr-only">تعديل</span>,
      align: 'end',
      cell: (s) => (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(s);
          }}
        >
          تعديل
        </Button>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">قدرات الذكاء الاصطناعي</h1>
      <p className="text-sm text-muted-foreground">
        الذكاء الاصطناعي يقترح فقط ولا يعتمد ولا يغيّر أي بيانات. كل القدرات معطلة افتراضيًا، وكل
        تغيير يتطلب سببًا وتأكيد الهوية ويُسجَّل في سجل التدقيق.
      </p>
      {settings.data ? (
        <Alert
          variant={settings.data.global.reached ? 'destructive' : 'default'}
          data-testid="ai-global-cap"
        >
          <AlertDescription>
            السقف المالي الشهري الكلي (EX-18):{' '}
            <bdi dir="ltr">${settings.data.global.monthlyCapUsd}</bdi> — المستهلك هذا الشهر:{' '}
            <bdi dir="ltr">${settings.data.global.costThisMonthUsd}</bdi>
            {settings.data.global.reached
              ? ' — بلغ السقف: كل القدرات متوقفة حتى الشهر القادم.'
              : ''}
          </AlertDescription>
        </Alert>
      ) : null}
      {settings.data && !settings.data.released ? (
        <Alert data-testid="ai-not-released">
          <AlertDescription>
            لم يُعتمد إطلاق الذكاء الاصطناعي في هذه البيئة بعد: يلزم مراجعة شروط المزود (EX-13)
            واعتماد السقف المالي الشهري (EX-18). يمكن تجهيز السقوف، ولا يمكن تفعيل أي قدرة.
          </AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        caption="قدرات الذكاء الاصطناعي"
        columns={columns}
        rows={settings.data?.items}
        getRowId={(s) => s.capability}
        isLoading={settings.isPending}
        error={settings.error}
      />
      {editing !== null ? (
        <EditCapability
          setting={editing}
          released={settings.data?.released ?? false}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={() => queryClient.invalidateQueries({ queryKey: aiKeys.all })}
        />
      ) : null}
    </div>
  );
}

const digits = (value: string) => value.replace(/\D/g, '');

function EditCapability({
  setting,
  released,
  onClose,
  onSaved,
}: {
  setting: Setting;
  released: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(setting.enabled);
  const [daily, setDaily] = useState(String(setting.dailyRunCap));
  const [monthly, setMonthly] = useState(String(setting.monthlyRunCap));
  const [cost, setCost] = useState(setting.monthlyCostCapUsd ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    if (cost !== '' && !/^\d{1,8}(\.\d{1,4})?$/.test(cost)) {
      setError('السقف المالي رقم بالدولار حتى أربع خانات عشرية.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/ai/settings/${setting.capability}`, {
        method: 'PATCH',
        body: {
          enabled,
          dailyRunCap: Number(daily || '0'),
          monthlyRunCap: Number(monthly || '0'),
          monthlyCostCapUsd: cost === '' ? null : cost,
          reason,
        },
      });
      await onSaved();
      onClose();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent data-testid="ai-edit">
        <DialogHeader>
          <DialogTitle>{CAPABILITY_LABELS[setting.capability].title}</DialogTitle>
          <DialogDescription>
            السقوف تُحسب على التشغيلات المحجوزة بتوقيت الرياض. بلوغ أي سقف يوقف القدرة حتى نهاية
            الفترة.
          </DialogDescription>
        </DialogHeader>
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex items-center gap-2">
          <Checkbox
            id="ai-enabled"
            checked={enabled}
            disabled={!released && !setting.enabled}
            onCheckedChange={(value) => {
              setEnabled(value === true);
            }}
          />
          <Label htmlFor="ai-enabled">
            مفعّلة{!released && !setting.enabled ? ' (غير متاح قبل اعتماد الإطلاق)' : ''}
          </Label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1">
            <Label htmlFor="ai-daily">سقف يومي (تشغيلات)</Label>
            <Input
              id="ai-daily"
              dir="ltr"
              inputMode="numeric"
              value={daily}
              onChange={(e) => {
                setDaily(digits(e.target.value));
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="ai-monthly">سقف شهري (تشغيلات)</Label>
            <Input
              id="ai-monthly"
              dir="ltr"
              inputMode="numeric"
              value={monthly}
              onChange={(e) => {
                setMonthly(digits(e.target.value));
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="ai-cost">سقف مالي شهري (USD)</Label>
            <Input
              id="ai-cost"
              dir="ltr"
              inputMode="decimal"
              placeholder="EX-18"
              value={cost}
              onChange={(e) => {
                setCost(e.target.value.trim());
              }}
            />
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="ai-reason">سبب التغيير</Label>
          <Input
            id="ai-reason"
            maxLength={1000}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </div>
        <DialogFooter>
          <Button disabled={busy || reason.trim() === ''} onClick={() => void save()}>
            {busy ? 'جارٍ الحفظ…' : 'حفظ'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
