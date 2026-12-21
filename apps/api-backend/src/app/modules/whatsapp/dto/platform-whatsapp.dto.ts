import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { WhatsAppAccountStatus } from '@prisma/client';

/** No page => legacy array response (the vendor-dashboard account picker still consumes it). */
export class PlatformWhatsAppListQueryDto {
  @IsOptional() @IsEnum(WhatsAppAccountStatus) status?: WhatsAppAccountStatus;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class AssignableVendorsQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class AssignVendorDto {
  @IsUUID() vendorId!: string;
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  replace?: boolean;

  /** Optionally set the vendor's own template suffix in the same step (see LinkWhatsAppAccountDto). */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (value.trim().toLowerCase() || null) : value))
  @Matches(/^[a-z0-9]{2,20}$/, { message: 'templateSuffix must be 2-20 lowercase letters or digits' })
  templateSuffix?: string | null;
}

export class UnassignVendorDto {
  @IsUUID() vendorId!: string;
}
