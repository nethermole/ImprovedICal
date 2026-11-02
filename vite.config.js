import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import davProxy from './vite/davProxy.js';
import devLog, { createLogger } from './vite/devLog.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Comma-separated host patterns the CalDAV proxy may forward to, e.g.
  // DAV_ALLOWED_HOSTS="*.icloud.com,caldav.fastmail.com". Defaults to iCloud.
  const allowedHosts = (env.DAV_ALLOWED_HOSTS || '*.icloud.com')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  // Browser + proxy logs land in logs/app.log while the dev/preview server runs.
  const log = createLogger(resolve(process.cwd(), 'logs/app.log'));

  return {
    plugins: [vue(), devLog({ log }), davProxy({ allowedHosts, log })],
    test: {
      environment: 'jsdom',
      globals: true,
      include: ['src/**/*.test.js', 'vite/**/*.test.js'],
    },
  };
});
