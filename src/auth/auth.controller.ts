import { Body, Controller, Delete, Get, Header, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { Env } from '../config/env.js';
import { unauthenticated } from '../http/api-problem.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { AuthFailure, RequirePermissions } from './auth.decorators.js';
import { AuthGuard, CsrfGuard, PermissionsGuard } from './auth.guard.js';
import { bootstrapBodySchema, emptyBodySchema, loginBodySchema, type BootstrapBody, type LoginBody } from './auth.schemas.js';
import { CSRF_COOKIE_NAME } from './auth.constants.js';
import { AuthService, type AuthContext } from './auth.service.js';
import { clearSessionCookies, readCookie, requireCsrf, sessionTokenFrom, writeSessionCookies } from './cookies.js';



@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Post('bootstrap')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async bootstrap(
    @Body(new ZodBodyPipe(bootstrapBodySchema)) body: BootstrapBody,
    @Req() request: Request & { requestId?: string },
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.claimBootstrap({
      bootstrapToken: headerToken(request.header('x-bootstrap-token')),
      idToken: body.idToken,
      requestId: requestIdOf(request),
    });
    this.writeSession(response, result.session);
    return { data: result.account, csrfToken: result.session.csrfToken };
  }

  @Post('google')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async google(
    @Body(new ZodBodyPipe(loginBodySchema)) body: LoginBody,
    @Req() request: Request & { requestId?: string },
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.signInWithGoogle({
      idToken: body.idToken,
      invitationToken: body.invitationToken,
      requestId: requestIdOf(request),
    });
    this.writeSession(response, result.session);
    return { data: result.account, csrfToken: result.session.csrfToken };
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('account.self.read')
  async me(@Req() request: Request & { authContext?: AuthContext }) {
    const csrfToken = readCookie(request.headers.cookie, CSRF_COOKIE_NAME);
    return {
      data: await this.auth.readAccount(requireContext(request).userId),
      ...(csrfToken ? { csrfToken } : {}),
    };
  }

  @Post('sessions/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(AuthGuard, CsrfGuard)
  @AuthFailure('SESSION_INVALID')
  async refresh(
    @Body(new ZodBodyPipe(emptyBodySchema)) _body: Record<string, never>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = sessionTokenFrom(request);
    if (!token) throw unauthenticated('SESSION_INVALID');
    const session = await this.auth.refreshSession(token);
    this.writeSession(response, session);
    return { data: { session: { expiresAt: session.expiresAt } }, csrfToken: session.csrfToken };
  }

  @Delete('sessions/current')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const token = sessionTokenFrom(request);
    if (!token) throw unauthenticated();
    requireCsrf(request);
    await this.auth.revokeSession(token);
    clearSessionCookies(response, this.secure());
  }

  private writeSession(response: Response, session: { sessionToken: string; csrfToken: string; maxAgeMs: number }): void {
    writeSessionCookies(response, { ...session, secure: this.secure() });
  }

  private secure(): boolean {
    return this.config.get('SESSION_COOKIE_SECURE', { infer: true });
  }
}

function headerToken(value: string | undefined): string | undefined {
  if (!value || value.length < 16 || value.length > 200) return undefined;
  return value;
}

function requestIdOf(request: Request & { requestId?: string }): string {
  return request.requestId && /^[A-Za-z0-9_-]{8,80}$/.test(request.requestId) ? request.requestId : 'req_unknown';
}

function requireContext(request: Request & { authContext?: AuthContext }): AuthContext {
  if (!request.authContext) throw unauthenticated();
  return request.authContext;
}
