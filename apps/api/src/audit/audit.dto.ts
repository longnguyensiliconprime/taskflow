import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export const AUDIT_CATEGORIES = ['workspace', 'member', 'invite', 'ownership', 'board', 'column', 'card', 'comment', 'attachment', 'webhook'] as const;

export class AuditQueryDto {
  /** Action prefix, e.g. `card` matches `card.created`, `card.moved`... */
  @IsOptional()
  @IsIn(AUDIT_CATEGORIES)
  category?: (typeof AUDIT_CATEGORIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(60)
  action?: string;

  @IsOptional()
  @IsUUID()
  actorId?: string;

  @IsOptional()
  @IsUUID()
  entityId?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
