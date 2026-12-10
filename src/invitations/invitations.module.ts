import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsRepository, PgInvitationsRepository } from './invitations.repository.js';
import { InvitationsService } from './invitations.service.js';

@Module({
  imports: [AuthModule],
  controllers: [InvitationsController],
  providers: [
    PgInvitationsRepository,
    { provide: InvitationsRepository, useExisting: PgInvitationsRepository },
    InvitationsService,
  ],
})
export class InvitationsModule {}
