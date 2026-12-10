import { SetMetadata } from '@nestjs/common';
import type { RoleAlias } from './auth.constants.js';

export const ROLES_KEY = 'roles';
export const PERMISSIONS_KEY = 'permissions';
export const AUTH_FAILURE = 'authFailure';

export type AuthFailureCode = 'UNAUTHENTICATED' | 'SESSION_INVALID';

export const Roles = (...roles: readonly RoleAlias[]) => SetMetadata(ROLES_KEY, roles);
export const RequirePermissions = (...permissions: readonly string[]) => SetMetadata(PERMISSIONS_KEY, permissions);
export const AuthFailure = (code: AuthFailureCode) => SetMetadata(AUTH_FAILURE, code);
