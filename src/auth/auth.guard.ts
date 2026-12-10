import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { forbidden, unauthenticated } from '../http/api-problem.js';
import { canonicalRole, type RoleAlias } from './auth.constants.js';
import { requireCsrf, sessionTokenFrom } from './cookies.js';
import { AUTH_FAILURE, PERMISSIONS_KEY, ROLES_KEY, type AuthFailureCode } from './auth.decorators.js';
import type { AuthContext } from './auth.service.js';
import { AuthService } from './auth.service.js';

interface AuthenticatedRequest extends Request {
  authContext?: AuthContext;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const failure =
      this.reflector.getAllAndOverride<AuthFailureCode>(AUTH_FAILURE, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'UNAUTHENTICATED';
    request.authContext = await this.auth.authenticate(sessionTokenFrom(request), failure);
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<readonly RoleAlias[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().authContext;
    if (!auth) throw unauthenticated();
    const held = new Set(auth.roles.map((role) => role.key));
    if (!required.some((alias) => held.has(canonicalRole(alias)))) throw forbidden();
    return true;
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<readonly string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const auth = context.switchToHttp().getRequest<AuthenticatedRequest>().authContext;
    if (!auth) throw unauthenticated();
    if (!required.every((permission) => auth.permissions.has(permission))) throw forbidden();
    return true;
  }
}

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    requireCsrf(context.switchToHttp().getRequest<Request>());
    return true;
  }
}
