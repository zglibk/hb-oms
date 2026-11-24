import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';

export class BatchDeleteProcessInfoDto {
  @IsArray({ message: 'ids 必须为数组' })
  @ArrayNotEmpty({ message: '请选择要删除的工艺记录' })
  @ArrayMaxSize(500, { message: '单次批量删除不能超过 500 条' })
  @Type(() => Number)
  @IsInt({ each: true, message: 'ids 必须为整数数组' })
  ids: number[];
}

export class CreateProcessInfoDto {
  @IsString({ message: '生产图号必须为字符串' })
  @MaxLength(128, { message: '生产图号不能超过128字符' })
  drawingNo: string;

  /** 版本（部件级：外/中/内轨，文本型小数） */
  @IsOptional() @IsString() @MaxLength(32) drawingVersionOuter?: string;
  @IsOptional() @IsString() @MaxLength(32) drawingVersionMiddle?: string;
  @IsOptional() @IsString() @MaxLength(32) drawingVersionInner?: string;

  /** 规格（产品级；寸自动换算 mm） */
  @IsOptional() @IsString() @MaxLength(32) dimension?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  customerId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  productName?: string;

  /** 生产机台（多值逗号串，前端多标签录入后拼接） */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  machines?: string;

  /** 生产机台-厚料（多值逗号存储） */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  machinesThick?: string;

  @IsOptional() @IsString() @MaxLength(128) lengthReqOuter?: string;
  @IsOptional() @IsString() @MaxLength(128) lengthReqMiddle?: string;
  @IsOptional() @IsString() @MaxLength(128) lengthReqInner?: string;

  @IsOptional() @IsString() @MaxLength(255) specialReqOuter?: string;
  @IsOptional() @IsString() @MaxLength(255) specialReqMiddle?: string;
  @IsOptional() @IsString() @MaxLength(255) specialReqInner?: string;

  @IsOptional() @IsString() @MaxLength(64) moldNoOuter?: string;
  @IsOptional() @IsString() @MaxLength(64) moldNoMiddle?: string;
  @IsOptional() @IsString() @MaxLength(64) moldNoInner?: string;

  @IsOptional()
  @IsString()
  processUpdateNote?: string;

  /** 工艺更新附图 URL JSON 数组串（由前端上传后回填） */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  processUpdateImages?: string;

  /** 开单注明（部件级：外/中/内轨） */
  @IsOptional() @IsString() @MaxLength(255) billingNoteOuter?: string;
  @IsOptional() @IsString() @MaxLength(255) billingNoteMiddle?: string;
  @IsOptional() @IsString() @MaxLength(255) billingNoteInner?: string;

  /** 审核意见（产品级，文字） */
  @IsOptional()
  @IsString()
  reviewOpinion?: string;

  /** 审核意见截图（多图URL JSON数组） */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  reviewImages?: string;

  /** 审核人（产品级） */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reviewer?: string;

  /** 审核日期（产品级，YYYY-MM-DD） */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  reviewDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}

export class UpdateProcessInfoDto extends PartialType(CreateProcessInfoDto) {}

export class QueryProcessInfoDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  pageSize?: number;

  /** 关键字：图号/客户/产品名称 模糊 */
  @IsOptional()
  @IsString()
  keyword?: string;
}
