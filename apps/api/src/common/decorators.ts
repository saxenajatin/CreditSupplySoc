import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@cssl/shared-types';
import type { Principal } from '../modules/rbac/principal';

export const IS_PUBLIC = 'cssl:isPublic';
export const PERMISSION = 'cssl:permission';
export const ALLOW_PASSWORD_CHANGE = 'cssl:allowPasswordChange';
export const IDEMPOTENT = 'cssl:idempotent';
export const AUDIT = 'cssl:audit';
export const USER_TYPES = 'cssl:userTypes';

/** No authentication required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Permission required (any branch); services enforce the specific branch / amount. */
export const RequirePermission = (code: PermissionCode) => SetMetadata(PERMISSION, code);

/** Any one of these permissions is enough (a read used by several screens, e.g. the account list for books and vouchers). */
export const RequireAnyPermission = (...codes: [PermissionCode, ...PermissionCode[]]) => SetMetadata(PERMISSION, codes);

/** Endpoint usable while the user must still change their password. */
export const AllowDuringPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

/** Money-moving endpoint: requires an Idempotency-Key header; replays return the stored response. */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

/** Audit action name recorded for this endpoint. */
export const Audit = (action: string) => SetMetadata(AUDIT, action);

/** Restrict to STAFF or CUSTOMER users. Defaults to STAFF for every non-public endpoint. */
export const UserTypes = (...types: ('STAFF' | 'CUSTOMER')[]) => SetMetadata(USER_TYPES, types);

export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): Principal => context.switchToHttp().getRequest().principal,
);
