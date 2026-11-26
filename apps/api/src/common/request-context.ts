import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Permission, Role } from '@flowledger/contracts';
import type { Request } from 'express';
import type { z } from 'zod';
import { AppError } from './errors';

export interface AuthUser {
  userId: string;
  sessionFamilyId: string;
}

/** Everything a service needs to act on behalf of a member of an organization. */
export interface OrgContext {
  orgId: string;
  userId: string;
  role: Role;
  permissions: ReadonlySet<Permission>;
  timezone: string;
  ipHash: string | null;
  userAgent: string | null;
}

export interface FlRequest extends Request {
  authUser?: AuthUser;
  orgContext?: OrgContext;
  ipHash?: string;
}

export const IS_PUBLIC = 'fl:isPublic';
export const REQUIRED_PERMISSION = 'fl:permission';

/** Route needs no session (login, register, public acknowledgement links). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Route is org-scoped (`/orgs/:orgId/...`) and requires this permission. */
export const RequirePermission = (permission: Permission) => SetMetadata(REQUIRED_PERMISSION, permission);

export const Ctx = createParamDecorator((_: unknown, ctx: ExecutionContext): OrgContext => {
  const req = ctx.switchToHttp().getRequest<FlRequest>();
  if (!req.orgContext) throw new AppError('INTERNAL', 500, 'Organization context missing (route lacks @RequirePermission)');
  return req.orgContext;
});

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<FlRequest>();
  if (!req.authUser) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
  return req.authUser;
});

/** Validate any input with a zod schema; ZodErrors are mapped to 400 by the exception filter. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(value);
}
