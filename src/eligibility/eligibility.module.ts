import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { EligibilityController } from './eligibility.controller.js';
import { EligibilityRepository, PgEligibilityRepository } from './eligibility.repository.js';
import { EligibilityService } from './eligibility.service.js';

@Module({
  imports: [AuthModule],
  controllers: [EligibilityController],
  providers: [
    PgEligibilityRepository,
    { provide: EligibilityRepository, useExisting: PgEligibilityRepository },
    EligibilityService,
  ],
})
export class EligibilityModule {}
