import {
  PART_TYPE_OPTIONS, PRODUCT_TYPE_OPTIONS, RAIL_SECTION_OPTIONS, SIDE_OPTIONS, STOCKTAKE_LEDGER_LABEL,
  STOCKTAKE_MAX_SCOPE_ROWS, STOCKTAKE_POLICY_LABEL, STOCKTAKE_STATE_LABEL, STOCKTAKE_DIFFERENCE_REPORTS,
} from '@hb-oms/shared';
import type { StocktakeExportLayout, StocktakeLedger, StocktakePolicy } from '@hb-oms/shared';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { toBoolean } from '../../../common/utils/transform.util';

class QueryStocktakePageDto {
  @IsOptional() @IsString() @MaxLength(128) keyword?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}

class QueryStocktakeLedgerDto extends QueryStocktakePageDto {
  @IsOptional() @IsIn(Object.keys(STOCKTAKE_LEDGER_LABEL)) ledger?: StocktakeLedger;
  @IsOptional() @IsIn(Object.keys(STOCKTAKE_STATE_LABEL)) state?: string;
  @IsOptional() @Transform(toBoolean) @IsBoolean() shutdown?: boolean;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) dateFrom?: string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) dateTo?: string;
}

export class QueryStocktakeDto extends QueryStocktakeLedgerDto {
  @IsOptional() @IsString() @MaxLength(32) docNo?: string;
  @IsOptional() @Transform(toBoolean) @IsBoolean() fullScope?: boolean;
}

export class QueryStocktakeRegisterDto extends QueryStocktakePageDto {
  @IsIn(['pending', 'unassigned']) kind: 'pending' | 'unassigned';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) recordId?: number;
  @IsOptional() @IsString() @MaxLength(128) itemNo?: string;
  @IsOptional() @IsString() @MaxLength(128) productName?: string;
  @IsOptional() @IsString() @MaxLength(128) batchNo?: string;
  @IsOptional() @IsString() @MaxLength(128) docNo?: string;
  @IsOptional() @IsString() @MaxLength(128) sourceClue?: string;
  @IsOptional() @IsIn([...SIDE_OPTIONS.map(({ value }) => value), 'none']) side?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) dimensionMm?: number;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) adjustedFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) adjustedTo?: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) createdFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) createdTo?: string;
  @IsOptional() @IsIn(['positive', 'zero']) balance?: 'positive' | 'zero';
}

export class QueryStocktakeCandidatesDto extends QueryStocktakeLedgerDto {
  @IsIn(Object.keys(STOCKTAKE_LEDGER_LABEL)) declare ledger: StocktakeLedger;
  @IsOptional() @IsString() @MaxLength(128) keywords?: string;
  @IsOptional() @Transform(toBoolean) @IsBoolean() onlyNonZero?: boolean;
  @IsOptional() @IsString() @MaxLength(128) productName?: string;
  @IsOptional() @IsString() @MaxLength(64) productionNo?: string;
  @IsOptional() @IsString() @MaxLength(64) orderNo?: string;
  @IsOptional() @IsString() @MaxLength(128) customerName?: string;
  @IsOptional() @IsString() @MaxLength(128) customerCode?: string;
  @IsOptional() @IsString() @MaxLength(64) batchNo?: string;
  @IsOptional() @IsIn([...SIDE_OPTIONS.map(({ value }) => value), 'none']) side?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) dimensionMm?: number;
  @IsOptional() @IsIn(PART_TYPE_OPTIONS.map(({ value }) => value)) partType?: string;
  @IsOptional() @IsString() @MaxLength(32) materialThickness?: string;
  @IsOptional() @IsIn(RAIL_SECTION_OPTIONS.map(({ value }) => value)) railSection?: string;
  @IsOptional() @IsIn(PRODUCT_TYPE_OPTIONS.map(({ value }) => value)) productType?: string;
}

export class CreateStocktakeDto {
  @IsIn(Object.keys(STOCKTAKE_LEDGER_LABEL)) ledger: StocktakeLedger;
  @IsBoolean() fullScope: boolean;
  @IsOptional() @IsString() @MaxLength(255) remark?: string;
}

export class StartStocktakeDto {
  @IsOptional() @IsArray() @ArrayMaxSize(STOCKTAKE_MAX_SCOPE_ROWS) @IsInt({ each: true }) @Min(1, { each: true })
  sourceIds?: number[];
}

export class StartStocktakeShutdownDto {
  @IsUUID() requestId: string;
  @IsString() @MaxLength(255) reason: string;
}

export class SaveStocktakeCountRowDto {
  @IsInt() @Min(1) lineId: number;
  @IsInt() @Min(1) version: number;
  @IsString() @MaxLength(96) location: string;
  @IsInt() @Min(0) @Max(2147483647) qty: number;
  @IsString() @MaxLength(19) countedAt: string;
  @IsOptional() @IsIn(['before', 'after']) sameSecond?: 'before' | 'after';
}

export class SaveStocktakeCountsDto {
  @IsIn(['initial', 'recount']) stage: 'initial' | 'recount';
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000)
  @ValidateNested({ each: true }) @Type(() => SaveStocktakeCountRowDto)
  rows: SaveStocktakeCountRowDto[];
}

export class UpdateStocktakeLineDto {
  @IsInt() @Min(1) version: number;
  @IsOptional() @IsString() @MaxLength(255) reason?: string;
  @IsOptional() @IsIn(['pending', 'dull', 'unassigned', 'linked'])
  disposition?: 'pending' | 'dull' | 'unassigned' | 'linked';
  @IsOptional() @IsInt() @Min(1) linkedLineId?: number;
}

export class CreateStocktakeFoundDto {
  @IsString() @MaxLength(64) itemNo: string;
  @IsString() @MaxLength(128) productName: string;
  @IsOptional() @IsString() @MaxLength(64) batchNo?: string;
  @IsOptional() @IsString() @MaxLength(96) source?: string;
  @IsOptional() @IsInt() @Min(0) dimensionMm?: number;
  @IsOptional() @IsIn(['', 'left', 'right']) side?: string;
  @IsOptional() @IsInt() @Min(1) originLineId?: number;
  @IsOptional() @IsInt() @Min(1) originUnassignedId?: number;
}

export class PostStocktakeDto {
  @IsUUID() requestId: string;
  @IsString() @Matches(/^[0-9a-f]{64}$/) previewVersion: string;
  @IsOptional() @IsBoolean() movementsChecked?: boolean;
}

export class ReverseStocktakeDto {
  @IsUUID() requestId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @IsInt({ each: true }) @Min(1, { each: true })
  lineIds: number[];
  @IsString() @MaxLength(255) reason: string;
}

export class UpdateStocktakeSettingsDto {
  @IsIn(Object.keys(STOCKTAKE_POLICY_LABEL)) movementPolicy: StocktakePolicy;
  @IsBoolean() separateRecount: boolean;
}

export class QueryStocktakeExportDto {
  @IsOptional() @Transform(toBoolean) @IsBoolean() countOnly?: boolean;
  @IsOptional() @IsIn(['initial', 'recount']) stage?: 'initial' | 'recount';
  @IsOptional() @IsIn(['field-sheet', ...Object.keys(STOCKTAKE_DIFFERENCE_REPORTS)]) layout?: StocktakeExportLayout;
}
