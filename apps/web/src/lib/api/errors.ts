// API error conversion (F4). Every failure from `apiRequest` becomes an `ApiError`, built from
// the uniform F1 `ErrorResponse` when the server sent one, or derived from the HTTP status
// otherwise. The UI shows `userMessage` (generic Arabic text per code, §14.5 "generic messages for
// the user, details in the logs") plus field issues on forms; it never shows raw server text.
import { ErrorResponse, type ErrorCode } from '@naqsh/contracts';

/** Client-side failures that never come from the server. */
export type ClientErrorCode = 'NETWORK_ERROR' | 'INVALID_RESPONSE';
export type ApiErrorCode = ErrorCode | ClientErrorCode;

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

export const USER_MESSAGES: Readonly<Record<ApiErrorCode, string>> = {
  VALIDATION_FAILED: 'تحقق من البيانات المدخلة.',
  UNAUTHENTICATED: 'انتهت الجلسة. سجّل الدخول من جديد.',
  REAUTH_REQUIRED: 'هذه العملية تتطلب تأكيد هويتك.',
  CSRF_INVALID: 'تعذّر التحقق من الطلب. أعد تحميل الصفحة ثم حاول مجددًا.',
  FORBIDDEN: 'ليست لديك صلاحية لتنفيذ هذه العملية.',
  NOT_FOUND: 'العنصر المطلوب غير موجود.',
  VERSION_CONFLICT: 'تغيّرت البيانات منذ فتحتها. حدّث الصفحة ثم حاول مجددًا.',
  STATE_CONFLICT: 'لا يمكن تنفيذ العملية في الحالة الحالية.',
  RULE_VIOLATION: 'العملية مخالفة لإحدى قواعد النظام.',
  RATE_LIMITED: 'محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.',
  INTERNAL: 'حدث خطأ غير متوقع. حاول مجددًا لاحقًا.',
  NOT_IMPLEMENTED: 'هذه الخدمة غير متاحة بعد.',
  UNAVAILABLE: 'الخدمة غير متاحة حاليًا. حاول مجددًا لاحقًا.',
  NETWORK_ERROR: 'تعذّر الاتصال بالخادم. تحقق من الاتصال ثم حاول مجددًا.',
  INVALID_RESPONSE: 'وصلت استجابة غير متوقعة من الخادم.',
};

/** Codes worth retrying automatically for idempotent reads. */
const RETRYABLE: ReadonlySet<ApiErrorCode> = new Set(['NETWORK_ERROR', 'UNAVAILABLE', 'INTERNAL']);

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: ApiErrorCode;
  /** HTTP status; 0 when the request never got a response. */
  readonly status: number;
  readonly correlationId: string | undefined;
  readonly details: readonly FieldIssue[];

  constructor(init: {
    code: ApiErrorCode;
    status: number;
    correlationId?: string | undefined;
    details?: readonly FieldIssue[] | undefined;
    /** Developer-facing text (logs only); defaults to the code. */
    debugMessage?: string | undefined;
  }) {
    super(init.debugMessage ?? init.code);
    this.code = init.code;
    this.status = init.status;
    this.correlationId = init.correlationId;
    this.details = init.details ?? [];
  }

  /** Generic Arabic message for the user. */
  get userMessage(): string {
    return USER_MESSAGES[this.code];
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

export function codeForStatus(status: number): ErrorCode {
  if (status === 400) return 'VALIDATION_FAILED';
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'STATE_CONFLICT';
  if (status === 422) return 'RULE_VIOLATION';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 501) return 'NOT_IMPLEMENTED';
  if (status === 502 || status === 503 || status === 504) return 'UNAVAILABLE';
  return 'INTERNAL';
}

/** Converts a non-2xx response into an ApiError. Never throws. */
export async function errorFromResponse(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const parsed = ErrorResponse.safeParse(body);
  if (parsed.success) {
    const { code, message, correlationId, details } = parsed.data.error;
    return new ApiError({
      code,
      status: response.status,
      correlationId,
      details,
      debugMessage: message,
    });
  }
  return new ApiError({
    code: codeForStatus(response.status),
    status: response.status,
    correlationId: response.headers.get('x-correlation-id') ?? undefined,
    debugMessage: `HTTP ${String(response.status)} without the uniform error body`,
  });
}
