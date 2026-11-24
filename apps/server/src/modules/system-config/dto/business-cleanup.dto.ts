import {
  Equals, IsDateString, IsIn, IsInt, IsOptional, Matches, Max, Min, ValidateIf,
} from 'class-validator';
import {
  BUSINESS_CLEANUP_MODE, BUSINESS_CLEANUP_ORDER_SCOPE,
  type BusinessCleanupMode, type BusinessCleanupOrderScope,
} from '@hb-oms/shared';

const PREVIEW_TOKEN_PATTERN = /^\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/;

export class BusinessCleanupRangeDto {
  @IsDateString({ strict: true }, { message: '开始日期无效' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '开始日期必须为 YYYY-MM-DD' })
  dateFrom: string;

  @IsDateString({ strict: true }, { message: '结束日期无效' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '结束日期必须为 YYYY-MM-DD' })
  dateTo: string;

  @IsIn(Object.values(BUSINESS_CLEANUP_MODE), { message: '清理模式无效' })
  @ValidateIf((_dto, value) => value !== undefined)
  mode?: BusinessCleanupMode;
}

class BusinessCleanupPageDto extends BusinessCleanupRangeDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}

export class PreviewBusinessCleanupDto extends BusinessCleanupPageDto {
  @IsOptional()
  @Matches(PREVIEW_TOKEN_PATTERN, { message: '清理预览凭证无效' })
  previewToken?: string;

  @IsOptional()
  @Matches(PREVIEW_TOKEN_PATTERN, { message: '冲突清单凭证无效' })
  reportToken?: string;

  @IsIn(Object.values(BUSINESS_CLEANUP_ORDER_SCOPE), { message: '订单清单范围无效' })
  orderScope: BusinessCleanupOrderScope = BUSINESS_CLEANUP_ORDER_SCOPE.MATCHED;
}

export class ExecuteBusinessCleanupDto extends BusinessCleanupRangeDto {
  @Matches(PREVIEW_TOKEN_PATTERN, { message: '请先预览清理范围' })
  previewToken: string;

  @Equals('清理', { message: '请输入确认口令「清理」' })
  confirm: string;
}

export class ReportBusinessCleanupDto extends BusinessCleanupPageDto {
  @Matches(PREVIEW_TOKEN_PATTERN, { message: '请从清理预览打开冲突清单' })
  reportToken: string;
}

export class ExportBusinessCleanupReportDto extends BusinessCleanupRangeDto {
  @Matches(PREVIEW_TOKEN_PATTERN, { message: '请从清理预览打开冲突清单' })
  reportToken: string;

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  batch = 1;
}
