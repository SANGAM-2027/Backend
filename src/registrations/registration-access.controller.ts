import { Body, Controller, Get, Header, HttpCode, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import { editionParamsSchema, type EditionParams } from '../editions/editions.schemas.js';
import { requestIdOf, requireAuthContext, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { updateRegistrationAccessBodySchema, type UpdateRegistrationAccessBody } from './registration-access.schemas.js';
import { REGISTRATION_ACCESS_PERMISSION, RegistrationAccessService } from './registration-access.service.js';

/** Public so the registration form can show which types are open before anyone fills it in. */
@Controller('api/v1/registration-access')
export class PublicRegistrationAccessController {
  constructor(private readonly access: RegistrationAccessService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status() {
    return this.access.publicStatus();
  }
}

@Controller('api/v1/admin/editions')
export class AdminRegistrationAccessController {
  constructor(private readonly access: RegistrationAccessService) {}

  @Get(':editionId/registration-access')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions(REGISTRATION_ACCESS_PERMISSION)
  async read(@Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams, @Req() request: ContextRequest) {
    return this.access.read({ actor: requireAuthContext(request), editionId: params.editionId });
  }

  @Patch(':editionId/registration-access')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard)
  @RequirePermissions(REGISTRATION_ACCESS_PERMISSION)
  async update(
    @Param(new ZodBodyPipe(editionParamsSchema)) params: EditionParams,
    @Body(new ZodBodyPipe(updateRegistrationAccessBodySchema)) body: UpdateRegistrationAccessBody,
    @Req() request: ContextRequest,
  ) {
    return this.access.update({
      actor: requireAuthContext(request),
      editionId: params.editionId,
      body,
      requestId: requestIdOf(request),
    });
  }
}
