import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { Reflector } from '@nestjs/core';
import { UserRole } from '@texasrenters/shared';

import { ClientErrorsController } from '../src/client-errors/client-errors.controller';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * Who may read the client error log (the project review, 2026-12-18).
 *
 * Both reads were marked `@RequirePermissions('system:manage')` but guarded by
 * `RolesGuard`, which reads `@Roles` and passes a route that names none. So the
 * permission was never asked for, and any signed-in account -- a technician's
 * included -- could read every device's error log. The decorator alone does
 * nothing; these tests run the guards the routes really carry.
 */

const GUARDS_METADATA = '__guards__';

const person = (permissions: AuthenticatedUser['permissions']): AuthenticatedUser => ({
  id: '10000000-0000-4000-8000-000000000002',
  authUserId: 'auth-person',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Invented Person',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions,
  mustChangePassword: false,
  principalType: 'USER',
});

/** Runs every guard on the route that takes no dependency but the Reflector. */
function allowed(handler: 'list' | 'summary', user: AuthenticatedUser) {
  const method = ClientErrorsController.prototype[handler];
  const guards = (Reflect.getMetadata(GUARDS_METADATA, method) ?? []) as (new (reflector: Reflector) => {
    canActivate(context: never): boolean;
  })[];
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => method,
    getClass: () => ClientErrorsController,
  } as never;
  return guards
    .filter((guard) => guard.name !== 'ApiAuthGuard')
    .every((guard) => new guard(new Reflector()).canActivate(context));
}

describe.each(['list', 'summary'] as const)('reading the client error log: %s', (handler) => {
  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ClientErrorsController.prototype[handler]) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('is refused to a signed-in technician with no permissions', () => {
    expect(() => allowed(handler, person([]))).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
  });

  it('is refused to an office account without system:manage', () => {
    expect(() => allowed(handler, person(['findings:review', 'users:manage']))).toThrow(
      expect.objectContaining({ code: 'PERMISSION_DENIED' }),
    );
  });

  it('is open to an operator holding system:manage', () => {
    expect(allowed(handler, person(['system:manage']))).toBe(true);
  });
});

describe('every controller that names a permission', () => {
  const files = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) return files(path);
      return name.endsWith('.controller.ts') ? [path] : [];
    });

  it('is guarded by PermissionsGuard, without which the decorator asks for nothing', () => {
    const controllers = files(join(__dirname, '..', 'src'));
    // The scan is only worth something while it is finding the controllers.
    expect(controllers.length).toBeGreaterThan(10);
    const unguarded = controllers.filter((path) => {
      const source = readFileSync(path, 'utf8');
      return /@Require(Any)?Permissions?\(/.test(source) && !/@UseGuards\([^)]*\bPermissionsGuard\b/.test(source);
    });
    expect(unguarded).toEqual([]);
  });
});
