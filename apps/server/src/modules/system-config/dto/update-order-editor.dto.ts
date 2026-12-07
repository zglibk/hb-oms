import { IsInt, Min, ValidateIf } from 'class-validator';

export class UpdateOrderEditorDto {
  @ValidateIf((_dto, value) => value !== null)
  @IsInt({ message: '请选择一个有效的订单维护账号' })
  @Min(1, { message: '请选择一个有效的订单维护账号' })
  userId: number | null;
}
