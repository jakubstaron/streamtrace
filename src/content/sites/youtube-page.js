// Runs in the page context (world: MAIN), the only place with access to the YouTube player API (#movie_player).
// Every second it sends youtube.js the state: video id, stream start/end, position in "stream time", whether it's playing.
(() => {
  if (window.__streamtraceYouTubePageInstalled) return;
  window.__streamtraceYouTubePageInstalled = true;

  const SRC_PAGE = 'STREAMTRACE_PAGE';
  const SRC_CS = 'STREAMTRACE_CONTENT';
  const metaCache = new Map(); // videoId -> { startTs, endTs, attempts, pending, fetchedAt }

  let edgeSeen = null; // { videoId, edge, at }: last end of the broadcast read during playback

  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const parseTs = (s) => {
    if (!s) return null;
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t / 1000;
  };

  function onWatchPage() {
    const p = location.pathname;
    return p === '/watch' || p.startsWith('/live/');
  }

  function getPlayer() {
    return document.querySelector('ytd-watch-flexy #movie_player');
  }

  // Fallback source of the stream start/end: the HTML of the video page (when playerResponse has no microformat).
  function fetchMeta(videoId) {
    let m = metaCache.get(videoId);
    if (!m) metaCache.set(videoId, (m = { attempts: 0 }));
    if (m.pending || m.attempts >= 5 || Date.now() - (m.fetchedAt || 0) < 60000) return;
    m.pending = true;
    m.attempts++;
    fetch('/watch?v=' + encodeURIComponent(videoId), { credentials: 'same-origin' })
      .then((r) => r.text())
      .then((html) => {
        const i = html.indexOf('"liveBroadcastDetails":');
        if (i < 0) return;
        const s = html.indexOf('{', i);
        let depth = 0, j = s;
        for (; j < html.length; j++) {
          if (html[j] === '{') depth++;
          else if (html[j] === '}' && --depth === 0) break;
        }
        const o = JSON.parse(html.slice(s, j + 1));
        m.startTs = parseTs(o.startTimestamp) ?? m.startTs;
        m.endTs = parseTs(o.endTimestamp) ?? m.endTs;
      })
      .catch(() => {})
      .finally(() => {
        m.pending = false;
        m.fetchedAt = Date.now();
      });
  }

  function collect() {
    const data = { onWatch: onWatchPage(), hidden: document.hidden };
    if (!data.onWatch) return data;
    const p = getPlayer();
    if (!p || typeof p.getVideoData !== 'function') return data;

    const vd = p.getVideoData() || {};
    const videoId = vd.video_id;
    if (!videoId) return data;

    let pr = null;
    try { pr = p.getPlayerResponse?.(); } catch (_) {}
    if (pr?.videoDetails?.videoId !== videoId) {
      const ip = window.ytInitialPlayerResponse;
      pr = ip?.videoDetails?.videoId === videoId ? ip : null;
    }
    const det = pr?.videoDetails || {};
    const lbd = pr?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;

    const isLive = !!(vd.isLive || det.isLive);
    const isLiveContent = !!(det.isLiveContent || lbd || isLive);
    let startTs = parseTs(lbd?.startTimestamp);
    let endTs = parseTs(lbd?.endTimestamp);
    const cached = metaCache.get(videoId);
    if (cached) {
      startTs = startTs ?? cached.startTs ?? null;
      endTs = endTs ?? cached.endTs ?? null;
    }
    if (isLiveContent && (startTs == null || (!isLive && endTs == null))) fetchMeta(videoId);

    const video = p.querySelector('video');
    const ad = p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
    const state = p.getPlayerState?.(); // 1 = playing, 2 = paused, 3 = buffering, 0 = ended
    const playing = !ad && state === 1 && !!video && !video.paused && !video.seeking && video.readyState >= 2;

    const nowS = Date.now() / 1000;
    let pos = null, method = null;
    if (!ad) {
      const ct = num(p.getCurrentTime?.());
      if (!isLive) {
        // Replay: video time = time since the stream started.
        pos = ct;
        method = 'vod';
      } else if (startTs) {
        const elapsed = nowS - startTs;
        // On a live stream with DVR, YouTube's media time counts from the start of the broadcast.
        if (ct != null && ct >= 0 && ct <= elapsed + 120) {
          pos = ct;
          method = 'media';
        } else {
          // Fallback: distance from the live edge subtracted from the time elapsed since the start.
          let ps = null;
          try { ps = p.getProgressState?.(); } catch (_) {}
          const cur = num(ps?.current) ?? ct;
          const end = num(ps?.seekableEnd) ?? num(p.getDuration?.());
          if (cur != null && end != null) {
            pos = elapsed - Math.max(0, end - cur);
            method = 'edge';
          }
        }
      }
    }

    // Range of YouTube's progress bar converted to stream time (for the markers on the player bar).
    // Replay: 0..length. Live: the player's window (only the end of streams longer than ~12 h). When the broadcaster disabled
    // seeking, YouTube still shows the bar and reports the window, so we return the range then too, with canSeek = false.
    let barStart = null, barEnd = null, canSeek = !isLive;
    if (!ad && pos != null) {
      const ct = num(p.getCurrentTime?.());
      if (!isLive) {
        const d = num(p.getDuration?.());
        if (d > 0) { barStart = 0; barEnd = d; }
      } else if (ct != null) {
        let ps = null;
        try { ps = p.getProgressState?.(); } catch (_) {}
        const s = num(ps?.seekableStart), e = num(ps?.seekableEnd);
        if (s != null && e != null && e - s > 60) {
          const offset = pos - ct; // stream time minus player time (0 for the 'media' method)
          barStart = s + offset;
          barEnd = e + offset;
          canSeek = ps.allowSeeking !== false;
        }
      }
    }

    // End of the broadcast in player time. If the broadcast had gaps, player time stood still while the clock moved on, so this
    // can be much less than "now − start". While paused without seeking the player reports an old end: we keep counting ourselves.
    let liveEdge = null;
    if (isLive && !ad && pos != null) {
      let ps = null;
      try { ps = p.getProgressState?.(); } catch (_) {}
      const e = num(ps?.seekableEnd), ct = num(p.getCurrentTime?.());
      if (playing && e > 0 && ct != null) edgeSeen = { videoId, edge: Math.max(pos, e + pos - ct), at: nowS };
      if (edgeSeen?.videoId === videoId) liveEdge = edgeSeen.edge + (nowS - edgeSeen.at);
    }

    let duration = null;
    if (isLive && startTs) duration = liveEdge ?? nowS - startTs;
    else if (!isLive) {
      const d = num(p.getDuration?.());
      duration = d && d > 0 ? d : startTs && endTs ? endTs - startTs : null;
    }

    Object.assign(data, {
      videoId,
      title: det.title || vd.title || '',
      channel: det.author || vd.author || '',
      channelId: /^UC[\w-]{22}$/.test(det.channelId || '') ? det.channelId : null,
      isLive,
      isLiveContent,
      isUpcoming: !!det.isUpcoming,
      startTs,
      endTs,
      pos: pos != null && pos >= 0 ? pos : null,
      method,
      playing: playing && pos != null,
      ad,
      rate: num(p.getPlaybackRate?.()) || 1,
      duration,
      barStart,
      barEnd,
      canSeek,
      liveEdge,
      behindLive: isLive && pos != null && startTs ? Math.max(0, (liveEdge ?? nowS - startTs) - pos) : null,
      now: Date.now(),
    });
    return data;
  }

  function send() {
    let data;
    try { data = collect(); } catch (e) { data = { onWatch: onWatchPage(), error: String(e) }; }
    window.postMessage({ source: SRC_PAGE, type: 'tick', data }, location.origin);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== SRC_CS) return;
    if (e.data.type === 'seek' && Number.isFinite(e.data.pos)) {
      const p = getPlayer();
      const d = collect();
      if (!p || d.pos == null) return;
      // A relative offset works the same for live and replay.
      p.seekTo(p.getCurrentTime() + (e.data.pos - d.pos), true);
      setTimeout(send, 300);
    }
  });

  document.addEventListener('yt-navigate-finish', () => setTimeout(send, 500));
  document.addEventListener('visibilitychange', send);
  setInterval(send, 1000);
  send();
})();
