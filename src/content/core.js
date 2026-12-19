// Core (isolated content script, shared by all sites): saves watched parts to chrome.storage.local and draws
// the panel. Playback data comes from a site adapter (sites/youtube.js, twitch.js, kick.js) through Streamtrace.tick(d).
// The adapter also registers everything page-specific in Streamtrace.site: where the panel goes, the player bar, seeking.
// Only streams watched live are tracked; a finished stream you never saw live is ignored.
(() => {
  if (window.__streamtraceCoreInstalled) return;
  window.__streamtraceCoreInstalled = true;

  const L = globalThis.Streamtrace;
  const SESSION_IDLE_MS = 10 * 60 * 1000; // a break longer than 10 min starts a new visit
  const SESSION_RESUME_MS = 3 * 60 * 1000; // reloading the page within 3 min continues the same visit
  const LAG_MIN_S = 120; // the clock is ahead of stream time by more than this: the broadcast had gaps
  const MIN_GAP = 15; // gaps shorter than 15 s don't count as "unwatched"
  const site = () => L.site || {};

  let rec = null; // record of the current stream
  let recKey = null; // storage key, e.g. "stream:<YouTube id>" or "twitch:<login>:<start>"
  let dirty = false;
  let prev = null; // previous playback sample { pos, wall }
  let session = null;
  let lastData = null;
  let dead = false; // extension context invalidated (e.g. the extension was reloaded)
  let collapsed = true; // the panel starts collapsed

  // Settings from the popup: the main switch and one per platform. Off means no tracking, no panel
  // and no green bar; saved data stays.
  let settings = { enabled: true, platforms: {} };
  const enabledFor = (siteName) => settings.enabled !== false && settings.platforms?.[siteName] !== false;
  try {
    chrome.storage.local.get('settings').then((g) => { if (g.settings) settings = g.settings; }).catch(() => {});
  } catch (_) {}

  // ---------- saving ----------

  function newRecord(key, d) {
    return { v: 2, key, site: d?.site || null, videoId: d?.videoId || null, login: d?.login || null, vodId: null,
      title: '', channel: '', startTs: null, endTs: null, duration: null,
      status: null, seen: [], sessions: [], createdAt: Date.now(), updatedAt: Date.now() };
  }

  // Older versions kept "heard" (played in the background) separately; now it simply counts as watched.
  function seenOf(r) {
    return L.normalize([...(r.seen || []), ...(r.heard || [])]);
  }

  const watchedLive = (r) => !!r && (r.sessions || []).some((s) => s.live);

  // After the extension is reloaded or updated, the script in an open tab is orphaned: it can no longer reach
  // chrome.storage. We then remove the panel and the bar and stop (until the page is refreshed).
  const contextAlive = () => {
    try { return !!chrome.runtime?.id; } catch (_) { return false; }
  };
  function shutdown() {
    if (dead) return;
    dead = true;
    clearInterval(saveTimer);
    ui.root?.remove();
    site().clearBar?.();
  }
  L.alive = () => !dead && contextAlive();

  function handleError(e) {
    if (/context invalidated/i.test(String(e && e.message)) || !contextAlive()) shutdown();
  }

  async function save() {
    if (dead || !rec || !dirty) return;
    dirty = false;
    const key = rec.key;
    try {
      // Merge with what is already stored (e.g. the same stream open in another tab).
      const got = await chrome.storage.local.get(key);
      const ext = got[key];
      if (ext) {
        rec.seen = L.normalize([...seenOf(ext), ...rec.seen]);
        const byId = new Map((ext.sessions || []).map((s) => [s.id, s]));
        for (const s of rec.sessions) byId.set(s.id, s); // our objects (same references) win
        rec.sessions = [...byId.values()].sort((a, b) => a.join - b.join);
        rec.createdAt = Math.min(rec.createdAt, ext.createdAt || rec.createdAt);
        rec.vodId = rec.vodId || ext.vodId || null;
        rec.thumb = rec.thumb || ext.thumb || null;
        rec.avatar = rec.avatar || ext.avatar || null;
        rec.thumbUrl = rec.thumbUrl || ext.thumbUrl || null;
        rec.channelUrl = rec.channelUrl || ext.channelUrl || null;
      }
      rec.updatedAt = Date.now();
      await chrome.storage.local.set({ [key]: rec });
    } catch (e) {
      dirty = true;
      handleError(e);
    }
  }

  async function switchRecord(key, d) {
    await save();
    rec = null;
    recKey = key;
    prev = null;
    session = null;
    collapsed = true;
    try {
      const got = await chrome.storage.local.get(key);
      if (recKey !== key) return;
      rec = got[key] || newRecord(key, d);
      rec.key = key;
      rec.site = rec.site || d.site || 'youtube';
      rec.seen = seenOf(rec);
      delete rec.heard;
      rec.sessions = rec.sessions || [];
      const last = rec.sessions[rec.sessions.length - 1];
      if (last && Date.now() - last.last < SESSION_RESUME_MS) session = last;
    } catch (e) {
      handleError(e);
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.settings) settings = changes.settings.newValue || { enabled: true, platforms: {} };
      if (!recKey) return;
      const c = changes[recKey];
      if (c && c.newValue === undefined) {
        // Removed from the popup: start from scratch.
        rec = newRecord(recKey, lastData);
        session = null;
        prev = null;
        dirty = false;
        if (lastData) render(lastData);
      }
    });
  } catch (e) {
    handleError(e);
  }

  const saveTimer = setInterval(save, 5000);
  document.addEventListener('visibilitychange', () => document.hidden && save());
  window.addEventListener('pagehide', save);

  // ---------- tracking ----------

  // d: { key, site, videoId?, login?, vodId?, title, channel, isLive, isLiveContent, isUpcoming, startTs, endTs,
  //      pos (seconds since the stream started), playing, ad, rate, duration, barStart, barEnd, behindLive, canSeek,
  //      liveEdge? (end of the live broadcast in stream time) }
  function onTick(d) {
    if (dead) return;
    lastData = d;
    if (!d || !d.key || !d.isLiveContent || !enabledFor(d.site)) {
      prev = null;
      hideUI();
      if (recKey && (!d || d.key !== recKey)) {
        save();
        rec = null;
        recKey = null;
      }
      return;
    }
    if (recKey !== d.key) {
      hideUI();
      switchRecord(d.key, d);
      return;
    }
    if (!rec) return;

    // A finished (or scheduled) stream you didn't watch live: save nothing, show nothing.
    if (!d.isLive && !watchedLive(rec)) {
      prev = null;
      hideUI();
      return;
    }

    // metadata
    if (d.title) rec.title = d.title;
    if (d.channel) rec.channel = d.channel;
    if (d.login) rec.login = d.login;
    if (d.vodId) rec.vodId = d.vodId;
    if (d.avatar) rec.avatar = d.avatar;
    if (d.thumbUrl) rec.thumbUrl = d.thumbUrl;
    if (d.channelUrl) rec.channelUrl = d.channelUrl;
    if (d.startTs && !(rec.site !== 'youtube' && rec.startTs)) rec.startTs = d.startTs; // Twitch/Kick: the first reading fixes the start (the record's timeline)
    if (d.endTs) rec.endTs = d.endTs;
    if (!d.isLive && d.duration > 0) rec.duration = d.duration;
    // Broadcast gaps: how much shorter stream time is than the clock (small differences are ordinary latency).
    const lag = !d.startTs ? null
      : d.isLive ? (d.liveEdge != null ? Date.now() / 1000 - d.startTs - d.liveEdge : null)
      : d.endTs && d.duration > 0 ? d.endTs - d.startTs - d.duration : null;
    if (lag != null) rec.lag = lag > LAG_MIN_S ? Math.round(lag) : 0;
    rec.status = d.isUpcoming ? 'upcoming' : d.isLive ? 'live' : 'ended';

    const now = Date.now();
    if (d.playing && d.pos != null && !d.isUpcoming) {
      let added = 0;
      if (prev) {
        const dt = (now - prev.wall) / 1000;
        const dp = d.pos - prev.pos;
        // Continuous playback: the position moved by roughly the time that passed (× speed).
        if (dp > 0 && dp <= dt * Math.max(1, d.rate || 1) + 3) {
          rec.seen = L.normalize([...rec.seen, [prev.pos, d.pos]]);
          added = dp;
        }
      }
      prev = { pos: d.pos, wall: now };

      if (!session || now - session.last > SESSION_IDLE_MS) {
        session = {
          id: Math.random().toString(36).slice(2) + now.toString(36),
          join: now, last: now, joinPos: d.pos, lastPos: d.pos,
          live: !!d.isLive, joinBehind: d.isLive ? d.behindLive ?? null : null, watched: 0,
        };
        rec.sessions.push(session);
      }
      session.last = now;
      session.lastPos = d.pos;
      session.watched += added;
      dirty = true;
      maybeCaptureThumb(d);
    } else {
      prev = null;
    }
    render(d);
  }

  // Thumbnail for the popup list: YouTube thumbnails have fixed URLs (the popup builds them from the video id). For Twitch
  // and Kick we save a single player frame after a few seconds of playback (never during an ad).
  // As a fallback the adapter provides d.thumbUrl: the replay thumbnail shown by the page itself.
  function maybeCaptureThumb(d) {
    if (rec.thumb || rec.site === 'youtube' || d.ad || (session?.watched || 0) < 3) return;
    const v = site().video?.();
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    try {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 180;
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      rec.thumb = c.toDataURL('image/jpeg', 0.7);
    } catch (_) {
      rec.thumb = 'none'; // cross-origin image (tainted canvas): fall back to d.thumbUrl or the logo
    }
  }

  L.tick = (d) => {
    if (dead) return;
    if (!contextAlive()) return shutdown();
    try { onTick(d); } catch (err) { handleError(err); if (!dead) console.warn('[Streamtrace]', err); }
  };

  function seekTo(pos) {
    if (lastData?.canSeek) site().seek?.(pos, lastData);
  }

  // ---------- UI ----------

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const c of children) if (c != null) el.append(c);
    return el;
  }
  L.h = h;

  const ui = {};

  function buildUI() {
    ui.badge = h('span', { class: 'streamtrace-badge' });
    ui.stat = h('span', { class: 'streamtrace-stat' });
    ui.btnNext = h('button', { class: 'streamtrace-btn', text: '⏭ Next unwatched part', title: 'Jump to the next part of the stream you haven\'t watched',
      onclick: jumpNextGap });
    ui.btnToggle = h('button', { class: 'streamtrace-btn streamtrace-icon' }); // handled by the click listener on the whole panel (below)

    ui.segs = h('div', { class: 'streamtrace-segs' });
    ui.cursor = h('div', { class: 'streamtrace-cursor' });
    ui.tip = h('div', { class: 'streamtrace-tip' });
    ui.bar = h('div', { class: 'streamtrace-bar' }, ui.segs, ui.cursor, ui.tip);
    ui.bar.addEventListener('mousemove', onBarHover);
    ui.bar.addEventListener('mouseleave', () => (ui.tip.style.display = 'none'));
    ui.bar.addEventListener('click', (e) => {
      const t = barTime(e);
      if (t != null) seekTo(t);
    });
    ui.start = h('span');
    ui.total = h('span');

    ui.body = h('div', { class: 'streamtrace-body' }, ui.bar,
      h('div', { class: 'streamtrace-foot' }, ui.start, ui.total));
    ui.root = h('div', { id: 'streamtrace-panel' },
      h('div', { class: 'streamtrace-top' }, ui.badge,
        ui.stat,
        h('span', { class: 'streamtrace-grow' }), ui.btnNext, ui.btnToggle),
      ui.body);
    // The whole panel toggles the timeline; only the buttons and the bar itself (seeking) have their own actions.
    ui.root.addEventListener('click', (e) => {
      const own = e.target.closest('button, .streamtrace-bar');
      if (own && own !== ui.btnToggle) return;
      if (window.getSelection()?.toString()) return; // selecting text is not a click
      collapsed = !collapsed;
      if (lastData) render(lastData);
    });
  }

  function hideUI() {
    if (ui.root) ui.root.style.display = 'none';
    site().clearBar?.();
  }

  function currentTotal(d) {
    if (d.isLive && d.startTs) return Math.max(1, Date.now() / 1000 - d.startTs - (rec.lag || 0));
    return Math.max(1, d.duration || L.recordTotal(rec));
  }

  // " · 14:05" for a point in the stream, or with the date if the stream ran past midnight: " · 5 Dec, 03:40".
  // After a broadcast gap we can't tell when it happened, so no clock time is shown.
  function clockAt(t, total) {
    if (!rec.startTs || rec.lag) return '';
    const ms = (s) => (rec.startTs + s) * 1000;
    const oneDay = new Date(ms(0)).toDateString() === new Date(ms(total)).toDateString();
    return ' · ' + (oneDay ? L.fmtClock : L.fmtDateTime)(ms(t));
  }

  function barTime(e) {
    if (!lastData) return null;
    const r = ui.bar.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return f * currentTotal(lastData);
  }

  function onBarHover(e) {
    const t = barTime(e);
    if (t == null || !rec) return;
    const r = ui.bar.getBoundingClientRect();
    ui.tip.textContent = L.fmtDur(t) + clockAt(t, currentTotal(lastData));
    ui.tip.style.display = 'block';
    const half = ui.tip.offsetWidth / 2; // keep the tooltip within the bar
    ui.tip.style.left = Math.min(r.width - half, Math.max(half, e.clientX - r.left)) + 'px';
  }

  // The nearest gap that starts after the current position (skipping the one you are in).
  function jumpNextGap() {
    if (!rec || !lastData) return;
    const all = L.gaps(rec.seen, 0, currentTotal(lastData), MIN_GAP);
    const pos = lastData.pos;
    const g = pos != null ? all.find(([a]) => a > pos + 2) : all[0];
    if (!g) {
      flash(all.length ? 'Nothing unwatched ahead' : 'All caught up 🎉');
      return;
    }
    seekTo(Math.max(0, g[0] - 1));
  }

  let flashUntil = 0;
  function flash(msg) {
    flashUntil = Date.now() + 2500;
    ui.stat.textContent = msg;
  }

  // Live: "You've watched 25m". Ended: how much you saw live (without what you caught up on in the replay).
  function renderStat(status, seen) {
    const all = L.total(seen);
    ui.stat.textContent = '';
    if (status !== 'ended') {
      ui.stat.append("You've watched ", h('b', { text: L.fmtDur(all) }));
      return;
    }
    // Time from visits that started live (watching through to the end of the broadcast counts too).
    const live = Math.min(all, rec.sessions.filter((x) => x.live).reduce((n, x) => n + (x.watched || 0), 0));
    ui.stat.append('You watched ', h('b', { text: L.fmtDur(live) }), ' live');
  }

  function render(d) {
    if (!rec) return;
    if (!ui.root) buildUI();
    if (!site().mount?.(ui.root)) return;
    ui.root.style.display = '';

    const total = currentTotal(d);
    const seen = rec.seen;

    const status = d.isUpcoming ? 'upcoming' : d.isLive ? 'live' : 'ended';
    ui.badge.className = 'streamtrace-badge streamtrace-' + status;
    ui.badge.textContent = { live: '● WATCHING', ended: 'STREAM ENDED', upcoming: 'UPCOMING' }[status];
    ui.badge.title = { live: 'Live stream: the parts you watch are being saved', ended: 'The stream is over; green marks what you watched', upcoming: '' }[status];
    if (Date.now() > flashUntil) renderStat(status, seen);
    ui.btnNext.style.display = d.canSeek && !d.isLive ? '' : 'none'; // only after the stream has ended (in the replay)
    ui.btnToggle.textContent = collapsed ? '▾' : '▴';
    ui.btnToggle.title = collapsed ? 'Show timeline' : 'Hide timeline';
    ui.btnToggle.setAttribute('aria-expanded', String(!collapsed));
    ui.root.classList.toggle('streamtrace-collapsed', collapsed);
    ui.bar.classList.toggle('streamtrace-noseek', !d.canSeek);

    // Player dot: always green when live; in a replay, green over a part you watched earlier.
    // We check just ahead of the dot: the part being added right now ends exactly at it.
    const p = d.pos;
    const dotSeen = d.isLive || (p != null && seen.some(([a, b]) => p + 0.5 >= a && p + 0.5 <= b));
    if (d.ad || d.barStart == null || d.barEnd == null || d.barEnd <= d.barStart) site().clearBar?.();
    else site().renderBar?.(d, seen, dotSeen);
    if (collapsed) return;

    // timeline (only when expanded)
    ui.segs.textContent = '';
    for (const [a, b] of seen) {
      const el = document.createElement('div');
      el.className = 'streamtrace-seg';
      el.style.left = (a / total) * 100 + '%';
      el.style.width = Math.max(0.15, ((b - a) / total) * 100) + '%';
      ui.segs.append(el);
    }
    ui.cursor.style.display = d.pos != null ? '' : 'none';
    if (d.pos != null) ui.cursor.style.left = Math.min(100, (d.pos / total) * 100) + '%';
    ui.start.textContent = rec.startTs && !d.isUpcoming ? 'Started ' + L.fmtDateTime(rec.startTs * 1000) : '';
    ui.total.textContent = L.fmtDur(total);
  }

  // Twitch and Kick have no permanent broadcast id in the URL, so the record key is "<site>:<channel>:<start in s>".
  // The start read from the page can be off by a few seconds (or the replay starts slightly later), so we look for a saved
  // record of this channel that starts within 3 min. Returns { key, startTs }, or null while still searching.
  const MATCH_S = 180;
  const keyCache = new Map();
  const keyPending = new Set();
  L.findRecordKey = (prefix, startTs) => {
    if (!L.alive()) return null;
    const ck = prefix + ':' + Math.round(startTs / MATCH_S);
    const hit = keyCache.get(ck);
    if (hit) return hit;
    if (!keyPending.has(ck)) {
      keyPending.add(ck);
      chrome.storage.local.get(null).then((all) => {
        let best = null;
        for (const [k, r] of Object.entries(all)) {
          if (!k.startsWith(prefix + ':') || !r?.startTs) continue;
          const diff = Math.abs(r.startTs - startTs);
          if (diff < MATCH_S && (!best || diff < best.diff)) best = { key: k, startTs: r.startTs, diff };
        }
        keyCache.set(ck, best || { key: `${prefix}:${Math.round(startTs)}`, startTs: Math.round(startTs) });
      }).catch(handleError).finally(() => keyPending.delete(ck));
    }
    return null;
  };

  // Shared drawing of green parts in a layer inside the player bar.
  // layer: an element spanning the full width of the bar section that covers stream time [cA, cB].
  L.paintSegments = (layer, seen, cA, cB) => {
    layer.textContent = '';
    for (let [a, b] of seen) {
      a = Math.max(a, cA); // skip parts outside the bar's range (e.g. before the DVR window)
      b = Math.min(b, cB);
      if (b <= a) continue;
      const el = document.createElement('div');
      el.style.left = ((a - cA) / (cB - cA)) * 100 + '%';
      el.style.width = ((b - a) / (cB - cA)) * 100 + '%';
      layer.append(el);
    }
  };
})();
