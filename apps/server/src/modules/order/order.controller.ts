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
  UseInterceptors,
} from '@nestjs/common';
import { ORDER_STATUS } from '@hb-oms/shared';
import type { Request, Response } from 'express';
import { OrderService } from './order.service';
import { OrderLedgerService } from './order-ledger.service';
import { PdfService } from '../../common/services/pdf.service';
import { CreateOrderDto, QueryOrderDto, UpdateOrderDto } from './dto/order.dto';
import { ExportLedgerDto, QueryLedgerDetailDto, QueryLedgerDto } from './dto/ledger.dto';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { OperationLog } from '../../common/decorators/operation-log.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { extractClientIp } from '../../common/utils/operation-log.util';
import { sendXlsx } from '../../common/utils/excel-response.util';
import { BusinessCleanupService } from '../system-config/business-cleanup.service';
import { ExportBusinessCleanupLedgerDto } from '../system-config/dto/business-cleanup.dto';

/**
 * 读权限口径（§二）：列表/详情用菜单权限点 `order`，台账用 `ledger`。
 * 只勾这两个菜单、不勾 order:* 按钮，即为「只读订单/台账」角色。
 */
@UseInterceptors(CustomerDisplayInterceptor)
@Controller('order')
export class OrderController {
  constructor(
    private readonly service: OrderService,
    private readonly ledgerService: OrderLedgerService,
    private readonly pdfService: PdfService,
    private readonly businessCleanup: BusinessCleanupService,
  ) {}

  @Get()
  @RequirePermissions('order')
  async list(@Query() query: QueryOrderDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findList(query, user);
  }

  /**
   * 订单列表查询区「业务员 / 跟单员」下拉的选项：订单里实际出现过的姓名（去重、去空）。
   * 表单允许手输名单外的名字，只用前端硬编码名单做筛选会漏人，故从库里取；前端再与名单合并。
   * 读权限即订单菜单码。**必须注册在 `:id` 之前**。
   */
  @Get('staff-options')
  @RequirePermissions('order')
  async staffOptions(@CurrentUser() user: CurrentUserPayload) {
    return this.service.staffOptions(user);
  }

  /**
   * 订单跟踪台账（系统核心页面，§5.1）：按订单产品一行，四数实时聚合。
   * **必须注册在 `:id` 之前**，否则 /order/ledger 会被参数路由吞掉（ParseIntPipe 直接 400）。
   */
  @Get('ledger')
  @RequirePermissions('ledger')
  async ledger(@Query() query: QueryLedgerDto, @CurrentUser() user: CurrentUserPayload) {
    return this.ledgerService.findLedger(query, user);
  }

  /**
   * 台账行内展开：某产品行的出入库/外发/装配三条流水（§5.1）。
   * 同样**必须在 `:id` 之前**注册。只读查询，不标 @OperationLog。
   */
  @Get('ledger/detail')
  @RequirePermissions('ledger')
  async ledgerDetail(@Query() query: QueryLedgerDetailDto, @CurrentUser() user: CurrentUserPayload) {
    return this.ledgerService.findRowDetail(query.orderProductId, user);
  }

  /**
   * 台账 Excel 导出（§5.1）：按当前筛选全量导出，列序对齐台账页。
   * 同样**必须在 `:id` 之前**注册；文件流用 @SkipTransform 跳过统一包装。
   * 只读导出，按 §4.3 不标 @OperationLog。
   */
  @Get('ledger/export')
  @RequirePermissions('ledger:export')
  @SkipTransform()
  async ledgerExport(@Query() query: ExportLedgerDto, @Res() res: Response, @CurrentUser() user: CurrentUserPayload) {
    const buf = await this.ledgerService.exportExcel(query, user);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent('订单跟踪台账.xlsx')}"`,
    );
    res.send(buf);
  }

  /** 预检生产单号清理预览命中的全部订单，按台账口径统计产品行。 */
  @Post('ledger/export/cleanup/count')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('config:cleanup', 'ledger:export')
  async cleanupLedgerExportCount(@Body() dto: ExportBusinessCleanupLedgerDto, @CurrentUser() user: CurrentUserPayload) {
    return this.businessCleanup.withLedgerExportScope(dto, user, async (scope) => {
      const { total } = await this.ledgerService.findLedger({ page: 1, pageSize: 1 }, user, undefined, scope);
      return { total };
    });
  }

  /** 只读导出沿用台账主表和部件组明细；短效凭证随请求体发送。 */
  @Post('ledger/export/cleanup')
  @RequirePermissions('config:cleanup', 'ledger:export')
  @SkipTransform()
  async cleanupLedgerExport(
    @Body() dto: ExportBusinessCleanupLedgerDto, @CurrentUser() user: CurrentUserPayload, @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    const buffer = await this.ledgerService.exportExcel({}, user, (read) =>
      this.businessCleanup.withLedgerExportScope(dto, user, read));
    sendXlsx(res, buffer, '试单清理-订单跟踪台账.xlsx');
  }

  @Get('export/total-plan/count')
  @RequirePermissions('order:export')
  async totalPlanCount(@Query() query: QueryOrderDto, @CurrentUser() user: CurrentUserPayload) {
    const owner = await this.service.managementOwnerId(user);
    return { total: await this.ledgerService.countTotalPlan(query, user, owner) };
  }

  /** 导出总计划，一行一个订单产品。四数复用台账口径。 */
  @Get('export/total-plan')
  @RequirePermissions('order:export')
  @SkipTransform()
  async exportTotalPlan(@Query() query: QueryOrderDto, @Res() res: Response, @CurrentUser() user: CurrentUserPayload) {
    const owner = await this.service.managementOwnerId(user);
    const buf = await this.ledgerService.exportTotalPlan(query, user, owner);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent('总计划.xlsx')}"`,
    );
    res.send(buf);
  }

  /**
   * 《生产任务单》PDF（服务端渲染打印页出 PDF，前端一键下载、无需打印对话框）。
   *
   * 实现上**不另拼一份 HTML 模板**：用无头浏览器打开前端那张打印页
   * （`/order/print?id=`）截成 PDF——版式与屏幕上看到的、以及 Ctrl+P 打出来的
   * 完全是同一份，避免两套模板必然发生的漂移。
   *
   * 路径放在 `:id` 之前？不需要——它是 `:id/xxx` 两段式，与单段的 `:id` 不冲突；
   * 但仍须在**任何** `:id/:sub` 通配之前，故置于 detail 上方保持醒目。
   */
  @Get(':id/task-order-pdf')
  @RequirePermissions('order', 'order:export')
  @SkipTransform()
  async exportTaskOrderPdf(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const order = await this.service.findOne(id, user); // 不存在直接 404，省得白起浏览器
    if (order.status === ORDER_STATUS.CANCELLED) {
      throw new BadRequestException('订单已作废，不能导出生产任务单');
    }
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const buf = await this.pdfService.renderPrintPage(this.printPageUrl(id), token);
    const filename = `生产任务单-${order.productionNo || order.orderNo}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="task-order.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  }

  /**
   * 打印页在**服务器内网**的地址。
   * 生产：Nginx 的 `/oms/admin/`（SPA base）；开发：Vite dev server 5174。
   * 由 PRINT_BASE_URL 配置，两端都走各自的代理拿 `/api`，无需另开白名单。
   */
  private printPageUrl(id: number): string {
    const base = (process.env.PRINT_BASE_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '');
    return `${base}/order/print?id=${id}`;
  }

  @Get(':id')
  @RequirePermissions('order')
  async detail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findOne(id, user);
  }

  @Post()
  @RequirePermissions('order:create')
  @OperationLog('订单管理', '新增订单')
  async create(@Body() dto: CreateOrderDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.create(dto, user);
  }

  /**
   * 创建人可编辑本人订单。指定账号、管理员与超级管理员可编辑全公司订单。被外发/装配/出入库引用后
   * 仍可「更正」（按行 ID 原地更新、回写下游快照），但不能动结构——规则见 service.update。
   */
  @Put(':id')
  @RequirePermissions('order')
  @OperationLog('订单管理', '编辑订单')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOrderDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ) {
    // 服务层另写的「更正已引用订单」日志拿不到请求上下文，IP 由这里取好传下去（与拦截器同一取法）
    return this.service.update(id, dto, user, extractClientIp(req));
  }

  @Post(':id/finish')
  @RequirePermissions('order:finish')
  @OperationLog('订单管理', '完结订单')
  async finish(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.finish(id, user);
  }

  @Post(':id/reopen')
  @RequirePermissions('order:finish')
  @OperationLog('订单管理', '重开订单')
  async reopen(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.reopen(id, user);
  }

  /** 具备全公司订单维护权的人员可删除未被下游引用的订单，连带删除四级数据。 */
  @Delete(':id')
  @RequirePermissions('order')
  @OperationLog('订单管理', '删除订单')
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.remove(id, user);
  }
}
