/**
 * FUTURE integration boundary for official credit bureau reporting. Deliberately NOT implemented.
 *
 * FlowLedger must not send merchant debt records to CIBIL or any credit information company until:
 *  - specialist Indian regulatory legal advice confirms whether the credit activity is reportable credit;
 *  - a regulated reporting partner / legal eligibility (membership, contracts) is established;
 *  - consent, accuracy, correction and grievance processes meet the applicable requirements;
 *  - reporting formats and data quality are validated, and security/contract reviews are complete.
 * See docs/product/TRUSTSCORE.md.
 */
export interface CreditBureauReporter {
  readonly name: string;
  /** Would submit consented, verified repayment records for one customer. */
  report(input: { customerRef: string; consentId: string; records: unknown[] }): Promise<{ accepted: boolean; reference: string }>;
}

export class DisabledBureauReporter implements CreditBureauReporter {
  readonly name = 'disabled';
  async report(): Promise<never> {
    throw new Error('Credit bureau reporting is not enabled. It requires a legal basis and an authorised reporting partner.');
  }
}
