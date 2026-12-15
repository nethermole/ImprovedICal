// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createIpSourceCheck, createStaticMiddleware } from './index.js';

let dir;
let server;
let base;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dist-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(tmpdir(), 'outside-dist.txt'), 'secret');
  server = createServer(createApp([createStaticMiddleware(dir)]));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('static server', () => {
  it('serves index.html with no-cache and security headers', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('serves hashed assets as immutable', async () => {
    const res = await fetch(`${base}/assets/app-abc123.js`);
    expect(await res.text()).toBe('console.log(1)');
    expect(res.headers.get('cache-control')).toContain('immutable');
  });

  it('falls back to index.html for app routes, but 404s missing assets', async () => {
    expect(await (await fetch(`${base}/some/route`)).text()).toContain('<title>app</title>');
    expect((await fetch(`${base}/assets/gone.js`)).status).toBe(404);
  });

  it('never serves files outside dist', async () => {
    const res = await fetch(`${base}/..%2Foutside-dist.txt`);
    expect(await res.text()).not.toBe('secret');
  });

  it('404s methods nothing handles', async () => {
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(404);
  });
});

describe('client IP check', () => {
  const run = (check, url, headers = {}) => new Promise((resolve) => check({ url, headers }, {}, resolve));

  it('logs once whether CF-Connecting-IP arrives, never the IP', async () => {
    const lines = [];
    const check = createIpSourceCheck((...a) => lines.push(a.join(' ')), 'cloudflare');
    await run(check, '/');
    expect(lines).toEqual([]);
    await run(check, '/dav/caldav.icloud.com/', { 'cf-connecting-ip': '203.0.113.9' });
    await run(check, '/__log');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('cf-connecting-ip present');
    expect(lines[0]).not.toContain('203.0.113.9');
  });

  it('flags a missing header', async () => {
    const lines = [];
    const check = createIpSourceCheck((...a) => lines.push(a.join(' ')), 'cloudflare');
    await run(check, '/__log');
    expect(lines[0]).toContain('MISSING');
  });
});
