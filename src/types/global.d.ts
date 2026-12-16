/** Description of an AutoRecover snapshot or a save waiting for the server. */
export interface RecoveryMeta {
    appType: string;          // 'dfrStandard' | 'dfrSaskpower' | 'photoLog' | 'iogcLeaseAudit'
    label: string;            // e.g. "DFR"
    title: string;            // report name shown to the user
    filePath: string | null;  // the report's file, if it has one
}
export interface StoredCopyMeta extends RecoveryMeta {
    key: string;
    status?: 'conflict' | 'missing';
    revision?: string;
    format?: number;
    savedAt: number;
    bytes: number;
    targetPath?: string;
}

/** A local copy linked to its server file (Move to server). */
export interface ServerLink { localPath: string; serverPath: string; serverSha?: string; lastUploadAt?: number }
export interface LinkStatus { linked: boolean; serverPath?: string; localPath?: string; lastUploadAt?: number; reachable?: boolean; exists?: boolean; serverChanged?: boolean; localChanged?: boolean; localExists?: boolean }
export interface LinkedSaveResult {
    linked: boolean;
    local?: { success: boolean; error?: string; verified?: boolean };
    server?: 'saved' | 'unreachable' | 'conflict' | 'missing' | 'error' | 'skipped';
    serverPath?: string; localPath?: string; verified?: boolean; theirsKeptAs?: string | null; error?: string;
}
export interface LockHolder { user: string; machine: string; since: number }
export interface LockResult { acquired: boolean; heldBy?: LockHolder; replacedStale?: LockHolder | null; offline?: boolean; error?: string }
export interface CatchUpEvent { type: 'uploaded' | 'conflict' | 'missing' | 'pass'; targetPath?: string; filePath?: string | null; title?: string; waitingSince?: number }
export interface MoveResult { success: boolean; serverPath?: string; exists?: boolean; unreachable?: boolean; verified?: boolean; error?: string }

export interface IElectronAPI {
    saveProject: (data: string, defaultPath: string) => Promise<{ success: boolean; path?: string; error?: string; network?: boolean; verified?: boolean }>;
    loadProject: (fileType: 'plog' | 'dfr' | 'spdfr' | 'clog' | 'iogc') => Promise<string | null>;
    /** Open dialog → file text plus its path (so saves go back to the same file). */
    loadProjectFile?: (fileType: 'plog' | 'dfr' | 'spdfr' | 'clog' | 'iogc') => Promise<{ data: string; path: string } | null>;
    /** Overwrite a linked file in place (safe atomic write in the main process). */
    isNetworkPath?: (filePath: string) => Promise<boolean>;
    logError?: (where: string, e: { message: string; stack?: string; screen?: string; source?: string }) => void;
    createProblemReport?: (note: string, info: Record<string, string>) => Promise<{ success: boolean; path?: string; error?: string }>;
    onOpenProblemReport?: (cb: () => void) => () => void;
    recoverySave?: (id: string, meta: RecoveryMeta, payload: string) => Promise<{ success: boolean; error?: string } | null>;
    recoveryClear?: (id: string) => Promise<unknown>;
    recoveryList?: () => Promise<StoredCopyMeta[] | null>;
    recoveryRead?: (id: string) => Promise<{ meta: StoredCopyMeta; payload: string } | null>;
    pendingSave?: (targetPath: string, meta: RecoveryMeta, payload: string) => Promise<{ success: boolean; error?: string } | null>;
    pendingClear?: (targetPath: string) => Promise<unknown>;
    pendingList?: () => Promise<StoredCopyMeta[] | null>;
    pendingRead?: (targetPath: string) => Promise<{ meta: StoredCopyMeta; payload: string } | null>;
    linkGet?: (p: string) => Promise<ServerLink | null>;
    linkStatus?: (p: string) => Promise<LinkStatus | null>;
    linkUnlink?: (p: string) => Promise<unknown>;
    linkedSave?: (p: string, data: string, force?: boolean, meta?: RecoveryMeta) => Promise<LinkedSaveResult>;
    moveToServer?: (localPath: string, targetPath: string, data: string, mode?: 'replace' | 'keepBoth') => Promise<MoveResult>;
    linkRelink?: (p: string, targetPath: string, data: string) => Promise<MoveResult>;
    linkAdopt?: (p: string, myData: string | null) => Promise<{ success: boolean; data?: string; mineKeptAs?: string | null; localPath?: string; error?: string } | null>;
    chooseServerTarget?: (defaultPath: string, title?: string, buttonLabel?: string) => Promise<string | null>;
    versionsList?: (p: string) => Promise<{ id: string; savedAt: number; bytes: number; reason?: string }[] | null>;
    versionsRead?: (p: string, id: string) => Promise<string | null>;
    versionsStorage?: () => Promise<number | null>;
    linkLocalCopy?: (serverPath: string, localPath: string, data: string) => Promise<{ success: boolean; localPath?: string; error?: string } | null>;
    serverWritesPaused?: () => Promise<boolean>;
    setServerWritesPaused?: (v: boolean) => Promise<boolean>;
    damagedRecords?: () => Promise<number>;
    linkAll?: () => Promise<{ localPath: string; serverPath: string }[]>;
    linkFindMoved?: (p: string) => Promise<ServerLink | null>;
    linkReconnect?: (oldLocal: string, newLocal: string) => Promise<{ success: boolean; serverPath?: string } | null>;
    catchUpNow?: () => Promise<unknown>;
    lockAcquire?: (p: string, force?: boolean) => Promise<LockResult | null>;
    lockRelease?: (p: string) => Promise<unknown>;
    onCatchUpEvent?: (cb: (ev: CatchUpEvent) => void) => () => void;
    onSaveProgress?: (callback: (p: { path: string; pct: number; phase: 'writing' | 'verifying' | 'done' }) => void) => () => void;
    writeToFile?: (data: string, filePath: string, force?: boolean) => Promise<{ success: boolean; error?: string; code?: string; network?: boolean; verified?: boolean; theirsKeptAs?: string | null }>;
    loadMultipleProjects: () => Promise<{ success: boolean; data?: string[]; names?: string[]; error?: string }>;  // PDFs come back as data:application/pdf;base64,…
    printPdf: (data: ArrayBuffer) => Promise<{ success: boolean; error?: string }>;
    getMediaInfo: () => Promise<{ active: boolean; paused?: boolean; isPlaying?: boolean; title?: string; artist?: string; album?: string; appId?: string; thumbnail?: string }>;
    mediaKey: (key: 'playpause' | 'next' | 'prev') => Promise<boolean>;
    getAlbumArt: (title: string, artist: string) => Promise<string | null>;
    savePdf: (data: ArrayBuffer, defaultPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
    readFile: (filePath: string) => Promise<{ success: boolean; data?: string; path?: string; error?: string }>;
    checkPathExists: (filePath: string) => Promise<boolean>;
    showItemInFolder: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    openUserDataFolder: () => Promise<{ success: boolean }>;
    onOpenFile: (callback: (filePath: string) => void) => void;
    onDownloadPhotos: (callback: () => void) => void;
    removeDownloadPhotosListener: (callback: () => void) => void;
    removeAllDownloadPhotosListeners: () => void;
    saveZipFile: (data: ArrayBuffer, defaultPath: string) => Promise<{ success: boolean; path?: string; error?: string }>;
    onUpdateAvailable: (callback: () => void) => void;
    removeUpdateAvailableListener: () => void;
    onUpdateDownloaded: (callback: () => void) => void;
    removeUpdateDownloadedListener: () => void;
    installUpdateNow: () => void;
    installUpdateLater: () => void;
    onOpenSettings: (callback: () => void) => void;
    removeOpenSettingsListener: () => void;
    getAssetPath: (filename: string) => Promise<string>;
    setThemeSource: (theme: 'system' | 'light' | 'dark') => Promise<void>;

    // Keyboard shortcut listeners
    onQuickSaveShortcut: (callback: () => void) => void;
    removeQuickSaveShortcutListener: () => void;
    onSaveProjectShortcut: (callback: () => void) => void;
    removeSaveProjectShortcutListener: () => void;
    onExportPdfShortcut: (callback: () => void) => void;
    removeExportPdfShortcutListener: () => void;

    // Projects view
    onOpenProjectsView: (callback: () => void) => void;
    removeOpenProjectsViewListener: () => void;

    // Spell check
    setSpellCheckLanguages: (languages: string[]) => Promise<{ success: boolean; languages?: string[]; error?: string }>;
    getSpellCheckLanguages: () => Promise<{ success: boolean; languages?: string[]; error?: string }>;
    getAvailableSpellCheckLanguages: () => Promise<{ success: boolean; languages?: string[]; error?: string }>;

    // Window close intercept
    onCloseAttempted: (callback: () => void) => void;
    removeCloseAttemptedListener: () => void;
    confirmClose: () => void;

    // User info
    getUserInfo: () => { username: string; homedir: string };

    // IOGC PDF generation (PDFKit via main process)
    generateIogcPdf: (data: unknown, options?: { printFriendly?: boolean }) => Promise<{ success: boolean; buffer?: Uint8Array; filename?: string; error?: string }>;

    // Project packaging
    onPackageProject: (callback: () => void) => void;
    removePackageProjectListener: () => void;
    onOpenPackage: (callback: () => void) => void;
    removeOpenPackageListener: () => void;
    openPackageFile: () => Promise<{ success: boolean; data?: string; error?: string }>;
    selectExtractFolder: () => Promise<{ success: boolean; path?: string; error?: string }>;
    extractPackageToFolder: (folderPath: string, files: unknown) => Promise<{ success: boolean; error?: string }>;
}

declare global {
    interface Window {
        electronAPI: IElectronAPI;
        helpAPI?: {
            openPdf: (filename: string) => Promise<void>;
            getAssetPath: (filename: string) => Promise<string>;
        };
    }
}


declare module "*.css";
declare module "*.scss";
declare module "*.sass";
declare module "*.less";

declare module "*?url" {
  const src: string;
  export default src;
}
