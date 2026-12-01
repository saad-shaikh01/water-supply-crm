import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Mandatory reason for the destructive open-sheet actions (reset / delete sheet,
 * reopen / delete trip). It is stored in the audit log together with a snapshot
 * of what was removed. Trimmed first so an all-whitespace value is rejected.
 */
export class SheetActionReasonDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
