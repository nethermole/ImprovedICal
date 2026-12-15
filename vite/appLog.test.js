// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  ANONYMOUS,
  clientIp,
  createLogMiddleware,
  createLogStore,
  createRateLimiter,
  userIdFor,
  usernameFromAuthHeader,
} from './appLog.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'applog-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fixedNow = () => new Date('2026-12-15T12:00:00Z');
const store = (opts = {}) => createLogStore({ dir, secret: 's3cret', now: fixedNow, warn: () => {}, ...opts });
const read = (id, day = '2026-12-15') => readFileSync(join(dir, day, `${id}.log`), 'utf8');

describe('userIdFor', () => {
  it('is 16 hex chars, case- and whitespace-insensitive, and depends on the secret', () => {
    const id = userIdFor('Kyle@Example.com ', 'a');
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(userIdFor('kyle@example.com', 'a')).toBe(id);
    expect(userIdFor('kyle@example.com', 'b')).not.toBe(id);
  });
});

describe('usernameFromAuthHeader', () => {
  it('reads the username from a Basic header', () => {
    const header = `Basic ${Buffer.from('me@example.com:pa:ss').toString('base64')}`;
    expect(usernameFromAuthHeader(header)).toBe('me@example.com');
  });
  it('returns null for missing or other headers', () => {
    expect(usernameFromAuthHeader(undefined)).toBeNull();
    expect(usernameFromAuthHeader('Bearer abc')).toBeNull();
  });
});

describe('createLogStore', () => {
  it('writes per user, per day, without the username on disk', () => {
    const log = store();
    log('app', 'hello', { a: 1 }, 'me@example.com');
    log('app', 'no user');
    const id = userIdFor('me@example.com', 's3cret');
    expect(readdirSync(join(dir, '2026-12-15')).sort()).toEqual([`${ANONYMOUS}.log`, `${id}.log`].sort());
    expect(read(id)).toBe('2026-12-15T12:00:00.000Z [app] hello {"a":1}\n');
    expect(read(ANONYMOUS)).toContain('no user');
    expect(JSON.stringify(readdirSync(dir, { recursive: true }))).not.toContain('example');
  });

  it('stops a file at its daily cap with one notice line', () => {
    const log = store({ maxFileBytes: 200 });
    for (let i = 0; i < 20; i++) log('app', `line ${i}`, undefined, 'u');
    const text = read(userIdFor('u', 's3cret'));
    expect(text.match(/daily cap/g)).toHaveLength(1);
    expect(text).toContain('line 0');
    expect(text).not.toContain('line 19');
  });

  it('deletes the oldest days to make room once the folder is over its cap', () => {
    for (const day of ['2026-12-10', '2026-12-12']) {
      mkdirSync(join(dir, day));
      writeFileSync(join(dir, day, 'x.log'), 'x'.repeat(400));
    }
    const log = store({ maxTotalBytes: 1000 });
    log('app', 'today', undefined, 'u');
    expect(readdirSync(dir).sort()).toEqual(['2026-12-12', '2026-12-15']);
    expect(read(userIdFor('u', 's3cret'))).toContain('today');
  });

  it("drops entries only when today's logs alone are over the cap", () => {
    const log = store({ maxTotalBytes: 300 });
    for (let i = 0; i < 20; i++) log('app', `line ${i}`, undefined, 'u');
    const text = read(userIdFor('u', 's3cret'));
    expect(text).toContain('line 0');
    expect(text).not.toContain('line 19');
  });

  it('sends users past the daily file limit to anonymous.log', () => {
    const log = store({ maxUserFilesPerDay: 3 });
    for (let i = 0; i < 6; i++) log('app', `from user${i}`, undefined, `user${i}`);
    log('app', 'again', undefined, 'user0');
    const files = readdirSync(join(dir, '2026-12-15'));
    expect(files).toHaveLength(4);
    expect(read(ANONYMOUS)).toContain('from user5');
    expect(read(userIdFor('user0', 's3cret'))).toContain('again');
  });

  it('prunes day folders older than the retention period', () => {
    for (const day of ['2026-11-30', '2026-12-01', '2026-12-14']) {
      mkdirSync(join(dir, day));
      writeFileSync(join(dir, day, 'x.log'), 'x');
    }
    mkdirSync(join(dir, 'keep-me'));
    store({ retentionDays: 14 }).prune();
    expect(readdirSync(dir).sort()).toEqual(['2026-12-01', '2026-12-14', 'keep-me']);
  });
});

describe('createRateLimiter', () => {
  it('allows `limit` calls per window per key', () => {
    let t = 0;
    const allow = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
    expect([allow('a'), allow('a'), allow('a'), allow('b')]).toEqual([true, true, false, true]);
    expect(allow.firstRefusal('a')).toBe(true);
    allow('a');
    expect(allow.firstRefusal('a')).toBe(false);
    t = 1000;
    expect(allow('a')).toBe(true);
  });
});

describe('log middleware', () => {
  function post(middleware, body, ip = '1.2.3.4') {
    return new Promise((resolve) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))]);
      Object.assign(req, { url: '/__log', method: 'POST', headers: {}, socket: { remoteAddress: ip } });
      const res = {
        statusCode: 200,
        end() {
          resolve(this.statusCode);
        },
      };
      middleware(req, res, () => resolve('next'));
    });
  }

  it('logs under the posted user and rate-limits per IP', async () => {
    const log = store();
    const middleware = createLogMiddleware(log, { perMinute: 2 });
    expect(await post(middleware, { message: 'one', user: 'me@example.com' })).toBe(204);
    expect(await post(middleware, { message: 'two' })).toBe(204);
    expect(await post(middleware, { message: 'three' })).toBe(429);
    expect(await post(middleware, { message: 'other ip' }, '5.6.7.8')).toBe(204);
    expect(read(userIdFor('me@example.com', 's3cret'))).toContain('[app] one');
    expect(read(ANONYMOUS)).not.toContain('three');
  });

  it('passes other requests through', async () => {
    const middleware = createLogMiddleware(store());
    const req = { url: '/x', method: 'GET' };
    expect(await new Promise((r) => middleware(req, {}, () => r('next')))).toBe('next');
    expect(existsSync(join(dir, '2026-12-15'))).toBe(false);
  });
});

describe('clientIp', () => {
  const req = { headers: { 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '8.8.8.8, 10.0.0.1' }, socket: { remoteAddress: '10.42.0.5' } };
  it('uses the socket unless a proxy is trusted', () => {
    expect(clientIp(req, false)).toBe('10.42.0.5');
    expect(clientIp(req, '1')).toBe('8.8.8.8');
    expect(clientIp(req, 'cloudflare')).toBe('9.9.9.9');
  });
});
