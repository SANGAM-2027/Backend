import { Body, Controller, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from '../auth/auth.guard.js';
import { requireAuthContext, requireIdempotencyKey, type ContextRequest } from '../http/request-context.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { RateLimit, RateLimitGuard } from '../rate-limit/rate-limit.guard.js';
import { redemptionBodySchema, verificationBodySchema, type RedemptionBody, type VerificationBody } from './scanner.schemas.js';
import { REDEMPTION_CREATE, SCAN_VERIFY, ScannerService } from './scanner.service.js';

@Controller('api/v1')
export class ScannerController {
  constructor(private readonly scanner: ScannerService) {}

  @Post('qr/verifications')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard, RateLimitGuard)
  @RequirePermissions(SCAN_VERIFY)
  @RateLimit('qr-verification')
  async verify(@Body(new ZodBodyPipe(verificationBodySchema)) body: VerificationBody, @Req() request: ContextRequest) {
    const idempotencyKey = requireIdempotencyKey(request);
    return this.scanner.verify({ actor: requireAuthContext(request), body, idempotencyKey });
  }

  @Post('food/redemptions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard, PermissionsGuard, CsrfGuard, RateLimitGuard)
  @RequirePermissions(REDEMPTION_CREATE)
  @RateLimit('food-redemption')
  async redeem(@Body(new ZodBodyPipe(redemptionBodySchema)) body: RedemptionBody, @Req() request: ContextRequest) {
    const idempotencyKey = requireIdempotencyKey(request);
    return this.scanner.redeem({ actor: requireAuthContext(request), body, idempotencyKey });
  }
}
