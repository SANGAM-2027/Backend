import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { problemFromZod } from './api-problem.js';

@Injectable()
export class ZodBodyPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) throw problemFromZod(result.error);
    return result.data;
  }
}
