'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { PAYMENT_METHODS, type CorrectionResponse, type PaymentDto, type SupplierPaymentDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { cn, inr, METHOD_LABELS, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Field, Input, Select, Textarea } from './ui/input';
import { t, tx } from '@/lib/i18n/translate';

/** Refresh everything a change to a customer's or supplier's balance can touch. */
export function useInvalidateBalances() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['payments', 'udhaar', 'customers', 'customer', 'dashboard', 'promises', 'payables', 'suppliers', 'supplier', 'cash-flow', 'reports', 'audit']) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  };
}

export interface UndoTarget {
  kind: 'payment' | 'discount' | 'refund' | 'supplier_payment';
  id: string;
  reference: string;
  amountPaise: number;
  /** Who paid or was paid. */
  party: string;
}

export function undoTargetOf(p: PaymentDto): UndoTarget {
  return { kind: p.method === 'waiver' ? 'discount' : 'payment', id: p.id, reference: p.reference, amountPaise: p.amountPaise, party: p.customerName };
}

export function supplierUndoTargetOf(p: SupplierPaymentDto): UndoTarget {
  return { kind: 'supplier_payment', id: p.id, reference: p.reference, amountPaise: p.amountPaise, party: p.supplierName };
}

const UNDO_PATH: Record<UndoTarget['kind'], (id: string) => string> = {
  payment: (id) => `payments/${id}/undo`,
  discount: (id) => `payments/${id}/undo`,
  refund: (id) => `payments/refunds/${id}/undo`,
  supplier_payment: (id) => `payables/payments/${id}/undo`,
};

function FormError({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
      {children}
    </p>
  ) : null;
}

/** Undo a wrong payment, discount or refund. The original stays in the history. */
export function UndoDialog({ target, onClose, onDone }: { target: UndoTarget | null; onClose: () => void; onDone?: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      {target ? (
        <DialogContent
          title={t('Undo {ref}?', { ref: target.reference })}
          description={`${target.party} · ${inr(target.amountPaise)}`}
        >
          <UndoForm
            key={target.id}
            target={target}
            onDone={() => {
              onClose();
              onDone?.();
            }}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function UndoForm({ target, onDone }: { target: UndoTarget; onDone: () => void }) {
  const { path } = useOrg();
  const invalidate = useInvalidateBalances();
  const submitKey = useSubmitKey();
  const [cause, setCause] = React.useState<'mistake' | 'returned'>('mistake');
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const asksCause = target.kind === 'payment' || target.kind === 'supplier_payment';
  const m = useMutation({
    mutationFn: (body: object) => api(path(UNDO_PATH[target.kind](target.id)), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: () => {
      invalidate();
      toast.success(t('{ref} undone. It stays in the history.', { ref: target.reference }));
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (reason.trim().length < 3) return setError(t('Give a short reason (at least 3 characters)'));
        m.mutate(asksCause ? { reason: reason.trim(), cause } : { reason: reason.trim() });
      }}
    >
      {asksCause ? (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{t('What happened?')}</legend>
          <div className="flex flex-col gap-2">
            {(
              [
                ['mistake', t('It was recorded by mistake'), t('Wrong amount, wrong person or recorded twice. It is taken back on its original date.')],
                ['returned', t('The money went back'), t('For example, a cheque bounced. It is taken back with today’s date.')],
              ] as const
            ).map(([value, title, hint]) => (
              <label
                key={value}
                className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm', cause === value ? 'border-navy-900 bg-navy-50/60' : 'border-line')}
              >
                <input type="radio" name="undo-cause" className="mt-0.5 size-5 accent-navy-900" checked={cause === value} onChange={() => setCause(value)} />
                <span>
                  <span className="block font-medium">{title}</span>
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <Field id="undo-reason" label={t('Reason')} hint={t('Kept in the history with your name.')}>
        <Textarea id="undo-reason" maxLength={500} className="min-h-14" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {target.kind === 'payment' || target.kind === 'discount' ? (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">{t('{amount} will be added back to what the customer owes.', { amount: inr(target.amountPaise) })}</p>
      ) : null}
      <FormError>{error}</FormError>
      <Button type="submit" variant="danger" size="lg" loading={m.isPending}>
        {t('Undo')} · {inr(target.amountPaise)}
      </Button>
    </form>
  );
}

/** Give up part of a balance: round-off, settlement for less, or a debt that will not be paid. */
export function DiscountForm({ customer, onDone }: { customer: { id: string; balancePaise: number }; onDone: () => void }) {
  const { path } = useOrg();
  const invalidate = useInvalidateBalances();
  const submitKey = useSubmitKey();
  const [amount, setAmount] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const paise = rupeesToPaise(amount);
  const m = useMutation({
    mutationFn: (body: object) => api<{ discount: PaymentDto; balanceAfterPaise: number }>(path('payments/discounts'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: (r) => {
      invalidate();
      toast.success(t('Discount of {amount} given', { amount: inr(r.discount.amountPaise) }));
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (!paise) return setError(t('Enter a valid amount'));
        if (paise > customer.balancePaise) return setError(t('A discount cannot be more than the balance of {amount}', { amount: inr(customer.balancePaise) }));
        if (reason.trim().length < 3) return setError(t('Give a short reason (at least 3 characters)'));
        m.mutate({ customerId: customer.id, amountPaise: paise, reason: reason.trim() });
      }}
    >
      <Field id="disc-amount" label={t('Discount amount')}>
        <Input id="disc-amount" inputMode="decimal" autoComplete="off" autoFocus placeholder="₹" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <p className="num -mt-2 text-sm text-muted">
        {t('Current balance {amount}', { amount: inr(customer.balancePaise) })}
        {paise && paise <= customer.balancePaise ? ` · ${t('After this {amount}', { amount: inr(customer.balancePaise - paise) })}` : ''}
      </p>
      <Field id="disc-reason" label={t('Reason')}>
        <Input id="disc-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <FormError>{error}</FormError>
      <Button type="submit" size="lg" loading={m.isPending}>
        {t('Give discount')}
      </Button>
    </form>
  );
}

/** Return advance money the shop is holding for a customer. */
export function RefundForm({ customer, onDone }: { customer: { id: string; balancePaise: number }; onDone: () => void }) {
  const { path } = useOrg();
  const invalidate = useInvalidateBalances();
  const submitKey = useSubmitKey();
  const advance = Math.max(0, -customer.balancePaise);
  const [amount, setAmount] = React.useState(paiseToInput(advance));
  const [method, setMethod] = React.useState<string>('cash');
  const [ref, setRef] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: (body: object) => api<CorrectionResponse>(path('payments/refunds'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: () => {
      invalidate();
      toast.success(t('Advance returned'));
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const paise = rupeesToPaise(amount);
        if (!paise) return setError(t('Enter a valid amount'));
        if (paise > advance) return setError(t('You are holding only {amount}', { amount: inr(advance) }));
        m.mutate({ customerId: customer.id, amountPaise: paise, method, externalReference: (method !== 'cash' && ref.trim()) || undefined });
      }}
    >
      <Field id="refund-amount" label={t('Amount returned')} hint={t('Advance held {amount}', { amount: inr(advance) })}>
        <Input id="refund-amount" inputMode="decimal" autoComplete="off" autoFocus className="num" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <Field id="refund-method" label={t('Method')}>
        <Select id="refund-method" value={method} onChange={(e) => setMethod(e.target.value)}>
          {PAYMENT_METHODS.map((p) => (
            <option key={p} value={p}>
              {tx(METHOD_LABELS[p])}
            </option>
          ))}
        </Select>
      </Field>
      {method !== 'cash' ? (
        <Field id="refund-ref" label={t('Reference number')} optional>
          <Input id="refund-ref" maxLength={80} autoComplete="off" value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
      ) : null}
      <FormError>{error}</FormError>
      <Button type="submit" size="lg" loading={m.isPending}>
        {t('Return advance')}
      </Button>
      <p className="text-center text-xs text-muted">{t('Record this only after you have given the money back.')}</p>
    </form>
  );
}
