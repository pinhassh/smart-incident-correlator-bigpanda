import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Replays `sample_alerts.json` against a running collector over HTTP.
 *
 * The dataset is a recording of a real event stream, and this script is what
 * turns it back into one. It exists to demonstrate the properties a file read
 * cannot: alerts arriving over the wire, out of order, and more than once.
 *
 * ```
 * npm run simulate                        # replay in order, 20x speed
 * npm run simulate -- --speed 200         # faster
 * npm run simulate -- --shuffle           # deliver out of order
 * npm run simulate -- --duplicate 0.2     # redeliver 20% of alerts
 * npm run simulate -- --chunk 10          # batch through /alerts/bulk
 * ```
 *
 * Re-running it never changes the totals, because ingest is keyed by the
 * source's own alert id.
 */

interface SampleAlert {
  id: string;
  timestamp: string;
  host: string;
  service: string;
  severity: string;
  message: string;
  tags?: string[];
}

interface Options {
  baseUrl: string;
  token: string;
  speed: number;
  chunk: number;
  shuffle: boolean;
  duplicateRate: number;
  file: string;
}

function parseOptions(argv: string[]): Options {
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index === -1 ? undefined : argv[index + 1];
  };

  return {
    baseUrl: flag('url') ?? `http://localhost:${process.env.PORT ?? 3000}/api/v1`,
    token: flag('token') ?? process.env.INGEST_TOKEN ?? 'local-dev-token',
    // Wall-clock compression: the sample spans ~100 minutes of event time.
    speed: Number(flag('speed') ?? 20),
    chunk: Number(flag('chunk') ?? 1),
    shuffle: argv.includes('--shuffle'),
    duplicateRate: Number(flag('duplicate') ?? 0),
    file: flag('file') ?? join(__dirname, '..', '..', 'data', 'sample_alerts.json'),
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * Reorders alerts within a small neighbourhood.
 *
 * Models what really happens on a network -- events arrive slightly out of
 * order, not fully scrambled -- and proves the engine tolerates it, since the
 * correlation window is measured against each alert's own timestamp.
 */
function jitterOrder<T>(items: T[], windowSize = 5): T[] {
  const result = [...items];
  for (let i = 0; i < result.length - 1; i += 1) {
    const swapWith = Math.min(result.length - 1, i + Math.floor(Math.random() * windowSize));
    [result[i], result[swapWith]] = [result[swapWith], result[i]];
  }
  return result;
}

async function post(options: Options, path: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${options.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`POST ${path} -> ${response.status} ${await response.text()}`);
  }

  return response.json();
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const alerts = JSON.parse(await readFile(options.file, 'utf8')) as SampleAlert[];

  const ordered = options.shuffle ? jitterOrder(alerts) : alerts;

  // Redelivery: the same event sent twice must not be counted twice.
  const stream: SampleAlert[] = [];
  for (const alert of ordered) {
    stream.push(alert);
    if (options.duplicateRate > 0 && Math.random() < options.duplicateRate) {
      stream.push(alert);
    }
  }

  process.stdout.write(
    `Replaying ${stream.length} deliveries (${alerts.length} distinct alerts) ` +
      `to ${options.baseUrl} at ${options.speed}x, chunk ${options.chunk}\n`,
  );

  let sent = 0;
  let previous: number | null = null;

  for (let i = 0; i < stream.length; i += options.chunk) {
    const batch = stream.slice(i, i + options.chunk);

    // Preserve the shape of the original stream: pause by the real gap between
    // events, divided by the speed factor.
    const eventTime = new Date(batch[0].timestamp).getTime();
    if (previous !== null) await sleep(((eventTime - previous) / options.speed) * 1);
    previous = eventTime;

    if (options.chunk === 1) {
      await post(options, '/alerts', batch[0]);
    } else {
      await post(options, '/alerts/bulk', { alerts: batch });
    }

    sent += batch.length;
    process.stdout.write(`\r  delivered ${sent}/${stream.length}`);
  }

  const stats = (await (await fetch(`${options.baseUrl}/stats`)).json()) as {
    totalAlerts: number;
    totalIncidents: number;
    reductionRate: number;
  };

  process.stdout.write(
    `\n\n  ${stats.totalAlerts} alerts -> ${stats.totalIncidents} incidents ` +
      `(${(stats.reductionRate * 100).toFixed(0)}% noise reduction)\n\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `\nSimulation failed: ${error instanceof Error ? error.message : String(error)}\n` +
      'Is the API running? Start it with "npm run dev".\n',
  );
  process.exit(1);
});
