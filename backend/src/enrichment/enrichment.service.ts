import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { IncidentsService } from '../incidents/incidents.service';
import { PrismaService } from '../prisma/prisma.service';
import { IncidentAnalysis, IncidentAnalysisSchema } from './enrichment.schema';

/**
 * Opus 5 is the right tier here despite the small payload: the value of this
 * feature is the quality of the root-cause reasoning, and the call happens once
 * per incident on an explicit click.
 */
const MODEL = 'claude-opus-5';

/**
 * Headroom for thinking plus the JSON answer.
 *
 * `max_tokens` caps both together, and thinking is on by default on this model,
 * so a budget sized to the visible answer alone would truncate mid-response.
 */
const MAX_TOKENS = 8000;

/** Alerts included in the prompt. Enough to show the shape without the bulk. */
const ALERT_SAMPLE_SIZE = 12;

const SYSTEM_PROMPT = [
  'You are assisting an on-call engineer triaging a production incident.',
  '',
  'The incident was assembled by a deterministic correlation engine, not by you.',
  'Your job is to interpret what it found, not to re-group the alerts.',
  '',
  'Ground every claim in the data provided. If the evidence does not support a',
  'confident root cause, say so plainly -- a hedged answer an engineer can trust',
  'is more useful than a confident one that sends them down the wrong path.',
  'Do not invent hosts, services, timings, or error messages that are not present.',
].join('\n');

/** What the caller gets back, whether freshly generated or already stored. */
export interface EnrichmentResult extends IncidentAnalysis {
  incidentId: string;
  model: string;
  generatedAt: Date;
  /** True when the stored analysis was returned instead of calling the model. */
  cached: boolean;
}

/**
 * Optional AI summarisation of an already-correlated incident.
 *
 * **Correlation never calls a model.** Grouping is fully deterministic and
 * reproducible; this module only describes a decision that has already been
 * made. That separation is deliberate -- an engineer has to be able to trust
 * that the same alerts always produce the same incidents, and a model in that
 * path would remove the guarantee.
 *
 * Disabled by default. With no API key the endpoint returns 503 with an
 * explanation and the console renders an explicit "disabled" state, so the
 * whole application runs correctly without a key.
 */
@Injectable()
export class EnrichmentService {
  private readonly logger = new Logger(EnrichmentService.name);
  private readonly client: Anthropic | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly incidents: IncidentsService,
    config: ConfigService,
  ) {
    const enabled = config.get<boolean>('enrichment.enabled') ?? false;
    const apiKey = config.get<string>('enrichment.apiKey');

    // Both are required. Enabling the flag without a key is a misconfiguration
    // that should surface as a clear 503, not as an auth error per request.
    this.client = enabled && apiKey ? new Anthropic({ apiKey }) : null;

    if (enabled && !apiKey) {
      this.logger.warn('ENRICHMENT_ENABLED is true but ANTHROPIC_API_KEY is missing');
    }
    this.logger.log(`AI enrichment ${this.client ? 'enabled' : 'disabled'}`);
  }

  /** Whether the endpoint can serve requests. Surfaced by the API for the UI. */
  get isEnabled(): boolean {
    return this.client !== null;
  }

  /**
   * Summarises an incident, reusing the stored analysis when there is one.
   *
   * @param incidentId Incident to analyse.
   * @param force Regenerate even if an analysis is already stored.
   * @throws {ServiceUnavailableException} When enrichment is switched off.
   * Propagates the `NotFoundException` from the incident lookup when the
   * incident does not exist.
   */
  async enrich(incidentId: string, force = false): Promise<EnrichmentResult> {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'AI enrichment is disabled. Set ENRICHMENT_ENABLED=true and provide ANTHROPIC_API_KEY ' +
          'to turn it on. Correlation is deterministic and does not require it.',
      );
    }

    const incident = await this.incidents.findOne(incidentId);

    if (!force && incident.aiSummary && incident.aiGeneratedAt) {
      return {
        incidentId,
        summary: incident.aiSummary,
        probableRootCause: incident.aiProbableRootCause ?? '',
        suggestedActions: incident.aiSuggestedActions,
        model: incident.aiModel ?? MODEL,
        generatedAt: incident.aiGeneratedAt,
        cached: true,
      };
    }

    const analysis = await this.analyse(this.buildPrompt(incident));

    await this.prisma.incident.update({
      where: { id: incidentId },
      data: {
        aiSummary: analysis.summary,
        aiProbableRootCause: analysis.probableRootCause,
        aiSuggestedActions: analysis.suggestedActions,
        aiModel: MODEL,
        aiGeneratedAt: new Date(),
      },
    });

    this.logger.log(`Enriched incident ${incidentId} with ${MODEL}`);

    return { incidentId, ...analysis, model: MODEL, generatedAt: new Date(), cached: false };
  }

  /** Calls the model and returns the validated analysis. */
  private async analyse(prompt: string): Promise<IncidentAnalysis> {
    try {
      const response = await this.client!.messages.parse({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: SYSTEM_PROMPT,
        output_config: {
          // Thinking is on by default on this model and is left on: turning it
          // off is what makes internal reasoning leak into the visible answer.
          // Effort is the right lever for a small, latency-sensitive call.
          effort: 'low',
          format: zodOutputFormat(IncidentAnalysisSchema),
        },
        messages: [{ role: 'user', content: prompt }],
      });

      // Checked before touching `content`: a declined request returns HTTP 200
      // with an empty or partial content array, so indexing it first would
      // throw an unhelpful TypeError instead of reporting what happened.
      if (response.stop_reason === 'refusal') {
        throw new ServiceUnavailableException(
          'The model declined to analyse this incident. Correlation is unaffected.',
        );
      }

      if (!response.parsed_output) {
        // Reachable when the response was truncated before the JSON closed.
        throw new InternalServerErrorException(
          `The model returned no parseable analysis (stop reason: ${response.stop_reason}).`,
        );
      }

      return response.parsed_output;
    } catch (error) {
      throw this.toHttpError(error);
    }
  }

  /**
   * Maps SDK failures onto HTTP responses, most specific first.
   *
   * The typed error classes are used rather than message matching so a wording
   * change upstream cannot silently turn a rate limit into a generic 500.
   */
  private toHttpError(error: unknown): Error {
    // Already an HTTP exception raised above; pass it through untouched.
    if (error instanceof ServiceUnavailableException) return error;
    if (error instanceof InternalServerErrorException) return error;

    if (error instanceof Anthropic.RateLimitError) {
      this.logger.warn('Anthropic rate limit hit during enrichment');
      return new ServiceUnavailableException('AI enrichment is rate limited. Try again shortly.');
    }

    // Subclass of APIError in this SDK, so it has to be checked first.
    if (error instanceof Anthropic.APIConnectionError) {
      this.logger.error('Could not reach the Anthropic API');
      return new ServiceUnavailableException('Could not reach the AI service.');
    }

    if (error instanceof Anthropic.APIError) {
      this.logger.error(`Anthropic API error ${error.status}: ${error.message}`);
      return new ServiceUnavailableException(
        `AI enrichment failed (${error.status ?? 'unknown status'}).`,
      );
    }

    this.logger.error(
      `Unexpected enrichment failure: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new InternalServerErrorException('AI enrichment failed unexpectedly.');
  }

  /**
   * Renders the incident as the prompt.
   *
   * Includes the correlation evidence, not just the alerts: the engine already
   * worked out why these belong together, and handing that over stops the model
   * from re-deriving it and getting it wrong.
   */
  private buildPrompt(incident: Awaited<ReturnType<IncidentsService['findOne']>>): string {
    const alerts = [
      ...incident.alerts,
      ...incident.mergedChildren.flatMap((child) => child.alerts),
    ].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    const sample = alerts.slice(0, ALERT_SAMPLE_SIZE);
    const omitted = alerts.length - sample.length;

    const lines = [
      `Incident: ${incident.title}`,
      `Service: ${incident.service}`,
      `Severity: ${incident.severity}`,
      `Status: ${incident.status}`,
      `Alerts: ${incident.alertCount}`,
      `Hosts: ${incident.hosts.join(', ')}`,
      `First seen: ${incident.firstSeen.toISOString()}`,
      `Last seen: ${incident.lastSeen.toISOString()}`,
      '',
      'How the correlation engine grouped these:',
      `- Rule: ${incident.triggeredByRule}`,
      `- Reason: ${incident.correlationReason}`,
    ];

    if (incident.mergedChildren.length > 0) {
      lines.push(
        '',
        'This incident was identified as the root cause of:',
        ...incident.mergedChildren.map(
          (child) => `- ${child.service}: ${child.title} (${child.alertCount} alerts)`,
        ),
      );
    }

    lines.push(
      '',
      `Alerts (${sample.length} of ${alerts.length}, oldest first):`,
      ...sample.map(
        (alert) =>
          `- ${alert.timestamp.toISOString()} [${alert.severity}] ${alert.host} ${alert.service}: ` +
          `${alert.message}${alert.tags.length ? ` (${alert.tags.join(', ')})` : ''}`,
      ),
    );

    if (omitted > 0) {
      lines.push(`- ...and ${omitted} more with the same shape.`);
    }

    return lines.join('\n');
  }
}
