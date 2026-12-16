"use strict";

const { contextBridge, ipcRenderer } = require("electron");
const path = require("path");
const os = require("os");

// Single permanent close listener — callback is swappable with no async gap.
// Default: confirm immediately (landing page behaviour).
let _closeCallback = () => ipcRenderer.send("confirm-close");
ipcRenderer.on("close-attempted", () => _closeCallback());

contextBridge.exposeInMainWorld("electronAPI", {
  /* -----------------------------
     FILE / PROJECT OPERATIONS
  ----------------------------- */

  saveProject: (data, defaultPath) =>
    ipcRenderer.invoke("save-project", data, defaultPath),

  writeToFile: (data, filePath, force) =>
    ipcRenderer.invoke("write-to-file", data, filePath, force),

  loadProject: (fileType) =>
    ipcRenderer.invoke("load-project", fileType),

  loadProjectFile: (fileType) =>
    ipcRenderer.invoke("load-project-file", fileType),

  loadMultipleProjects: () =>
    ipcRenderer.invoke("load-multiple-projects"),

  printPdf: (data) =>
    ipcRenderer.invoke("print-pdf", data),

  openPdfPreview: (data) =>
    ipcRenderer.invoke("open-pdf-preview", data),

  savePdf: (data, defaultPath) =>
    ipcRenderer.invoke("save-pdf", data, defaultPath),

  writePdfTemp: (data) =>
    ipcRenderer.invoke("write-pdf-temp", data),

  deletePdfTemp: (fileUrl) =>
    ipcRenderer.invoke("delete-pdf-temp", fileUrl),

  saveZipFile: (data, defaultPath) =>
    ipcRenderer.invoke("save-zip-file", data, defaultPath),

  readFile: (filePath) =>
    ipcRenderer.invoke("read-file", filePath),

  checkPathExists: (filePath) =>
    ipcRenderer.invoke("check-path-exists", filePath),

  showItemInFolder: (filePath) =>
    ipcRenderer.invoke("show-item-in-folder", filePath),

  openUserDataFolder: () =>
    ipcRenderer.invoke("open-user-data-folder"),

  /* -----------------------------
     MENU EVENTS (MAIN → RENDERER)
  ----------------------------- */

  onOpenFile: (callback) => {
    ipcRenderer.on("open-file-path", (_event, filePath) => callback(filePath));
  },

  removeOpenFileListener: () => {
    ipcRenderer.removeAllListeners("open-file-path");
  },

  onOpenSettings: (callback) => {
    ipcRenderer.on("open-settings", () => callback());
  },

  /** Error log + problem reports. */
  logError: (where, e) => ipcRenderer.send("log-error", where, e),
  createProblemReport: (note, info) => ipcRenderer.invoke("create-problem-report", note, info),
  onOpenProblemReport: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("open-problem-report", handler);
    return () => ipcRenderer.removeListener("open-problem-report", handler);
  },

  onDownloadPhotos: (callback) => {
    ipcRenderer.on("download-photos", () => callback());
  },

  onUpdateAvailable: (callback) => {
    ipcRenderer.on("update-available", () => callback());
  },

  onUpdateDownloaded: (callback) => {
    ipcRenderer.on("update-downloaded", () => callback());
  },

  installUpdateNow: () => {
    ipcRenderer.send("install-update-now");
  },

  installUpdateLater: () => {
    ipcRenderer.send("install-update-later");
  },

  onSaveProjectShortcut: (callback) => {
    ipcRenderer.on("save-project-shortcut", () => callback());
  },

  onQuickSaveShortcut: (callback) => {
    ipcRenderer.on("quick-save-shortcut", () => callback());
  },

  isNetworkPath: (filePath) => ipcRenderer.invoke("is-network-path", filePath),

  // AutoRecover snapshots and saves waiting for the server.
  recoverySave: (id, meta, payload) => ipcRenderer.invoke("recovery-save", id, meta, payload),
  recoveryClear: (id) => ipcRenderer.invoke("recovery-clear", id),
  recoveryList: () => ipcRenderer.invoke("recovery-list"),
  recoveryRead: (id) => ipcRenderer.invoke("recovery-read", id),
  pendingSave: (targetPath, meta, payload) => ipcRenderer.invoke("pending-save", targetPath, meta, payload),
  pendingClear: (targetPath) => ipcRenderer.invoke("pending-clear", targetPath),
  pendingList: () => ipcRenderer.invoke("pending-list"),
  pendingRead: (targetPath) => ipcRenderer.invoke("pending-read", targetPath),

  // Move to server: local copy linked to a server file.
  linkGet: (p) => ipcRenderer.invoke("link-get", p),
  linkStatus: (p) => ipcRenderer.invoke("link-status", p),
  linkUnlink: (p) => ipcRenderer.invoke("link-unlink", p),
  linkedSave: (p, data, force, meta) => ipcRenderer.invoke("linked-save", p, data, force, meta),
  moveToServer: (localPath, targetPath, data, mode) => ipcRenderer.invoke("move-to-server", localPath, targetPath, data, mode),
  linkRelink: (p, targetPath, data) => ipcRenderer.invoke("link-relink", p, targetPath, data),
  linkAdopt: (p, myData) => ipcRenderer.invoke("link-adopt", p, myData),
  chooseServerTarget: (defaultPath, title, buttonLabel) => ipcRenderer.invoke("choose-server-target", defaultPath, title, buttonLabel),
  versionsList: (p) => ipcRenderer.invoke("versions-list", p),
  versionsRead: (p, id) => ipcRenderer.invoke("versions-read", p, id),
  versionsStorage: () => ipcRenderer.invoke("versions-storage"),
  linkLocalCopy: (serverPath, localPath, data) => ipcRenderer.invoke("link-local-copy", serverPath, localPath, data),
  serverWritesPaused: () => ipcRenderer.invoke("server-writes-paused"),
  setServerWritesPaused: (v) => ipcRenderer.invoke("set-server-writes-paused", v),
  damagedRecords: () => ipcRenderer.invoke("damaged-records"),
  linkAll: () => ipcRenderer.invoke("link-all"),
  linkFindMoved: (p) => ipcRenderer.invoke("link-find-moved", p),
  linkReconnect: (oldLocal, newLocal) => ipcRenderer.invoke("link-reconnect", oldLocal, newLocal),
  catchUpNow: () => ipcRenderer.invoke("catch-up-now"),
  lockAcquire: (p, force) => ipcRenderer.invoke("lock-acquire", p, force),
  lockRelease: (p) => ipcRenderer.invoke("lock-release", p),
  /** Background catch-up results: { type: 'uploaded'|'conflict'|'missing'|'pass', ... }. Returns unsubscribe. */
  onCatchUpEvent: (callback) => {
    const handler = (_e, ev) => callback(ev);
    ipcRenderer.on("catch-up-event", handler);
    return () => ipcRenderer.removeListener("catch-up-event", handler);
  },

  /** Save progress from the main process: { path, pct, phase }. Returns an unsubscribe function. */
  onSaveProgress: (callback) => {
    const handler = (_e, p) => callback(p);
    ipcRenderer.on("save-progress", handler);
    return () => ipcRenderer.removeListener("save-progress", handler);
  },

  onExportPdfShortcut: (callback) => {
    ipcRenderer.on("export-pdf-shortcut", () => callback());
  },

  /* -----------------------------
     LISTENER CLEANUP
  ----------------------------- */

  removeDownloadPhotosListener: (callback) => {
    ipcRenderer.removeListener("download-photos", callback);
  },

  removeAllDownloadPhotosListeners: () => {
    ipcRenderer.removeAllListeners("download-photos");
  },

  removeOpenSettingsListener: () => {
    ipcRenderer.removeAllListeners("open-settings");
  },

  onOpenProjectsView: (callback) => {
    ipcRenderer.on("open-projects-view", () => callback());
  },

  removeOpenProjectsViewListener: () => {
    ipcRenderer.removeAllListeners("open-projects-view");
  },

  removeUpdateAvailableListener: () => {
    ipcRenderer.removeAllListeners("update-available");
  },

  removeUpdateDownloadedListener: () => {
    ipcRenderer.removeAllListeners("update-downloaded");
  },

  removeSaveProjectShortcutListener: () => {
    ipcRenderer.removeAllListeners("save-project-shortcut");
  },

  removeQuickSaveShortcutListener: () => {
    ipcRenderer.removeAllListeners("quick-save-shortcut");
  },

  removeExportPdfShortcutListener: () => {
    ipcRenderer.removeAllListeners("export-pdf-shortcut");
  },

  onCloseAttempted: (callback) => {
    _closeCallback = callback;
  },

  removeCloseAttemptedListener: () => {
    _closeCallback = () => ipcRenderer.send("confirm-close");
  },

  confirmClose: () => {
    ipcRenderer.send("confirm-close");
  },

  cancelClose: () => {
    ipcRenderer.send("cancel-close");
  },

  /* -----------------------------
     PROJECT PACKAGING
  ----------------------------- */

  onPackageProject: (callback) => {
    ipcRenderer.on("package-project", () => callback());
  },

  removePackageProjectListener: () => {
    ipcRenderer.removeAllListeners("package-project");
  },

  onOpenPackage: (callback) => {
    ipcRenderer.on("open-package", () => callback());
  },

  removeOpenPackageListener: () => {
    ipcRenderer.removeAllListeners("open-package");
  },

  openPackageFile: () =>
    ipcRenderer.invoke("open-package-file"),

  selectExtractFolder: () =>
    ipcRenderer.invoke("select-extract-folder"),

  extractPackageToFolder: (folderPath, files) =>
    ipcRenderer.invoke("extract-package-to-folder", folderPath, files),

  /* -----------------------------
     ASSETS
  ----------------------------- */

  getAssetPath: (filename) =>
    ipcRenderer.invoke("get-asset-path", filename),

  generateIogcPdf: (data, options) =>
    ipcRenderer.invoke("generate-iogc-pdf", data, options),

  getMediaInfo: () =>
    ipcRenderer.invoke("get-media-info"),

  mediaKey: (key) =>
    ipcRenderer.invoke("media-key", key),

  getAlbumArt: (title, artist) =>
    ipcRenderer.invoke("get-album-art", title, artist),

  /* -----------------------------
     THEME CONTROL (FIXED)
  ----------------------------- */

  setThemeSource: (theme) =>
    ipcRenderer.invoke("set-theme-source", theme),

  /* -----------------------------
     SPELL CHECK
  ----------------------------- */

  setSpellCheckLanguages: (languages) =>
    ipcRenderer.invoke("set-spellcheck-languages", languages),

  getSpellCheckLanguages: () =>
    ipcRenderer.invoke("get-spellcheck-languages"),

  getAvailableSpellCheckLanguages: () =>
    ipcRenderer.invoke("get-available-spellcheck-languages"),

  /* -----------------------------
     USER INFO
  ----------------------------- */

  getUserInfo: () => {
    try {
      const userInfo = os.userInfo();
      return {
        username: userInfo.username,
        homedir: userInfo.homedir,
      };
    } catch (error) {
      console.error('Error getting user info:', error);
      return { username: 'User', homedir: '' };
    }
  },
});

/* --------------------------------
   HELP WINDOW API (SEPARATE)
--------------------------------- */

contextBridge.exposeInMainWorld("helpAPI", {
  openPdf: (filename) =>
    ipcRenderer.invoke("open-pdf", filename),

  getAssetPath: (filename) =>
    ipcRenderer.invoke("get-asset-path", filename),
});
