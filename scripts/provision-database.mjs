#!/usr/bin/env node
/**
 * Bring a brand-new Supabase project up to a working database, in one command:
 * extensions, the `salary_app` role, every migration, and a verification pass
 * that fails loudly if any of it did not take.
 *
 * This is steps 2 and 3 of docs/setup/infrastructure.md, which were a
 * copy-paste into the Supabase SQL editor followed by `pnpm db:migrate`. Doing
 * it by hand is fine once; it is not fine three times (dev, staging, prod), and
 * it is the step where a missed `create extension` turns into
 * `type "citext" does not exist` halfway through a migration.
 *
 *   node scripts/provision-database.mjs --owner "postgresql://postgres.<REF>:<PW>@<HOST>:5432/postgres"
 *
 * Options:
 *   --app-password <pw>   Use this for `salary_app` instead of generating one.
 *   --reset-password      Change the password of an existing `salary_app` role.
 *                         Off by default: it would break any Hyperdrive config
 *                         already holding the old one.
 *   --seed                Run drizzle/seed.ts afterwards (never on production).
 *   --write-dev-vars      Put the app connection string into .dev.vars, so
 *                         `pnpm dev` and the tests pick it up. Git-ignored.
 *   --quiet-secret        Do not print the connection string. Use this when
 *                         something other than a person is reading the output.
 *
 * The owner string is read from --owner, or from DATABASE_URL, or from .env.
 * It is never printed, and neither is the owner password.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';
import postgres from 'postgres';

const BOOTSTRAP_FILE = 'drizzle/bootstrap/01-salary-app-role.sql';
const PLACEHOLDER = 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
const DEV_VARS_KEY = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE';

/** Nine tables, nine policies, and the functions migrations 0001 and 0002 add. */
const EXPECTED_TABLES = 9;
const EXPECTED_FUNCTIONS = [
  'app_current_user_id',
  'auth_find_user_by_email',
  'auth_find_session',
  'auth_find_password_reset',
  'user_month_range',
  'user_local_date',
  'monthly_summary',
];

function parseArgs(argv) {
  const options = { flags: new Set(), values: {} };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;

    if (arg === '--owner' || arg === '--app-password') {
      options.values[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      options.flags.add(arg.slice(2));
    }
  }

  return options;
}

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

function step(message) {
  console.log(`\n→ ${message}`);
}

function ok(message) {
  console.log(`  ✓ ${message}`);
}

/** The owner string, from the flag, the environment, or .env -- in that order. */
function ownerUrl(options) {
  if (options.values.owner) return options.values.owner;
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;

  if (existsSync('.env')) {
    process.loadEnvFile('.env');
    if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  }

  fail(
    'No owner connection string. Pass --owner "postgresql://postgres.<REF>:<PW>@<HOST>:5432/postgres", ' +
      'or set DATABASE_URL.\n  Supabase -> Project Settings -> Database -> Connection pooling, Session mode.',
  );
}

/**
 * Pulls the project ref, host and port out of the owner string so the
 * `salary_app` string can be built from the same pieces rather than asked for
 * again. Supabase's pooler wants `<role>.<ref>` as the username.
 */
function describeOwner(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail('The owner connection string is not a URL.');
  }

  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    fail(`The owner connection string should start with postgresql://, not ${parsed.protocol}//`);
  }

  for (const marker of ['PROJECT_REF', 'OWNER_PASSWORD', 'REPLACE_WITH', 'placeholder']) {
    if (url.includes(marker)) {
      fail(`The owner connection string still contains the placeholder "${marker}".`);
    }
  }

  const [role, ref] = decodeURIComponent(parsed.username).split('.');

  if (role !== 'postgres') {
    fail(
      `This must be the owner connection, whose user is "postgres", not "${role}". ` +
        'Migrations create roles, policies and functions.',
    );
  }

  if (!parsed.hostname.includes('pooler.supabase.com')) {
    console.log(
      `  ! Host is ${parsed.hostname}, not a Supabase session-mode pooler. On the free plan the\n` +
        '    direct host is IPv6-only and Hyperdrive cannot reach it (PLAN 0.2).',
    );
  }

  if (parsed.hostname.includes('pooler.supabase.com') && parsed.port !== '5432') {
    fail(
      `Port ${parsed.port} is the transaction-mode pooler. The API needs session mode on 5432: ` +
        'it relies on SET LOCAL inside a transaction.',
    );
  }

  return { ref, host: parsed.hostname, port: parsed.port || '5432' };
}

/**
 * base64url, so the password can be dropped into `create role ... password
 * '...'` and into a URL without escaping either. 24 bytes is 192 bits.
 */
function generatePassword() {
  return randomBytes(24).toString('base64url');
}

function connect(url) {
  return postgres(url, {
    max: 1,
    fetch_types: false,
    prepare: false,
    connect_timeout: 30,
    idle_timeout: 10,
    onnotice: () => {},
  });
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });

  if (result.status !== 0) {
    fail(`\`${command} ${args.join(' ')}\` failed with exit code ${result.status ?? 'null'}.`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const owner = ownerUrl(options);
  const { ref, host, port } = describeOwner(owner);

  const appPassword = options.values['app-password'] ?? generatePassword();

  // The password goes into SQL as a literal, because CREATE ROLE takes no
  // parameters. Refusing anything outside this set is what keeps that from
  // being an injection: no quote or backslash can reach the statement.
  if (!/^[A-Za-z0-9_-]{16,}$/.test(appPassword)) {
    fail(
      'The salary_app password must be at least 16 characters of A-Z, a-z, 0-9, - and _ only. ' +
        'It is written into a CREATE ROLE statement, which takes no parameters.',
    );
  }

  console.log(`\nProvisioning Supabase project ${ref} at ${host}:${port}`);

  const sql = connect(owner);

  try {
    // -----------------------------------------------------------------
    step('Checking the owner can do what the bootstrap needs');
    // -----------------------------------------------------------------
    const [attrs] = await sql`
      select current_database() as database,
             current_setting('server_version') as version,
             rolsuper as is_superuser,
             rolcreaterole as can_create_roles,
             rolbypassrls as bypasses_rls
        from pg_roles where rolname = current_user
    `;

    if (!attrs?.can_create_roles) {
      fail('This role cannot create roles, so it cannot create salary_app.');
    }

    ok(`PostgreSQL ${attrs.version} on "${attrs.database}"`);
    ok(
      `owner: creates roles, ${attrs.is_superuser ? 'IS' : 'is not'} a superuser, ` +
        `${attrs.bypasses_rls ? 'bypasses' : 'does not bypass'} RLS`,
    );

    if (attrs.bypasses_rls) {
      // True on Supabase, and the reason the Worker must not use this role.
      ok('(expected on Supabase -- which is why the Worker connects as salary_app)');
    }

    // -----------------------------------------------------------------
    step('Extensions and the salary_app role');
    // -----------------------------------------------------------------
    const [existing] = await sql`select 1 as found from pg_roles where rolname = 'salary_app'`;

    if (existing && !options.flags.has('reset-password')) {
      if (!options.values['app-password']) {
        fail(
          'salary_app already exists and no --app-password was given, so the string printed at ' +
            'the end would not work.\n  Pass --app-password <the existing one>, or ' +
            '--reset-password to set a new one (which breaks any Hyperdrive config holding the old).',
        );
      }
      ok('salary_app already exists; keeping its password');
    }

    if (!existsSync(BOOTSTRAP_FILE)) fail(`${BOOTSTRAP_FILE} is missing.`);

    const bootstrap = readFileSync(BOOTSTRAP_FILE, 'utf8');
    if (!bootstrap.includes(PLACEHOLDER)) {
      fail(`${BOOTSTRAP_FILE} no longer contains ${PLACEHOLDER}; this script cannot fill it in.`);
    }

    await sql.unsafe(bootstrap.replaceAll(PLACEHOLDER, appPassword));
    ok('bootstrap applied: citext, pgcrypto, pg_trgm, role, grants, default privileges');

    if (existing && options.flags.has('reset-password')) {
      // The bootstrap only creates the role when it is absent, so an existing
      // one keeps its old password unless it is changed here.
      await sql.unsafe(`alter role salary_app with password '${appPassword}'`);
      ok('salary_app password reset');
    }

    const [role] = await sql`
      select rolcanlogin as can_login, rolsuper as is_superuser,
             rolbypassrls as bypasses_rls, rolcreaterole as can_create_roles
        from pg_roles where rolname = 'salary_app'
    `;

    if (!role?.can_login) fail('salary_app cannot log in.');
    if (role.is_superuser || role.bypasses_rls || role.can_create_roles) {
      fail(
        'salary_app came out with more rights than it should have ' +
          `(superuser=${role.is_superuser}, bypassrls=${role.bypasses_rls}, ` +
          `createrole=${role.can_create_roles}). Row-level security would not apply to it.`,
      );
    }
    ok('salary_app: can log in, not a superuser, does not bypass RLS, cannot create roles');
  } finally {
    await sql.end({ timeout: 5 });
  }

  // -------------------------------------------------------------------
  step('Applying migrations as the owner');
  // -------------------------------------------------------------------
  run('npx', ['drizzle-kit', 'migrate'], { DATABASE_URL: owner });

  // -------------------------------------------------------------------
  step('Verifying the schema');
  // -------------------------------------------------------------------
  const check = connect(owner);
  let appUrl;

  try {
    const [counts] = await check`
      select
        (select count(*) from pg_tables where schemaname = 'public') as tables,
        (select count(*) from pg_tables where schemaname = 'public' and rowsecurity) as rls_enabled,
        (select count(*) from pg_policies where schemaname = 'public') as policies,
        (select count(*) from pg_indexes where schemaname = 'public') as indexes,
        (select count(*) from drizzle.__drizzle_migrations) as migrations
    `;

    const functions = await check`
      select proname from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and proname = any(${EXPECTED_FUNCTIONS})
    `;

    const missing = EXPECTED_FUNCTIONS.filter(
      (name) => !functions.some((row) => row.proname === name),
    );

    const problems = [];
    if (Number(counts.tables) !== EXPECTED_TABLES) {
      problems.push(`${counts.tables} tables, expected ${EXPECTED_TABLES}`);
    }
    if (Number(counts.rls_enabled) !== Number(counts.tables)) {
      problems.push(`row-level security on ${counts.rls_enabled} of ${counts.tables} tables`);
    }
    if (Number(counts.policies) !== Number(counts.tables)) {
      problems.push(`${counts.policies} policies, expected one per table`);
    }
    if (missing.length > 0) problems.push(`missing functions: ${missing.join(', ')}`);

    if (problems.length > 0) fail(`The schema is not complete:\n  - ${problems.join('\n  - ')}`);

    ok(
      `${counts.tables} tables, all with RLS, ${counts.policies} policies, ` +
        `${functions.length} functions, ${counts.indexes} indexes, ` +
        `${counts.migrations} migrations applied`,
    );

    // ---------------------------------------------------------------
    step('Checking the Worker can connect as salary_app');
    // ---------------------------------------------------------------
    appUrl =
      `postgresql://salary_app.${ref}:${encodeURIComponent(appPassword)}@${host}:${port}` +
      '/postgres';

    const asApp = connect(appUrl);
    try {
      const [who] = await asApp`
        select current_user as user,
               (select rolbypassrls from pg_roles where rolname = current_user) as bypasses_rls
      `;

      if (who?.user !== 'salary_app') fail(`Connected as "${who?.user}", not salary_app.`);
      if (who.bypasses_rls) fail('salary_app bypasses RLS. Every policy would be skipped.');

      // The policies fail closed when `app.user_id` is unset, so this must be
      // zero rows even on a seeded database. It is the cheapest proof that RLS
      // is really on: a non-zero answer means the Worker would see everything.
      const [visible] = await asApp`select count(*)::int as rows from users`;
      if (visible.rows !== 0) {
        fail(
          `salary_app can see ${visible.rows} users without app.user_id set. ` +
            'Row-level security is not protecting this database.',
        );
      }

      ok('connects as salary_app, does not bypass RLS, sees no rows without app.user_id');
    } finally {
      await asApp.end({ timeout: 5 });
    }
  } finally {
    await check.end({ timeout: 5 });
  }

  // -------------------------------------------------------------------
  if (options.flags.has('seed')) {
    step('Seeding the demo month');
    run('npx', ['tsx', 'drizzle/seed.ts'], { DATABASE_URL: owner });
  }

  // -------------------------------------------------------------------
  if (options.flags.has('write-dev-vars')) {
    step('Writing .dev.vars');
    writeDevVars(appUrl);
    ok(`.dev.vars updated (git-ignored). ${DEV_VARS_KEY} now points at ${host}`);
  }

  // -------------------------------------------------------------------
  console.log('\nDone. What is left is outside this database:\n');
  console.log('  1. Create the Hyperdrive config, which is what the Worker actually reads:\n');

  if (options.flags.has('quiet-secret')) {
    console.log(
      '       wrangler hyperdrive create salary-tracking-dev --connection-string="<salary_app string>"\n',
    );
    console.log('     Re-run without --quiet-secret to see the string.\n');
  } else {
    console.log(`       wrangler hyperdrive create salary-tracking-dev \\\n`);
    console.log(`         --connection-string="${appUrl}"\n`);
    console.log('     That string is a credential. It is not in the repo and should stay out of');
    console.log('     it: Hyperdrive is the only place it belongs.\n');
  }

  console.log('  2. Put the id it prints into wrangler.toml, in place of the 000…0 placeholder.');
  console.log('  3. Set the Worker secrets (docs/setup/infrastructure.md, step 5).');

  if (!options.flags.has('seed')) {
    console.log('\n  To add the demo month, re-run with --seed.');
  }
}

/** Replaces the Hyperdrive line in .dev.vars, keeping every other line. */
function writeDevVars(appUrl) {
  const line = `${DEV_VARS_KEY}="${appUrl}"`;
  const existing = existsSync('.dev.vars') ? readFileSync('.dev.vars', 'utf8') : '';

  if (existing.includes(`${DEV_VARS_KEY}=`)) {
    writeFileSync(
      '.dev.vars',
      existing.replace(new RegExp(`^${DEV_VARS_KEY}=.*$`, 'm'), line),
      'utf8',
    );
    return;
  }

  const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  writeFileSync('.dev.vars', `${existing}${separator}${line}\n`, 'utf8');
}

await main();
