import type { Response } from 'express';

/**
 * The success envelope from PLAN section 7:
 *   { "data": ... }
 *   { "data": [...], "meta": { "page": 1, "pageSize": 20, "total": 46 } }
 *
 * `meta` appears on lists only.
 */

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
}

export interface Envelope<T> {
  data: T;
  meta?: PageMeta;
}

export function sendData<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ data } satisfies Envelope<T>);
}

export function sendList<T>(res: Response, data: T[], meta: PageMeta, status = 200): void {
  res.status(status).json({ data, meta } satisfies Envelope<T[]>);
}

/** 204, for deletes. No envelope: there is no body at all. */
export function sendNoContent(res: Response): void {
  res.status(204).end();
}
