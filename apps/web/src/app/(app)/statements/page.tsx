'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { Plus } from 'lucide-react';
import { useOrg } from '@/lib/session';
import { useListParams } from '@/lib/use-list-params';
import { GenerateStatementForm, StatementDetail, StatementsList } from '@/components/statements';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Card, NoAccess, PageHeader } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

function StatementsView() {
  const { can, settings } = useOrg();
  const [p, setP] = useListParams({ open: '', customerId: '' });
  const [generating, setGenerating] = React.useState(false);
  if (!can('udhaar.read')) return <NoAccess what="statements" />;
  return (
    <div>
      <PageHeader
        title={t('Statements')}
        description={
          settings?.monthlyStatementsEnabled
            ? t('Monthly statements are generated automatically at the start of each month. You can also generate one for any period.')
            : t('Generate an account statement for any customer and period. Turn on automatic monthly statements in Settings.')
        }
        actions={
          can('customers.write') ? (
            <Button onClick={() => setGenerating(true)}>
              <Plus /> {t('Generate statement')}
            </Button>
          ) : null
        }
      />
      <Card>
        {p.customerId ? (
          <div className="border-b border-line p-3">
            <Button size="sm" variant="ghost" onClick={() => setP({ customerId: '' })}>{t('Showing one customer · clear')}</Button>
          </div>
        ) : null}
        <StatementsList
          customerId={p.customerId || undefined}
          page={p.page}
          onPage={(page) => setP({ page })}
          onOpen={(id) => setP({ open: id, page: p.page })}
          emptyAction={can('customers.write') ? <Button onClick={() => setGenerating(true)}>{t('Generate a statement')}</Button> : undefined}
        />
      </Card>
      <Dialog open={generating} onOpenChange={setGenerating}>
        <DialogContent title={t('Generate statement')} description={t('Opening balance, every entry in the period and the closing balance.')}>
          {generating ? (
            <GenerateStatementForm
              onCreated={(s) => {
                setGenerating(false);
                setP({ open: s.id });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={!!p.open} onOpenChange={(o) => !o && setP({ open: '', page: p.page })}>
        {p.open ? <StatementDetail id={p.open} /> : null}
      </Dialog>
    </div>
  );
}

export default function StatementsPage() {
  return (
    <Suspense>
      <StatementsView />
    </Suspense>
  );
}
