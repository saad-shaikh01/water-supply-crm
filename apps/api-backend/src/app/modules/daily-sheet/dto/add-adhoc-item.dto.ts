import { IsInt, IsNumber, IsOptional, IsUUID, Min } from 'class-validator';

export class AddAdhocItemDto {
  @IsUUID()
  customerId!: string;

  @IsUUID()
  productId!: string;

  @IsInt()
  @Min(0)
  filledDropped!: number;

  @IsInt()
  @Min(0)
  emptyReceived!: number;

  @IsInt()
  @Min(0)
  filledReceived!: number;

  @IsNumber()
  @Min(0)
  cashCollected!: number;

  /** Income tax the customer withheld at this stop (settles the balance, not cash). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  taxDeducted?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  priceOverride?: number;
}
