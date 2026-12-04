import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { AuthUser } from '../common/types/auth-user';
import { CommissionService } from './commission.service';
import { UpdateCommissionDto } from './dto/commission.dto';

@ApiTags('charge-config')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId/commission')
export class CommissionController {
  constructor(private readonly commission: CommissionService) {}

  @Get()
  @Permissions('charge_rules.read')
  @ApiOperation({ summary: 'Commission mode and current percentages' })
  get(@CurrentUser() user: AuthUser, @Param('hospitalId', ParseUUIDPipe) hospitalId: string) {
    return this.commission.get(user, hospitalId);
  }

  @Put()
  @Permissions('charge_rules.manage')
  @ApiOperation({ summary: 'Set one rate or per-department rates from a date (super admin)' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('hospitalId', ParseUUIDPipe) hospitalId: string,
    @Body() dto: UpdateCommissionDto,
  ) {
    return this.commission.update(user, hospitalId, dto);
  }
}
