// @vitest-environment node
import { Readable } from 'node:stream';
import { createDavProxyMiddleware } from './davProxy.js';

function run(middleware, url) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      removeHeader() {},
      end(body) {
        resolve({ status: this.statusCode, body: String(body ?? '') });
      },
    };
    middleware({ url, method: 'GET', headers: {} }, res, () => resolve({ passedThrough: true }));
  });
}

describe('dav proxy', () => {
  const middleware = createDavProxyMiddleware({ allowedHosts: ['*.icloud.com'] });

  it('ignores requests outside /dav/', async () => {
    expect(await run(middleware, '/src/main.js')).toEqual({ passedThrough: true });
  });

  it('refuses hosts outside the allowlist', async () => {
    expect((await run(middleware, '/dav/evil.example.com/x')).status).toBe(403);
    expect((await run(middleware, '/dav/icloud.com.evil.example/x')).status).toBe(403);
    expect((await run(middleware, '/dav/evilicloud.com/x')).status).toBe(403);
  });
});

describe('dav proxy logging', () => {
  const auth = `Basic ${Buffer.from('me@example.com:secret').toString('base64')}`;

  async function proxied(status) {
    vi.stubGlobal('fetch', async () => new Response('', { status }));
    const lines = [];
    const middleware = createDavProxyMiddleware({
      allowedHosts: ['*.icloud.com'],
      log: (...args) => lines.push(args),
    });
    await new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, { url: '/dav/caldav.icloud.com/', method: 'PROPFIND', headers: { authorization: auth } });
      middleware(req, { setHeader() {}, removeHeader() {}, end: resolve }, resolve);
    });
    vi.unstubAllGlobals();
    return lines;
  }

  it("tags the line with the username once the server accepts the login, and never logs the header", async () => {
    const [[source, message, data, user]] = await proxied(207);
    expect([source, data, user]).toEqual(['dav', undefined, 'me@example.com']);
    expect(message).not.toContain('secret');
  });

  it('leaves rejected logins untagged', async () => {
    const [[, , , user]] = await proxied(401);
    expect(user).toBeNull();
  });
});

describe('dav proxy limits', () => {
  it('refuses oversized bodies without forwarding them', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const middleware = createDavProxyMiddleware({ allowedHosts: ['*.icloud.com'] });
    const result = await new Promise((resolve) => {
      const req = Readable.from([Buffer.alloc(6 * 1024 * 1024)]);
      Object.assign(req, { url: '/dav/caldav.icloud.com/x', method: 'PUT', headers: {} });
      const res = { statusCode: 200, setHeader() {}, end() { resolve(this.statusCode); } };
      middleware(req, res, resolve);
    });
    vi.unstubAllGlobals();
    expect(result).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('marks proxied responses no-store', async () => {
    vi.stubGlobal('fetch', async () => new Response('<x/>', { status: 207 }));
    const headers = {};
    const middleware = createDavProxyMiddleware({ allowedHosts: ['*.icloud.com'] });
    await new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, { url: '/dav/caldav.icloud.com/', method: 'PROPFIND', headers: {} });
      middleware(req, { setHeader: (k, v) => (headers[k] = v), removeHeader() {}, end: resolve }, resolve);
    });
    vi.unstubAllGlobals();
    expect(headers['cache-control']).toBe('no-store');
  });
});

describe('dav proxy abuse limits', () => {
  function call(middleware, ip = '1.2.3.4') {
    return new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, { url: '/dav/caldav.icloud.com/', method: 'PROPFIND', headers: {}, socket: { remoteAddress: ip } });
      const res = { statusCode: 200, setHeader() {}, removeHeader() {}, end() { resolve(this.statusCode); } };
      middleware(req, res, () => resolve('next'));
    });
  }

  it('rate-limits each client IP and logs the refusal once', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 207 }));
    const lines = [];
    const middleware = createDavProxyMiddleware({ allowedHosts: ['*.icloud.com'], perMinute: 2, log: (s, m) => lines.push(m) });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push(await call(middleware));
    statuses.push(await call(middleware, '5.6.7.8'));
    vi.unstubAllGlobals();
    expect(statuses).toEqual([207, 207, 429, 429, 429, 207]);
    expect(lines.filter((m) => m.startsWith('rate limit'))).toHaveLength(1);
  });

  it('answers 503 while too many upstream calls are open', async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    vi.stubGlobal('fetch', async () => {
      await gate;
      return new Response('', { status: 207 });
    });
    const middleware = createDavProxyMiddleware({ allowedHosts: ['*.icloud.com'], maxInFlight: 2 });
    const first = [call(middleware), call(middleware)];
    expect(await call(middleware)).toBe(503);
    release();
    expect(await Promise.all(first)).toEqual([207, 207]);
    expect(await call(middleware)).toBe(207);
    vi.unstubAllGlobals();
  });
});
