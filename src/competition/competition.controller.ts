import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import { requestIdOf, requireAuthContext, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import {
  cancelFixtureBodySchema,
  createFixtureBodySchema,
  createScheduleBodySchema,
  createVenueBodySchema,
  editionParamsSchema,
  eventParamsSchema,
  fixtureParamsSchema,
  leaderboardEventParamsSchema,
  leaderboardSportParamsSchema,
  listQuerySchema,
  recordResultBodySchema,
  scheduleParamsSchema,
  updateScheduleBodySchema,
  updateVenueBodySchema,
  venueParamsSchema,
  type CancelFixtureBody,
  type CreateFixtureBody,
  type CreateScheduleBody,
  type CreateVenueBody,
  type EditionParams,
  type EventParams,
  type FixtureParams,
  type LeaderboardEventParams,
  type LeaderboardSportParams,
  type ListQuery,
  type RecordResultBody,
  type ScheduleParams,
  type UpdateScheduleBody,
  type UpdateVenueBody,
  type VenueParams,
} from './competition.schemas.js';
import { RESULT_RECORD, SCHEDULE_MANAGE, CompetitionService } from './competition.service.js';

@Controller('api/v1/organizer/venues')
export class OrganizerVenuesController {
  constructor(private readonly competition: CompetitionService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async create(@Body(new ZodBodyPipe(createVenueBodySchema)) body: CreateVenueBody, @Req() request: ContextRequest) {
    return { data: await this.competition.createVenue({ actor: requireAuthContext(request), body, requestId: requestIdOf(request) }) };
  }

  @Patch(':venueId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async update(
    @Param(new ZodBodyPipe(venueParamsSchema)) params: VenueParams,
    @Body(new ZodBodyPipe(updateVenueBodySchema)) body: UpdateVenueBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.updateVenue({
      actor: requireAuthContext(request),
      venueId: params.venueId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/organizer/events')
export class OrganizerEventCompetitionController {
  constructor(private readonly competition: CompetitionService) {}

  @Post(':eventId/schedules')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async createSchedule(
    @Param(new ZodBodyPipe(eventParamsSchema)) params: EventParams,
    @Body(new ZodBodyPipe(createScheduleBodySchema)) body: CreateScheduleBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.createSchedule({
      actor: requireAuthContext(request),
      eventId: params.eventId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }

  @Post(':eventId/fixtures')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async createFixture(
    @Param(new ZodBodyPipe(eventParamsSchema)) params: EventParams,
    @Body(new ZodBodyPipe(createFixtureBodySchema)) body: CreateFixtureBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.createFixture({
      actor: requireAuthContext(request),
      eventId: params.eventId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/organizer/schedules')
export class OrganizerSchedulesController {
  constructor(private readonly competition: CompetitionService) {}

  @Patch(':scheduleId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async update(
    @Param(new ZodBodyPipe(scheduleParamsSchema)) params: ScheduleParams,
    @Body(new ZodBodyPipe(updateScheduleBodySchema)) body: UpdateScheduleBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.updateSchedule({
      actor: requireAuthContext(request),
      scheduleId: params.scheduleId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/organizer/fixtures')
export class OrganizerFixturesController {
  constructor(private readonly competition: CompetitionService) {}

  @Post(':fixtureId/results')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(RESULT_RECORD)
  async record(
    @Param(new ZodBodyPipe(fixtureParamsSchema)) params: FixtureParams,
    @Body(new ZodBodyPipe(recordResultBodySchema)) body: RecordResultBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.recordResult({
      actor: requireAuthContext(request),
      fixtureId: params.fixtureId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }

  @Patch(':fixtureId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async cancel(
    @Param(new ZodBodyPipe(fixtureParamsSchema)) params: FixtureParams,
    @Body(new ZodBodyPipe(cancelFixtureBodySchema)) body: CancelFixtureBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.competition.cancelFixture({
      actor: requireAuthContext(request),
      fixtureId: params.fixtureId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }
}

@Controller('api/v1/organizer/editions')
export class OrganizerCompetitionReadsController {
  constructor(private readonly competition: CompetitionService) {}

  @Get(':editionId/schedules')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async schedules(
    @Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams,
    @Query(new ZodBodyPipe(listQuerySchema)) query: ListQuery,
    @Req() request: ContextRequest,
  ) {
    return {
      data: await this.competition.listOrganizerSchedules({
        actor: requireAuthContext(request),
        editionId: params.editionId,
        eventId: query.eventId ?? null,
      }),
    };
  }

  @Get(':editionId/fixtures')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(SCHEDULE_MANAGE)
  async fixtures(
    @Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams,
    @Query(new ZodBodyPipe(listQuerySchema)) query: ListQuery,
    @Req() request: ContextRequest,
  ) {
    return {
      data: await this.competition.listOrganizerFixtures({
        actor: requireAuthContext(request),
        editionId: params.editionId,
        eventId: query.eventId ?? null,
      }),
    };
  }
}

@Controller('api/v1/editions')
export class PublicCompetitionController {
  constructor(private readonly competition: CompetitionService) {}

  @Get(':editionId/schedules')
  @Header('Cache-Control', 'no-store')
  async schedules(@Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams, @Query(new ZodBodyPipe(listQuerySchema)) query: ListQuery) {
    return { data: await this.competition.listPublicSchedules({ editionId: params.editionId, eventId: query.eventId ?? null }) };
  }

  @Get(':editionId/fixtures')
  @Header('Cache-Control', 'no-store')
  async fixtures(@Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams, @Query(new ZodBodyPipe(listQuerySchema)) query: ListQuery) {
    return { data: await this.competition.listPublicFixtures({ editionId: params.editionId, eventId: query.eventId ?? null }) };
  }

  @Get(':editionId/leaderboards')
  @Header('Cache-Control', 'no-store')
  async edition(@Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams) {
    return { data: await this.competition.editionLeaderboard({ editionId: params.editionId }) };
  }

  @Get(':editionId/leaderboards/events/:eventId')
  @Header('Cache-Control', 'no-store')
  async event(@Param(new ZodBodyPipe(leaderboardEventParamsSchema)) params: LeaderboardEventParams) {
    return { data: await this.competition.eventLeaderboard({ editionId: params.editionId, eventId: params.eventId }) };
  }

  @Get(':editionId/leaderboards/sports/:sportKey')
  @Header('Cache-Control', 'no-store')
  async sport(@Param(new ZodBodyPipe(leaderboardSportParamsSchema)) params: LeaderboardSportParams) {
    return { data: await this.competition.sportLeaderboard({ editionId: params.editionId, sportKey: params.sportKey }) };
  }
}
