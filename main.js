const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const crypto = require('crypto');
const os = require('os');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { pathToFileURL } = require('url');

const IMG = /\.(jpe?g|png|gif|webp|avif|bmp|svg|ico)$/i;
const VID = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i;
const EXTS = ['jpg','jpeg','png','gif','webp','avif','bmp','svg','ico','mp4','m4v','mov','webm','ogv','mkv'];
const isMedia = (n) => IMG.test(n) || VID.test(n);
const TEMP_DL = /\.(f\d{2,4}|temp)\.[^.]+$/i;
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return {}; } };
const writeCfg = (c) => { try { fs.writeFileSync(cfgFile(), JSON.stringify(c)); } catch {} };

// Note: Chromium's "Unsupported pixel format: -1" line is printed for every video the window opens. A switch added
// here at run time doesn't reach the process that prints it, so `npm start` passes --log-level=3 on the real command
// line instead (see package.json). `npm run debug` starts without it.

/* ---------- Settings (saved in config.json next to the last folder) ---------- */
const DEFAULTS = { defaultMode: 'move', player: '', cacheMB: 500, ffmpegPath: '', rememberView: true, startAt: 'last', fit: 'cover', readDir: 'ltr', readFit: 'screen', gifHover: true, ytdlpPath: '', gdlPath: '', convCapGB: 10 };
const getSettings = () => ({ ...DEFAULTS, ...(readCfg().settings || {}) });
function cleanSettings(p) {
  const o = {};
  if (['move', 'copy'].includes(p.defaultMode)) o.defaultMode = p.defaultMode;
  if (typeof p.player === 'string' && p.player.length <= 300 && !/[\r\n\0]/.test(p.player)) o.player = p.player.trim();
  if (typeof p.cacheMB === 'number' && isFinite(p.cacheMB)) o.cacheMB = Math.min(5000, Math.max(20, Math.round(p.cacheMB)));
  if (typeof p.ffmpegPath === 'string' && p.ffmpegPath.length <= 500 && !/[\r\n\0]/.test(p.ffmpegPath)) o.ffmpegPath = p.ffmpegPath.trim();
  if (typeof p.rememberView === 'boolean') o.rememberView = p.rememberView;
  if (['root', 'last'].includes(p.startAt)) o.startAt = p.startAt;
  if (['cover', 'contain'].includes(p.fit)) o.fit = p.fit;
  if (typeof p.gifHover === 'boolean') o.gifHover = p.gifHover;
  for (const k of ['ytdlpPath', 'gdlPath']) if (typeof p[k] === 'string' && p[k].length <= 500 && !/[\r\n\0]/.test(p[k])) o[k] = p[k].trim();
  if (typeof p.convCapGB === 'number' && isFinite(p.convCapGB)) o.convCapGB = Math.min(500, Math.max(1, Math.round(p.convCapGB)));
  if (['ltr', 'rtl'].includes(p.readDir)) o.readDir = p.readDir;
  if (['screen', 'width', 'height'].includes(p.readFit)) o.readFit = p.readFit;
  return o;
}
function setSettings(patch) {
  const next = { ...getSettings(), ...cleanSettings(patch || {}) };
  writeCfg({ ...readCfg(), settings: next });
  if ('ffmpegPath' in (patch || {})) ffmpegMissing = false;
  if ('cacheMB' in (patch || {})) pruneThumbs();
  if ('convCapGB' in (patch || {})) pruneConverted();
  return next;
}
function resetSettings() { const c = readCfg(); delete c.settings; writeCfg(c); ffmpegMissing = false; return { ...DEFAULTS }; }
function saveView(v) {
  const o = {};
  if (['all', 'image', 'video'].includes(v && v.filter)) o.filter = v.filter;
  if (['name', 'new', 'old', 'size', 'custom'].includes(v && v.sort)) o.sort = v.sort;
  if (['media', 'books'].includes(v && v.mode)) o.mode = v.mode;
  if (['name', 'new', 'pages', 'read', 'custom'].includes(v && v.bsort)) o.bsort = v.bsort;
  const z = Number(v && v.zoom); if (isFinite(z)) o.zoom = Math.min(340, Math.max(110, z));
  if (v && typeof v.path === 'string' && v.path.length < 1000) o.path = v.path;
  writeCfg({ ...readCfg(), view: o });
}
function getProgress() {
  const c = readCfg();
  return (c.progress && c.progress[c.folder]) || {};
}
function saveProgress(p) {
  const root = readCfg().folder;
  if (!root || !p || typeof p.path !== 'string' || p.path.length > 1000 || p.path === '__proto__') return;
  const page = Math.round(Number(p.page)), total = Math.round(Number(p.total));
  if (!(page >= 1 && total >= 1 && page <= total && total < 100000)) return;
  const c = readCfg();
  c.progress = c.progress || {};
  const lib = (c.progress[root] = c.progress[root] || {});
  lib[p.path] = { page, total, dir: p.dir === 'rtl' ? 'rtl' : 'ltr', t: Date.now() };
  writeCfg(c);
}
function openFile(full) {
  const p = getSettings().player;
  if (!p) return shell.openPath(full).then((err) => (err ? { error: err } : { ok: true }));
  return new Promise((res) => {
    let done = false; const fin = (r) => { if (!done) { done = true; res(r); } };
    try {
      const c = spawn(p, [full], { detached: true, stdio: 'ignore' });
      c.on('error', (e) => fin({ error: e.code === 'ENOENT' ? `Couldn’t find “${p}”. Check the video player in Settings.` : e.message }));
      c.on('spawn', () => { c.unref(); fin({ ok: true }); });
    } catch (e) { fin({ error: e.message }); }
  });
}

let win, watcher;
let pending = null; // files chosen in the "Add to library" dialog

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function safeJoin(root, rel) {
  const p = path.resolve(root, rel || '');
  return isInside(root, p) ? p : null;
}

function scan(dir) {
  const items = [], dirs = [];
  (function walk(d) {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        dirs.push(path.relative(dir, full).split(path.sep).join('/'));
        walk(full);
        continue;
      }
      const kind = IMG.test(e.name) ? 'image' : VID.test(e.name) ? 'video' : null;
      if (!kind) continue;
      if (TEMP_DL.test(e.name)) continue; // yt-dlp's unfinished pieces (title.f137.mp4, title.temp.mp4) are not real videos yet
      let st; try { st = fs.statSync(full); } catch { continue; }
      const rel = path.relative(dir, path.dirname(full)).split(path.sep).join('/');
      items.push({ name: e.name, dir: rel || '(top level)', kind, size: st.size, mtime: st.mtimeMs, url: pathToFileURL(full).href, full });
    }
  })(dir);
  return { items, dirs };
}

function watch(dir) {
  if (watcher) { watcher.close(); watcher = null; }
  let t;
  try {
    watcher = fs.watch(dir, { recursive: true }, () => {
      clearTimeout(t);
      t = setTimeout(() => win && win.webContents.send('changed'), 400);
    });
  } catch {}
}

function open(dir) {
  writeCfg({ ...readCfg(), folder: dir });
  watch(dir);
  return { folder: dir, ...scan(dir) };
}

/* ---------- Add to library ---------- */
function uniquePath(dir, name) {
  const first = path.join(dir, name);
  if (!fs.existsSync(first)) return { target: first, renamed: false };
  const ext = path.extname(name), base = path.basename(name, ext);
  for (let i = 2; ; i++) {
    const t = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(t)) return { target: t, renamed: true };
  }
}
async function moveOne(src, dest) {
  try { await fsp.rename(src, dest); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e; // different drive: copy, then remove the original
    await fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
    await fsp.unlink(src);
  }
}

async function pickSources(kind) {
  if (kind === 'folder') {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (r.canceled) return null;
    const dir = r.filePaths[0], base = path.basename(dir);
    const files = [], allDirs = [dir];
    (function walk(d) {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { allDirs.push(full); walk(full); }
        else if (isMedia(e.name)) files.push({ full, rel: path.join(base, path.relative(dir, full)) });
      }
    })(dir);
    pending = { files, dirs: [dir], allDirs };
    return { kind, label: base, count: files.length };
  }
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Photos and videos', extensions: EXTS }]
  });
  if (r.canceled) return null;
  const files = r.filePaths.filter((p) => isMedia(p)).map((full) => ({ full, rel: path.basename(full) }));
  pending = { files, dirs: [], allDirs: [] };
  return { kind, label: files.length === 1 ? path.basename(files[0].full) : files.length + ' files', count: files.length };
}

async function doImport({ destRel, mode }) {
  const root = readCfg().folder;
  if (!root || !pending || !pending.files.length) return { error: 'Nothing selected to add.' };
  const destDir = safeJoin(root, destRel);
  if (!destDir || !fs.existsSync(destDir)) return { error: 'That destination folder no longer exists.' };
  for (const d of pending.dirs) {
    if (isInside(d, destDir)) return { error: 'The destination is inside the folder you’re adding. Pick a different destination.' };
  }
  const res = { mode, done: 0, renamed: 0, skipped: 0, errors: [] };
  const files = pending.files;
  for (let i = 0; i < files.length; i++) {
    const f = files[i], name = path.basename(f.full);
    try {
      const targetDir = path.join(destDir, path.dirname(f.rel));
      await fsp.mkdir(targetDir, { recursive: true });
      if (path.resolve(path.join(targetDir, name)) === path.resolve(f.full)) { res.skipped++; continue; }
      const { target, renamed } = uniquePath(targetDir, name); // never overwrites
      if (mode === 'copy') await fsp.copyFile(f.full, target, fs.constants.COPYFILE_EXCL);
      else await moveOne(f.full, target);
      res.done++; if (renamed) res.renamed++;
    } catch (e) {
      res.errors.push(`${name}: ${e.code || e.message}`);
    }
    if (win && (i % 5 === 0 || i === files.length - 1)) win.webContents.send('progress', { i: i + 1, total: files.length });
  }
  if (mode === 'move') { // tidy up source folders that are now empty (non-empty ones are left alone)
    const ds = [...pending.allDirs].sort((a, b) => b.length - a.length);
    for (const d of ds) { try { await fsp.rmdir(d); } catch {} }
  }
  pending = null;
  return res;
}

async function makeFolder({ parentRel, name }) {
  const root = readCfg().folder;
  const clean = String(name || '').trim();
  if (!root) return { error: 'No library folder is open.' };
  if (!clean || clean === '.' || clean === '..' || /[\\/\0]/.test(clean)) return { error: 'Enter a folder name without slashes.' };
  const parent = safeJoin(root, parentRel);
  if (!parent) return { error: 'Invalid location.' };
  const full = path.join(parent, clean);
  if (fs.existsSync(full)) return { error: 'A folder with that name already exists there.' };
  try { await fsp.mkdir(full); } catch (e) { return { error: e.code || e.message }; }
  return { rel: path.relative(root, full).split(path.sep).join('/') };
}

/* ---------- Thumbnails (photos, GIFs and videos) made by ffmpeg and cached on disk ---------- */
// The window only ever loads these small pictures, so scrolling a big library never decodes full-size originals.
const THUMB_W = 400, THUMB_VER = 'v2';
const thumbDir = () => path.join(app.getPath('userData'), 'thumbs');
let ffmpegMissing = false, made = 0, thumbRunning = 0;
const thumbQueue = [], inflight = new Map();
const thumbJobs = () => Math.max(1, Math.min(4, os.cpus().length - 1)); // leave a core for the window
function runFfmpeg(args) {
  return new Promise((res) => {
    const child = execFile(getSettings().ffmpegPath || 'ffmpeg', args, { timeout: 30000 }, (err) => {
      if (!err) return res('ok');
      res(err.code === 'ENOENT' ? 'enoent' : 'fail');
    });
    try { if (child && child.pid) os.setPriority(child.pid, 10); } catch {} // background priority, so the UI stays smooth
  });
}
async function listThumbs() {
  const out = [];
  try {
    for (const n of await fsp.readdir(thumbDir())) {
      const p = path.join(thumbDir(), n);
      try { const st = await fsp.stat(p); out.push({ p, size: st.size, t: st.mtimeMs }); } catch {}
    }
  } catch {}
  return out;
}
let pruning = false;
async function pruneThumbs() {
  if (pruning) return; // one pass at a time, so overlapping passes can't delete too much
  pruning = true;
  try { await pruneOnce(); } finally { pruning = false; }
}
async function pruneOnce() {
  const files = await listThumbs();
  let total = files.reduce((a, f) => a + f.size, 0);
  const cap = getSettings().cacheMB * 1024 * 1024, target = cap * 0.8;
  if (total <= cap) return;
  files.sort((a, b) => a.t - b.t); // oldest first
  for (const f of files) {
    if (total <= target) break;
    try { await fsp.unlink(f.p); total -= f.size; } catch {}
  }
}
async function makeThumb(full, out, st) {
  const isImg = IMG.test(full);
  for (const ss of isImg ? [null] : ['1', '0']) { // second try for videos shorter than one second
    const args = ['-y', '-v', 'error'];
    if (isImg) { if (/\.jpe?g$/i.test(full) && st.size > 3 * 1024 * 1024) args.push('-lowres', '2'); } // decode big JPEGs at 1/4 size: much faster
    else args.push('-ss', ss);
    args.push('-i', full, '-frames:v', '1', '-vf', `scale=${THUMB_W}:-2`, '-pix_fmt', 'yuvj420p', '-q:v', '5', out);
    const r = await runFfmpeg(args);
    if (r === 'enoent') return { error: 'no-ffmpeg' };
    if (r === 'ok' && fs.existsSync(out) && fs.statSync(out).size > 0) return { ok: true };
  }
  try { fs.unlinkSync(out); } catch {}
  return { error: 'failed' };
}
function scheduleThumb(full, key, job) {
  return new Promise((resolve) => { thumbQueue.push({ full, key, job, resolve }); pumpThumbs(); });
}
function pumpThumbs() {
  while (thumbRunning < thumbJobs() && thumbQueue.length) {
    const j = thumbQueue.pop(); // newest request first: that is what is on screen right now
    thumbRunning++;
    j.job().then(j.resolve, (e) => j.resolve({ error: e.message })).finally(() => { thumbRunning--; pumpThumbs(); });
  }
}
function cancelThumbs(list) { // tiles that scrolled out of view before their turn
  if (!Array.isArray(list)) return 0;
  const set = new Set(list.filter((x) => typeof x === 'string')); let n = 0;
  for (let i = thumbQueue.length - 1; i >= 0; i--) {
    if (!set.has(thumbQueue[i].full)) continue;
    const j = thumbQueue.splice(i, 1)[0]; inflight.delete(j.key); j.resolve({ error: 'canceled' }); n++;
  }
  return n;
}
async function getThumb(full) {
  if (ffmpegMissing) return { error: 'no-ffmpeg' };
  if (typeof full !== 'string' || !isMedia(full)) return { error: 'failed' };
  let st;
  try { st = await fsp.stat(full); } catch { return { error: 'missing' }; }
  const key = crypto.createHash('sha1').update(`${path.basename(full)}|${st.size}|${Math.floor(st.mtimeMs)}|${THUMB_VER}|${THUMB_W}`).digest('hex');
  const out = path.join(thumbDir(), key + '.jpg');
  try { await fsp.access(out); const now = new Date(); fsp.utimes(out, now, now).catch(() => {}); return { url: pathToFileURL(out).href }; } catch {}
  if (inflight.has(key)) return inflight.get(key);
  await fsp.mkdir(thumbDir(), { recursive: true });
  const p = scheduleThumb(full, key, async () => {
    const r = await makeThumb(full, out, st);
    if (r.error === 'no-ffmpeg') { ffmpegMissing = true; return r; }
    if (r.error) return r;
    if (++made % 50 === 0) pruneThumbs();
    return { url: pathToFileURL(out).href };
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
async function thumbStats() { const f = await listThumbs(); return { count: f.length, bytes: f.reduce((a, x) => a + x.size, 0) }; }
async function clearThumbs() {
  const f = await listThumbs(); let n = 0;
  for (const x of f) { try { await fsp.unlink(x.p); n++; } catch {} }
  return { count: n };
}



/* ---------- Checking a video's format before the window tries to play it ---------- */
const probeCache = new Map();
function ffprobeCmd() {
  const ff = getSettings().ffmpegPath;
  if (!ff) return 'ffprobe';
  const base = path.basename(ff);
  return /ffmpeg/i.test(base) ? path.join(path.dirname(ff), base.replace(/ffmpeg/i, 'ffprobe')) : 'ffprobe';
}
async function probeVideo(full) {
  if (typeof full !== 'string' || !VID.test(full)) return { error: 'failed' };
  let st;
  try { st = await fsp.stat(full); } catch { return { error: 'missing' }; }
  const key = `${full}|${st.size}|${Math.floor(st.mtimeMs)}`;
  if (probeCache.has(key)) return probeCache.get(key);
  const r = await new Promise((res) => {
    execFile(ffprobeCmd(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt,width,height:format=duration', '-of', 'json', full], { timeout: 15000 }, (err, stdout) => {
      if (err) return res({ error: err.code === 'ENOENT' ? 'no-ffprobe' : 'failed' });
      try {
        const j = JSON.parse(stdout), s = (j.streams || [])[0];
        res(s && s.codec_name ? { ok: true, codec: String(s.codec_name).toLowerCase(), pix_fmt: s.pix_fmt || '', width: s.width || 0, height: s.height || 0, duration: parseFloat((j.format || {}).duration) || 0 } : { error: 'failed' });
      } catch { res({ error: 'failed' }); }
    });
  });
  if (r.ok) { if (probeCache.size > 2000) probeCache.clear(); probeCache.set(key, r); }
  return r;
}


/* ---------- Converting videos the window can't play (HEVC and others) into a playable copy ---------- */
const convDir = () => path.join(app.getPath('userData'), 'converted');
const convJobs = new Map(), convQueue = []; // jobs by source path; waiting jobs
let convActive = null;
async function convKeyOf(full) {
  const st = await fsp.stat(full);
  return crypto.createHash('sha1').update(`${path.basename(full)}|${st.size}|${Math.floor(st.mtimeMs)}|conv1`).digest('hex');
}
function convEmit(j) {
  if (win && !win.isDestroyed()) win.webContents.send('conv-update', { full: j.full, state: j.state, pct: Math.round(j.pct), eta: j.eta, error: j.error || '', url: j.url || '' });
}
async function convertStatus(full) {
  if (typeof full !== 'string' || !VID.test(full)) return { state: 'none' };
  const j = convJobs.get(full);
  if (j && (j.state === 'running' || j.state === 'queued')) return { state: j.state, pct: Math.round(j.pct), eta: j.eta };
  let key;
  try { key = await convKeyOf(full); } catch { return { state: 'none' }; }
  const out = path.join(convDir(), key + '.mp4');
  if (fs.existsSync(out)) { const now = new Date(); fsp.utimes(out, now, now).catch(() => {}); return { state: 'ready', url: pathToFileURL(out).href }; }
  if (j && j.state === 'failed') return { state: 'failed', error: j.error };
  return { state: 'none' };
}
async function convertStart(full) {
  if (typeof full !== 'string' || !VID.test(full)) return { error: 'That isn’t a video file.' };
  const cur = await convertStatus(full);
  if (['ready', 'running', 'queued'].includes(cur.state)) return cur;
  let key;
  try { key = await convKeyOf(full); } catch { return { error: 'That file no longer exists.' }; }
  const p = await probeVideo(full);
  const job = { full, key, out: path.join(convDir(), key + '.mp4'), state: 'queued', pct: 0, eta: 0, duration: (p && p.duration) || 0, error: '' };
  convJobs.set(full, job); convQueue.push(job); convEmit(job); pumpConv();
  return { state: 'queued' };
}
function pumpConv() {
  if (convActive || !convQueue.length) return;
  const job = convQueue.shift();
  if (job.state !== 'queued') { pumpConv(); return; }
  convActive = job; job.state = 'running'; convEmit(job);
  try { fs.mkdirSync(convDir(), { recursive: true }); } catch {}
  const tmp = job.out.replace(/\.mp4$/, '.part.mp4');
  // H.264 + AAC in an MP4 plays anywhere in the window; capped at 1080p so it finishes in reasonable time
  const args = ['-y', '-v', 'error', '-nostdin', '-i', job.full, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf', "scale=-2:'min(1080,ih)'", '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp];
  let child, errTail = '', speed = 0;
  try { child = spawn(getSettings().ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { endConv(job, tmp, e.message); return; }
  job.child = child;
  child.stdout.on('data', lineSplitter((l) => {
    const t = /^out_time_(?:us|ms)=(\d+)/.exec(l), s = /^speed=\s*([\d.]+)x/.exec(l);
    if (s) speed = parseFloat(s[1]);
    if (t && job.duration) {
      const sec = Number(t[1]) / 1e6;
      job.pct = Math.min(99, (sec / job.duration) * 100);
      if (speed > 0) job.eta = Math.max(0, Math.round((job.duration - sec) / speed));
      const now = Date.now();
      if (!job._t || now - job._t > 400) { job._t = now; convEmit(job); }
    }
  }));
  child.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-600); });
  child.on('error', (e) => endConv(job, tmp, e.code === 'ENOENT' ? 'ffmpeg isn’t installed. Install it to convert videos.' : e.message));
  child.on('close', (code) => {
    const last = errTail.split('\n').map((x) => x.trim()).filter(Boolean).pop();
    endConv(job, tmp, code === 0 ? '' : (last || 'ffmpeg stopped unexpectedly.'));
  });
}
function endConv(job, tmp, errMsg) {
  if (job._done) return;
  job._done = true; convActive = null;
  if (job.state === 'canceled') { try { fs.unlinkSync(tmp); } catch {} convJobs.delete(job.full); convEmit(job); pumpConv(); return; }
  if (!errMsg) {
    try { fs.renameSync(tmp, job.out); job.state = 'ready'; job.pct = 100; job.eta = 0; job.url = pathToFileURL(job.out).href; }
    catch (e) { errMsg = fs.existsSync(tmp) ? e.message : 'The conversion produced no file.'; }
  }
  if (errMsg) { job.state = 'failed'; job.error = errMsg; try { fs.unlinkSync(tmp); } catch {} }
  convEmit(job);
  if (job.state === 'ready') { convJobs.delete(job.full); pruneConverted(); }
  pumpConv();
}
function convertCancel(full) {
  const j = convJobs.get(full);
  if (!j) return false;
  if (j.state === 'queued') { j.state = 'canceled'; const i = convQueue.indexOf(j); if (i >= 0) convQueue.splice(i, 1); convJobs.delete(full); convEmit(j); return true; }
  if (j.state === 'running') { j.state = 'canceled'; try { j.child.kill(); } catch {} return true; }
  if (j.state === 'failed') { convJobs.delete(full); return true; }
  return false;
}
async function listConverted() {
  const out = [];
  try {
    for (const n of await fsp.readdir(convDir())) {
      if (!/\.mp4$/.test(n) || /\.part\.mp4$/.test(n)) continue;
      const p = path.join(convDir(), n);
      try { const st = await fsp.stat(p); out.push({ p, size: st.size, t: st.mtimeMs }); } catch {}
    }
  } catch {}
  return out;
}
let pruningConv = false;
async function pruneConverted() {
  if (pruningConv) return;
  pruningConv = true;
  try {
    const files = await listConverted(), cap = getSettings().convCapGB * 1024 ** 3;
    let total = files.reduce((a, f) => a + f.size, 0);
    files.sort((a, b) => a.t - b.t); // least recently watched first
    for (const f of files) { if (total <= cap) break; try { await fsp.unlink(f.p); total -= f.size; } catch {} }
  } finally { pruningConv = false; }
}
async function convertStats() { const f = await listConverted(); return { count: f.length, bytes: f.reduce((a, x) => a + x.size, 0) }; }
async function convertClear() { const f = await listConverted(); let n = 0; for (const x of f) { try { await fsp.unlink(x.p); n++; } catch {} } return { count: n }; }

/* ---------- Download tools (yt-dlp, gallery-dl) ---------- */
const toolsDir = () => path.join(app.getPath('userData'), 'tools');
const isWin = process.platform === 'win32', isMac = process.platform === 'darwin';
const exeName = (n) => (isWin ? n + '.exe' : n);

function toolCmd(name) {
  const s = getSettings();
  const custom = name === 'yt-dlp' ? s.ytdlpPath : s.gdlPath;
  if (custom) return { cmd: custom, source: 'custom' };
  const local = path.join(toolsDir(), exeName(name));
  if (fs.existsSync(local)) return { cmd: local, source: 'app' };
  return { cmd: name, source: 'system' };
}
function runVersion(cmd, args = ['--version']) {
  return new Promise((res) => {
    execFile(cmd, args, { timeout: 25000 }, (err, stdout, stderr) => {
      if (err) return res({ ok: false, code: err.code, msg: String(err.message).split('\n')[0] });
      res({ ok: true, version: String(stdout || stderr).split('\n')[0].trim() });
    });
  });
}
async function toolStatus() {
  const out = {};
  for (const n of ['yt-dlp', 'gallery-dl']) {
    const t = toolCmd(n), r = await runVersion(t.cmd);
    out[n] = { found: r.ok, version: r.version || '', source: t.source, error: r.ok || r.code === 'ENOENT' ? '' : r.msg };
  }
  const ffPath = getSettings().ffmpegPath, ff = await runVersion(ffPath || 'ffmpeg', ['-version']);
  out.ffmpeg = { found: ff.ok, version: ff.ok ? (ff.version.replace(/^ffmpeg version\s*/, '').split(' ')[0]) : '', source: ffPath ? 'custom' : 'system' };
  return out;
}

async function fetchT(url, opts = {}, ms = 20000) { // time limit applies until the response headers arrive
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}
async function downloadFile(url, destPath, onProgress) {
  const res = await fetchT(url, {}, 30000);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  if (!/^https:/.test(res.url)) throw new Error('Refused an insecure redirect.');
  const total = Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256'), out = fs.createWriteStream(destPath), reader = res.body.getReader();
  let got = 0;
  await new Promise((resolve, reject) => {
    out.on('error', reject);
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          hash.update(value); got += value.length;
          if (!out.write(value)) await new Promise((r) => out.once('drain', r));
          if (onProgress && total) onProgress(got / total);
        }
        out.end(resolve);
      } catch (e) { out.destroy(); reject(e); }
    })();
  });
  return hash.digest('hex');
}
async function gdlSources() {
  const list = [];
  if (!isMac) { // stable releases are published on Codeberg; GitHub only mirrors the version tag
    try {
      const r = await fetchT('https://github.com/mikf/gallery-dl/releases/latest', { method: 'HEAD' }, 15000);
      const m = /\/tag\/([^/?#]+)/.exec(r.url);
      if (m) list.push({ label: 'official release (Codeberg)', url: `https://codeberg.org/mikf/gallery-dl/releases/download/${m[1]}/${isWin ? 'gallery-dl.exe' : 'gallery-dl.bin'}` });
    } catch {}
  }
  list.push({ label: 'nightly build (GitHub)', url: `https://github.com/gdl-org/builds/releases/latest/download/${isWin ? 'gallery-dl_windows.exe' : isMac ? 'gallery-dl_macos' : 'gallery-dl_linux'}` });
  return list;
}
const installing = new Set();
async function installTool(name, onProgress) {
  if (!['yt-dlp', 'gallery-dl'].includes(name)) return { error: 'Unknown tool.' };
  if (installing.has(name)) return { error: 'Already installing.' };
  if (name === 'gallery-dl' && !isMac && process.arch !== 'x64') return { error: 'No standalone gallery-dl build exists for this CPU. Install it with: pipx install gallery-dl' };
  installing.add(name);
  try {
    fs.mkdirSync(toolsDir(), { recursive: true });
    const final = path.join(toolsDir(), exeName(name)), tmp = final + '.download';
    let sources, sumsUrl = null, assetName = null;
    if (name === 'yt-dlp') {
      assetName = isWin ? (process.arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe') : isMac ? 'yt-dlp_macos' : (process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux');
      sources = [{ label: 'official release (GitHub)', url: `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${assetName}` }];
      sumsUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS';
    } else sources = await gdlSources();
    let lastErr = 'No download source worked.';
    for (const src of sources) {
      try {
        const hex = await downloadFile(src.url, tmp, onProgress);
        let verified = false;
        if (sumsUrl) {
          const text = await (await fetchT(sumsUrl, {}, 20000)).text();
          const line = text.split('\n').map((l) => l.trim()).find((l) => l.endsWith(' ' + assetName) || l.endsWith('*' + assetName));
          const want = line && line.split(/\s+/)[0].toLowerCase();
          if (!want) throw new Error('No checksum was published for ' + assetName);
          if (want !== hex) throw new Error('Checksum mismatch, the file was discarded.');
          verified = true;
        }
        if (!isWin) fs.chmodSync(tmp, 0o755);
        fs.renameSync(tmp, final);
        const v = await runVersion(final);
        if (!v.ok) { try { fs.unlinkSync(final); } catch {} throw new Error('The downloaded file wouldn’t run: ' + v.msg); }
        return { ok: true, version: v.version, verified, from: src.label };
      } catch (e) { lastErr = e.name === 'AbortError' ? 'Timed out connecting to ' + new URL(src.url).host : e.message; try { fs.unlinkSync(tmp); } catch {} }
    }
    return { error: lastErr };
  } finally { installing.delete(name); }
}

/* ---------- Download queue ---------- */
const jobs = [], procs = new Map(), MAX_JOBS = 2;
let jobSeq = 0;
const BROWSERS = ['firefox', 'chrome', 'chromium', 'brave', 'edge', 'vivaldi'];
const publicJob = (j) => ({ id: j.id, url: j.url, kind: j.kind, destRel: j.destRel, impersonate: j.impersonate, cookies: j.cookies, status: j.status, pct: j.pct, speed: j.speed, eta: j.eta, files: j.files, title: j.title, error: j.error });
const emitJobs = () => { if (win && !win.isDestroyed()) win.webContents.send('dl-update', jobs.map(publicJob)); };

function addJob(o) {
  const root = readCfg().folder;
  if (!root) return { error: 'Open a library folder first.' };
  let u;
  try { u = new URL(String((o && o.url) || '').trim()); } catch { return { error: 'That doesn’t look like a web link.' }; }
  if (!['http:', 'https:'].includes(u.protocol)) return { error: 'Only http and https links are supported.' };
  const dest = safeJoin(root, o.destRel);
  if (!dest || !fs.existsSync(dest)) return { error: 'Pick a destination folder inside your library.' };
  const folderName = String(o.folderName || '').trim();
  if (folderName && (folderName === '.' || folderName === '..' || /[\\/\0]/.test(folderName) || folderName.length > 150)) return { error: 'The folder name can’t contain slashes.' };
  const cookies = BROWSERS.includes(o.cookies) ? o.cookies : '';
  const job = { id: ++jobSeq, impersonate: !!o.impersonate && o.kind !== 'gallery', cookies, url: u.href, kind: o.kind === 'gallery' ? 'gallery' : 'video', destRel: o.destRel || '', destDir: dest, folderName, playlist: !!o.playlist, status: 'queued', pct: 0, speed: '', eta: '', files: 0, title: '', error: '', tail: [], dest: new Set() };
  jobs.push(job); emitJobs(); pumpJobs();
  return { id: job.id };
}
function pumpJobs() {
  let running = jobs.filter((j) => j.status === 'running').length;
  for (const j of jobs) if (running < MAX_JOBS && j.status === 'queued') { running++; runJob(j); }
}
function explain(job) {
  const text = job.tail.join('\n');
  if (/Unsupported URL|No suitable extractor/i.test(text)) return job.kind === 'video' ? 'yt-dlp doesn’t support this link. If it’s a gallery or comic page, try “Images” instead.' : 'gallery-dl doesn’t support this link. If it’s a video page, try “Video” instead.';
  if (/install the required impersonation dependency|curl_cffi|impersonate target .* is not available|no impersonate target is available/i.test(text)) return 'This copy of yt-dlp has no browser-impersonation support. In Settings under Download tools, install MediaViewer’s own copy of yt-dlp, which includes it.';
  if (/Cloudflare/i.test(text)) {
    if (!job.impersonate && job.kind === 'video') return 'The site blocked the download with a Cloudflare check. Try again with “Try browser impersonation” turned on.';
    if (!job.cookies) return 'The site still blocked the download. Open the page in your browser first, then choose that browser under “Use cookies from my browser” and try again.';
    return 'The site still blocked the download, which usually means it needs an interactive check this tool can’t pass.';
  }
  if (job.cookies && /cookie/i.test(text) && /(could not find|not found|failed|unable|cannot|can't|no such)/i.test(text)) return `Couldn’t read cookies from ${job.cookies}. Make sure that browser is installed and fully closed, or pick another one.`;
  const e = [...job.tail].reverse().find((l) => /^ERROR:|\[error\]|error:/i.test(l));
  return (e || job.tail[job.tail.length - 1] || 'The download failed.').slice(0, 300);
}
function onLine(job, raw) {
  const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (!line) return;
  job.tail.push(line); if (job.tail.length > 25) job.tail.shift();
  if (job.kind === 'video') {
    if (line.startsWith('PROG|')) {
      const [, pct, spd, eta] = line.split('|'), n = parseFloat(pct);
      if (isFinite(n)) job.pct = n;
      job.speed = (spd || '').trim().replace(/^(Unknown.*|NA)$/, ''); job.eta = (eta || '').trim().replace(/^(Unknown|NA)$/, '');
    } else {
      const m = /^\[download\] Destination: (.+)$/.exec(line);
      if (m) { job.dest.add(m[1]); if (!job.title) job.title = path.basename(m[1]).replace(/\.f\d+(\.[^.]+)$/, '$1').replace(/\.[^.]+$/, ''); }
    }
  } else if (!line.startsWith('[') && !line.startsWith('#')) {
    job.files++;
    if (!job.title) job.title = path.basename(path.dirname(line));
  }
  const now = Date.now();
  if (!job._t || now - job._t > 250) { job._t = now; emitJobs(); }
}
function lineSplitter(cb) {
  let buf = '';
  return (chunk) => { buf += chunk.toString('utf8'); const parts = buf.split(/\r?\n|\r/); buf = parts.pop(); parts.forEach(cb); };
}
function runJob(job) {
  job.status = 'running'; emitJobs();
  const t = toolCmd(job.kind === 'video' ? 'yt-dlp' : 'gallery-dl');
  let args;
  if (job.kind === 'video') {
    args = ['--newline', '--no-mtime', '--progress-template', 'download:PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s', '-P', job.destDir, '-o', '%(title).150B [%(id)s].%(ext)s', '--merge-output-format', 'mp4', job.playlist ? '--yes-playlist' : '--no-playlist'];
    const ff = getSettings().ffmpegPath; if (ff) args.push('--ffmpeg-location', ff);
    if (job.impersonate) args.push('--extractor-args', 'generic:impersonate');
    if (job.cookies) args.push('--cookies-from-browser', job.cookies);
    args.push('--', job.url);
  } else {
    args = [...(job.folderName ? ['-D', path.join(job.destDir, job.folderName)] : ['-d', job.destDir]), '--no-mtime', ...(job.cookies ? ['--cookies-from-browser', job.cookies] : []), '--', job.url];
  }
  let child;
  try { child = spawn(t.cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { return finishJob(job, 1, e.message); }
  procs.set(job.id, child);
  child.stdout.on('data', lineSplitter((l) => onLine(job, l)));
  child.stderr.on('data', lineSplitter((l) => onLine(job, l)));
  let ended = false;
  child.on('error', (e) => { if (ended) return; ended = true; procs.delete(job.id); finishJob(job, 1, e.code === 'ENOENT' ? `${job.kind === 'video' ? 'yt-dlp' : 'gallery-dl'} isn’t installed. Install it in Settings under Download tools.` : e.message); });
  child.on('close', (code) => { if (ended) return; ended = true; procs.delete(job.id); finishJob(job, code); });
}
function cleanPartials(job) { // a canceled or failed video leaves half-finished files behind; remove them
  for (const d of job.dest || []) {
    const abs = path.resolve(d);
    if (!isInside(job.destDir, abs)) continue;
    for (const suffix of ['.part', '.ytdl']) { try { fs.unlinkSync(abs + suffix); } catch {} }
  }
}
function finishJob(job, code, msg) {
  if (job.status === 'canceled') { cleanPartials(job); emitJobs(); pumpJobs(); return; }
  if (code === 0) { job.status = 'done'; job.pct = 100; }
  else { job.status = 'failed'; job.error = msg || explain(job); cleanPartials(job); }
  emitJobs(); pumpJobs();
}
function cancelJob(id) {
  const j = jobs.find((x) => x.id === id);
  if (!j || !['queued', 'running'].includes(j.status)) return false;
  j.status = 'canceled';
  const c = procs.get(id); if (c) { try { c.kill(); } catch {} }
  emitJobs(); pumpJobs(); return true;
}
function removeJob(id) {
  const i = jobs.findIndex((x) => x.id === id);
  if (i < 0 || ['queued', 'running'].includes(jobs[i].status)) return false;
  jobs.splice(i, 1); emitJobs(); return true;
}
function retryJob(id, o) {
  const j = jobs.find((x) => x.id === id);
  if (!j || ['queued', 'running'].includes(j.status)) return { error: 'That download can’t be retried right now.' };
  const r = addJob({ url: j.url, destRel: j.destRel, kind: j.kind, folderName: j.folderName, playlist: j.playlist, cookies: j.cookies, impersonate: o && 'impersonate' in o ? !!o.impersonate : j.impersonate });
  if (!r.error) removeJob(id);
  return r;
}
function clearJobs() { for (let i = jobs.length - 1; i >= 0; i--) if (!['queued', 'running'].includes(jobs[i].status)) jobs.splice(i, 1); emitJobs(); }

/* ---------- Library data: favorites, video positions, custom order, moving, trash ---------- */
const badKey = (k) => typeof k !== 'string' || k.length > 1000 || ['__proto__', 'constructor', 'prototype'].includes(k);
const toRel = (root, p) => path.relative(root, p).split(path.sep).join('/');
function getMeta() {
  const c = readCfg(), m = (c.meta && c.meta[c.folder]) || {};
  return { fav: m.fav || {}, vpos: m.vpos || {}, order: m.order || {} };
}
function mutateLib(fn) { // fn(meta, bookProgress)
  const c = readCfg();
  if (!c.folder) return false;
  c.meta = c.meta || {}; c.progress = c.progress || {};
  const m = (c.meta[c.folder] = c.meta[c.folder] || {});
  m.fav = m.fav || {}; m.vpos = m.vpos || {}; m.order = m.order || {};
  const prog = (c.progress[c.folder] = c.progress[c.folder] || {});
  fn(m, prog); writeCfg(c); return true;
}
function setFav({ keys, value } = {}) {
  if (!Array.isArray(keys)) return;
  mutateLib((m) => { for (const k of keys.slice(0, 5000)) { if (badKey(k) || !/^[fd]:/.test(k)) continue; if (value) m.fav[k] = 1; else delete m.fav[k]; } });
}
function setVpos(p) {
  if (!p || badKey(p.path)) return;
  mutateLib((m) => {
    if (p.clear) { delete m.vpos[p.path]; return; }
    const t = Number(p.t), d = Number(p.d);
    if (!isFinite(t) || !isFinite(d) || d <= 0 || t < 0) return;
    m.vpos[p.path] = { t: p.done ? 0 : Math.round(t), d: Math.round(d), done: !!p.done, at: Date.now() };
  });
}
function setOrder({ dir, list } = {}) {
  if (badKey(dir) || !Array.isArray(list) || list.length > 5000) return;
  const clean = list.filter((e) => typeof e === 'string' && e.length <= 300 && /^[fd]:.+/.test(e));
  mutateLib((m) => { if (clean.length) m.order[dir] = clean; else delete m.order[dir]; });
}
function clearProgress({ paths } = {}) {
  if (!Array.isArray(paths)) return;
  mutateLib((m, prog) => { for (const p of paths.slice(0, 5000)) if (!badKey(p)) delete prog[p]; });
}
function cleanItems(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set(), out = [];
  for (const it of items.slice(0, 5000)) {
    if (!it || badKey(it.rel) || it.rel === '' || seen.has(it.rel)) continue;
    seen.add(it.rel); out.push({ rel: it.rel, isDir: !!it.isDir });
  }
  return out;
}
function pruneNested(items) { // drop items that sit inside another selected folder
  const dirs = items.filter((i) => i.isDir).map((i) => i.rel);
  return items.filter((i) => !dirs.some((d) => i.rel !== d && i.rel.startsWith(d + '/')));
}
function mapRel(renames, p) {
  for (const r of renames) {
    if (p === r.oldRel) return r.newRel;
    if (r.isDir && p.startsWith(r.oldRel + '/')) return r.newRel + p.slice(r.oldRel.length);
  }
  return null;
}
const parentKey = (rel) => { const d = path.posix.dirname(rel); return d === '.' ? '' : d; };
function remapMeta(renames) { // moved items keep their favorites, positions, progress and custom order
  mutateLib((m, prog) => {
    for (const k of Object.keys(m.fav)) { const n = mapRel(renames, k.slice(2)); if (n !== null) { delete m.fav[k]; m.fav[k.slice(0, 2) + n] = 1; } }
    for (const k of Object.keys(m.vpos)) { const n = mapRel(renames, k); if (n !== null) { m.vpos[n] = m.vpos[k]; delete m.vpos[k]; } }
    for (const k of Object.keys(prog)) { const n = mapRel(renames, k); if (n !== null) { prog[n] = prog[k]; delete prog[k]; } }
    for (const k of Object.keys(m.order)) { const n = mapRel(renames, k); if (n !== null) { m.order[n] = m.order[k]; delete m.order[k]; } }
    for (const r of renames) {
      const pk = parentKey(r.oldRel), l = m.order[pk];
      if (l) { const e = (r.isDir ? 'd:' : 'f:') + path.posix.basename(r.oldRel); m.order[pk] = l.filter((x) => x !== e); }
    }
  });
}
function purgeMeta(items) {
  const hit = (p) => items.some((i) => p === i.rel || (i.isDir && p.startsWith(i.rel + '/')));
  mutateLib((m, prog) => {
    for (const k of Object.keys(m.fav)) if (hit(k.slice(2))) delete m.fav[k];
    for (const k of Object.keys(m.vpos)) if (hit(k)) delete m.vpos[k];
    for (const k of Object.keys(prog)) if (hit(k)) delete prog[k];
    for (const k of Object.keys(m.order)) if (hit(k)) delete m.order[k];
    for (const i of items) {
      const pk = parentKey(i.rel), l = m.order[pk];
      if (l) m.order[pk] = l.filter((x) => x !== (i.isDir ? 'd:' : 'f:') + path.posix.basename(i.rel));
    }
  });
}
async function moveEntry(src, target, isDir) {
  try { await fsp.rename(src, target); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e; // different drive: copy, then remove the original
    if (isDir) { await fsp.cp(src, target, { recursive: true, errorOnExist: true, force: false }); await fsp.rm(src, { recursive: true, force: true }); }
    else { await fsp.copyFile(src, target, fs.constants.COPYFILE_EXCL); await fsp.unlink(src); }
  }
}
async function moveItems({ items, destRel, mode } = {}) {
  const root = readCfg().folder;
  const list = pruneNested(cleanItems(items));
  if (!root || !list.length) return { error: 'Nothing selected.' };
  const destDir = safeJoin(root, destRel);
  if (!destDir || !fs.existsSync(destDir)) return { error: 'That destination folder no longer exists.' };
  const res = { mode: mode === 'copy' ? 'copy' : 'move', done: 0, renamed: 0, skipped: 0, errors: [] }, renames = [];
  for (const it of list) {
    const name = path.basename(it.rel), src = safeJoin(root, it.rel);
    try {
      if (!src || !fs.existsSync(src)) { res.errors.push(`${name}: not found`); continue; }
      const isDir = fs.statSync(src).isDirectory();
      if (isDir && isInside(src, destDir)) { res.errors.push(`${name}: can’t go into itself`); continue; }
      if (path.resolve(path.dirname(src)) === path.resolve(destDir)) { res.skipped++; continue; }
      const { target, renamed } = uniquePath(destDir, name); // never overwrites
      if (res.mode === 'copy') {
        if (isDir) await fsp.cp(src, target, { recursive: true, errorOnExist: true, force: false });
        else await fsp.copyFile(src, target, fs.constants.COPYFILE_EXCL);
      } else { await moveEntry(src, target, isDir); renames.push({ oldRel: it.rel, newRel: toRel(root, target), isDir }); }
      res.done++; if (renamed) res.renamed++;
    } catch (e) { res.errors.push(`${name}: ${e.code || e.message}`); }
  }
  if (renames.length) remapMeta(renames);
  return res;
}
async function trashItems({ items } = {}) {
  const root = readCfg().folder;
  const list = pruneNested(cleanItems(items));
  if (!root || !list.length) return { error: 'Nothing selected.' };
  const detail = list.slice(0, 8).map((i) => '• ' + path.basename(i.rel)).join('\n') + (list.length > 8 ? `\n…and ${list.length - 8} more` : '');
  const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Move to trash', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Move to trash', message: `Move ${list.length} item${list.length === 1 ? '' : 's'} to the trash?`, detail: detail + '\n\nYou can restore them from your trash.' });
  if (r.response !== 0) return { canceled: true };
  const res = { done: 0, errors: [] }, ok = [];
  for (const it of list) {
    const src = safeJoin(root, it.rel);
    try {
      if (!src || path.resolve(src) === path.resolve(root)) throw new Error('invalid path');
      await shell.trashItem(src); res.done++; ok.push(it);
    } catch (e) { res.errors.push(`${path.basename(it.rel)}: ${e.message}`); }
  }
  if (ok.length) purgeMeta(ok);
  return res;
}

if (typeof module !== 'undefined') module.exports = { _setWin: (w) => { win = w; }, convertStatus, convertStart, convertCancel, convertStats, convertClear, pruneConverted, probeVideo, cancelThumbs, _q: { thumbQueue }, getMeta, setFav, setVpos, setOrder, clearProgress, moveItems, trashItems, _explain: explain, toolStatus, installTool, addJob, retryJob, cancelJob, removeJob, clearJobs, _jobs: jobs,  getProgress, saveProgress, getSettings, setSettings, resetSettings, saveView, openFile, getThumb, thumbStats, clearThumbs, pruneThumbs, scan, doImport, makeFolder, uniquePath, isInside, _setPending: (p) => { pending = p; } };

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1280, height: 820, backgroundColor: '#10161c', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile('index.html');

  ipcMain.handle('init', () => {
    const f = readCfg().folder;
    return f && fs.existsSync(f) ? open(f) : null;
  });
  ipcMain.handle('pick', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : open(r.filePaths[0]);
  });
  ipcMain.handle('rescan', () => {
    const f = readCfg().folder;
    return f && fs.existsSync(f) ? { folder: f, ...scan(f) } : null;
  });
  ipcMain.handle('version', () => app.getVersion());
  ipcMain.handle('open', (_e, full) => openFile(full));
  ipcMain.handle('settings-get', () => ({ settings: getSettings(), view: readCfg().view || {}, progress: getProgress(), meta: getMeta() }));
  ipcMain.handle('meta-get', () => getMeta());
  ipcMain.handle('fav-set', (_e, o) => setFav(o));
  ipcMain.handle('vpos-set', (_e, o) => setVpos(o));
  ipcMain.handle('order-set', (_e, o) => setOrder(o));
  ipcMain.handle('progress-clear', (_e, o) => clearProgress(o));
  ipcMain.handle('move-items', (_e, o) => moveItems(o));
  ipcMain.handle('trash-items', (_e, o) => trashItems(o));
  ipcMain.handle('progress-get', () => getProgress());
  ipcMain.handle('progress-save', (_e, p) => saveProgress(p));
  ipcMain.handle('settings-set', (_e, patch) => setSettings(patch));
  ipcMain.handle('settings-reset', () => resetSettings());
  ipcMain.handle('view-save', (_e, v) => saveView(v));
  ipcMain.handle('reveal', (_e, full) => shell.showItemInFolder(full));
  ipcMain.handle('pick-sources', (_e, kind) => pickSources(kind));
  ipcMain.handle('import', (_e, o) => doImport(o));
  ipcMain.handle('make-folder', (_e, o) => makeFolder(o));
  ipcMain.handle('thumb', (_e, full) => getThumb(full));
  ipcMain.handle('probe', (_e, p) => probeVideo(p));
  ipcMain.handle('convert-status', (_e, p) => convertStatus(p));
  ipcMain.handle('convert-start', (_e, p) => convertStart(p));
  ipcMain.handle('convert-cancel', (_e, p) => convertCancel(p));
  ipcMain.handle('convert-stats', () => convertStats());
  ipcMain.handle('convert-clear', () => convertClear());
  ipcMain.handle('thumb-cancel', (_e, list) => cancelThumbs(list));
  ipcMain.handle('thumb-stats', () => thumbStats());
  ipcMain.handle('thumb-clear', () => clearThumbs());
  ipcMain.handle('tools-status', () => toolStatus());
  ipcMain.handle('tool-install', (_e, name) => installTool(name, (p) => win && win.webContents.send('tool-progress', { name, pct: Math.round(p * 100) })));
  ipcMain.handle('dl-add', (_e, o) => addJob(o));
  ipcMain.handle('dl-cancel', (_e, id) => cancelJob(id));
  ipcMain.handle('dl-remove', (_e, id) => removeJob(id));
  ipcMain.handle('dl-clear', () => clearJobs());
  ipcMain.handle('dl-retry', (_e, id, o) => retryJob(id, o));
  ipcMain.handle('dl-list', () => jobs.map(publicJob));
  pruneThumbs();
});
app.on('before-quit', () => { if (convActive && convActive.child) { try { convActive.child.kill(); } catch {} } for (const c of procs.values()) { try { c.kill(); } catch {} } });

app.on('window-all-closed', () => app.quit());
