import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { commonErrorResponses, envelope, json } from '../../docs/openapi';
import { healthResponseSchema } from './health.schema';

export function healthPaths(registry: OpenAPIRegistry): void {
  const health = registry.register('Health', healthResponseSchema.openapi('Health'));

  registry.registerPath({
    method: 'get',
    path: '/health',
    tags: ['Health'],
    summary: 'Service and database status',
    description:
      'Returns 200 while the Worker can reach Postgres through Hyperdrive, and ' +
      '503 when it cannot, so an uptime check sees the failure rather than a ' +
      'cheerful 200. Outside `/api/v1` and outside the rate limit.',
    security: [],
    responses: {
      200: { description: 'Everything is up.', content: json(envelope(health)) },
      503: { description: 'The database is unreachable.', content: json(envelope(health)) },
      ...commonErrorResponses,
    },
  });
}
