import Link from 'next/link';
import { t } from '@/lib/i18n/translate';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-5xl font-semibold text-navy-900">404</p>
      <p className="font-medium">{t('This page doesn’t exist.')}</p>
      <Link href="/" className="mt-2 text-sm font-medium text-navy-700 hover:underline">{t('Go to FlowLedger')}</Link>
    </div>
  );
}
