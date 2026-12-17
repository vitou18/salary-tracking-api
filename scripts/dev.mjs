/**
 * `pnpm dev`.
 *
 * Wrangler emulates the Hyperdrive binding locally from
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, and it reads that
 * from the real process environment -- `.dev.vars` is not consulted for it,
 * because the value is used while the config is resolved, before the Worker's
 * own vars exist.
 *
 * Rather than make everyone export it by hand (and differently on Windows,
 * macOS and Linux), this lifts it out of `.dev.vars` and starts Wrangler with
 * it set. Everything else in `.dev.vars` is handled by Wrangler as usual.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import process from 'node:process';

const HYPERDRIVE_KEY = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE';

/** Minimal dotenv reader: `KEY=value`, optional quotes, `#` comments. */
function readDevVars(path) {
  if (!existsSync(path)) return {};

  const vars = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq < 1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

const devVars = readDevVars('.dev.vars');
const connectionString = process.env[HYPERDRIVE_KEY] ?? devVars[HYPERDRIVE_KEY];

if (!connectionString) {
  console.error(
    [
      `Missing ${HYPERDRIVE_KEY}.`,
      '',
      'Copy .dev.vars.example to .dev.vars and set it to the Postgres database',
      'you want local requests to hit -- the dev Supabase project works, and so',
      'does a Postgres on your own machine.',
    ].join('\n'),
  );
  process.exit(1);
}

const child = spawn(
  process.execPath,
  ['node_modules/wrangler/bin/wrangler.js', 'dev', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: { ...process.env, [HYPERDRIVE_KEY]: connectionString },
  },
);

child.on('exit', (code, signal) => {
  process.exit(signal ? 1 : (code ?? 0));
});
