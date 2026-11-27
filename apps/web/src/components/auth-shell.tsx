'use client';

import { t } from '@/lib/i18n';
import { LanguageSwitcher } from './language-switcher';
import { Logo } from './logo';

/** Sign-in / sign-up frame (client side so its text follows the chosen language). */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-navy-900 p-12 text-white lg:flex">
        <Logo inverted />
        <div className="max-w-md">
          <p className="text-3xl leading-tight font-semibold tracking-tight">{t('Trust people. Protect your money. Grow your business.')}</p>
          <ul className="mt-8 space-y-3 text-[15px] text-navy-100">
            <li>{t('Record udhaar in seconds — just a name and an amount.')}</li>
            <li>{t('Customers can confirm entries from a secure link. No app needed.')}</li>
            <li>{t('Partial payments, promises and polite reminders, all in one ledger.')}</li>
          </ul>
        </div>
        <p className="text-sm text-navy-100/70">{t('Your customers’ records stay private to your business.')}</p>
      </aside>
      <main className="flex items-center justify-center px-4 py-10 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center justify-between gap-2">
            <span className="lg:invisible"><Logo /></span>
            <LanguageSwitcher compact />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
