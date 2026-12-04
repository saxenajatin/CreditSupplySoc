import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { requestContext } from './request-context';

@Injectable()
export class ContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const traceId = randomUUID();
    res.setHeader('X-Trace-Id', traceId);
    requestContext.run(
      {
        traceId,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        deviceId: typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'].slice(0, 200) : undefined,
      },
      () => next(),
    );
  }
}
