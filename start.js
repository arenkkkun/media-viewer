// Starts the app for `npm start` and keeps the terminal readable.
// Chromium prints a harmless "Unsupported pixel format" line (and a display refresh-rate line) from helper processes
// that the in-app log switch can't reach, so those two lines are dropped here. Everything else is passed through.
// Run `MV_DEBUG=1 npm start` (or `npm run debug`) to see all of Chromium's messages.
const { spawn } = require('child_process');
const electron = process.env.MV_ELECTRON || require('electron');
const NOISE = /ffmpeg_common\.cc|gl_surface_presentation_helper\.cc/;
const child = spawn(electron, ['.', '--log-level=3', ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', 'pipe'] });
let buf = '';
const emit = (line) => { if (process.env.MV_DEBUG || !NOISE.test(line)) process.stderr.write(line + '\n'); };
child.stderr.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); parts.forEach(emit); });
child.on('close', (code, sig) => { if (buf) emit(buf); process.exit(code === null ? (sig ? 1 : 0) : code); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
