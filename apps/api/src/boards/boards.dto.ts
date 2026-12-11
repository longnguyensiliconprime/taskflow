import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { BoardVisibility, Priority } from '@prisma/client';
import { Trim } from '../common/context';

const VISIBILITIES = ['PRIVATE', 'WORKSPACE'] as const;
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;

export class CreateBoardDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsIn(VISIBILITIES)
  visibility?: BoardVisibility;

  /** Initial columns, in order. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(60, { each: true })
  columns?: string[];
}

export class UpdateBoardDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsIn(VISIBILITIES)
  visibility?: BoardVisibility;
}

export class ColumnNameDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name: string;
}

export class MoveColumnDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  index: number;
}

export class CreateCardDto {
  @IsUUID()
  columnId: string;

  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string;

  @IsOptional()
  @IsUUID()
  assigneeId?: string | null;

  @IsOptional()
  @IsISO8601()
  dueDate?: string | null;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;
}

/** `null` clears a field; omitting it leaves it unchanged. */
export class UpdateCardDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string | null;

  @IsOptional()
  @IsUUID()
  assigneeId?: string | null;

  @IsOptional()
  @IsISO8601()
  dueDate?: string | null;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: Priority;

  /** Card version the client edited from; used to report overwritten changes. */
  @IsOptional()
  @IsInt()
  @Min(0)
  baseVersion?: number;
}

export class MoveCardDto {
  @IsUUID()
  columnId: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  index: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  baseVersion?: number;
}

export class CommentDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  body: string;
}
