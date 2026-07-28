import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsEnum, IsInt, IsISO8601, IsOptional, IsString, Max, Min } from 'class-validator';

import { IncidentStatus, Severity } from '../../../prisma/generated/client';

/** Fields the incident list can be ordered by. */
export enum IncidentSortField {
  LastSeen = 'lastSeen',
  FirstSeen = 'firstSeen',
  AlertCount = 'alertCount',
  Severity = 'severity',
}

export enum SortDirection {
  Asc = 'asc',
  Desc = 'desc',
}

/** Accepts both `?severity=A&severity=B` and `?severity=A,B`. */
const toArray = () =>
  Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return undefined;
    const values = Array.isArray(value) ? value : String(value).split(',');
    return values.map((entry) => String(entry).trim()).filter(Boolean);
  });

/**
 * Filters for `GET /incidents`.
 *
 * Every filter is applied in SQL rather than in the API layer. Filtering after
 * fetching would mean paging over rows that are then thrown away, and the page
 * size would stop meaning anything.
 */
export class QueryIncidentsDto {
  @ApiPropertyOptional({
    enum: Severity,
    isArray: true,
    description: 'Repeat the parameter or pass a comma-separated list.',
  })
  @IsOptional()
  @toArray()
  @IsArray()
  @IsEnum(Severity, { each: true })
  severity?: Severity[];

  @ApiPropertyOptional({ enum: IncidentStatus })
  @IsOptional()
  @IsEnum(IncidentStatus)
  status?: IncidentStatus;

  @ApiPropertyOptional({ example: 'payment-api' })
  @IsOptional()
  @IsString()
  service?: string;

  @ApiPropertyOptional({
    example: 'pay-01',
    description: 'Matches incidents that have seen an alert from this host.',
  })
  @IsOptional()
  @IsString()
  host?: string;

  @ApiPropertyOptional({
    example: 'timeout',
    description: 'Case-insensitive substring match on the incident title and service.',
  })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    example: '2026-07-09T09:00:00Z',
    description: 'Only incidents still active at or after this event time.',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-07-09T11:00:00Z',
    description: 'Only incidents that had started by this event time.',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ enum: IncidentSortField, default: IncidentSortField.LastSeen })
  @IsOptional()
  @IsEnum(IncidentSortField)
  sortBy: IncidentSortField = IncidentSortField.LastSeen;

  @ApiPropertyOptional({ enum: SortDirection, default: SortDirection.Desc })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir: SortDirection = SortDirection.Desc;

  @ApiPropertyOptional({ default: 100, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 100;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset = 0;
}
