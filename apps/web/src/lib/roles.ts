import type { Role } from './types';

/** Mirrors apps/api/src/common/roles.ts so the UI only offers actions the API will accept. */
export const ROLE_RANK: Record<Role, number> = { OWNER: 4, ADMIN: 3, MEMBER: 2, VIEWER: 1 };
export const atLeast = (role: Role | undefined, min: Role) => !!role && ROLE_RANK[role] >= ROLE_RANK[min];

export function assignableRoles(actor: Role): Role[] {
  if (actor === 'OWNER') return ['ADMIN', 'MEMBER', 'VIEWER'];
  if (actor === 'ADMIN') return ['MEMBER', 'VIEWER'];
  return [];
}

export function canManageMember(actor: Role, target: Role) {
  if (target === 'OWNER') return false;
  if (actor === 'OWNER') return true;
  if (actor === 'ADMIN') return ROLE_RANK[target] < ROLE_RANK.ADMIN;
  return false;
}
