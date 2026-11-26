import { assertPaise, min, sub, type Paise } from './money';
import { compareForAllocation, openAmount, type OpenItem } from './ledger';

export interface Allocation {
  itemId: string;
  amount: Paise;
}

export interface AllocationResult {
  allocations: Allocation[];
  /** Amount that could not be allocated (customer advance). */
  unapplied: Paise;
}

export class AllocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AllocationError';
  }
}

/** Allocate `amount` across open items, oldest due first. */
export function allocateFifo(items: readonly OpenItem[], amount: Paise): AllocationResult {
  assertPaise(amount);
  if (amount < 0) throw new AllocationError('Allocation amount cannot be negative');
  const sorted = [...items].filter((i) => openAmount(i) > 0).sort(compareForAllocation);
  let remaining = amount;
  const allocations: Allocation[] = [];
  for (const item of sorted) {
    if (remaining === 0) break;
    const take = min(openAmount(item), remaining);
    allocations.push({ itemId: item.id, amount: take });
    remaining = sub(remaining, take);
  }
  return { allocations, unapplied: remaining };
}

/**
 * Validate user-specified allocations. Every target must be an open item, no
 * allocation may exceed the item's open amount, and the total may not exceed `amount`.
 */
export function validateManualAllocations(
  items: readonly OpenItem[],
  amount: Paise,
  requested: readonly Allocation[],
): AllocationResult {
  assertPaise(amount);
  const byId = new Map(items.map((i) => [i.id, i]));
  const seen = new Set<string>();
  let total: Paise = 0;
  for (const r of requested) {
    assertPaise(r.amount);
    if (r.amount <= 0) throw new AllocationError('Each allocation must be greater than zero');
    if (seen.has(r.itemId)) throw new AllocationError(`Duplicate allocation for entry ${r.itemId}`);
    seen.add(r.itemId);
    const item = byId.get(r.itemId);
    if (!item) throw new AllocationError(`Entry ${r.itemId} is not open for this customer`);
    if (r.amount > openAmount(item)) {
      throw new AllocationError(`Allocation exceeds the open amount of entry ${r.itemId}`);
    }
    total += r.amount;
    assertPaise(total);
  }
  if (total > amount) throw new AllocationError('Allocations exceed the payment amount');
  return { allocations: [...requested], unapplied: sub(amount, total) };
}
