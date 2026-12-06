// Install / uninstall jobs with no Steam prompt:
// stop Steam, add or remove the game's install record (and files), start Steam.
// Jobs requested close together share one Steam restart.
import { randomUUID } from 'node:crypto';
import { runningAppId, stopSteam, startSteam, writeInstallRecord, removeGame } from './steam-control.js';

const BATCH_WAIT_MS = 4000; // gather taps made close together into one restart
const WATCH_MS = 3000;
const KEEP_FINISHED_MS = 6 * 60 * 60 * 1000;

/**
 * Job states:
 *   queued      waiting for the next Steam restart
 *   restarting  Steam is being stopped, changed and started
 *   working     install record is in place; Steam is downloading
 *   done | failed
 */
export class Jobs {
  constructor({ installedApps, steamId }) {
    this.installedApps = installedApps; // () => Map<appid, info>
    this.steamId = steamId;
    this.jobs = new Map();
    this.cycleTimer = null;
    this.cycling = false;
    setInterval(() => this.#tick(), WATCH_MS).unref();
  }

  list() {
    const cutoff = Date.now() - KEEP_FINISHED_MS;
    for (const [id, j] of this.jobs) if (j.finishedAt && j.finishedAt < cutoff) this.jobs.delete(id);
    return [...this.jobs.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  active(appid) {
    return [...this.jobs.values()].find((j) => j.appid === appid && !j.finishedAt);
  }

  dismiss(id) {
    const j = this.jobs.get(id);
    if (j && j.state !== 'restarting') this.jobs.delete(id);
  }

  start(action, appid, name) {
    if (process.platform !== 'win32') {
      throw Object.assign(new Error('The server must run on Windows to control Steam.'), { status: 500 });
    }
    if (this.active(appid)) throw Object.assign(new Error('That game already has a job running.'), { status: 409 });
    const job = {
      id: randomUUID(),
      action,
      appid,
      name,
      state: 'queued',
      detail: 'Waiting to restart Steam…',
      startedAt: Date.now(),
      finishedAt: null,
      missingTicks: 0,
    };
    this.jobs.set(job.id, job);
    this.#scheduleCycle();
    return job;
  }

  #scheduleCycle() {
    if (this.cycleTimer || this.cycling) return;
    this.cycleTimer = setTimeout(() => {
      this.cycleTimer = null;
      this.#cycle().catch((err) => console.error('  restart cycle failed:', err));
    }, BATCH_WAIT_MS);
  }

  async #cycle() {
    const batch = [...this.jobs.values()].filter((j) => j.state === 'queued');
    if (!batch.length) return;
    this.cycling = true;
    try {
      const running = await runningAppId();
      if (running) {
        for (const job of batch) this.#finish(job, 'failed', 'A game is running on the PC. Close it, then try again.');
        return;
      }
      for (const job of batch) {
        job.state = 'restarting';
        job.detail = 'Restarting Steam…';
      }
      console.log(`  restarting Steam for: ${batch.map((j) => `${j.action} ${j.name}`).join(', ')}`);
      try {
        await stopSteam();
      } catch (err) {
        for (const job of batch) this.#finish(job, 'failed', err.message);
        return;
      }
      for (const job of batch) {
        try {
          if (job.action === 'install') {
            writeInstallRecord({ appid: job.appid, name: job.name, steamId: this.steamId });
            job.state = 'working';
            job.detail = 'Waiting for Steam to start the download…';
          } else {
            removeGame(job.appid);
            this.#finish(job, 'done', 'Uninstalled');
          }
        } catch (err) {
          this.#finish(job, 'failed', `Couldn’t change the game’s files: ${err.message}`);
        }
      }
      startSteam();
    } finally {
      this.cycling = false;
      // Taps that arrived during the restart get their own cycle.
      if ([...this.jobs.values()].some((j) => j.state === 'queued')) this.#scheduleCycle();
    }
  }

  /** Follow installs through Steam's manifest until they finish. */
  #tick() {
    const live = [...this.jobs.values()].filter((j) => j.state === 'working');
    if (!live.length) return;
    const apps = this.installedApps();
    for (const job of live) {
      const app = apps.get(job.appid);
      if (app?.state === 'installed') {
        this.#finish(job, 'done', 'Installed');
      } else if (app) {
        job.missingTicks = 0;
        job.detail = app.state === 'paused'
          ? 'Download paused in Steam'
          : app.bytesToDownload > 0 ? 'Downloading' : 'Queued in Steam';
      } else if (++job.missingTicks >= 2) {
        // Steam drops install records it won't act on (e.g. the game isn't on this account).
        this.#finish(job, 'failed', 'Steam removed the install. The game may not be available for this account.');
      }
    }
  }

  #finish(job, state, detail) {
    job.state = state;
    job.detail = detail;
    job.finishedAt = Date.now();
    console.log(`  [${job.action} ${job.appid}] ${state}: ${detail}`);
  }
}
