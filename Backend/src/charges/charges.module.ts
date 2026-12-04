import { Module } from '@nestjs/common';
import { ChargeConfigController } from './charge-config.controller';
import { ChargeConfigService } from './charge-config.service';
import { ChargeRunsController } from './charge-runs.controller';
import { ChargeRunsService } from './charge-runs.service';
import { CommissionController } from './commission.controller';
import { CommissionService } from './commission.service';

@Module({
  controllers: [ChargeConfigController, ChargeRunsController, CommissionController],
  providers: [ChargeConfigService, ChargeRunsService, CommissionService],
  exports: [ChargeConfigService, ChargeRunsService],
})
export class ChargesModule {}
