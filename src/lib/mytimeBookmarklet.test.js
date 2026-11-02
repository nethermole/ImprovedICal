import { BOOKMARKLET_SUMMARY_RE, MYTIME_BOOKMARKLET_HREF } from './mytimeBookmarklet.js';
import { parseSchedule } from './mytimeSchedule.js';

describe('MyTime bookmarklet', () => {
  it('is a javascript: URL whose code parses', () => {
    expect(MYTIME_BOOKMARKLET_HREF.startsWith('javascript:')).toBe(true);
    const code = decodeURIComponent(MYTIME_BOOKMARKLET_HREF.slice('javascript:'.length));
    expect(() => new Function(code)).not.toThrow();
  });

  it('appends a summary line the app can find and the parser ignores', () => {
    const line = '[MyTime bookmarklet v3] Pressed Load more 3×; 4 more shifts loaded (14 total). Stopped: Load more stopped adding shifts.';
    const text = `Sat\n10\n9:30 AM-6:30 PM [9.00]\n\n${line}`;
    expect(text.match(BOOKMARKLET_SUMMARY_RE)[0]).toBe(line);
    expect(parseSchedule(text, new Date(2026, 9, 11)).shifts).toHaveLength(1);
  });
});
