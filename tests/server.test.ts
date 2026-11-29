import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp as apiApp, type AppOptions } from '../App/backend/app';
import { testClient } from './test-client';

/**
 * Wrap the real API app with the reusable localhost test client.
 * @returns An HTTP client for the API configured with this fixture database and options.
 */
const createApp = (db: Database, options: AppOptions = {}) => testClient(apiApp(db, options));

import { createWebApp as webApp } from '../App/backend/web';

/**
 * Wrap the static-file-serving app with the same localhost test client.
 * @returns An HTTP client for API routes and files in the fixture static directory.
 */
const createWebApp = (db: Database, options: AppOptions & { staticRoot: string }) =>
  testClient(webApp(db, options));

import { pageRoute } from '../App/shared/routes';
import type { Database } from '../App/backend/db/types';

const database: Database = {
  /**
   * Provide an empty query result for server tests that need no fixture
   * records.
   */
  query: async () => [],
};
let root: string;
beforeAll(
  /* Create temporary frontend assets for direct-link and cache-behavior tests. */
  async () => {
    root = await mkdtemp(join(tmpdir(), 'whenkin-web-'));
    await mkdir(join(root, 'assets'));
    await writeFile(
      join(root, 'index.html'),
      '<!doctype html><link rel="manifest" href="/site.webmanifest"><div id="root">Whenkin</div>',
    );
    await writeFile(join(root, 'assets', 'app-hash.js'), 'console.log("Whenkin")');
  },
);
afterAll(
  /* Remove the temporary frontend asset fixture after the suite finishes. */
  async () => {
    await rm(root, { recursive: true });
  },
);

/** Group the Node server and browser routes checks. */
describe('Node server and browser routes', () => {
  /** Serves direct page links and refreshes, including an event UUID. */
  it('serves direct page links and refreshes, including an event UUID', async () => {
    const app = createWebApp(database, { staticRoot: root });
    for (const path of [
      '/',
      '/terms',
      '/privacy',
      '/how-it-works',
      '/terms/',
      '/privacy/',
      '/how-it-works/',
      '/e/855e5518-3b5a-49cb-b906-69bbd7bac603',
    ]) {
      const response = await app.request('http://localhost' + path);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('id="root"');
    }
    for (const path of ['/demo', '/e/not-an-id']) {
      expect((await app.request('http://localhost' + path)).status).toBe(404);
      expect(pageRoute(path).kind).toBe('not-found');
    }
  });
  /** Keeps assets, missing API endpoints, and HTML fallbacks separate. */
  it('keeps assets, missing API endpoints, and HTML fallbacks separate', async () => {
    const app = createWebApp(database, { staticRoot: root });
    const asset = await app.request('http://localhost/assets/app-hash.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('Cache-Control')).toContain('immutable');
    expect((await app.request('http://localhost/assets/missing.js')).status).toBe(404);
    const missing = await app.request('http://localhost/api/missing');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Content-Type')).toContain('application/json');
    expect(missing.headers.get('Cache-Control')).toBe('no-store');
    expect(missing.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(missing.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(missing.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(missing.headers.get('X-Frame-Options')).toBe('DENY');
    expect(missing.headers.get('Permissions-Policy')).toBeNull();
  });
  /** Serves page-specific launch metadata without querying the database. */
  it('serves page-specific launch metadata without querying the database', async () => {
    const app = createWebApp(
      {
        /**
         * Fail if generating installation metadata unexpectedly accesses the
         * database.
         */
        query: async () => {
          throw Error('manifest must not query the database');
        },
      },
      { staticRoot: root },
    );
    const path = '/e/855e5518-3b5a-49cb-b906-69bbd7bac603';
    const document = await (await app.request('http://localhost' + path)).text();
    expect(document).toContain('/site.webmanifest?page=' + encodeURIComponent(path));
    const response = await app.request(
      'http://localhost/site.webmanifest?page=' + encodeURIComponent(path),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/manifest+json');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      id: path,
      start_url: path,
      display: 'standalone',
    });
  });
  /** Only GET and HEAD may omit Origin or supply a different one. */
  it.each(['GET', 'HEAD'])('allows %s without a matching Origin', async (method) => {
    const app = createApp(database);
    for (const origin of [undefined, 'https://elsewhere.example']) {
      const headers = new Headers();
      if (origin !== undefined) {
        headers.set('Origin', origin);
      }
      const response = await app.request('http://localhost/api/health', { method, headers });
      expect(response.status).toBe(200);
    }
  });

  /** Missing, null, and foreign Origins must fail before reaching a write handler. */
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
    'requires a matching Origin for %s',
    async (method) => {
      const app = createApp(database, { rateLimit: false });
      for (const origin of [undefined, 'null', 'https://elsewhere.example']) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (origin !== undefined) {
          headers.Origin = origin;
        }
        const response = await app.request(
          'http://localhost/api/events',
          { method, headers, body: '{}' },
          { omitOrigin: true },
        );
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: 'Please make changes from the Whenkin website.',
        });
      }
      // A valid Origin reaches the object-body check or routing, not the origin gate.
      const allowed = await app.request('http://localhost/api/events', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: '[]',
      });
      expect(allowed.status).toBe(method === 'POST' ? 400 : 404);
    },
  );

  /** Checks the public HTTPS origin behind a reverse proxy. */
  it('checks the public HTTPS origin behind a reverse proxy', async () => {
    const app = createApp(database, { publicOrigin: 'https://whenkin.example' });

    /**
     * Send an array body so an allowed origin reaches the object-body check.
     * @returns The body error for an allowed origin, or an origin rejection.
     */
    const request = (origin: string) =>
      app.request('http://app:3000/api/events', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: '[]',
      });

    expect((await request('https://whenkin.example')).status).toBe(400);
    expect((await request('https://another.example')).status).toBe(403);
  });
  /** Preserves the write limiter and scopes it to the server-supplied IP. */
  it('preserves the write limiter and scopes it to the server-supplied IP', async () => {
    const app = createApp(database, { trustProxy: true });
    for (let i = 0; i < 30; i++) {
      expect(
        (
          await app.request(
            'http://localhost/api/events',
            { method: 'POST', body: '{}' },
            { clientIp: 'client-one' },
          )
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await app.request(
          'http://localhost/api/events',
          { method: 'POST', body: '{}' },
          { clientIp: 'client-one' },
        )
      ).status,
    ).toBe(429);
    expect(
      (
        await app.request(
          'http://localhost/api/events',
          { method: 'POST', body: '{}' },
          { clientIp: 'client-two' },
        )
      ).status,
    ).toBe(400);
    expect((await app.request('http://localhost/api/health')).status).toBe(200);
  });
  /** Reports an unavailable database without leaking connection details. */
  it('reports an unavailable database without leaking connection details', async () => {
    const app = createApp({
      /** Simulate a private database failure to verify its details stay hidden. */
      query: async () => {
        throw new Error('private-database-details');
      },
    });
    expect(await (await app.request('http://localhost/api/health')).json()).toEqual({
      ready: false,
    });
    const response = await app.request(
      'http://localhost/api/events/855e5518-3b5a-49cb-b906-69bbd7bac603',
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('private-database-details');
  });
});
