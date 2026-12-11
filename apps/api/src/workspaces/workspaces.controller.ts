import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, NoApiToken, RequireVerified, type ReqCtx } from '../common/context';
import { InvitesService } from './invites.service';
import {
  ChangeRoleDto,
  CreateInviteDto,
  CreateWorkspaceDto,
  DeleteWorkspaceDto,
  TransferOwnershipDto,
  UpdateWorkspaceDto,
} from './workspaces.dto';
import { WorkspacesService } from './workspaces.service';

@ApiTags('workspaces')
@ApiBearerAuth()
@Controller('workspaces')
export class WorkspacesController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly invites: InvitesService,
  ) {}

  @Get()
  list(@Ctx() ctx: ReqCtx) {
    return this.workspaces.listMine(ctx.userId);
  }

  @RequireVerified()
  @Post()
  create(@Ctx() ctx: ReqCtx, @Body() dto: CreateWorkspaceDto) {
    return this.workspaces.create(ctx, dto);
  }

  @Get(':wsId')
  get(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.workspaces.get(ctx.userId, wsId);
  }

  @Patch(':wsId')
  update(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: UpdateWorkspaceDto) {
    return this.workspaces.update(ctx, wsId, dto);
  }

  /** Owner only; body must repeat the workspace name. */
  @NoApiToken()
  @HttpCode(204)
  @Delete(':wsId')
  remove(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: DeleteWorkspaceDto) {
    return this.workspaces.remove(ctx, wsId, dto.confirmName);
  }

  @Get(':wsId/members')
  members(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.workspaces.members(ctx.userId, wsId);
  }

  @Patch(':wsId/members/:userId')
  changeRole(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Param('userId') userId: string, @Body() dto: ChangeRoleDto) {
    return this.workspaces.changeRole(ctx, wsId, userId, dto);
  }

  @HttpCode(204)
  @Delete(':wsId/members/:userId')
  removeMember(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Param('userId') userId: string) {
    return this.workspaces.removeMember(ctx, wsId, userId);
  }

  @HttpCode(204)
  @Post(':wsId/leave')
  leave(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.workspaces.leave(ctx, wsId);
  }

  @NoApiToken()
  @HttpCode(200)
  @Post(':wsId/transfer-ownership')
  transfer(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: TransferOwnershipDto) {
    return this.workspaces.transferOwnership(ctx, wsId, dto.userId);
  }

  @Get(':wsId/invites')
  listInvites(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.invites.list(ctx.userId, wsId);
  }

  @Post(':wsId/invites')
  createInvite(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: CreateInviteDto) {
    return this.invites.create(ctx, wsId, dto);
  }

  @HttpCode(204)
  @Delete(':wsId/invites/:inviteId')
  revokeInvite(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Param('inviteId') inviteId: string) {
    return this.invites.revoke(ctx, wsId, inviteId);
  }
}

@ApiTags('invites')
@ApiBearerAuth()
@Controller('invites')
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Get(':token')
  preview(@Ctx() ctx: ReqCtx, @Param('token') token: string) {
    return this.invites.preview(ctx.userId, token);
  }

  @RequireVerified()
  @HttpCode(200)
  @Post(':token/accept')
  accept(@Ctx() ctx: ReqCtx, @Param('token') token: string) {
    return this.invites.accept(ctx, token);
  }
}
