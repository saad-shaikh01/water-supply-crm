import { Type } from 'class-transformer';
import {
  IsArray, ArrayMinSize, ArrayMaxSize, IsUUID, IsDateString, IsOptional, IsString, MaxLength, IsEnum, ValidateNested,
} from 'class-validator';
import { MoveReason } from '@prisma/client';

/** One destination van and the stops (DailySheetItem ids) that go to it. */
export class ReassignGroupDto {
  @IsUUID()
  destinationVanId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  itemIds!: string[];
}

/**
 * POST /daily-sheets/:id/reassign-remaining — Van Breakdown / Reassign Remaining.
 * One destination group = "all to one van"; several = split. All-or-nothing.
 */
export class ReassignRemainingDto {
  /** Sheet date to move onto — today or a future date. */
  @IsDateString()
  destinationDate!: string;

  @IsEnum(MoveReason)
  reason!: MoveReason;

  @IsOptional()
  @IsString()
  @MaxLength(280)
  note?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ReassignGroupDto)
  groups!: ReassignGroupDto[];
}

export class ReassignPreviewQueryDto {
  @IsOptional()
  @IsDateString()
  date?: string;
}

export class ReassignReportQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;
}
