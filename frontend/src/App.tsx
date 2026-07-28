import { useCallback, useEffect, useMemo, useState } from 'react';

import { fetchEvidence, fetchIncident, fetchIncidents, fetchStats } from './api';
import FilterRail from './components/FilterRail';
import IncidentDetailPanel from './components/IncidentDetailPanel';
import IncidentTable from './components/IncidentTable';
import StatsBar from './components/StatsBar';
import type {
  CorrelationStats,
  EvidenceEntry,
  IncidentDetail,
  IncidentFilters,
  IncidentSummary,
} from './types';
import { DEFAULT_FILTERS } from './types';

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unexpected error';

/**
 * The incident console.
 *
 * Holds the filter state and the selected incident; everything below is
 * presentational. The list and the detail load independently, so opening an
 * incident never blanks the list behind it.
 */
export default function App() {
  const [filters, setFilters] = useState<IncidentFilters>(DEFAULT_FILTERS);
  const [stats, setStats] = useState<CorrelationStats | null>(null);
  const [incidents, setIncidents] = useState<IncidentSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<IncidentDetail | null>(null);
  const [evidence, setEvidence] = useState<EvidenceEntry[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    setListLoading(true);
    Promise.all([fetchIncidents(filters), fetchStats()])
      .then(([list, nextStats]) => {
        if (cancelled) return;
        setIncidents(list.incidents);
        setStats(nextStats);
        setListError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setListError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });

    // A filter change while a request is in flight must not let the stale
    // response overwrite the newer one.
    return () => {
      cancelled = true;
    };
  }, [filters]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setEvidence([]);
      return;
    }

    let cancelled = false;

    setDetailLoading(true);
    Promise.all([fetchIncident(selectedId), fetchEvidence(selectedId)])
      .then(([nextDetail, nextEvidence]) => {
        if (cancelled) return;
        setDetail(nextDetail);
        setEvidence(nextEvidence);
        setDetailError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setDetailError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // Options come from the loaded rows, so the dropdowns only ever offer values
  // that exist in the data.
  const services = useMemo(
    () => [...new Set(incidents.map((incident) => incident.service))].sort(),
    [incidents],
  );
  const hosts = useMemo(
    () => [...new Set(incidents.flatMap((incident) => incident.hosts))].sort(),
    [incidents],
  );

  const closeDetail = useCallback(() => setSelectedId(null), []);

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Incident Console</h1>
        <p className="subtitle">
          Raw monitoring alerts, correlated into the incidents actually worth paging someone about.
        </p>
      </header>

      <StatsBar stats={stats} loading={listLoading} />

      <div className="console-body">
        <FilterRail
          filters={filters}
          onChange={setFilters}
          services={services}
          hosts={hosts}
          resultCount={incidents.length}
        />

        <main className="incident-list">
          <IncidentTable
            incidents={incidents}
            selectedId={selectedId}
            onSelect={setSelectedId}
            loading={listLoading}
            error={listError}
          />
        </main>

        {selectedId && (
          <IncidentDetailPanel
            incident={detail}
            evidence={evidence}
            loading={detailLoading}
            error={detailError}
            aiEnabled={stats?.aiEnrichmentEnabled ?? false}
            onClose={closeDetail}
          />
        )}
      </div>
    </div>
  );
}
