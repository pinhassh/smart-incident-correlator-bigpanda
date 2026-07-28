import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Alert, Prisma, Severity } from '../../prisma/generated/client';
import { CorrelationService } from '../correlation/correlation.service';
import { SEVERITY_RANK } from '../correlation/severity';
import { PrismaService } from '../prisma/prisma.service';
import { IncidentSortField, QueryIncidentsDto, SortDirection } from './dto/query-incidents.dto';

/** An incident as the list view needs it. */
export interface IncidentSummary {
  id: string;
  title: string;
  service: string;
  status: string;
  severity: Severity;
  firstSeen: Date;
  lastSeen: Date;
  fingerprint: string;
  triggeredByRule: string;
  correlationReason: string;
  /** Alerts on this incident plus every merged child. */
  alertCount: number;
  /** Alerts filed directly on this incident. */
  directAlertCount: number;
  hosts: string[];
  /** Services pulled in through merged children -- the blast radius. */
  impactedServices: string[];
  mergedIncidentCount: number;
  /** True when this incident absorbed others, i.e. it is a root cause. */
  isRootCause: boolean;
}

/** A merged child, shown nested under its root cause. */
export interface MergedChildDetail extends IncidentSummary {
  alerts: Alert[];
}

/** The stored AI analysis, all null until enrichment is run. */
export interface IncidentAiAnalysis {
  aiSummary: string | null;
  aiProbableRootCause: string | null;
  aiSuggestedActions: string[];
  aiModel: string | null;
  aiGeneratedAt: Date | null;
}

/** Everything the drill-down panel shows. */
export interface IncidentDetail extends IncidentSummary, IncidentAiAnalysis {
  alerts: Alert[];
  mergedChildren: MergedChildDetail[];
}

/** Headline numbers for the console. */
export interface CorrelationStats {
  totalAlerts: number;
  totalIncidents: number;
  /** Fraction of alerts removed from the queue, e.g. 0.62 for 50 -> 19. */
  reductionRate: number;
  bySeverity: Record<Severity, number>;
  openIncidents: number;
  mergedIncidents: number;
  correlationWindowSeconds: number;
  activeRules: string[];
  /** Whether POST /incidents/:id/enrich can serve requests. */
  aiEnrichmentEnabled: boolean;
}

/** One step of the audit trail. */
export interface EvidenceEntry {
  id: string;
  alertId: string;
  incidentId: string;
  rule: string;
  action: string;
  reason: string;
  details: Prisma.JsonValue;
  createdAt: Date;
}

/** Roll-up needs children and their alerts; detail needs the alerts too. */
const WITH_CHILDREN = {
  mergedChildren: { include: { alerts: { orderBy: { timestamp: 'asc' } } } },
} satisfies Prisma.IncidentInclude;

/**
 * The read model.
 *
 * Only **root** incidents are listed. A symptom folded into its root cause
 * still exists and keeps its own alerts, but showing it alongside its cause
 * would reinstate the duplication the merge removed -- an operator would see
 * "payment-api timing out" and "fraud-check out of memory" as two pages again.
 */
@Injectable()
export class IncidentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly correlation: CorrelationService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Lists root incidents.
   *
   * @param query Filters, sorting and paging.
   * @returns Matching incidents with merged children rolled up.
   */
  async list(query: QueryIncidentsDto): Promise<{ total: number; incidents: IncidentSummary[] }> {
    const where = this.buildWhere(query);

    const [total, incidents] = await this.prisma.$transaction([
      this.prisma.incident.count({ where }),
      this.prisma.incident.findMany({
        where,
        include: WITH_CHILDREN,
        orderBy: this.buildOrderBy(query),
        take: query.limit,
        skip: query.offset,
      }),
    ]);

    return { total, incidents: incidents.map((incident) => this.toSummary(incident)) };
  }

  /**
   * Loads one incident with its alerts and merged children.
   *
   * @param id Incident id.
   * @throws {NotFoundException} When no such incident exists.
   */
  async findOne(id: string): Promise<IncidentDetail> {
    const incident = await this.prisma.incident.findUnique({
      where: { id },
      include: { alerts: { orderBy: { timestamp: 'asc' } }, ...WITH_CHILDREN },
    });

    if (!incident) throw new NotFoundException(`Incident ${id} not found.`);

    return {
      ...this.toSummary(incident),
      aiSummary: incident.aiSummary,
      aiProbableRootCause: incident.aiProbableRootCause,
      aiSuggestedActions: incident.aiSuggestedActions,
      aiModel: incident.aiModel,
      aiGeneratedAt: incident.aiGeneratedAt,
      alerts: incident.alerts,
      mergedChildren: incident.mergedChildren.map((child) => ({
        ...this.toSummary({ ...child, mergedChildren: [] }),
        alerts: child.alerts,
      })),
    };
  }

  /**
   * Returns the decision trail for an incident and everything merged into it.
   *
   * @param id Incident id.
   * @returns Decisions in chronological order.
   */
  async evidence(id: string): Promise<EvidenceEntry[]> {
    const incident = await this.prisma.incident.findUnique({
      where: { id },
      select: { id: true, mergedChildren: { select: { id: true } } },
    });

    if (!incident) throw new NotFoundException(`Incident ${id} not found.`);

    // A merged child's decisions explain why it exists at all, so the panel
    // would be missing half the story without them.
    const incidentIds = [incident.id, ...incident.mergedChildren.map((child) => child.id)];

    return this.prisma.correlationDecision.findMany({
      where: { incidentId: { in: incidentIds } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Computes the headline reduction.
   *
   * @returns Alert and incident counts plus the reduction rate.
   */
  async stats(): Promise<CorrelationStats> {
    // Counted per severity rather than grouped: there are exactly three values,
    // and each count is a plain index scan.
    const [totalAlerts, roots, open, merged, info, warning, critical] =
      await this.prisma.$transaction([
        this.prisma.alert.count(),
        this.prisma.incident.count({ where: { mergedIntoId: null } }),
        this.prisma.incident.count({ where: { mergedIntoId: null, status: 'OPEN' } }),
        this.prisma.incident.count({ where: { mergedIntoId: { not: null } } }),
        this.prisma.incident.count({ where: { mergedIntoId: null, severity: Severity.INFO } }),
        this.prisma.incident.count({ where: { mergedIntoId: null, severity: Severity.WARNING } }),
        this.prisma.incident.count({ where: { mergedIntoId: null, severity: Severity.CRITICAL } }),
      ]);

    const bySeverity: Record<Severity, number> = {
      [Severity.INFO]: info,
      [Severity.WARNING]: warning,
      [Severity.CRITICAL]: critical,
    };

    return {
      totalAlerts,
      totalIncidents: roots,
      // Guarded so an empty database reports 0 rather than NaN.
      reductionRate:
        totalAlerts === 0 ? 0 : Number(((totalAlerts - roots) / totalAlerts).toFixed(4)),
      bySeverity,
      openIncidents: open,
      mergedIncidents: merged,
      correlationWindowSeconds: this.correlation.windowSeconds,
      activeRules: this.correlation.ruleNames,
      // Read from configuration rather than from EnrichmentService: the
      // enrichment module already depends on this one, and asking it back
      // would close the cycle.
      aiEnrichmentEnabled: Boolean(
        this.config.get<boolean>('enrichment.enabled') &&
        this.config.get<string>('enrichment.apiKey'),
      ),
    };
  }

  /**
   * Clears every alert, incident and decision.
   *
   * Exists so a reviewer can replay the demo from a clean slate without
   * restarting the database container.
   */
  async reset(): Promise<{ deleted: { alerts: number; incidents: number; decisions: number } }> {
    const [decisions, alerts, incidents] = await this.prisma.$transaction([
      this.prisma.correlationDecision.deleteMany(),
      this.prisma.alert.deleteMany(),
      this.prisma.incident.deleteMany(),
    ]);

    return {
      deleted: {
        alerts: alerts.count,
        incidents: incidents.count,
        decisions: decisions.count,
      },
    };
  }

  /** Folds an incident and its merged children into one list-view row. */
  private toSummary(
    incident: Prisma.IncidentGetPayload<{ include: typeof WITH_CHILDREN }>,
  ): IncidentSummary {
    const children = incident.mergedChildren;

    // Counters are read from the denormalised columns rather than by counting
    // alert rows, which is what keeps the list query off the alert table.
    const rolledUpAlerts =
      incident.alertCount + children.reduce((sum, child) => sum + child.alertCount, 0);

    const hosts = new Set(incident.hosts);
    const impactedServices = new Set<string>();
    let severity = incident.severity;

    for (const child of children) {
      child.hosts.forEach((host) => hosts.add(host));
      if (child.service !== incident.service) impactedServices.add(child.service);
      // A symptom can be more severe than its cause; the root must show the
      // worst of everything it now represents.
      if (SEVERITY_RANK[child.severity] > SEVERITY_RANK[severity]) severity = child.severity;
    }

    return {
      id: incident.id,
      title: incident.title,
      service: incident.service,
      status: incident.status,
      severity,
      firstSeen: incident.firstSeen,
      lastSeen: incident.lastSeen,
      fingerprint: incident.fingerprint,
      triggeredByRule: incident.triggeredByRule,
      correlationReason: incident.correlationReason,
      alertCount: rolledUpAlerts,
      directAlertCount: incident.alertCount,
      hosts: [...hosts].sort(),
      impactedServices: [...impactedServices].sort(),
      mergedIncidentCount: children.length,
      isRootCause: children.length > 0,
    };
  }

  /** Translates the query DTO into a Prisma filter. */
  private buildWhere(query: QueryIncidentsDto): Prisma.IncidentWhereInput {
    const where: Prisma.IncidentWhereInput = { mergedIntoId: null };

    if (query.severity?.length) where.severity = { in: query.severity };
    if (query.status) where.status = query.status;
    if (query.service) where.service = query.service;
    if (query.host) where.hosts = { has: query.host };

    if (query.q) {
      where.OR = [
        { title: { contains: query.q, mode: 'insensitive' } },
        { service: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    // An incident overlaps [from, to] when it started before the range ended
    // and was still active after the range began. Comparing only firstSeen
    // would drop a long-running incident that began before the window.
    if (query.from) where.lastSeen = { gte: new Date(query.from) };
    if (query.to) where.firstSeen = { lte: new Date(query.to) };

    return where;
  }

  private buildOrderBy(query: QueryIncidentsDto): Prisma.IncidentOrderByWithRelationInput[] {
    const direction = query.sortDir === SortDirection.Asc ? 'asc' : 'desc';

    // Severity sorts by the enum's declared order (INFO < WARNING < CRITICAL),
    // which is what Postgres does for an enum column.
    const primary: Prisma.IncidentOrderByWithRelationInput =
      query.sortBy === IncidentSortField.AlertCount
        ? { alertCount: direction }
        : query.sortBy === IncidentSortField.Severity
          ? { severity: direction }
          : query.sortBy === IncidentSortField.FirstSeen
            ? { firstSeen: direction }
            : { lastSeen: direction };

    // A stable tiebreaker keeps paging from repeating or skipping rows.
    return [primary, { id: 'asc' }];
  }
}
