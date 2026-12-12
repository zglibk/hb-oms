import { CustomerDisplayInterceptor } from '../../common/interceptors/customer-display.interceptor';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FinishedStockService } from './finished-stock.service';
import { PdfService } from '../../common/services/pdf.service';
import {
  ConfirmFinishedDocDto,
  CreateFinishedDocDto,
  QueryBalanceDto,
  QueryFinishedDocDto,
  QueryFinishedLineDto,
  QueryStockGroupOptionDto,
  ReverseFinishedDocDto,
  SaveFinishedStockColumnsDto,
  UpdateFinishedDocDto,
  PrintDocumentQueryDto,
  ImportFinishedBalanceDto,
} from './dto/finished-stock.dto';
import {
  RequireAnyPermissions,
  RequirePermissions,
} from '../../common/decorators/permissions.decorator';
import { OperationLog } from '../../common/decorators/operation-log.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { sendXlsx, sendXlsxFile } from '../../common/utils/excel-response.util';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PrintConfigService } from '../print-config/print-config.service';

/**
 * 读权限口径（§二）：单据列表/详情用菜单权限点 `finished-stock`，
 * 结存查询是独立菜单故用 `stock-balance`（两个页面可分开授权）。
 */
@UseInterceptors(CustomerDisplayInterceptor)
@Controller('finished-stock')
export class FinishedStockController {
  constructor(
    private readonly service: FinishedStockService,
    // 送货单 PDF 走同一个单例浏览器（@Global 的 CommonModule 已 exports），
    // 内存纪律见 PdfService 头注释
    private readonly pdfService: PdfService,
    private readonly printConfigService: PrintConfigService,
  ) {}

  @Get()
  @RequirePermissions('finished-stock')
  async list(@Query() query: QueryFinishedDocDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findList(query, user);
  }

  @Get('lines')
  @RequirePermissions('finished-stock')
  async listLines(@Query() query: QueryFinishedLineDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findLines(query, user);
  }

  @Get('column-preferences')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('finished-stock')
  getColumnPreferences(@CurrentUser('id') userId: number) {
    return this.service.getColumnPreferences(userId);
  }

  @Put('column-preferences')
  @RequirePermissions('finished-stock')
  @OperationLog('成品出入库', '保存显示列设置')
  saveColumnPreferences(@CurrentUser('id') userId: number, @Body() dto: SaveFinishedStockColumnsDto) {
    return this.service.saveColumnPreferences(userId, dto);
  }

  @Get('shutdown-status')
  @RequireAnyPermissions('finished-stock', 'finished-stock:create', 'finished-stock:update')
  shutdownStatus() {
    return this.service.shutdownStatus();
  }

  /**
   * 导出当前筛选的出入库记录（一行一条明细）；@SkipTransform 返回文件流。
   * **必须注册在 `:id` 之前**——否则 `export` 会被参数路由吃掉，ParseIntPipe 直接报错。
   */
  @Get('export')
  @SkipTransform()
  @RequirePermissions('finished-stock:export')
  @OperationLog('成品出入库', '导出出入库记录')
  async exportList(@Query() query: QueryFinishedDocDto, @Res() res: Response, @CurrentUser() user: CurrentUserPayload) {
    const directory = await mkdtemp(join(tmpdir(), 'hb-oms-finished-export-'));
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.once('close', onClose);
    try {
      if (res.destroyed) return;
      const path = join(directory, 'export.xlsx');
      const name = query.exportMode === 'split' ? '成品出入库记录-按方向分表.xlsx' : '成品出入库记录.xlsx';
      await this.service.exportExcel(query, user, path, controller.signal);
      if (!res.destroyed) await sendXlsxFile(res, path, name);
    } catch (error) {
      if (!res.destroyed) throw error;
    } finally {
      res.off('close', onClose);
      await Promise.all((await readdir(directory)).map((name) => unlink(join(directory, name))));
      await rmdir(directory);
    }
  }

  /** 成品库存（结存查询）；注册在 :id 之前，避免被参数路由拦截 */
  @Get('balance')
  @RequirePermissions('stock-balance')
  async balance(@Query() query: QueryBalanceDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findBalance(query, user);
  }

  /**
   * 导出当前筛选的成品库存；@SkipTransform 返回文件流。
   * 与下面两个 balance/* 路由一样，**必须注册在 `:id` 之前**。
   */
  @Get('balance/export')
  @SkipTransform()
  @RequirePermissions('stock-balance:export')
  @OperationLog('成品库存', '导出成品库存')
  async balanceExport(@Query() query: QueryBalanceDto, @Res() res: Response, @CurrentUser() user: CurrentUserPayload) {
    const buffer = await this.service.exportBalance(query, user);
    sendXlsx(res, buffer, '成品库存.xlsx');
  }

  /** 下载导入模板（预填可录期初的产品行，只留「期初数量」待填） */
  @Get('balance/import-template')
  @SkipTransform()
  @RequirePermissions('stock-balance:import')
  async balanceImportTemplate(@Res() res: Response, @CurrentUser() user: CurrentUserPayload) {
    const buffer = await this.service.buildBalanceImportTemplate(user);
    sendXlsx(res, buffer, '成品库存导入模板.xlsx');
  }

  /**
   * 批量导入成品库存：汇成一张 FGO 期初单并立即生效，**由单据驱动余额**
   * （§5.6：确认是唯一驱动余额的入口，任何地方都不得直接改 t_finished_balance）。
   * 整批全有全无，失败时 errors 逐行回传。
   */
  @Post('balance/import')
  @RequirePermissions('stock-balance:import')
  @OperationLog('成品库存', '批量导入成品库存')
  @UseInterceptors(FileInterceptor('file'))
  async balanceImport(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: ImportFinishedBalanceDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    if (!file?.buffer) throw new BadRequestException('请选择要导入的 Excel 文件');
    return this.service.importBalanceFromExcel(
      file.buffer,
      dto,
      user,
    );
  }

  /**
   * 可出入库的**订单产品行**选项（附可入库量与当前结存）。
   * 路径沿用 group-options：前端已在用，改路径要动前端与权限说明，收益为零。
   * 跨页引用：成品出入库表单与期初录入页共用，故任一菜单即可（OR）。
   */
  @Get('group-options')
  @RequireAnyPermissions('finished-stock', 'opening')
  async groupOptions(@Query() query: QueryStockGroupOptionDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findGroupOptions(query, user);
  }

  /**
   * 产品选择器的客户 / 产品型号 / 产品类型 / 表面处理 / 颜色去重下拉项。
   * 与 group-options 同源且同为跨页引用接口，必须注册在 `:id` 之前。
   */
  @Get('group-filter-options')
  @RequireAnyPermissions('finished-stock', 'opening')
  async groupFilterOptions(@Query() query: QueryStockGroupOptionDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findGroupFilterOptions(query, user);
  }

  @Get(':id')
  @RequirePermissions('finished-stock')
  async detail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findOne(id, user);
  }

  @Post()
  @RequirePermissions('finished-stock:create')
  @OperationLog('成品出入库', '新增单据')
  async create(@Body() dto: CreateFinishedDocDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.create(dto, user);
  }

  @Put(':id')
  @RequirePermissions('finished-stock:update')
  @OperationLog('成品出入库', '编辑单据')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFinishedDocDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.update(id, dto, user);
  }

  /** 确认：入库校验装配闸门、出库校验结存，同事务驱动余额 */
  @Post(':id/confirm-preview')
  @RequirePermissions('finished-stock:confirm')
  async confirmPreview(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload, @Body() dto: ConfirmFinishedDocDto) {
    return this.service.confirmPreview(id, user, dto);
  }

  @Post(':id/confirm')
  @RequirePermissions('finished-stock:confirm')
  @OperationLog('成品出入库', '确认单据')
  async confirm(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload, @Body() dto: ConfirmFinishedDocDto) {
    return this.service.confirm(id, user, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions('finished-stock:cancel')
  @OperationLog('成品出入库', '作废单据')
  async cancel(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.cancel(id, user);
  }

  @Delete(':id')
  @RequirePermissions('finished-stock:delete')
  @OperationLog('成品出入库', '删除单据', {
    successDescription: (response) => {
      const result = response as { docNo?: string; data?: { docNo?: string } } | undefined;
      const docNo = result?.data?.docNo ?? result?.docNo;
      return docNo ? `删除出入库单 ${docNo}` : undefined;
    },
  })
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.remove(id, user);
  }

  /**
   * 送货单取数（打印页用）。读权限即页面菜单码（§2.1）——能看出库单就能看这张单的送货信息。
   * 两段路径不会被上面的 `:id` 拦截（`:id` 只匹配单段），无需调整注册顺序。
   */
  @Get(':id/delivery-note')
  @RequirePermissions('finished-stock')
  async deliveryNote(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.buildDeliveryNote(id, user);
  }

  /**
   * 送货单 PDF：服务端用无头浏览器渲染**前端那张打印页**再回传文件，点一下直接下载。
   * 不另拼一份 HTML 模板——两套模板必然漂移（同生产任务单先例）。
   */
  @Get(':id/delivery-note-pdf')
  @SkipTransform()
  @RequirePermissions('finished-stock:print')
  @OperationLog('成品出入库', '导出送货单PDF')
  async deliveryNotePdf(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PrintDocumentQueryDto,
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    // 先取一次数：单据不存在/不是销售出库/已作废时直接报错，省得白起浏览器
    const note = await this.service.buildDeliveryNote(id, user);
    // 纸型不存在、停用、未发布或版本不匹配时在启动浏览器前直接返回明确中文错误。
    await this.printConfigService.runtime({
      documentType: 'delivery_note',
      profileId: query.profileId,
      version: query.version,
    });
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const buf = await this.pdfService.renderPrintPage(
      this.printPageUrl('/finished-stock/delivery-note', id, query),
      token,
    );
    const filename = `送货单-${note.deliveryNo || note.docNo}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="delivery-note.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  }

  /**
   * 入库单取数（打印页用）。一张**生产入库单**出一张入库单，交仓库收货签字。
   * 读权限同送货单：即页面菜单码（§2.1）——能看入库单就能看这张单的打印信息。
   */
  @Get(':id/inbound-note')
  @RequirePermissions('finished-stock')
  async inboundNote(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.buildInboundNote(id, user);
  }

  /**
   * 入库单 PDF：同送货单，服务端渲染**前端那张打印页**再回传文件。
   * 纸面尺寸取本次选择的已发布纸型——`PdfService` 用 `preferCSSPageSize`，纸张由打印页的 @page 决定，
   * 服务端不必也不该再定义一份。
   */
  @Get(':id/inbound-note-pdf')
  @SkipTransform()
  @RequirePermissions('finished-stock:print')
  @OperationLog('成品出入库', '导出入库单PDF')
  async inboundNotePdf(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PrintDocumentQueryDto,
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    // 先取一次数：单据不存在/不是生产入库/已作废时直接报错，省得白起浏览器
    const note = await this.service.buildInboundNote(id, user);
    await this.printConfigService.runtime({
      documentType: 'inbound_note',
      profileId: query.profileId,
      version: query.version,
    });
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const buf = await this.pdfService.renderPrintPage(
      this.printPageUrl('/finished-stock/inbound-note', id, query),
      token,
    );
    const filename = `入库单-${note.docNo}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="inbound-note.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  }

  /**
   * 打印页在**服务器内网**的地址（同 order.controller 的 printPageUrl）。
   * 生产：Nginx 的 `/oms/admin/`（SPA base）；开发：Vite dev server 5174。
   */
  private printPageUrl(path: string, id: number, query: PrintDocumentQueryDto = {}): string {
    const base = (process.env.PRINT_BASE_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '');
    const params = new URLSearchParams({ id: String(id) });
    if (query.profileId) params.set('profileId', String(query.profileId));
    if (query.version) params.set('version', String(query.version));
    if (query.templateCode) params.set('templateCode', query.templateCode);
    return `${base}${path}?${params.toString()}`;
  }

  /** 红字冲销：生成方向相反的 FGR 单并自动确认，原单不变 */
  @Post(':id/reverse-preview')
  @RequirePermissions('finished-stock:reverse')
  previewReverse(@Param('id', ParseIntPipe) id: number, @Body() dto: ReverseFinishedDocDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.previewReverse(id, dto, user);
  }

  @Post(':id/reverse')
  @RequirePermissions('finished-stock:reverse')
  @OperationLog('成品出入库', '红字冲销')
  async reverse(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReverseFinishedDocDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.reverse(id, dto, user);
  }
}
