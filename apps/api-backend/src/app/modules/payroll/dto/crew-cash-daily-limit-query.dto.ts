import { IsDateString, IsOptional, IsUUID } from 'class-validator';

/** GET /crew-cash/daily-limit — what the form needs to warn before the server would reject. */
export class CrewCashDailyLimitQueryDto {
  @IsUUID() employeeId: string;
  /** Sheet the entry is for — its date decides the day. Takes precedence over `date`. */
  @IsOptional() @IsUUID() dailySheetId?: string;
  /** Calendar day (YYYY-MM-DD) for sheet-less entries; defaults to today (vendor timezone). */
  @IsOptional() @IsDateString() date?: string;
  /** When editing, the row being edited — its current amount is excluded from the day's total. */
  @IsOptional() @IsUUID() excludeEntryId?: string;
}
