import {
  IsString,
  IsOptional,
  IsNumber,
  IsUUID,
  IsEnum,
  IsBoolean,
  ValidateNested,
  IsArray,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentType } from '@prisma/client';
import { DeliveryScheduleItemDto } from './delivery-schedule-item.dto';

export class CreateCustomerDto {
  @IsOptional()
  @IsEnum(PaymentType)
  paymentType?: PaymentType = PaymentType.CASH;

  @IsOptional()
  @IsBoolean()
  isBillingExempt?: boolean;

  /** Customer withholds income tax from our bill (enables the "tax deducted" field on payments). */
  @IsOptional()
  @IsBoolean()
  deductsIncomeTax?: boolean;

  @IsOptional()
  @IsString()
  customerCode?: string; // auto-generated if not provided

  @IsString()
  name!: string;

  @IsString()
  phoneNumber!: string;

  // Location
  @IsString()
  address!: string;

  @IsOptional()
  @IsString()
  floor?: string;

  @IsOptional()
  @IsString()
  nearbyLandmark?: string;

  @IsOptional()
  @IsString()
  deliveryInstructions?: string;

  @IsOptional()
  @IsString()
  googleMapsUrl?: string;

  @IsOptional()
  @IsNumber()
  latitude?: number;

  @IsOptional()
  @IsNumber()
  longitude?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeliveryScheduleItemDto)
  deliverySchedule!: DeliveryScheduleItemDto[];

  @IsOptional()
  @IsUUID()
  routeId?: string;

  // Optional grouping; only accepted when the vendor has customer grouping enabled.
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @IsOptional()
  @IsUUID()
  subGroupId?: string;

  @IsOptional()
  @IsUUID()
  defaultProductId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  defaultPrice?: number;
}
