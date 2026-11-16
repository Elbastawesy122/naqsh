// Domain badges (F4; spec §17 "badges: priority, quote exception, budget overrun, frozen request,
// delegated approval"). Each badge always carries text, never colour alone.
import type { BlockedReason, Priority, QuoteException, RequestStatus } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  BLOCKED_REASON_LABELS,
  PRIORITY_LABELS,
  QUOTE_EXCEPTION_LABELS,
  REQUEST_STATUS_LABELS,
} from '@/lib/i18n/labels';

import { Badge, type BadgeVariant } from './badge';

const STATUS_VARIANTS: Readonly<Record<RequestStatus, BadgeVariant>> = {
  DRAFT: 'outline',
  PENDING_APPROVAL: 'info',
  APPROVED: 'success',
  REJECTED: 'danger',
  CANCELLED: 'neutral',
};

export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return (
    <Badge variant={STATUS_VARIANTS[status]} data-status={status}>
      {REQUEST_STATUS_LABELS[status]}
    </Badge>
  );
}

const PRIORITY_VARIANTS: Readonly<Record<Priority, BadgeVariant>> = {
  URGENT: 'danger',
  NORMAL: 'neutral',
  LOW: 'outline',
};

export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <Badge variant={PRIORITY_VARIANTS[priority]} data-priority={priority}>
      {PRIORITY_LABELS[priority]}
    </Badge>
  );
}

export type ExceptionBadgeProps =
  | { kind: 'quote_exception'; value: Exclude<z.infer<typeof QuoteException>, 'NONE'> }
  | { kind: 'budget_overrun' }
  | { kind: 'frozen'; reason: z.infer<typeof BlockedReason> }
  | { kind: 'delegated' };

function exceptionContent(props: ExceptionBadgeProps): { label: string; variant: BadgeVariant } {
  switch (props.kind) {
    case 'quote_exception':
      return { label: QUOTE_EXCEPTION_LABELS[props.value], variant: 'warning' };
    case 'budget_overrun':
      return { label: 'تجاوز الميزانية', variant: 'warning' };
    case 'frozen':
      return { label: BLOCKED_REASON_LABELS[props.reason], variant: 'danger' };
    case 'delegated':
      return { label: 'اعتماد بالإنابة', variant: 'info' };
  }
}

export function ExceptionBadge(props: ExceptionBadgeProps) {
  const { label, variant } = exceptionContent(props);
  return (
    <Badge variant={variant} data-exception={props.kind}>
      {label}
    </Badge>
  );
}
