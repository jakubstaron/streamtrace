// Shared helpers: operations on [start, end] ranges (stream seconds) and formatting.
(function (g) {
  const MERGE_GAP = 1.5; // breaks shorter than this many seconds are joined

  function normalize(list) {
    const arr = (list || [])
      .filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]))
      .map(([a, b]) => (a <= b ? [a, b] : [b, a]))
      .sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const [a, b] of arr) {
      const last = out[out.length - 1];
      if (last && a <= last[1] + MERGE_GAP) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    return out.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]);
  }

  function total(list) {
    return (list || []).reduce((s, [a, b]) => s + (b - a), 0);
  }

  // a minus b (both normalized)
  function subtract(a, b) {
    const out = [];
    for (const [s, e] of a) {
      let cur = s;
      for (const [bs, be] of b) {
        if (be <= cur) continue;
        if (bs >= e) break;
        if (bs > cur) out.push([cur, bs]);
        cur = Math.max(cur, be);
        if (cur >= e) break;
      }
      if (cur < e) out.push([cur, e]);
    }
    return out;
  }

  // unwatched gaps in [from, to] that are at least minLen long
  function gaps(list, from, to, minLen) {
    const out = [];
    let cur = from;
    for (const [a, b] of list) {
      if (b <= cur) continue;
      if (a >= to) break;
      if (a - cur >= minLen) out.push([cur, a]);
      cur = Math.max(cur, b);
    }
    if (to - cur >= minLen) out.push([cur, to]);
    return out;
  }

  const pad = (n) => String(n).padStart(2, '0');

  // "4h 05m", "25m", "<1m": one time format for the panel and the popup
  function fmtDur(sec) {
    if (!Number.isFinite(sec)) return '–';
    const m = Math.floor(Math.max(0, sec) / 60);
    if (m >= 60) return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
    return sec > 0 && m < 1 ? '<1m' : `${m}m`;
  }

  function fmtClock(ms) {
    return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  // "3 Dec, 12:37" (the year only if it isn't the current one)
  function fmtDateTime(ms) {
    const d = new Date(ms);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
    return `${day}, ${fmtClock(ms)}`;
  }

  // Stream length in seconds (for the bar's scale), based on the saved record.
  // rec.lag: how many seconds stream time is shorter than the clock (broadcast gaps); 0 if there were none.
  function recordTotal(rec, nowMs = Date.now()) {
    if (rec.duration > 0) return rec.duration;
    if (rec.startTs && rec.endTs) return Math.max(0, rec.endTs - rec.startTs - (rec.lag || 0));
    if (rec.startTs) return Math.max(0, nowMs / 1000 - rec.startTs - (rec.lag || 0));
    const all = [...(rec.seen || []), ...(rec.heard || [])];
    return all.reduce((m, [, b]) => Math.max(m, b), 0);
  }

  g.Streamtrace = { normalize, total, subtract, gaps, fmtDur, fmtClock, fmtDateTime, recordTotal };
})(globalThis);
