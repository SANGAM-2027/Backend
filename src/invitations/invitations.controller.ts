import { Body, Controller, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, CsrfGuard } from '../auth/auth.guard.js';
import { requestIdOf, requireAuthContext, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { createInvitationBodySchema, type CreateInvitationBody } from './invitations.schemas.js';
import { InvitationsService } from './invitations.service.js';

@Controller('api/v1/organizer/invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  /** The required permission depends on the invited role, so the service authorizes the request. */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(AuthGuard, CsrfGuard)
  async create(
    @Body(new ZodBodyPipe(createInvitationBodySchema)) body: CreateInvitationBody,
    @Req() request: ContextRequest,
  ) {
    return this.invitations.create({ actor: requireAuthContext(request), body, requestId: requestIdOf(request) });
  }
}
