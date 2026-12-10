import 'reflect-metadata';
import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { ApiProblem, unauthenticated } from '../http/api-problem.js';
import { AuthFailure, RequirePermissions, Roles } from './auth.decorators.js';
import { AuthGuard, PermissionsGuard, RolesGuard } from './auth.guard.js';
import type { AuthContext, AuthService } from './auth.service.js';

class Probe {
  @Roles('admin')
  admin(): void {}

  @Roles('scanner')
  scanner(): void {}

  @RequirePermissions('system.manage')
  system(): void {}

  @AuthFailure('SESSION_INVALID')
  refresh(): void {}
}

function httpContext(request: object, handler: () => void): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getHandler: () => handler,
    getClass: () => Probe,
  } as unknown as ExecutionContext;
}

function actor(roles: string[], permissions: string[]): AuthContext {
  return {
    sessionId: 'session-1',
    userId: 'user-1',
    status: 'active',
    roles: roles.map((key) => ({ key, editionId: null })),
    permissions: new Set(permissions),
  };
}

describe('auth guards', () => {
  it('rejects a request with no session', async () => {
    const authenticate = vi.fn().mockRejectedValue(unauthenticated());
    const guard = new AuthGuard({ authenticate } as unknown as AuthService, new Reflector());
    await expect(guard.canActivate(httpContext({ headers: {} }, Probe.prototype.admin))).rejects.toBeInstanceOf(
      ApiProblem,
    );
    expect(authenticate).toHaveBeenCalledWith(undefined, 'UNAUTHENTICATED');
  });

  it('uses SESSION_INVALID when the route asks for it', async () => {
    const authenticate = vi.fn().mockRejectedValue(unauthenticated('SESSION_INVALID'));
    const guard = new AuthGuard({ authenticate } as unknown as AuthService, new Reflector());
    await expect(guard.canActivate(httpContext({ headers: {} }, Probe.prototype.refresh))).rejects.toMatchObject({
      problem: { code: 'SESSION_INVALID' },
    });
    expect(authenticate).toHaveBeenCalledWith(undefined, 'SESSION_INVALID');
  });

  it('rejects a participant from admin and scanner routes', () => {
    const request = { authContext: actor(['participant'], ['account.self.read']) };
    const roles = new RolesGuard(new Reflector());
    const permissions = new PermissionsGuard(new Reflector());
    expect(() => roles.canActivate(httpContext(request, Probe.prototype.admin))).toThrow(ApiProblem);
    expect(() => roles.canActivate(httpContext(request, Probe.prototype.scanner))).toThrow(ApiProblem);
    expect(() => permissions.canActivate(httpContext(request, Probe.prototype.system))).toThrow(ApiProblem);
  });

  it('allows an administrator and a scanner through their own routes', () => {
    const roles = new RolesGuard(new Reflector());
    expect(
      roles.canActivate(httpContext({ authContext: actor(['system_administrator'], []) }, Probe.prototype.admin)),
    ).toBe(true);
    expect(
      roles.canActivate(httpContext({ authContext: actor(['volunteer'], []) }, Probe.prototype.scanner)),
    ).toBe(true);
  });
});
