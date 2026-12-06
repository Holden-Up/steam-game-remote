// Steam Remote: browse your Steam library and install/uninstall games on this PC,
// reachable only over Tailscale.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installedApps, drives, mostRecentSteamId } from './steam-local.js';
import { SteamApi, art } from './steam-api.js';
import { Jobs } from './actions.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const HIDDEN_APPS = new Set([228980]); // Steamworks Common Redistributables

// ---------- config ----------
function loadConfig() {
  const file = path.join(ROOT, 'config.json');
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`config.json is not valid JSON: ${err.message}`);
  }
  return {
    apiKey: cfg.steamApiKey || process.env.STEAM_API_KEY || '',
    steamId: cfg.steamId64 || process.env.STEAM_ID64 || mostRecentSteamId(),
    port: Number(cfg.port || process.env.PORT || 8787),
    countryCode: cfg.countryCode || 'US',
    bindAll: Boolean(cfg.bindAllInterfaces),
  };
}

function tailscaleIp() {
  for (const exe of ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']) {
    try {
      const ip = execFileSync(exe, ['ip', '-4'], { encoding: 'utf8', windowsHide: true }).trim().split(/\s+/)[0];
      if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
    } catch { /* try next */ }
  }
  return null;
}

const config = loadConfig();
const api = config.apiKey && config.steamId
  ? new SteamApi({
      apiKey: config.apiKey,
      steamId: config.steamId,
      countryCode: config.countryCode,
      cacheFile: path.join(ROOT, 'data', 'cache.json'),
    })
  : null;
const jobs = new Jobs({ installedApps, steamId: config.steamId });

// ---------- helpers ----------
function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function installInfo(app) {
  if (!app) return null;
  const { state, progress, sizeOnDisk, bytesToDownload, bytesDownloaded, library } = app;
  return { state, progress, sizeOnDisk, bytesToDownload, bytesDownloaded, library };
}

function jobInfo(appid) {
  const j = jobs.active(appid);
  return j ? { id: j.id, action: j.action, state: j.state, detail: j.detail } : null;
}

async function library() {
  const local = installedApps();
  let data = null;
  let error = null;
  if (api) {
    try {
      data = await api.data();
      error = data.error || null;
    } catch (err) {
      error = err.message;
    }
  }
  const games = new Map();
  for (const g of data?.owned || []) {
    games.set(g.appid, { ...g, owned: true });
  }
  // Installed but missing from the owned list (family sharing, no API key, free tools).
  for (const app of local.values()) {
    if (HIDDEN_APPS.has(app.appid) || games.has(app.appid)) continue;
    games.set(app.appid, {
      appid: app.appid,
      name: app.name,
      ...art(app.appid),
      blurb: '',
      playtimeMinutes: null,
      lastPlayed: app.lastPlayed,
      owned: !api, // without an API key we can't tell, so allow actions
    });
  }
  const list = [...games.values()].map((g) => ({
    ...g,
    install: installInfo(local.get(g.appid)),
    job: jobInfo(g.appid),
  }));
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return {
    games: list,
    fetchedAt: data?.fetchedAt || null,
    error,
    setupNeeded: !api,
  };
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) break;
  }
  try { return body ? JSON.parse(body) : {}; } catch { return {}; }
}

// ---------- routes ----------
// Block other websites (CSRF) and DNS-rebinding: the API only answers requests
// addressed to this PC by IP / localhost / MagicDNS name, from this app's own pages.
function trustedRequest(req) {
  const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  const hostOk = host === '127.0.0.1' || host === 'localhost' || /^100\.\d+\.\d+\.\d+$/.test(host)
    || host.endsWith('.ts.net') || (config.bindAll && /^[\d.]+$/.test(host));
  if (!hostOk) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return false;
  if (req.method !== 'GET' && req.headers['x-steam-remote'] !== '1') return false;
  return true;
}

async function handleApi(req, res, url) {
  if (!trustedRequest(req)) return send(res, 403, { error: 'Request blocked.' });
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const route = `${req.method} /${parts.slice(1, 2).join('/')}`;

  switch (route) {
    case 'GET /library':
      return send(res, 200, await library());

    case 'GET /wishlist': {
      if (!api) return send(res, 200, { items: [], setupNeeded: true });
      try {
        const data = await api.data();
        if (data.wishlist === null) {
          return send(res, 200, { items: [], error: 'Steam would not share your wishlist. Set it to Public in your Steam privacy settings.' });
        }
        const owned = new Set(data.owned.map((g) => g.appid));
        return send(res, 200, { items: data.wishlist.filter((w) => !owned.has(w.appid)), fetchedAt: data.fetchedAt });
      } catch (err) {
        return send(res, 502, { error: err.message });
      }
    }

    case 'GET /status': {
      const local = installedApps();
      const busy = [...local.values()]
        .filter((a) => a.state !== 'installed' && !HIDDEN_APPS.has(a.appid))
        .map((a) => ({ appid: a.appid, name: a.name, ...installInfo(a) }));
      return send(res, 200, { jobs: jobs.list(), busy, drives: await drives() });
    }

    case 'POST /refresh':
      if (!api) return send(res, 400, { error: 'Add your Steam API key to config.json first.' });
      try {
        await api.data({ force: true });
        return send(res, 200, { ok: true });
      } catch (err) {
        return send(res, 502, { error: err.message });
      }

    case 'POST /install':
    case 'POST /uninstall': {
      const action = parts[1];
      const appid = Number(parts[2]);
      if (!Number.isSafeInteger(appid) || appid <= 0 || String(appid) !== parts[2]) {
        return send(res, 400, { error: 'That is not a valid app ID.' });
      }
      const lib = await library();
      const game = lib.games.find((g) => g.appid === appid);
      if (!game || !game.owned) return send(res, 403, { error: 'You don’t own that game on this account.' });
      if (action === 'install' && game.install) return send(res, 409, { error: `${game.name} is already on the PC.` });
      if (action === 'uninstall' && !game.install) return send(res, 409, { error: `${game.name} isn’t installed.` });
      try {
        const job = jobs.start(action, appid, game.name);
        return send(res, 202, { job });
      } catch (err) {
        return send(res, err.status || 500, { error: err.message });
      }
    }

    case 'POST /dismiss': {
      const { id } = await readJson(req);
      jobs.dismiss(String(id || ''));
      return send(res, 200, { ok: true });
    }

    default:
      return send(res, 404, { error: 'Unknown endpoint.' });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(req, res, url);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the PC. See the server window.' });
  }
});

// ---------- listen ----------
const handler = server.listeners('request')[0];

function listen(host, { retry = false } = {}) {
  const s = host === '127.0.0.1' || host === '0.0.0.0' ? server : http.createServer(handler);
  s.once('error', (err) => {
    if (retry && err.code === 'EADDRNOTAVAIL') {
      console.log(`  Tailscale address ${host} isn't up yet (is Tailscale connected?). Retrying every 30s.`);
      setTimeout(bindTailscale, 30_000);
    } else {
      console.error(`  could not listen on ${host}:${config.port}: ${err.message}`);
    }
  });
  s.listen(config.port, host, () => {
    console.log(`  listening on http://${host}:${config.port}`);
    if (retry) console.log(`  open this on your phone: http://${host}:${config.port}`);
  });
}

function bindTailscale() {
  const ip = tailscaleIp();
  if (ip) return listen(ip, { retry: true });
  console.log('  Tailscale not found. Retrying in 30s.');
  setTimeout(bindTailscale, 30_000);
}

console.log('\nSteam Remote');
if (!api) console.log('  No Steam API key: showing installed games only. See README.md.');
else console.log(`  account: ${config.steamId}`);
if (config.bindAll) {
  listen('0.0.0.0');
} else {
  listen('127.0.0.1');
  bindTailscale();
}
