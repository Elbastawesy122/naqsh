// Shared navigation for every module (F4; spec §16.4, §17). One entry per module route.
//
// - `available` stays false until the owning phase ships its route folder; the shell shows the
//   entry as "قريبًا" (coming soon) without a link, so F4 adds no placeholder screens.
// - `anyOf` hides entries the user's roles cannot use (F1 permission catalog). This is for the
//   experience only: hiding a link never protects anything; the API enforces every permission.
import { permissionsOf, type Permission, type Role } from '@naqsh/contracts';

import type { ModuleKey } from './query/keys';

export interface NavItem {
  readonly module: ModuleKey | 'home';
  readonly label: string;
  readonly href: string;
  /** Visible when the user holds at least one of these; omitted = any signed-in user. */
  readonly anyOf?: readonly Permission[];
  readonly available: boolean;
  /** Roadmap phase that builds the screen. */
  readonly phase: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { module: 'home', label: 'الرئيسية', href: '/', available: true, phase: 'F4' },
  {
    module: 'requests',
    label: 'طلبات الشراء',
    href: '/requests',
    anyOf: ['requests.read', 'requests.create'],
    available: true,
    phase: 'B1',
  },
  {
    module: 'requests',
    label: 'تنبيهات المراجعة',
    href: '/review-flags',
    anyOf: ['review_flags.read'],
    available: true,
    phase: 'B1',
  },
  {
    module: 'approvals',
    label: 'الموافقات',
    href: '/approvals',
    // DEPUTY_CEO and other delegates decide through an effective delegation, not a role.
    anyOf: [
      'approvals.decide_pm',
      'approvals.decide_finance',
      'approvals.decide_ceo',
      'delegations.read',
    ],
    available: true,
    phase: 'C1',
  },
  {
    module: 'delegations',
    label: 'التفويضات',
    href: '/delegations',
    anyOf: ['delegations.read', 'delegations.request'],
    available: true,
    phase: 'C2',
  },
  {
    module: 'suppliers',
    label: 'الموردون',
    href: '/suppliers',
    anyOf: ['suppliers.read'],
    available: true,
    phase: 'A2',
  },
  {
    module: 'projects',
    label: 'المشاريع',
    href: '/projects',
    anyOf: ['projects.read'],
    available: true,
    phase: 'A2',
  },
  {
    module: 'reports',
    label: 'التقارير',
    href: '/reports',
    anyOf: ['reports.read', 'reports.executive_dashboard'],
    available: true,
    phase: 'E2',
  },
  {
    module: 'audit',
    label: 'سجل التدقيق',
    href: '/audit',
    anyOf: ['audit.read'],
    available: true,
    phase: 'D1',
  },
  {
    module: 'legacy',
    label: 'البيانات التاريخية',
    href: '/legacy',
    anyOf: ['legacy.read'],
    available: true,
    phase: 'D2',
  },
  {
    module: 'ops',
    label: 'المستحق للإتلاف',
    href: '/retention',
    anyOf: ['retention.read'],
    available: true,
    phase: 'D3',
  },
  {
    module: 'ai-support',
    label: 'المساعد',
    href: '/assistant',
    available: true,
    phase: 'AG3',
  },
  {
    module: 'notifications',
    label: 'الإشعارات',
    href: '/notifications',
    available: true,
    phase: 'N1',
  },
  {
    module: 'admin',
    label: 'الإدارة',
    href: '/admin',
    anyOf: [
      'users.manage',
      'admin_requests.read',
      'settings.manage',
      'projects.manage',
      'integration.manage',
      'ai.manage_capabilities',
    ],
    available: true,
    phase: 'A1',
  },
];

/** Entries visible for the given roles (no roles -> only entries without a permission). */
export function visibleNavItems(
  roles: readonly Role[],
  items: readonly NavItem[] = NAV_ITEMS,
): NavItem[] {
  const granted = new Set<Permission>(permissionsOf(roles));
  return items.filter((item) => item.anyOf === undefined || item.anyOf.some((p) => granted.has(p)));
}

/** True when `pathname` is inside the entry's route. */
export function isActive(item: NavItem, pathname: string): boolean {
  return item.href === '/'
    ? pathname === '/'
    : pathname === item.href || pathname.startsWith(`${item.href}/`);
}
