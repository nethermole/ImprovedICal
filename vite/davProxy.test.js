// @vitest-environment node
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
