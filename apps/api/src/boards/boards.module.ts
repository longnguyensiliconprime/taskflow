import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { BoardsController, CardsController } from './boards.controller';
import { BoardsService } from './boards.service';
import { CardsService } from './cards.service';

@Module({
  imports: [AttachmentsModule],
  providers: [BoardsService, CardsService],
  controllers: [BoardsController, CardsController],
})
export class BoardsModule {}
