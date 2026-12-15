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
