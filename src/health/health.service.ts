import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export type DatabaseStatus = 'up' | 'down' | 'not_configured';

export interface HealthReport {
  status: 'ok' | 'error';
  database: DatabaseStatus;
}

@Injectable()
export class HealthService {
  constructor(private readonly database: DatabaseService) {}

  async check(): Promise<HealthReport> {
    if (!this.database.isConfigured) {
      return { status: 'ok', database: 'not_configured' };
    }
    const reachable = await this.database.checkConnection();
    return reachable ? { status: 'ok', database: 'up' } : { status: 'error', database: 'down' };
  }
}
