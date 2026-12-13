import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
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
  createEditionBodySchema,
  editionParamsSchema,
  eventParamsSchema,
  listPublicEventsQuerySchema,
  updateEditionBodySchema,
  updateEventBodySchema,
  type CreateEditionBody,
  type EditionParams,
  type EventParams,
  type ListPublicEventsQuery,
  type UpdateEditionBody,
  type UpdateEventBody,
} from './editions.schemas.js';
import { EditionsService } from './editions.service.js';

@Controller('api/v1/admin/editions')
export class AdminEditionsController {
  constructor(private readonly editions: EditionsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions('system.manage')
  async create(
    @Body(new ZodBodyPipe(createEditionBodySchema)) body: CreateEditionBody,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const idempotencyKey = requireIdempotencyKey(request);
    const result = await this.editions.createEdition({
      actor: requireAuthContext(request),
      body,
      idempotencyKey,
      requestId: requestIdOf(request),
    });
    response.status(result.status);
    return result.body;
  }
}

@Controller('api/v1/organizer/editions')
export class OrganizerEditionsController {
  constructor(private readonly editions: EditionsService) {}

  @Get(':editionId')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('event.read_draft')
  async read(@Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams, @Req() request: ContextRequest) {
    return { data: await this.editions.readEdition({ actor: requireAuthContext(request), editionId: params.editionId }) };
  }

  @Patch(':editionId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions('edition.manage')
  async update(
    @Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams,
    @Body(new ZodBodyPipe(updateEditionBodySchema)) body: UpdateEditionBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.editions.updateEdition({
      actor: requireAuthContext(request),
      editionId: params.editionId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/events')
export class PublicEventsController {
  constructor(private readonly editions: EditionsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Query(new ZodBodyPipe(listPublicEventsQuerySchema)) query: ListPublicEventsQuery) {
    return this.editions.listPublicEvents({ query });
  }
}

@Controller('api/v1/organizer/events')
export class OrganizerEventsController {
  constructor(private readonly editions: EditionsService) {}

  @Patch(':eventId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions('event.manage')
  async update(
    @Param(new ZodBodyPipe(eventParamsSchema)) params: EventParams,
    @Body(new ZodBodyPipe(updateEventBodySchema)) body: UpdateEventBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.editions.updateEventStatus({
      actor: requireAuthContext(request),
      eventId: params.eventId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}
