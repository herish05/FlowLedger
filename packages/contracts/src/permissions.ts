/**
 * Granular permissions. The backend enforces these on every route; the frontend
 * only uses them to decide what to show. Hiding a button is never the control.
 */
export const PERMISSIONS = [
  'dashboard.read',
  'customers.read',
  'customers.write',
  'customers.manage_credit',
  'udhaar.read',
  'udhaar.create',
  'udhaar.override_limit',
  'udhaar.correct',
  'payments.read',
  'payments.create',
  /** Undo a wrong payment, or give an advance back. */
  'payments.correct',
  /** Give up part of a balance: settlement discount or bad debt. */
  'payments.waive',
  'acknowledgements.send',
  'acknowledgements.staff_record',
  'disputes.read',
  'disputes.comment',
  'disputes.resolve',
  'promises.read',
  'promises.write',
  'reminders.manage',
  'suppliers.read',
  'suppliers.write',
  'payables.read',
  'payables.create',
  'payables.correct',
  'expenses.read',
  'expenses.create',
  'expenses.correct',
  'cashflow.read',
  'products.read',
  'products.write',
  'sales.read',
  'sales.create',
  'sales.return',
  'reports.read',
  'audit.read',
  'team.manage',
  'settings.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = [
  'owner',
  'admin',
  'accountant',
  'manager',
  'cashier',
  'collection_executive',
  'viewer',
] as const;

export type Role = (typeof ROLES)[number];

const READ: Permission[] = PERMISSIONS.filter((p) => p.endsWith('.read')) as Permission[];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(PERMISSIONS),
  admin: new Set(PERMISSIONS),
  accountant: new Set<Permission>([
    ...READ,
    'payments.create',
    'payments.correct',
    'payments.waive',
    'udhaar.correct',
    'disputes.comment',
    'disputes.resolve',
    'suppliers.write',
    'payables.create',
    'payables.correct',
    'expenses.create',
    'expenses.correct',
    'products.write',
    'sales.return',
  ]),
  manager: new Set<Permission>([
    ...READ.filter((p) => p !== 'audit.read'),
    'customers.write',
    'customers.manage_credit',
    'udhaar.create',
    'udhaar.override_limit',
    'udhaar.correct',
    'payments.create',
    'payments.correct',
    'payments.waive',
    'acknowledgements.send',
    'acknowledgements.staff_record',
    'disputes.comment',
    'disputes.resolve',
    'promises.write',
    'reminders.manage',
    'suppliers.write',
    'payables.create',
    'payables.correct',
    'expenses.create',
    'expenses.correct',
    'products.write',
    'sales.create',
    'sales.return',
  ]),
  cashier: new Set<Permission>([
    'customers.read',
    'customers.write',
    'udhaar.read',
    'udhaar.create',
    'payments.read',
    'payments.create',
    'acknowledgements.send',
    'acknowledgements.staff_record',
    'promises.read',
    'promises.write',
    'disputes.read',
    // Petty-cash expenses at the counter.
    'expenses.read',
    'expenses.create',
    // Counter sales (cash and credit). Returns need a manager.
    'products.read',
    'sales.read',
    'sales.create',
  ]),
  collection_executive: new Set<Permission>([
    'customers.read',
    'udhaar.read',
    'payments.read',
    'payments.create',
    'promises.read',
    'promises.write',
    'disputes.read',
    'disputes.comment',
  ]),
  viewer: new Set<Permission>(READ.filter((p) => p !== 'audit.read')),
};

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  accountant: 'Accountant',
  manager: 'Manager',
  cashier: 'Cashier',
  collection_executive: 'Collection executive',
  viewer: 'Read-only viewer',
};
