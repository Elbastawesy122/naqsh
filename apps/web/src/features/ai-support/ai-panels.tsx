'use client';

// AI suggestions and the assistant (AG1–AG4). Everything AI shows here is a SUGGESTION: it never
// approves, rejects or edits anything. Accepting a suggestion records that a person found it
// useful; any change still goes through the normal screens. The API decides who sees what.
import {
  AiSuggestionDto,
  AiSuggestionListResponse,
  AssistantAskResponse,
  DocExtractionPayload,
  InsightNarrativePayload,
  ReviewNotesPayload,
} from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTime } from '@/components/ui/date-time';
import { Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';

const aiKeys = createQueryKeys('ai-support');
type Suggestion = z.output<typeof AiSuggestionDto>;

const FIELD_LABELS: Record<string, string> = {
  supplier_name: 'المورد',
  vat_number: 'الرقم الضريبي',
  quote_number: 'رقم العرض',
  quote_date: 'تاريخ العرض',
  valid_until: 'صالح حتى',
  total_amount: 'الإجمالي',
  vat_amount: 'الضريبة',
};
const KIND_LABELS: Record<string, string> = {
  ITEM_DESCRIPTION: 'وصف الأصناف',
  PRICE: 'الأسعار',
  QUOTATION: 'العروض',
  BUDGET: 'الميزانية',
  SUPPLIER: 'المورد',
  OTHER: 'أخرى',
};

function Decision({ s, onDone }: { s: Suggestion; onDone: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  if (s.status !== 'PENDING_REVIEW') {
    return (
      <Badge variant={s.status === 'ACCEPTED' ? 'success' : 'neutral'}>
        {s.status === 'ACCEPTED' ? 'اعتُبر مفيدًا' : 'تم تجاهله'}
      </Badge>
    );
  }
  const send = async (decision: 'ACCEPTED' | 'DISMISSED') => {
    setError(null);
    try {
      await apiRequest(`/api/ai/suggestions/${s.id}/decision`, {
        method: 'POST',
        body: { decision },
        schema: AiSuggestionDto,
      });
      await onDone();
    } catch (caught) {
      setError(formErrorsFrom(caught).form);
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => void send('ACCEPTED')}>
        مفيد
      </Button>
      <Button size="sm" variant="ghost" onClick={() => void send('DISMISSED')}>
        تجاهل
      </Button>
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </span>
  );
}

function DocSuggestion({ s, onDone }: { s: Suggestion; onDone: () => Promise<void> }) {
  const parsed = DocExtractionPayload.safeParse(s.payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm" data-testid="ai-doc-suggestion">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">بيانات مستخرجة من عرض سعر</span>
        <Decision s={s} onDone={onDone} />
      </div>
      <dl className="grid gap-1 sm:grid-cols-2">
        {Object.entries(FIELD_LABELS).map(([key, label]) => {
          const field = p[key as keyof typeof FIELD_LABELS & keyof typeof p] as
            { value: string | null; confidence: number } | undefined;
          return (
            <div key={key} className="flex gap-2">
              <dt className="text-muted-foreground">{label}:</dt>
              <dd>
                <bdi dir="auto">{field?.value ?? '—'}</bdi>
                {field?.value ? (
                  <span className="ms-1 text-xs text-muted-foreground">
                    ({Math.round((field.confidence || 0) * 100)}%)
                  </span>
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
      {p.missing_fields.length ? (
        <p className="text-xs text-muted-foreground">ناقص: {p.missing_fields.join('، ')}</p>
      ) : null}
    </div>
  );
}

function ReviewSuggestion({ s, onDone }: { s: Suggestion; onDone: () => Promise<void> }) {
  const parsed = ReviewNotesPayload.safeParse(s.payload);
  if (!parsed.success) return null;
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm" data-testid="ai-review-suggestion">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">ملاحظات مراجعة آلية للمعتمدين</span>
        <Decision s={s} onDone={onDone} />
      </div>
      <p className="whitespace-pre-wrap">{parsed.data.summary}</p>
      <ul className="grid gap-1">
        {parsed.data.notes.map((n, i) => (
          <li key={i} className="flex flex-wrap gap-2">
            <Badge variant={n.severity === 'ATTENTION' ? 'warning' : 'outline'}>
              {KIND_LABELS[n.kind] ?? n.kind}
            </Badge>
            <span>{n.text}</span>
            {n.reference ? (
              <span className="text-xs text-muted-foreground">
                (<bdi dir="auto">{n.reference}</bdi>)
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Suggestions on a request: its quotations' extractions and (for approvers) the review notes. */
export function AiSuggestionsPanel({ requestNo }: { requestNo: string }) {
  const queryClient = useQueryClient();
  const params = { subjectType: 'purchase_request', subjectId: requestNo } as const;
  const list = useQuery({
    queryKey: aiKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/ai/suggestions', {
        query: params,
        schema: AiSuggestionListResponse,
        signal,
      }),
  });
  const items = list.data?.items ?? [];
  if (items.length === 0) return null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: aiKeys.all });
  return (
    <Card data-testid="ai-suggestions">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          اقتراحات الذكاء الاصطناعي <Badge variant="outline">اقتراح فقط</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-xs text-muted-foreground">
          الذكاء الاصطناعي لا يعتمد ولا يرفض ولا يغيّر أي بيانات. تحقق من كل اقتراح قبل الاعتماد
          عليه.
        </p>
        {items.map((s) =>
          s.capability === 'DOC' ? (
            <DocSuggestion key={s.id} s={s} onDone={refresh} />
          ) : s.capability === 'REVIEW' ? (
            <ReviewSuggestion key={s.id} s={s} onDone={refresh} />
          ) : null,
        )}
      </CardContent>
    </Card>
  );
}

/** AG-INSIGHT: the narrative of a closed monthly report (Finance, Senior Management, CEO, Auditor). */
export function AiInsightPanel({ period }: { period: string }) {
  const params = { subjectType: 'report', subjectId: period } as const;
  const list = useQuery({
    queryKey: aiKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/ai/suggestions', {
        query: params,
        schema: AiSuggestionListResponse,
        signal,
      }),
    retry: false,
  });
  const latest = list.data?.items[0];
  const parsed = latest ? InsightNarrativePayload.safeParse(latest.payload) : null;
  if (!latest || !parsed?.success) return null;
  return (
    <Card data-testid="ai-insight">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          ملخص آلي لتقرير {period} <Badge variant="outline">اقتراح</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        <p className="whitespace-pre-wrap">{parsed.data.narrative}</p>
        <ul className="list-disc ps-5">
          {parsed.data.highlights.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
        <span className="text-xs text-muted-foreground">
          <DateTime value={latest.createdAt} />
        </span>
      </CardContent>
    </Card>
  );
}

/** AG-ASSIST: questions about the user's own requests. Nothing is stored. */
export function AssistantPage() {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setError(null);
    setAnswer(null);
    setBusy(true);
    try {
      const r = await apiRequest('/api/ai/assistant/ask', {
        method: 'POST',
        body: { question },
        schema: AssistantAskResponse,
      });
      setAnswer(r.answer);
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid max-w-3xl gap-4">
      <h1 className="text-2xl font-bold">مساعد المشتريات</h1>
      <Alert>
        <AlertDescription>
          يجيب عن أسئلتك حول طلباتك التي يحق لك رؤيتها فقط، ولا يستطيع اعتماد أي شيء أو تعديله. لا
          تُحفظ أسئلتك ولا الإجابات. قد يخطئ: تحقق من الطلب نفسه قبل أي قرار.
        </AlertDescription>
      </Alert>
      <div className="grid gap-1">
        <Label htmlFor="assistant-question">سؤالك</Label>
        <Textarea
          id="assistant-question"
          rows={3}
          maxLength={1000}
          placeholder="مثال: ما حالة طلبي الأخير؟ ولماذا رُفض؟"
          value={question}
          onChange={(e) => {
            setQuestion(e.target.value);
          }}
        />
      </div>
      <div>
        <Button
          disabled={busy || question.trim().length < 3}
          onClick={() => void ask()}
          data-testid="assistant-ask"
        >
          {busy ? 'جارٍ التفكير…' : 'اسأل'}
        </Button>
      </div>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {answer !== null ? (
        <Card data-testid="assistant-answer">
          <CardContent className="whitespace-pre-wrap pt-6 text-sm">{answer}</CardContent>
        </Card>
      ) : null}
    </div>
  );
}
