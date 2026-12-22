// Extension popup: the list of streams watched live, and settings (main switch and platforms).
const L = globalThis.Streamtrace;
const listEl = document.getElementById('list');
const listWrap = listEl.parentElement;
const viewList = document.getElementById('view-list');

const PLATFORMS = { youtube: 'YouTube', twitch: 'Twitch', kick: 'Kick' };
const RECORD_KEY = /^(stream|twitch|kick):/;
const LIVE_FRESH_MS = 10 * 60 * 1000; // "LIVE" only if the stream was live at the last visit, at most 10 min ago

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c != null) el.append(c);
  return el;
}

// ---------- data ----------

async function loadAll() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all)
    // only streams watched live (older versions also saved ordinary videos)
    .filter(([k, v]) => RECORD_KEY.test(k) && v && (v.sessions || []).some((s) => s.live))
    .map(([k, v]) => ({ ...v, key: v.key || k, site: v.site || (k.startsWith('stream:') ? 'youtube' : k.split(':')[0]) }))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { enabled: settings?.enabled !== false, platforms: { ...(settings?.platforms || {}) } };
}

const lastVisit = (rec) => (rec.sessions || []).reduce((m, s) => Math.max(m, s.last || 0), 0);
const isLive = (rec) => rec.status === 'live' && Date.now() - lastVisit(rec) < LIVE_FRESH_MS;

// Opens the stream the way the platform itself would: without forcing a start time.
function urlOf(rec) {
  if (rec.site === 'twitch') {
    const login = encodeURIComponent(rec.login || '');
    return rec.vodId ? `https://www.twitch.tv/videos/${encodeURIComponent(rec.vodId)}` : `https://www.twitch.tv/${login}`;
  }
  if (rec.site === 'kick') {
    const slug = encodeURIComponent(rec.login || '');
    return rec.vodId ? `https://kick.com/${slug}/videos/${encodeURIComponent(rec.vodId)}` : `https://kick.com/${slug}`;
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(rec.videoId || '')}`;
}

// Thumbnail sources, best first: if an image fails to load we try the next one, and finally just the logo.
function thumbsOf(rec) {
  const out = [];
  if (rec.site === 'youtube' && rec.videoId) out.push(`https://i.ytimg.com/vi/${encodeURIComponent(rec.videoId)}/mqdefault.jpg`);
  if (rec.thumb && rec.thumb !== 'none') out.push(rec.thumb); // frame saved while watching
  if (rec.thumbUrl) out.push(rec.thumbUrl); // replay thumbnail provided by the page
  if (rec.site === 'kick' && rec.vodId) out.push(`https://web.kick.com/api/v1/videos/${encodeURIComponent(rec.vodId)}/thumbnail.jpeg`);
  // Twitch live: the channel's current preview (only while the stream is on; afterwards Twitch serves a placeholder)
  if (rec.site === 'twitch' && rec.login && isLive(rec)) out.push(`https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(rec.login)}-320x180.jpg`);
  return out;
}

function channelUrlOf(rec) {
  if (rec.site === 'twitch' && rec.login) return `https://www.twitch.tv/${encodeURIComponent(rec.login)}`;
  if (rec.site === 'kick' && rec.login) return `https://kick.com/${encodeURIComponent(rec.login)}`;
  if (rec.channelUrl) return rec.channelUrl; // YouTube: channel URL saved while watching
  // Older YouTube entries have no channel URL: search channels by name (the "Channels" filter).
  if (rec.site === 'youtube' && rec.channel) return `https://www.youtube.com/results?search_query=${encodeURIComponent(rec.channel)}&sp=EgIQAg%253D%253D`;
  return null;
}

// ---------- formatting ----------

function fmtAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  const n = (v, unit) => `${v} ${unit}${v === 1 ? '' : 's'} ago`;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return n(Math.floor(s / 3600), 'hour');
  if (s < 30 * 86400) return n(Math.floor(s / 86400), 'day');
  if (s < 365 * 86400) return n(Math.floor(s / (30 * 86400)), 'month');
  return n(Math.floor(s / (365 * 86400)), 'year');
}

// ---------- list ----------

let openMenu = null;
function closeMenu() {
  if (!openMenu) return;
  openMenu.menu.remove();
  openMenu.btn.setAttribute('aria-expanded', 'false');
  openMenu = null;
}
document.addEventListener('click', (e) => { if (openMenu && !openMenu.wrap.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

function toggleMenu(rec, btn, wrap) {
  if (openMenu?.btn === btn) return closeMenu();
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' },
    h('button', { role: 'menuitem', text: 'Remove from history', onclick: async () => {
      closeMenu();
      await chrome.storage.local.remove(rec.key);
      render();
    } }));
  wrap.append(menu);
  btn.setAttribute('aria-expanded', 'true');
  openMenu = { menu, btn, wrap };
  menu.querySelector('button').focus();
}

// Channel name: a link to the channel if we know its URL.
function channelLink(rec) {
  const name = rec.channel || rec.login || '';
  const url = channelUrlOf(rec);
  if (!url) return h('span', { class: 'channel-name', text: name });
  return h('a', { class: 'channel-name', href: url, text: name, title: `Open ${name}'s channel`, onclick: (e) => {
    e.preventDefault();
    chrome.tabs.create({ url });
  } });
}

// ---------- thumbnail bar ----------
const THUMB_W = 170;          // px, width of .thumb in popup.css
const SEG_MIN = 3;            // px, the shortest part drawn
const CORNER = 4;             // px at each end of the bar hidden by the thumbnail's rounded corner
const YT_WINDOW_S = 12 * 3600; // for live streams YouTube's player shows only the last ~12 h

// Stream time range [from, to] covered by the bar. Usually the whole stream. An ongoing YouTube stream longer than
// 12 h: only the last 12 h, as in the player, but extended back to the first watched part.
function barRange(rec, all, total) {
  const ongoing = rec.site === 'youtube' && !rec.endTs && !(rec.duration > 0);
  if (!ongoing || total <= YT_WINDOW_S) return [0, total];
  const first = all.length ? all[0][0] : total;
  return [Math.max(0, Math.min(total - YT_WINDOW_S, first)), total];
}

// Part [a, b] in bar pixels, or null if out of range. A short part gets at least SEG_MIN px,
// and near the edge it moves out from under the rounded corner so that it stays visible.
function segmentPx(a, b, from, to) {
  if (b <= from || a >= to) return null;
  const k = THUMB_W / Math.max(1, to - from);
  let x0 = (Math.max(a, from) - from) * k;
  let x1 = (Math.min(b, to) - from) * k;
  if (x1 - x0 < SEG_MIN) {
    const c = (x0 + x1) / 2;
    x0 = c - SEG_MIN / 2; x1 = c + SEG_MIN / 2;
  }
  if (Math.min(x1, THUMB_W - CORNER) - Math.max(x0, CORNER) < SEG_MIN) {
    if (x1 > THUMB_W / 2) x0 = Math.min(x0, THUMB_W - CORNER - SEG_MIN);
    else x1 = Math.max(x1, CORNER + SEG_MIN);
  }
  return [Math.max(0, x0), Math.min(THUMB_W, x1)];
}

function item(rec) {
  const all = L.normalize([...(rec.seen || []), ...(rec.heard || [])]);
  const total = Math.max(1, L.recordTotal(rec), all.length ? all[all.length - 1][1] : 0);
  const live = isLive(rec);
  const open = () => chrome.tabs.create({ url: urlOf(rec) });
  const logo = `/assets/images/platforms/${PLATFORMS[rec.site] ? rec.site : 'youtube'}.svg`;

  // thumbnail with green parts at the bottom
  const thumb = h('div', { class: 'thumb' });
  const sources = thumbsOf(rec);
  const placeholder = () => {
    thumb.classList.add('empty');
    thumb.prepend(h('img', { class: 'ph', src: logo, alt: '' }));
  };
  if (sources.length) {
    const img = h('img', { class: 'shot', src: sources.shift(), alt: '' });
    img.addEventListener('error', () => {
      if (sources.length) img.src = sources.shift();
      else { img.remove(); placeholder(); }
    });
    thumb.append(img);
  } else placeholder();
  if (live) thumb.append(h('span', { class: 'live', text: 'LIVE' }));
  const bar = h('div', { class: 'progress' });
  const [from, to] = barRange(rec, all, total);
  for (const [a, b] of all) {
    const px = segmentPx(a, b, from, to);
    if (!px) continue;
    const seg = h('div');
    seg.style.left = (px[0] / THUMB_W) * 100 + '%';
    seg.style.width = ((px[1] - px[0]) / THUMB_W) * 100 + '%';
    bar.append(seg);
  }
  thumb.append(bar);

  // platform logo + channel avatar (if known)
  // Small round logo next to the avatar. Kick has its own version with padding around the wordmark (it doesn't fit in a circle).
  const smallLogo = rec.site === 'kick' ? '/assets/images/platforms/kick-small.svg' : logo;
  const avatars = h('span', { class: 'avatars' }, h('img', { src: smallLogo, alt: PLATFORMS[rec.site] || '' }));
  if (rec.avatar) {
    const av = h('img', { src: rec.avatar, alt: '' });
    av.addEventListener('error', () => av.remove());
    avatars.append(av);
  }

  const btn = h('button', { class: 'more', title: 'More', 'aria-label': 'More', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    h('img', { src: '/assets/images/ui/more.svg', alt: '', width: 24, height: 24 }));
  const top = h('div', { class: 'top' },
    h('div', { class: 'channel' }, avatars, channelLink(rec)),
    btn);
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(rec, btn, top); });

  const meta = h('div', { class: 'meta' }, h('span', { text: `${L.fmtDur(L.total(all))} watched` }));
  const last = lastVisit(rec);
  if (!live && last) meta.append(h('i', { class: 'dot', 'aria-hidden': 'true' }), h('span', { text: fmtAgo(last) }));

  // The whole card opens the stream; the channel name and the ⋮ menu have their own actions.
  const card = h('div', { class: 'item', title: rec.title || '' },
    thumb,
    h('div', { class: 'content' },
      top,
      h('div', { class: 'text' },
        h('p', { class: 'title', text: rec.title || rec.channel || rec.login || 'Untitled stream' }),
        meta)));
  card.addEventListener('click', (e) => {
    if (e.target.closest('a, button, .menu')) return;
    open();
  });
  return card;
}

async function render() {
  closeMenu();
  const [recs, settings] = await Promise.all([loadAll(), loadSettings()]);
  document.getElementById('paused').hidden = settings.enabled;
  listEl.textContent = '';
  const empty = !recs.length;
  viewList.classList.toggle('is-empty', empty); // empty state: the logo moves from the header to the center
  document.getElementById('empty').hidden = !empty;
  listWrap.hidden = empty;
  for (const rec of recs) listEl.append(item(rec));
  updateFade();
}

// The bottom blur disappears once the last card is fully visible; the top one appears after scrolling down.
function updateFade(box = listEl) {
  const last = box.lastElementChild;
  const visible = !last || last.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 1;
  box.parentElement.classList.toggle('all-visible', visible);
  box.parentElement.classList.toggle('at-top', box.scrollTop < 1);
}
const aboutEl = document.getElementById('about');
for (const box of [listEl, aboutEl]) box.addEventListener('scroll', () => updateFade(box), { passive: true });

// ---------- settings ----------

const viewSettings = document.getElementById('view-settings');
const viewAbout = document.getElementById('view-about');
const swEnabled = document.getElementById('set-enabled');
const swPlatforms = [...document.querySelectorAll('[data-platform]')];
const tiles = document.getElementById('platform-tiles');

// Switching views: Chrome's native View Transitions (settings and About slide in from the right, the list from the left).
// Without API support, or with reduced motion set in the system, the view changes instantly.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function switchView(dir, update) {
  if (!document.startViewTransition || reduceMotion.matches) return update();
  document.documentElement.dataset.nav = dir;
  const t = document.startViewTransition(update);
  t.ready.catch((e) => console.debug('[Streamtrace] view transition skipped:', e?.message)); // a skipped animation is not an error
  return t.finished;
}

async function showSettings() {
  const s = await loadSettings();
  swEnabled.checked = s.enabled;
  for (const sw of swPlatforms) sw.checked = s.platforms[sw.dataset.platform] !== false;
  tiles.classList.toggle('off', !s.enabled);
  switchView('forward', () => {
    viewList.hidden = true;
    viewSettings.hidden = false;
  });
}

function showAbout() {
  switchView('forward', () => {
    viewList.hidden = true;
    viewAbout.hidden = false;
    aboutEl.scrollTop = 0;
    updateFade(aboutEl);
  });
}

function showList() {
  switchView('back', async () => {
    viewSettings.hidden = true;
    viewAbout.hidden = true;
    viewList.hidden = false;
    await render();
  });
}

async function saveSettings() {
  const platforms = {};
  for (const sw of swPlatforms) platforms[sw.dataset.platform] = sw.checked;
  tiles.classList.toggle('off', !swEnabled.checked);
  await chrome.storage.local.set({ settings: { enabled: swEnabled.checked, platforms } });
}

document.getElementById('open-about').addEventListener('click', showAbout);
document.getElementById('close-about').addEventListener('click', showList);
document.getElementById('open-settings').addEventListener('click', showSettings);
document.getElementById('close-settings').addEventListener('click', showList);
swEnabled.addEventListener('change', saveSettings);
swPlatforms.forEach((sw) => sw.addEventListener('change', saveSettings));

// Opens the in-page dialog and resolves to true only when the action button is clicked (not on Cancel or Esc).
// Without `action` it's a plain message with a single OK button.
function showDialog({ title, text = '', action }) {
  const dialog = document.getElementById('dialog');
  const actionBtn = document.getElementById('dialog-action');
  const textEl = document.getElementById('dialog-text');
  document.getElementById('dialog-title').textContent = title;
  textEl.textContent = text;
  textEl.hidden = !text;
  document.getElementById('dialog-cancel').textContent = action ? 'Cancel' : 'OK';
  actionBtn.textContent = action || '';
  actionBtn.hidden = !action;
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
  });
}

document.getElementById('clear-all').addEventListener('click', async () => {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => RECORD_KEY.test(k));
  if (!keys.length) {
    await showDialog({ title: 'There is no saved watch history.' });
    return;
  }
  const streams = keys.length === 1 ? '1 stream' : `${keys.length} streams`;
  const confirmed = await showDialog({
    title: 'Delete all watch history?',
    text: `Your watch history for ${streams} will be deleted. This can't be undone.`,
    action: 'Delete',
  });
  if (!confirmed) return;
  await chrome.storage.local.remove(keys);
  showList();
});

// ---------- shuffling the empty-state cards ----------

// Hovering a coin pulls that platform's card out from below towards the coin, while the current one moves the other way.
// Once they have passed each other, the new card jumps to the top and the old one slides beneath it.
const DECK_OUT_MS = 275, DECK_IN_MS = 375; // 0.65 s in total
const DECK_SIDE = { youtube: -1, twitch: 1, kick: 1 }; // the side a card moves out to: where its coin is
const pose = (x, y, rot, scale) => `translate(${x}px, ${y}px) rotate(${rot}deg) scale(${scale})`;
const POSE_FRONT = pose(0, 0, 0, 1);
const POSE_BACK = pose(0, -12.8, 0, 0.888);
const deck = [...document.querySelectorAll('.deck-card')]; // from top to bottom
let deckBusy = null; // running animations
let deckNext = null; // platform hovered during a shuffle

function layDeck() {
  deck.forEach((el, i) => {
    el.style.transform = i ? POSE_BACK : POSE_FRONT;
    el.style.zIndex = deck.length - i;
    el.inert = i > 0; // links work only on the top card
  });
}
layDeck();
for (const a of document.querySelectorAll('.deck-card a')) {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: a.href });
  });
}

async function shuffleTo(name) {
  if (deckBusy) {
    deckNext = name;
    if (deck[0].dataset.card !== name) deckBusy.forEach((a) => (a.playbackRate = 1.7)); // finish faster and move on
    return;
  }
  const i = deck.findIndex((el) => el.dataset.card === name);
  if (i < 1) return;
  const [prev] = deck;
  const [next] = deck.splice(i, 1);
  deck.unshift(next);
  if (reduceMotion.matches) return layDeck();

  // next and prev swap places; the third card stays at the bottom the whole time
  const side = DECK_SIDE[name];
  const rest = deck.find((el) => el !== next && el !== prev);
  next.style.zIndex = 2; prev.style.zIndex = 3; rest.style.zIndex = 1;
  deck.splice(1, 2, prev, rest);
  const shadow = (a) => `0 18px 40px rgb(0 0 0 / ${a})`;
  const split = DECK_OUT_MS / (DECK_OUT_MS + DECK_IN_MS);
  const move = (el, from, apex, to) => el.animate([
    { transform: from, boxShadow: shadow(0), easing: 'cubic-bezier(0.45, 0, 0.25, 1)' },
    { transform: apex, boxShadow: shadow(0.16), offset: split, easing: 'cubic-bezier(0.5, 0, 0.15, 1)' },
    { transform: to, boxShadow: shadow(0) },
  ], { duration: DECK_OUT_MS + DECK_IN_MS, fill: 'forwards' });
  deckBusy = [
    move(next, POSE_BACK, pose(side * 130, 14, side * 3, 0.76), POSE_FRONT),
    move(prev, POSE_FRONT, pose(side * -130, 24, side * -3, 0.76), POSE_BACK),
    next.animate([{ zIndex: 2, easing: 'step-end' }, { zIndex: 4, offset: split }, { zIndex: 4 }], { duration: DECK_OUT_MS + DECK_IN_MS, fill: 'forwards' }),
  ];
  await Promise.all(deckBusy.map((a) => a.finished)).catch(() => {});
  layDeck();
  deckBusy.forEach((a) => a.cancel());
  deckBusy = null;
  const queued = deckNext;
  deckNext = null;
  if (queued) shuffleTo(queued);
}

// ---------- 3D coin in the empty state ----------

// A coin is assembled from a single PNG: front, back (logo not mirrored), a rim of several darkened copies
// and an edge strip. On hover it spins once by 360°; it can spin again only after the previous spin ends.
const RIM_LAYERS = 10;
const COIN_DEPTH = 5; // px, same as --depth in popup.css
for (const img of document.querySelectorAll('img.coin[data-spin]')) {
  const coin = document.createElement('span');
  coin.className = img.className;
  const body = document.createElement('span');
  body.className = 'coin-body';
  const copy = () => {
    const c = img.cloneNode();
    c.removeAttribute('class');
    c.removeAttribute('data-spin');
    c.removeAttribute('data-card');
    return c;
  };
  for (let i = 0; i < RIM_LAYERS; i++) {
    const layer = copy();
    layer.className = 'coin-rim';
    layer.style.setProperty('--z', `${(-COIN_DEPTH / 2 + (COIN_DEPTH * (i + 0.5)) / RIM_LAYERS).toFixed(2)}px`);
    body.append(layer);
  }
  const edge = document.createElement('span');
  edge.className = 'coin-edge';
  body.append(edge);
  for (const side of ['coin-face', 'coin-face coin-back']) {
    const face = document.createElement('span');
    face.className = side;
    face.append(copy());
    body.append(face);
  }
  coin.append(body);
  img.replaceWith(coin);
  coin.addEventListener('mouseenter', () => {
    if (!reduceMotion.matches) coin.classList.add('spinning');
    shuffleTo(img.dataset.card);
  });
  body.addEventListener('animationend', (e) => {
    if (e.target === body) coin.classList.remove('spinning'); // the glare on both faces also reports its end
  });
}

render();
