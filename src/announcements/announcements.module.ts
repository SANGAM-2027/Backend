import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminAnnouncementsController, PublicAnnouncementsController } from './announcements.controller.js';
import { AnnouncementsRepository, PgAnnouncementsRepository } from './announcements.repository.js';
import { AnnouncementsService } from './announcements.service.js';

@Module({
  imports: [AuthModule],
  controllers: [PublicAnnouncementsController, AdminAnnouncementsController],
  providers: [
    PgAnnouncementsRepository,
    { provide: AnnouncementsRepository, useExisting: PgAnnouncementsRepository },
    AnnouncementsService,
  ],
})
export class AnnouncementsModule {}
