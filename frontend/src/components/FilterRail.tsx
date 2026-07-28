import type { IncidentFilters, Severity } from '../types';
import { DEFAULT_FILTERS } from '../types';

interface Props {
  filters: IncidentFilters;
  onChange: (filters: IncidentFilters) => void;
  /** Service names present in the current result set. */
  services: string[];
  /** Host names present in the current result set. */
  hosts: string[];
  resultCount: number;
}

const SEVERITIES: Severity[] = ['CRITICAL', 'WARNING', 'INFO'];

/**
 * Filter controls.
 *
 * Every control maps to a query parameter and the filtering happens in SQL.
 * Narrowing in the browser would mean fetching rows only to throw them away,
 * and would quietly stop working past the page size.
 */
export default function FilterRail({ filters, onChange, services, hosts, resultCount }: Props) {
  const set = <K extends keyof IncidentFilters>(key: K, value: IncidentFilters[K]) =>
    onChange({ ...filters, [key]: value });

  const toggleSeverity = (severity: Severity) =>
    set(
      'severity',
      filters.severity.includes(severity)
        ? filters.severity.filter((entry) => entry !== severity)
        : [...filters.severity, severity],
    );

  const isFiltered =
    filters.severity.length > 0 ||
    Boolean(filters.status ?? filters.service ?? filters.host ?? filters.q);

  return (
    <aside className="filter-rail" aria-label="Filters">
      <div className="filter-group">
        <label className="filter-label" htmlFor="filter-search">
          Search
        </label>
        <input
          id="filter-search"
          type="search"
          className="filter-input"
          placeholder="Title or service"
          value={filters.q ?? ''}
          onChange={(event) => set('q', event.target.value || undefined)}
        />
      </div>

      <fieldset className="filter-group">
        <legend className="filter-label">Severity</legend>
        {SEVERITIES.map((severity) => (
          <label key={severity} className="filter-check">
            <input
              type="checkbox"
              checked={filters.severity.includes(severity)}
              onChange={() => toggleSeverity(severity)}
            />
            <span className={`tone-dot tone-${severity.toLowerCase()}`} aria-hidden="true" />
            {severity}
          </label>
        ))}
      </fieldset>

      <div className="filter-group">
        <label className="filter-label" htmlFor="filter-service">
          Service
        </label>
        <select
          id="filter-service"
          className="filter-input"
          value={filters.service ?? ''}
          onChange={(event) => set('service', event.target.value || undefined)}
        >
          <option value="">All services</option>
          {services.map((service) => (
            <option key={service} value={service}>
              {service}
            </option>
          ))}
        </select>
      </div>

      <div className="filter-group">
        <label className="filter-label" htmlFor="filter-host">
          Host
        </label>
        <select
          id="filter-host"
          className="filter-input"
          value={filters.host ?? ''}
          onChange={(event) => set('host', event.target.value || undefined)}
        >
          <option value="">All hosts</option>
          {hosts.map((host) => (
            <option key={host} value={host}>
              {host}
            </option>
          ))}
        </select>
      </div>

      <div className="filter-group">
        <label className="filter-label" htmlFor="filter-status">
          Status
        </label>
        <select
          id="filter-status"
          className="filter-input"
          value={filters.status ?? ''}
          onChange={(event) =>
            set('status', (event.target.value || undefined) as IncidentFilters['status'])
          }
        >
          <option value="">Any status</option>
          <option value="OPEN">Open</option>
          <option value="CLOSED">Closed</option>
        </select>
      </div>

      <div className="filter-group">
        <label className="filter-label" htmlFor="filter-sort">
          Sort by
        </label>
        <select
          id="filter-sort"
          className="filter-input"
          value={filters.sortBy}
          onChange={(event) => set('sortBy', event.target.value as IncidentFilters['sortBy'])}
        >
          <option value="lastSeen">Last seen</option>
          <option value="firstSeen">First seen</option>
          <option value="alertCount">Alert count</option>
          <option value="severity">Severity</option>
        </select>
        <button
          type="button"
          className="filter-toggle"
          onClick={() => set('sortDir', filters.sortDir === 'desc' ? 'asc' : 'desc')}
        >
          {filters.sortDir === 'desc' ? '↓ Descending' : '↑ Ascending'}
        </button>
      </div>

      <p className="filter-count">
        {resultCount} {resultCount === 1 ? 'incident' : 'incidents'}
      </p>

      {isFiltered && (
        <button type="button" className="filter-clear" onClick={() => onChange(DEFAULT_FILTERS)}>
          Clear filters
        </button>
      )}
    </aside>
  );
}
