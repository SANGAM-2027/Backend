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
  eligibilityDecisionBodySchema,
  eligibilityParamsSchema,
  registrationListParamsSchema,
  registrationListQuerySchema,
  type EligibilityDecisionBody,
  type EligibilityParams,
  type RegistrationListParams,
  type RegistrationListQuery,
} from './eligibility.schemas.js';
import { ELIGIBILITY_PERMISSION, EligibilityService } from './eligibility.service.js';

/** The path keeps the documented `/organizer` prefix, but only system administrators may call it. */
@Controller('api/v1/organizer/registrations')
export class EligibilityController {
  constructor(private readonly eligibility: EligibilityService) {}

  @Post(':registrationId/participants/:participantId/eligibility-decisions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ELIGIBILITY_PERMISSION)
  async decide(
    @Param(new ZodBodyPipe(eligibilityParamsSchema)) params: EligibilityParams,
    @Body(new ZodBodyPipe(eligibilityDecisionBodySchema)) body: EligibilityDecisionBody,
    @Req() request: ContextRequest,
  ) {
    const idempotencyKey = requireIdempotencyKey(request);
    return this.eligibility.decide({
      actor: requireAuthContext(request),
      registrationId: params.registrationId,
      participantId: params.participantId,
      body,
      idempotencyKey,
      requestId: requestIdOf(request),
    });
  }
}

/** Administrator worklist for eligibility decisions; organizers use their own review routes. */
@Controller('api/v1/organizer/editions')
export class EligibilityListController {
  constructor(private readonly eligibility: EligibilityService) {}

  @Get(':editionId/registrations')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(ELIGIBILITY_PERMISSION)
  async list(
    @Param(new ZodBodyPipe(registrationListParamsSchema)) params: RegistrationListParams,
    @Query(new ZodBodyPipe(registrationListQuerySchema)) query: RegistrationListQuery,
    @Req() request: ContextRequest,
  ) {
    return this.eligibility.listRegistrations({ actor: requireAuthContext(request), editionId: params.editionId, query });
  }
}
