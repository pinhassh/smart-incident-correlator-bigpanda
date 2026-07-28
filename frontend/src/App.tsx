/**
 * Application shell.
 *
 * The incident console (stats bar, filter rail, incident table, detail panel)
 * is built on top of this shell once the read API exists.
 */
export default function App() {
  return (
    <main className="app-shell">
      <h1>Incident Console</h1>
      <p className="subtitle">Alert Noise Reducer — scaffold ready, awaiting the incident API.</p>
    </main>
  );
}
