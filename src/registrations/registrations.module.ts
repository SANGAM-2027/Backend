import { Module } from '@nestjs/common';
import { RegistrationsController } from './registrations.controller.js';
import { PgRegistrationsRepository, RegistrationsRepository } from './registrations.repository.js';
import { RegistrationsService } from './registrations.service.js';

@Module({
  controllers: [RegistrationsController],
  providers: [
    PgRegistrationsRepository,
    { provide: RegistrationsRepository, useExisting: PgRegistrationsRepository },
    RegistrationsService,
  ],
})
export class RegistrationsModule {}
