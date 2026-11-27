'use client';

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { useOrg } from '@/lib/session';
import { SaleForm } from '@/components/sale-form';
import { NoAccess, PageHeader } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

export default function NewSalePage() {
  const { can } = useOrg();
  if (!can('sales.create')) return <NoAccess what="sales" />;
  return (
    <div>
      {can('sales.read') ? (
        <Link href="/sales" className="mb-2 inline-flex items-center gap-1 text-sm font-medium text-navy-700 hover:underline">
          <ChevronLeft className="size-4" aria-hidden /> {t('Invoices')}
        </Link>
      ) : null}
      <PageHeader title={t('New sale')} description={t("Cash or credit. A credit sale is added to the customer's udhaar.")} />
      <SaleForm />
    </div>
  );
}
