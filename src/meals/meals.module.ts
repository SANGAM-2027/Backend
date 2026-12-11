import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrganizerMealsController } from './meals.controller.js';
import { MealsRepository, PgMealsRepository } from './meals.repository.js';
import { MealsService } from './meals.service.js';

@Module({
  imports: [AuthModule],
  controllers: [OrganizerMealsController],
  providers: [PgMealsRepository, { provide: MealsRepository, useExisting: PgMealsRepository }, MealsService],
})
export class MealsModule {}
