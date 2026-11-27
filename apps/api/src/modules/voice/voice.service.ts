import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import {
  createUdhaarSchema,
  voiceConfirmSchema,
  voiceParseSchema,
  type CreateUdhaarResponse,
  type VoiceSessionDto,
} from '@flowledger/contracts';
import { customerBalance, customers, voiceEntrySessions, type TenantTx } from '@flowledger/database';
import { addDays, formatINR, localDateInZone, matchCustomers, parseVoiceCommand, type VoiceParseResult } from '@flowledger/domain';
import type { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { UdhaarService } from '../udhaar/udhaar.service';
import { ACCEPTED_AUDIO, MAX_AUDIO_BYTES, SPEECH_PROVIDER, type SpeechLanguage, type SpeechProvider } from './speech';

const DRAFT_TTL_MS = 15 * 60 * 1000;

/** On a replayed (duplicate) confirmation no new credit check runs, so creditCheck is null. */
export type VoiceConfirmResult = Omit<CreateUdhaarResponse, 'creditCheck'> & {
  creditCheck: CreateUdhaarResponse['creditCheck'] | null;
  replayed: boolean;
  sessionId: string;
};
type Session = typeof voiceEntrySessions.$inferSelect;
type Draft = VoiceSessionDto['draft'];

const ISSUE_PROMPTS: Record<string, string> = {
  customer_missing: 'Which customer is this for?',
  amount_missing: 'What is the amount?',
  amount_ambiguous: 'More than one amount was heard. Pick the right one.',
  amount_unclear: 'The amount was not clear. Please check it.',
  type_unclear: 'Is this udhaar (credit) or a payment received?',
  type_conflict: 'Both udhaar and payment words were heard. Please check.',
};

@Injectable()
export class VoiceService {
  constructor(
    private readonly db: DbService,
    private readonly udhaar: UdhaarService,
    private readonly audit: AuditService,
    @Inject(SPEECH_PROVIDER) private readonly speech: SpeechProvider,
  ) {}

  /** Audio is transcribed in memory and discarded; it is never written to disk or the database. */
  async transcribe(audio: Buffer | undefined, mimeType: string | undefined, language: SpeechLanguage): Promise<{ transcript: string; provider: string }> {
    const mime = (mimeType ?? '').split(';')[0]!.trim().toLowerCase();
    if (!ACCEPTED_AUDIO.includes(mime as (typeof ACCEPTED_AUDIO)[number])) {
      throw new AppError('VALIDATION_FAILED', 415, 'Unsupported audio format');
    }
    if (!audio?.length) throw new AppError('VALIDATION_FAILED', 400, 'No audio was received');
    if (audio.length > MAX_AUDIO_BYTES) throw new AppError('VALIDATION_FAILED', 413, 'Recording is too long. Keep it under about 30 seconds.');
    const { transcript } = await this.speech.transcribe(audio, mime, language);
    return { transcript: transcript.slice(0, 500), provider: this.speech.name };
  }

  private toDto(s: Session): VoiceSessionDto {
    return {
      id: s.id,
      language: s.language,
      transcript: s.transcript,
      status: s.status,
      expiresAt: s.expiresAt.toISOString(),
      draft: s.draft as Draft,
      creditTransactionId: s.creditTransactionId,
    };
  }

  /** Turn a transcript into a reviewable draft. Never touches the ledger. */
  parse(ctx: OrgContext, input: z.output<typeof voiceParseSchema>): Promise<VoiceSessionDto> {
    return this.db.tx(ctx, async (tx) => {
      const parsed: VoiceParseResult = parseVoiceCommand(input.transcript, input.language);
      const today = localDateInZone(new Date(), ctx.timezone);
      let matches: Draft['customerMatches'] = [];
      let selected: string | null = null;
      let requiresSelection = true;
      if (parsed.customerQuery) {
        const list = await tx
          .select({ id: customers.id, name: customers.name })
          .from(customers)
          .where(and(eq(customers.orgId, ctx.orgId), isNull(customers.archivedAt)));
        const m = matchCustomers(parsed.customerQuery, list);
        selected = m.selectedId;
        requiresSelection = m.requiresSelection;
        matches = [];
        for (const c of m.matches) matches.push({ id: c.id, name: c.name, score: c.score, balancePaise: await customerBalance(tx, ctx.orgId, c.id) });
      }
      const prompts = parsed.issues.map((i) => ISSUE_PROMPTS[i] ?? i);
      if (parsed.customerQuery && requiresSelection) {
        prompts.unshift(matches.length ? `Choose the right customer for "${parsed.customerQuery}".` : `No customer named "${parsed.customerQuery}" was found. Choose or add one.`);
      }
      if (parsed.transactionType === 'payment') {
        prompts.push('This sounds like a payment received. Voice entry records udhaar only; use "Receive payment" for this.');
      }
      const draft: Draft = {
        customerQuery: parsed.customerQuery,
        customerMatches: matches,
        selectedCustomerId: selected,
        requiresCustomerSelection: requiresSelection,
        amountPaise: parsed.amountPaise,
        amountCandidates: parsed.amountCandidates,
        transactionType: parsed.transactionType,
        description: parsed.description ?? 'Udhaar (voice entry)',
        dueDate: parsed.dueInDays !== null ? addDays(today, parsed.dueInDays) : null,
        items: parsed.items,
        confidence: parsed.confidence,
        issues: parsed.issues,
        prompts,
      };
      const [s] = await tx
        .insert(voiceEntrySessions)
        .values({
          orgId: ctx.orgId,
          userId: ctx.userId,
          language: input.language,
          source: input.source,
          transcript: input.transcript,
          draft,
          expiresAt: new Date(Date.now() + DRAFT_TTL_MS),
        })
        .returning();
      return this.toDto(s!);
    });
  }

  private async lock(tx: TenantTx, ctx: OrgContext, id: string): Promise<Session> {
    const [s] = await tx
      .select()
      .from(voiceEntrySessions)
      .where(and(eq(voiceEntrySessions.orgId, ctx.orgId), eq(voiceEntrySessions.id, id)))
      .for('update');
    // Drafts are private to the person who spoke them.
    if (!s || s.userId !== ctx.userId) throw notFound('Voice draft');
    return s;
  }

  get(ctx: OrgContext, id: string): Promise<VoiceSessionDto> {
    return this.db.tx(ctx, async (tx) => this.toDto(await this.lock(tx, ctx, id)));
  }

  /**
   * The ONLY way a voice draft becomes a financial entry: explicit confirmation with the values the
   * shopkeeper reviewed. Runs the normal udhaar path (credit limits, audit, journal) in the same
   * transaction that marks the draft confirmed. Confirming twice returns the same entry.
   */
  confirm(ctx: OrgContext, id: string, input: z.output<typeof voiceConfirmSchema>): Promise<VoiceConfirmResult> {
    return this.db.tx(ctx, async (tx) => {
      const s = await this.lock(tx, ctx, id);
      if (s.status === 'confirmed' && s.creditTransactionId) {
        const replay = await this.udhaar.get(ctx, s.creditTransactionId);
        return {
          entry: replay,
          creditCheck: null,
          balanceAfterPaise: await customerBalance(tx, ctx.orgId, replay.customerId),
          replayed: true,
          sessionId: s.id,
        };
      }
      if (s.status === 'cancelled') throw new AppError('LINK_USED', 410, 'This voice draft was cancelled');
      if (s.expiresAt < new Date()) throw new AppError('LINK_EXPIRED', 410, 'This voice draft has expired. Please speak again.');
      const draft = s.draft as Draft;
      if (draft.transactionType === 'payment') {
        throw new AppError('VALIDATION_FAILED', 422, 'This draft sounds like a payment. Record it with "Receive payment" instead.');
      }
      const result = await this.udhaar.createInTx(
        tx,
        ctx,
        createUdhaarSchema.parse({
          customerId: input.customerId,
          amountPaise: input.amountPaise,
          description: input.description,
          dueDate: input.dueDate,
          overrideReason: input.overrideReason,
          notes: `Voice entry (${s.language}): "${s.transcript}"`.slice(0, 1000),
        }),
        'voice',
      );
      await tx
        .update(voiceEntrySessions)
        .set({ status: 'confirmed', creditTransactionId: result.entry.id, confirmedAt: new Date() })
        .where(eq(voiceEntrySessions.id, s.id));
      const changed = draft.amountPaise !== input.amountPaise || draft.selectedCustomerId !== input.customerId;
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'voice.confirmed',
        entityType: 'credit_transaction',
        entityId: result.entry.id,
        summary: `Confirmed voice entry: ${formatINR(input.amountPaise)} for ${result.entry.customerName}${changed ? ' (edited before saving)' : ''}`,
        metadata: { sessionId: s.id, language: s.language, transcript: s.transcript, heardAmountPaise: draft.amountPaise, editedBeforeSaving: changed },
        ipHash: ctx.ipHash,
      });
      return { ...result, replayed: false, sessionId: s.id };
    });
  }

  cancel(ctx: OrgContext, id: string): Promise<VoiceSessionDto> {
    return this.db.tx(ctx, async (tx) => {
      const s = await this.lock(tx, ctx, id);
      if (s.status !== 'draft') return this.toDto(s);
      const [u] = await tx.update(voiceEntrySessions).set({ status: 'cancelled' }).where(eq(voiceEntrySessions.id, s.id)).returning();
      return this.toDto(u!);
    });
  }
}
