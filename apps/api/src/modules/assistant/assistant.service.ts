import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AssistantAnswerDto, AssistantFact, BusinessSummaryDto, CollectionDraftDto } from '@flowledger/contracts';
import {
  addDays,
  collectPaise,
  detectHorizonDays,
  detectIntent,
  detectPastPeriod,
  formatINR,
  formatLocalDate,
  unverifiedAmounts,
  type AssistantIntent,
} from '@flowledger/domain';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { ReportsService } from '../reports/reports.service';
import { LedgerService } from '../udhaar/ledger.service';
import { AssistantTools } from './assistant.tools';
import { ASSISTANT_LLM, AssistantLlmHolder } from './llm';

const rs = (p: unknown) => formatINR(Number(p ?? 0), { compactWhole: false });
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- tool results are plain JSON

export const SUGGESTIONS = [
  'How much money do customers owe me?',
  'Which customers have overdue balances?',
  'Which payment commitments are due today?',
  'How much cash may I receive next week?',
  'Which customers have the highest outstanding balances?',
  'How much money did I collect this month?',
  'Which supplier payments are approaching?',
  'Why is my cash balance decreasing?',
];

interface Det {
  intent: string;
  answer: string;
  facts: AssistantFact[];
  toolsUsed: { name: string; input: Record<string, unknown> }[];
}

@Injectable()
export class AssistantService {
  private readonly log = new Logger(AssistantService.name);

  constructor(
    private readonly db: DbService,
    private readonly tools: AssistantTools,
    private readonly reports: ReportsService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    @Inject(ASSISTANT_LLM) private readonly llm: AssistantLlmHolder,
  ) {}

  async ask(ctx: OrgContext, question: string): Promise<AssistantAnswerDto> {
    let notice: string | null = null;
    let result: AssistantAnswerDto | null = null;

    const llm = this.llm.current;
    if (llm) {
      try {
        const permitted = this.tools.all.filter((t) => ctx.permissions.has(t.permission));
        const r = await llm.answer(question, permitted, (name, input) => this.tools.run(ctx, name, input));
        // Guard: every amount in the AI's wording must be a figure a tool actually returned.
        const facts = collectPaise(r.calls.map((c) => c.result));
        const bad = unverifiedAmounts(r.text, facts);
        if (r.text && !bad.length) {
          result = {
            question,
            answer: r.text,
            mode: 'llm',
            intent: detectIntent(question),
            facts: [],
            toolsUsed: r.calls.map((c) => ({ name: c.name, input: c.input })),
            notice: null,
            suggestions: [],
          };
        } else {
          notice = 'The AI answer contained an amount FlowLedger could not verify, so the calculated answer is shown instead.';
          this.log.warn(`Discarded AI answer with unverified amounts: ${bad.join(', ')}`);
        }
      } catch (e) {
        this.log.warn(`AI assistant unavailable: ${(e as Error).message}`);
        notice = 'The AI assistant is unavailable right now, so the calculated answer is shown.';
      }
    }

    if (!result) {
      const det = await this.deterministic(ctx, question);
      result = { question, ...det, mode: 'deterministic', notice, suggestions: det.intent === 'unknown' ? SUGGESTIONS : [] };
    }

    await this.db.tx(ctx, (tx) =>
      this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'assistant.asked',
        entityType: 'assistant',
        entityId: ctx.orgId,
        summary: `Asked the assistant: ${question.slice(0, 120)}`,
        // Which records were read, not the answer text.
        metadata: { mode: result!.mode, intent: result!.intent, tools: result!.toolsUsed.map((t) => t.name), notice },
        ipHash: ctx.ipHash,
      }),
    );
    return result;
  }

  // ------------------------------------------------------------------ deterministic answers

  private async deterministic(ctx: OrgContext, question: string): Promise<Det> {
    const intent: AssistantIntent | 'customer' = detectIntent(question);
    const used: Det['toolsUsed'] = [];
    const call = async (name: string, input: Record<string, unknown> = {}): Promise<R> => {
      used.push({ name, input });
      return this.tools.run(ctx, name, input);
    };
    const denied = (r: R) => (r.error === 'not_permitted' ? (r.message as string) : null);
    const done = (i: string, answer: string, facts: AssistantFact[] = []): Det => ({ intent: i, answer, facts, toolsUsed: used });

    // A named customer takes precedence for balance-type questions ("how much does Rahul owe?").
    if (intent === 'receivables' || intent === 'overdue' || intent === 'unknown') {
      const named = await this.tools.customersNamedIn(ctx, question);
      if (named.length === 1) {
        const r = await call('customer_balance', { name: named[0]!.name });
        if (denied(r)) return done('customer', denied(r)!);
        if (r.found) {
          const parts = [
            r.balancePaise > 0
              ? `${r.customerName} owes ${rs(r.balancePaise)}.`
              : r.balancePaise < 0
                ? `${r.customerName} has an advance of ${rs(-r.balancePaise)} with you.`
                : `${r.customerName} owes nothing right now.`,
          ];
          if (r.overduePaise > 0) parts.push(`${rs(r.overduePaise)} of it is overdue.`);
          parts.push(r.lastPaymentDate ? `Last payment: ${rs(r.lastPaymentPaise)} on ${formatLocalDate(r.lastPaymentDate)}.` : 'No payment has been recorded yet.');
          return done('customer', parts.join(' '), [
            { label: 'Balance', value: rs(r.balancePaise), source: 'customer_balance' },
            { label: 'Overdue', value: rs(r.overduePaise), source: 'customer_balance' },
          ]);
        }
      } else if (named.length > 1) {
        return done('customer', `More than one customer matches: ${named.map((n) => n.name).join(', ')}. Please use the full name.`);
      }
    }

    switch (intent) {
      case 'receivables': {
        const r = await call('receivables_summary');
        if (denied(r)) return done(intent, denied(r)!);
        if (!r.outstandingPaise) return done(intent, 'No customer owes you anything right now.');
        return done(
          intent,
          `Customers owe you ${rs(r.outstandingPaise)} across ${r.customersWithBalance} customer${r.customersWithBalance === 1 ? '' : 's'}. ` +
            `${rs(r.overduePaise)} is overdue and ${rs(r.notYetDuePaise)} is not yet due.` +
            (r.advancesHeldPaise ? ` You also hold ${rs(r.advancesHeldPaise)} in customer advances.` : ''),
          [
            { label: 'Outstanding', value: rs(r.outstandingPaise), source: 'receivables_summary' },
            { label: 'Overdue', value: rs(r.overduePaise), source: 'receivables_summary' },
            { label: 'Not yet due', value: rs(r.notYetDuePaise), source: 'receivables_summary' },
          ],
        );
      }
      case 'overdue': {
        const r = await call('overdue_customers', { limit: 5 });
        if (denied(r)) return done(intent, denied(r)!);
        if (!r.count) return done(intent, 'No customer has an overdue balance. 👍');
        const lines = (r.customers as R[]).map((c) => `${c.customerName}: ${rs(c.overduePaise)} overdue (${c.daysOverdue} days)`);
        return done(intent, `${r.count} customer${r.count === 1 ? ' has' : 's have'} overdue balances. Most urgent first:\n${lines.join('\n')}`,
          (r.customers as R[]).map((c) => ({ label: c.customerName, value: rs(c.overduePaise), source: 'overdue_customers' })));
      }
      case 'top_outstanding': {
        const r = await call('top_outstanding', { limit: 5 });
        if (denied(r)) return done(intent, denied(r)!);
        if (!(r.customers as R[]).length) return done(intent, 'No customer owes you anything right now.');
        const lines = (r.customers as R[]).map((c, i) => `${i + 1}. ${c.customerName}: ${rs(c.balancePaise)} (${c.sharePct}% of all dues)`);
        return done(intent, `Highest outstanding balances (total ${rs(r.totalOutstandingPaise)}):\n${lines.join('\n')}`,
          (r.customers as R[]).map((c) => ({ label: c.customerName, value: rs(c.balancePaise), source: 'top_outstanding' })));
      }
      case 'promises_today': {
        const r = await call('promises_due');
        if (denied(r)) return done(intent, denied(r)!);
        const today = r.dueOnDate as R[];
        const earlier = r.earlierStillOpen as R[];
        if (!today.length && !earlier.length) return done(intent, 'No payment promises are due today.');
        const parts: string[] = [];
        if (today.length) parts.push(`Due today:\n${today.map((p) => `${p.customerName}: ${rs(p.promisedPaise)}`).join('\n')}`);
        else parts.push('No promises are due today.');
        if (earlier.length) parts.push(`Still open from earlier dates:\n${earlier.map((p) => `${p.customerName}: ${rs(p.promisedPaise)} (promised for ${formatLocalDate(p.promisedDate)})`).join('\n')}`);
        return done(intent, parts.join('\n\n'), today.map((p) => ({ label: p.customerName, value: rs(p.promisedPaise), source: 'promises_due' })));
      }
      case 'expected_collections': {
        const days = detectHorizonDays(question);
        const r = await call('expected_collections', { days });
        if (denied(r)) return done(intent, denied(r)!);
        const top = (r.largestExpected as R[]).slice(0, 3).map((u) => `${u.label} ${rs(u.amountPaise)} on ${formatLocalDate(u.date)}`);
        return done(
          intent,
          `You may receive about ${rs(r.expectedInPaise)} between ${formatLocalDate(r.from)} and ${formatLocalDate(r.to)}. This is expected, not received: it counts dues falling in that period and promised payments.` +
            (r.overdueReceivablesNotCountedPaise ? ` ${rs(r.overdueReceivablesNotCountedPaise)} that is already overdue is not counted.` : '') +
            (top.length ? `\nLargest: ${top.join('; ')}.` : ''),
          [
            { label: 'Expected in', value: rs(r.expectedInPaise), source: 'expected_collections' },
            { label: 'Overdue (not counted)', value: rs(r.overdueReceivablesNotCountedPaise), source: 'expected_collections' },
          ],
        );
      }
      case 'collected': {
        const p = detectPastPeriod(question, this.ledger.today(ctx));
        const r = await call('collections', { from: p.from, to: p.to });
        if (denied(r)) return done(intent, denied(r)!);
        const methods = (r.byMethod as R[]).map((m) => `${String(m.method).replace('_', ' ').toUpperCase()} ${rs(m.amountPaise)}`);
        return done(
          intent,
          `You collected ${rs(r.collectedPaise)} ${p.label} from ${r.payments} payment${r.payments === 1 ? '' : 's'}${methods.length ? ` (${methods.join(', ')})` : ''}.`,
          [{ label: `Collected ${p.label}`, value: rs(r.collectedPaise), source: 'collections' }],
        );
      }
      case 'supplier_dues': {
        const r = await call('supplier_dues', { days: 14 });
        if (denied(r)) return done(intent, denied(r)!);
        const bills = (r.bills as R[]).map((b) => `${b.supplierName}: ${rs(b.openPaise)} due ${formatLocalDate(b.dueDate)}`);
        return done(
          intent,
          `You owe suppliers ${rs(r.totalPayablePaise)} in total. ${rs(r.overduePaise)} is overdue and ${rs(r.dueWithinPeriodPaise)} falls due in the next 14 days.` +
            (bills.length ? `\n${bills.join('\n')}` : ''),
          [
            { label: 'Total payable', value: rs(r.totalPayablePaise), source: 'supplier_dues' },
            { label: 'Due in 14 days', value: rs(r.dueWithinPeriodPaise), source: 'supplier_dues' },
          ],
        );
      }
      case 'cash_trend': {
        const r = await call('cash_movement');
        if (denied(r)) return done(intent, denied(r)!);
        const cur = r.last30Days as R;
        const prev = r.previous30Days as R;
        const net = cur.inPaise - cur.outPaise;
        const parts = [
          `In the last 30 days ${rs(cur.inPaise)} came in and ${rs(cur.outPaise)} went out, so cash and bank ${net < 0 ? 'fell' : 'rose'} by ${rs(Math.abs(net))}.`,
        ];
        const outs = (cur.bySource as R[]).filter((s) => s.outPaise > 0).sort((a, b) => b.outPaise - a.outPaise).slice(0, 3);
        if (outs.length) parts.push(`Biggest outflows: ${outs.map((s) => `${s.label} ${rs(s.outPaise)}`).join(', ')}.`);
        if (prev.inPaise > cur.inPaise) parts.push(`Money coming in was lower than the 30 days before (${rs(prev.inPaise)}).`);
        if (cur.outPaise > prev.outPaise) parts.push(`Spending was higher than the 30 days before (${rs(prev.outPaise)}).`);
        if (!r.openingBalanceSet) parts.push('Tip: set your opening cash and bank balance for exact balances.');
        return done(intent, parts.join(' '), [
          { label: 'In (30 days)', value: rs(cur.inPaise), source: 'cash_movement' },
          { label: 'Out (30 days)', value: rs(cur.outPaise), source: 'cash_movement' },
        ]);
      }
      case 'sales': {
        const p = detectPastPeriod(question, this.ledger.today(ctx));
        const r = await call('sales_summary', { from: p.from, to: p.to });
        if (denied(r)) return done(intent, denied(r)!);
        const gp = r.grossProfit as R;
        return done(
          intent,
          `Net sales ${p.label}: ${rs(r.netPaise)} from ${r.invoices} invoice${r.invoices === 1 ? '' : 's'} (cash ${rs(r.cashPaise)}, credit ${rs(r.creditPaise)}).` +
            (gp.available ? ` Gross profit ${rs(gp.grossProfitPaise)} (${gp.marginPct}% margin).` : ` Gross profit is not shown: ${gp.reason}`),
          [{ label: `Net sales ${p.label}`, value: rs(r.netPaise), source: 'sales_summary' }],
        );
      }
      default:
        return done(
          'unknown',
          'I can answer questions about money owed to you, overdue customers, promises, expected collections, collections, supplier payments, cash movement and sales. Try one of the suggestions.',
        );
    }
  }

  // ------------------------------------------------------------------ collection message drafts

  /** A polite, factual reminder draft. Never sent from here: the shopkeeper reviews it and sends it. */
  async collectionDraft(ctx: OrgContext, customerId: string, opts: { language?: 'en' | 'hi' | 'pa'; tone: 'friendly' | 'firm' }): Promise<CollectionDraftDto> {
    const today = this.ledger.today(ctx);
    const row = await this.db.tx(ctx, async (tx) => {
      const [r] = (
        await tx.execute<Record<string, string | boolean | null>>(sql`
          select c.id, c.name, c.phone, c.contact_consent, c.preferred_language, c.reminders_opted_out_at is not null as opted_out, o.name as shop,
            coalesce((select sum(case when kind = 'reversal' then -amount_paise else amount_paise end) from credit_transactions where customer_id = c.id), 0)
            - coalesce((select sum(amount_paise) from payments where customer_id = c.id and verification_status = 'verified'), 0) as balance,
            (select min(ct.due_date)::text from credit_transactions ct where ct.customer_id = c.id and ct.status = 'posted'
               and ct.kind in ('udhaar', 'opening_balance') and ct.due_date < ${today}
               and ct.amount_paise > coalesce((select sum(pa.amount_paise) from payment_allocations pa where pa.credit_transaction_id = ct.id and pa.voided_at is null), 0)) as oldest_due,
            (select count(*) from customer_disputes d where d.customer_id = c.id and d.status in ('open', 'under_review'))::int as disputes
          from customers c join organizations o on o.id = c.org_id
          where c.org_id = ${ctx.orgId} and c.id = ${customerId}`)
      ).rows;
      return r;
    });
    if (!row) throw notFound('Customer');
    const balance = Number(row.balance ?? 0);
    if (balance <= 0) throw invalidState('This customer has nothing to pay, so there is nothing to remind them about');
    if (Number(row.disputes) > 0 && opts.tone === 'firm') {
      throw new AppError('INVALID_STATE', 409, 'This customer has an open dispute. Resolve it before sending a firm reminder.');
    }
    const language = (opts.language ?? (row.preferred_language as 'en' | 'hi' | 'pa')) || 'en';
    const name = String(row.name);
    const shop = String(row.shop);
    const amount = rs(balance);
    const since = row.oldest_due ? formatLocalDate(String(row.oldest_due)) : null;
    const by = formatLocalDate(addDays(today, 3));
    const t = {
      en: {
        friendly: `Namaste ${name} ji, a gentle reminder from ${shop}: your pending balance is ${amount}${since ? `, due since ${since}` : ''}. Please pay whenever convenient. If anything looks wrong, just reply and we will check. Thank you!`,
        firm: `Dear ${name} ji, your balance of ${amount} with ${shop}${since ? ` has been due since ${since}` : ' is pending'}. Please clear it by ${by}, or tell us when you can pay. If you see a mistake, reply and we will check. Thank you.`,
      },
      hi: {
        friendly: `नमस्ते ${name} जी, ${shop} की ओर से याद दिलाना है: आपका बकाया ${amount} है${since ? ` (${since} से देय)` : ''}। सुविधा अनुसार भुगतान कर दें। कोई गलती लगे तो बताइए, हम जाँच करेंगे। धन्यवाद!`,
        firm: `${name} जी, ${shop} में आपका ${amount} बकाया${since ? ` ${since} से देय` : ''} है। कृपया ${by} तक भुगतान करें या बताएं कि कब कर पाएंगे। कोई गलती हो तो बताइए। धन्यवाद।`,
      },
      pa: {
        friendly: `ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ${name} ਜੀ, ${shop} ਵੱਲੋਂ ਯਾਦ ਕਰਵਾਉਣਾ ਹੈ: ਤੁਹਾਡਾ ਬਕਾਇਆ ${amount} ਹੈ${since ? ` (${since} ਤੋਂ)` : ''}। ਸਹੂਲਤ ਮੁਤਾਬਕ ਭੁਗਤਾਨ ਕਰ ਦਿਓ। ਕੋਈ ਗਲਤੀ ਲੱਗੇ ਤਾਂ ਦੱਸੋ, ਅਸੀਂ ਜਾਂਚ ਕਰਾਂਗੇ। ਧੰਨਵਾਦ!`,
        firm: `${name} ਜੀ, ${shop} ਵਿੱਚ ਤੁਹਾਡਾ ${amount} ਬਕਾਇਆ${since ? ` ${since} ਤੋਂ` : ''} ਬਾਕੀ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ${by} ਤੱਕ ਭੁਗਤਾਨ ਕਰੋ ਜਾਂ ਦੱਸੋ ਕਦੋਂ ਕਰ ਸਕੋਗੇ। ਕੋਈ ਗਲਤੀ ਹੋਵੇ ਤਾਂ ਦੱਸੋ। ਧੰਨਵਾਦ।`,
      },
    }[language][opts.tone];

    const cannot = !row.phone ? 'No phone number saved' : !row.contact_consent ? 'The customer has not agreed to be contacted' : row.opted_out ? 'The customer opted out of reminders' : null;
    return {
      customerId,
      customerName: name,
      language,
      tone: opts.tone,
      message: t,
      facts: [
        { label: 'Balance', value: amount, source: 'ledger' },
        ...(since ? [{ label: 'Due since', value: since, source: 'ledger' }] : []),
      ],
      requiresReview: true,
      canSend: cannot === null,
      cannotSendReason: cannot,
    };
  }

  // ------------------------------------------------------------------ business summary

  async summary(ctx: OrgContext, q: { from?: string; to?: string }): Promise<BusinessSummaryDto> {
    const a = await this.reports.analytics(ctx, q);
    const aging = await this.reports.receivablesAging(ctx);
    const points: string[] = [];
    points.push(`Sales: ${rs(a.sales.netPaise)} net from ${a.sales.invoices} invoice${a.sales.invoices === 1 ? '' : 's'} (cash ${rs(a.sales.cashPaise)}, credit ${rs(a.sales.creditPaise)}).`);
    points.push(`Customers owe ${rs(a.receivables.outstandingPaise)}, of which ${rs(a.receivables.overduePaise)} is overdue.`);
    if (a.collectionRatePct !== null) points.push(`Collection rate ${a.collectionRatePct}% (collected ÷ what was due in the period).`);
    if (a.dsoDays !== null) points.push(`On average customers take about ${a.dsoDays} days to pay (DSO).`);
    if (a.concentration.top5SharePct !== null && a.concentration.top[0]) {
      points.push(`Top 5 customers hold ${a.concentration.top5SharePct}% of dues; the largest is ${a.concentration.top[0].customerName} (${rs(a.concentration.top[0].balancePaise)}).`);
    }
    if (a.supplierObligations.outstandingPaise) points.push(`You owe suppliers ${rs(a.supplierObligations.outstandingPaise)}; ${rs(a.supplierObligations.dueNext30DaysPaise)} is due within 30 days.`);
    if (a.expensesPaise) points.push(`Expenses in the period: ${rs(a.expensesPaise)}.`);
    points.push(
      a.grossProfit.available
        ? `Gross profit ${rs(a.grossProfit.grossProfitPaise ?? 0)} (${a.grossProfit.marginPct}% margin on sales without GST).`
        : `Gross profit not shown: ${a.grossProfit.reason}`,
    );
    const urgent = aging.customers.find((c) => c.priorityScore > 0);
    if (urgent) points.push(`Collect first from ${urgent.customerName} (${rs(urgent.totalPaise)}): ${urgent.priorityReasons.join('; ')}.`);
    return {
      from: a.from,
      to: a.to,
      headline: `${formatLocalDate(a.from)} – ${formatLocalDate(a.to)}: ${rs(a.sales.netPaise)} sales, ${rs(a.receivables.outstandingPaise)} to collect.`,
      points: [...points, ...a.notes],
      facts: [
        { label: 'Net sales', value: rs(a.sales.netPaise), source: 'analytics' },
        { label: 'Outstanding', value: rs(a.receivables.outstandingPaise), source: 'analytics' },
        { label: 'Overdue', value: rs(a.receivables.overduePaise), source: 'analytics' },
      ],
    };
  }
}

