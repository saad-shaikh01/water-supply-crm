import { Controller, Get, Query } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { AnalyticsQueryDto, ProfitLossDetailsQueryDto, ProfitLossQueryDto, ProfitLossPaymentsQueryDto, ProfitLossSummaryQueryDto } from './analytics.dto';
import { ProfitLossService } from './profit-loss.service';
import { GroupProfitLossService } from './group-profit-loss.service';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '@water-supply-crm/types';

// All analytics reads require analytics:view (declared once at the class level).
@Controller('analytics')
@RequirePermissions('analytics:view')
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly profitLossService: ProfitLossService,
    private readonly groupProfitLossService: GroupProfitLossService,
  ) {}

  @Get('group-options')
  getGroupOptions(@CurrentUser() user: AuthUser) {
    return this.analyticsService.getGroupOptions(user.vendorId);
  }

  @Get('profit-loss/details')
  getProfitLossDetails(@CurrentUser() user: AuthUser, @Query() dto: ProfitLossDetailsQueryDto) {
    return this.profitLossService.getDetails(user.vendorId, dto.month, dto.category, dto.page, dto.limit);
  }

  @Get('profit-loss/payments')
  getProfitLossPayments(@CurrentUser() user: AuthUser, @Query() dto: ProfitLossPaymentsQueryDto) {
    return this.profitLossService.getPayments(user.vendorId, dto.month, dto.kind, dto.page, dto.limit, dto.groupId, dto.subGroupId);
  }

  @Get('profit-loss/by-group')
  getProfitLossByGroup(@CurrentUser() user: AuthUser, @Query() dto: ProfitLossQueryDto) {
    return this.groupProfitLossService.getByGroup(user.vendorId, dto.month);
  }

  @Get('profit-loss')
  getProfitLoss(@CurrentUser() user: AuthUser, @Query() dto: ProfitLossSummaryQueryDto) {
    return this.profitLossService.getProfitLoss(user.vendorId, dto.month, dto.adjust, dto.basis, {
      plantRate: dto.plantRate,
      capsRate: dto.capsRate,
      basis: dto.whatIfBasis,
    });
  }

  @Get('financial')
  getFinancial(@CurrentUser() user: AuthUser, @Query() dto: AnalyticsQueryDto) {
    return this.analyticsService.getFinancial(user.vendorId, dto.from, dto.to, dto.vanId, dto.groupId, dto.subGroupId);
  }

  @Get('deliveries')
  getDeliveries(@CurrentUser() user: AuthUser, @Query() dto: AnalyticsQueryDto) {
    return this.analyticsService.getDeliveries(user.vendorId, dto.from, dto.to, dto.vanId, dto.groupId, dto.subGroupId);
  }

  @Get('customers')
  getCustomers(@CurrentUser() user: AuthUser, @Query() dto: AnalyticsQueryDto) {
    return this.analyticsService.getCustomers(user.vendorId, dto.from, dto.to, dto.vanId, dto.groupId, dto.subGroupId);
  }

  @Get('staff')
  getStaff(@CurrentUser() user: AuthUser, @Query() dto: AnalyticsQueryDto) {
    return this.analyticsService.getStaff(user.vendorId, dto.from, dto.to, dto.vanId, dto.groupId, dto.subGroupId);
  }

  @Get('operations')
  getOperations(@CurrentUser() user: AuthUser, @Query() dto: AnalyticsQueryDto) {
    return this.analyticsService.getOperations(user.vendorId, dto.from, dto.to, dto.vanId, dto.groupId, dto.subGroupId);
  }
}
