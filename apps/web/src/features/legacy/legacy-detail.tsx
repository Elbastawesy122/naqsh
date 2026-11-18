'use client';

// One historical request (D2, §20.1–20.2): the source row exactly as imported (`raw`), the original
// amount text next to the normalized amount and its note, the flags, and the review notes. The
// Auditor (legacy.add_review_notes) may add a note; notes are never edited or deleted. WhatsApp
// evidence (message reference + excerpt ≤ 500 characters, ND-28) is accepted only once EX-12 is
// cleared: the API reports that as `evidenceEnabled` and enforces it either way.
import { LegacyRequestDto, LegacyVerificationStatus } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTime } from '@/components/ui/date-time';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { usePermissions } from '@/lib/query/use-permissions';

import { FlagBadges, legacyKeys, STATUS_LABELS } from './legacy-page';

type Status = z.infer<typeof LegacyVerificationStatus>;

/** ND-28 default; the server enforces its own limit. */
const EXCERPT_MAX = 500;
const NOTE_MAX = 4000;
const NO_STATUS = 'NONE';

const LegacyNote = z.object({
  id: z.string(),
  note: z.string(),
  authorName: z.string(),
  verificationStatus: LegacyVerificationStatus.nullable(),
  evidenceRef: z.object({ messageAt: z.string(), senderAsShown: z.string() }).nullable(),
  excerpt: z.string().nullable(),
  createdAt: z.string(),
});
const LegacyDetailResponse = z.object({
  request: LegacyRequestDto,
  notes: z.array(LegacyNote),
  evidenceEnabled: z.boolean(),
});

const rawText = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'string' ? value : JSON.stringify(value);
};

export function LegacyDetail({ legacyRequestId }: { legacyRequestId: string }) {
  const { can } = usePermissions();
  const detail = useQuery({
    queryKey: legacyKeys.detail(legacyRequestId),
    queryFn: ({ signal }) =>
      apiRequest(`/api/legacy/requests/${encodeURIComponent(legacyRequestId)}`, {
        schema: LegacyDetailResponse,
        signal,
      }),
  });

  if (detail.isPending) return <Skeleton className="h-48 w-full" />;
  if (detail.error)
    return (
      <div className="grid gap-4">
        <BackLink />
        <Alert variant="destructive">
          <AlertDescription>{formErrorsFrom(detail.error).form}</AlertDescription>
        </Alert>
      </div>
    );

  const { request, notes, evidenceEnabled } = detail.data;
  // The imported row is immutable; the most recent note that set a status is the review outcome.
  const reviewed = [...notes].reverse().find((n) => n.verificationStatus !== null);
  const currentStatus = reviewed?.verificationStatus ?? request.verificationStatus;

  return (
    <div className="grid gap-4">
      <BackLink />
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-bold">
              طلب تاريخي <bdi dir="ltr">{request.legacyRequestNo ?? '—'}</bdi>
            </h1>
            <Badge variant={STATUS_LABELS[currentStatus].variant} data-testid="legacy-status">
              {STATUS_LABELS[currentStatus].label}
            </Badge>
          </CardTitle>
          <FlagBadges flags={request.flags} />
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">سطر المصدر</dt>
              <dd>
                <bdi dir="ltr">{request.sourceRowNo}</bdi>
              </dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">حالة التحقق عند الاستيراد</dt>
              <dd>{STATUS_LABELS[request.verificationStatus].label}</dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">المبلغ كما ورد</dt>
              <dd className="[overflow-wrap:anywhere]">
                <bdi dir="auto">{request.originalAmountText ?? '—'}</bdi>
              </dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">المبلغ الموحد</dt>
              <dd>
                <Amount value={request.normalizedAmount} />
              </dd>
            </div>
            {request.normalizationNote ? (
              <div className="grid gap-0.5 sm:col-span-2">
                <dt className="text-muted-foreground">ملاحظة التوحيد</dt>
                <dd className="[overflow-wrap:anywhere]">{request.normalizationNote}</dd>
              </div>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">السطر الأصلي كما ورد في الملف</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-testid="legacy-raw">
            {Object.entries(request.raw).map(([column, value]) => (
              <div key={column} className="grid min-w-0 gap-0.5 border-b pb-2">
                <dt className="text-muted-foreground [overflow-wrap:anywhere]">{column}</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <bdi dir="auto">{rawText(value)}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">ملاحظات المراجعة</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {notes.length === 0 ? (
            <p className="text-sm text-muted-foreground">لا توجد ملاحظات مراجعة بعد.</p>
          ) : (
            <ol className="grid gap-3" data-testid="legacy-notes">
              {notes.map((n) => (
                <li key={n.id} className="grid gap-1 rounded-md border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                    <span className="font-medium text-foreground">{n.authorName}</span>
                    <DateTime value={n.createdAt} />
                    {n.verificationStatus ? (
                      <Badge variant={STATUS_LABELS[n.verificationStatus].variant}>
                        {STATUS_LABELS[n.verificationStatus].label}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{n.note}</p>
                  {n.evidenceRef ? (
                    <p className="text-xs text-muted-foreground">
                      مرجع الرسالة: <DateTime value={n.evidenceRef.messageAt} /> —{' '}
                      <bdi dir="auto">{n.evidenceRef.senderAsShown}</bdi>
                    </p>
                  ) : null}
                  {n.excerpt ? (
                    <blockquote className="border-s-2 ps-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {n.excerpt}
                    </blockquote>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
          {can('legacy.add_review_notes') ? (
            <AddNoteForm legacyRequestId={request.id} evidenceEnabled={evidenceEnabled} />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/legacy" className="text-sm text-primary hover:underline">
      ← البيانات التاريخية
    </Link>
  );
}

function AddNoteForm({
  legacyRequestId,
  evidenceEnabled,
}: {
  legacyRequestId: string;
  evidenceEnabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<Status | typeof NO_STATUS>(NO_STATUS);
  const [messageAt, setMessageAt] = useState('');
  const [sender, setSender] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const hasRef = messageAt !== '' || sender.trim() !== '';
  const refComplete = messageAt !== '' && sender.trim() !== '';
  const canSubmit =
    !busy &&
    note.trim() !== '' &&
    note.length <= NOTE_MAX &&
    excerpt.length <= EXCERPT_MAX &&
    (!hasRef || refComplete);

  const submit = async () => {
    setError(null);
    const at = messageAt === '' ? null : new Date(messageAt);
    if (at !== null && Number.isNaN(at.getTime())) {
      setError('تاريخ الرسالة غير صالح.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/legacy/requests/${encodeURIComponent(legacyRequestId)}/notes`, {
        method: 'POST',
        body: {
          note: note.trim(),
          ...(status === NO_STATUS ? {} : { verificationStatus: status }),
          ...(evidenceEnabled && at !== null
            ? { evidenceRef: { messageAt: at.toISOString(), senderAsShown: sender.trim() } }
            : {}),
          ...(evidenceEnabled && excerpt.trim() !== '' ? { excerpt: excerpt.trim() } : {}),
        },
      });
      setNote('');
      setStatus(NO_STATUS);
      setMessageAt('');
      setSender('');
      setExcerpt('');
      await queryClient.invalidateQueries({ queryKey: legacyKeys.all });
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid gap-3 border-t pt-4"
      data-testid="legacy-add-note"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="font-semibold">إضافة ملاحظة مراجعة</h2>
      <p className="text-xs text-muted-foreground">
        الملاحظة تُضاف ولا تُعدّل أو تُحذف بعد حفظها، وتُسجَّل في سجل التدقيق.
      </p>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-1">
        <Label htmlFor="legacy-note">الملاحظة</Label>
        <Textarea
          id="legacy-note"
          rows={3}
          maxLength={NOTE_MAX}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="legacy-note-status">نتيجة التحقق (اختياري)</Label>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value as Status | typeof NO_STATUS);
          }}
        >
          <SelectTrigger id="legacy-note-status" className="w-full sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_STATUS}>دون تغيير</SelectItem>
            {(Object.keys(STATUS_LABELS) as Status[]).map((value) => (
              <SelectItem key={value} value={value}>
                {STATUS_LABELS[value].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {evidenceEnabled ? (
        <fieldset className="grid gap-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">دليل من محادثة واتساب (اختياري)</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="legacy-msg-at">تاريخ ووقت الرسالة</Label>
              <Input
                id="legacy-msg-at"
                type="datetime-local"
                dir="ltr"
                value={messageAt}
                onChange={(e) => {
                  setMessageAt(e.target.value);
                }}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="legacy-sender">المرسل كما ظهر</Label>
              <Input
                id="legacy-sender"
                maxLength={200}
                value={sender}
                onChange={(e) => {
                  setSender(e.target.value);
                }}
              />
            </div>
          </div>
          {hasRef && !refComplete ? (
            <p className="text-xs text-destructive">مرجع الرسالة يتطلب التاريخ والمرسل معًا.</p>
          ) : null}
          <div className="grid gap-1">
            <Label htmlFor="legacy-excerpt">
              المقتطف الضروري ({excerpt.length}/{EXCERPT_MAX})
            </Label>
            <Textarea
              id="legacy-excerpt"
              rows={3}
              maxLength={EXCERPT_MAX}
              value={excerpt}
              onChange={(e) => {
                setExcerpt(e.target.value);
              }}
            />
          </div>
        </fieldset>
      ) : (
        <p className="text-xs text-muted-foreground" data-testid="legacy-evidence-disabled">
          إدخال مقتطفات واتساب ومراجع الرسائل معطّل حتى اكتمال المراجعة القانونية (EX-12). يمكن
          إضافة ملاحظات المراجعة العادية.
        </p>
      )}
      <div>
        <Button type="submit" disabled={!canSubmit}>
          {busy ? 'جارٍ الحفظ…' : 'إضافة الملاحظة'}
        </Button>
      </div>
    </form>
  );
}
