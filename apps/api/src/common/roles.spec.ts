import { assignableRoles, atLeast, canManageMember } from './roles';

describe('roles', () => {
  it('ranks roles', () => {
    expect(atLeast('OWNER', 'ADMIN')).toBe(true);
    expect(atLeast('ADMIN', 'ADMIN')).toBe(true);
    expect(atLeast('MEMBER', 'ADMIN')).toBe(false);
    expect(atLeast('VIEWER', 'MEMBER')).toBe(false);
  });

  it('never lets anyone assign OWNER directly', () => {
    for (const r of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const) {
      expect(assignableRoles(r)).not.toContain('OWNER');
    }
  });

  it('lets only the owner grant ADMIN', () => {
    expect(assignableRoles('OWNER')).toContain('ADMIN');
    expect(assignableRoles('ADMIN')).toEqual(['MEMBER', 'VIEWER']);
    expect(assignableRoles('MEMBER')).toEqual([]);
  });

  it('limits who can manage whom', () => {
    expect(canManageMember('OWNER', 'ADMIN')).toBe(true);
    expect(canManageMember('ADMIN', 'ADMIN')).toBe(false);
    expect(canManageMember('ADMIN', 'MEMBER')).toBe(true);
    expect(canManageMember('ADMIN', 'OWNER')).toBe(false);
    expect(canManageMember('OWNER', 'OWNER')).toBe(false);
    expect(canManageMember('MEMBER', 'VIEWER')).toBe(false);
  });
});
