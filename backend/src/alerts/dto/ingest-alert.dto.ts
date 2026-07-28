import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * One inbound monitoring event.
 *
 * Validation is intentionally strict at this boundary. Alerts arrive from
 * agents this service does not control, and a malformed event must be rejected
 * with a precise message rather than corrupting an incident's counters.
 */
export class IngestAlertDto {
  @ApiProperty({
    example: 'evt-0001',
    description:
      'Identifier from the source system. Used as the primary key, so redelivering ' +
      'the same event is a no-op rather than a duplicate.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  id!: string;

  @ApiProperty({
    example: '2026-07-09T09:05:00Z',
    description:
      'Event time from the source. Correlation windows are measured against this, ' +
      'never against server time, so replayed and delayed events still group correctly.',
  })
  @IsISO8601()
  timestamp!: string;

  @ApiProperty({ example: 'web-03', description: 'Machine that reported the event.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  host!: string;

  @ApiProperty({
    example: 'nginx',
    description: 'Service the event belongs to. Part of the correlation key.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  service!: string;

  @ApiProperty({
    example: 'critical',
    description: 'Source severity. Accepts info, warning/warn, critical/crit/error/fatal.',
  })
  @IsString()
  @IsNotEmpty()
  severity!: string;

  @ApiProperty({ example: '502 Bad Gateway on /api/checkout' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({
    example: ['env:prod', 'dependency:fraud-check'],
    description:
      'Free-form labels. A "dependency:<service>" tag is what lets the engine ' +
      'identify this alert as a symptom of a failure in another service.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  @MaxLength(255, { each: true })
  tags?: string[];
}

/** How many alerts one bulk request may carry. */
export const MAX_BULK_ALERTS = 1000;

/** A batch of alerts, as a real collector receives them. */
export class BulkIngestDto {
  @ApiProperty({
    type: [IngestAlertDto],
    description: `Up to ${MAX_BULK_ALERTS} alerts. Correlated in order, in one transaction each.`,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_BULK_ALERTS)
  @ValidateNested({ each: true })
  @Type(() => IngestAlertDto)
  alerts!: IngestAlertDto[];
}
