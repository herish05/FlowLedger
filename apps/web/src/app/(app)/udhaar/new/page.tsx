'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { UdhaarForm } from '@/components/udhaar-form';
import { Card } from '@/components/ui/misc';
import { useOrg } from '@/lib/session';
import { t } from '@/lib/i18n/translate';

function NewUdhaar() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = useOrg();
  if (!can('udhaar.create')) return <p className="text-muted">{t('Your role cannot record udhaar.')}</p>;
  return (
    <div className="mx-auto max-w-lg">
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">{t('Add udhaar')}</h1>
      <Card className="p-5">
        <UdhaarForm initialCustomerId={params.get('customerId')} onDone={() => router.push('/udhaar')} />
      </Card>
    </div>
  );
}

export default function NewUdhaarPage() {
  return (
    <Suspense>
      <NewUdhaar />
    </Suspense>
  );
}
