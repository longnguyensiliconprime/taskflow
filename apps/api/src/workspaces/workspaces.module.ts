import { Module } from '@nestjs/common';
import { InvitesService } from './invites.service';
import { InvitesController, WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  providers: [WorkspacesService, InvitesService],
  controllers: [WorkspacesController, InvitesController],
})
export class WorkspacesModule {}
