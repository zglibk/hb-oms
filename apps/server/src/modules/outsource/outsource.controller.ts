import { CustomerDisplayInterceptor } from '../../common/interceptors/customer-display.interceptor';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { OutsourceService } from './outsource.service';
import {
  CreateOutsourcePartDto,
  QueryOutsourcePartDto,
  QueryPartGroupOptionDto,
  QueryReturnProgressDto,
  UpdateOutsourcePartDto,
} from './dto/outsource.dto';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { OperationLog } from '../../common/decorators/operation-log.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';

/**
 * 外发件回厂记录接口。
 *
 * 2026-08-10 起本模块只有一种记录（回厂流水），因此接口也只剩增删改查——
 * 原发坯单的 send / close / cancel / return / print 一并下线，
 * 对应权限点由迁移从库中清除。
 *
 * 读权限口径（§二）：只读接口用菜单权限点 `outsource`。
 */
@UseInterceptors(CustomerDisplayInterceptor)
@Controller('outsource')
export class OutsourceController {
  constructor(private readonly service: OutsourceService) {}

  @Get()
  @RequirePermissions('outsource')
  async list(@Query() query: QueryOutsourcePartDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findList(query, user);
  }

  /** 可外发部件/边别选项（录入表单选择器）；注册在 :id 之前，避免被参数路由拦截 */
  @Get('part-group-options')
  @RequirePermissions('outsource')
  async partGroupOptions(@Query() query: QueryPartGroupOptionDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findPartGroupOptions(query, user);
  }

  /** 选择器级联条件：含组合产品类型拆分，按当前待回厂 / 已回齐口径从全量记录中去重 */
  @Get('part-group-filter-options')
  @RequirePermissions('outsource')
  async partGroupFilterOptions(@Query() query: QueryPartGroupOptionDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findPartGroupFilterOptions(query, user);
  }

  /**
   * 部件/边别回厂进度：保存前复核「累计回厂是否超过需求支数」（登记页与编辑弹窗共用）。
   * 保存时现查而不用选择器打开时带回的数——两人同时登记同一批货时，那份数已经过期。
   */
  @Get('return-progress')
  @RequirePermissions('outsource')
  async returnProgress(@Query() query: QueryReturnProgressDto, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findReturnProgress(query, user);
  }

  @Get(':id')
  @RequirePermissions('outsource')
  async detail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.findOne(id, user);
  }

  /** 登记回厂：一次可录多行（多个部件/边别共用加工商与回厂日期） */
  @Post()
  @RequirePermissions('outsource:create')
  @OperationLog('外发管理', '登记外发件回厂')
  async create(
    @Body() dto: CreateOutsourcePartDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.create(dto, user);
  }

  @Put(':id')
  @RequirePermissions('outsource:update')
  @OperationLog('外发管理', '编辑外发件回厂记录')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOutsourcePartDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.service.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('outsource:delete')
  @OperationLog('外发管理', '删除外发件回厂记录')
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: CurrentUserPayload) {
    return this.service.remove(id, user);
  }
}
