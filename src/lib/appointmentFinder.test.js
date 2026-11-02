import { describe, expect, it } from 'vitest';
import { findOpenings, lastDay, windowMinutes } from './appointmentFinder.js';

const at = (d, h, m = 0) => new Date(2026, 9, d, h, m);
const occ = (summary, start, end, allDay = false) => ({ summary, start, end, allDay });
// Searches run as of the night before the queried days.
const NOW = new Date(2026, 9, 11, 20);
const query = (over) => ({ from: '2026-10-12', to: '2026-10-12', startTime: '09:00', endTime: '17:00', minutes: 60, ...over });

describe('findOpenings', () => {
  it('finds the free stretches long enough for the appointment', () => {
    const [day] = findOpenings(query(), [
      occ('Breakfast', at(12, 8), at(12, 9, 30)), // starts before the window
      occ('Call', at(12, 10), at(12, 11)), // leaves only 30 minutes before it
      occ('Lunch', at(12, 12), at(12, 13)),
      occ('Overlapping lunch', at(12, 12, 30), at(12, 13, 30)),
      occ('Late', at(12, 16, 30), at(12, 18)), // runs past the window
      occ('Holiday', new Date(2026, 9, 12), new Date(2026, 9, 13), true), // all-day: ignored
    ], NOW);
    expect(day.openings).toEqual([
      { start: at(12, 11), end: at(12, 12), latestStart: at(12, 11) },
      { start: at(12, 13, 30), end: at(12, 16, 30), latestStart: at(12, 15, 30) },
    ]);
    expect(day.conflicts.map((c) => c.summary)).toEqual(['Breakfast', 'Call', 'Lunch', 'Overlapping lunch', 'Late']);
  });

  it('gives a day with no events one opening covering the window, and none when too short', () => {
    const days = findOpenings(query({ to: '2026-10-13' }), [occ('Job', at(13, 9), at(13, 16, 30))], NOW);
    expect(days.map((d) => d.openings)).toEqual([[{ start: at(12, 9), end: at(12, 17), latestStart: at(12, 16) }], []]);
  });

  it('runs a window ending at or before its start past midnight', () => {
    const [day] = findOpenings(query({ startTime: '22:00', endTime: '01:00', minutes: 30 }), [
      occ('Early shift', at(13, 0, 30), at(13, 8)),
    ], NOW);
    expect(day.end).toEqual(at(13, 1));
    expect(day.openings).toEqual([{ start: at(12, 22), end: at(13, 0, 30), latestStart: at(13, 0) }]);
  });

  it('suggests nothing before now: skips ended windows and starts at the next quarter hour', () => {
    const days = findOpenings(query({ from: '2026-10-11', to: '2026-10-12' }), [], at(12, 10, 5));
    expect(days.map((d) => d.openings)).toEqual([[{ start: at(12, 10, 15), end: at(12, 17), latestStart: at(12, 16) }]]);
  });

  it('returns nothing when the range ends before it starts', () => {
    expect(findOpenings(query({ to: '2026-10-11' }), [], NOW)).toEqual([]);
  });
});

describe('windowMinutes', () => {
  it('measures the window, wrapping past midnight', () => {
    expect(windowMinutes('09:00', '17:30')).toBe(510);
    expect(windowMinutes('22:00', '01:00')).toBe(180);
  });
});

describe('lastDay', () => {
  it('is the start day of the latest occurrence', () => {
    expect(lastDay([occ('a', at(20, 9), at(20, 17)), occ('b', at(12, 9), at(12, 17))])).toEqual(new Date(2026, 9, 20));
    expect(lastDay([])).toBeNull();
  });
});
