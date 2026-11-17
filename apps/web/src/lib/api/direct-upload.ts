// §14.4 upload fallback (T-05: Vercel Hobby refuses proxied bodies above ~4.5 MB).
// 1. Ask the API (same origin, session + CSRF) for a single-use upload token.
// 2. If it returns an upload URL (production), send the file straight to the Railway origin with the
//    token in X-Upload-Token — no cookie, CORS allowed for this app's origin only.
// 3. Otherwise (local development) use the normal same-origin endpoint.
import { UploadTokenResponse } from '@naqsh/contracts';
import type { z } from 'zod';

import { apiRequest } from './client';
import { ApiError, errorFromResponse } from './errors';

export async function uploadWithToken<T>(options: {
  /** Same-origin endpoint that issues the token. */
  readonly tokenPath: string;
  /** Same-origin endpoint used when no direct upload URL is configured. */
  readonly fallbackPath: string;
  readonly form: FormData;
  readonly schema: z.ZodType<T>;
}): Promise<T> {
  const ticket = await apiRequest(options.tokenPath, {
    method: 'POST',
    schema: UploadTokenResponse,
  });
  if (ticket.uploadUrl === null) {
    return apiRequest(options.fallbackPath, {
      method: 'POST',
      body: options.form,
      schema: options.schema,
    });
  }
  let response: Response;
  try {
    response = await fetch(ticket.uploadUrl, {
      method: 'POST',
      headers: { 'X-Upload-Token': ticket.token },
      body: options.form,
      credentials: 'omit',
      mode: 'cors',
    });
  } catch {
    throw new ApiError({ code: 'NETWORK_ERROR', status: 0 });
  }
  if (!response.ok) throw await errorFromResponse(response);
  const parsed = options.schema.safeParse(await response.json());
  if (!parsed.success) {
    throw new ApiError({ code: 'INVALID_RESPONSE', status: response.status });
  }
  return parsed.data;
}
