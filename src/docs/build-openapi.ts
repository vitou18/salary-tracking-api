/**
 * `pnpm docs:openapi` -- writes the docs pack described in PLAN section 8:
 *
 *   docs/site/openapi.json   the spec, generated from the Zod schemas
 *   docs/site/index.html     Swagger UI, to try each call
 *   docs/site/redoc.html     Redoc, for a printable page
 *   docs/site/assets/        the two libraries, copied from node_modules
 *
 * `docs/site` is what gets published to Cloudflare Pages. It is generated, so
 * it is git-ignored -- the spec is never hand-edited and cannot drift.
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument, API_VERSION } from './openapi';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const siteDir = join(repoRoot, 'docs', 'site');
const assetsDir = join(siteDir, 'assets');

const serverUrl = process.env.DOCS_SERVER_URL ?? 'https://salary-tracking.api.vitou.site/api/v1';

const document = buildOpenApiDocument(serverUrl);

mkdirSync(assetsDir, { recursive: true });
writeFileSync(join(siteDir, 'openapi.json'), `${JSON.stringify(document, null, 2)}\n`, 'utf8');

// Swagger UI and Redoc ship as static bundles; copying them keeps the docs site
// self-contained, with no CDN to go down or to leak who is reading the docs.
for (const file of [
  'swagger-ui-bundle.js',
  'swagger-ui-standalone-preset.js',
  'swagger-ui.css',
  'favicon-32x32.png',
]) {
  cpSync(join(repoRoot, 'node_modules', 'swagger-ui-dist', file), join(assetsDir, file));
}
cpSync(
  join(repoRoot, 'node_modules', 'redoc', 'bundles', 'redoc.standalone.js'),
  join(assetsDir, 'redoc.standalone.js'),
);

writeFileSync(join(siteDir, 'index.html'), swaggerPage(), 'utf8');
writeFileSync(join(siteDir, 'redoc.html'), redocPage(), 'utf8');

const pathCount = Object.keys(document.paths ?? {}).length;
console.log(`openapi ${API_VERSION}: ${pathCount} path(s) -> docs/site`);

function swaggerPage(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Salary Tracking API ${API_VERSION}</title>
    <link rel="icon" href="assets/favicon-32x32.png" sizes="32x32" />
    <link rel="stylesheet" href="assets/swagger-ui.css" />
    <style>
      body { margin: 0; background: #fafafa; }
      .topbar { display: none; }
    </style>
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="assets/swagger-ui-bundle.js"></script>
    <script src="assets/swagger-ui-standalone-preset.js"></script>
    <script>
      window.ui = SwaggerUIBundle({
        url: 'openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        docExpansion: 'list',
        defaultModelsExpandDepth: 1,
        tryItOutEnabled: true,
        // The session is a cookie, so "Try it out" has to send credentials.
        requestInterceptor: (request) => {
          request.credentials = 'include';
          if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) {
            request.headers['X-Requested-With'] = 'salary-tracking';
          }
          return request;
        },
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: 'BaseLayout',
      });
    </script>
  </body>
</html>
`;
}

function redocPage(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Salary Tracking API ${API_VERSION} - reference</title>
    <link rel="icon" href="assets/favicon-32x32.png" sizes="32x32" />
    <style>
      body { margin: 0; }
      @media print { .menu-content { display: none; } }
    </style>
  </head>
  <body>
    <redoc spec-url="openapi.json" hide-download-button></redoc>
    <script src="assets/redoc.standalone.js"></script>
  </body>
</html>
`;
}
