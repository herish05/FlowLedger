import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { assistantAskSchema, collectionDraftSchema, dateRangeQuery } from '@flowledger/contracts';
import { Ctx, parse, RequirePermission, type OrgContext } from '../../common/request-context';
import { AssistantService, SUGGESTIONS } from './assistant.service';

@Controller('orgs/:orgId/assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('suggestions')
  @RequirePermission('reports.read')
  suggestions() {
    return { suggestions: SUGGESTIONS };
  }

  /** Read-only: answers come from tenant-scoped report tools; nothing is ever written or sent. */
  @Post('ask')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermission('reports.read')
  ask(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.assistant.ask(ctx, parse(assistantAskSchema, body).question);
  }

  /** A reminder draft for the shopkeeper to review and send themselves. */
  @Post('collection-draft')
  @HttpCode(200)
  @RequirePermission('customers.read')
  draft(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    const input = parse(collectionDraftSchema, body);
    return this.assistant.collectionDraft(ctx, input.customerId, { language: input.language, tone: input.tone });
  }

  @Get('summary')
  @RequirePermission('reports.read')
  summary(@Ctx() ctx: OrgContext, @Query() q: unknown) {
    return this.assistant.summary(ctx, parse(dateRangeQuery, q));
  }
}
