// Owned games and wishlist from the Steam Web API, with a small on-disk cache.
import fs from 'node:fs';
import path from 'node:path';

const API = 'https://api.steampowered.com';
const ASSET_BASE = 'https://shared.cloudflare.steamstatic.com/store_item_assets/';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export class SteamApi {
  constructor({ apiKey, steamId, cacheFile, countryCode = 'US' }) {
    this.apiKey = apiKey;
    this.steamId = steamId;
    this.cacheFile = cacheFile;
    this.countryCode = countryCode;
    this.cache = this.#loadCache();
    this.inflight = null;
  }

  #loadCache() {
    try {
      return JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
    } catch {
      return null;
    }
  }

  #saveCache() {
    fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
    fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache));
  }

  async #get(iface, params) {
    const url = new URL(`${API}/${iface}/v1/`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : v);
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (res.status === 401 || res.status === 403) throw new Error('Steam rejected the API key. Check steamApiKey in config.json.');
    if (!res.ok) throw new Error(`Steam API ${iface} answered ${res.status}`);
    return (await res.json()).response || {};
  }

  async #ownedGames() {
    const r = await this.#get('IPlayerService/GetOwnedGames', {
      key: this.apiKey,
      steamid: this.steamId,
      include_appinfo: 1,
      include_played_free_games: 1,
    });
    if (!r.games) {
      throw new Error('Steam returned no games. Set "Game details" to Public or Friends only in your Steam privacy settings.');
    }
    return r.games.map((g) => ({
      appid: g.appid,
      name: g.name,
      playtimeMinutes: g.playtime_forever || 0,
      lastPlayed: g.rtime_last_played || 0,
    }));
  }

  async #wishlist() {
    try {
      const r = await this.#get('IWishlistService/GetWishlist', { key: this.apiKey, steamid: this.steamId });
      return (r.items || []).map((w) => ({ appid: w.appid, priority: w.priority, dateAdded: w.date_added }));
    } catch {
      return null; // private wishlist is not fatal
    }
  }

  /** Store metadata (art, price, release) for many apps, 100 per request. */
  async #storeItems(appids) {
    const out = new Map();
    for (let i = 0; i < appids.length; i += 100) {
      const ids = appids.slice(i, i + 100).map((appid) => ({ appid }));
      try {
        const r = await this.#get('IStoreBrowseService/GetItems', {
          input_json: {
            ids,
            context: { language: 'english', country_code: this.countryCode },
            data_request: { include_assets: true, include_release: true, include_basic_info: true },
          },
        });
        for (const item of r.store_items || []) {
          if (item.appid) out.set(item.appid, item);
        }
      } catch { /* art falls back to default URLs */ }
    }
    return out;
  }

  async #fetchAll() {
    const [owned, wishlist] = await Promise.all([this.#ownedGames(), this.#wishlist()]);
    const ids = [...new Set([...owned.map((g) => g.appid), ...(wishlist || []).map((w) => w.appid)])];
    const store = await this.#storeItems(ids);
    const decorate = (appid, extra) => ({
      appid,
      ...art(appid, store.get(appid)),
      blurb: store.get(appid)?.basic_info?.short_description || '',
      ...extra,
    });

    this.cache = {
      fetchedAt: Date.now(),
      steamId: this.steamId,
      owned: owned.map((g) => decorate(g.appid, g)),
      wishlist: wishlist
        ? wishlist
            .map((w) => {
              const s = store.get(w.appid);
              const price = s?.best_purchase_option;
              return decorate(w.appid, {
                name: s?.name || `App ${w.appid}`,
                priority: w.priority,
                dateAdded: w.dateAdded,
                price: price?.formatted_final_price || (s?.is_free ? 'Free' : null),
                discountPct: price?.discount_pct || 0,
                releaseDate: s?.release?.steam_release_date || null,
                comingSoon: Boolean(s?.release?.is_coming_soon),
              });
            })
            .sort((a, b) => a.priority - b.priority)
        : null,
    };
    this.#saveCache();
    return this.cache;
  }

  /** Cached data; refetches when stale or forced. Concurrent callers share one fetch. */
  async data({ force = false } = {}) {
    if (this.cache && this.cache.steamId !== this.steamId) this.cache = null;
    const fresh = this.cache && Date.now() - this.cache.fetchedAt < CACHE_TTL_MS;
    if (fresh && !force) return this.cache;
    if (!this.inflight) {
      this.inflight = this.#fetchAll().finally(() => (this.inflight = null));
    }
    try {
      return await this.inflight;
    } catch (err) {
      if (this.cache && !force) return { ...this.cache, stale: true, error: err.message };
      throw err;
    }
  }
}

/** Portrait capsule + wide header URLs, preferring the store's asset paths. */
export function art(appid, storeItem) {
  const fallback = `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}`;
  const a = storeItem?.assets;
  const fmt = a?.asset_url_format;
  const url = (file) => (fmt && file ? ASSET_BASE + fmt.replace('${FILENAME}', file) : null);
  return {
    capsule: url(a?.library_capsule) || `${fallback}/library_600x900.jpg`,
    header: url(a?.header) || `${fallback}/header.jpg`,
  };
}
