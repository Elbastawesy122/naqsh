// Query key convention (F4; spec §17 "one query-key factory per module").
//
// Every key starts with the module name, so `invalidateQueries({ queryKey: keys.all })` refreshes
// everything a module shows. Modules create their factory once in `features/<module>/`:
//
//   export const requestKeys = createQueryKeys('requests');
//   useQuery({ queryKey: requestKeys.list({ page: 1 }), queryFn: ... });

export type ModuleKey =
  | 'admin'
  | 'ai-support'
  | 'approvals'
  | 'attachments'
  | 'audit'
  | 'auth'
  | 'delegations'
  | 'legacy'
  | 'notifications'
  | 'ops'
  | 'projects'
  | 'reports'
  | 'requests'
  | 'suppliers';

export type KeyParams = Readonly<Record<string, string | number | boolean | null | undefined>>;

export function createQueryKeys<const M extends ModuleKey>(module: M) {
  return {
    all: [module] as const,
    lists: () => [module, 'list'] as const,
    list: (params: KeyParams = {}) => [module, 'list', params] as const,
    details: () => [module, 'detail'] as const,
    detail: (id: string) => [module, 'detail', id] as const,
  };
}

/** The current session (`GET /api/auth/me`), shared by the shell, guard and re-auth dialog. */
export const sessionQueryKey = ['auth', 'me'] as const;
