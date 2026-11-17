'use client';

// Attachments panel (B2, §10, §8.3). Standalone component for the request details page; I1
// mounts it in the `request-attachments` slot (§23.2 rule 5).
// - Lists every attachment, including voided and replaced originals (they stay visible, §10.4).
// - The requester uploads, replaces and voids while the request is DRAFT or REJECTED.
// - Files are checked on the server (type by content, macros, active PDF content, 5 MB); the
//   client check here is only for a faster message. Downloads go through the API.
import { AttachmentDto } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { z } from 'zod';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTime } from '@/components/ui/date-time';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiRequest, uploadWithToken } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';

export const attachmentKeys = createQueryKeys('attachments');
type Attachment = z.output<typeof AttachmentDto>;
const AttachmentList = z.strictObject({ items: z.array(AttachmentDto) });
type UploadCategory = 'QUOTATION' | 'EXCEPTION_SUPPORT' | 'SUPPORTING';

export const CATEGORY_LABELS: Record<Attachment['category'], string> = {
  QUOTATION: 'عرض سعر',
  EXCEPTION_SUPPORT: 'مستند استثناء العروض',
  SUPPORTING: 'مستند داعم',
  DELEGATION_DOC: 'مستند تفويض',
  LEGACY_EVIDENCE: 'دليل بيانات تاريخية',
};
const STATUS: Record<Attachment['status'], { label: string; variant: 'success' | 'neutral' }> = {
  ACTIVE: { label: 'فعّال', variant: 'success' },
  VOIDED: { label: 'ملغى', variant: 'neutral' },
  REPLACED: { label: 'مستبدل', variant: 'neutral' },
};
const ACCEPT = '.pdf,.docx,.xlsx,.jpg,.jpeg,.png';
const MAX_BYTES = 5 * 1024 * 1024;

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024)).toString()} KB`;

export function AttachmentsPanel({
  requestNo,
  editable,
}: {
  requestNo: string;
  /** The viewer is the requester and the request is DRAFT or REJECTED. */
  editable: boolean;
}) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<UploadCategory>('QUOTATION');
  const [replacing, setReplacing] = useState<Attachment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const voiding = useDialogTarget<Attachment>();

  const key = attachmentKeys.detail(requestNo);
  const attachments = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      apiRequest(`/api/requests/${requestNo}/attachments`, { schema: AttachmentList, signal }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  const send = async (file: File) => {
    setError(null);
    if (file.size > MAX_BYTES) {
      setError('حجم الملف يتجاوز 5 MB.');
      return;
    }
    const form = new FormData();
    form.set('category', replacing?.category ?? category);
    form.set('file', file);
    setBusy(true);
    try {
      // §14.4 fallback (T-05): files go straight to the API origin with a single-use token,
      // because Vercel Hobby refuses proxied bodies above ~4.5 MB.
      await uploadWithToken({
        tokenPath: replacing
          ? `/api/attachments/${replacing.id}/upload-token`
          : `/api/requests/${requestNo}/attachments/upload-token`,
        fallbackPath: replacing
          ? `/api/attachments/${replacing.id}/replace`
          : `/api/requests/${requestNo}/attachments`,
        form,
        schema: AttachmentDto,
      });
      setReplacing(null);
      await refresh();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const items = attachments.data?.items ?? [];
  const activeQuotations = items.filter(
    (a) => a.category === 'QUOTATION' && a.status === 'ACTIVE',
  ).length;

  return (
    <Card data-testid="attachments-panel">
      <CardHeader>
        <CardTitle>المرفقات</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          عروض الأسعار الفعّالة: {activeQuotations}. المسموح: PDF وDOCX وXLSX وJPG وPNG حتى 5 MB،
          دون ماكرو أو محتوى نشط. لم تُفحص الملفات بمضاد فيروسات.
        </p>
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription data-testid="attachment-error">{error}</AlertDescription>
          </Alert>
        ) : null}
        {attachments.isError ? (
          <Alert variant="destructive">
            <AlertDescription>تعذّر عرض المرفقات، أو أنها غير متاحة لك.</AlertDescription>
          </Alert>
        ) : null}
        <ul className="grid gap-2">
          {items.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
              data-testid="attachment-row"
            >
              <span className="flex flex-wrap items-center gap-2">
                <a
                  href={`/api/attachments/${a.id}/download`}
                  className="font-medium text-primary hover:underline"
                  download
                >
                  <bdi>{a.originalName}</bdi>
                </a>
                <Badge variant="outline">{CATEGORY_LABELS[a.category]}</Badge>
                <Badge variant={STATUS[a.status].variant}>{STATUS[a.status].label}</Badge>
                <span className="text-muted-foreground">
                  <bdi dir="ltr">{sizeText(a.sizeBytes)}</bdi> · <DateTime value={a.createdAt} />
                </span>
              </span>
              {editable && a.status === 'ACTIVE' ? (
                <span className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setReplacing(a);
                      input.current?.click();
                    }}
                  >
                    استبدال
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      voiding.open(a);
                    }}
                  >
                    إلغاء
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
          {attachments.isSuccess && items.length === 0 ? (
            <li className="text-sm text-muted-foreground">لا توجد مرفقات.</li>
          ) : null}
        </ul>
        {editable ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={category}
              onValueChange={(value) => {
                setCategory(value as UploadCategory);
              }}
            >
              <SelectTrigger className="w-52" data-testid="attachment-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(['QUOTATION', 'EXCEPTION_SUPPORT', 'SUPPORTING'] as const).map((value) => (
                  <SelectItem key={value} value={value}>
                    {CATEGORY_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              disabled={busy}
              onClick={() => {
                setReplacing(null);
                input.current?.click();
              }}
            >
              {busy ? 'جارٍ الرفع…' : 'رفع ملف'}
            </Button>
          </div>
        ) : null}
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          data-testid="attachment-input"
          aria-label="اختيار ملف"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void send(file);
          }}
        />
        <ReasonDialog
          {...voiding.props}
          title={`إلغاء المرفق: ${voiding.target?.originalName ?? ''}`}
          description="يبقى الملف محفوظًا ومرئيًا في السجل؛ الإلغاء لا يحذفه."
          confirmLabel="إلغاء المرفق"
          destructive
          onConfirm={async (reason) => {
            if (voiding.target === null) return;
            await apiRequest(`/api/attachments/${voiding.target.id}/void`, {
              method: 'POST',
              body: { reason },
              schema: AttachmentDto,
            });
            await refresh();
          }}
        />
      </CardContent>
    </Card>
  );
}
