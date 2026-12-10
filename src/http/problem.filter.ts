import { Catch, type ExceptionFilter, HttpException, type ArgumentsHost, Logger } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { ApiProblem } from './api-problem.js';

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { requestId?: string }>();
    const response = http.getResponse<Response>();
    const instance = instancePath(request);
    if (!instance.startsWith('/api/v1')) {
      new BaseExceptionFilter(this.adapterHost.httpAdapter).catch(exception, host);
      return;
    }

    const requestId = request.requestId && request.requestId.length <= 80 ? request.requestId : 'req_unknown';
    response.setHeader('X-Request-Id', requestId);

    if (exception instanceof ApiProblem) {
      const problem = exception.problem;
      response.status(exception.getStatus()).json({
        type: problemType(problem.code),
        title: problem.title,
        status: exception.getStatus(),
        code: problem.code,
        detail: problem.detail,
        instance,
        requestId,
        errors: problem.errors,
        retryable: problem.retryable,
      });
      return;
    }

    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) {
      this.logger.error(`Unhandled API failure on ${instance}`);
    }
    response.status(status).json({
      type: problemType(status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED'),
      title: status >= 500 ? 'Service error' : 'Request failed',
      status,
      code: status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED',
      detail: status >= 500 ? 'The service could not complete this request.' : 'The request could not be completed.',
      instance,
      requestId,
      errors: [],
      retryable: status >= 500,
    });
  }
}

function instancePath(request: Request): string {
  const raw = request.originalUrl || request.url || '/';
  return (raw.split('?')[0] || '/').slice(0, 200);
}

function problemType(code: string): string {
  const slug = code.toLowerCase().replaceAll('_', '-');
  return `https://api.sangam.example/problems/${slug}`;
}
