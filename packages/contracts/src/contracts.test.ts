import { describe, expect, it } from 'vitest';
import { createCustomerSchema, createUdhaarSchema, ROLE_PERMISSIONS, roleHasPermission } from './index';

describe('contracts', () => {
  it('allows creating a customer with only a name (no phone, no KYC)', () => {
    const r = createCustomerSchema.parse({ name: 'Rahul' });
    expect(r).toMatchObject({ name: 'Rahul', openingBalancePaise: 0, contactConsent: false });
    expect(r.phone).toBeUndefined();
  });
  it('normalises Indian mobile numbers', () => {
    expect(createCustomerSchema.parse({ name: 'A', phone: '098765 43210' }).phone).toBe('+919876543210');
    expect(createCustomerSchema.safeParse({ name: 'A', phone: '12345' }).success).toBe(false);
  });
  it('rejects fractional paise and requires items to sum to the amount', () => {
    const base = { customerId: '7f9c2d0e-1b2a-4c3d-8e4f-5a6b7c8d9e0f', description: 'Grocery' };
    expect(createUdhaarSchema.safeParse({ ...base, amountPaise: 85000.5 }).success).toBe(false);
    expect(
      createUdhaarSchema.safeParse({ ...base, amountPaise: 1000, items: [{ name: 'Rice', amountPaise: 900 }] }).success,
    ).toBe(false);
    expect(createUdhaarSchema.safeParse({ ...base, amountPaise: 85000, transactionDate: '2026-11-26', dueDate: '2026-11-20' }).success).toBe(false);
    expect(createUdhaarSchema.safeParse({ ...base, amountPaise: 85000 }).success).toBe(true);
  });
  it('keeps sensitive permissions away from front-line roles', () => {
    expect(roleHasPermission('cashier', 'udhaar.correct')).toBe(false);
    expect(roleHasPermission('cashier', 'udhaar.override_limit')).toBe(false);
    expect(roleHasPermission('cashier', 'settings.manage')).toBe(false);
    expect(roleHasPermission('collection_executive', 'udhaar.create')).toBe(false);
    expect(roleHasPermission('viewer', 'payments.create')).toBe(false);
    expect([...ROLE_PERMISSIONS.viewer].every((p) => p.endsWith('.read'))).toBe(true);
    expect(roleHasPermission('owner', 'team.manage')).toBe(true);
  });
});
