import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminRegistrationAccessController, PublicRegistrationAccessController } from './registration-access.controller.js';
import { PgRegistrationAccessRepository, RegistrationAccessRepository } from './registration-access.repository.js';
import { RegistrationAccessService } from './registration-access.service.js';
import { RegistrationsController } from './registrations.controller.js';
import { PgRegistrationsRepository, RegistrationsRepository } from './registrations.repository.js';
import { RegistrationsService } from './registrations.service.js';

@Module({
  imports: [AuthModule],
  controllers: [RegistrationsController, PublicRegistrationAccessController, AdminRegistrationAccessController],
  providers: [
    PgRegistrationsRepository,
    { provide: RegistrationsRepository, useExisting: PgRegistrationsRepository },
    PgRegistrationAccessRepository,
    { provide: RegistrationAccessRepository, useExisting: PgRegistrationAccessRepository },
    RegistrationsService,
    RegistrationAccessService,
  ],
})
export class RegistrationsModule {}
