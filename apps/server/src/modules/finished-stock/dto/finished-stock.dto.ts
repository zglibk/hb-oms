import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { FINISHED_BIZ_TYPE, FINISHED_STOCK_COLUMN_KEYS, PRODUCT_GROUP_TYPE_OPTIONS, type FinishedStockColumnKey } from '@hb-oms/shared';
import { toBoolean } from '../../../common/utils/transform.util';
import { OmitType } from '@nestjs/mapped-types';

/** 建单可选的业务类型：红字冲销不走建单接口，只能由 reverse 生成 */
const CREATABLE_BIZ_TYPES = [
  FINISHED_BIZ_TYPE.INBOUND,
  FINISHED_BIZ_TYPE.OPENING_BALANCE,
  FINISHED_BIZ_TYPE.SALE_OUTBOUND,
];

const SIDE_VALUES = ['', 'left', 'right'];

export class SaveFinishedStockColumnsDto {
  @IsArray({ message: '隐藏列必须为数组' })
  @ArrayMaxSize(FINISHED_STOCK_COLUMN_KEYS.length, { message: '隐藏列数量超出范围' })
  @ArrayUnique({ message: '隐藏列不得重复' })
  @IsIn(FINISHED_STOCK_COLUMN_KEYS, { each: true, message: '存在无效的列字段' })
  hiddenColumns: FinishedStockColumnKey[];

  @IsOptional()
  @Transform(({ obj, key }) => obj[key])
  @IsBoolean({ message: '初始化标志必须为布尔值' })
  onlyIfUnset?: boolean;
}

/**
 * 出入库明细行（设计文档 §4.5）。
 * 客户端只传锚点 + 边别 + 数量，展示快照一律由服务端从订单侧读取落库（§5.5 防伪造）。
 */
export class CreateFinishedItemDto {
  /** 锚点：订单产品行ID（成品是装配产出的整套滑轨，2026-08-10 由部件组升级） */
  @Type(() => Number)
  @IsInt({ message: '请选择订单产品' })
  @Min(1, { message: '请选择订单产品' })
  orderProductId: number;

  /** 边别：含卡口组合必填 left/right，非卡口必须留空 */
  @IsOptional()
  @IsIn(SIDE_VALUES, { message: '边别只能是「左」或「右」' })
  side?: string;

  /** 批次号（预留，默认空串） */
  @IsOptional() @IsString() @MaxLength(64) batchNo?: string;

  /** 数量（支），恒为正；出入方向由单头 direction 表达 */
  @Type(() => Number)
  @IsInt({ message: '数量必须为整数' })
  @Min(1, { message: '数量必须大于 0' })
  quantity: number;

  @IsOptional() @IsString() @MaxLength(255) remark?: string;

  @IsOptional() @Type(() => Number) @IsInt() sort?: number;
}

export class CreateFinishedDocDto {
  @IsUUID('4', { message: '页面版本已更新，请刷新页面后重试' })
  createRequestId: string;

  /** 业务类型：inbound 生产入库 / opening_balance 期初 / sale_outbound 销售出库 */
  @IsString({ message: '业务类型必填' })
  @IsIn(CREATABLE_BIZ_TYPES, { message: '业务类型只能是 生产入库 / 期初 / 销售出库；红字冲销请走冲销接口' })
  bizType: string;

  @IsDateString({}, { message: '单据日期格式不正确' })
  docDate: string;

  /**
   * 车间（字典 assembly_workshop 值，如 assembly_1）。字段名按命名稳定性约定
   * 保持 workTeam / work_team 不变——2026-08-13 由自由文本「班组」改为车间下拉。
   * 机台号（machineNo）已同日停用录入：DTO 不再接收，历史列保留（编辑时不覆写）。
   */
  @IsOptional() @IsString() @MaxLength(64) workTeam?: string;

  @IsOptional() @IsString() @MaxLength(255) remark?: string;

  @IsArray({ message: '明细必须为数组' })
  @ArrayNotEmpty({ message: '至少需要一条明细' })
  @ArrayMaxSize(200, { message: '单张单据明细不能超过 200 条' })
  @ValidateNested({ each: true })
  @Type(() => CreateFinishedItemDto)
  items: CreateFinishedItemDto[];
}

/** 更新 = 同结构整体重建（仅草稿可改，见 service） */
export class UpdateFinishedDocDto extends OmitType(CreateFinishedDocDto, ['createRequestId'] as const) {}

/** 红字冲销：可整单冲销，也可只冲部分明细行（按数量部分冲销） */
export class ConfirmFinishedDocDto {
  @IsOptional() @IsString() @MaxLength(19) occurredAt?: string;
  @IsOptional() @IsString() @MaxLength(64) lateVersion?: string;
  @IsOptional() @IsUUID() requestId?: string;
}

export class ReverseFinishedDocDto {
  @IsOptional() @IsString() @MaxLength(64) lateVersion?: string;
  @IsUUID('4', { message: '页面版本已更新，请刷新页面后重试' })
  createRequestId: string;

  @IsDateString({}, { message: '冲销单日期格式不正确' })
  docDate: string;

  @IsString({ message: '冲销原因必填' })
  @MaxLength(255)
  reason: string;

  /**
   * 要冲销的明细行与数量；不传 = 整单全额冲销。
   * 每行数量不得超过「原行数量 − 该行已被冲销数量」。
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReverseItemDto)
  items?: ReverseItemDto[];
}

export class ImportFinishedBalanceDto {
  @IsUUID('4', { message: '页面版本已更新，请刷新页面后重试' })
  createRequestId: string;

  @IsOptional()
  @IsDateString({}, { message: '期初日期格式不正确' })
  docDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}

/** 浏览器打印/PDF 共用的本次临时纸型与模板选择。 */
export class PrintDocumentQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  profileId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  templateCode?: string;
}

export class ReverseItemDto {
  @Type(() => Number)
  @IsInt({ message: '被冲明细行ID必填' })
  originItemId: number;

  @Type(() => Number)
  @IsInt({ message: '冲销数量必须为整数' })
  @Min(1, { message: '冲销数量必须大于 0' })
  quantity: number;
}

export class QueryFinishedDocDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pageSize?: number;

  /** 多个词可分别匹配单号、订单号、客户、生产单号或产品信息。 */
  @IsOptional() @IsString() @MaxLength(255) keyword?: string;

  /** 生产单号、产品名称包含匹配，组类型按产品级归并形态精确匹配。 */
  @IsOptional() @IsString() @MaxLength(64) productionNo?: string;

  @IsOptional() @IsString() @MaxLength(128) productName?: string;

  @IsOptional()
  @IsIn(PRODUCT_GROUP_TYPE_OPTIONS.map(({ value }) => value), { message: '请选择有效的组类型' })
  groupType?: string;

  /** 产品规格（毫米）：精确匹配单据任一明细的规格快照。 */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) dimensionMm?: number;

  /** 产品规格（英寸）：按系统换算系数折为毫米，与 dimensionMm 互斥。 */
  @IsOptional() @Type(() => Number) @IsNumber() @IsPositive() @Max(2147483647) dimensionInch?: number;

  @IsOptional() @IsString() @MaxLength(32) bizType?: string;

  /** 方向：1入库 -1出库 */
  @IsOptional() @Type(() => Number) @IsInt() direction?: number;

  @IsOptional() @Type(() => Number) @IsInt() status?: number;

  @IsOptional() @IsDateString() dateFrom?: string;

  @IsOptional() @IsDateString() dateTo?: string;

  /** Excel 导出布局：combined 合并一张表 / split 按实际出入方向分表 */
  @IsOptional() @IsIn(['combined', 'split']) exportMode?: 'combined' | 'split';
}

export class QueryFinishedLineDto extends QueryFinishedDocDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  declare pageSize?: number;
}

/** 成品库存查询：按余额行，可按产品行/属性筛选 */
export class QueryBalanceDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pageSize?: number;

  /** 关键字：货号/型号/订单号/客户/生产单号 模糊 */
  @IsOptional() @IsString() keyword?: string;

  @IsOptional() @Type(() => Number) @IsInt() orderProductId?: number;

  @IsOptional() @IsIn(SIDE_VALUES, { message: '边别只能是「左」或「右」' }) side?: string;

  @IsOptional() @IsString() @MaxLength(32) surfaceType?: string;

  /** 只看有结存（quantity <> 0），默认 true——零结存行是历史痕迹，日常不看 */
  @IsOptional() @Transform(toBoolean) onlyInStock?: boolean;
}

/** 可出入库的**产品行**选项（建单选行用；沿用旧接口路径 group-options） */
export class QueryStockGroupOptionDto {
  /** 全局关键词：叠加搜索订单、产品、部件组、追溯码及相关字典中文标签 */
  @IsOptional() @IsString() @MaxLength(255) keyword?: string;

  /** 以下独立条件彼此及与关键词之间均按 AND 叠加 */
  @IsOptional() @IsString() @MaxLength(64) orderNo?: string;

  @IsOptional() @IsString() @MaxLength(128) customerName?: string;

  @IsOptional() @IsString() @MaxLength(64) productionNo?: string;

  @IsOptional() @IsString() @MaxLength(128) productModel?: string;

  /** 产品类型按单值包含匹配，可命中多选组合串 */
  @IsOptional() @IsString() @MaxLength(32) productType?: string;

  @IsOptional() @IsString() @MaxLength(32) surfaceType?: string;

  @IsOptional() @IsString() @MaxLength(64) color?: string;

  /** 订单产品交期范围；选择器默认最近六个自然月，可由用户清空查看全部。 */
  @IsOptional() @IsDateString({}, { message: '交期开始日期格式不正确' }) deliveryFrom?: string;

  @IsOptional() @IsDateString({}, { message: '交期结束日期格式不正确' }) deliveryTo?: string;

  /** 用途：inbound 入库（附可入库量）/ sale_outbound 出库（附当前结存） */
  @IsOptional() @IsString() @MaxLength(32) bizType?: string;

  /**
   * 只列「期初补录」订单（`t_order.is_opening = 1`）——期初录入页传 true。
   *
   * 本接口与成品出入库建单共用：出入库要列出全部订单，期初只能挂补录单
   * （期初豁免装配闸门，挂正常订单等于绕过闸门凭空加库存）。
   * 布尔查询串必须用 toBoolean，不能用 @Type(() => Boolean)——全局 ValidationPipe
   * 开了 enableImplicitConversion，字符串 "false" 会被隐式转成 true（§一 已踩）。
   */
  @IsOptional() @Transform(toBoolean) onlyOpening?: boolean;

  @IsOptional() @Type(() => Number) @IsInt() limit?: number;

  /** 选择器首次全量加载时返回隐藏搜索索引；普通额度查询无需计算。 */
  @IsOptional() @Transform(toBoolean) @IsBoolean() includeSearchText?: boolean;
}
