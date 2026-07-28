import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { CorrelationOutcome, CorrelationService } from '../correlation/correlation.service';
import { BulkIngestDto, IngestAlertDto } from './dto/ingest-alert.dto';
import { IngestTokenGuard } from './ingest-token.guard';

/** Summary of a bulk ingest. */
export interface BulkIngestResult {
  received: number;
  /** Alerts that had already been ingested and were ignored. */
  duplicates: number;
  /** Distinct root incidents the batch touched. */
  incidentsTouched: number;
  outcomes: CorrelationOutcome[];
}

/**
 * Ingest endpoints.
 *
 * The system is a **collector**, not a poller: monitoring agents push events to
 * it, exactly as they would to a real alerting pipeline. `sample_alerts.json`
 * is replayed through these endpoints by `npm run simulate` rather than being
 * read as though it were the architecture.
 */
@ApiTags('alerts')
@ApiBearerAuth()
@UseGuards(IngestTokenGuard)
@Controller('alerts')
export class AlertsController {
  constructor(private readonly correlation: CorrelationService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ingest a single alert',
    description:
      'Correlates the alert and returns where it landed together with the decisions that ' +
      'put it there. Redelivering an alert already seen is a no-op: the response reports ' +
      '`duplicate: true` and nothing is counted twice.',
  })
  @ApiResponse({ status: 201, description: 'Alert accepted and correlated.' })
  @ApiResponse({ status: 400, description: 'Malformed alert.' })
  @ApiResponse({ status: 401, description: 'Missing or invalid ingest token.' })
  async ingest(@Body() dto: IngestAlertDto): Promise<CorrelationOutcome> {
    return this.correlation.ingest(dto);
  }

  @Post('bulk')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ingest a batch of alerts',
    description:
      'Correlates the batch in order. Each alert commits in its own transaction, so a ' +
      'single malformed event cannot roll back the ones already accepted.',
  })
  @ApiResponse({ status: 201, description: 'Batch accepted.' })
  @ApiResponse({ status: 401, description: 'Missing or invalid ingest token.' })
  async ingestBulk(@Body() dto: BulkIngestDto): Promise<BulkIngestResult> {
    const outcomes = await this.correlation.ingestMany(dto.alerts);

    return {
      received: outcomes.length,
      duplicates: outcomes.filter((outcome) => outcome.duplicate).length,
      incidentsTouched: new Set(outcomes.map((outcome) => outcome.rootIncidentId)).size,
      outcomes,
    };
  }
}
