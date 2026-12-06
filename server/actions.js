// Install / uninstall jobs: open the steam:// link, auto-confirm Steam's dialog,
// then follow the app's manifest until the job finishes.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'confirm-dialog.ps1');
const WATCH_MS = 3000;
const GIVE_UP_MS = 10 * 60 * 1000; // stop waiting for Steam to react after 10 min
const KEEP_FINISHED_MS = 6 * 60 * 60 * 1000;

/**
 * Job states:
 *   confirming       script is opening the link and clicking the dialog
 *   needs-attention  the dialog is waiting for a click on the PC (we keep watching)
 *   working          Steam accepted it; downloading or removing files
 *   done | failed
 */
export class Jobs {
  constructor({ installedApps }) {
    this.installedApps = installedApps; // () => Map<appid, info>
    this.jobs = new Map();
    this.timer = setInterval(() => this.#tick(), WATCH_MS);
    this.timer.unref();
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
    if (j) this.jobs.delete(id); // also lets you clear a job that's stuck
  }

  start(action, appid, name) {
    if (this.active(appid)) throw Object.assign(new Error('That game already has a job running.'), { status: 409 });
    const job = {
      id: randomUUID(),
      action,
      appid,
      name,
      state: 'confirming',
      detail: 'Opening Steam…',
      startedAt: Date.now(),
      finishedAt: null,
      missingTicks: 0,
    };
    this.jobs.set(job.id, job);
    this.#runScript(job);
    return job;
  }

  #runScript(job) {
    if (process.platform !== 'win32') {
      return this.#finish(job, 'failed', 'The server must run on Windows to control Steam.');
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Action', job.action, '-AppId', String(job.appid)],
      { windowsHide: true, timeout: 90_000 },
      (err, stdout) => {
        let r;
        try {
          r = JSON.parse(stdout.trim().split(/\r?\n/).pop());
        } catch {
          r = { ok: false, detail: err ? err.message : 'The confirm script gave no result.' };
        }
        job.confirm = r;
        if (job.finishedAt || job.state === 'working') return; // manifest watcher got there first
        if (r.ok) {
          job.state = 'working';
          job.detail = job.action === 'install' ? 'Waiting for the download to start…' : 'Removing files…';
        } else if (r.locked || r.dialogSeen) {
          job.state = 'needs-attention';
          job.detail = r.locked
            ? 'The PC is locked. Unlock it and confirm the Steam dialog.'
            : 'Steam is waiting for a click on the PC.';
        } else if (/not running/i.test(r.detail || '')) {
          this.#finish(job, 'failed', 'Steam is not running on the PC. Start Steam and try again.');
        } else {
          // No dialog seen: Steam may have started without asking. The watcher decides.
          job.state = 'working';
          job.detail = 'Waiting for Steam…';
        }
      },
    );
  }

  #tick() {
    const live = [...this.jobs.values()].filter((j) => !j.finishedAt);
    if (!live.length) return;
    const apps = this.installedApps();
    for (const job of live) {
      const app = apps.get(job.appid);
      if (job.action === 'install') {
        if (app?.state === 'installed') this.#finish(job, 'done', 'Installed');
        else if (app) {
          job.state = 'working';
          job.detail = app.state === 'paused' ? 'Download paused in Steam' : 'Downloading';
          job.seenManifest = true;
          job.missingTicks = 0;
        } else if (job.seenManifest && ++job.missingTicks >= 2) {
          this.#finish(job, 'failed', 'The download was cancelled in Steam.');
        }
      } else if (!app) {
        // Require two ticks in a row so a manifest caught mid-write doesn't count.
        if (++job.missingTicks >= 2) this.#finish(job, 'done', 'Uninstalled');
      } else {
        job.missingTicks = 0;
        if (app.state === 'uninstalling') {
          job.state = 'working';
          job.detail = 'Removing files…';
        }
      }
      if (!job.finishedAt && !job.seenManifest && job.action === 'install' && Date.now() - job.startedAt > GIVE_UP_MS) {
        this.#finish(job, 'failed', 'Steam never started the download. Check the PC.');
      }
      if (!job.finishedAt && job.action === 'uninstall' && Date.now() - job.startedAt > GIVE_UP_MS) {
        this.#finish(job, 'failed', 'Steam did not remove the game. Check the PC.');
      }
    }
  }

  #finish(job, state, detail) {
    job.state = state;
    job.detail = detail;
    job.finishedAt = Date.now();
  }
}
