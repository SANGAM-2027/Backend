import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrganizerVolunteersController, OwnAssignmentsController } from './volunteers.controller.js';
import { PgVolunteersRepository, VolunteersRepository } from './volunteers.repository.js';
import { VolunteersService } from './volunteers.service.js';

@Module({
  imports: [AuthModule],
  controllers: [OrganizerVolunteersController, OwnAssignmentsController],
  providers: [PgVolunteersRepository, { provide: VolunteersRepository, useExisting: PgVolunteersRepository }, VolunteersService],
})
export class VolunteersModule {}
