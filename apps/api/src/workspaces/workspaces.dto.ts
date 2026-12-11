import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Role } from '@prisma/client';
import { Trim } from '../common/context';

const NON_OWNER_ROLES = ['ADMIN', 'MEMBER', 'VIEWER'] as const;

export class CreateWorkspaceDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;
}

export class UpdateWorkspaceDto extends CreateWorkspaceDto {}

export class DeleteWorkspaceDto {
  /** Must equal the workspace name exactly. */
  @IsString()
  confirmName: string;
}

export class ChangeRoleDto {
  @IsIn(NON_OWNER_ROLES)
  role: Exclude<Role, 'OWNER'>;
}

export class TransferOwnershipDto {
  @IsUUID()
  userId: string;
}

export class CreateInviteDto {
  @IsIn(NON_OWNER_ROLES)
  role: Exclude<Role, 'OWNER'>;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  expiresInDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  maxUses?: number;
}
