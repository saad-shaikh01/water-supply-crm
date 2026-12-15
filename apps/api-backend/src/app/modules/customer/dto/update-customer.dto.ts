import {
  IsString,
  IsOptional,
  IsNumber,
  IsUUID,
  IsEnum,
  IsBoolean,
  ValidateNested,
  IsArray,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentType } from '@prisma/client';
import { DeliveryScheduleItemDto } from './delivery-schedule-item.dto';

export class UpdateCustomerDto {
  @IsOptional()
  @IsEnum(PaymentType)
  paymentType?: PaymentType;

  @IsOptional()
  @IsBoolean()
  isBillingExempt?: boolean;

  /** Customer withholds income tax from our bill (enables the "tax deducted" field on payments). */
  @IsOptional()
  @IsBoolean()
  deductsIncomeTax?: boolean;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  phoneNumber?: string;

  // Location
  @IsOptional()
  @IsString()
  address?: string;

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

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeliveryScheduleItemDto)
  deliverySchedule?: DeliveryScheduleItemDto[];

  @IsOptional()
  @IsUUID()
  routeId?: string;

  // Optional grouping. `null` clears; omitted leaves unchanged. Changing groupId without
  // subGroupId clears the sub-group (it belonged to the old group).
  @IsOptional()
  @IsUUID()
  groupId?: string | null;

  @IsOptional()
  @IsUUID()
  subGroupId?: string | null;
}
