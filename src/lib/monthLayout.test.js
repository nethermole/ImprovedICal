import { layoutWeek } from './monthLayout.js';

const day = (d) => new Date(2026, 9, d);
const ev = (d, h, hours = 1, summary = `${d}@${h}`) => ({
  summary,
  allDay: false,
  start: new Date(2026, 9, d, h),
  end: new Date(2026, 9, d, h + hours),
});
const placed = (result) => result.days.map((d) => d.placed.map((p) => `${p.occ.summary}:${p.row}+${p.span}@${p.lane}`));

describe('layoutWeek', () => {
  it('sizes events by duration on a time axis shared across the week', () => {
    const week = [
      { day: day(13), events: [ev(13, 17)] },
      { day: day(14), events: [ev(14, 17, 2)] },
      { day: day(15), events: [ev(15, 9, 9)] },
    ];
    const result = layoutWeek(week);
    // 9 AM to 7 PM in 15-minute slots.
    expect(result.slots).toBe(40);
    expect(placed(result)).toEqual([['13@17:32+4@0'], ['14@17:32+8@0'], ['15@9:0+36@0']]);
  });

  it('puts all-day events on top and overlapping events in lanes', () => {
    const allDay = { summary: 'holiday', allDay: true, start: day(13), end: day(14) };
    const week = [{ day: day(13), events: [ev(13, 10, 1, 'b'), ev(13, 9, 2, 'a'), ev(13, 11, 1, 'c'), allDay] }];
    const result = layoutWeek(week);
    expect(result.allDayRows).toBe(1);
    expect(result.days[0].lanes).toBe(2);
    expect(placed(result)).toEqual([['holiday:0+1@null', 'a:1+8@0', 'b:5+4@1', 'c:9+4@0']]);
  });

  it('clips events crossing midnight and draws short events at the minimum height', () => {
    const overnight = { summary: 'night', allDay: false, start: new Date(2026, 9, 13, 22), end: new Date(2026, 9, 14, 2) };
    const short = { summary: 'short', allDay: false, start: new Date(2026, 9, 13, 20), end: new Date(2026, 9, 13, 20, 10) };
    const result = layoutWeek([
      { day: day(13), events: [overnight, short] },
      { day: day(14), events: [overnight] },
    ]);
    // Midnight to midnight.
    expect(result.slots).toBe(96);
    expect(placed(result)).toEqual([['short:80+3@0', 'night:88+8@0'], ['night:0+8@0']]);
  });

  it('stacks a short event directly before the next one in the same lane, overlapping it', () => {
    const at = (h, m) => new Date(2026, 9, 13, h, m);
    const short = { summary: 'short', allDay: false, start: at(18, 25), end: at(18, 45) };
    const next = { summary: 'next', allDay: false, start: at(18, 45), end: at(21, 15) };
    const result = layoutWeek([{ day: day(13), events: [short, next] }]);
    // 6 PM to 10 PM: 'short' starts in the 6:15 slot and keeps its minimum
    // height, running over the top of 'next'.
    expect(result.days[0].lanes).toBe(1);
    expect(placed(result)).toEqual([['short:1+3@0', 'next:3+10@0']]);
    expect(result.days[0].placed.map((p) => !!p.over)).toEqual([true, false]);
  });

  it('stretches the axis over marks and places them on the days they touch', () => {
    const mark = { start: new Date(2026, 9, 14, 7, 30), end: new Date(2026, 9, 14, 9, 15) };
    const result = layoutWeek([{ day: day(13), events: [ev(13, 9)] }, { day: day(14), events: [] }], [mark]);
    // 7 AM to 10 AM.
    expect(result.slots).toBe(12);
    expect(result.days.map((d) => d.marked.map((m) => `${m.row}+${m.span}`))).toEqual([[], ['2+7']]);
  });

  it('stretches the axis over the current time and marks it on its day', () => {
    const now = new Date(2026, 9, 14, 20, 40);
    const result = layoutWeek([{ day: day(13), events: [ev(13, 9)] }, { day: day(14), events: [] }], [], now);
    // 9 AM to 9 PM; 8:40 PM is 2/3 into the 8:30 slot.
    expect(result.slots).toBe(48);
    expect(result.days[0].now).toBeNull();
    expect(result.days[1].now).toEqual({ row: 46, frac: 10 / 15 });
    // A week with no timed events still gets an axis around the time.
    expect(layoutWeek([{ day: day(14), events: [] }], [], now).days[0].now).toEqual({ row: 2, frac: 10 / 15 });
  });
});
