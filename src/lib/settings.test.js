import { nextTick } from 'vue';
import { accountSetting, resetSettingsForTests, setSettingsAccount, settingsAccountId } from './settings.js';

const SERVER = 'https://caldav.icloud.com';
const stored = (user) => JSON.parse(localStorage.getItem(`calendar-settings-v1:${settingsAccountId(SERVER, user)}`));

beforeEach(() => {
  localStorage.clear();
  resetSettingsForTests();
});

describe('account settings', () => {
  it('keeps each account separate and restores them on sign-in', () => {
    const minutes = accountSetting('commuteMinutes', 35);
    setSettingsAccount(SERVER, 'a@example.com');
    minutes.value = 50;
    setSettingsAccount(SERVER, 'b@example.com');
    expect(minutes.value).toBe(35);
    minutes.value = 20;
    setSettingsAccount(SERVER, 'A@Example.com ');
    expect(minutes.value).toBe(50);
    expect(stored('b@example.com')).toEqual({ commuteMinutes: 20 });
  });

  it('shows defaults and saves nothing while signed out', () => {
    const flag = accountSetting('hidePast', false);
    setSettingsAccount(SERVER, 'a@example.com');
    flag.value = true;
    setSettingsAccount(null);
    expect(flag.value).toBe(false);
    flag.value = true;
    expect(localStorage.length).toBe(1);
    expect(stored('a@example.com')).toEqual({ hidePast: true });
  });

  it('shares one ref per name and saves in-place array changes', async () => {
    setSettingsAccount(SERVER, 'a@example.com');
    const hidden = accountSetting('hidden', []);
    expect(accountSetting('hidden', [])).toBe(hidden);
    hidden.value = ['cal-1'];
    hidden.value.push('cal-2');
    await nextTick();
    expect(stored('a@example.com')).toEqual({ hidden: ['cal-1', 'cal-2'] });
  });

  it('keeps the email out of storage keys', () => {
    setSettingsAccount(SERVER, 'a@example.com');
    accountSetting('hidePast', false).value = true;
    expect(Object.keys(localStorage).join()).not.toContain('example');
  });

  it('hands the old global settings to the first account without saved settings', () => {
    localStorage.setItem('calendar-hidden-v1', '["cal-1"]');
    localStorage.setItem('calendar-mytime-target-v1', 'https://x/cal-2/');
    localStorage.setItem('calendar-show-finder-v1', '0');
    localStorage.setItem('calendar-commute-minutes-v1', '40');
    const finder = accountSetting('showFinder', true);
    setSettingsAccount(SERVER, 'a@example.com');
    expect(finder.value).toBe(false);
    expect(accountSetting('commuteMinutes', 35).value).toBe(40);
    expect(stored('a@example.com')).toEqual({
      hidden: ['cal-1'],
      shiftCalendar: 'https://x/cal-2/',
      showFinder: false,
      commuteMinutes: 40,
    });
    expect(localStorage.getItem('calendar-hidden-v1')).toBeNull();
    setSettingsAccount(SERVER, 'b@example.com');
    expect(finder.value).toBe(true);
  });
});
