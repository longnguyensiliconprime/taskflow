import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessService } from '../access/access.service';
import { Ctx, type ReqCtx } from '../common/context';
import { AuditQueryDto } from './audit.dto';
import { AuditService } from './audit.service';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('workspaces/:wsId/audit')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  /** Owner/Admin only. Newest first, cursor-paginated. */
  @Get()
  async list(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Query() q: AuditQueryDto) {
    await this.access.requireRole(ctx.userId, wsId, 'ADMIN');
    return this.audit.list(wsId, q);
  }
}
