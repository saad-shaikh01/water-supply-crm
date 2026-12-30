import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '@water-supply-crm/types';
import { WhatsAppService } from './whatsapp.service';
import { WhatsAppAccountService } from './whatsapp-account.service';
import { ConnectWhatsAppAccountDto, EditWhatsAppTemplateDto, EmbeddedSignupDto, LinkWhatsAppAccountDto, SubmitWhatsAppTemplatesDto, UpdateWhatsAppSettingsDto } from './dto/whatsapp-account.dto';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { RequireSuperAdmin } from '../../common/decorators/authz-markers.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { BlockWhenImpersonating } from '../impersonation/block-when-impersonating.decorator';

@Controller('whatsapp')
export class WhatsAppController {
  constructor(
    private readonly whatsapp: WhatsAppService,
    private readonly accounts: WhatsAppAccountService,
  ) {}

  /**
   * GET /whatsapp/status — can THIS vendor's customer messages be sent right now, and through which sender?
   * `enabled` is the platform master switch (WHATSAPP_ENABLED); `ready`/`status` describe the caller's own vendor.
   * Credentials, env variable names and other vendors' details are never part of this response.
   */
  @Get('status')
  @RequirePermissions('whatsapp:view')
  async getStatus(@CurrentUser() user: AuthUser) {
    const view = await this.accounts.getView(user.vendorId);
    const enabled = view.masterEnabled;
    const ready = view.sending.allowed;
    return {
      enabled,
      ready,
      status: !enabled ? 'disabled' : ready ? 'connected' : 'disconnected',
      via: view.sending.via,
      account: view.account ? { status: view.account.status, displayNumber: view.account.displayNumber } : null,
    };
  }

  // ── The signed-in vendor's own WhatsApp account (Settings -> WhatsApp) ──────

  @Get('account')
  @RequirePermissions('whatsapp:view')
  getAccount(@CurrentUser() user: AuthUser) {
    return this.accounts.getView(user.vendorId);
  }

  @BlockWhenImpersonating()
  @Put('account')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  connect(@CurrentUser() user: AuthUser, @Body() dto: ConnectWhatsAppAccountDto) {
    return this.accounts.connect(user.vendorId, dto, user);
  }

  /** Meta Embedded Signup result ({code, wabaId, phoneNumberId}); the code is exchanged server-side, never stored. */
  @BlockWhenImpersonating()
  @Post('account/embedded-signup')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  embeddedSignup(@CurrentUser() user: AuthUser, @Body() dto: EmbeddedSignupDto) {
    return this.accounts.connectViaEmbeddedSignup(user.vendorId, dto, user);
  }

  @Post('account/verify')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  verify(@CurrentUser() user: AuthUser) {
    return this.accounts.verifyVendor(user.vendorId, user);
  }

  @BlockWhenImpersonating()
  @Delete('account')
  @RequirePermissions('whatsapp:manage')
  disconnect(@CurrentUser() user: AuthUser) {
    return this.accounts.disconnect(user.vendorId, user);
  }

  @Patch('account/settings')
  @RequirePermissions('whatsapp:manage')
  settings(@CurrentUser() user: AuthUser, @Body() dto: UpdateWhatsAppSettingsDto) {
    return this.accounts.updateSettings(user.vendorId, dto, user);
  }

  /** The message templates this business must have approved on its WhatsApp account, with review status. */
  @Get('account/templates')
  @RequirePermissions('whatsapp:view')
  templates(@CurrentUser() user: AuthUser) {
    return this.accounts.getTemplates(user.vendorId);
  }

  @Post('account/templates/sync')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  syncTemplates(@CurrentUser() user: AuthUser) {
    return this.accounts.syncVendorTemplates(user.vendorId, user);
  }

  /** Create the missing catalogue templates on the vendor's WhatsApp Business Account (they go into Meta review). */
  @BlockWhenImpersonating()
  @Post('account/templates/submit')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  submitTemplates(@CurrentUser() user: AuthUser, @Body() dto: SubmitWhatsAppTemplatesDto) {
    return this.accounts.submitVendorTemplates(user.vendorId, user, dto);
  }

  /** The current message text of a template on WhatsApp. */
  @Get('account/templates/:name/text')
  @RequirePermissions('whatsapp:manage')
  templateText(@CurrentUser() user: AuthUser, @Param('name') name: string) {
    return this.accounts.getTemplateText(user.vendorId, name);
  }

  /** Change the message text of a template that is already on WhatsApp (goes back into Meta review). */
  @BlockWhenImpersonating()
  @Patch('account/templates/:name')
  @RequirePermissions('whatsapp:manage')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  editTemplate(@CurrentUser() user: AuthUser, @Param('name') name: string, @Body() dto: EditWhatsAppTemplateDto) {
    return this.accounts.editVendorTemplate(user.vendorId, user, name, dto.body);
  }
}

/** Platform surface: super admin manages any vendor's sender (and sister brands sharing one). */
@Controller('vendors/:vendorId/whatsapp-account')
@RequireSuperAdmin()
export class VendorWhatsAppAdminController {
  constructor(private readonly accounts: WhatsAppAccountService) {}

  @Get()
  get(@Param('vendorId') vendorId: string) {
    return this.accounts.getView(vendorId, { isSuperAdmin: true });
  }

  @BlockWhenImpersonating()
  @Put()
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  connect(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Body() dto: ConnectWhatsAppAccountDto) {
    return this.accounts.connect(vendorId, dto, user, { isSuperAdmin: true });
  }

  @BlockWhenImpersonating()
  @Post('embedded-signup')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  embeddedSignup(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Body() dto: EmbeddedSignupDto) {
    return this.accounts.connectViaEmbeddedSignup(vendorId, dto, user, { isSuperAdmin: true });
  }

  @Post('verify')
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  verify(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string) {
    return this.accounts.verifyVendor(vendorId, user, { isSuperAdmin: true });
  }

  @BlockWhenImpersonating()
  @Delete()
  disconnect(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string) {
    return this.accounts.disconnect(vendorId, user, { isSuperAdmin: true });
  }

  @Patch('settings')
  settings(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Body() dto: UpdateWhatsAppSettingsDto) {
    return this.accounts.updateSettings(vendorId, dto, user, { isSuperAdmin: true });
  }

  @Get('templates')
  templates(@Param('vendorId') vendorId: string) {
    return this.accounts.getTemplates(vendorId, { isSuperAdmin: true });
  }

  @Post('templates/sync')
  @Throttle({ short: { ttl: 2000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  syncTemplates(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string) {
    return this.accounts.syncVendorTemplates(vendorId, user, { isSuperAdmin: true });
  }

  @BlockWhenImpersonating()
  @Post('templates/submit')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  submitTemplates(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Body() dto: SubmitWhatsAppTemplatesDto) {
    return this.accounts.submitVendorTemplates(vendorId, user, dto, { isSuperAdmin: true });
  }

  @Get('templates/:name/text')
  templateText(@Param('vendorId') vendorId: string, @Param('name') name: string) {
    return this.accounts.getTemplateText(vendorId, name);
  }

  @BlockWhenImpersonating()
  @Patch('templates/:name')
  @Throttle({ short: { ttl: 5000, limit: 1 }, medium: { ttl: 60000, limit: 5 } })
  editTemplate(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Param('name') name: string, @Body() dto: EditWhatsAppTemplateDto) {
    return this.accounts.editVendorTemplate(vendorId, user, name, dto.body, { isSuperAdmin: true });
  }

  /** Share an existing sender with this vendor (same owner, e.g. sister brands). */
  @BlockWhenImpersonating()
  @Post('link')
  link(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string, @Body() dto: LinkWhatsAppAccountDto) {
    return this.accounts.linkVendor(vendorId, dto.accountId, user, dto.templateSuffix);
  }

  /** Adopt the platform env credentials as this vendor's own stored account (Blue Ice migration). */
  @BlockWhenImpersonating()
  @Post('import-platform')
  importPlatform(@CurrentUser() user: AuthUser, @Param('vendorId') vendorId: string) {
    return this.accounts.importPlatformCredentials(vendorId, user);
  }
}
