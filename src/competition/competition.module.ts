import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import {
  OrganizerCompetitionReadsController,
  OrganizerEventCompetitionController,
  OrganizerFixturesController,
  OrganizerSchedulesController,
  OrganizerVenuesController,
  PublicCompetitionController,
} from './competition.controller.js';
import { CompetitionRepository, PgCompetitionRepository } from './competition.repository.js';
import { CompetitionService } from './competition.service.js';

@Module({
  imports: [AuthModule],
  controllers: [
    OrganizerVenuesController,
    OrganizerEventCompetitionController,
    OrganizerSchedulesController,
    OrganizerFixturesController,
    OrganizerCompetitionReadsController,
    PublicCompetitionController,
  ],
  providers: [PgCompetitionRepository, { provide: CompetitionRepository, useExisting: PgCompetitionRepository }, CompetitionService],
})
export class CompetitionModule {}
