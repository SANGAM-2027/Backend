import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QrKeyringModule } from '../qr/qr-keyring.module.js';
import { EligibilityController, EligibilityListController } from './eligibility.controller.js';
import { EligibilityRepository, PgEligibilityRepository } from './eligibility.repository.js';
import { EligibilityService } from './eligibility.service.js';

@Module({
  imports: [AuthModule, QrKeyringModule],
  controllers: [EligibilityController, EligibilityListController],
  providers: [
    PgEligibilityRepository,
    { provide: EligibilityRepository, useExisting: PgEligibilityRepository },
    EligibilityService,
  ],
})
export class EligibilityModule {}
