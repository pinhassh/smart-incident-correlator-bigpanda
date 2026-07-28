import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

import { EnrichmentResult, EnrichmentService } from './enrichment.service';

/** Options for a single enrichment request. */
export class EnrichIncidentDto {
  /** Regenerate even when an analysis is already stored. */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

/**
 * The optional AI layer.
 *
 * Separated from the incidents controller to keep the boundary obvious: nothing
 * here participates in correlation, and removing the module entirely would
 * leave the rest of the API working exactly as before.
 */
@ApiTags('enrichment')
@Controller('incidents')
export class EnrichmentController {
  constructor(private readonly enrichment: EnrichmentService) {}

  @Post(':id/enrich')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Generate an AI analysis of an incident',
    description:
      'Summarises an incident that the deterministic engine has already correlated. The ' +
      'result is stored, so repeat calls return it without contacting the model unless ' +
      '`force` is set. Returns 503 when enrichment is disabled, which is the default.',
  })
  @ApiParam({ name: 'id', description: 'Incident id.' })
  @ApiResponse({ status: 200, description: 'Analysis generated or served from storage.' })
  @ApiResponse({ status: 404, description: 'No such incident.' })
  @ApiResponse({ status: 503, description: 'Enrichment disabled, rate limited, or upstream down.' })
  async enrich(@Param('id') id: string, @Body() dto: EnrichIncidentDto): Promise<EnrichmentResult> {
    return this.enrichment.enrich(id, dto.force ?? false);
  }
}
