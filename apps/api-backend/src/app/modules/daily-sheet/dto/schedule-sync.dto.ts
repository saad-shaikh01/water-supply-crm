import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class ApplyScheduleSyncDto {
  /** Fingerprint returned by the preview — apply is rejected (409) if the sheet drifted since. */
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  planHash!: string;

  /** Customers the user un-ticked in the preview; they are left exactly as they are. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  excludeCustomerIds?: string[];
}

export class ScheduleSyncHintsQueryDto {
  /** Comma-separated customer ids (query-string friendly). */
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  customerIds!: string[];
}

export class CreateSyncSheetDto {
  @IsUUID()
  vanId!: string;
}
