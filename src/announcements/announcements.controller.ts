import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import { requestIdOf, requireAuthContext, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import {
  announcementParamsSchema,
  createAnnouncementBodySchema,
  updateAnnouncementBodySchema,
  type AnnouncementParams,
  type CreateAnnouncementBody,
  type UpdateAnnouncementBody,
} from './announcements.schemas.js';
import { ANNOUNCEMENT_PERMISSION, AnnouncementsService } from './announcements.service.js';

/** Public so the website can show the bar to visitors and to every signed-in role alike. */
@Controller('api/v1/announcements')
export class PublicAnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get('active')
  @Header('Cache-Control', 'no-store')
  async listActive() {
    return this.announcements.listActive();
  }
}

@Controller('api/v1/admin/announcements')
export class AdminAnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(ANNOUNCEMENT_PERMISSION)
  async list(@Req() request: ContextRequest) {
    return this.announcements.listAll({ actor: requireAuthContext(request) });
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ANNOUNCEMENT_PERMISSION)
  async create(
    @Body(new ZodBodyPipe(createAnnouncementBodySchema)) body: CreateAnnouncementBody,
    @Req() request: ContextRequest,
  ) {
    return this.announcements.create({ actor: requireAuthContext(request), body, requestId: requestIdOf(request) });
  }

  @Patch(':announcementId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ANNOUNCEMENT_PERMISSION)
  async update(
    @Param(new ZodBodyPipe(announcementParamsSchema)) params: AnnouncementParams,
    @Body(new ZodBodyPipe(updateAnnouncementBodySchema)) body: UpdateAnnouncementBody,
    @Req() request: ContextRequest,
  ) {
    return this.announcements.update({
      actor: requireAuthContext(request),
      announcementId: params.announcementId,
      body,
      requestId: requestIdOf(request),
    });
  }

  @Delete(':announcementId')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ANNOUNCEMENT_PERMISSION)
  async delete(@Param(new ZodBodyPipe(announcementParamsSchema)) params: AnnouncementParams, @Req() request: ContextRequest) {
    await this.announcements.delete({
      actor: requireAuthContext(request),
      announcementId: params.announcementId,
      requestId: requestIdOf(request),
    });
  }
}
