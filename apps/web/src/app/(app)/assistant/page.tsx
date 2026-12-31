'use client';

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bot, Calculator, ChevronDown, Info, Lock, Send, Sparkles } from 'lucide-react';
import type { AssistantAnswerDto, BusinessSummaryDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { serverText } from '@/lib/server-text';
import { useOrg } from '@/lib/session';
import { cn, date } from '@/lib/utils';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { Card, CardHeader, ErrorPanel, NoAccess, PageHeader, Skeleton } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

interface Turn {
  id: number;
  question: string;
  answer?: AssistantAnswerDto;
  error?: string;
}

const TOOL_LABELS: Record<string, string> = {
  receivables_summary: l('Receivables summary'),
  overdue_customers: l('Overdue customers'),
  top_outstanding: l('Highest balances'),
  promises_due: l('Payment promises'),
  expected_collections: l('Cash-flow forecast'),
  collections: l('Collections report'),
  supplier_dues: l('Supplier dues'),
  cash_movement: l('Cash and bank movement'),
  sales_summary: l('Sales report'),
  customer_balance: l('Customer ledger'),
};

export default function AssistantPage() {
  const { can } = useOrg();
  if (!can('reports.read')) return <NoAccess />;
  return <Assistant />;
}

function Assistant() {
  const { path } = useOrg();
  const [turns, setTurns] = React.useState<Turn[]>([]);
  const [question, setQuestion] = React.useState('');
  const endRef = React.useRef<HTMLDivElement>(null);
  const nextId = React.useRef(1);
  const suggestions = useQuery({ queryKey: ['assistant', 'suggestions'], queryFn: () => api<{ suggestions: string[] }>(path('assistant/suggestions')), staleTime: Infinity });

  const ask = useMutation({
    mutationFn: ({ q }: { q: string; id: number }) => api<AssistantAnswerDto>(path('assistant/ask'), { method: 'POST', body: { question: q } }),
    onSuccess: (answer, { id }) => setTurns((t) => t.map((x) => (x.id === id ? { ...x, answer } : x))),
    onError: (e, { id }) => setTurns((t) => t.map((x) => (x.id === id ? { ...x, error: errorMessage(e) } : x))),
  });

  React.useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const submit = (q: string) => {
    const text = q.trim();
    if (text.length < 3 || ask.isPending) return;
    const id = nextId.current++;
    setTurns((t) => [...t, { id, question: text }]);
    setQuestion('');
    ask.mutate({ q: text, id });
  };

  return (
    <div className="max-w-3xl">
      <PageHeader
        title={t('Ask FlowLedger')}
        description={t('Questions about your money, answered from your own records.')}
      />
      <p className="mb-4 flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted">
        <Lock className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />
        {t('Read-only: the assistant looks at your reports and never records, changes or sends anything. Every amount comes from FlowLedger’s calculations.')}
      </p>

      <BusinessSummary />

      <Card className="mt-6">
        <div className="flex min-h-[280px] flex-col gap-5 p-4 sm:p-5" aria-live="polite">
          {!turns.length ? (
            <div className="flex flex-col items-center py-6 text-center">
              <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-navy-50 text-navy-700"><Bot className="size-6" aria-hidden /></div>
              <p className="font-semibold">{t('What would you like to know?')}</p>
              <p className="mt-1 text-sm text-muted">{t('Ask in English, Hindi or Punjabi, or tap a question below.')}</p>
            </div>
          ) : (
            turns.map((t) => <TurnView key={t.id} turn={t} />)
          )}
          <div ref={endRef} />
        </div>
        <div className="border-t border-line p-3 sm:p-4">
          {suggestions.data ? (
            <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
              {suggestions.data.suggestions.map((s) => (
                <button key={s} type="button" onClick={() => submit(s)} disabled={ask.isPending}
                  className="shrink-0 rounded-full border border-line px-3 py-1.5 text-sm whitespace-nowrap text-ink hover:bg-navy-50 disabled:opacity-50">
                  {serverText(s)}
                </button>
              ))}
            </div>
          ) : null}
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); submit(question); }}>
            <label htmlFor="ask" className="sr-only">{t('Your question')}</label>
            <Textarea
              id="ask"
              rows={1}
              maxLength={500}
              className="min-h-11 flex-1 resize-none py-2.5"
              placeholder={t('e.g. How much does Rahul owe?')}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit(question);
                }
              }}
            />
            <Button type="submit" size="icon" aria-label={t('Ask')} loading={ask.isPending} disabled={question.trim().length < 3}><Send /></Button>
          </form>
        </div>
      </Card>
    </div>
  );
}

function TurnView({ turn }: { turn: Turn }) {
  const [open, setOpen] = React.useState(false);
  const a = turn.answer;
  return (
    <div className="flex flex-col gap-2">
      <div className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-navy-900 px-4 py-2.5 text-[15px] text-white">{turn.question}</div>
      {turn.error ? (
        <p role="alert" className="max-w-[90%] rounded-2xl rounded-bl-md bg-danger-soft px-4 py-2.5 text-sm text-danger">{turn.error}</p>
      ) : !a ? (
        <div className="w-2/3 max-w-sm" aria-label={t('Working on it')}><Skeleton className="h-16 w-full" /></div>
      ) : (
        <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-line bg-canvas px-4 py-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {a.mode === 'llm'
              ? <Badge tone="info" icon={<Sparkles aria-hidden />}>{t('Worded by AI from FlowLedger data')}</Badge>
              : <Badge tone="neutral" icon={<Calculator aria-hidden />}>{t('Calculated by FlowLedger')}</Badge>}
          </div>
          <p className="text-[15px] whitespace-pre-line text-ink">{a.answer}</p>
          {a.notice ? (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-pending"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{a.notice}</p>
          ) : null}
          {a.facts.length || a.toolsUsed.length ? (
            <div className="mt-3 border-t border-line pt-2">
              <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 text-xs font-medium text-navy-700">
                {t('How this was calculated')} <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
              </button>
              {open ? (
                <div className="mt-2 space-y-2 text-xs">
                  {a.facts.length ? (
                    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                      {a.facts.map((f, i) => (
                        <React.Fragment key={`${f.label}-${i}`}>
                          <dt className="text-muted">{f.label} <span className="text-subtle">· {tx(TOOL_LABELS[f.source] ?? f.source)}</span></dt>
                          <dd className="num text-right font-medium">{f.value}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                  ) : null}
                  {a.toolsUsed.length ? (
                    <p className="text-muted">
                      {t('Looked at:')} {a.toolsUsed.map((t) => {
                        const args = Object.entries(t.input).map(([k, v]) => `${k} ${String(v)}`).join(', ');
                        return `${tx(TOOL_LABELS[t.name] ?? t.name)}${args ? ` (${args})` : ''}`;
                      }).join('; ')}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function BusinessSummary() {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['assistant', 'summary'], queryFn: () => api<BusinessSummaryDto>(path('assistant/summary')) });
  return (
    <Card>
      <CardHeader title={t('This month at a glance')} description={q.data ? `${date(q.data.from)} – ${date(q.data.to)}` : undefined} />
      <div className="px-5 pb-5">
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {!q.data && !q.error ? <Skeleton className="h-24 w-full" /> : null}
        {q.data ? (
          <>
            <p className="font-medium text-ink">{q.data.headline}</p>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted marker:text-subtle">
              {q.data.points.map((p, i) => <li key={i}>{p}</li>)}
            </ul>
          </>
        ) : null}
      </div>
    </Card>
  );
}
