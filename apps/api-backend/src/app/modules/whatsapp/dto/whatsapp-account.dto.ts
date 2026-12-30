import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimOrUndefined = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? undefined : t;
};

const suffixPattern = /^[a-z0-9]{2,20}$/;

/** Credentials of a vendor's own WhatsApp Business (Cloud API) sender. */
export class ConnectWhatsAppAccountDto {
  /** WhatsApp Business Account id (Meta Business Manager -> WhatsApp accounts). */
  @Transform(trim)
  @Matches(/^\d{5,30}$/, { message: 'wabaId must be the numeric WhatsApp Business Account ID' })
  wabaId!: string;

  /** Phone number ID of the sending number (NOT the phone number itself). */
  @Transform(trim)
  @Matches(/^\d{5,30}$/, { message: 'phoneNumberId must be the numeric Phone Number ID' })
  phoneNumberId!: string;

  /** Permanent System User access token. Write-only: never returned by any API. */
  @Transform(trim)
  @IsString()
  @MinLength(20)
  @MaxLength(1000)
  @Matches(/^\S+$/, { message: 'accessToken must not contain spaces' })
  accessToken!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label?: string;

  /** See UpdateWhatsAppSettingsDto.templateSuffix. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (value.trim().toLowerCase() || undefined) : value))
  @Matches(suffixPattern, { message: 'templateSuffix must be 2-20 lowercase letters or digits' })
  templateSuffix?: string;
}

export class UpdateWhatsAppSettingsDto {
  /**
   * Only when several brands share ONE WhatsApp Business Account: this brand's templates are named
   * `<name>_<suffix>` (e.g. delivery_receipt_lorem). null/empty = the plain names. A VENDOR setting.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (value.trim().toLowerCase() || null) : value))
  @Matches(suffixPattern, { message: 'templateSuffix must be 2-20 lowercase letters or digits' })
  templateSuffix?: string | null;
}

/** "Submit to Meta": which catalogue templates to create on the vendor's WhatsApp Business Account. */
export class SubmitWhatsAppTemplatesDto {
  /** Catalogue base names (e.g. `delivery_receipt`). Omit = every REQUIRED template that is missing. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @Matches(/^[a-z0-9_]{1,64}$/, { each: true, message: 'names must be template base names (lowercase letters, digits, underscores)' })
  names?: string[];

  /** With no `names`: also submit the optional / internal templates, not only the required ones. */
  @IsOptional()
  @IsBoolean()
  includeOptional?: boolean;

  /**
   * Write a business name into the message text? Default false: wording with no name at all ("Thank you for choosing us.").
   * true = use `brandName`, or the Company Profile name when `brandName` is omitted.
   */
  @IsOptional()
  @IsBoolean()
  includeBrand?: boolean;

  /** The business name to write into the text (only with includeBrand). Typed at submit time, so it can differ from the profile. */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(60)
  brandName?: string;

  /** The vendor's own wording for ONE template (only with exactly one entry in `names`). */
  @IsOptional()
  @IsString()
  @MaxLength(1100)
  customBody?: string;
}

/** New message text for a template that already exists on WhatsApp. */
export class EditWhatsAppTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1100)
  body!: string;
}

export class LinkWhatsAppAccountDto {
  @IsUUID()
  accountId!: string;

  /** Optionally set the vendor's own template suffix in the same step (needed when the WABA already has a plain-name brand). */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (value.trim().toLowerCase() || null) : value))
  @Matches(suffixPattern, { message: 'templateSuffix must be 2-20 lowercase letters or digits' })
  templateSuffix?: string | null;
}

/**
 * Result of Meta's Embedded Signup popup: the one-time OAuth `code` plus the ids the signup produced.
 * The code is write-only — it is exchanged server-side and never stored, logged or returned.
 */
export class EmbeddedSignupDto {
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  @Matches(/^\S+$/, { message: 'code must not contain spaces' })
  code!: string;

  @Transform(trim)
  @Matches(/^\d{5,30}$/, { message: 'wabaId must be the numeric WhatsApp Business Account ID' })
  wabaId!: string;

  @Transform(trim)
  @Matches(/^\d{5,30}$/, { message: 'phoneNumberId must be the numeric Phone Number ID' })
  phoneNumberId!: string;
}
