import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TokenScope } from '@prisma/client';
import { IsIn, IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Ctx, NoApiToken, RequireVerified, Trim, type ReqCtx } from '../common/context';
import { TokensService } from './tokens.service';

export class CreateTokenDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @IsIn(Object.values(TokenScope))
  scope: TokenScope;

  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays: number;
}

@ApiTags('tokens')
@ApiBearerAuth()
@NoApiToken()
@Controller('me/tokens')
export class TokensController {
  constructor(private readonly tokens: TokensService) {}

  @Get()
  list(@Ctx() ctx: ReqCtx) {
    return this.tokens.list(ctx.userId);
  }

  @RequireVerified()
  @Post()
  create(@Ctx() ctx: ReqCtx, @Body() dto: CreateTokenDto) {
    return this.tokens.create(ctx, dto);
  }

  @HttpCode(204)
  @Delete(':id')
  revoke(@Ctx() ctx: ReqCtx, @Param('id') id: string) {
    return this.tokens.revoke(ctx, id);
  }
}

@Module({ controllers: [TokensController] })
export class TokensModule {}
