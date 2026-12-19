// Twitch adapter (isolated content script). Everything is read from the page itself, with no Twitch API calls:
// - live: the uptime counter (.live-time) gives the stream start; position = now − start − delay,
//   because a regular Twitch viewer is always at the live edge (no rewinding);
// - replay (twitch.tv/videos/<id>): the preview URLs the player loads anyway look like
//   .../<hash>_<login>_<broadcast id>_<start as unix seconds>/storyboards/<video id>-...; the login and the start
//   link the replay to the record from watching live, and replay time is converted to stream time.
(() => {
  if (window.__streamtraceTwitchInstalled) return;
  window.__streamtraceTwitchInstalled = true;

  const L = globalThis.Streamtrace;
  const LIVE_DELAY = 3; // s: the viewer is a few seconds behind the broadcaster
  const MATCH_S = 180; // the same stream if the starts differ by less than 3 min
  const RESERVED = new Set(['directory', 'videos', 'settings', 'search', 'following', 'subscriptions', 'inventory',
    'wallet', 'drops', 'downloads', 'jobs', 'p', 'turbo', 'prime', 'store', 'messages', 'friends', 'moderator',
    'popout', 'embed', 'payments', 'u', 'login', 'signup']);
  const AD_SEL = '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"], [data-test-selector="ad-banner-default-text"]';

  // ---------- replay data from preview URLs ----------

  const vodInfo = new Map(); // video id -> { login, startTs }
  const STORYBOARD = /\/[0-9a-f]+_([a-z0-9_]+)_\d+_(\d{9,11})\/storyboards\/(\d+)-/i;
  const THUMB = /\/[0-9a-f]+_([a-z0-9_]+)_\d+_(\d{9,11})\/+thumb\//i;

  function noteUrl(u) {
    const m = STORYBOARD.exec(u);
    if (m) vodInfo.set(m[3], { login: m[1].toLowerCase(), startTs: +m[2] });
  }
  try {
    performance.getEntriesByType('resource').forEach((e) => noteUrl(e.name));
    new PerformanceObserver((list) => list.getEntries().forEach((e) => noteUrl(e.name)))
      .observe({ type: 'resource', buffered: true });
  } catch (_) {}

  // Fallback: thumbnails in the video list (a /videos/<id> link with an image that uses the same URL pattern).
  function vodFromThumbs(id) {
    for (const a of document.querySelectorAll(`a[href^="/videos/${id}"]`)) {
      const m = THUMB.exec(a.querySelector('img')?.src || '');
      if (m) return { login: m[1].toLowerCase(), startTs: +m[2] };
    }
    return null;
  }

  // ---------- reading the page ----------

  let liveStart = null; // { login, startTs } of the current broadcast

  function readUptime() {
    const el = document.querySelector('.live-time');
    const m = /(\d+):(\d{2}):(\d{2})|(\d+):(\d{2})/.exec(el?.textContent || '');
    if (!m) return null;
    return m[1] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[4] * 60 + +m[5];
  }

  function textOf(sel) {
    return document.querySelector(sel)?.textContent.trim() || '';
  }

  function collect() {
    const parts = location.pathname.split('/').filter(Boolean);
    const v = document.querySelector('[data-a-target="video-player"] video') || document.querySelector('video');
    const ad = !!document.querySelector(AD_SEL);
    const playing = !!v && !v.paused && !v.ended && v.readyState >= 3 && !ad;
    const now = Date.now() / 1000;
    const base = { site: 'twitch', hidden: document.hidden, ad, rate: v?.playbackRate || 1, isUpcoming: false };
    const title = textOf('[data-a-target="stream-title"]') || document.title.replace(/ - Twitch$/, '');

    // replay
    if (parts[0] === 'videos' && /^\d+$/.test(parts[1] || '')) {
      const vodId = parts[1];
      const info = vodInfo.get(vodId) || vodFromThumbs(vodId);
      if (!info) return null;
      const m = L.findRecordKey(`twitch:${info.login}`, info.startTs);
      if (!m) return null;
      const off = info.startTs - m.startTs; // offset of the replay from the record's timeline
      const dur = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null;
      return {
        ...base, key: m.key, login: info.login, vodId, title,
        channel: textOf('.channel-info-content h1') || info.login,
        isLive: false, isLiveContent: true, startTs: m.startTs,
        pos: v ? v.currentTime + off : null, playing,
        duration: dur ? dur + off : null, barStart: dur ? off : null, barEnd: dur ? dur + off : null,
        canSeek: !!v, vodOffset: off, avatar: avatarOf(info.login), thumbUrl: vodThumb(vodId),
      };
    }

    // live channel
    if (parts.length === 1 && !RESERVED.has(parts[0].toLowerCase())) {
      const login = parts[0].toLowerCase();
      const up = readUptime();
      if (up != null) {
        const s = now - up;
        if (!liveStart || liveStart.login !== login || Math.abs(liveStart.startTs - s) > MATCH_S) liveStart = { login, startTs: s };
      } else if (liveStart?.login !== login) {
        liveStart = null;
      }
      if (!liveStart || !v) return null; // offline, or the start is not known yet
      const m = L.findRecordKey(`twitch:${login}`, liveStart.startTs);
      if (!m) return null;
      return {
        ...base, key: m.key, login, title,
        channel: textOf('.channel-info-content h1') || login,
        isLive: true, isLiveContent: true, startTs: m.startTs,
        pos: Math.max(0, now - m.startTs - LIVE_DELAY), playing,
        barStart: null, barEnd: null, canSeek: false, behindLive: LIVE_DELAY, avatar: avatarOf(login),
      };
    }
    return null;
  }

  // Channel avatar from the block under the player; only if its alt is this very channel (after in-app navigation
  // the previous one can linger for a moment).
  function avatarOf(login) {
    const img = document.querySelector('#live-channel-stream-information img.tw-image-avatar');
    return img && img.alt.toLowerCase() === login && /^https:/.test(img.src) ? img.src : null;
  }

  // Replay thumbnail from the page metadata (Twitch serves a "_404" placeholder while the video is still processing).
  function vodThumb(vodId) {
    const url = document.querySelector('meta[property="og:url"]')?.content || '';
    const img = document.querySelector('meta[property="og:image"]')?.content || '';
    return new RegExp(`/videos/${vodId}(\\D|$)`).test(url) && /^https:/.test(img) && !/\/_404\//.test(img) ? img : null;
  }

  const timer = setInterval(() => {
    // Extension reloaded: this script is orphaned. The core removes the panel, we stop the loop.
    if (!L.alive()) {
      clearInterval(timer);
      L.tick({ site: 'twitch', key: null });
      return;
    }
    let d = null;
    try { d = collect(); } catch (e) { if (L.alive()) console.warn('[Streamtrace]', e); }
    L.tick(d || { site: 'twitch', key: null });
  }, 1000);

  // ---------- UI on the Twitch page ----------

  function clearBar() {
    document.querySelectorAll('.streamtrace-tbar').forEach((el) => el.remove());
  }

  L.site = {
    video: () => document.querySelector('[data-a-target="video-player"] video') || document.querySelector('video'),

    // The panel goes below the section with the title and channel (under the player).
    mount(root) {
      const info = document.querySelector('#live-channel-stream-information');
      if (!info) return false;
      if (info.nextElementSibling !== root) info.after(root);
      return true;
    },

    // Green parts on the replay bar (Twitch has no bar when live).
    renderBar(d, seen) {
      const bar = document.querySelector('[data-a-target="player-seekbar"] .seekbar-bar');
      if (!bar) return clearBar();
      let layer = bar.querySelector(':scope > .streamtrace-tbar');
      if (!layer) {
        layer = L.h('div', { class: 'streamtrace-tbar' });
        bar.append(layer);
      }
      L.paintSegments(layer, seen, d.barStart, d.barEnd);
    },

    clearBar,

    seek(pos, d) {
      const v = document.querySelector('[data-a-target="video-player"] video') || document.querySelector('video');
      if (v && d?.vodOffset != null) v.currentTime = Math.max(0, pos - d.vodOffset);
    },
  };
})();
