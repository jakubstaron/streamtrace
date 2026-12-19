// Kick adapter (isolated content script). Everything is read from the page itself, with no Kick API calls:
// - live (kick.com/<channel>): the broadcast start comes from the page's structured data (JSON-LD, BroadcastEvent.startDate);
//   the position comes from the player slider ("Current video time", in ms since the start), and while the controls are
//   hidden, from the <video> element's time plus the last measured offset;
// - replay (kick.com/<channel>/videos/<uuid>): the uuid is a UUIDv7 whose first 48 bits are the broadcast start
//   (it matches the page's uploadDate to the second). The channel and the start link the replay to the record
//   from watching live, and replay time is converted to stream time.
(() => {
  if (window.__streamtraceKickInstalled) return;
  window.__streamtraceKickInstalled = true;

  const L = globalThis.Streamtrace;
  const LIVE_DELAY = 3; // s: the viewer is a few seconds behind the broadcaster
  const RESERVED = new Set(['browse', 'categories', 'category', 'following', 'search', 'settings', 'dashboard',
    'video', 'clips', 'terms-of-service', 'privacy-policy', 'community-guidelines', 'dmca-policy', 'subscriptions',
    'login', 'signup', 'messages', 'notifications']);

  const CHANNEL_TABS = new Set(['about', 'videos', 'clips', 'chat', 'schedule']);

  // ---------- reading the page ----------

  function ldGraph() {
    const out = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const j = JSON.parse(s.textContent);
        out.push(...(j['@graph'] || [j]));
      } catch (_) {}
    }
    return out;
  }

  // Live broadcast start from JSON-LD, only if it is about this channel (data can be stale after in-app navigation).
  function liveInfoFromLd(slug) {
    const g = ldGraph();
    const page = g.find((x) => x['@type'] === 'ProfilePage');
    if (!page || !String(page.url || '').toLowerCase().endsWith('/' + slug)) return null;
    const pubOf = (x) => [].concat(x.publication || []).find((p) => p?.isLiveBroadcast);
    const vid = g.find((x) => x['@type'] === 'VideoObject' && pubOf(x));
    const t = Date.parse(vid ? pubOf(vid).startDate : '');
    if (!Number.isFinite(t)) return null;
    return { startTs: t / 1000, title: vid.name || '', channel: page.mainEntity?.name || '', avatar: imageUrl(page.image) };
  }

  const imageUrl = (img) => {
    const u = typeof img === 'string' ? img : img?.url;
    return /^https:/.test(u || '') ? u : null;
  };

  // Replay avatar: from the page data if present, otherwise this channel's profile picture on the page (alt = channel name).
  function vodAvatar(slug) {
    const g = ldGraph();
    const vid = g.find((x) => x['@type'] === 'VideoObject');
    const fromLd = imageUrl(vid?.creator?.image) || imageUrl(g.find((x) => x['@type'] === 'Person')?.image);
    if (fromLd) return fromLd;
    const img = [...document.querySelectorAll('img[src*="profile_image"]')].find((i) => i.alt.toLowerCase() === slug);
    return img && /^https:/.test(img.src) ? img.src : null;
  }

  // UUIDv7: the first 12 hex digits are milliseconds since 1970.
  function uuidTime(uuid) {
    const hex = uuid.replace(/-/g, '').slice(0, 12);
    const ms = parseInt(hex, 16);
    return /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(uuid) && ms > 1.5e12 && ms < 4e12 ? ms / 1000 : null;
  }

  function seekbar() {
    return document.querySelector('#injected-channel-player [class*="group/seekbar"]');
  }

  // Time slider: values in ms since the start of the stream (live) or of the replay.
  function readSlider() {
    const sl = seekbar()?.querySelector('[role="slider"][aria-valuemax]');
    if (!sl) return null;
    const now = +sl.getAttribute('aria-valuenow'), max = +sl.getAttribute('aria-valuemax');
    return Number.isFinite(now) && Number.isFinite(max) && max > 0 ? { pos: now / 1000, max: max / 1000 } : null;
  }

  let calib = null; // { key, video, offset }: stream position = video.currentTime + offset
  let liveMax = null; // last seen end of the live bar (s since the start)

  function collect() {
    const parts = location.pathname.split('/').filter(Boolean);
    const v = document.querySelector('#video-player');
    if (!v || v.tagName !== 'VIDEO') return null;
    const playing = !v.paused && !v.ended && v.readyState >= 3;
    const now = Date.now() / 1000;
    const base = { site: 'kick', hidden: document.hidden, ad: false, rate: v.playbackRate || 1, isUpcoming: false };

    // replay
    if (parts.length === 3 && parts[1] === 'videos') {
      const slug = parts[0].toLowerCase(), uuid = parts[2];
      const vodStart = uuidTime(uuid);
      if (!vodStart) return null;
      const m = L.findRecordKey(`kick:${slug}`, vodStart);
      if (!m) return null;
      const off = vodStart - m.startTs;
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null;
      return {
        ...base, key: m.key, login: slug, vodId: uuid,
        title: document.querySelector('h1')?.textContent.trim() || '', channel: '',
        isLive: false, isLiveContent: true, startTs: m.startTs,
        pos: v.currentTime + off, playing,
        duration: dur ? dur + off : null, barStart: dur ? off : null, barEnd: dur ? dur + off : null,
        canSeek: true, seekOffset: off, avatar: vodAvatar(slug),
      };
    }

    // live channel; channel tabs (About, Videos, Clips…) keep the player with the broadcast on the page
    const channelPage = parts.length === 1 || (parts.length === 2 && CHANNEL_TABS.has(parts[1]));
    if (channelPage && !RESERVED.has(parts[0].toLowerCase())) {
      const slug = parts[0].toLowerCase();
      const info = liveInfoFromLd(slug);
      if (!info) return null; // offline, or the page data is not about this channel yet
      const m = L.findRecordKey(`kick:${slug}`, info.startTs);
      if (!m) return null;
      const sl = readSlider();
      if (calib && (calib.key !== m.key || calib.video !== v)) calib = null;
      if (sl) {
        calib = { key: m.key, video: v, offset: sl.pos - v.currentTime }; // slider visible: exact position
        liveMax = sl.max;
      } else if (!calib) {
        calib = { key: m.key, video: v, offset: now - m.startTs - LIVE_DELAY - v.currentTime }; // assume the viewer is at the live edge
      }
      const end = Math.max(liveMax || 0, now - m.startTs - LIVE_DELAY);
      return {
        ...base, key: m.key, login: slug, title: info.title, channel: info.channel || slug,
        isLive: true, isLiveContent: true, startTs: m.startTs,
        pos: Math.max(0, v.currentTime + calib.offset), playing,
        barStart: 0, barEnd: end, canSeek: true, seekOffset: calib.offset,
        behindLive: Math.max(0, now - m.startTs - (v.currentTime + calib.offset)), avatar: info.avatar,
      };
    }
    return null;
  }

  const timer = setInterval(() => {
    // Extension reloaded: this script is orphaned. The core removes the panel, we stop the loop.
    if (!L.alive()) {
      clearInterval(timer);
      L.tick({ site: 'kick', key: null });
      return;
    }
    let d = null;
    try { d = collect(); } catch (e) { if (L.alive()) console.warn('[Streamtrace]', e); }
    L.tick(d || { site: 'kick', key: null });
  }, 1000);

  // ---------- UI on the Kick page ----------

  // Kick removes the player controls from the DOM while hidden and adds them back on hover: redraw the layer right away.
  let last = null; // last renderBar arguments
  let queued = false;
  new MutationObserver(() => {
    if (queued || !last) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const sb = seekbar();
      if (last && sb && !sb.querySelector('.streamtrace-kbar')) paint(...last);
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  function paint(d, seen, dotSeen) {
    const sb = seekbar();
    const track = sb?.querySelector('span[data-orientation] > span[data-orientation]');
    if (!track) return;
    const sl = readSlider();
    // Bar range in stream time: live is 0..slider end, a replay is offset..offset + length.
    const cA = d.isLive ? 0 : d.barStart;
    const cB = d.isLive ? (sl ? sl.max : d.barEnd) : d.barEnd;
    let layer = track.querySelector(':scope > .streamtrace-kbar');
    if (!layer) {
      layer = L.h('div', { class: 'streamtrace-kbar' });
      track.append(layer);
    }
    sb.classList.add('streamtrace-kick-on'); // the played part of Kick's bar is green (brand color), so we neutralize it
    sb.classList.toggle('streamtrace-dot-seen', dotSeen);
    L.paintSegments(layer, seen, cA, cB);
  }

  function clearBar() {
    last = null;
    document.querySelectorAll('.streamtrace-kbar').forEach((el) => el.remove());
    document.querySelectorAll('.streamtrace-kick-on').forEach((el) => el.classList.remove('streamtrace-kick-on', 'streamtrace-dot-seen'));
  }

  L.site = {
    video: () => document.querySelector('#video-player'),

    // The panel goes below the block with the title and channel (under the player). When live, that block is in
    // #channel-content (a narrow and a wide version, one of them shown); in a replay, in the column under the player.
    // #channel-masthead-- is an ad slot, not the channel header, so we skip it.
    mount(root) {
      const live = document.getElementById('channel-content');
      const box = live || document.querySelector('#injected-channel-player')?.parentElement?.parentElement?.children[1];
      if (!box) return false;
      const withTitle = [...box.children].filter((k) => k !== root && k.querySelector('h1'));
      const anchor = live ? withTitle[withTitle.length - 1] : withTitle[0];
      if (!anchor) return false;
      if (anchor.nextElementSibling !== root) anchor.after(root);
      // Kick has no class for its theme: check how bright the page background is
      const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/\d+/g) || [255, 255, 255]).map(Number);
      root.classList.toggle('streamtrace-dark', r * 0.3 + g * 0.59 + b * 0.11 < 128);
      return true;
    },

    renderBar(d, seen, dotSeen) {
      last = [d, seen, dotSeen];
      paint(d, seen, dotSeen);
    },

    clearBar,

    seek(pos, d) {
      const v = document.querySelector('#video-player');
      if (v && d?.seekOffset != null) v.currentTime = Math.max(0, pos - d.seekOffset);
    },
  };
})();
