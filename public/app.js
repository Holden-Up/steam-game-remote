// Steam Remote front end: one shelf of games, a detail sheet, and a downloads view.

const $ = (sel) => document.querySelector(sel);
const state = {
  view: 'library',
  filter: 'all',
  query: '',
  games: [],
  byId: new Map(),
  wishlist: null,
  status: { jobs: [], busy: [], drives: [] },
  sheetAppid: null,
  sheetSource: null, // 'library' | 'wishlist'
  confirmingUninstall: false,
};

// ---------- formatting ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function bytes(n) {
  if (!n) return '0 GB';
  const gb = n / 1024 ** 3;
  if (gb >= 1000) return `${(gb / 1024).toFixed(1)} TB`;
  if (gb >= 10) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}
function playtime(min) {
  if (min == null) return '';
  if (min === 0) return 'Never played';
  if (min < 60) return `${min} min played`;
  return `${Math.round(min / 60).toLocaleString()} h played`;
}
function dateText(sec) {
  if (!sec) return 'Never';
  return new Date(sec * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
const pct = (p) => `${Math.floor((p || 0) * 100)}%`;

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method || 'GET',
    headers: { 'X-Steam-Remote': '1', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new Error(data.error || `The PC answered ${res.status}.`);
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 6000 : 3200);
}

// ---------- game state ----------
/** One word describing a library game right now, used for styling and labels. */
function gameState(g) {
  if (g.job && (g.job.state === 'queued' || g.job.state === 'restarting')) {
    return g.job.action === 'uninstall' ? 'uninstalling' : 'pending';
  }
  if (g.install) return g.install.state; // installed | downloading | paused | updating | uninstalling
  if (g.job?.action === 'install') return 'pending';
  return 'not-installed';
}

function tagFor(g, s) {
  switch (s) {
    case 'downloading': return `<span class="tag amber">${pct(g.install.progress)}</span>`;
    case 'paused': return '<span class="tag">Paused</span>';
    case 'updating': return '<span class="tag amber">Updating</span>';
    case 'uninstalling': return '<span class="tag coral">Removing</span>';
    case 'pending': return '<span class="tag amber">Starting</span>';
    default: return '';
  }
}

function metaFor(g, s) {
  if (s === 'installed') return bytes(g.install.sizeOnDisk);
  if (s === 'downloading') return `${bytes(g.install.bytesDownloaded)} of ${bytes(g.install.bytesToDownload)}`;
  return playtime(g.playtimeMinutes);
}

// ---------- library shelf ----------
function visibleGames() {
  const q = state.query.trim().toLowerCase();
  let list = state.games.filter((g) => !q || g.name.toLowerCase().includes(q));
  switch (state.filter) {
    case 'installed': list = list.filter((g) => g.install); break;
    case 'not-installed': list = list.filter((g) => !g.install); break;
    case 'recent':
      list = list.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 40);
      break;
  }
  return list;
}

function coverHtml(g, extra = '') {
  return `
    <div class="cover">
      <img class="base" src="${esc(g.capsule)}" alt="" loading="lazy" data-header="${esc(g.header)}">
      <img class="fill" src="${esc(g.capsule)}" alt="" loading="lazy" data-header="${esc(g.header)}">
      <span class="fill-edge"></span>
      <span class="tag-slot">${extra}</span>
    </div>`;
}

function createGameEl(g) {
  const li = document.createElement('li');
  li.className = 'game';
  li.dataset.appid = g.appid;
  li.innerHTML = `
    <button type="button">
      ${coverHtml(g)}
      <div class="name">${esc(g.name)}</div>
      <div class="meta"></div>
    </button>`;
  return li;
}

function patchGameEl(li, g) {
  const s = gameState(g);
  const p = g.install?.progress ?? 0;
  if (li.dataset.state !== s) li.dataset.state = s;
  li.querySelector('.cover').style.setProperty('--p', p);
  const tag = tagFor(g, s);
  const slot = li.querySelector('.tag-slot');
  if (slot.innerHTML !== tag) slot.innerHTML = tag;
  const meta = metaFor(g, s);
  const metaEl = li.querySelector('.meta');
  if (metaEl.textContent !== meta) metaEl.textContent = meta;
  const label = `${g.name}, ${s === 'installed' ? 'on the PC' : s === 'not-installed' ? 'not installed' : s}`;
  li.firstElementChild.setAttribute('aria-label', label);
}

const libraryEls = new Map();
function renderLibrary() {
  const grid = $('#library-grid');
  const list = visibleGames();
  const keep = new Set();
  list.forEach((g, i) => {
    let li = libraryEls.get(g.appid);
    if (!li) {
      li = createGameEl(g);
      libraryEls.set(g.appid, li);
    }
    patchGameEl(li, g);
    keep.add(g.appid);
    if (grid.children[i] !== li) grid.insertBefore(li, grid.children[i] || null);
  });
  for (const [id, li] of libraryEls) if (!keep.has(id) && li.parentNode) li.remove();

  const empty = $('#library-empty');
  empty.hidden = list.length > 0;
  if (!list.length) {
    empty.textContent = state.query
      ? `No games match “${state.query}”.`
      : state.filter === 'installed' ? 'Nothing is installed on the PC yet.' : 'No games here.';
  }

  const installed = state.games.filter((g) => g.install).length;
  const drive = state.status.drives[0];
  const parts = [`${installed} of ${state.games.length} games on the PC`];
  if (drive) parts.push(`${bytes(drive.free)} free`);
  $('#library-summary').textContent = parts.join(', ');
}

async function loadLibrary() {
  const data = await api('library');
  state.games = data.games;
  state.byId = new Map(data.games.map((g) => [g.appid, g]));
  const notice = $('#library-notice');
  if (data.setupNeeded) {
    notice.hidden = false;
    notice.textContent = 'Showing only games installed on the PC. Add your Steam API key to config.json to see your whole library and wishlist.';
  } else if (data.error) {
    notice.hidden = false;
    notice.textContent = data.error;
  } else notice.hidden = true;
  renderLibrary();
  if (state.sheetAppid && state.sheetSource === 'library') renderSheet();
}

// ---------- wishlist ----------
async function loadWishlist() {
  const data = await api('wishlist');
  state.wishlist = data.items;
  const notice = $('#wishlist-notice');
  notice.hidden = !(data.error || data.setupNeeded);
  notice.textContent = data.error || (data.setupNeeded ? 'Add your Steam API key to config.json to see your wishlist.' : '');
  $('#wishlist-summary').textContent = data.items.length ? `${data.items.length} games you don’t own yet` : '';
  $('#wishlist-grid').innerHTML = data.items.map((w) => {
    const tag = w.comingSoon
      ? '<span class="tag">Coming soon</span>'
      : w.discountPct ? `<span class="tag sale">−${w.discountPct}% ${esc(w.price)}</span>`
      : w.price ? `<span class="tag">${esc(w.price)}</span>` : '';
    return `
      <li class="game wish" data-appid="${w.appid}">
        <button type="button" aria-label="${esc(w.name)}">
          ${coverHtml(w, tag)}
          <div class="name">${esc(w.name)}</div>
          <div class="meta">${w.releaseDate ? dateText(w.releaseDate) : ''}</div>
        </button>
      </li>`;
  }).join('');
  if (!data.items.length && !data.error && !data.setupNeeded) {
    $('#wishlist-grid').innerHTML = '<p class="empty">Your wishlist is empty, or every game on it is already in your library.</p>';
  }
}

// ---------- downloads ----------
function renderDownloads() {
  const { jobs, busy, drives } = state.status;
  const jobIds = new Set(jobs.map((j) => j.appid));
  const rows = [
    ...jobs.map((j) => {
      const g = state.byId.get(j.appid);
      const live = busy.find((b) => b.appid === j.appid);
      let detail = j.detail;
      let p = null;
      if (live && j.action === 'install' && !j.finishedAt) {
        p = live.progress;
        detail = `${pct(p)}, ${bytes(live.bytesDownloaded)} of ${bytes(live.bytesToDownload)}`;
      }
      return { appid: j.appid, name: j.name, capsule: g?.capsule, state: j.state, detail, p, jobId: j.id, closable: Boolean(j.finishedAt) };
    }),
    // Downloads Steam is running that weren't started here (updates, installs on the PC).
    ...busy.filter((b) => !jobIds.has(b.appid)).map((b) => ({
      appid: b.appid, name: b.name, capsule: state.byId.get(b.appid)?.capsule, state: b.state,
      detail: b.state === 'downloading' || b.state === 'updating'
        ? `${b.state === 'updating' ? 'Updating' : 'Downloading'} ${pct(b.progress)}` : b.state === 'paused' ? 'Paused in Steam' : 'Removing files',
      p: b.progress,
    })),
  ];
  $('#jobs').innerHTML = rows.map((r) => `
    <li class="job" data-state="${esc(r.state)}">
      ${r.capsule ? `<img src="${esc(r.capsule)}" alt="">` : '<img alt="">'}
      <div>
        <div class="title">${esc(r.name)}</div>
        <div class="detail">${esc(r.detail)}</div>
        ${r.p != null ? `<div class="bar" style="--p:${r.p}"><i></i></div>` : ''}
      </div>
      ${r.closable ? `<button class="text-btn" type="button" data-dismiss="${esc(r.jobId)}">Clear</button>` : '<span></span>'}
    </li>`).join('');
  $('#jobs-empty').hidden = rows.length > 0;

  $('#drives').innerHTML = drives.map((d) => `
    <li class="drive">
      <div class="row"><strong>${esc(d.drive)}</strong><span>${bytes(d.free)} free of ${bytes(d.total)}</span></div>
      <div class="bar" style="--p:${(d.total - d.free) / d.total}"><i></i></div>
    </li>`).join('');

  const active = jobs.filter((j) => !j.finishedAt).length + busy.filter((b) => !jobIds.has(b.appid)).length;
  const badge = $('#dl-badge');
  badge.hidden = active === 0;
  badge.textContent = active;
}

const announced = new Set();
let firstStatus = true;
async function loadStatus() {
  state.status = await api('status');
  // Say when a job ends, so a cancelled install doesn't just quietly reset.
  for (const j of state.status.jobs) {
    if (!j.finishedAt || announced.has(j.id)) continue;
    announced.add(j.id);
    if (!firstStatus) toast(`${j.name}: ${j.detail}`, j.state === 'failed');
  }
  firstStatus = false;
  renderDownloads();
}

// ---------- detail sheet ----------
const sheet = $('#sheet');

function openSheet(appid, source) {
  state.sheetAppid = appid;
  state.sheetSource = source;
  state.confirmingUninstall = false;
  renderSheet();
  if (!sheet.open) sheet.showModal();
}

function sheetGame() {
  return state.sheetSource === 'wishlist'
    ? state.wishlist?.find((w) => w.appid === state.sheetAppid)
    : state.byId.get(state.sheetAppid);
}

function renderSheet() {
  const g = sheetGame();
  if (!g) return;
  const img = $('#sheet-img');
  if (img.getAttribute('src') !== g.header) img.src = g.header;
  $('#sheet-title').textContent = g.name;
  $('#sheet-blurb').textContent = g.blurb || '';

  const facts = [];
  if (state.sheetSource === 'wishlist') {
    if (g.price) facts.push(['Price', g.discountPct ? `${g.price} (−${g.discountPct}%)` : g.price]);
    if (g.releaseDate) facts.push([g.comingSoon ? 'Coming' : 'Released', dateText(g.releaseDate)]);
  } else {
    if (g.playtimeMinutes != null) facts.push(['Played', playtime(g.playtimeMinutes).replace(' played', '')]);
    facts.push(['Last played', dateText(g.lastPlayed)]);
    if (g.install) {
      facts.push(['Size', bytes(g.install.sizeOnDisk || g.install.bytesToDownload)]);
      facts.push(['Library', g.install.library]);
    }
  }
  $('#sheet-facts').innerHTML = facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#sheet-actions').innerHTML = sheetActions(g);
}

function busyButton(text, p = 0) {
  return `<div class="big busy" style="--p:${p}" role="status"><span>${esc(text)}</span></div>`;
}

function sheetActions(g) {
  if (state.sheetSource === 'wishlist') {
    return `<a class="big quiet" href="https://store.steampowered.com/app/${g.appid}" target="_blank" rel="noopener">Open store page</a>`;
  }
  const s = gameState(g);
  switch (s) {
    case 'pending':
      return busyButton(g.job?.state === 'restarting' ? 'Restarting Steam…' : 'Starting install…');
    case 'downloading':
      return busyButton(`Installing ${pct(g.install.progress)}`, g.install.progress);
    case 'paused':
      return busyButton(`Paused at ${pct(g.install.progress)}`, g.install.progress);
    case 'updating':
      return busyButton(`Updating ${pct(g.install.progress)}`, g.install.progress);
    case 'uninstalling':
      return busyButton('Uninstalling…');
    case 'installed':
      if (state.confirmingUninstall) {
        return `
          <p class="confirm-text">Uninstall ${esc(g.name)}? Its files will be deleted from the PC, and Steam restarts for a moment.</p>
          <button class="big danger" type="button" data-act="uninstall">Uninstall</button>
          <button class="big quiet" type="button" data-act="cancel">Keep it</button>`;
      }
      return `<button class="big uninstall" type="button" data-act="ask-uninstall">Uninstall</button>`;
    default:
      if (!g.owned) return `<p class="attention">This game isn’t on your account, so it can’t be installed here.</p>`;
      return `<button class="big install" type="button" data-act="install">Install</button>
        <p class="hint">Steam on the PC restarts for a moment to start the download.</p>`;
  }
}

async function runAction(action) {
  const g = sheetGame();
  if (!g) return;
  const btn = $('#sheet-actions button');
  if (btn) btn.disabled = true;
  try {
    await api(`${action}/${g.appid}`, { method: 'POST' });
    toast(action === 'install' ? `Install started: ${g.name}` : `Uninstall started: ${g.name}`);
    state.confirmingUninstall = false;
    await refreshLive();
  } catch (err) {
    toast(err.message, true);
    renderSheet();
  }
}

$('#sheet-actions').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'install') runAction('install');
  else if (act === 'uninstall') runAction('uninstall');
  else if (act === 'ask-uninstall') { state.confirmingUninstall = true; renderSheet(); }
  else if (act === 'cancel') { state.confirmingUninstall = false; renderSheet(); }
});
$('#sheet-close').addEventListener('click', () => sheet.close());
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); }); // backdrop tap
sheet.addEventListener('close', () => { state.sheetAppid = null; });

// ---------- events ----------
$('#library-grid').addEventListener('click', (e) => {
  const li = e.target.closest('.game');
  if (li) openSheet(Number(li.dataset.appid), 'library');
});
$('#wishlist-grid').addEventListener('click', (e) => {
  const li = e.target.closest('.game');
  if (li) openSheet(Number(li.dataset.appid), 'wishlist');
});
$('#jobs').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-dismiss]')?.dataset.dismiss;
  if (!id) return;
  await api('dismiss', { method: 'POST', body: { id } }).catch(() => {});
  loadStatus();
});

$('#search').addEventListener('input', (e) => { state.query = e.target.value; renderLibrary(); });
document.querySelector('.filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.filter = b.dataset.filter;
  for (const x of document.querySelectorAll('.filters button')) x.setAttribute('aria-checked', String(x === b));
  renderLibrary();
});

$('#refresh').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.classList.add('spinning');
  btn.disabled = true;
  try {
    await api('refresh', { method: 'POST' });
    await Promise.all([loadLibrary(), loadWishlist()]);
    toast('Games reloaded from Steam');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.classList.remove('spinning');
    btn.disabled = false;
  }
});

// Box art that Steam doesn't have: show the name on a plain plate instead.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.closest('.cover')) return;
  const cover = img.closest('.cover');
  cover.querySelectorAll('img').forEach((i) => i.remove());
  if (!cover.querySelector('.fallback-name')) {
    const name = cover.parentElement.querySelector('.name')?.textContent || '';
    cover.insertAdjacentHTML('afterbegin', `<span class="fallback-name">${esc(name)}</span>`);
  }
}, true);

// ---------- views ----------
function showView() {
  const view = (location.hash.slice(1) || 'library');
  state.view = ['library', 'wishlist', 'downloads'].includes(view) ? view : 'library';
  for (const v of ['library', 'wishlist', 'downloads']) $(`#view-${v}`).hidden = v !== state.view;
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.dataset.view === state.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (state.view === 'wishlist' && !state.wishlist) {
    loadWishlist().catch((err) => toast(err.message, true));
  }
}
window.addEventListener('hashchange', showView);

// ---------- polling ----------
let pollTimer;
async function refreshLive() {
  await Promise.all([loadLibrary(), loadStatus()]);
}
function isBusy() {
  return state.status.jobs.some((j) => !j.finishedAt) || state.status.busy.length > 0;
}
async function poll() {
  clearTimeout(pollTimer);
  try {
    await refreshLive();
  } catch (err) {
    toast(`Can’t reach the PC: ${err.message}`, true);
  }
  pollTimer = setTimeout(poll, document.hidden ? 60000 : isBusy() ? 3000 : 20000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

showView();
poll();
