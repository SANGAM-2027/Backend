import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminEditionsController, OrganizerEditionsController, OrganizerEventsController, PublicEventsController } from './editions.controller.js';
import { EditionsRepository, PgEditionsRepository } from './editions.repository.js';
import { EditionsService } from './editions.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AdminEditionsController, OrganizerEditionsController, OrganizerEventsController, PublicEventsController],
  providers: [PgEditionsRepository, { provide: EditionsRepository, useExisting: PgEditionsRepository }, EditionsService],
})
export class EditionsModule {}
