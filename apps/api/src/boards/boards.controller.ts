import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, type ReqCtx } from '../common/context';
import {
  ColumnNameDto,
  CommentDto,
  CreateBoardDto,
  CreateCardDto,
  MoveCardDto,
  MoveColumnDto,
  UpdateBoardDto,
  UpdateCardDto,
} from './boards.dto';
import { BoardsService } from './boards.service';
import { CardsService } from './cards.service';

@ApiTags('boards')
@ApiBearerAuth()
@Controller()
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get('workspaces/:wsId/boards')
  list(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string) {
    return this.boards.list(ctx.userId, wsId);
  }

  @Post('workspaces/:wsId/boards')
  create(@Ctx() ctx: ReqCtx, @Param('wsId') wsId: string, @Body() dto: CreateBoardDto) {
    return this.boards.create(ctx, wsId, dto);
  }

  /** Board with columns, active cards, the caller's permissions and assignable members. */
  @Get('boards/:boardId')
  get(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string) {
    return this.boards.get(ctx.userId, boardId);
  }

  @Patch('boards/:boardId')
  update(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string, @Body() dto: UpdateBoardDto) {
    return this.boards.update(ctx, boardId, dto);
  }

  @HttpCode(204)
  @Delete('boards/:boardId')
  remove(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string) {
    return this.boards.remove(ctx, boardId);
  }

  @Get('boards/:boardId/archived-cards')
  archived(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string) {
    return this.boards.archivedCards(ctx.userId, boardId);
  }

  @Post('boards/:boardId/columns')
  createColumn(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string, @Body() dto: ColumnNameDto) {
    return this.boards.createColumn(ctx, boardId, dto);
  }

  @Patch('columns/:columnId')
  renameColumn(@Ctx() ctx: ReqCtx, @Param('columnId') columnId: string, @Body() dto: ColumnNameDto) {
    return this.boards.renameColumn(ctx, columnId, dto);
  }

  @HttpCode(200)
  @Post('columns/:columnId/move')
  moveColumn(@Ctx() ctx: ReqCtx, @Param('columnId') columnId: string, @Body() dto: MoveColumnDto) {
    return this.boards.moveColumn(ctx, columnId, dto);
  }

  @HttpCode(204)
  @Delete('columns/:columnId')
  removeColumn(@Ctx() ctx: ReqCtx, @Param('columnId') columnId: string) {
    return this.boards.removeColumn(ctx, columnId);
  }
}

@ApiTags('cards')
@ApiBearerAuth()
@Controller()
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Post('boards/:boardId/cards')
  create(@Ctx() ctx: ReqCtx, @Param('boardId') boardId: string, @Body() dto: CreateCardDto) {
    return this.cards.create(ctx, boardId, dto);
  }

  @Get('cards/:cardId')
  get(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string) {
    return this.cards.get(ctx.userId, cardId);
  }

  @Patch('cards/:cardId')
  update(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string, @Body() dto: UpdateCardDto) {
    return this.cards.update(ctx, cardId, dto);
  }

  @HttpCode(200)
  @Post('cards/:cardId/move')
  move(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string, @Body() dto: MoveCardDto) {
    return this.cards.move(ctx, cardId, dto);
  }

  @HttpCode(200)
  @Post('cards/:cardId/archive')
  archive(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string) {
    return this.cards.archive(ctx, cardId);
  }

  @HttpCode(200)
  @Post('cards/:cardId/restore')
  restore(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string) {
    return this.cards.restore(ctx, cardId);
  }

  @HttpCode(204)
  @Delete('cards/:cardId')
  remove(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string) {
    return this.cards.remove(ctx, cardId);
  }

  @Post('cards/:cardId/comments')
  addComment(@Ctx() ctx: ReqCtx, @Param('cardId') cardId: string, @Body() dto: CommentDto) {
    return this.cards.addComment(ctx, cardId, dto);
  }

  @Patch('comments/:commentId')
  editComment(@Ctx() ctx: ReqCtx, @Param('commentId') commentId: string, @Body() dto: CommentDto) {
    return this.cards.editComment(ctx, commentId, dto);
  }

  @HttpCode(204)
  @Delete('comments/:commentId')
  removeComment(@Ctx() ctx: ReqCtx, @Param('commentId') commentId: string) {
    return this.cards.removeComment(ctx, commentId);
  }
}
