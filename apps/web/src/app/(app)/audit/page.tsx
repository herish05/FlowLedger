'use client';

import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import type { AuditLogDto, Paginated } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { dateTime } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

function AuditList() {
  const { path, can } = useOrg();
  const [p, setP] = useListParams({});
  const q = useQuery({
    queryKey: ['audit', 'list', p.page],
    queryFn: () => api<Paginated<AuditLogDto>>(path('audit'), { query: { page: p.page, pageSize: 50 } }),
    enabled: can('audit.read'),
    placeholderData: (prev) => prev,
  });
  if (!can('audit.read')) return <p className="text-muted">{t('Your role cannot view the audit log.')}</p>;
  return (
    <div>
      <PageHeader title={t('Audit log')} description={t('Every financial change and sensitive action, who did it and when. Records cannot be edited or deleted.')} />
      <Card>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows rows={8} /> : null}
        {q.data && !q.data.items.length ? <EmptyState icon={<History className="size-5" />} title={t('No activity yet')} /> : null}
        {q.data?.items.length ? (
          <>
            <ol className="divide-y divide-line">
              {q.data.items.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
                  <div className="min-w-0">
                    <p className="text-sm">{a.summary}</p>
                    <p className="text-xs text-muted"><code className="text-[11px]">{a.action}</code> · {a.actorName ?? t('Unknown')}</p>
                  </div>
                  <time className="shrink-0 text-xs text-muted" dateTime={a.createdAt}>{dateTime(a.createdAt)}</time>
                </li>
              ))}
            </ol>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
    </div>
  );
}

export default function AuditPage() {
  return <Suspense><AuditList /></Suspense>;
}
