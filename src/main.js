import { createApp } from 'vue';
import App from './App.vue';
import './theme.css';
import './index.css';
import { log, logDev, logUncaughtErrors } from './lib/log.js';

logUncaughtErrors();
logDev('page loaded');

const app = createApp(App);
app.config.errorHandler = (err, _instance, info) => {
  log('vue error', { message: err?.message ?? String(err), info });
  console.error(err);
};
app.mount('#app');
