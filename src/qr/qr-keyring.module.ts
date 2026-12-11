import { Module } from '@nestjs/common';
import { QrKeyring } from './qr-keyring.js';

@Module({
  providers: [QrKeyring],
  exports: [QrKeyring],
})
export class QrKeyringModule {}
