/**
 * Bookmarklet that runs on the MyTime (UKG) schedule page: clicks "Load more"
 * until every week is showing, then copies the schedule text to the clipboard
 * for pasting into the MyTime panel.
 *
 * `run` executes inside MyTime's page, not this app, so it must be fully
 * self-contained: no imports and no references to anything outside its body.
 */
function run() {
  if (window.__mytimeCopyRunning) return;
  window.__mytimeCopyRunning = true;

  const VERSION = 3; // bump when changing, so logs show which bookmark ran
  const LOAD_MORE = /^load\s*more$/i;
  const SHIFT = /\d{1,2}:\d{2}\s*[AP]M\s*-\s*\d{1,2}:\d{2}\s*[AP]M/gi;
  const MAX_CLICKS = 20;
  const WAIT_MS = 3000;
  // A click that adds no shifts may just be an empty week, so only stop after
  // this many in a row.
  const MAX_EMPTY_LOADS = 2;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let box = null;

  // The schedule may live in a same-origin iframe, so search those too.
  const docs = () => {
    const out = [document];
    for (const f of document.querySelectorAll('iframe')) {
      try {
        if (f.contentDocument) out.push(f.contentDocument);
      } catch (e) {
        /* cross-origin frame */
      }
    }
    return out;
  };
  // The page has two "Load more" controls: one under the month grid and one
  // at the bottom of the shift list, which is the one that loads future
  // weeks. They aren't necessarily <button>s, so match any element whose text
  // is exactly "Load more". Document order puts the bottom one last, and its
  // innermost element after its ancestors.
  const findLoadMore = () => {
    let last = null;
    for (const d of docs()) {
      for (const el of d.body.querySelectorAll('*')) {
        if (box && box.contains(el)) continue;
        // Cheap textContent check first; innerText (visible text only) forces layout.
        if (!/load\s*more/i.test(el.textContent || '')) continue;
        if (!LOAD_MORE.test((el.innerText || '').trim()) || !el.getClientRects().length) continue;
        if (el.closest('button')?.disabled) continue;
        last = el;
      }
    }
    return last;
  };
  // Some frameworks listen for pointer/mouse events rather than click.
  const press = (el) => {
    el.scrollIntoView({ block: 'center' });
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
  };
  const scheduleText = () =>
    docs()
      .map((d) => {
        if (box) box.hidden = true;
        const t = d.body?.innerText || '';
        if (box) box.hidden = false;
        return t;
      })
      .join('\n')
      .trim();
  const shiftCount = () => (scheduleText().match(SHIFT) || []).length;

  box = document.createElement('div');
  box.style.cssText =
    'position:fixed;top:12px;right:12px;z-index:2147483647;max-width:320px;padding:12px 14px;' +
    'background:#fff;color:#111;border:1px solid #888;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25);' +
    'font:14px system-ui,sans-serif;display:flex;flex-direction:column;gap:8px;';
  const msg = document.createElement('div');
  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
  const button = (label, onClick) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:4px 10px;border:1px solid #888;border-radius:6px;background:#f4f4f4;cursor:pointer;font:inherit;';
    b.onclick = onClick;
    actions.appendChild(b);
    return b;
  };
  const close = () => {
    box.remove();
    window.__mytimeCopyRunning = false;
  };
  button('Close', close);
  box.append(msg, actions);
  document.body.appendChild(box);

  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  };

  (async () => {
    const startShifts = shiftCount();
    let clicks = 0;
    let emptyLoads = 0;
    let stopReason = 'no "Load more" button found';
    while (clicks < MAX_CLICKS) {
      const btn = findLoadMore();
      if (!btn) {
        if (clicks) stopReason = '"Load more" went away';
        break;
      }
      clicks += 1;
      const before = shiftCount();
      msg.textContent = `Pressing Load more (${clicks})… ${before} shifts so far`;
      press(btn);
      // Wait for more shifts to render. Once some appear, keep waiting until
      // the count holds steady, in case they arrive in pieces.
      let after = before;
      for (let waited = 0; waited < WAIT_MS; waited += 250) {
        await sleep(250);
        const now = shiftCount();
        if (now > before && now === after) break;
        after = now;
      }
      if (after > before) {
        emptyLoads = 0;
      } else if (++emptyLoads >= MAX_EMPTY_LOADS) {
        stopReason = 'Load more stopped adding shifts';
        break;
      }
      await sleep(300);
    }
    if (clicks >= MAX_CLICKS) stopReason = `stopped after ${MAX_CLICKS} presses`;

    const total = shiftCount();
    const summary =
      `Pressed Load more ${clicks}×; ${total - startShifts} more shifts loaded (${total} total). ` +
      `Stopped: ${stopReason}.`;
    // Carried along in the copied text so the app can log how the copy went.
    const text = `${scheduleText()}\n\n[MyTime bookmarklet v${VERSION}] ${summary}`;
    const done = () => {
      msg.textContent = `${summary} Copied — paste into the MyTime box in your calendar app.`;
    };
    // The click that started this has usually expired by now, and browsers
    // only allow clipboard writes during a click, so fall back to a button.
    if (await copy(text)) return done();
    msg.textContent = summary;
    const copyBtn = button('Copy schedule', async () => {
      if (await copy(text)) done();
      else msg.textContent = 'Copy was blocked. Select the schedule and press Ctrl+C instead.';
    });
    actions.insertBefore(copyBtn, actions.firstChild);
  })();
}

/** Matches the summary line the bookmarklet appends to the copied text. */
export const BOOKMARKLET_SUMMARY_RE = /^\[MyTime bookmarklet.*$/m;

/** The `javascript:` URL to save as a bookmark. */
export const MYTIME_BOOKMARKLET_HREF = `javascript:${encodeURIComponent(`(${run.toString()})()`)}`;
