// Arabic display labels for F1 enums (F4). Typed as full records, so adding an enum value in
// @naqsh/contracts without a label fails the typecheck. Terms follow the spec (§4.2, §6.1, §6.4,
// §6.5, §17).
import type {
  BlockedReason,
  Priority,
  QuoteException,
  RequestStatus,
  Role,
} from '@naqsh/contracts';
import type { z } from 'zod';

export const REQUEST_STATUS_LABELS: Readonly<Record<RequestStatus, string>> = {
  DRAFT: 'مسودة',
  PENDING_APPROVAL: 'بانتظار الاعتماد',
  APPROVED: 'معتمد',
  REJECTED: 'مرفوض',
  CANCELLED: 'ملغى',
};

export const PRIORITY_LABELS: Readonly<Record<Priority, string>> = {
  URGENT: 'عاجل',
  NORMAL: 'عادي',
  LOW: 'منخفض',
};

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  REQUESTER: 'مقدم طلب',
  PROJECT_MANAGER: 'مدير مشروع',
  FINANCE_MANAGER: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
  SENIOR_MANAGEMENT: 'الإدارة العليا',
  ADMIN: 'مسؤول النظام',
  AUDITOR: 'مدقق',
};

export const QUOTE_EXCEPTION_LABELS: Readonly<
  Record<Exclude<z.infer<typeof QuoteException>, 'NONE'>, string>
> = {
  SOLE_SOURCE: 'استثناء: مورد وحيد',
  QUOTES_UNAVAILABLE: 'استثناء: تعذّر الحصول على العروض',
};

export const BLOCKED_REASON_LABELS: Readonly<Record<z.infer<typeof BlockedReason>, string>> = {
  SUPPLIER_SUSPENDED: 'مجمّد: المورد موقوف',
  NO_ELIGIBLE_APPROVER: 'مجمّد: لا يوجد معتمد مؤهل',
};
