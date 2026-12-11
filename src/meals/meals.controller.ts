import { Body, Controller, Header, HttpCode, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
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
  createMealServiceBodySchema,
  createStationBodySchema,
  issueEntitlementsBodySchema,
  mealServiceParamsSchema,
  updateMealServiceBodySchema,
  type CreateMealServiceBody,
  type CreateStationBody,
  type IssueEntitlementsBody,
  type MealServiceParams,
  type UpdateMealServiceBody,
} from './meals.schemas.js';
import { ENTITLEMENT_ISSUE, MEAL_MANAGE, MealsService } from './meals.service.js';

@Controller('api/v1/organizer/meal-services')
export class OrganizerMealsController {
  constructor(private readonly meals: MealsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(MEAL_MANAGE)
  async create(@Body(new ZodBodyPipe(createMealServiceBodySchema)) body: CreateMealServiceBody, @Req() request: ContextRequest) {
    const data = await this.meals.createMealService({ actor: requireAuthContext(request), body, requestId: requestIdOf(request) });
    return { data };
  }

  @Patch(':mealServiceId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(MEAL_MANAGE)
  async update(
    @Param(new ZodBodyPipe(mealServiceParamsSchema)) params: MealServiceParams,
    @Body(new ZodBodyPipe(updateMealServiceBodySchema)) body: UpdateMealServiceBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.meals.updateStatus({
      actor: requireAuthContext(request),
      mealServiceId: params.mealServiceId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }

  @Post(':mealServiceId/stations')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(MEAL_MANAGE)
  async createStation(
    @Param(new ZodBodyPipe(mealServiceParamsSchema)) params: MealServiceParams,
    @Body(new ZodBodyPipe(createStationBodySchema)) body: CreateStationBody,
    @Req() request: ContextRequest,
  ) {
    const data = await this.meals.createStation({
      actor: requireAuthContext(request),
      mealServiceId: params.mealServiceId,
      body,
      requestId: requestIdOf(request),
    });
    return { data };
  }

  @Post(':mealServiceId/entitlements')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(ENTITLEMENT_ISSUE)
  async issue(
    @Param(new ZodBodyPipe(mealServiceParamsSchema)) params: MealServiceParams,
    @Body(new ZodBodyPipe(issueEntitlementsBodySchema)) body: IssueEntitlementsBody,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const idempotencyKey = requireIdempotencyKey(request);
    const result = await this.meals.issueEntitlements({
      actor: requireAuthContext(request),
      mealServiceId: params.mealServiceId,
      body,
      idempotencyKey,
      requestId: requestIdOf(request),
    });
    response.status(result.status);
    return result.body;
  }
}
