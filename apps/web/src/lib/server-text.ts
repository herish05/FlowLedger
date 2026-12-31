import { l, tx } from './i18n/translate';

/** Fixed sentences the API sends in English. Listed here so they get translated; keep in step with the API. */
export const SERVER_TEXT = [
  // packages/domain/src/cashflow.ts
  l('Starts from the actual cash and bank balance recorded in FlowLedger today.'),
  l('Assumes customers pay open udhaar on its expected payment date. Entries without a date are not included.'),
  l('Assumes supplier bills are paid on their due dates and recurring expenses on their scheduled dates.'),
  l('Overdue customer balances are excluded because their timing is unknown.'),
  l('Overdue supplier bills are excluded from the timeline; they are still owed.'),
  // apps/api reports.service.ts
  l('Udhaar entered without an invoice ({amount} in this period) is counted in receivables and collections, but not in sales or profit.'),
  l('Gross profit is not shown because some sold items have no cost price. Add cost prices to products to see it.'),
  l('Sales figures include GST. Gross profit uses sales without GST and the cost price recorded at the time of sale.'),
  // apps/api assistant.service.ts (the English question is what gets asked)
  l('How much money do customers owe me?'),
  l('Which customers have overdue balances?'),
  l('Which payment commitments are due today?'),
  l('How much cash may I receive next week?'),
  l('Which customers have the highest outstanding balances?'),
  l('How much money did I collect this month?'),
  l('Which supplier payments are approaching?'),
  l('Why is my cash balance decreasing?'),
  l('No invoices in this period.'),
  // apps/api cashflow.service.ts
  l('Customer collections'), l('Supplier payments'), l('Expenses'), l('Opening balance'), l('Customer udhaar due'), l('Supplier bills due'), l('Scheduled expenses'),
  // packages/contracts ROLE_LABELS
  l('Owner'), l('Administrator'), l('Accountant'), l('Manager'), l('Cashier'), l('Collection executive'), l('Read-only viewer'),
  // plan features (plans table)
  l('udhaar'), l('acknowledgements'), l('reminders'), l('statements'), l('voice'), l('invoices'), l('reports'), l('assistant'), l('portal'), l('priority support'),
];

/** Translate a sentence from the API. One ₹ amount in it becomes the {amount} placeholder. */
export function serverText(s: string): string {
  const amount = /₹[\d,]+(?:\.\d+)?/.exec(s)?.[0];
  return amount ? tx(s.replace(amount, '{amount}'), { amount }) : tx(s);
}
