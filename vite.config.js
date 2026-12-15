import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import davProxy from './vite/davProxy.js';
import appLog, { createLogStore } from './vite/appLog.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Comma-separated host patterns the CalDAV proxy may forward to, e.g.
  // DAV_ALLOWED_HOSTS="*.icloud.com,caldav.fastmail.com". Defaults to iCloud.
  const allowedHosts = (env.DAV_ALLOWED_HOSTS || '*.icloud.com')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  // Browser + proxy logs land in logs/YYYY-MM-DD/<userId>.log (see
  // vite/appLog.js). LOG_SECRET keys the user IDs; set it in production.
  const log = createLogStore({
    dir: resolve(process.cwd(), 'logs'),
    secret: env.LOG_SECRET || undefined,
    retentionDays: Number(env.LOG_RETENTION_DAYS) || 14,
  });
  // Set TRUST_PROXY=1 behind a reverse proxy, so rate limits use X-Forwarded-For.
  const trustProxy = env.TRUST_PROXY === '1';

  return {
    plugins: [vue(), appLog({ log, trustProxy }), davProxy({ allowedHosts, log })],
    test: {
      environment: 'jsdom',
      globals: true,
      include: ['src/**/*.test.js', 'vite/**/*.test.js'],
    },
  };
});
