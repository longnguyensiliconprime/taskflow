import { Module } from '@nestjs/common';
import { BoardsController, CardsController } from './boards.controller';
import { BoardsService } from './boards.service';
import { CardsService } from './cards.service';

@Module({ providers: [BoardsService, CardsService], controllers: [BoardsController, CardsController] })
export class BoardsModule {}
