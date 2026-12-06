import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe,
  Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { isSystemAdministrator, SUPER_ADMIN_ROLE_CODE, SUPER_ADMIN_USERNAME } from '@hb-oms/shared';
import type { Response } from 'express';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { OperationLog } from '../../common/decorators/operation-log.decorator';
import { RequireAnyPermissions, RequirePermissions } from '../../common/decorators/permissions.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { CustomerDisplayInterceptor } from '../../common/interceptors/customer-display.interceptor';
import { sendXlsx } from '../../common/utils/excel-response.util';
import {
  CreateStocktakeDto, CreateStocktakeFoundDto, PostStocktakeDto, QueryStocktakeCandidatesDto, QueryStocktakeDto,
  QueryStocktakeExportDto, QueryStocktakeRegisterDto, ReverseStocktakeDto, SaveStocktakeCountsDto, StartStocktakeDto, StartStocktakeShutdownDto,
  UpdateStocktakeLineDto, UpdateStocktakeSettingsDto,
} from './dto/stocktake.dto';
import { StocktakeService } from './stocktake.service';
import { StocktakeExcelService } from './stocktake-excel.service';

@Controller('stocktake')
export class StocktakeController {
  constructor(private readonly service: StocktakeService, private readonly excel: StocktakeExcelService) {}

  @Get()
  @RequirePermissions('stocktake')
  list(@Query() query: QueryStocktakeDto) {
    return this.service.list(query);
  }

  @Get('candidates')
  @RequirePermissions('stocktake:manage')
  @UseInterceptors(CustomerDisplayInterceptor)
  candidates(@Query() query: QueryStocktakeCandidatesDto) {
    return this.service.candidates(query);
  }

  @Get('candidates/ids')
  @RequirePermissions('stocktake:manage')
  candidateIds(@Query() query: QueryStocktakeCandidatesDto) {
    return this.service.candidateIds(query);
  }

  @Get('pending')
  @RequirePermissions('stocktake')
  pending() {
    return this.service.pending();
  }

  @Get('unassigned')
  @RequirePermissions('stocktake')
  unassigned() {
    return this.service.unassigned();
  }

  @Get('register')
  @RequirePermissions('stocktake')
  register(@Query() query: QueryStocktakeRegisterDto) {
    return this.service.register(query);
  }

  @Get('settings')
  @RequirePermissions('config:update')
  settings(@CurrentUser() user: CurrentUserPayload) {
    this.assertAdmin(user);
    return this.service.settings();
  }

  @Put('settings')
  @RequirePermissions('config:update')
  @OperationLog('库存盘点', '修改盘点设置')
  saveSettings(@Body() dto: UpdateStocktakeSettingsDto, @CurrentUser() user: CurrentUserPayload) {
    this.assertAdmin(user);
    return this.service.updateSettings(dto);
  }

  @Get('shutdown/current')
  @RequirePermissions('stocktake')
  currentShutdown() {
    return this.service.currentShutdown();
  }

  @Post('shutdown/start')
  @RequirePermissions('stocktake:shutdown')
  @OperationLog('库存盘点', '开始停产盘点')
  startShutdown(@Body() dto: StartStocktakeShutdownDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.startShutdown(dto, user);
  }

  @Get('shutdown/pending-ledgers')
  @RequireAnyPermissions('stock-balance', 'part-stock', 'dull-stock')
  async pendingShutdownLedgers(@CurrentUser() user: CurrentUserPayload) {
    const pending = await this.service.pendingShutdownLedgers();
    if (user.username === SUPER_ADMIN_USERNAME && user.roleCodes.includes(SUPER_ADMIN_ROLE_CODE)) return pending;
    const menu = { finished: 'stock-balance', part: 'part-stock', dull: 'dull-stock' };
    return pending.filter(ledger => user.permissions.includes(menu[ledger]));
  }

  @Post('shutdown/:id/resume')
  @RequirePermissions('stocktake:shutdown')
  @OperationLog('库存盘点', '恢复收发和装配')
  resumeShutdown(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.endShutdownPhase(id, 'resume', user);
  }

  @Post('shutdown/:id/finish')
  @RequirePermissions('stocktake:shutdown')
  @OperationLog('库存盘点', '停产盘点结案')
  finishShutdown(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.endShutdownPhase(id, 'finish', user);
  }

  @Get(':id')
  @RequirePermissions('stocktake')
  @UseInterceptors(CustomerDisplayInterceptor)
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.service.detail(id);
  }

  @Get(':id/lines/:lineId/history')
  @RequirePermissions('stocktake')
  history(@Param('id', ParseIntPipe) id: number, @Param('lineId', ParseIntPipe) lineId: number) {
    return this.service.countHistory(id, lineId);
  }

  @Post()
  @RequirePermissions('stocktake:manage')
  @OperationLog('库存盘点', '建单')
  create(@Body() dto: CreateStocktakeDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.create(dto, user);
  }

  @Post(':id/start')
  @RequirePermissions('stocktake:manage')
  @OperationLog('库存盘点', '开始盘点')
  start(@Param('id', ParseIntPipe) id: number, @Body() dto: StartStocktakeDto) {
    return this.service.start(id, dto);
  }

  @Post(':id/count')
  @RequirePermissions('stocktake:count')
  @OperationLog('库存盘点', '录入初盘')
  count(@Param('id', ParseIntPipe) id: number, @Body() dto: SaveStocktakeCountsDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.saveCounts(id, { ...dto, stage: 'initial' }, user);
  }

  @Post(':id/recount')
  @RequirePermissions('stocktake:recount')
  @OperationLog('库存盘点', '录入复盘')
  recount(@Param('id', ParseIntPipe) id: number, @Body() dto: SaveStocktakeCountsDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.saveCounts(id, { ...dto, stage: 'recount' }, user);
  }

  @Post(':id/submit-initial')
  @RequirePermissions('stocktake:count')
  @OperationLog('库存盘点', '提交初盘')
  submit(@Param('id', ParseIntPipe) id: number) {
    return this.service.submitInitial(id);
  }

  @Post(':id/found')
  @RequirePermissions('stocktake:count')
  @OperationLog('库存盘点', '登记账外成品')
  found(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateStocktakeFoundDto) {
    return this.service.addFound(id, dto);
  }

  @Put(':id/lines/:lineId')
  @RequireAnyPermissions('stocktake:recount', 'stocktake:post')
  @OperationLog('库存盘点', '保存差异处理')
  updateLine(
    @Param('id', ParseIntPipe) id: number, @Param('lineId', ParseIntPipe) lineId: number,
    @Body() dto: UpdateStocktakeLineDto, @CurrentUser() user: CurrentUserPayload,
  ) {
    if (dto.disposition && !isSystemAdministrator(user.username, user.roleCodes) && !user.permissions.includes('stocktake:post')) {
      throw new ForbiddenException('选择账外成品去向需要「确认库存调整」权限');
    }
    return this.service.updateLine(id, lineId, dto);
  }

  @Post(':id/lines/:lineId/refresh')
  @RequirePermissions('stocktake:manage')
  @OperationLog('库存盘点', '重新取数')
  refresh(@Param('id', ParseIntPipe) id: number, @Param('lineId', ParseIntPipe) lineId: number) {
    return this.service.refreshLine(id, lineId);
  }

  @Get(':id/post-preview')
  @RequirePermissions('stocktake:post')
  preview(@Param('id', ParseIntPipe) id: number) {
    return this.service.preview(id);
  }

  @Post(':id/post')
  @RequirePermissions('stocktake:post')
  @OperationLog('库存盘点', '确认库存调整')
  post(@Param('id', ParseIntPipe) id: number, @Body() dto: PostStocktakeDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.post(id, dto, user);
  }

  @Post(':id/reverse')
  @RequirePermissions('stocktake:reverse')
  @OperationLog('库存盘点', '冲销差异')
  reverse(@Param('id', ParseIntPipe) id: number, @Body() dto: ReverseStocktakeDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.reverse(id, dto, user);
  }

  @Post(':id/cancel')
  @RequirePermissions('stocktake:manage')
  @OperationLog('库存盘点', '取消盘点')
  cancel(@Param('id', ParseIntPipe) id: number) {
    return this.service.cancel(id);
  }

  @Delete(':id')
  @RequirePermissions('stocktake:manage')
  @OperationLog('库存盘点', '删除盘点单', {
    successDescription: (response) => {
      const result = response as { docNo?: string; data?: { docNo?: string } } | undefined;
      const docNo = result?.data?.docNo ?? result?.docNo;
      return docNo ? `删除盘点单 ${docNo}` : undefined;
    },
  })
  removeTask(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: number) {
    return this.service.removeTask(id, userId);
  }

  @Get(':id/export')
  @RequirePermissions('stocktake:export')
  @SkipTransform()
  async export(@Param('id', ParseIntPipe) id: number, @Query() query: QueryStocktakeExportDto, @Res() res: Response) {
    const result = await this.excel.export(id, !!query.countOnly, query.stage, query.layout);
    if ('total' in result) return res.json({ code: 0, data: { total: result.total }, message: '成功' });
    sendXlsx(res, result.buffer!, result.filename!);
  }

  @Post(':id/import-initial')
  @RequirePermissions('stocktake:count')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @OperationLog('库存盘点', '导入初盘')
  importInitial(@Param('id', ParseIntPipe) id: number, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: CurrentUserPayload) {
    if (!file?.buffer) throw new BadRequestException('请选择盘点 Excel 文件');
    return this.excel.import(id, 'initial', file.buffer, user);
  }

  @Post(':id/import-recount')
  @RequirePermissions('stocktake:recount')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @OperationLog('库存盘点', '导入复盘')
  importRecount(@Param('id', ParseIntPipe) id: number, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: CurrentUserPayload) {
    if (!file?.buffer) throw new BadRequestException('请选择复盘 Excel 文件');
    return this.excel.import(id, 'recount', file.buffer, user);
  }

  private assertAdmin(user: CurrentUserPayload) {
    if (!isSystemAdministrator(user.username, user.roleCodes)) throw new ForbiddenException('仅管理员可维护盘点设置');
  }
}
