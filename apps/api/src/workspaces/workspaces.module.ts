import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { InvitesService } from './invites.service';
import { InvitesController, WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  imports: [AttachmentsModule],
  providers: [WorkspacesService, InvitesService],
  controllers: [WorkspacesController, InvitesController],
})
export class WorkspacesModule {}
