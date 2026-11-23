import {
  Equals, IsDateString, IsInt, IsOptional, Matches, Max, Min,
} from 'class-validator';

export class BusinessCleanupRangeDto {
  @IsDateString({ strict: true }, { message: '开始日期无效' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '开始日期必须为 YYYY-MM-DD' })
  dateFrom: string;

  @IsDateString({ strict: true }, { message: '结束日期无效' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '结束日期必须为 YYYY-MM-DD' })
  dateTo: string;
}

export class PreviewBusinessCleanupDto extends BusinessCleanupRangeDto {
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

  @IsOptional()
  @Matches(/^\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/, { message: '清理预览凭证无效' })
  previewToken?: string;
}

export class ExecuteBusinessCleanupDto extends BusinessCleanupRangeDto {
  @Matches(/^\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/, { message: '请先预览清理范围' })
  previewToken: string;

  @Equals('清理', { message: '请输入确认口令「清理」' })
  confirm: string;
}
