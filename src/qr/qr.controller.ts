import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import {
  requestIdOf,
  requireAuthContext,
  requireIdempotencyKey,
  type ContextRequest,
} from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import {
  backfillBodySchema,
  backfillParamsSchema,
  currentQrQuerySchema,
  ownSangamIdQuerySchema,
  type BackfillParams,
  type CurrentQrQuery,
  type OwnSangamIdQuery,
} from './qr.schemas.js';
import { PARTICIPANT_SELF_READ, QR_SELF_READ, QrService } from './qr.service.js';

@Controller('api/v1/participants/me/qr-credentials')
export class ParticipantQrController {
  constructor(private readonly qr: QrService) {}

  @Get('current')
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(QR_SELF_READ)
  async current(@Query(new ZodBodyPipe(currentQrQuerySchema)) query: CurrentQrQuery, @Req() request: ContextRequest) {
    return this.qr.currentCredential({ actor: requireAuthContext(request), query });
  }
}

@Controller('api/v1/participants/me')
export class ParticipantIdController {
  constructor(private readonly qr: QrService) {}

  @Get('id')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(PARTICIPANT_SELF_READ)
  async ownId(@Query(new ZodBodyPipe(ownSangamIdQuerySchema)) query: OwnSangamIdQuery, @Req() request: ContextRequest) {
    return this.qr.ownSangamId({ actor: requireAuthContext(request), query });
  }
}

@Controller('api/v1/admin/editions')
export class AdminQrController {
  constructor(private readonly qr: QrService) {}

  @Post(':editionId/qr-credentials/backfill')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions('eligibility.decide')
  async backfill(
    @Param(new ZodBodyPipe(backfillParamsSchema)) params: BackfillParams,
    @Body(new ZodBodyPipe(backfillBodySchema)) _body: unknown,
    @Req() request: ContextRequest,
  ) {
    const idempotencyKey = requireIdempotencyKey(request);
    return this.qr.backfill({
      actor: requireAuthContext(request),
      editionId: params.editionId,
      idempotencyKey,
      requestId: requestIdOf(request),
    });
  }
}
