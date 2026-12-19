// YouTube adapter (isolated content script). Playback data arrives every second from youtube-page.js (page world);
// here we add the record key and pass it on to the core (core.js) through Streamtrace.tick.
(() => {
  if (window.__streamtraceYouTubeInstalled) return;
  window.__streamtraceYouTubeInstalled = true;

  const L = globalThis.Streamtrace;

  window.addEventListener('message', function onMsg(e) {
    if (!L.alive()) {
      window.removeEventListener('message', onMsg); // extension reloaded: orphaned script
      L.tick({ site: 'youtube', key: null });
      return;
    }
    if (e.source !== window || !e.data || e.data.source !== 'STREAMTRACE_PAGE' || e.data.type !== 'tick') return;
    const d = e.data.data || {};
    L.tick({
      ...d,
      site: 'youtube',
      key: d.onWatch && d.videoId ? 'stream:' + d.videoId : null,
      avatar: avatarFor(d.channel),
      // channel URL: from the player's channel id (reliable), otherwise from the link under the video
      channelUrl: d.channelId ? 'https://www.youtube.com/channel/' + d.channelId : channelUrlFor(d.channel),
    });
  });

  function clearBar() {
    document.querySelectorAll('.streamtrace-pbar').forEach((el) => el.remove());
    document.querySelector('#movie_player.streamtrace-dot-seen')?.classList.remove('streamtrace-dot-seen');
  }

  // Channel avatar from the block under the video; only if the channel name on the page matches the player data
  // (after switching videos the page shows the previous channel for a moment).
  function avatarFor(channel) {
    const owner = document.querySelector('ytd-watch-metadata #owner');
    const name = owner?.querySelector('ytd-channel-name a, #channel-name a')?.textContent.trim();
    const src = owner?.querySelector('#avatar img')?.src;
    return channel && name === channel && /^https:/.test(src || '') ? src : null;
  }

  function channelUrlFor(channel) {
    const a = document.querySelector('ytd-watch-metadata #owner ytd-channel-name a, ytd-watch-metadata #owner #channel-name a');
    return channel && a?.textContent.trim() === channel && /^https:\/\/www\.youtube\.com\//.test(a.href) ? a.href : null;
  }

  L.site = {
    // The panel sits below the block with the title, channel, views and description (ytd-watch-metadata).
    mount(root) {
      const below = document.querySelector('ytd-watch-flexy #below');
      if (!below) return false;
      const meta = below.querySelector('ytd-watch-metadata.watch-active-metadata') || below.querySelector('ytd-watch-metadata');
      if (meta) {
        if (meta.nextElementSibling !== root) meta.after(root);
      } else if (below.firstElementChild !== root) {
        below.prepend(root);
      }
      return true;
    },

    // Watched parts in green on the player's progress bar, both in the replay and live.
    // youtube-page.js gives the bar's range (barStart..barEnd) in stream time; live it is the player's window, also when seeking is disabled.
    // The bar can be split into chapters (separate .ytp-progress-list elements), so each one gets its own layer.
    renderBar(d, seen, dotSeen) {
      const mp = document.querySelector('ytd-watch-flexy #movie_player');
      const pb = mp?.querySelector('.ytp-progress-bar');
      if (!pb) return clearBar();
      const s = d.barStart, span = d.barEnd - d.barStart;
      const width = pb.clientWidth || 1;
      const chapters = pb.querySelectorAll('.ytp-chapter-hover-container');
      for (const ch of chapters.length ? chapters : [pb]) {
        const list = ch.querySelector('.ytp-progress-list');
        if (!list) continue;
        let layer = list.querySelector(':scope > .streamtrace-pbar');
        if (!layer) {
          layer = L.h('div', { class: 'streamtrace-pbar' });
          list.append(layer);
        }
        const cA = s + (ch === pb ? 0 : ch.offsetLeft / width) * span;
        const cB = s + (ch === pb ? 1 : (ch.offsetLeft + ch.offsetWidth) / width) * span;
        L.paintSegments(layer, seen, cA, cB);
      }
      mp.classList.toggle('streamtrace-dot-seen', dotSeen);
    },

    clearBar,

    seek(pos) {
      window.postMessage({ source: 'STREAMTRACE_CONTENT', type: 'seek', pos }, location.origin);
    },
  };
})();
