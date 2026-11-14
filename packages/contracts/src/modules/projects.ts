// Projects, departments and suppliers (A2). Spec §9.
import { z } from 'zod';

import { IsoDateTime, OptionalText, Reason, RequiredText, Uuid } from '../common.js';
import { ProjectStatus, SupplierStatus } from '../enums.js';

export const DepartmentDto = z.strictObject({ id: Uuid, name: z.string(), isActive: z.boolean() });
export const CreateDepartmentRequest = z.strictObject({ name: RequiredText(200) });
export const UpdateDepartmentRequest = z.strictObject({
  name: RequiredText(200).optional(),
  isActive: z.boolean().optional(),
});

export const ProjectDto = z.strictObject({
  id: Uuid,
  code: z.string(),
  name: z.string(),
  status: ProjectStatus,
  primaryPmId: Uuid.nullable(),
  backupPmId: Uuid.nullable(),
  createdAt: IsoDateTime,
});
export const CreateProjectRequest = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,31}$/, 'Project code: 2-32 uppercase letters, digits or hyphens'),
  name: RequiredText(200),
});
export const UpdateProjectRequest = z.strictObject({ name: RequiredText(200) });
/** Senior Management only, step-up (D-26). Primary and backup must differ. */
export const AssignProjectManagersRequest = z
  .strictObject({ primaryPmId: Uuid, backupPmId: Uuid })
  .refine((v) => v.primaryPmId !== v.backupPmId, {
    message: 'Primary and backup PM must be different people',
    path: ['backupPmId'],
  });
export const AddProjectMemberRequest = z.strictObject({ userId: Uuid });

const SupplierContact = z.strictObject({
  person: OptionalText(200),
  phone: OptionalText(50),
  email: z.email().max(254).optional(),
});
export const SupplierDto = z.strictObject({
  id: Uuid,
  name: z.string(),
  crNumber: z.string().nullable(),
  vatNumber: z.string().nullable(),
  contact: SupplierContact.nullable(),
  status: SupplierStatus,
  statusReason: z.string().nullable(),
  approvedAt: IsoDateTime.nullable(),
});
export const CreateSupplierRequest = z.strictObject({
  name: RequiredText(300),
  crNumber: OptionalText(50),
  vatNumber: OptionalText(50),
  contact: SupplierContact.optional(),
});
/** Changing crNumber or vatNumber sends the supplier back for Finance approval (§9.1). */
export const UpdateSupplierRequest = CreateSupplierRequest.partial();
export const SupplierReasonRequest = z.strictObject({ reason: Reason });

/** Short lookups for pickers (F2). Requesters only ever see ACTIVE suppliers (§9.1). */
export const LookupItem = z.strictObject({ id: Uuid, label: z.string() });
export const LookupResponse = z.strictObject({ items: z.array(LookupItem) });
