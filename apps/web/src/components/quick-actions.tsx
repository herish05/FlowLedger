'use client';

import * as React from 'react';
import { Dialog, DialogContent } from './ui/dialog';
import { UdhaarForm } from './udhaar-form';
import { PaymentForm } from './payment-form';
import { PromiseForm } from './customer-forms';
import { BillForm, ExpenseForm, SupplierPaymentForm } from './money-out-forms';
import { VoiceEntry } from './voice-entry';
import { t } from '@/lib/i18n/translate';

type Kind = 'udhaar' | 'payment' | 'promise' | 'bill' | 'supplierPayment' | 'expense' | 'voice';
type Action = { kind: Kind; customerId?: string | null; supplierId?: string | null; nonce: number } | null;

interface QuickActions {
  openUdhaar: (customerId?: string | null) => void;
  openPayment: (customerId?: string | null) => void;
  openPromise: (customerId?: string | null) => void;
  openBill: (supplierId?: string | null) => void;
  openSupplierPayment: (supplierId?: string | null) => void;
  openExpense: () => void;
  openVoice: () => void;
}

const Ctx = React.createContext<QuickActions | null>(null);

/** Global quick-entry dialogs (udhaar, payment, promise, bill, supplier payment, expense), usable from any screen. */
export function QuickActionsProvider({ children }: { children: React.ReactNode }) {
  const [action, setAction] = React.useState<Action>(null);
  const value = React.useMemo<QuickActions>(
    () => ({
      openUdhaar: (customerId) => setAction({ kind: 'udhaar', customerId, nonce: Date.now() }),
      openPayment: (customerId) => setAction({ kind: 'payment', customerId, nonce: Date.now() }),
      openPromise: (customerId) => setAction({ kind: 'promise', customerId, nonce: Date.now() }),
      openBill: (supplierId) => setAction({ kind: 'bill', supplierId, nonce: Date.now() }),
      openSupplierPayment: (supplierId) => setAction({ kind: 'supplierPayment', supplierId, nonce: Date.now() }),
      openExpense: () => setAction({ kind: 'expense', nonce: Date.now() }),
      openVoice: () => setAction({ kind: 'voice', nonce: Date.now() }),
    }),
    [],
  );
  const close = () => setAction(null);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Dialog open={action?.kind === 'udhaar'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Add udhaar')} description={t('Record credit given to a customer.')}>
          {action?.kind === 'udhaar' ? <UdhaarForm key={action.nonce} initialCustomerId={action.customerId} onDone={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'payment'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Record payment')} description={t('Money received from a customer.')}>
          {action?.kind === 'payment' ? <PaymentForm key={action.nonce} initialCustomerId={action.customerId} onDone={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'promise'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Add payment promise')} description={t('When the customer says they will pay.')}>
          {action?.kind === 'promise' ? <PromiseForm key={action.nonce} initialCustomerId={action.customerId} onSaved={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'bill'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Record supplier bill')} description={t('A purchase on credit — what you now owe the supplier.')}>
          {action?.kind === 'bill' ? <BillForm key={action.nonce} initialSupplierId={action.supplierId} onDone={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'supplierPayment'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Pay supplier')} description={t('Money you paid to a supplier.')}>
          {action?.kind === 'supplierPayment' ? <SupplierPaymentForm key={action.nonce} initialSupplierId={action.supplierId} onDone={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'expense'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Add expense')} description={t('Money spent on running the business.')}>
          {action?.kind === 'expense' ? <ExpenseForm key={action.nonce} onDone={close} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={action?.kind === 'voice'} onOpenChange={(o) => !o && close()}>
        <DialogContent title={t('Speak udhaar')} description={t('Say it in Punjabi, Hindi or English. You check everything before it is saved.')}>
          {action?.kind === 'voice' ? (
            <VoiceEntry
              key={action.nonce}
              onDone={close}
              onOpenPayment={(customerId) => setAction({ kind: 'payment', customerId, nonce: Date.now() })}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  );
}

export function useQuickActions(): QuickActions {
  const ctx = React.useContext(Ctx);
  if (!ctx) throw new Error('useQuickActions must be used inside QuickActionsProvider');
  return ctx;
}
