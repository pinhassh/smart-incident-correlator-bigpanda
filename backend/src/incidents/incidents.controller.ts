import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';

import { QueryIncidentsDto } from './dto/query-incidents.dto';
import {
  CorrelationStats,
  EvidenceEntry,
  IncidentDetail,
  IncidentsService,
  IncidentSummary,
} from './incidents.service';

/** The read side: what the console renders. */
@ApiTags('incidents')
@Controller()
export class IncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get('incidents')
  @ApiOperation({
    summary: 'List incidents',
    description:
      'Returns root incidents only. Symptoms merged into a root cause are rolled up into ' +
      'it rather than listed separately -- listing both would reinstate the duplication ' +
      'the merge removed.',
  })
  async list(
    @Query() query: QueryIncidentsDto,
  ): Promise<{ total: number; incidents: IncidentSummary[] }> {
    return this.incidents.list(query);
  }

  @Get('incidents/:id')
  @ApiOperation({
    summary: 'Get one incident with its alerts and merged children',
  })
  @ApiParam({ name: 'id', description: 'Incident id.' })
  @ApiResponse({ status: 404, description: 'No such incident.' })
  async findOne(@Param('id') id: string): Promise<IncidentDetail> {
    return this.incidents.findOne(id);
  }

  @Get('incidents/:id/evidence')
  @ApiOperation({
    summary: 'Get the correlation decision trail',
    description:
      'Every decision taken for this incident and for everything merged into it, in order. ' +
      'This is the answer to "why are these alerts grouped together?".',
  })
  @ApiParam({ name: 'id', description: 'Incident id.' })
  @ApiResponse({ status: 404, description: 'No such incident.' })
  async evidence(@Param('id') id: string): Promise<EvidenceEntry[]> {
    return this.incidents.evidence(id);
  }

  @Get('stats')
  @ApiOperation({
    summary: 'Headline correlation statistics',
    description: 'Alert and incident totals plus the resulting noise reduction.',
  })
  async stats(): Promise<CorrelationStats> {
    return this.incidents.stats();
  }

  @Post('admin/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete all alerts, incidents and decisions',
    description:
      'Lets the demo be replayed from a clean slate without restarting the database ' +
      'container. Not something a production deployment would expose.',
  })
  async reset(): Promise<{ deleted: { alerts: number; incidents: number; decisions: number } }> {
    return this.incidents.reset();
  }
}
