/**
 * `pnpm docs:guide` -- the Word half of the PLAN section 8 docs pack.
 *
 * Joins the eight module guides into one document, in reading order, and hands
 * it to Pandoc:
 *
 *   docs/dist/salary-tracking-api-<version>.md     one combined Markdown file
 *   docs/dist/salary-tracking-api-<version>.docx   the same, as Word
 *
 * The guides stay the source of truth. Nothing is written by hand here and
 * nothing is duplicated, so the Word guide cannot drift from what the UI team
 * reads in the repository -- which is the whole reason it is generated rather
 * than exported once by somebody.
 *
 * Pandoc is a tool, not a dependency: it is never shipped and nothing imports
 * it. When it is missing the Markdown is still written and the exact command
 * is printed, so this is useful on a machine without it.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiDocs = join(repoRoot, 'docs', 'api');
const outDir = join(repoRoot, 'docs', 'dist');

/** Read from the spec builder, so one version number governs the whole pack. */
const API_VERSION = readVersion();

/**
 * Reading order, not alphabetical: an account exists before it has income,
 * income before categories to spend against, and the three read-only modules
 * last because each one explains figures the earlier ones produce.
 */
const MODULES = [
  'auth',
  'income',
  'categories',
  'expenses',
  'dashboard',
  'reports',
  'alerts',
  'profile',
];

const sections = MODULES.map((name) => {
  const source = readFileSync(join(apiDocs, `${name}.md`), 'utf8');
  const title = firstHeading(source, name);
  return { name, title, slug: slug(title), source };
});

/** `./income.md` -> `#income`, so a cross-reference still works on paper. */
const slugByFile = new Map(sections.map((s) => [`${s.name}.md`, s.slug]));

const body = sections.map((section) => demote(rewriteLinks(section.source))).join('\n\n');

const markdown = `${frontMatter()}\n${body}\n`;
verify(markdown);

mkdirSync(outDir, { recursive: true });

const markdownPath = join(outDir, `salary-tracking-api-${API_VERSION}.md`);
writeFileSync(markdownPath, markdown, 'utf8');
console.log(`guide: ${sections.length} module(s) -> ${rel(markdownPath)}`);

const docxPath = join(outDir, `salary-tracking-api-${API_VERSION}.docx`);
const pandocArgs = [
  rel(markdownPath),
  // The yaml_metadata_block extension is not on by default in the gfm
  // reader: without it the front matter renders as a horizontal rule followed
  // by the words 'title: ...', instead of becoming the document's title page.
  '--from=gfm+yaml_metadata_block',
  '--standalone',
  '--toc',
  '--toc-depth=2',
  '--number-sections',
  '--highlight-style=tango',
  `--output=${rel(docxPath)}`,
];

try {
  execFileSync('pandoc', pandocArgs, { cwd: repoRoot, stdio: 'pipe' });
  console.log(`guide: -> ${rel(docxPath)}`);
} catch (error) {
  if (isMissing(error)) {
    console.log('\nPandoc is not installed, so only the Markdown was written.');
    console.log('Install it (https://pandoc.org/installing.html), then run:\n');
    console.log(`  pandoc ${pandocArgs.join(' ')}\n`);
    console.log('Or just run `pnpm docs:guide` again once it is on PATH.');
    // Not a failure. The Markdown is the deliverable this script owns; the
    // .docx is a format conversion, and a machine without Pandoc should still
    // be able to build and review the pack.
    process.exit(0);
  }

  console.error('pandoc failed:');
  console.error(error instanceof Error ? error.message : String(error));
  if (error && typeof error === 'object' && 'stderr' in error) {
    process.stderr.write(String(error.stderr));
  }
  process.exit(1);
}

// ---------------------------------------------------------------------------

/**
 * The version lives in src/docs/openapi.ts next to the spec it stamps. Read by
 * pattern rather than imported: this script is plain Node and that module
 * pulls in the whole Zod schema graph to be loaded at all.
 */
function readVersion() {
  const source = readFileSync(join(repoRoot, 'src', 'docs', 'openapi.ts'), 'utf8');
  const match = /export const API_VERSION = '([^']+)'/.exec(source);
  if (!match) throw new Error('API_VERSION not found in src/docs/openapi.ts');
  return match[1];
}

function firstHeading(source, fallback) {
  const match = /^# (.+)$/m.exec(source);
  return match ? match[1].trim() : fallback;
}

/** The id Pandoc gives a heading, so our own links point at the right place. */
function slug(heading) {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Every heading drops one level, so each guide's `#` becomes a `##` under the
 * document's single title and the table of contents has one entry per module.
 *
 * Only at the start of a line and outside a fenced block -- a `#` inside a
 * JSON example or a shell comment is not a heading, and demoting it would
 * corrupt the sample the reader is meant to copy.
 */
function demote(source) {
  let fenced = false;

  return source
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return /^#{1,5} /.test(line) ? `#${line}` : line;
    })
    .join('\n');
}

/**
 * Relative links between guides become anchors in the combined document.
 *
 * `.http` files are a different matter: they are VS Code REST Client scripts
 * that only make sense beside a checkout, and in Word a link to one is a dead
 * end. The link is replaced by its text plus where the file actually lives, so
 * a reader on paper still knows what to go and find.
 */
function rewriteLinks(source) {
  return source
    .replace(/\[([^\]]+)\]\(\.\/([a-z-]+)\.md(#[^)]*)?\)/g, (whole, text, file, anchor) => {
      const target = anchor ?? `#${slugByFile.get(`${file}.md`) ?? ''}`;
      return target === '#' ? text : `[${text}](${target})`;
    })
    .replace(
      /\[([^\]]+)\]\(\.\/([a-z-]+)\.http\)/g,
      (whole, text, file) => `${text} (\`docs/api/${file}.http\` in the repository)`,
    );
}

function frontMatter() {
  const today = new Date().toISOString().slice(0, 10);

  return `---
title: Salary Tracking API
subtitle: Version ${API_VERSION} — guide for the UI team
date: ${today}
lang: en
---

# About this guide

This is the API reference for **Salary Tracking ${API_VERSION}**, assembled from
the eight module guides in \`docs/api/\` so it can be read away from a checkout.
Those files remain the source of truth; this document is generated from them by
\`pnpm docs:guide\` and is replaced, never edited.

Three things are worth knowing before the first call.

**Everything lives under \`/api/v1\`,** except \`GET /health\`, which sits at the
root so a monitor needs no version in the path.

**The session is one \`HttpOnly\` cookie.** No token is ever returned in a
response body, so there is nothing for the UI to store or attach. Send
credentials with every request, and send
\`X-Requested-With: salary-tracking\` on every request that changes data — without
it the answer is 403, whatever else is right. [Auth and accounts](#${sections[0].slug})
covers both, and its error-code table applies to every module.

**Money is a string, and it carries its currency.** \`"1500.00"\`, never
\`1500.0\`, because a float cannot hold riel honestly. USD and KHR are reported
side by side and never converted into one another — there is no exchange rate
anywhere in this API, by design.

For a version you can click through and call, the same spec is published as
Swagger UI and Redoc; \`pnpm docs:openapi\` builds it, and the deploy publishes
it. What changed between versions is in \`CHANGELOG.md\`.

`;
}

/**
 * Fails the build on the two ways joining eight files can go wrong silently.
 *
 * A cross-reference that pointed at another guide now points at an anchor, and
 * an anchor that matches no heading is a dead link nobody notices until it is
 * in somebody's inbox as a Word file. An unbalanced code fence is worse: from
 * that point on, the rest of the document renders as one grey block.
 *
 * Checked here rather than in a test because the test suite runs inside the
 * Workers runtime and this is a plain Node script -- and because a check that
 * runs on every build cannot be skipped.
 */
function verify(markdown) {
  const ids = new Set();
  const lines = markdown.split('\n');
  let fenced = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;

    const heading = /^#{1,6} (.+)$/.exec(line);
    if (heading) ids.add(slug(heading[1].replace(/`/g, '')));
  }

  if (fenced) {
    throw new Error('guide: a code fence is never closed; the rest would render as one block');
  }

  const targets = [...markdown.matchAll(/\]\((#[a-z0-9-]+)\)/g)].map((m) => m[1].slice(1));
  const missing = [...new Set(targets)].filter((target) => !ids.has(target));

  if (missing.length > 0) {
    throw new Error(`guide: ${missing.length} link(s) point at no heading: ${missing.join(', ')}`);
  }

  console.log(
    `guide: ${ids.size} heading(s), ${new Set(targets).size} cross-reference(s), all resolved`,
  );
}

function isMissing(error) {
  return Boolean(error) && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

function rel(path) {
  return path
    .slice(repoRoot.length + 1)
    .split('\\')
    .join('/');
}
