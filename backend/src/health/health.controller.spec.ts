import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';

import { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;
  let queryRaw: jest.Mock;
  let response: Response;
  let status: jest.Mock;

  beforeEach(async () => {
    queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    status = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: PrismaService, useValue: { $queryRaw: queryRaw } }],
    }).compile();

    controller = module.get(HealthController);
    response = { status } as unknown as Response;
  });

  it('reports ok with a parseable ISO timestamp when the database answers', async () => {
    const result = await controller.check(response);

    expect(result.status).toBe('ok');
    expect(result.checks.database).toBe('up');
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
    expect(status).toHaveBeenCalledWith(HttpStatus.OK);
  });

  it('reports degraded with a 503 when the database is unreachable', async () => {
    // An instance that cannot reach Postgres can only produce errors, so the
    // orchestrator must be told to stop routing traffic to it.
    queryRaw.mockRejectedValue(new Error('connection refused'));

    const result = await controller.check(response);

    expect(result.status).toBe('degraded');
    expect(result.checks.database).toBe('down');
    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
  });
});
