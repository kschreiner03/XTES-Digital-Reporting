
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, autoUpdater, nativeTheme, session } = require('electron');
const { spawn, execFile, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Suppress Electron's CSP dev warning — unsafe-eval is only present in dev
// for Vite HMR; it is never included in the packaged build's CSP.
if (!app.isPackaged) process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

// --- Beta / test builds ("npm run package:beta") ---
// The beta exe is named "X-TES Digital Reporting (BETA).exe". Give it its own
// name and data folder so it never shares Recent Projects / IndexedDB / the
// single-instance lock with the tester's real install, and never auto-updates.
const IS_BETA = app.isPackaged && path.basename(process.execPath).includes('(BETA)');
if (IS_BETA) {
  app.setName('X-TES Digital Reporting (BETA)');
  app.setPath('userData', path.join(app.getPath('appData'), 'X-TES Digital Reporting (BETA)'));
}

// In packaged builds the self-contained bundle (with jspdf inlined) lives in resources/.
// In development the raw source file is loaded directly (jspdf resolved from node_modules).
const generatorPath = app.isPackaged
  ? path.join(process.resourcesPath, 'IogcPdfGeneratorNode.bundle.js')
  : path.resolve(__dirname, '..', '..', 'IogcPdfGeneratorNode.js');
let generateIogcPdf = null;
try {
  ({ generateIogcPdf } = require(generatorPath));
} catch {
  // IOGC bundle not included in this build
}

let mainWindow;
let helpWindow;
let forceClose = false;
let pendingUpdate = false; // true when update downloaded but user chose "Later"
let closeTimeout = null;

// --- Configuration / Secrets ---
// Prefer environment variables for sensitive or environment-specific URLs
const REPO_URL = process.env.GITHUB_REPOSITORY || 'kschreiner03/XTES-Digital-Reporting';
const REPORT_ISSUE_URL = process.env.REPORT_ISSUE_URL || 'https://forms.office.com/r/A0jqm6vHb6';

// --- Security: Allowed Extensions for File Operations ---
const ALLOWED_EXTENSIONS = ['.dfr', '.spdfr', '.plog', '.clog', '.iogc', '.json'];

// Every project save goes through safeWriteFile (see safeWrite.js).
import { safeWriteFile, isNetworkPath, portablePathProblem, isMacHelperFile } from './safeWrite.mjs'; // bundled into the build (with atomically)
import { initProtocolGate } from './protocolGate.mjs';
import * as recovery from './recoveryStore.mjs'; // AutoRecover + saves waiting for the server
import * as serverLinks from './serverLinks.mjs'; // Move to server: local copy ↔ server file
import * as fileLock from './fileLock.mjs';       // "Open on another laptop" lock (IOGC) + server write lock
import * as versions from './versions.mjs';       // version history
import * as errorLog from './errorLog.mjs';       // logs/errors.log + problem reports
import { startCatchUp, catchUpNow, logId } from './catchUp.mjs'; // finishes saves waiting for the server

/** Save log (logs/save-log.txt): what was saved where, and any retries — for problem reports. */
function saveLog(line) {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'save-log.txt');
    try { if (fs.statSync(f).size > 1_000_000) fs.renameSync(f, f + '.old'); } catch { /* new log */ }
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
  } catch { /* logging must never throw */ }
}
/** Tell every window about background catch-up results. */
function notifyCatchUp(event) {
  for (const w of BrowserWindow.getAllWindows()) {
    try { if (!w.isDestroyed()) w.webContents.send('catch-up-event', event); } catch { /* closing */ }
  }
}

/** Progress callback that forwards save progress to the window that asked for the save (throttled). */
function saveProgressTo(event, filePath) {
  let last = 0;
  return ({ pct, phase }) => {
    const now = Date.now();
    if (phase === 'writing' && now - last < 80) return;
    last = now;
    try { if (!event.sender.isDestroyed()) event.sender.send('save-progress', { path: filePath, pct, phase }); } catch { /* window closed */ }
  };
}
/** Adds `network: true` when the file is on a server (UNC path or mapped network drive). */
async function withNetworkFlag(result, filePath) {
  if (!result || !result.success) return result;
  return { ...result, network: await isNetworkPath(filePath).catch(() => false) };
}

// --- Squirrel install/update event detection (Windows only, must be checked early) ---
const isSquirrelEvent = process.platform === 'win32' &&
  process.argv.slice(1).some(a => a.startsWith('--squirrel-'));

// --- Single Instance Lock (skip during Squirrel install/update/uninstall events) ---
if (!isSquirrelEvent) {
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
  } else {
    app.on('second-instance', (event, commandLine, workingDirectory) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        const filePath = commandLine.find(arg =>
          ALLOWED_EXTENSIONS.some(ext => arg.endsWith(ext))
        );
        if (filePath) {
          mainWindow.webContents.send('open-file-path', filePath);
        }
      }
    });
  }
}

// --- Shortcut creation (Windows only) ---
const updateExe = path.resolve(path.dirname(process.execPath), '..', 'Update.exe');
const exeName = path.basename(process.execPath);

// Handle Squirrel lifecycle events (install, update, uninstall, obsolete)
// process.exit() is used instead of app.quit() here because app.quit() called
// before app.isReady() is unreliable in Electron 40+ and can leave the
// installer loading GIF open indefinitely.
if (isSquirrelEvent) {
  const squirrelArg = process.argv.find(a => a.startsWith('--squirrel-'));

  if (squirrelArg === '--squirrel-install' || squirrelArg === '--squirrel-updated') {
    spawn(updateExe, ['--createShortcut', exeName], { detached: true, stdio: 'ignore' }).unref();
    const appExe = path.resolve(path.dirname(process.execPath), exeName);
    // Pass --squirrel-firstrun so the re-launched app can close the installer window
    spawn(appExe, ['--squirrel-firstrun'], { detached: true, stdio: 'ignore' }).unref();
    process.exit(0);
  } else if (squirrelArg === '--squirrel-uninstall') {
    spawn(updateExe, ['--removeShortcut', exeName], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => process.exit(0), 500);
  } else {
    process.exit(0);
  }
}

app.once('ready', () => {
  if (isSquirrelEvent || process.platform !== 'win32') return;

  try {
    const desktopShortcut = path.join(app.getPath('desktop'), 'X-TES Digital Reporting.lnk');
    if (fs.existsSync(updateExe) && !fs.existsSync(desktopShortcut)) {
      console.log('Creating desktop/start menu shortcuts...');
      spawn(updateExe, ['--createShortcut', exeName], { detached: true });
    }
  } catch (err) {
    console.error('Failed to create shortcuts manually:', err);
  }
});

// --- macOS file open handling ---
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  // Security check: Only allow opening files with permitted extensions
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) return;

  if (mainWindow) {
    mainWindow.webContents.send('open-file-path', filePath);
  } else {
    process.argv.push(filePath);
  }
});

// --- Help window ---
function createHelpWindow() {
  if (helpWindow) {
    helpWindow.focus();
    return;
  }

  helpWindow = new BrowserWindow({
    width: 960,
    height: 720,
    title: 'Help - X-TES Digital Reporting',
    webPreferences: {
      preload: path.join(__dirname, 'help-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true, // Enable sandbox for extra security
    },
  });
  
  // Handle dev vs. production paths
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    const helpUrl = new URL('help.html', MAIN_WINDOW_VITE_DEV_SERVER_URL);
    helpWindow.loadURL(helpUrl.href).catch(err => console.error('Failed to load help window URL:', err));
  } else {
    helpWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/help.html`))
      .catch(err => console.error('Failed to load help window file:', err));
  }

  // Security: Prevent new windows from being created from within the help window
  helpWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  helpWindow.on('closed', () => {
    helpWindow = null;
  });
}

// --- Application Menu ---
const menuTemplate = [
  ...(process.platform === 'darwin'
    ? [
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideothers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
    : []),
  {
    label: 'File',
    submenu: [
        {
            label: 'Save',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('quick-save-shortcut');
                }
            },
            accelerator: 'CmdOrCtrl+S'
        },
        {
            label: 'Save As...',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('save-project-shortcut');
                }
            },
            accelerator: 'CmdOrCtrl+Shift+S'
        },
        {
            label: 'Export PDF',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('export-pdf-shortcut');
                }
            },
            accelerator: 'CmdOrCtrl+E'
        },
        { type: 'separator' },
        {
            label: 'Download Photos',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('download-photos');
                }
            },
            accelerator: 'CmdOrCtrl+D'
        },
        { type: 'separator' },
        {
            label: 'Package Project…',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('package-project');
                }
            },
        },
        {
            label: 'Open Package…',
            click: () => {
                if (mainWindow) {
                    mainWindow.webContents.send('open-package');
                }
            },
        },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' }
    ],
  },
  {
    label: 'Edit',
    submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
    ],
  },
  {
    label: 'Settings',
    submenu: [
      {
        label: 'Preferences...',
        click: () => {
            if (mainWindow) {
                mainWindow.webContents.send('open-settings');
            }
        },
        accelerator: 'CmdOrCtrl+,'
      }
    ]
  },
  {
    label: 'Help',
    submenu: [
      {
        label: 'How to Use',
        click: createHelpWindow,
      },
      {
        label: 'Create Problem Report…',
        click: () => { if (mainWindow) mainWindow.webContents.send('open-problem-report'); },
      },
      {
        label: 'Report Issues',
        click: async () => {
          try {
            // Security: Only allow https protocols
            await shell.openExternal(REPORT_ISSUE_URL);
          } catch (err) {
            console.error('Failed to open issue form:', err);
            dialog.showErrorBox('Error', 'Could not open the issue report form.');
          }
        },
      },
    ],
  },
];

// --- Main Window ---
function createWindow() {
  // Clear any stale force-close timeout from a previous window (macOS reactivation)
  if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
  forceClose = false;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 960,
    show: false, // Start hidden to prevent flickering before maximize
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      plugins: true,
      spellcheck: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (process.argv.includes('--squirrel-firstrun') && process.platform === 'win32') {
      // Show the app immediately, then kill the installer GIF window after a
      // delay — Squirrel needs ~2-3 s to finish post-install cleanup inside
      // setup.exe before it's safe to kill it. Force-killing too early leaves
      // stale lock files that cause "Setup Error" on the next install attempt.
      mainWindow.maximize();
      mainWindow.show();
      setTimeout(() => {
        spawn('taskkill', ['/F', '/IM', 'x-tec-digital-reporting-webSetup.exe'],
          { detached: true, stdio: 'ignore' }).unref();
      }, 3000);
    } else {
      mainWindow.maximize();
      mainWindow.show();
    }
  });

  // If the window's page crashes (e.g. out of memory on a very large import),
  // record why and offer to reload instead of leaving a dead window.
  const logCrash = (what, details) => {
    try {
      const dir = path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'crash.log'), `${new Date().toISOString()} ${what} ${JSON.stringify(details || {})} v${app.getVersion()}\n`);
    } catch { /* logging must never throw */ }
  };
  mainWindow.webContents.on('render-process-gone', async (_event, details) => {
    logCrash('render-process-gone', details);
    errorLog.logError('window crashed', new Error(`reason=${details.reason} exitCode=${details.exitCode}`));
    if (details.reason === 'clean-exit') return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'X-TES Digital Reporting',
      message: 'The report window stopped working.',
      detail: `Reason: ${details.reason}. Changes since your last save may be lost.\n\nIf this happened during a large import, try importing fewer files at a time.`,
      buttons: ['Reload', 'Close'],
      defaultId: 0,
    });
    if (response === 0 && !mainWindow.isDestroyed()) mainWindow.reload();
  });
  mainWindow.on('unresponsive', () => logCrash('unresponsive'));
  mainWindow.on('responsive', () => logCrash('responsive-again'));

  // Beta builds: make it unmistakable which copy is open — title bar/taskbar
  // always end in "— BETA", plus a fixed orange badge on every screen.
  if (IS_BETA) {
    const BETA_SUFFIX = ' — BETA';
    mainWindow.on('page-title-updated', (event, title) => {
      event.preventDefault();
      mainWindow.setTitle(title.endsWith(BETA_SUFFIX) ? title : title + BETA_SUFFIX);
    });
    mainWindow.setTitle(mainWindow.getTitle() + BETA_SUFFIX);
    mainWindow.webContents.on('dom-ready', () => {
      mainWindow.webContents.executeJavaScript(`(() => {
        if (document.getElementById('xtes-beta-badge')) return;
        const b = document.createElement('div');
        b.id = 'xtes-beta-badge';
        b.textContent = 'BETA · ' + ${JSON.stringify(app.getVersion())};
        b.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
          'background:#ea580c;color:#fff;font:700 12px/1 system-ui,sans-serif;letter-spacing:.08em;' +
          'padding:7px 11px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:none;user-select:none;';
        document.body.appendChild(b);
      })();`).catch(() => {});
    });
  }

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
      .catch(err => console.error('Failed to load main window URL:', err));
  } else {
    mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`))
      .catch(err => console.error('Failed to load main window file:', err));
  }

  // F12 / Ctrl+Shift+I → toggle DevTools
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const isF12 = input.key === 'F12';
    const isCtrlShiftI = (input.control || input.meta) && input.shift && input.key === 'I';
    if (isF12 || isCtrlShiftI) {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow.webContents.openDevTools({ mode: 'detach' });
      }
    }
    // Block Ctrl+P — prevent Chromium from printing the raw HTML app.
    // Reports handle printing themselves by generating a PDF first.
    const isCtrlP = (input.control || input.meta) && input.key === 'p';
    if (isCtrlP) event.preventDefault();
  });

  // Security: Handle external links (e.g. from help docs)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) {
      shell.openExternal(url).catch(err => console.error('Failed to open external URL:', err));
    }
    return { action: 'deny' };
  });

  // Enhanced context menu with spell check support
  mainWindow.webContents.on('context-menu', (event, params) => {
    const menuTemplate = [];

    // Add spell check suggestions if there's a misspelled word
    if (params.misspelledWord) {
      // Add suggestions at the top
      params.dictionarySuggestions.slice(0, 5).forEach(suggestion => {
        menuTemplate.push({
          label: suggestion,
          click: () => mainWindow.webContents.replaceMisspelling(suggestion)
        });
      });

      // Add "Add to Dictionary" option
      if (menuTemplate.length > 0) {
        menuTemplate.push({ type: 'separator' });
      }
      menuTemplate.push({
        label: 'Add to Dictionary',
        click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      });
      menuTemplate.push({ type: 'separator' });
    }

    // Standard editing options
    menuTemplate.push(
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll }
    );

    const menu = Menu.buildFromTemplate(menuTemplate);
    menu.popup({ window: mainWindow });
  });

  mainWindow.webContents.on('did-finish-load', () => {
    const filePath = process.argv.find(arg =>
        ALLOWED_EXTENSIONS.some(ext => arg.endsWith(ext))
    );
    if (filePath) {
      mainWindow.webContents.send('open-file-path', filePath);
    }
  });

  // Intercept window close to allow renderer to show unsaved changes modal.
  // If the renderer never responds (e.g. race condition during lazy-load), force-close after 10s.
  mainWindow.on('close', (e) => {
    if (!forceClose) {
      e.preventDefault();
      mainWindow.webContents.send('close-attempted');
      if (closeTimeout) clearTimeout(closeTimeout);
      closeTimeout = setTimeout(() => {
        closeTimeout = null;
        forceClose = true;
        mainWindow?.destroy();
      }, 10000);
    }
  });

  ipcMain.removeAllListeners('confirm-close');
  ipcMain.on('confirm-close', () => {
    if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
    forceClose = true;
    if (mainWindow) mainWindow.destroy();
  });

  ipcMain.removeAllListeners('cancel-close');
  ipcMain.on('cancel-close', () => {
    if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
  });

  mainWindow.on('closed', () => {
    if (closeTimeout) { clearTimeout(closeTimeout); closeTimeout = null; }
    mainWindow = null;
    forceClose = false;
  });
}

const allowedPdfs = [
    'Example_DFR.pdf',
    'Example_DFR_Monitoring.pdf',
    'Example_DFR_NonCompliance.pdf',
    'Example_DFR_Herbicide.pdf',
    'Example_DFR_Construction.pdf',
    'Example_DFR_NestSweep.pdf'
];

// --- Handle file operations ---
app.whenReady().then(() => {
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception in main process:', err);
    dialog.showErrorBox('Unexpected Error', `An unexpected error occurred:\n\n${err.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection in main process:', reason);
  });
  // Squirrel events are handled entirely in showInstallScreen() — skip normal startup
  if (isSquirrelEvent) return;

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  // --- Spell Checker Configuration ---
  // Enable spell checking for English (US and CA)
  session.defaultSession.setSpellCheckerLanguages(['en-US', 'en-CA']);

  // Enable spell checker
  session.defaultSession.setSpellCheckerEnabled(true);

  // --- Auto-updater Logic (packaged builds only — Squirrel is not present in dev) ---
  if (app.isPackaged && !IS_BETA) {
    const server = 'https://update.electronjs.org';
    const feedUrl = `${server}/${REPO_URL}/${process.platform}-${process.arch}/${app.getVersion()}`;

    try {
      autoUpdater.setFeedURL(feedUrl);
    } catch (error) {
      console.error('Failed to set auto-updater feed URL:', error);
    }

    // Check for updates shortly after startup, then every hour.
    // checkForUpdates() returns a Promise on Windows (Squirrel) but undefined on macOS,
    // so use try/catch instead of .catch() to avoid a cross-platform crash.
    const checkForUpdates = () => { try { autoUpdater.checkForUpdates(); } catch (err) { console.error('Update check failed:', err); } };
    setTimeout(checkForUpdates, 5000);
    setInterval(checkForUpdates, 60 * 60 * 1000);

    autoUpdater.on('update-available', () => {
      if (mainWindow) mainWindow.webContents.send('update-available');
    });

    autoUpdater.on('update-downloaded', () => {
      if (mainWindow) mainWindow.webContents.send('update-downloaded');
    });

    ipcMain.on('install-update-now', () => {
      forceClose = true;
      autoUpdater.quitAndInstall();
    });

    ipcMain.on('install-update-later', () => {
      pendingUpdate = true;
    });

    app.on('before-quit', () => {
      if (pendingUpdate) autoUpdater.quitAndInstall();
    });

    autoUpdater.on('error', (error) => {
      console.error('Auto-updater error:', error);
    });
  }
  // --- End Auto-updater Logic ---

  ipcMain.handle('open-pdf', async (event, filename) => {
    // Security: Validate filename against allowlist
    if (!allowedPdfs.some(f => f.toLowerCase() === filename.toLowerCase())) {
        console.error('Requested PDF is not allowed:', filename);
        dialog.showErrorBox('Error', 'The requested file is not a valid example document.');
        return;
    }

    const assetsDir = app.isPackaged
        ? path.join(process.resourcesPath, 'assets')
        : path.join(app.getAppPath(), 'public', 'assets');
    
    // Security: Normalize path to prevent traversal
    const pdfPath = path.normalize(path.join(assetsDir, filename));

    // Use path.sep suffix to prevent prefix-match bypass (e.g. /assets_backup starting with /assets)
    if (!pdfPath.startsWith(assetsDir + path.sep) && pdfPath !== assetsDir) {
        console.error('Path traversal attempt detected');
        return;
    }

    try {
        await shell.openPath(pdfPath);
    } catch (err) {
        console.error(`Failed to open PDF: ${pdfPath}`, err);
        dialog.showErrorBox('Error', `Could not open the file: ${pdfPath}`);
    }
  });

  ipcMain.handle('get-asset-path', (event, filename) => {
    // Security: validate input type
    if (typeof filename !== 'string' || !filename) return '';

    // Normalize to forward slashes, then resolve to catch encoded traversal tricks
    const safeName = filename.replace(/\\/g, '/');
    const normalized = path.normalize(safeName).replace(/\\/g, '/');

    // Block any path traversal after normalization
    if (normalized.startsWith('..') || normalized.includes('/../') || path.isAbsolute(normalized)) {
        console.warn('[security] get-asset-path: blocked traversal attempt:', filename);
        return '';
    }

    // Whitelist allowed asset extensions
    const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.JPG', '.JPEG', '.PNG']);
    const ext = path.extname(normalized);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
        console.warn('[security] get-asset-path: blocked disallowed extension:', ext);
        return '';
    }

    // URL-encode each path segment (handles spaces, commas, etc.) but preserve /
    const encodedName = normalized.split('/').map(s => encodeURIComponent(s)).join('/');

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      return `${MAIN_WINDOW_VITE_DEV_SERVER_URL}/assets/${encodedName}`;
    } else {
      const assetPath = path.join(process.resourcesPath, 'assets', ...encodedName.split('/').map(s => decodeURIComponent(s)));
      return `file:///${assetPath.replace(/\\/g, '/').split('/').map((s, i) => i === 0 ? s : encodeURIComponent(s)).join('/')}`;
    }
  });

  ipcMain.handle('generate-iogc-pdf', async (event, data, options) => {
    if (!generateIogcPdf) return { success: false, error: 'IOGC PDF generation is not available in this build.' };
    const assetsDir = app.isPackaged
      ? path.join(process.resourcesPath, 'assets')
      : path.join(app.getAppPath(), 'assets');
    try {
      const result = await generateIogcPdf(data, assetsDir, options || {});
      return { success: true, buffer: result.buffer, filename: result.filename };
    } catch (err) {
      console.error('IOGC PDF generation failed:', err);
      return { success: false, error: err.message };
    }
  });

  // Ensure dialog opens in a local folder (documents) when only a filename is given.
  // Without this, Windows resolves the "last used" location which can be OneDrive or
  // a network share, causing 5-10s delays before the dialog appears.
  const resolveDialogPath = (defaultPath) => {
    if (!defaultPath) return app.getPath('documents');
    if (path.isAbsolute(defaultPath)) return defaultPath;
    return path.join(app.getPath('documents'), defaultPath);
  };

  ipcMain.handle('save-project', async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    let filters = [{ name: 'Project Files', extensions: ['json'] }];
    const ext = defaultPath ? path.extname(defaultPath).toLowerCase() : '';

    if (ext === '.spdfr') filters = [{ name: 'SaskPower DFR Project', extensions: ['spdfr'] }];
    else if (ext === '.dfr') filters = [{ name: 'X-TES DFR Project', extensions: ['dfr'] }];
    else if (ext === '.plog') filters = [{ name: 'X-TES Photo Log', extensions: ['plog'] }];
    else if (ext === '.clog') filters = [{ name: 'X-TES Combine Logs', extensions: ['clog'] }];
    else if (ext === '.iogc') filters = [{ name: 'IOGC Audit File', extensions: ['iogc'] }];

    const { filePath } = await dialog.showSaveDialog(window, {
      title: 'Save Project',
      defaultPath: resolveDialogPath(defaultPath),
      filters,
    });

    if (filePath) {
      // A report saved on any computer must open on every one (Mac names Windows can't use).
      const portable = await portablePathProblem(filePath);
      if (portable) return { success: false, code: 'EBADNAME', error: portable };
      // Wherever it is (server, synced folder, this computer): the same conflict check and write lock.
      // The user already confirmed "Replace" in the dialog, so a file changed meanwhile is
      // replaced, with the other version kept as a copy beside it (never lost).
      const written = await serverLinks.checkedWrite(filePath, data, { force: true, onProgress: saveProgressTo(event, filePath) });
      const result = await withNetworkFlag(written, filePath);
      if (!result.success) saveLog(`save-as failed report=${logId(filePath)} code=${result.code || '-'}`);
      return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });

  // Write directly to a known path — no dialog. Used by quick save / autosave
  // when the user has already chosen a file location via Save As.
  // Uses async fs so a slow/unresponsive network path stalls only this
  // write, not the whole main process (writeFileSync would block every
  // window and IPC call in the app until the OS gives up on the path).
  ipcMain.handle('is-network-path', async (_event, filePath) => isNetworkPath(filePath).catch(() => false));

  // AutoRecover snapshots and saves waiting for the server (see recoveryStore.mjs).
  recovery.initRecoveryStore(app.getPath('userData'));
  const guarded = (fn) => async (_event, ...args) => {
    try { return await fn(...args); } catch (err) { console.error('Recovery store error:', err); return null; }
  };
  ipcMain.handle('recovery-save', guarded((id, meta, payload) => recovery.saveRecovery(id, meta, payload)));
  ipcMain.handle('recovery-clear', guarded((id) => recovery.clearRecovery(id)));
  ipcMain.handle('recovery-list', guarded(() => recovery.listRecovery()));
  ipcMain.handle('recovery-read', guarded((id) => recovery.readRecovery(id)));
  ipcMain.handle('pending-save', guarded((targetPath, meta, payload) => recovery.savePending(targetPath, { ...meta, baseSha: serverLinks.baseVersionOf(targetPath) }, payload)));
  ipcMain.handle('pending-clear', guarded((targetPath) => recovery.clearPending(targetPath)));
  ipcMain.handle('pending-list', guarded(() => recovery.listPending()));
  ipcMain.handle('pending-read', guarded((targetPath) => recovery.readPending(targetPath)));

  // Error log: every unexpected error, from both processes (see errorLog.mjs).
  errorLog.initErrorLog(app.getPath('userData'), app.getVersion());
  process.on('uncaughtException', (err) => { console.error('Uncaught exception:', err); errorLog.logError('main', err); });
  process.on('unhandledRejection', (reason) => { console.error('Unhandled rejection:', reason); errorLog.logError('main (promise)', reason instanceof Error ? reason : new Error(String(reason))); });
  ipcMain.on('log-error', (_e, where, e) => {
    if (!e || typeof e !== 'object') return;
    errorLog.logError(`window: ${String(where || 'error').slice(0, 40)}`, { message: e.message, stack: e.stack }, { screen: e.screen, source: e.source });
  });
  ipcMain.handle('create-problem-report', async (_e, note, info) => {
    try {
      const file = await errorLog.createProblemReport(note, info, app.getPath('desktop'));
      shell.showItemInFolder(file);
      return { success: true, path: file };
    } catch (err) { errorLog.logError('problem report', err); return { success: false, error: err.message }; }
  });

  // Move to server (see serverLinks.mjs).
  serverLinks.initServerLinks(app.getPath('userData'));
  initProtocolGate(app.getVersion());
  versions.initVersions(app.getPath('userData'));
  ipcMain.handle('link-get', (_e, p) => serverLinks.findLink(p));
  ipcMain.handle('link-status', guarded((p) => serverLinks.linkStatus(p)));
  ipcMain.handle('link-unlink', guarded((p) => serverLinks.unlink(p)));
  ipcMain.handle('linked-save', async (event, p, data, force, meta) => {
    try {
      const t0 = Date.now();
      const link = serverLinks.findLink(p);
      const r = await serverLinks.linkedSave(p, data, { force: !!force, meta: meta || {}, onProgress: link ? saveProgressTo(event, link.serverPath) : undefined });
      if (r.linked) {
        saveLog(`linked save report=${logId(r.serverPath)} local=${r.local?.success ? 'ok' : 'FAILED'} server=${r.server}${r.busy ? ' (busy)' : ''}${r.paused ? ' (paused)' : ''} ms=${Date.now() - t0}`);
        const pending = await recovery.readPending(r.serverPath).catch(() => null);
        versions.prune(r.localPath, !!pending).catch(() => {});
      }
      return r;
    } catch (err) { console.error('Linked save failed:', err); return { linked: true, local: { success: false, error: err.message } }; }
  });
  ipcMain.handle('move-to-server', async (event, localPath, targetPath, data, mode) => {
    try {
      const r = await serverLinks.moveToServer(localPath, targetPath, data, mode, saveProgressTo(event, targetPath));
      saveLog(`move to server report=${logId(r.serverPath || targetPath)} result=${r.success ? 'ok' : r.exists ? 'name taken' : 'FAILED'}`);
      return r;
    }
    catch (err) { console.error('Move to server failed:', err); return { success: false, error: err.message }; }
  });
  ipcMain.handle('link-relink', async (event, p, targetPath, data) => {
    try { return await serverLinks.relink(p, targetPath, data, saveProgressTo(event, targetPath)); }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('link-adopt', guarded((p, myData) => serverLinks.adoptServerVersion(p, myData)));
  ipcMain.handle('link-all', () => serverLinks.allLinks().map(l => ({ localPath: l.localPath, serverPath: l.serverPath })));
  ipcMain.handle('link-find-moved', guarded((p) => serverLinks.findMovedLocalCopy(p)));
  ipcMain.handle('link-reconnect', guarded((oldLocal, newLocal) => serverLinks.reconnectLocalCopy(oldLocal, newLocal)));
  ipcMain.handle('catch-up-now', guarded(() => catchUpNow(notifyCatchUp, { force: true, log: saveLog })));
  ipcMain.handle('lock-acquire', guarded((p, force) => fileLock.acquireLock(p, !!force)));
  ipcMain.handle('lock-release', guarded((p) => fileLock.releaseLock(p)));
  ipcMain.handle('versions-list', guarded((p) => versions.listVersions(p)));
  ipcMain.handle('versions-read', guarded((p, id) => versions.readVersion(p, id)));
  ipcMain.handle('versions-storage', guarded(() => versions.storageUsed()));
  ipcMain.handle('link-local-copy', guarded((serverPath, localPath, data) => serverLinks.createLocalCopy(serverPath, localPath, data)));
  // Operational switch: pause every server write (kept across restarts).
  const pauseFile = path.join(app.getPath('userData'), 'server-writes-paused');
  serverLinks.setServerWritesPaused(fs.existsSync(pauseFile));
  ipcMain.handle('server-writes-paused', () => serverLinks.serverWritesPaused());
  ipcMain.handle('set-server-writes-paused', (_e, v) => {
    try { if (v) fs.writeFileSync(pauseFile, String(Date.now())); else fs.rmSync(pauseFile, { force: true }); } catch { /* still applied for this session */ }
    serverLinks.setServerWritesPaused(!!v);
    saveLog(`server writes ${v ? 'PAUSED' : 'resumed'}`);
    if (!v) catchUpNow(notifyCatchUp, { force: true, log: saveLog });
    return serverLinks.serverWritesPaused();
  });
  ipcMain.handle('damaged-records', () => recovery.damagedRecords());
  startCatchUp(notifyCatchUp, saveLog);
  app.on('will-quit', () => fileLock.releaseAllLocks());
  ipcMain.handle('choose-server-target', async (event, defaultPath, title, buttonLabel) => {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const ext = path.extname(defaultPath || '').slice(1) || 'json';
    const { filePath } = await dialog.showSaveDialog(win, {
      title: title || 'Move to server — choose the server folder',
      buttonLabel: buttonLabel || 'Move here',
      defaultPath: resolveDialogPath(defaultPath),
      filters: [{ name: 'Report', extensions: [ext] }],
    });
    return filePath || null;
  });

  ipcMain.handle('write-to-file', async (event, data, filePath, force) => {
    try {
      if (!filePath || !path.isAbsolute(filePath)) {
        return { success: false, error: 'Invalid file path' };
      }
      // Checked write: stops if someone else changed the file since this laptop opened or saved it.
      const r = await serverLinks.checkedWrite(filePath, data, { force: !!force, onProgress: saveProgressTo(event, filePath) });
      if (!r.success) saveLog(`save failed report=${logId(filePath)} code=${r.code || 'error'}`);
      else versions.prune(filePath, !!(await recovery.readPending(filePath).catch(() => null))).catch(() => {});
      return await withNetworkFlag(r, filePath);
    } catch (err) {
      console.error('Failed to write project to file:', err);
      return { success: false, error: err.message };
    }
  });

  // Show the Open dialog and read the chosen project file. Returns { data, path } or null.
  async function pickProjectFile(fileType) {
    const window = BrowserWindow.getFocusedWindow();
    let filters = [];

    if (fileType === 'plog') filters.push({ name: 'Photo Log Files', extensions: ['plog', 'clog'] });
    else if (fileType === 'dfr') filters.push({ name: 'DFR Standard Files', extensions: ['dfr'] });
    else if (fileType === 'spdfr') filters.push({ name: 'SaskPower DFR Files', extensions: ['spdfr'] });
    else if (fileType === 'clog') filters.push({ name: 'Combine Logs Files', extensions: ['clog'] });
    else if (fileType === 'iogc') filters.push({ name: 'IOGC Audit Files', extensions: ['iogc'] });
    else filters.push({ name: 'All Project Files', extensions: ['plog', 'dfr', 'spdfr', 'clog', 'iogc'] });

    filters.push({ name: 'All Files', extensions: ['*'] });

    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Open Project',
      properties: ['openFile'],
      filters,
    });

    if (filePaths && filePaths.length > 0) {
      const chosenPath = filePaths[0];
      if (isMacHelperFile(chosenPath)) {
        await dialog.showMessageBox(window, { type: 'info', title: 'Not a report', message: 'That is a hidden helper file a Mac leaves on shared folders, not a report.', detail: `Open “${path.basename(chosenPath).slice(2)}” instead.` });
        return null;
      }
      // Defense-in-depth: validate extension even though the dialog already filters
      const ext = path.extname(chosenPath).toLowerCase();
      if (!ALLOWED_EXTENSIONS.includes(ext)) {
        console.error('Blocked unexpected file type from dialog:', chosenPath);
        return null;
      }
      try {
        const data = (await serverLinks.readReport(chosenPath)).toString('utf-8');
        await serverLinks.noteFile(chosenPath, Buffer.from(data)); // record which version was opened (conflict check)
        return { data, path: chosenPath };
      } catch (err) {
        console.error('Failed to read project file:', err);
        return null;
      }
    }
    return null;
  }

  // Older callers get just the text.
  ipcMain.handle('load-project', async (event, fileType) => (await pickProjectFile(fileType))?.data ?? null);
  // Text plus where it came from, so later saves go back to the same file.
  ipcMain.handle('load-project-file', async (event, fileType) => pickProjectFile(fileType));

  ipcMain.handle('read-file', async (event, filePath) => {
    // Security: validate type, require absolute path, and check extension allowlist.
    // Requiring an absolute path prevents relative traversal (e.g. ../../sensitive.plog).
    if (!filePath || typeof filePath !== 'string') return { success: false, error: 'Invalid path' };
    if (!path.isAbsolute(filePath)) {
        console.error(`Blocked relative path in read-file: ${filePath}`);
        return { success: false, error: 'Absolute path required.' };
    }

    if (isMacHelperFile(filePath)) return { success: false, error: `That is a hidden helper file a Mac leaves on shared folders, not a report. Open “${path.basename(filePath).slice(2)}” instead.` };
    const ext = path.extname(filePath).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
        console.error(`Blocked attempt to read unauthorized file type: ${filePath}`);
        return { success: false, error: 'Unauthorized file type.' };
    }

    try {
      const data = (await serverLinks.readReport(filePath)).toString('utf-8');
      await serverLinks.noteFile(filePath, Buffer.from(data)); // record which version was opened (conflict check)
      return { success: true, data, path: filePath };
    } catch (err) {
      console.error('Failed to read file:', err);
      return { success: false, error: err.message };
    }
  });

  // Used by Data Management's "broken links" scan — checks whether a
  // Recent Projects file path still exists on disk without reading it.
  ipcMain.handle('check-path-exists', async (event, filePath) => {
    if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return false;
    try {
      await fs.promises.access(filePath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('show-item-in-folder', (event, filePath) => {
    if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
      return { success: false, error: 'Invalid path' };
    }
    shell.showItemInFolder(filePath);
    return { success: true };
  });

  ipcMain.handle('open-user-data-folder', () => {
    shell.openPath(app.getPath('userData'));
    return { success: true };
  });

  ipcMain.handle('print-pdf', async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_print_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));

      const printWindow = new BrowserWindow({
        width: 1000,
        height: 800,
        title: 'Print Preview',
        parent: mainWindow,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: false,
          plugins: true,
        },
      });

      // Block navigation away from the PDF
      printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      const fileUrl = 'file:///' + tempPath.replace(/\\/g, '/');
      await printWindow.loadURL(fileUrl);

      // Show the window — user prints from the PDF viewer's own toolbar print button,
      // which correctly shows print preview (webContents.print() does not for PDF plugin content).
      printWindow.show();

      printWindow.on('closed', () => {
        try { fs.unlinkSync(tempPath); } catch {}
      });

      return { success: true };
    } catch (err) {
      console.error('Failed to open print preview:', err);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('open-pdf-preview', async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_preview_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));

      const previewWindow = new BrowserWindow({
        width: 1000,
        height: 800,
        title: 'PDF Preview',
        parent: mainWindow,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: false,
          plugins: true,
        },
      });

      previewWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await previewWindow.loadURL('file:///' + tempPath.replace(/\\/g, '/'));
      previewWindow.show();

      previewWindow.on('closed', () => {
        try { fs.unlinkSync(tempPath); } catch {}
      });

      return { success: true };
    } catch (err) {
      console.error('Failed to open PDF preview:', err);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('write-pdf-temp', async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_preview_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));
      return 'file:///' + tempPath.replace(/\\/g, '/');
    } catch (err) {
      console.error('Failed to write temp PDF:', err);
      return null;
    }
  });

  ipcMain.handle('delete-pdf-temp', async (event, fileUrl) => {
    try {
      if (typeof fileUrl !== 'string') return;
      const filePath = fileUrl.replace(/^file:\/\/\//, '').replace(/\//g, path.sep);
      const resolved = path.resolve(filePath);
      const tmpDir = os.tmpdir();
      if (resolved.startsWith(tmpDir) && path.basename(resolved).startsWith('xtec_preview_')) {
        fs.unlinkSync(resolved);
      }
    } catch {}
  });

  ipcMain.handle('save-pdf', async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePath } = await dialog.showSaveDialog(window, {
      title: 'Save PDF',
      defaultPath: resolveDialogPath(defaultPath || 'photolog.pdf'),
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
    });

    if (filePath) {
      const result = await safeWriteFile(filePath, Buffer.from(data), undefined, { allowInPlace: true }); // export, not a report
      return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });

  ipcMain.handle('save-zip-file', async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePath } = await dialog.showSaveDialog(window, {
        title: 'Save Photos As...',
        defaultPath: resolveDialogPath(defaultPath),
        filters: [{ name: 'Zip Files', extensions: ['zip'] }],
    });

    if (filePath) {
        const result = await safeWriteFile(filePath, Buffer.from(data), undefined, { allowInPlace: true }); // export, not a report
        return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });

  ipcMain.handle('load-multiple-projects', async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Import Photos from Files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'All Project Files', extensions: ['plog', 'dfr', 'spdfr', 'json', 'clog', 'iogc', 'pdf'] },
        { name: 'Photo Log Files', extensions: ['plog', 'clog'] },
        { name: 'DFR Files', extensions: ['dfr', 'spdfr'] },
        { name: 'DFR PDFs', extensions: ['pdf'] },
        { name: 'IOGC Files', extensions: ['iogc'] },
        { name: 'JSON files', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (filePaths && filePaths.length > 0) {
      try {
        const usable = filePaths.filter(p => !isMacHelperFile(p)); // Mac "._" helpers beside real files
        if (!usable.length) return { success: false, error: 'Those are hidden helper files a Mac leaves on shared folders, not reports.' };
        const filesContent = usable.map(filePath => {
          // Verify file extensions even for bulk load
          const ext = path.extname(filePath).toLowerCase();
          // PDFs are allowed only here (photo import), not for opening projects
          if (ext === '.pdf') {
            return 'data:application/pdf;base64,' + fs.readFileSync(filePath).toString('base64');
          }
          if (!ALLOWED_EXTENSIONS.includes(ext)) {
             throw new Error("Unauthorized file type selected");
          }
          return fs.readFileSync(filePath, 'utf-8');
        });
        return { success: true, data: filesContent, names: usable.map(p => path.basename(p)) };
      } catch (err) {
        console.error('Failed to read project files:', err);
        return { success: false, error: err.message };
      }
    }
    return { success: false, data: [] };
  });

  // --- Project Packaging ---

  ipcMain.handle('open-package-file', async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Open Project Package',
      properties: ['openFile'],
      filters: [
        { name: 'X-TEC Project Package', extensions: ['zip'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (filePaths && filePaths.length > 0) {
      try {
        const buf = fs.readFileSync(filePaths[0]);
        return { success: true, data: buf.toString('base64'), path: filePaths[0] };
      } catch (err) {
        console.error('Failed to read package file:', err);
        return { success: false, error: err.message };
      }
    }
    return { success: false };
  });

  ipcMain.handle('select-extract-folder', async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Choose Extraction Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (filePaths && filePaths.length > 0) {
      return { success: true, path: filePaths[0] };
    }
    return { success: false };
  });

  ipcMain.handle('extract-package-to-folder', async (event, folderPath, files) => {
    // Security: require absolute path
    if (!folderPath || typeof folderPath !== 'string' || !path.isAbsolute(folderPath)) {
      return { success: false, error: 'Invalid destination folder path.' };
    }
    if (!Array.isArray(files)) {
      return { success: false, error: 'Invalid files list.' };
    }
    const normalizedFolder = path.normalize(folderPath);
    try {
      for (const file of files) {
        if (!file.relativePath || typeof file.relativePath !== 'string') continue;
        // Security: prevent path traversal
        const destPath = path.normalize(path.join(normalizedFolder, file.relativePath));
        if (!destPath.startsWith(normalizedFolder + path.sep) && destPath !== normalizedFolder) {
          console.warn('[security] extract-package: blocked traversal attempt:', file.relativePath);
          continue;
        }
        const destDir = path.dirname(destPath);
        fs.mkdirSync(destDir, { recursive: true });
        const data = Buffer.from(file.dataBase64, 'base64');
        fs.writeFileSync(destPath, data);
      }
      return { success: true };
    } catch (err) {
      console.error('Failed to extract package:', err);
      return { success: false, error: err.message };
    }
  });

  // ── System Media (window title polling via tasklist) ─────────────

  const MEDIA_PATTERNS = [
    { proc: 'Spotify',        re: /^(.+?) - (.+)$/,                   swap: true  },
    { proc: 'TIDAL',          re: /^(.+?) - (.+?) \| TIDAL$/,         swap: false },
    { proc: 'foobar2000',     re: /^\[(.+?)\] (.+?) - foobar2000/,    swap: true  },
    { proc: 'vlc',            re: /^(.+?) - VLC media player$/,        swap: false, noArtist: true },
    { proc: 'iTunes',         re: /^(.+?) - iTunes$/,                  swap: false, noArtist: true },
    { proc: 'chrome',         re: /^(.+?) - YouTube/,                  swap: false, artist: 'YouTube' },
    { proc: 'msedge',         re: /^(.+?) - YouTube/,                  swap: false, artist: 'YouTube' },
    { proc: 'firefox',        re: /^(.+?) - YouTube/,                  swap: false, artist: 'YouTube' },
  ];

  function parseTasklist(csv) {
    // tasklist /V /FO CSV /NH columns:
    // "ImageName","PID","Session","#","Mem Usage","Status","User","CPU Time","Window Title"
    for (const line of csv.split('\n')) {
      const parts = line.trim().match(/^"([^"]+)","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","([^"]+)"/);
      if (!parts) continue;
      const [, procName, title] = parts;
      if (!title || title === 'N/A') continue;
      for (const p of MEDIA_PATTERNS) {
        if (!procName.toLowerCase().startsWith(p.proc.toLowerCase())) continue;
        const m = title.match(p.re);
        if (!m) continue;
        let t, a;
        if (p.artist) { t = m[1]; a = p.artist; }
        else if (p.noArtist) { t = m[1]; a = ''; }
        else if (p.swap) { a = m[1]; t = m[2]; }
        else { t = m[1]; a = m[2]; }
        return { active: true, isPlaying: true, title: t.trim(), artist: a.trim(), appId: procName, thumbnail: '' };
      }
    }
    return null;
  }

  ipcMain.handle('get-media-info', () => new Promise((resolve) => {
    if (process.platform === 'darwin') {
      // macOS: query Spotify and Music app via AppleScript
      const script = [
        'set output to "inactive"',
        'try',
        '  tell application "System Events"',
        '    set running_apps to name of every process',
        '  end tell',
        '  if "Spotify" is in running_apps then',
        '    tell application "Spotify"',
        '      if player state is playing then',
        '        set output to "spotify|" & current track\'s name & "|" & current track\'s artist',
        '      else if player state is paused then',
        '        set output to "spotify-paused||"',
        '      end if',
        '    end tell',
        '  end if',
        '  if output is "inactive" and "Music" is in running_apps then',
        '    tell application "Music"',
        '      if player state is playing then',
        '        set output to "music|" & current track\'s name & "|" & current track\'s artist',
        '      end if',
        '    end tell',
        '  end if',
        'end try',
        'return output',
      ].join('\n');
      execFile('osascript', ['-e', script], { timeout: 4000 }, (err, stdout) => {
        if (err) { resolve({ active: false }); return; }
        const raw = (stdout || '').trim();
        if (!raw || raw === 'inactive') { resolve({ active: false }); return; }
        if (raw.startsWith('spotify-paused')) { resolve({ active: true, isPlaying: false, paused: true }); return; }
        const parts = raw.split('|');
        resolve({ active: true, isPlaying: true, title: (parts[1] || '').trim(), artist: (parts[2] || '').trim() });
      });
      return;
    }

    // Windows: PowerShell window-title polling
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = [
      `$r=$null;$paused=$false`,
      // Check dedicated media apps — match title for playing, detect process-exists for paused
      `foreach($n in @('Spotify','TIDAL','vlc','foobar2000','iTunes')){$procs=Get-Process -Name $n -EA 0;if($procs){$p=$procs|Where-Object{$_.MainWindowTitle}|Select-Object -First 1;if($p){$r=[PSCustomObject]@{name=$p.ProcessName;title=$p.MainWindowTitle};break}else{$paused=$true;$r=[PSCustomObject]@{name=$n;title=''};break}}}`,
      // Browser YouTube
      `if(-not $r){foreach($n in @('chrome','msedge','firefox')){$p=Get-Process -Name $n -EA 0|Where-Object{$_.MainWindowTitle -match 'YouTube'}|Select-Object -First 1;if($p){$r=[PSCustomObject]@{name=$p.ProcessName;title=$p.MainWindowTitle};break}}}`,
      `if($r){ConvertTo-Json -Compress ([PSCustomObject]@{name=$r.name;title=$r.title;paused=$paused})}else{Write-Output '{"active":false}'}`
    ].join(';');
    execFile(ps, ['-NonInteractive', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) { resolve({ active: false }); return; }
        const raw = stdout.trim();
        if (!raw) { resolve({ active: false }); return; }
        try {
          const obj = JSON.parse(raw);
          if (obj.active === false) { resolve({ active: false }); return; }
          if (obj.paused) { resolve({ active: true, isPlaying: false, paused: true }); return; }
          const parsed = parseTasklist(`"${obj.name}","","","","","","","","${obj.title}"`);
          if (parsed) { resolve(parsed); return; }
          // Title exists but didn't match a playing pattern — app open but paused (e.g. Spotify shows "Spotify")
          const KNOWN_MEDIA = ['spotify','tidal','vlc','foobar2000','itunes'];
          if (KNOWN_MEDIA.some(n => obj.name.toLowerCase().includes(n))) {
            resolve({ active: true, isPlaying: false, paused: true });
          } else {
            resolve({ active: false });
          }
        } catch { resolve({ active: false }); }
      }
    );
  }));

  // ── Album art lookup (iTunes Search API, no CORS in main process) ─
  ipcMain.handle('get-album-art', async (event, title, artist) => {
    try {
      const q = encodeURIComponent(`${title} ${artist}`);
      const json = await fetch(`https://itunes.apple.com/search?term=${q}&media=music&limit=1`).then(r => r.json());
      const artUrl = json?.results?.[0]?.artworkUrl100;
      if (!artUrl) return null;
      const highRes = artUrl.replace('100x100bb', '300x300bb');
      // Fetch image bytes and return as base64 data URL so canvas can read it (no CORS taint)
      const imgRes = await fetch(highRes);
      const arrayBuf = await imgRes.arrayBuffer();
      const b64 = Buffer.from(arrayBuf).toString('base64');
      const mime = imgRes.headers.get('content-type') || 'image/jpeg';
      return `data:${mime};base64,${b64}`;
    } catch (e) { console.error('[art] error:', e.message); return null; }
  });

  // Media keys — platform-specific implementation
  const VK = { playpause: 0xB3, next: 0xB0, prev: 0xB1 };
  ipcMain.handle('media-key', (event, key) => new Promise((resolve) => {
    if (process.platform === 'darwin') {
      // macOS: control Spotify via AppleScript; fall back to Music app
      const macActions = {
        playpause: 'playpause',
        next: 'next track',
        prev: 'previous track',
      };
      const action = macActions[key];
      if (!action) { resolve(false); return; }
      const script = [
        'try',
        '  tell application "System Events"',
        '    set running_apps to name of every process',
        '  end tell',
        '  if "Spotify" is in running_apps then',
        `    tell application "Spotify" to ${action}`,
        '  else if "Music" is in running_apps then',
        `    tell application "Music" to ${action}`,
        '  end if',
        'end try',
      ].join('\n');
      execFile('osascript', ['-e', script], { timeout: 2000 }, () => resolve(true));
      return;
    }

    // Windows: SendKeys VBScript
    if (!VK[key]) { resolve(false); return; }
    const vbs = `
      Dim WshShell : Set WshShell = CreateObject("WScript.Shell")
      WshShell.SendKeys Chr(${VK[key]})
    `;
    const tmp = path.join(os.tmpdir(), 'xtec_mediakey.vbs');
    try { fs.writeFileSync(tmp, vbs); } catch { resolve(false); return; }
    const cscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cscript.exe');
    execFile(cscript, ['//NoLogo', tmp], { windowsHide: true, timeout: 2000 }, () => resolve(true));
  }));

  ipcMain.handle('set-theme-source', (event, theme) => {
    nativeTheme.themeSource = theme;
  });

  ipcMain.handle('set-spellcheck-languages', (event, languages) => {
    try {
      // Validate that languages is an array of strings
      if (!Array.isArray(languages) || !languages.every(lang => typeof lang === 'string')) {
        console.error('Invalid languages parameter');
        return { success: false, error: 'Invalid languages parameter' };
      }
      session.defaultSession.setSpellCheckerLanguages(languages);
      return { success: true, languages };
    } catch (error) {
      console.error('Failed to set spell checker languages:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-spellcheck-languages', () => {
    try {
      const languages = session.defaultSession.getSpellCheckerLanguages();
      return { success: true, languages };
    } catch (error) {
      console.error('Failed to get spell checker languages:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-available-spellcheck-languages', () => {
    try {
      const languages = session.defaultSession.availableSpellCheckerLanguages;
      return { success: true, languages };
    } catch (error) {
      console.error('Failed to get available spell checker languages:', error);
      return { success: false, error: error.message };
    }
  });

  // Install React DevTools in dev mode only
  if (!app.isPackaged) {
    try {
      const { default: installExtension, REACT_DEVELOPER_TOOLS } = require('electron-devtools-installer');
      installExtension(REACT_DEVELOPER_TOOLS, { loadExtensionOptions: { allowFileAccess: true } })
        .then(name => console.log(`[devtools] Installed: ${name}`))
        .catch(err => console.warn('[devtools] Could not install React DevTools:', err.message));
    } catch (e) {
      console.warn('[devtools] electron-devtools-installer not available:', e.message);
    }
  }

  // Production-only: override CSP via session headers to drop unsafe-eval.
  // Only registered when packaged — never touches the Vite dev server.
  if (app.isPackaged) {
    const PROD_CSP = [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' blob:",
      "frame-src blob: file:",
      "worker-src blob: 'self'",
      "object-src 'none'",
      "media-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "manifest-src 'self'",
    ].join('; ');

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...(details.responseHeaders ?? {}),
          'Content-Security-Policy': [PROD_CSP],
        },
      });
    });
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch(err => {
  console.error('Fatal error during app startup:', err);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});