// Error log (logs/errors.log) and "Create problem report…".
//
// Every unexpected error — in the main process (uncaught exceptions, rejected promises)
// and in the window (sent by the renderer) — is appended with the time, app version,
// where it happened and the stack. File paths and the Windows user name are removed
// (they can contain client or project names); report contents are never logged.
// The file is rotated at 1 MB (errors.log.old keeps the previous one).
//
// A problem report is one zip on the Desktop: the logs, app/OS versions and the
// tester's note — sent by hand (Teams/email). Nothing is uploaded automatically.
import fs from 'fs';
import os from 'os';
import path from 'path';
import JSZip from 'jszip';

let logsDir = null, appVersion = '?';
export function initErrorLog(userDataDir, version) {
  logsDir = path.join(userDataDir, 'logs');
  appVersion = version;
}

/** Remove file paths and the user name from text. */
export function redact(text) {
  let s = String(text ?? '');
  const user = os.userInfo().username;
  // Quoted paths first (they often contain spaces): '\\server\…' or "C:\…"
  s = s.replace(/(['"`])(\\\\|\\\\\?\\|[A-Za-z]:\\)[^'"`\n]*\1/g, (m, q, start) =>
    /(app\.asar|\.vite|node_modules)/i.test(m) ? m : `${q}${start.startsWith('\\\\') ? '<server path>' : '<path>'}${q}`);
  s = s.replace(/\\\\[^\s\\/"'`<>|]+\\[^\s"'`<>|]*/g, '<server path>');          // \\server\share\… (unquoted)
  s = s.replace(/\b[A-Za-z]:\\[^\s"'`<>|]*/g, (m) =>                             // C:\…
    /\\(app\.asar|resources|\.vite|node_modules)\\/i.test(m) ? m.replace(/^.*?(app\.asar|resources|\.vite|node_modules)/i, '<app>/$1') : '<path>');
  s = s.replace(/file:\/\/\/[^\s"'`<>|)]*/g, (m) => (/(app\.asar|\.vite|node_modules)/i.test(m) ? m.replace(/^.*?(app\.asar|\.vite|node_modules)/i, '<app>/$1') : '<file>'));
  if (user) s = s.split(user).join('<user>');
  return s.slice(0, 8000);
}

const seen = new Map(); // message -> last time (don't flood the log with repeats)
export function logError(where, err, context = {}) {
  try {
    if (!logsDir) return;
    const message = redact(err?.message ?? err);
    const key = `${where}|${message}`;
    const now = Date.now();
    if (now - (seen.get(key) || 0) < 10_000) return;
    seen.set(key, now);
    fs.mkdirSync(logsDir, { recursive: true });
    const f = path.join(logsDir, 'errors.log');
    try { if (fs.statSync(f).size > 1_000_000) fs.renameSync(f, f + '.old'); } catch { /* new log */ }
    const ctx = Object.entries(context).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${redact(v)}`).join(' ');
    const stack = err?.stack ? '\n' + redact(err.stack).split('\n').slice(0, 15).map(l => '    ' + l.trim()).join('\n') : '';
    fs.appendFileSync(f, `${new Date().toISOString()} v${appVersion} [${where}] ${message}${ctx ? ' (' + ctx + ')' : ''}${stack}\n`);
  } catch { /* logging must never throw */ }
}

/** Build the problem report zip on the Desktop; returns its path. */
export async function createProblemReport(note, info, desktopDir) {
  const zip = new JSZip();
  for (const name of ['errors.log', 'errors.log.old', 'save-log.txt', 'save-log.txt.old', 'crash.log']) {
    try { zip.file(name, fs.readFileSync(path.join(logsDir, name))); } catch { /* not there */ }
  }
  zip.file('about.txt', [
    `App: X-TES Digital Reporting ${appVersion}`,
    `Created: ${new Date().toString()}`,
    `Windows: ${os.release()} (${os.arch()})`,
    `Memory: ${Math.round(os.totalmem() / 1e9)} GB, free ${Math.round(os.freemem() / 1e9)} GB`,
    ...Object.entries(info || {}).map(([k, v]) => `${k}: ${redact(v)}`),
    '',
    'What the tester was doing:',
    String(note || '(not filled in)').slice(0, 4000),
  ].join('\n'));
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  const file = path.join(desktopDir, `X-TES problem report ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}${z(d.getMinutes())}.zip`);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return file;
}
