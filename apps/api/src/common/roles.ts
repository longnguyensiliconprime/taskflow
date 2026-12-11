import type { Role } from '@prisma/client';

export const ROLE_RANK: Record<Role, number> = { OWNER: 4, ADMIN: 3, MEMBER: 2, VIEWER: 1 };

export const atLeast = (role: Role, min: Role) => ROLE_RANK[role] >= ROLE_RANK[min];

/** Roles an actor may grant through a role change or an invite. OWNER only moves via ownership transfer. */
export function assignableRoles(actor: Role): Role[] {
  if (actor === 'OWNER') return ['ADMIN', 'MEMBER', 'VIEWER'];
  if (actor === 'ADMIN') return ['MEMBER', 'VIEWER'];
  return [];
}

/** Whether an actor may change the role of, or remove, a member holding `target`. */
export function canManageMember(actor: Role, target: Role): boolean {
  if (target === 'OWNER') return false;
  if (actor === 'OWNER') return true;
  if (actor === 'ADMIN') return ROLE_RANK[target] < ROLE_RANK.ADMIN;
  return false;
}
