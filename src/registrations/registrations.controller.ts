import { Body, Controller, Header, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CompatBodyPipe, CompatError, toCompatError } from '../http/compat.js';
import { parseIdempotencyKey, requestIdOf, type ContextRequest } from '../http/request-context.js';
import { RateLimit, RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { websiteRegistrationSchema, type WebsiteRegistration } from './registrations.schemas.js';
import { RegistrationsService } from './registrations.service.js';

/** `POST /registrations` keeps the path, payload, and `{ ok, id }` response of Frontend/lib/api.ts. */
@Controller('registrations')
export class RegistrationsController {
  constructor(private readonly registrations: RegistrationsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @UseGuards(RateLimitGuard)
  @RateLimit('registration')
  async submit(
    @Body(new CompatBodyPipe(websiteRegistrationSchema)) payload: WebsiteRegistration,
    @Req() request: ContextRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const idempotencyKey = parseIdempotencyKey(request.header('idempotency-key'), false);
    if (idempotencyKey === 'invalid') throw new CompatError(400, 'The request key is not valid. Reload and try again.');
    try {
      const result = await this.registrations.submitWebsite({
        payload,
        idempotencyKey,
        requestId: requestIdOf(request),
      });
      response.status(result.status);
      return result.body;
    } catch (error) {
      throw toCompatError(error, 'Registration is temporarily unavailable.');
    }
  }
}
