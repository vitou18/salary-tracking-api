import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../src/docs/openapi';
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from '../src/config/constants';

/**
 * The docs pack is part of "done" (PLAN section 8 and 11), so the spec gets
 * tests like anything else.
 *
 * This file exists because of a real defect. From M2 to M9 the spec declared
 * **no header parameters at all**, so Swagger UI rendered no field for
 * `x-requested-with` and every write tried from the docs site came back 403
 * CSRF_FAILED. The requirement was in the API description and in one module's
 * prose, which is not something a client can send. Nobody noticed because the
 * `.http` files all carry the header, and nothing checked the spec.
 *
 * Needs no database: the document is built from the Zod schemas in memory.
 */

const MUTATING = ['post', 'put', 'patch', 'delete'];
const SAFE = ['get', 'head', 'options'];

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: { enum?: unknown[] };
}

interface Operation {
  parameters?: Parameter[];
  security?: unknown[];
  responses: Record<string, unknown>;
}

const document = buildOpenApiDocument('https://salary-tracking.example/api/v1') as unknown as {
  paths: Record<string, Record<string, Operation>>;
};

/** Every operation in the document, as `[method, path, operation]`. */
const operations: [string, string, Operation][] = Object.entries(document.paths).flatMap(
  ([path, byMethod]) =>
    Object.entries(byMethod).map(
      ([method, operation]) => [method, path, operation] as [string, string, Operation],
    ),
);

const csrfParameterOf = (operation: Operation): Parameter | undefined =>
  (operation.parameters ?? []).find((parameter) => parameter.in === 'header');

describe('the generated OpenAPI document', () => {
  it('has operations to check', () => {
    // A guard on the guard: if the document ever comes back empty, every
    // assertion below would pass by vacuum.
    expect(operations.length).toBeGreaterThan(20);
    expect(operations.filter(([method]) => MUTATING.includes(method)).length).toBeGreaterThan(10);
  });

  it('declares the CSRF header on every operation that changes data', () => {
    const missing = operations
      .filter(([method]) => MUTATING.includes(method))
      .filter(([, , operation]) => csrfParameterOf(operation) === undefined)
      .map(([method, path]) => `${method.toUpperCase()} ${path}`);

    // Not prose: a declared parameter, so "Try it out" has a field to fill.
    expect(missing).toEqual([]);
  });

  it('declares it as required, with the one value the guard accepts', () => {
    for (const [method, path, operation] of operations) {
      if (!MUTATING.includes(method)) continue;

      const parameter = csrfParameterOf(operation);
      expect(parameter, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(parameter?.name, `${method.toUpperCase()} ${path}`).toBe(CSRF_HEADER_NAME);
      expect(parameter?.required, `${method.toUpperCase()} ${path}`).toBe(true);

      // A single-value enum, which is what makes Swagger UI preselect it. If
      // this became a free string the field would render empty and the first
      // thing anyone tried would 403 again.
      expect(parameter?.schema?.enum, `${method.toUpperCase()} ${path}`).toEqual([
        CSRF_HEADER_VALUE,
      ]);
    }
  });

  it('does not declare it on a safe method', () => {
    const wrong = operations
      .filter(([method]) => SAFE.includes(method))
      .filter(([, , operation]) => csrfParameterOf(operation) !== undefined)
      .map(([method, path]) => `${method.toUpperCase()} ${path}`);

    // `csrfGuard` lets GET, HEAD and OPTIONS through. A parameter the server
    // ignores is a lie the docs would be telling, and a required one would make
    // every reader think a plain GET needs a header.
    expect(wrong).toEqual([]);
  });

  it('documents the 403 on every operation that can raise it', () => {
    const missing = operations
      .filter(([method]) => MUTATING.includes(method))
      .filter(([, , operation]) => !('403' in operation.responses))
      .map(([method, path]) => `${method.toUpperCase()} ${path}`);

    expect(missing).toEqual([]);
  });
});
