/**
 * Lays out a week row of the month grid on a shared time axis, so each timed
 * event is as tall as the time it covers and sits level with events at the
 * same time on other days. The axis runs in SLOT_MINUTES slots from the
 * earliest hour any event that week starts to the latest hour one ends.
 * All-day events get fixed-height rows above the axis. Events overlapping
 * on one day are put side by side in lanes. A timed event spilling over from
 * an earlier day starts at midnight; one running past midnight ends there.
 */

export const SLOT_MINUTES = 15;
/** Shortest an event is drawn, in slots, so its label still fits. */
export const MIN_SLOTS = 3;

const DAY_MINUTES = 24 * 60;

const minuteOf = (date) => date.getHours() * 60 + date.getMinutes();

/** Start/end minutes of `occ` within `day`, clipped to that day. */
function span(occ, day) {
  const start = occ.start < day ? 0 : minuteOf(occ.start);
  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const end = occ.end >= next ? DAY_MINUTES : minuteOf(occ.end);
  return { start, end: Math.max(end, start) };
}

/**
 * `week` is [{ day, events }] for the days of a row. Returns
 * `{ allDayRows, slots, days }`: `allDayRows` fixed rows, then `slots` time
 * rows. Each entry of `days` is `{ lanes, placed: [{ occ, row, span, lane }],
 * marked }` with `row` 0-based over all rows, `span` in rows and `lane`
 * 0-based (all-day events have `lane: null` and span every lane). `over` is
 * true on a short event whose padded height overlaps the next one in its lane.
 *
 * `marks` are extra `{ start, end }` spans (an appointment preview) that the
 * time axis stretches to cover; each day's `marked` lists the ones touching
 * it as `{ mark, row, span }`, clipped to the day like events.
 *
 * `now` (a Date) stretches the axis to cover the current time when it falls in
 * the week; that day gets `now: { row, frac }`, the slot row the time is in and
 * how far into it (0-1). Every other day has `now: null`.
 */
export function layoutWeek(week, marks = [], now = null) {
  const perDay = week.map(({ day, events }) => {
    const allDay = events.filter((o) => o.allDay).sort((a, b) => (a.summary ?? '').localeCompare(b.summary ?? ''));
    const timed = events
      .filter((o) => !o.allDay)
      .map((occ) => ({ occ, ...span(occ, day) }))
      .sort((a, b) => a.start - b.start || b.end - a.end || (a.occ.summary ?? '').localeCompare(b.occ.summary ?? ''));
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    const marked = marks.filter((m) => m.start < next && m.end > day).map((mark) => ({ mark, ...span(mark, day) }));
    const nowMinute = now && now >= day && now < next ? minuteOf(now) : null;
    return { allDay, timed, marked, nowMinute };
  });

  const allDayRows = Math.max(0, ...perDay.map((d) => d.allDay.length));
  const timed = perDay.flatMap((d) => d.timed);
  const marked = perDay.flatMap((d) => d.marked);
  const nowMinutes = perDay.map((d) => d.nowMinute).filter((m) => m !== null);
  if (!timed.length && !marked.length && !nowMinutes.length) {
    return {
      allDayRows,
      slots: 0,
      days: perDay.map((d) => ({ lanes: 1, placed: placeAllDay(d.allDay), marked: [], now: null })),
    };
  }

  const first =
    Math.floor(Math.min(...timed.map((t) => t.start), ...marked.map((m) => m.start), ...nowMinutes) / 60) * 60;
  const last =
    Math.ceil(
      Math.max(
        ...timed.map((t) => Math.max(t.end, t.start + MIN_SLOTS * SLOT_MINUTES)),
        ...marked.map((m) => m.end),
        ...nowMinutes.map((m) => m + 1)
      ) / 60
    ) * 60;
  const toRow = (start, end) => {
    const row = Math.floor((start - first) / SLOT_MINUTES);
    return { row: allDayRows + row, span: Math.max(Math.ceil((end - first) / SLOT_MINUTES) - row, 1) };
  };

  return {
    allDayRows,
    slots: (last - first) / SLOT_MINUTES,
    days: perDay.map((d) => {
      // Lanes are picked by the events' real times, not their drawn heights, so
      // a short event padded to MIN_SLOTS doesn't push the next one aside;
      // instead it overlaps the top of the next event in its lane (`over: true`).
      const laneEnds = []; // minute each lane is free from
      const laneLast = []; // last event placed in each lane
      const placed = d.timed.map(({ occ, start, end }) => {
        const row = Math.floor((start - first) / SLOT_MINUTES);
        const rows = Math.max(Math.ceil((end - first) / SLOT_MINUTES) - row, MIN_SLOTS);
        let lane = laneEnds.findIndex((free) => free <= start);
        if (lane < 0) lane = laneEnds.push(0) - 1;
        const prev = laneLast[lane];
        if (prev && prev.row + prev.span > allDayRows + row) prev.over = true;
        laneEnds[lane] = end;
        laneLast[lane] = { occ, row: allDayRows + row, span: rows, lane };
        return laneLast[lane];
      });
      return {
        lanes: Math.max(1, laneEnds.length),
        placed: [...placeAllDay(d.allDay), ...placed],
        marked: d.marked.map(({ mark, start, end }) => ({ mark, ...toRow(start, end) })),
        now:
          d.nowMinute === null
            ? null
            : {
                row: allDayRows + Math.floor((d.nowMinute - first) / SLOT_MINUTES),
                frac: ((d.nowMinute - first) % SLOT_MINUTES) / SLOT_MINUTES,
              },
      };
    }),
  };
}

function placeAllDay(events) {
  return events.map((occ, i) => ({ occ, row: i, span: 1, lane: null }));
}
