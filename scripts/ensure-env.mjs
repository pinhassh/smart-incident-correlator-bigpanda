import { copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates `.env` from `.env.example` when it is missing.
 *
 * `.env` is gitignored, so a fresh clone has none and the app refuses to boot —
 * correctly, since `DATABASE_URL` has no safe default. Rather than make that a
 * step someone can forget, this runs automatically before `dev` and `setup`.
 *
 * The example file is the right source: its values match `docker-compose.yml`
 * exactly, so the copy is immediately usable. Anything already present is left
 * untouched, so a customised `.env` is never overwritten.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, '.env');
const template = join(root, '.env.example');

if (existsSync(target)) {
  process.exit(0);
}

if (!existsSync(template)) {
  process.stderr.write('.env.example is missing; cannot create .env\n');
  process.exit(1);
}

copyFileSync(template, target);
process.stdout.write('Created .env from .env.example (defaults match docker-compose.yml)\n');
