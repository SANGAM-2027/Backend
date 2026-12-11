import { Body, Controller, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import { requestIdOf, requireAuthContext, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import {
  createAssignmentBodySchema,
  listVolunteersQuerySchema,
  ownAssignmentsQuerySchema,
  volunteerParamsSchema,
  type CreateAssignmentBody,
  type ListVolunteersQuery,
  type OwnAssignmentsQuery,
  type VolunteerParams,
} from './volunteers.schemas.js';
import { ASSIGNMENT_MANAGE, ASSIGNMENT_SELF_READ, VOLUNTEER_MANAGE, VolunteersService } from './volunteers.service.js';

@Controller('api/v1/organizer/volunteers')
export class OrganizerVolunteersController {
  constructor(private readonly volunteers: VolunteersService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(VOLUNTEER_MANAGE)
  async list(@Query(new ZodBodyPipe(listVolunteersQuerySchema)) query: ListVolunteersQuery, @Req() request: ContextRequest) {
    return this.volunteers.listVolunteers({ actor: requireAuthContext(request), query });
  }

  @Post(':volunteerId/assignments')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ASSIGNMENT_MANAGE)
  async assign(
    @Param(new ZodBodyPipe(volunteerParamsSchema)) params: VolunteerParams,
    @Body(new ZodBodyPipe(createAssignmentBodySchema)) body: CreateAssignmentBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.volunteers.createAssignment({
      actor: requireAuthContext(request),
      volunteerId: params.volunteerId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/volunteers/me')
export class OwnAssignmentsController {
  constructor(private readonly volunteers: VolunteersService) {}

  @Get('assignments')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(ASSIGNMENT_SELF_READ)
  async list(@Query(new ZodBodyPipe(ownAssignmentsQuerySchema)) query: OwnAssignmentsQuery, @Req() request: ContextRequest) {
    return this.volunteers.listOwnAssignments({ actor: requireAuthContext(request), query });
  }
}
