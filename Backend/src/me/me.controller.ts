import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { AuthUser } from '../common/types/auth-user';
import { MeService } from './me.service';

export class MeOverviewQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  @ApiPropertyOptional({
    example: 12,
    description: 'Calendar months to cover, ending with the current month (3 to 24)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(3)
  @Max(24)
  months?: number;
}

@ApiTags('monitoring')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly service: MeService) {}

  @Get('overview')
  @Permissions('dashboard.read')
  @ApiOperation({ summary: 'Monitoring and evaluation metrics per hospital and combined' })
  overview(@CurrentUser() user: AuthUser, @Query() query: MeOverviewQueryDto) {
    return this.service.overview(user, query);
  }
}
