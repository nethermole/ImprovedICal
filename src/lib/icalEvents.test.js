import ICAL from 'ical.js';
import { buildEventIcs, buildVtimezone, expandResource, updateEventIcs } from './icalEvents.js';

// Written times use the browser's zone; pin it so expectations are stable.
const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/New_York';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const resource = (ics) => ({ url: 'https://example.com/cal/a.ics', calendarUrl: 'https://example.com/cal/', ics });

const ics = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:test\r\n${body}\r\nEND:VCALENDAR`;

const RANGE = [new Date(2026, 9, 1), new Date(2026, 10, 1)]; // October 2026, local

describe('expandResource', () => {
  it('returns a single timed event in range', () => {
    const occ = expandResource(
      resource(ics('BEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Lunch\r\nDTSTART:20261015T170000Z\r\nDTEND:20261015T180000Z\r\nEND:VEVENT')),
      ...RANGE
    );
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ summary: 'Lunch', allDay: false, recurring: false });
    expect(occ[0].start.toISOString()).toBe('2026-10-15T17:00:00.000Z');
  });

  it('skips an event outside the range', () => {
    const occ = expandResource(
      resource(ics('BEGIN:VEVENT\r\nUID:1\r\nDTSTART:20261215T170000Z\r\nDTEND:20261215T180000Z\r\nEND:VEVENT')),
      ...RANGE
    );
    expect(occ).toHaveLength(0);
  });

  it('treats DATE values as all-day local midnights with exclusive end', () => {
    const [occ] = expandResource(
      resource(ics('BEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Trip\r\nDTSTART;VALUE=DATE:20261003\r\nDTEND;VALUE=DATE:20261005\r\nEND:VEVENT')),
      ...RANGE
    );
    expect(occ.allDay).toBe(true);
    expect(occ.start).toEqual(new Date(2026, 9, 3));
    expect(occ.end).toEqual(new Date(2026, 9, 5));
  });

  it('expands a weekly rule and applies an overridden instance', () => {
    const body = [
      'BEGIN:VEVENT',
      'UID:r',
      'SUMMARY:Standup',
      'DTSTART:20260901T140000Z',
      'DTEND:20260901T143000Z',
      'RRULE:FREQ=WEEKLY;COUNT=10',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:r',
      'RECURRENCE-ID:20261013T140000Z',
      'SUMMARY:Standup (moved)',
      'DTSTART:20261013T160000Z',
      'DTEND:20261013T163000Z',
      'END:VEVENT',
    ].join('\r\n');
    const occ = expandResource(resource(ics(body)), ...RANGE);
    // Sep 1 + weekly: Oct 6, 13, 20, 27 fall in October
    expect(occ.map((o) => o.start.toISOString().slice(0, 10))).toEqual([
      '2026-10-06',
      '2026-10-13',
      '2026-10-20',
      '2026-10-27',
    ]);
    expect(occ[1].summary).toBe('Standup (moved)');
    expect(occ[1].start.toISOString()).toBe('2026-10-13T16:00:00.000Z');
    expect(occ.every((o) => o.recurring)).toBe(true);
    expect(new Set(occ.map((o) => o.key)).size).toBe(4);
  });

  it('resolves TZID times using an embedded VTIMEZONE', () => {
    const body = [
      'BEGIN:VTIMEZONE',
      'TZID:Test/Fixed',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0500',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:tz',
      'DTSTART;TZID=Test/Fixed:20261015T090000',
      'DTEND;TZID=Test/Fixed:20261015T100000',
      'END:VEVENT',
    ].join('\r\n');
    const [occ] = expandResource(resource(ics(body)), ...RANGE);
    expect(occ.start.toISOString()).toBe('2026-10-15T14:00:00.000Z');
  });
});

describe('buildEventIcs / updateEventIcs', () => {
  it('round-trips a new timed event', () => {
    const start = new Date(Date.UTC(2026, 9, 20, 15, 0));
    const end = new Date(Date.UTC(2026, 9, 20, 16, 0));
    const text = buildEventIcs('UID-1', { summary: 'Dentist', location: 'Main St', description: '', allDay: false, start, end });
    expect(text).toContain('UID:UID-1');
    // Local (EDT) wall-clock time with a TZID, never UTC/GMT.
    expect(text).toContain('DTSTART;TZID=America/New_York:20261020T110000');
    expect(text).toContain('DTEND;TZID=America/New_York:20261020T120000');
    expect(text).not.toMatch(/DT(START|END)[^\r\n]*Z\r?\n/);
    expect(text).toContain('BEGIN:VTIMEZONE');
    expect(text).not.toContain('DESCRIPTION');

    const [occ] = expandResource(resource(text), ...RANGE);
    expect(occ).toMatchObject({ summary: 'Dentist', location: 'Main St', uid: 'UID-1' });
    expect(occ.start).toEqual(start);
    expect(occ.end).toEqual(end);
    expect(occ.utc).toBe(false);
    expect(expandResource(resource(ics('BEGIN:VEVENT\r\nUID:u\r\nDTSTART:20261020T150000Z\r\nEND:VEVENT')), ...RANGE)[0].utc).toBe(true);
  });

  it('round-trips times on both sides of a DST change', () => {
    // Nov 1 2026 is the fall-back day in New York; the VTIMEZONE must cover it.
    for (const [start, end] of [
      [new Date(Date.UTC(2026, 9, 31, 12)), new Date(Date.UTC(2026, 9, 31, 13))],
      [new Date(Date.UTC(2026, 10, 13, 15)), new Date(Date.UTC(2026, 10, 13, 16))],
      [new Date(Date.UTC(2026, 2, 9, 14)), new Date(Date.UTC(2026, 2, 9, 15))],
    ]) {
      const text = buildEventIcs('UID-DST', { summary: 'x', allDay: false, start, end });
      const [occ] = expandResource(resource(text), new Date(2026, 0, 1), new Date(2027, 0, 1));
      expect([occ.start, occ.end]).toEqual([start, end]);
    }
  });

  it('builds a VTIMEZONE from the browser zone\'s DST rules', () => {
    const vtz = buildVtimezone('America/New_York', 2026);
    const rules = Object.fromEntries(
      ['daylight', 'standard'].map((type) => {
        const rule = vtz.getFirstSubcomponent(type);
        return [
          type,
          [
            rule.getFirstPropertyValue('dtstart').toString(),
            rule.getFirstPropertyValue('tzoffsetfrom').toString(),
            rule.getFirstPropertyValue('tzoffsetto').toString(),
            rule.getFirstPropertyValue('rrule').toString(),
          ],
        ];
      })
    );
    expect(rules).toEqual({
      daylight: ['2026-03-08T02:00:00', '-05:00', '-04:00', 'FREQ=YEARLY;BYMONTH=3;BYDAY=2SU'],
      standard: ['2026-11-01T02:00:00', '-04:00', '-05:00', 'FREQ=YEARLY;BYMONTH=11;BYDAY=1SU'],
    });
  });

  it('writes all-day events as DATE values', () => {
    const text = buildEventIcs('UID-2', {
      summary: 'Holiday',
      allDay: true,
      start: new Date(2026, 9, 12),
      end: new Date(2026, 9, 13),
    });
    expect(text).toContain('DTSTART;VALUE=DATE:20261012');
    expect(text).toContain('DTEND;VALUE=DATE:20261013');
  });

  it('updates fields and times while preserving unknown content and bumping SEQUENCE', () => {
    const original = ics(
      [
        'BEGIN:VEVENT',
        'UID:keep',
        'SUMMARY:Old',
        'SEQUENCE:2',
        'X-CUSTOM:still here',
        'DTSTART;TZID=America/New_York:20261015T090000',
        'DURATION:PT1H',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'TRIGGER:-PT15M',
        'END:VALARM',
        'END:VEVENT',
      ].join('\r\n')
    );
    const start = new Date(Date.UTC(2026, 9, 16, 13, 0));
    const end = new Date(Date.UTC(2026, 9, 16, 14, 30));
    const updated = updateEventIcs(original, { summary: 'New', location: '', description: '', allDay: false, start, end });

    const vevent = new ICAL.Component(ICAL.parse(updated)).getFirstSubcomponent('vevent');
    expect(vevent.getFirstPropertyValue('summary')).toBe('New');
    expect(vevent.getFirstPropertyValue('sequence')).toBe(3);
    expect(vevent.getFirstPropertyValue('x-custom')).toBe('still here');
    expect(vevent.getFirstSubcomponent('valarm')).not.toBeNull();
    expect(vevent.hasProperty('duration')).toBe(false);
    expect(updated).toContain('DTSTART;TZID=America/New_York:20261016T090000');
    expect(updated).toContain('DTEND;TZID=America/New_York:20261016T103000');
    expect(updated).toContain('BEGIN:VTIMEZONE');
  });

  it('leaves a recurring series\' times alone', () => {
    const original = ics('BEGIN:VEVENT\r\nUID:r\r\nSUMMARY:Old\r\nDTSTART:20260901T140000Z\r\nDTEND:20260901T143000Z\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT');
    const updated = updateEventIcs(original, {
      summary: 'Renamed',
      allDay: false,
      start: new Date(Date.UTC(2030, 0, 1)),
      end: new Date(Date.UTC(2030, 0, 2)),
    });
    expect(updated).toContain('SUMMARY:Renamed');
    expect(updated).toContain('DTSTART:20260901T140000Z');
    expect(updated).toContain('RRULE:FREQ=DAILY');
  });
});
