import { CustomerDisplayInterceptor } from '../../common/interceptors/customer-display.interceptor';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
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
import { Request, Response } from 'express';
import { DullStockService } from './dull-stock.service';
import {
  CreateDullStockDto,
  CreateDullStockFlowDto,
  QueryDullStockDto,
  QueryDullStockFlowDto,
  DullStockPrintQueryDto,
  UpdateDullStockDto,
} from './dto/dull-stock.dto';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { OperationLog } from '../../common/decorators/operation-log.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { sendXlsx } from '../../common/utils/excel-response.util';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PdfService } from '../../common/services/pdf.service';
import { PrintConfigService } from '../print-config/print-config.service';

/**
 * 读权限口径（§2.1）：全部只读接口用菜单权限点 `dull-stock`，
 * 写操作另需 `dull-stock:create` / `:update` / `:delete` / `:stock`。
 */
@UseInterceptors(CustomerDisplayInterceptor)
@Controller('dull-stock')
export class DullStockController {
  constructor(
    private readonly service: DullStockService,
    private readonly pdfService: PdfService,
    private readonly printConfigService: PrintConfigService,
  ) {}

  @Get()
  @RequirePermissions('dull-stock')
  async list(@Query() query: QueryDullStockDto) {
    return this.service.findList(query);
  }

  /** 当前筛选下的行数与结存合计（各行单位不同，合计一律折成支） */
  @Get('summary')
  @RequirePermissions('dull-stock')
  async summary(@Query() query: QueryDullStockDto) {
    return this.service.findSummary(query);
  }

  /** 库存变动流水（按档案行下钻），逐行附推导出的「变动后结存」 */
  @Get('flow')
  @RequirePermissions('dull-stock')
  async flowList(@Query() query: QueryDullStockFlowDto) {
    return this.service.findFlowList(query);
  }

  /** 呆滞品“出货”流水送货单取数。 */
  @Get('flow/:flowId/delivery-note')
  @RequirePermissions('dull-stock')
  async deliveryNote(@Param('flowId', ParseIntPipe) flowId: number) {
    return this.service.buildDeliveryNote(flowId);
  }

  /** 复用现有送货单纸型，由服务端渲染同一前端打印页生成 PDF。 */
  @Get('flow/:flowId/delivery-note-pdf')
  @SkipTransform()
  @RequirePermissions('dull-stock:print')
  @OperationLog('呆滞品管理', '导出送货单PDF')
  async deliveryNotePdf(
    @Param('flowId', ParseIntPipe) flowId: number,
    @Query() query: DullStockPrintQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const note = await this.service.buildDeliveryNote(flowId);
    await this.printConfigService.runtime({
      documentType: 'delivery_note',
      profileId: query.profileId,
      version: query.version,
    });
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const base = (process.env.PRINT_BASE_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '');
    const params = new URLSearchParams({ id: String(flowId) });
    if (query.profileId) params.set('profileId', String(query.profileId));
    if (query.version) params.set('version', String(query.version));
    if (query.templateCode) params.set('templateCode', query.templateCode);
    const buf = await this.pdfService.renderPrintPage(
      `${base}/dull-stock/delivery-note?${params.toString()}`,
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

  /** 导出当前筛选结果；@SkipTransform 返回文件流，**必须注册在 `:id` 之前** */
  @Get('export')
  @SkipTransform()
  @RequirePermissions('dull-stock:export')
  @OperationLog('呆滞品管理', '导出呆滞品')
  async exportExcel(@Query() query: QueryDullStockDto, @Res() res: Response) {
    const buffer = await this.service.exportExcel(query);
    sendXlsx(res, buffer, '呆滞品清单.xlsx');
  }

  /** 下载导入模板（只含建档字段；入库数/出库数不可导入，理由见 service） */
  @Get('import-template')
  @SkipTransform()
  @RequirePermissions('dull-stock:import')
  async importTemplate(@Res() res: Response) {
    const buffer = await this.service.buildImportTemplate();
    sendXlsx(res, buffer, '呆滞品导入模板.xlsx');
  }

  @Post()
  @RequirePermissions('dull-stock:create')
  @OperationLog('呆滞品管理', '新增呆滞品')
  async create(@Body() dto: CreateDullStockDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.create(dto, user);
  }

  /** 批量导入建档，**整批全有全无**；失败时 errors 逐行回传 */
  @Post('import')
  @RequirePermissions('dull-stock:import')
  @OperationLog('呆滞品管理', '批量导入呆滞品')
  @UseInterceptors(FileInterceptor('file'))
  async importExcel(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    if (!file?.buffer) throw new BadRequestException('请选择要导入的 Excel 文件');
    return this.service.importFromExcel(file.buffer, user);
  }

  /**
   * 删除录错的库存变动流水，同事务回滚累计数。
   * **必须注册在 `:id` 型路由之前**，否则 `flow` 会被当成 id 走进 ParseIntPipe。
   */
  @Get('flow/:flowId/remove-preview')
  @RequirePermissions('dull-stock:stock')
  removeFlowPreview(@Param('flowId', ParseIntPipe) flowId: number) {
    return this.service.previewRemoveFlow(flowId);
  }

  @Delete('flow/:flowId')
  @RequirePermissions('dull-stock:stock')
  @OperationLog('呆滞品管理', '删除库存变动流水')
  async removeFlow(
    @Param('flowId', ParseIntPipe) flowId: number,
    @CurrentUser() user: CurrentUserPayload,
    @Query('lateVersion') lateVersion?: string,
  ) {
    return this.service.removeFlow(flowId, user, lateVersion);
  }

  @Get(':id')
  @RequirePermissions('dull-stock')
  async detail(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Put(':id')
  @RequirePermissions('dull-stock:update')
  @OperationLog('呆滞品管理', '编辑呆滞品')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDullStockDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('dull-stock:delete')
  @OperationLog('呆滞品管理', '删除呆滞品')
  async remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }

  /** 登记一笔库存变动 —— 入库数/出库数的唯一写入口 */
  @Post(':id/flow-preview')
  @RequirePermissions('dull-stock:stock')
  previewFlow(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateDullStockFlowDto) {
    return this.service.previewFlow(id, dto);
  }

  @Post(':id/flow')
  @RequirePermissions('dull-stock:stock')
  @OperationLog('呆滞品管理', '登记库存变动')
  async createFlow(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateDullStockFlowDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.createFlow(id, dto, user);
  }
}
