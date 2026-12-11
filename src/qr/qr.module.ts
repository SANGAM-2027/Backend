import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QrKeyringModule } from './qr-keyring.module.js';
import { AdminQrController, ParticipantQrController } from './qr.controller.js';
import { PgQrRepository, QrRepository } from './qr.repository.js';
import { QrService } from './qr.service.js';

@Module({
  imports: [AuthModule, QrKeyringModule],
  controllers: [ParticipantQrController, AdminQrController],
  providers: [PgQrRepository, { provide: QrRepository, useExisting: PgQrRepository }, QrService],
})
export class QrModule {}
