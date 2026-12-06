// Reads what is installed on this PC straight from Steam's own files.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseVdf } from './vdf.js';

const DEFAULT_STEAM = 'C:\\Program Files (x86)\\Steam';

// Steam's AppState.StateFlags bits
const FLAG = {
  UpdateRequired: 2,
  FullyInstalled: 4,
  UpdateRunning: 256,
  UpdatePaused: 512,
  UpdateStarted: 1024,
  Uninstalling: 2048,
};

let steamPathCache = null;

export function steamPath() {
  if (steamPathCache) return steamPathCache;
  let p = process.env.STEAM_PATH;
  if (!p && process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/);
      if (m) p = path.normalize(m[1].trim());
    } catch { /* fall through to default */ }
  }
  steamPathCache = p || DEFAULT_STEAM;
  return steamPathCache;
}

function readVdfFile(file) {
  return parseVdf(fs.readFileSync(file, 'utf8'));
}

/** Library folders Steam knows about: [{ path, steamapps }] */
export function libraryFolders() {
  const root = steamPath();
  const file = path.join(root, 'steamapps', 'libraryfolders.vdf');
  const folders = [];
  try {
    const data = readVdfFile(file).libraryfolders || {};
    for (const entry of Object.values(data)) {
      if (entry && typeof entry === 'object' && entry.path) {
        folders.push({ path: path.normalize(entry.path), steamapps: path.join(entry.path, 'steamapps') });
      }
    }
  } catch { /* no libraryfolders file */ }
  if (!folders.length) folders.push({ path: root, steamapps: path.join(root, 'steamapps') });
  return folders;
}

function describeManifest(app, library) {
  const flags = Number(app.StateFlags || 0);
  const toDownload = Number(app.BytesToDownload || 0);
  const downloaded = Number(app.BytesDownloaded || 0);
  const installed = (flags & FLAG.FullyInstalled) !== 0;
  const busy = (flags & (FLAG.UpdateRunning | FLAG.UpdateStarted | FLAG.UpdateRequired)) !== 0;
  let state = installed ? 'installed' : 'downloading';
  if (flags & FLAG.Uninstalling) state = 'uninstalling';
  else if (busy) state = installed ? 'updating' : 'downloading';
  if (flags & FLAG.UpdatePaused) state = 'paused';
  return {
    appid: Number(app.appid),
    name: app.name,
    state,
    flags,
    sizeOnDisk: Number(app.SizeOnDisk || 0),
    bytesToDownload: toDownload,
    bytesDownloaded: downloaded,
    progress: toDownload > 0 ? Math.min(1, downloaded / toDownload) : installed ? 1 : 0,
    lastPlayed: Number(app.LastPlayed || 0),
    library: library.path,
  };
}

/** Map appid -> local install info, for every appmanifest in every library. */
export function installedApps() {
  const apps = new Map();
  for (const lib of libraryFolders()) {
    let files = [];
    try { files = fs.readdirSync(lib.steamapps); } catch { continue; }
    for (const f of files) {
      if (!/^appmanifest_\d+\.acf$/.test(f)) continue;
      try {
        const app = readVdfFile(path.join(lib.steamapps, f)).AppState;
        if (app?.appid) apps.set(Number(app.appid), describeManifest(app, lib));
      } catch { /* manifest mid-write; skip this round */ }
    }
  }
  return apps;
}

/** Free / total space for each library's drive. */
export async function drives() {
  const seen = new Map();
  for (const lib of libraryFolders()) {
    const key = path.parse(lib.path).root.toUpperCase();
    if (seen.has(key)) continue;
    try {
      const s = await fs.promises.statfs(lib.path);
      seen.set(key, { drive: key, library: lib.path, free: s.bavail * s.bsize, total: s.blocks * s.bsize });
    } catch { /* drive unavailable */ }
  }
  return [...seen.values()];
}

/** SteamID64 of the account that most recently signed in on this PC. */
export function mostRecentSteamId() {
  try {
    const users = readVdfFile(path.join(steamPath(), 'config', 'loginusers.vdf')).users || {};
    const ids = Object.keys(users);
    return ids.find((id) => users[id].MostRecent === '1') || ids[0] || null;
  } catch {
    return null;
  }
}
