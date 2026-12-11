import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QrKeyringModule } from '../qr/qr-keyring.module.js';
import { ScannerController } from './scanner.controller.js';
import { PgScannerRepository, ScannerRepository } from './scanner.repository.js';
import { ScannerService } from './scanner.service.js';

@Module({
  imports: [AuthModule, QrKeyringModule],
  controllers: [ScannerController],
  providers: [PgScannerRepository, { provide: ScannerRepository, useExisting: PgScannerRepository }, ScannerService],
})
export class ScannerModule {}
