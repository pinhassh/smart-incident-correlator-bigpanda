import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';

/** Header carrying the correlation id across service boundaries. */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Structured logging for the whole application.
 *
 * Every log line carries a `reqId`. It comes from the inbound
 * `x-request-id` header when a caller supplied one -- so a trace started by an
 * upstream gateway stays intact -- and is generated otherwise. The same id goes
 * back on the response header and inside every error body, which is what makes
 * a user-reported failure findable: paste the id from the response, get every
 * line the request produced.
 *
 * nestjs-pino keeps that id in AsyncLocalStorage, so a service logging deep in
 * the correlation engine is tagged with the request that triggered it without
 * threading a context object through every call.
 *
 * Output is pretty-printed in development and single-line JSON everywhere else,
 * because JSON is what a log aggregator can actually query.
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const isProduction = config.get<boolean>('isProduction') ?? false;

        return {
          pinoHttp: {
            level: config.get<string>('logLevel') ?? 'info',

            genReqId: (req: IncomingMessage, res: ServerResponse) => {
              const incoming = req.headers[REQUEST_ID_HEADER];
              const requestId = (Array.isArray(incoming) ? incoming[0] : incoming) || randomUUID();
              res.setHeader(REQUEST_ID_HEADER, requestId);
              return requestId;
            },

            // pino-pretty is a dev dependency; production never loads it.
            transport: isProduction
              ? undefined
              : {
                  target: 'pino-pretty',
                  options: {
                    singleLine: true,
                    translateTime: 'HH:MM:ss.l',
                    ignore: 'pid,hostname',
                  },
                },

            // Secrets must never reach the log stream, including when a
            // request is logged verbatim after a failure.
            redact: {
              paths: ['req.headers.authorization', 'req.headers.cookie'],
              censor: '[redacted]',
            },

            // The defaults log entire request and response objects. Only these
            // fields are ever useful, and trimming keeps lines readable.
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: req.url,
              }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },

            // Health probes fire constantly and say nothing when they pass.
            autoLogging: {
              ignore: (req: IncomingMessage) => req.url === '/health',
            },
          },
        };
      },
    }),
  ],
  exports: [LoggerModule],
})
export class LoggingModule {}
