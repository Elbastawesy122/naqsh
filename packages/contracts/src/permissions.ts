// Permission catalog for the eight roles (owned by F1). Source: spec §4.2–§4.4, §8.2 (D-32),
// §8.3, §14.3 (ND-11), §16.3. This reviewed file IS the permission store: roles are assigned to
// users in the database, but no table or screen can invent a permission (D-36).
//
// Layer 2 of §8.1 checks the role here. Layers 3 and 4 (project scope, record state, business
// rules such as "not the requester" or "not the delegate") are enforced by the owning module.
import type { Role } from './enums.js';

/**
 * Scope of a grant:
 * - own:         records the user created (or, for delegations, is a party to)
 * - project:     projects the user belongs to (requesters) or manages (PMs)
 * - all:         every project
 * - operational: Admin's view, without financial attachments or financial reports
 */
export type Scope = 'own' | 'project' | 'all' | 'operational';

export interface PermissionDefinition {
  /** Spec row this permission implements. */
  readonly spec: string;
  /** Requires a fresh MFA code (step-up, §14.3). */
  readonly stepUp: boolean;
  /** Financial authority: never granted to ADMIN (§4.4, goal 8). */
  readonly financial: boolean;
  readonly grants: Partial<Readonly<Record<Role, Scope>>>;
  /** Extra condition the owning module must enforce (layer 4). */
  readonly condition?: string;
}

const define = <const T extends Record<string, PermissionDefinition>>(catalog: T) => catalog;

export const PERMISSIONS = define({
  // Purchase requests (§8.2 rows 1–2, §6.2)
  'requests.create': {
    spec: '§8.2 create request and edit its draft',
    stepUp: false,
    financial: false,
    grants: { REQUESTER: 'project', PROJECT_MANAGER: 'project' },
  },
  'requests.manage_own': {
    spec: '§6.2 edit draft, submit, withdraw for editing, cancel own request',
    stepUp: false,
    financial: false,
    grants: { REQUESTER: 'own', PROJECT_MANAGER: 'own' },
    condition: 'Only the requester of the record; status rules of §6.2',
  },
  'requests.read': {
    spec: '§8.2 view requests',
    stepUp: false,
    financial: false,
    grants: {
      REQUESTER: 'own',
      PROJECT_MANAGER: 'project',
      FINANCE_MANAGER: 'all',
      CEO: 'all',
      DEPUTY_CEO: 'all',
      SENIOR_MANAGEMENT: 'all',
      ADMIN: 'operational',
      AUDITOR: 'all',
    },
    condition: 'ADMIN sees requests without financial attachments (§8.3)',
  },
  'requests.cancel_approved': {
    spec: '§8.2 cancel an approved request (D-10, ND-01)',
    stepUp: true,
    financial: true,
    grants: { FINANCE_MANAGER: 'all', SENIOR_MANAGEMENT: 'all' },
    condition: 'Mandatory reason',
  },

  // Approvals (§7.3, §8.2). A delegate may decide a step without holding the role: deciding is
  // resolved per step (principal or valid delegation), see access kind "step_authority".
  'approvals.decide_pm': {
    spec: '§8.2 approve or reject the PM step',
    stepUp: true,
    financial: true,
    grants: { PROJECT_MANAGER: 'project' },
    condition: 'Primary PM of the project, or a valid delegate; never the requester',
  },
  'approvals.decide_finance': {
    spec: '§8.2 approve or reject the Finance step',
    stepUp: true,
    financial: true,
    grants: { FINANCE_MANAGER: 'all' },
    condition: 'Never the requester',
  },
  'approvals.decide_ceo': {
    spec: '§8.2 approve or reject the CEO step',
    stepUp: true,
    financial: true,
    grants: { CEO: 'all' },
    condition: 'DEPUTY_CEO only through a valid, time-bound delegation (D-19), never by role',
  },
  'approvals.set_priority': {
    spec: '§8.2 set priority (D-11, ND-03)',
    stepUp: false,
    financial: false,
    grants: { PROJECT_MANAGER: 'project' },
    condition: 'Within the PM step only',
  },

  // Delegations (§7.5, §8.2)
  'delegations.request': {
    spec: '§8.2 request a delegation',
    stepUp: false,
    financial: false,
    grants: {
      PROJECT_MANAGER: 'own',
      FINANCE_MANAGER: 'own',
      CEO: 'own',
      ADMIN: 'all',
    },
    condition: 'ADMIN only on behalf of the delegator, with the signed document',
  },
  'delegations.approve': {
    spec: '§8.2 approve a delegation',
    stepUp: true,
    financial: false,
    grants: { SENIOR_MANAGEMENT: 'all' },
    condition: 'Not the delegate (D-15)',
  },
  'delegations.end_early': {
    spec: '§8.2 end a delegation early (D-20)',
    stepUp: true,
    financial: false,
    grants: {
      PROJECT_MANAGER: 'own',
      FINANCE_MANAGER: 'own',
      CEO: 'own',
      SENIOR_MANAGEMENT: 'all',
    },
    condition: 'own = the delegator; mandatory reason',
  },
  'delegations.read': {
    spec: '§8.3 delegation records and documents',
    stepUp: false,
    financial: false,
    grants: {
      PROJECT_MANAGER: 'own',
      FINANCE_MANAGER: 'own',
      CEO: 'own',
      DEPUTY_CEO: 'own',
      REQUESTER: 'own',
      SENIOR_MANAGEMENT: 'all',
      AUDITOR: 'all',
      ADMIN: 'own',
    },
    condition: 'own = delegator or delegate (ADMIN: requests it filed); documents per §8.3',
  },

  // Suppliers (§9.1, §8.2)
  'suppliers.manage': {
    spec: '§8.2 enter a supplier and edit its data (D-24)',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'all' },
  },
  'suppliers.approve': {
    spec: '§8.2 approve a new supplier (ND-04)',
    stepUp: true,
    financial: true,
    grants: { FINANCE_MANAGER: 'all' },
  },
  'suppliers.suspend': {
    spec: '§8.2 suspend and reactivate a supplier',
    stepUp: true,
    financial: true,
    grants: { FINANCE_MANAGER: 'all', SENIOR_MANAGEMENT: 'all' },
    condition: 'Mandatory reason',
  },
  'suppliers.read': {
    spec: '§9.1 supplier records (requesters pick ACTIVE suppliers through the lookup)',
    stepUp: false,
    financial: false,
    grants: {
      FINANCE_MANAGER: 'all',
      CEO: 'all',
      DEPUTY_CEO: 'all',
      SENIOR_MANAGEMENT: 'all',
      ADMIN: 'all',
      AUDITOR: 'all',
    },
  },

  // Projects (§9.2, §8.2)
  'projects.manage': {
    spec: '§8.2 create, archive and request reactivation of a project; members; departments',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'all' },
  },
  'projects.assign_managers': {
    spec: '§8.2 assign the primary and backup PM (D-26)',
    stepUp: true,
    financial: false,
    grants: { SENIOR_MANAGEMENT: 'all' },
  },
  'projects.read': {
    spec: '§9.2 project records',
    stepUp: false,
    financial: false,
    grants: {
      REQUESTER: 'project',
      PROJECT_MANAGER: 'project',
      FINANCE_MANAGER: 'all',
      CEO: 'all',
      DEPUTY_CEO: 'all',
      SENIOR_MANAGEMENT: 'all',
      ADMIN: 'all',
      AUDITOR: 'all',
    },
  },

  // Users and governance (§4.3, §8.2)
  'users.manage': {
    spec: '§8.2 invite and disable users, assign regular roles',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'all' },
    condition: "Regular roles only (REQUESTER, PROJECT_MANAGER); never the actor's own roles",
  },
  'admin_requests.create': {
    spec: '§8.2 request a sensitive role grant; request project reactivation',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'all' },
  },
  'admin_requests.decide': {
    spec: '§8.2 approve a sensitive role grant or project reactivation (D-36, ND-10)',
    stepUp: true,
    financial: false,
    grants: { SENIOR_MANAGEMENT: 'all' },
    condition: 'Not the requester and not the beneficiary',
  },
  'admin_requests.read': {
    spec: '§23.6 A1 admin requests inbox',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'own', SENIOR_MANAGEMENT: 'all' },
  },

  // Review flags (§5.4, §8.2)
  'review_flags.review': {
    spec: '§8.2 review duplicate and split alerts',
    stepUp: false,
    financial: true,
    grants: { FINANCE_MANAGER: 'all' },
  },
  'review_flags.read': {
    spec: '§8.2 read duplicate and split alerts',
    stepUp: false,
    financial: false,
    grants: { FINANCE_MANAGER: 'all', SENIOR_MANAGEMENT: 'all', AUDITOR: 'all' },
  },

  // Reports (§8.2, D-57)
  'reports.read': {
    spec: '§8.2 other reports',
    stepUp: false,
    financial: false,
    grants: {
      PROJECT_MANAGER: 'project',
      FINANCE_MANAGER: 'all',
      CEO: 'all',
      DEPUTY_CEO: 'all',
      SENIOR_MANAGEMENT: 'all',
      ADMIN: 'operational',
      AUDITOR: 'all',
    },
  },
  'reports.approver_performance': {
    spec: '§8.2 approver performance report (D-57)',
    stepUp: false,
    financial: false,
    grants: { FINANCE_MANAGER: 'all', SENIOR_MANAGEMENT: 'all' },
  },
  'reports.executive_dashboard': {
    spec: '§8.2 senior management dashboard',
    stepUp: false,
    financial: false,
    grants: { FINANCE_MANAGER: 'all', CEO: 'all', DEPUTY_CEO: 'all', SENIOR_MANAGEMENT: 'all' },
  },

  // Audit (§11, §8.2)
  'audit.read': {
    spec: '§8.2 read the audit log',
    stepUp: false,
    financial: false,
    grants: { SENIOR_MANAGEMENT: 'all', ADMIN: 'all', AUDITOR: 'all' },
  },
  'audit.verify': {
    spec: '§8.2 verify the audit chain',
    stepUp: false,
    financial: false,
    grants: { AUDITOR: 'all' },
  },
  'audit.export': {
    spec: '§8.2 protected audit export (D-37)',
    stepUp: true,
    financial: false,
    grants: { AUDITOR: 'all' },
  },

  // Historical data (§20, §8.2 row "historical data", D-32)
  'legacy.read': {
    spec: '§8.2 historical data',
    stepUp: false,
    financial: false,
    grants: {
      FINANCE_MANAGER: 'all',
      CEO: 'all',
      DEPUTY_CEO: 'all',
      SENIOR_MANAGEMENT: 'all',
      AUDITOR: 'all',
    },
  },
  'legacy.add_review_notes': {
    spec: '§8.2 historical data review notes',
    stepUp: false,
    financial: false,
    grants: { AUDITOR: 'all' },
  },

  // Operations (§8.2, §16.3)
  'integration.manage': {
    spec: '§8.2 integration screen and resending failed events',
    stepUp: false,
    financial: false,
    grants: { ADMIN: 'all' },
  },
  'settings.manage': {
    spec: '§16.3 change configurable values (CFG-xx)',
    stepUp: true,
    financial: false,
    grants: { ADMIN: 'all' },
  },
  // Retention review and legal hold (OD-6, approved 2026-11-18; §20.3).
  'retention.read': {
    spec: '§20.3 records due for disposal (OD-6)',
    stepUp: false,
    financial: false,
    grants: { AUDITOR: 'all', SENIOR_MANAGEMENT: 'all' },
  },
  'retention.review': {
    spec: '§20.3 review eligible records and place or lift a legal hold (OD-6: Auditor)',
    stepUp: true,
    financial: false,
    grants: { AUDITOR: 'all' },
  },
  'retention.decide_disposal': {
    spec: '§20.3 approve or reject disposal (OD-6: Senior Management); not while on legal hold',
    stepUp: true,
    financial: false,
    grants: { SENIOR_MANAGEMENT: 'all' },
    condition: 'Reviewed by the Auditor and not on legal hold; execution waits for EX-11',
  },
  'ai.manage_capabilities': {
    spec: '§8.2 AI capability switches (endpoints arrive in AI1)',
    stepUp: true,
    financial: false,
    grants: { ADMIN: 'all' },
  },
});

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_NAMES = Object.keys(PERMISSIONS) as Permission[];

/** Scope a role holds for a permission, or undefined when the role lacks it. */
export const scopeOf = (role: Role, permission: Permission): Scope | undefined =>
  (PERMISSIONS[permission].grants as Partial<Record<Role, Scope>>)[role];

/** Union of permissions for a user holding several roles (§4.1). */
export const permissionsOf = (roles: readonly Role[]): Permission[] =>
  PERMISSION_NAMES.filter((permission) => roles.some((role) => scopeOf(role, permission)));

/**
 * Attachment visibility matrix (§8.3), by request phase. Delegation documents are visible only
 * to the delegator, the delegate, SENIOR_MANAGEMENT and AUDITOR (§8.3, last line).
 * - 'project': only for projects the PM manages (or acts for by delegation)
 * - 'ceo_step': once the CEO step is reached, or for information
 */
export type AttachmentPhase = 'before_submit' | 'during_approval' | 'after_close';
export type Visibility = boolean | 'own' | 'project' | 'ceo_step';

export const ATTACHMENT_VISIBILITY: Readonly<Record<Role, Record<AttachmentPhase, Visibility>>> = {
  REQUESTER: { before_submit: 'own', during_approval: 'own', after_close: 'own' },
  PROJECT_MANAGER: { before_submit: 'own', during_approval: 'project', after_close: 'project' },
  FINANCE_MANAGER: { before_submit: false, during_approval: true, after_close: true },
  CEO: { before_submit: false, during_approval: 'ceo_step', after_close: true },
  DEPUTY_CEO: { before_submit: false, during_approval: 'ceo_step', after_close: true },
  SENIOR_MANAGEMENT: { before_submit: false, during_approval: true, after_close: true },
  AUDITOR: { before_submit: false, during_approval: true, after_close: true },
  ADMIN: { before_submit: false, during_approval: false, after_close: false },
};

/** Operations that need a fresh MFA code (§14.3, ND-11), beyond permissions marked stepUp. */
export const STEP_UP_OPERATIONS = [
  'approval step decision (approve or reject)',
  'cancel after approval',
  'approve or end a delegation early',
  'approve a sensitive role grant',
  'approve, suspend or reactivate a supplier',
  'assign a project manager or backup',
  'export the audit log',
  'set up MFA again',
  'change AI switches or configurable values',
  'any disposal operation, once enabled',
] as const;
