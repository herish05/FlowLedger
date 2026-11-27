import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { uuid, VOICE_LANGUAGES, voiceConfirmSchema, voiceParseSchema } from '@flowledger/contracts';
import { z } from 'zod';
import { Ctx, parse, RequirePermission, type FlRequest, type OrgContext } from '../../common/request-context';
import { VoiceService } from './voice.service';

@Controller('orgs/:orgId/voice')
export class VoiceController {
  constructor(private readonly voice: VoiceService) {}

  /** Raw audio body (audio/webm, audio/ogg, audio/wav, ...), at most 2 MB. Never stored. */
  @Post('transcribe')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermission('udhaar.create')
  transcribe(@Req() req: FlRequest, @Headers('content-type') contentType: string | undefined, @Query('language') language: string) {
    const body = Buffer.isBuffer(req.body) ? (req.body as Buffer) : undefined;
    return this.voice.transcribe(body, contentType, parse(z.enum(VOICE_LANGUAGES), language));
  }

  @Post('parse')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @RequirePermission('udhaar.create')
  parse(@Ctx() ctx: OrgContext, @Body() body: unknown) {
    return this.voice.parse(ctx, parse(voiceParseSchema, body));
  }

  @Get(':id')
  @RequirePermission('udhaar.create')
  get(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.voice.get(ctx, parse(uuid, id));
  }

  @Post(':id/confirm')
  @RequirePermission('udhaar.create')
  confirm(@Ctx() ctx: OrgContext, @Param('id') id: string, @Body() body: unknown) {
    return this.voice.confirm(ctx, parse(uuid, id), parse(voiceConfirmSchema, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('udhaar.create')
  cancel(@Ctx() ctx: OrgContext, @Param('id') id: string) {
    return this.voice.cancel(ctx, parse(uuid, id));
  }
}
