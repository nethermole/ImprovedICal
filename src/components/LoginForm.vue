<script setup>
import { reactive } from 'vue';
import { DEFAULT_SERVER } from '../composables/useCalendar.js';

/**
 * CalDAV sign-in. For iCloud, the password must be an app-specific password
 * (appleid.apple.com → Sign-In and Security → App-Specific Passwords) — the
 * normal Apple ID password is rejected by CalDAV.
 */
defineProps({
  connecting: Boolean,
  error: { type: String, default: '' },
});
const emit = defineEmits(['sign-in']);

const form = reactive({ serverUrl: DEFAULT_SERVER, username: '', password: '', remember: false });

function submit() {
  if (!form.username || !form.password) return;
  emit('sign-in', { ...form, serverUrl: form.serverUrl.trim().replace(/\/+$/, '') });
}
</script>

<template>
  <form class="login-form" @submit.prevent="submit">
    <h2>Connect a calendar account</h2>
    <label class="field">
      <span>CalDAV server</span>
      <input v-model="form.serverUrl" type="url" required />
    </label>
    <label class="field">
      <span>Username (Apple ID email for iCloud)</span>
      <input v-model="form.username" type="text" autocomplete="username" required />
    </label>
    <label class="field">
      <span>App-specific password</span>
      <input v-model="form.password" type="password" autocomplete="current-password" required />
    </label>
    <label class="checkbox-option">
      <input v-model="form.remember" type="checkbox" />
      Remember me on this device
    </label>
    <p v-if="form.remember" class="hint remember-warning">
      This saves your app-specific password in this browser, where anyone using it can
      read it. Don't use on a shared or public computer. Signing out deletes it.
    </p>
    <p class="hint">
      iCloud requires an app-specific password, created at appleid.apple.com under
      Sign-In and Security. Your credentials only go to the CalDAV server, through this
      app's proxy.
    </p>
    <p class="hint">
      Errors and sign-in activity are logged for 14 days to help fix bugs, under a
      scrambled ID rather than your email.
    </p>
    <button type="submit" class="primary-btn" :disabled="connecting">
      {{ connecting ? 'Connecting…' : 'Connect' }}
    </button>
    <p v-if="error" class="status-line sync-error">{{ error }}</p>
  </form>
</template>
