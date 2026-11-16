import type { APIRequestContext } from '@playwright/test';

import { STUB_ORIGIN } from './constants.mjs';

export interface StubEntry {
  readonly method: string;
  readonly path: string;
  readonly secretOk: boolean;
  readonly secretSeen: readonly string[];
  readonly csrf: string | null;
  readonly cookie: string | null;
  readonly host: string | null;
  readonly forwarding: Readonly<Record<string, string | null>>;
}

/** What the stub upstream actually received (read directly, not through Next.js). */
export async function stubLog(request: APIRequestContext): Promise<StubEntry[]> {
  const response = await request.get(`${STUB_ORIGIN}/__stub/log`);
  return (await response.json()) as StubEntry[];
}

export async function resetStub(request: APIRequestContext): Promise<void> {
  await request.post(`${STUB_ORIGIN}/__stub/reset`);
}
