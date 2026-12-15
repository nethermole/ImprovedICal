import { effectScope } from 'vue';
import { DavError } from '../lib/davClient.js';
import { discover } from '../lib/caldav.js';
import { resetSettingsForTests } from '../lib/settings.js';
import { useCalendar } from './useCalendar.js';

vi.mock('../lib/caldav.js', () => ({
  discover: vi.fn(async () => ({ homeUrl: 'https://caldav.example.com/home/' })),
  listCalendars: vi.fn(async () => []),
  fetchEventResources: vi.fn(async () => []),
  putEvent: vi.fn(),
  deleteEvent: vi.fn(),
}));
vi.mock('../lib/log.js', () => ({ log: () => {}, logDev: () => {}, logTime: () => '', setLogUser: () => {} }));

const KEY = 'calendar-account-v1';
const SERVER = 'https://caldav.example.com';
const login = (username, remember) => ({ serverUrl: SERVER, username, password: 'pw', remember });

let scope;
function calendar() {
  scope = effectScope();
  return scope.run(() => useCalendar());
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSettingsForTests();
  discover.mockClear();
});
afterEach(() => scope?.stop());

describe('saved login', () => {
  it('keeps only one saved login, replacing an older remembered one', async () => {
    localStorage.setItem(KEY, JSON.stringify({ serverUrl: SERVER, username: 'a', password: 'old' }));
    const cal = calendar();
    await cal.signIn(login('b', false));
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(KEY)).username).toBe('b');
  });

  it('remembers in localStorage only when asked, and sign-out deletes it', async () => {
    const cal = calendar();
    await cal.signIn(login('a', true));
    expect(JSON.parse(localStorage.getItem(KEY)).username).toBe('a');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    cal.signOut();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('deletes a saved login the server rejects, but keeps it on other failures', async () => {
    const saved = JSON.stringify({ serverUrl: SERVER, username: 'a', password: 'pw' });
    localStorage.setItem(KEY, saved);
    const cal = calendar();

    discover.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    cal.resume();
    await vi.waitFor(() => expect(cal.status.value).toBe('signedOut'));
    expect(localStorage.getItem(KEY)).toBe(saved);

    discover.mockRejectedValueOnce(new DavError('Unauthorized', 401));
    cal.resume();
    await vi.waitFor(() => expect(cal.status.value).toBe('signedOut'));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("doesn't delete someone else's saved login when a different sign-in is rejected", async () => {
    localStorage.setItem(KEY, JSON.stringify({ serverUrl: SERVER, username: 'a', password: 'pw' }));
    const cal = calendar();
    discover.mockRejectedValueOnce(new DavError('Unauthorized', 401));
    await cal.signIn(login('b', false));
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('signs out when another tab signs out of a remembered login', async () => {
    const cal = calendar();
    await cal.signIn(login('a', true));
    expect(cal.status.value).toBe('ready');
    localStorage.removeItem(KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
    expect(cal.status.value).toBe('signedOut');
  });

  it('ignores that for a login kept only in this tab', async () => {
    const cal = calendar();
    await cal.signIn(login('a', false));
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
    expect(cal.status.value).toBe('ready');
  });
});
