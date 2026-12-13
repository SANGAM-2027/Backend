import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QrKeyringModule } from './qr-keyring.module.js';
import { AdminQrController, ParticipantIdController, ParticipantQrController } from './qr.controller.js';
import { PgQrRepository, QrRepository } from './qr.repository.js';
import { QrService } from './qr.service.js';

@Module({
  imports: [AuthModule, QrKeyringModule],
  controllers: [ParticipantQrController, ParticipantIdController, AdminQrController],
  providers: [PgQrRepository, { provide: QrRepository, useExisting: PgQrRepository }, QrService],
})
export class QrModule {}
