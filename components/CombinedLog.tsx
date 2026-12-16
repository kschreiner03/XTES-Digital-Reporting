import React, { useState, useEffect, useRef, useCallback } from 'react';
import PdfPreviewModal from './PdfPreviewModal';
import Header from './Header';
import PhotoEntry from './PhotoEntry';
import type { HeaderData, PhotoData } from '../types';
import { PlusIcon, DownloadIcon, SaveIcon, FolderOpenIcon, CloseIcon, ArrowLeftIcon, FolderArrowDownIcon, DocumentDuplicateIcon, ClipboardDocumentListIcon, TrashIcon, ChevronDownIcon } from './icons';
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { AppType } from '../App';
import { storeImage, retrieveImage, deleteImage, revokeImageUrl, storeProject, deleteProject, deleteThumbnail, storeThumbnail, retrieveProject } from './db';
import { embedImagesForFile, ImageNotEmbeddableError, countMissingImages } from './embedImages';
import { generateProjectThumbnail } from './thumbnailUtils';
import { safeSet } from './safeStorage';
import { SpecialCharacterPalette } from './SpecialCharacterPalette';
import ImageModal from './ImageModal';
import ActionStatusModal from './ActionStatusModal';
import { RecentProject } from './LandingPage';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import SafeImage, { getAssetUrl } from './SafeImage';
import { toast, toastWithAction } from './Toast';
import { markPendingSave, clearPendingSave, takeStalePendingWarning } from './pendingSaveTracker';
import { perfMark, perfMeasure } from './perf';
import AsBuiltPhotoBrowser from './AsBuiltPhotoBrowser';
import { mapPool, urlToBlob, hashBlob, analyzeImage, yieldToUi, blobToDataUrl, revokeBlobUrl } from './imageImportUtils';
import { isSamePhoto, type PhotoFingerprint } from './photoMatch';
import { buildSourceReport, sortPhotosByDate, insertByDate, parseLooseDate, dayKeyFromTs, formatDayLabel, type SourceReport, type BrowserPhoto } from './combinedLogUtils';

// --- Recent Projects Utility ---
const RECENT_PROJECTS_KEY = 'xtec_recent_projects';

interface RecentProjectMetadata {
    type: AppType;
    name: string;
    projectNumber: string;
    timestamp: number;
    proponent?: string;
    date?: string;
}

const getRecentProjects = (): RecentProjectMetadata[] => {
    try {
        const projects = localStorage.getItem(RECENT_PROJECTS_KEY);
        return projects ? JSON.parse(projects) : [];
    } catch (e) {
        console.error('Failed to parse recent projects from localStorage', e);
        return [];
    }
};

const addRecentProject = async (
    projectData: any,
    projectInfo: { type: AppType; name: string; projectNumber: string; proponent?: string; date?: string },
    existingTimestamp?: number
): Promise<number | null> => {
    const timestamp = existingTimestamp ?? Date.now();

    try {
        await storeProject(timestamp, projectData);
    } catch (e) {
        console.error('Failed to save project to IndexedDB:', e);
        return null;
    }

    try {
        const firstPhoto = projectData.photosData?.find(
            (p: any) => p.imageUrl && !p.isMap
        );
        const thumbnail = await generateProjectThumbnail({
            type: projectInfo.type,
            projectName: projectInfo.name,
            firstPhotoUrl: firstPhoto?.imageUrl || null,
        });
        await storeThumbnail(timestamp, thumbnail);
    } catch (e) {
        console.warn('Failed to generate/store thumbnail:', e);
    }

    const recentProjects = getRecentProjects();

    const filteredProjects = existingTimestamp
        ? recentProjects.filter(p => p.timestamp !== existingTimestamp)
        : (() => {
            const identifier = `${projectInfo.type}-${projectInfo.name}-${projectInfo.projectNumber}`;
            const old = recentProjects.find(p => `${p.type}-${p.name}-${p.projectNumber}` === identifier);
            if (old) {
                deleteProject(old.timestamp).catch(() => {});
                deleteThumbnail(old.timestamp).catch(() => {});
            }
            return recentProjects.filter(p => `${p.type}-${p.name}-${p.projectNumber}` !== identifier);
        })();

    let updatedProjects = [{ ...projectInfo, timestamp }, ...filteredProjects];

    const MAX_RECENT_PROJECTS_IN_LIST = 20;
    if (updatedProjects.length > MAX_RECENT_PROJECTS_IN_LIST) {
        const toDelete = updatedProjects.splice(MAX_RECENT_PROJECTS_IN_LIST);
        for (const proj of toDelete) {
            deleteProject(proj.timestamp).catch(() => {});
            deleteThumbnail(proj.timestamp).catch(() => {});
        }
    }

    safeSet(RECENT_PROJECTS_KEY, JSON.stringify(updatedProjects));
    return timestamp;
};

// Helper function to get image dimensions asynchronously (Mirroring PhotoLog)
const getImageDimensions = (url: string): Promise<{ width: number; height: number }> => {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.width, height: img.height });
        img.onerror = (err) => reject(err);
        img.src = url;
    });
};

const formatDateForRecentProject = (dateString: string): string => {
    if (!dateString) return '';
    try {
        const tempDate = new Date(dateString);
        if (isNaN(tempDate.getTime())) {
            return dateString; // Return original if invalid
        }
        const year = tempDate.getFullYear();
        const month = tempDate.getMonth();
        const day = tempDate.getDate();
        const utcDate = new Date(Date.UTC(year, month, day));
        
        const formattedYear = utcDate.getUTCFullYear();
        const formattedMonth = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
        const formattedDay = String(utcDate.getUTCDate()).padStart(2, '0');

        return `${formattedYear}/${formattedMonth}/${formattedDay}`;
    } catch (e) {
        return dateString;
    }
};

const formatDateForFilename = (dateString: string): string => {
    if (!dateString) return 'NoDate';
    try {
        const tempDate = new Date(dateString);
        if (isNaN(tempDate.getTime())) {
            return dateString.replace(/[^a-z0-9]/gi, '');
        }
        const year = tempDate.getFullYear();
        const month = tempDate.getMonth();
        const day = tempDate.getDate();
        const utcDate = new Date(Date.UTC(year, month, day));
        const formattedMonth = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
        const formattedDay = String(utcDate.getUTCDate()).padStart(2, '0');
        const formattedYear = utcDate.getUTCFullYear();
        return `${formattedMonth}-${formattedDay}-${formattedYear}`;
    } catch (e) {
        return dateString.replace(/[^a-z0-9]/gi, '');
    }
};

const ImportProjectsModal: React.FC<{
    isOpen: boolean;
    onClose: () => void;
    onImport: (selectedProjects: RecentProject[]) => void;
    currentProjectTimestamp: number | null;
}> = ({ isOpen, onClose, onImport, currentProjectTimestamp }) => {
    const [allRecentProjects, setAllRecentProjects] = useState<RecentProject[]>([]);
    const [selectedTimestamps, setSelectedTimestamps] = useState<Set<number>>(new Set());

    useEffect(() => {
        if (isOpen) {
            const projects = (localStorage.getItem(RECENT_PROJECTS_KEY) ? JSON.parse(localStorage.getItem(RECENT_PROJECTS_KEY)!) : []) as RecentProject[];
            const compatibleProjects = projects.filter(p =>
                (p.type === 'photoLog' || p.type === 'dfrStandard' || p.type === 'dfrSaskpower') &&
                p.timestamp !== currentProjectTimestamp
            );
            setAllRecentProjects(compatibleProjects);
            setSelectedTimestamps(new Set());
        }
    }, [isOpen, currentProjectTimestamp]);

    const handleToggleSelection = (timestamp: number) => {
        setSelectedTimestamps(prev => {
            const newSet = new Set(prev);
            if (newSet.has(timestamp)) {
                newSet.delete(timestamp);
            } else {
                newSet.add(timestamp);
            }
            return newSet;
        });
    };

    const handleConfirmImport = () => {
        const projectsToImport = allRecentProjects.filter(p => selectedTimestamps.has(p.timestamp));
        onImport(projectsToImport);
        onClose();
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50">
            <div className="xtec-report-card p-6 max-w-2xl w-full max-h-[80vh] flex flex-col transition-colors duration-200">
                <div className="flex justify-between items-center border-b dark:border-white/5 pb-3 mb-4">
                    <h2 className="text-xl font-bold text-gray-800 dark:text-white">Import Photos from Projects</h2>
                    <button onClick={onClose} className="text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"><CloseIcon /></button>
                </div>
                <p className="text-gray-600 dark:text-gray-300 mb-4">
                    Select projects to import photos from.
                </p>
                <div className="flex-grow overflow-y-auto border dark:border-white/5 rounded-md p-2 bg-gray-50 dark:bg-white/5">
                    {allRecentProjects.length > 0 ? (
                        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                            {allRecentProjects.map(p => (
                                <li key={p.timestamp} className="p-3 flex items-center">
                                    <input
                                        type="checkbox"
                                        id={`proj-${p.timestamp}`}
                                        checked={selectedTimestamps.has(p.timestamp)}
                                        onChange={() => handleToggleSelection(p.timestamp)}
                                        className="h-5 w-5 rounded border-gray-300 text-[#007D8C] focus:ring-[#007D8C]"
                                    />
                                    <label htmlFor={`proj-${p.timestamp}`} className="ml-3 flex-grow cursor-pointer">
                                        <p className="font-semibold text-gray-800 dark:text-gray-200">{p.name}</p>
                                        <p className="text-sm text-gray-500 dark:text-gray-400">Project #: {p.projectNumber} | Last updated: {new Date(p.timestamp).toLocaleDateString()}</p>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                            <p>No compatible recent projects found.</p>
                            <p className="text-sm mt-2">Create and save some DFRs or Photo Logs to see them here.</p>
                        </div>
                    )}
                </div>
                <div className="mt-6 flex justify-end gap-3">
                    <button onClick={onClose} className="bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-white text-gray-800 font-bold py-2 px-4 rounded-lg">Cancel</button>
                    <button onClick={handleConfirmImport} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded-lg" disabled={selectedTimestamps.size === 0}>
                        Import ({selectedTimestamps.size})
                    </button>
                </div>
            </div>
        </div>
    );
};


interface CombinedLogProps {
  onBack: () => void;
  onBackDirect?: () => void;
  initialData?: any;
}

const CombinedLog: React.FC<CombinedLogProps> = ({ onBack, onBackDirect, initialData }) => {
    const [headerData, setHeaderData] = useState<HeaderData>({
        proponent: '',
        projectName: '',
        location: '',
        date: '',
        projectNumber: '',
    });

    const [photosData, setPhotosData] = useState<PhotoData[]>([]);
    const [projectTimestamp, setProjectTimestamp] = useState<number | null>(initialData?.timestamp ?? null);
    
    const [errors, setErrors] = useState(new Set<string>());
    const [showUnsupportedFileModal, setShowUnsupportedFileModal] = useState<boolean>(false);
    const [showValidationErrorModal, setShowValidationErrorModal] = useState<boolean>(false);
    const [showNoInternetModal, setShowNoInternetModal] = useState<boolean>(false);
    const [enlargedImageUrl, setEnlargedImageUrl] = useState<string | null>(null);
    const [pdfPreview, setPdfPreview] = useState<{ blob: Blob; filename: string } | null>(null);
    const [showStatusModal, setShowStatusModal] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [isImportModalOpen, setIsImportModalOpen] = useState(false);
    const [showImportMenu, setShowImportMenu] = useState(false);
    const importMenuRef = useRef<HTMLDivElement>(null);
    const [isDirty, setIsDirty] = useState(false);
    const [showUnsavedModal, setShowUnsavedModal] = useState(false);
    const [showFirstSaveModal, setShowFirstSaveModal] = useState(false);
    const [firstSaveHeader, setFirstSaveHeader] = useState({ proponent: '', projectName: '', location: '', date: '', projectNumber: '' });
    const AUTOSAVE_INTERVAL_KEY = 'xtec_autosave_interval';
    const [autosaveEnabled, setAutosaveEnabled] = useState(initialData?.timestamp != null);
    const [autosaveIntervalMs, setAutosaveIntervalMs] = useState(() => parseInt(localStorage.getItem(AUTOSAVE_INTERVAL_KEY) || '30') * 1000);
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const moreMenuRef = useRef<HTMLDivElement>(null);
    const quickSaveRef = useRef<() => Promise<void>>();
    const savedFilePathRef = useRef<string | null>((() => {
        const direct = (initialData as any)?.filePath ?? null;
        if (direct) return direct;
        const ts = initialData?.timestamp;
        if (!ts) return null;
        try { const m = JSON.parse(localStorage.getItem('xtec_file_paths') ?? '{}'); return m[String(ts)] ?? null; } catch { return null; }
    })());
    const photosDataRef = useRef(photosData);
    photosDataRef.current = photosData;
    const [fileSynced, setFileSynced] = useState<boolean | null>(savedFilePathRef.current ? true : null);
    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
    const [justSaved, setJustSaved] = useState(false);
    const justSavedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isSavingRef = useRef(false);
    const pendingSyncRef = useRef(false);
    const syncFailureCountRef = useRef(0);
    const [serverSyncStatus, setServerSyncStatus] = useState<'synced' | 'pending'>('synced');
    const performSaveCallbackRef = useRef<() => Promise<void>>(async () => {});
    // Save reliability: edits made while a save is in flight must not be marked saved,
    // and a Save pressed during an autosave must run afterwards, not be dropped.
    const editGenRef = useRef(0);
    const saveAgainRef = useRef(false);
    useEffect(() => { editGenRef.current++; }, [headerData, photosData]);
    // imageUrl -> IndexedDB id already stored this session, so saves don't re-copy every photo
    const storedImageIdsRef = useRef(new Map<string, string>());
    useEffect(() => {
        if (takeStalePendingWarning(savedFilePathRef.current)) {
            toast('Heads up — the last save attempt for this project may not have completed before the app closed. Save again to make sure your latest changes are on disk.', 'info');
        }
    }, []);
    const isDirtyRef = useRef(isDirty);
    isDirtyRef.current = isDirty;
    const autosaveEnabledRef = useRef(autosaveEnabled);
    autosaveEnabledRef.current = autosaveEnabled;
    const fileInputRef = useRef<HTMLInputElement>(null);
    const batchInputRef = useRef<HTMLInputElement>(null);
    const importFileInputRef = useRef<HTMLInputElement>(null);
    const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
    const [isDroppingFiles, setIsDroppingFiles] = useState(false);
    const [browserReports, setBrowserReports] = useState<SourceReport[] | null>(null);
    const [viewMode, setViewMode] = useState<'list' | 'gallery'>('list');
    const isDownloadingRef = useRef(false);

    const prepareStateForRecentProjectStorage = async (
    headerData: HeaderData,
    photosData: PhotoData[]
) => {
    const photosForStorage = await Promise.all(
        photosData.map(async (photo) => {
            if (photo.imageUrl) {
                const cachedId = storedImageIdsRef.current.get(photo.imageUrl);
                const imageId =
                    photo.imageId || cachedId ||
                    `${headerData.projectNumber || 'proj'}-${photo.id}-${Date.now()}`;

                try {
                    // blob: URLs were loaded from IndexedDB, so they're already stored
                    if (!cachedId && !photo.imageUrl.startsWith('blob:')) {
                        await storeImage(imageId, photo.imageUrl);
                        storedImageIdsRef.current.set(photo.imageUrl, imageId);
                    }
                } catch (e) {
                    console.warn('Failed to cache image in IndexedDB', e);
                }

                return {
                    ...photo,
                    imageId,
                    imageUrl: null, // stored separately in images store; hydrated on load
                };
            }

            return photo;
            })
        );
        return { headerData, photosData: photosForStorage };
    };

    const parseAndLoadProject = async (fileContent: string) => {
        try {
            const projectData = JSON.parse(fileContent);
            {
                const missing = countMissingImages(projectData?.photosData ?? []);
                if (missing) toast(`${missing} photo${missing === 1 ? ' in this file was' : 's in this file were'} saved without ${missing === 1 ? 'its image' : 'their images'} by an older version. Re-attach ${missing === 1 ? 'it' : 'them'}, or open the report from Recent Projects if it's there, then save again.`, 'error');
            }
            const { headerData: loadedHeader, photosData: loadedPhotos } = projectData;

            if (loadedHeader && loadedPhotos && Array.isArray(loadedPhotos)) {
                setHeaderData(loadedHeader);

                const hydratedPhotos = await Promise.all(
                    loadedPhotos.map(async (photo: PhotoData) => {
                        if (photo.imageId && !photo.imageUrl) {
                            const imageUrl = await retrieveImage(photo.imageId);
                            return { ...photo, imageUrl: imageUrl || null };
                        }
                        return photo;
                    })
                );
                setPhotosData(hydratedPhotos.filter(p => p.imageUrl || p.imageId));

                const formattedDate = formatDateForRecentProject(loadedHeader.date);
                const dateSuffix = formattedDate ? ` - ${formattedDate}` : '';
                const projectName = `${loadedHeader.projectName || 'Untitled Combine Logs'}${dateSuffix}`;

                const stateForRecent = await prepareStateForRecentProjectStorage(loadedHeader, hydratedPhotos);
                const newTimestamp = await addRecentProject(stateForRecent, {
                    type: 'combinedLog',
                    name: projectName,
                    projectNumber: loadedHeader.projectNumber,
                    proponent: loadedHeader.proponent,
                    date: loadedHeader.date,
                });
                setProjectTimestamp(newTimestamp);
            } else {
                alert('Invalid project file format.');
            }
        } catch (err) {
            alert('Error parsing project file. Ensure it is a valid JSON file.');
            console.error(err);
        }
    };


    useEffect(() => {
        const loadInitialData = async () => {
            if (initialData) {
                setHeaderData(initialData.headerData || { proponent: '', projectName: '', location: '', date: '', projectNumber: '' });

                if (initialData.photosData && Array.isArray(initialData.photosData)) {
                    const hydratedPhotos = await Promise.all(
                        initialData.photosData.map(async (photo: PhotoData) => {
                            if (photo.imageId && !photo.imageUrl) {
                                const imageUrl = await retrieveImage(photo.imageId);
                                return { ...photo, imageUrl: imageUrl || null };
                            }
                            return photo;
                        })
                    );
                    setPhotosData(hydratedPhotos.filter(p => p.imageUrl || p.imageId));
                } else {
                    setPhotosData(initialData.photosData || []);
                }

                if (initialData.timestamp) {
                    setProjectTimestamp(initialData.timestamp);
                }
            } else {
                try {
                    const settings = JSON.parse(localStorage.getItem('xtec_general_settings') || '{}');
                    if (settings.defaultProponent) {
                         setHeaderData(prev => ({ ...prev, proponent: settings.defaultProponent }));
                    }
                } catch (e) {
                    console.error("Failed to load settings", e);
                }
            }
        };
        loadInitialData();
    }, [initialData]);

    const pendingCloseRef = useRef(false);

    useEffect(() => {
        const handler = (e: BeforeUnloadEvent) => {
            if (isDirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [isDirty]);

    useEffect(() => {
        // @ts-ignore
        const api = window.electronAPI;
        if (api?.onCloseAttempted) {
            api.removeCloseAttemptedListener?.();
            api.onCloseAttempted(() => {
                if (isDirty) {
                    pendingCloseRef.current = true;
                    setShowUnsavedModal(true);
                } else {
                    api.confirmClose();
                }
            });
        }
        return () => {
            // @ts-ignore
            window.electronAPI?.removeCloseAttemptedListener?.();
        };
    }, [isDirty]);


    useEffect(() => {
        const p = savedFilePathRef.current;
        const ts = projectTimestamp ?? initialData?.timestamp;
        if (p && ts) { try { const m=JSON.parse(localStorage.getItem('xtec_file_paths')?? '{}'); if(!m[String(ts)]){m[String(ts)]=p;localStorage.setItem('xtec_file_paths',JSON.stringify(m));} } catch {} }
    }, []); // eslint-disable-line react-hooks/exhaustive-deps


    const handleBack = () => {
        if (isDirty) {
            pendingCloseRef.current = false;
            setShowUnsavedModal(true);
        } else {
            onBack();
        }
    };

    const handleHeaderChange = (field: keyof HeaderData, value: string) => {
        setHeaderData(prev => ({ ...prev, [field]: value }));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    };

    const handlePhotoDataChange = useCallback((id: number, field: keyof Omit<PhotoData, 'id' | 'imageUrl' | 'imageId'>, value: string) => {
        setPhotosData(prev => prev.map(photo => photo.id === id ? { ...photo, [field]: value } : photo));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    }, []);
    
    const autoCropImage = (imageUrl: string): Promise<string> => {
        return new Promise((resolve) => {
            const img = new Image();
            img.onerror = () => resolve(imageUrl);
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(imageUrl);
                    return;
                }
    
                const targetAspectRatio = 4 / 3;
                const originalAspectRatio = img.width / img.height;
    
                const canvasWidth = 1024;
                const canvasHeight = 768;
    
                canvas.width = canvasWidth;
                canvas.height = canvasHeight;
    
                ctx.fillStyle = 'white';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
    
                let drawWidth, drawHeight, drawX, drawY;
    
                if (originalAspectRatio > targetAspectRatio) {
                    drawWidth = canvas.width;
                    drawHeight = drawWidth / originalAspectRatio;
                    drawX = 0;
                    drawY = (canvas.height - drawHeight) / 2;
                } else {
                    drawHeight = canvas.height;
                    drawWidth = drawHeight * originalAspectRatio;
                    drawY = 0;
                    drawX = (canvas.width - drawWidth) / 2;
                }
    
                ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);

                resolve(canvas.toDataURL('image/jpeg', 0.8));
            };
            img.src = imageUrl;
        });
    };
    
    const handleImageChange = useCallback((id: number, file: File) => {
        const allowedTypes = ['image/jpeg', 'image/png'];
        if (!allowedTypes.includes(file.type)) {
            setShowUnsupportedFileModal(true);
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            const dataUrl = e.target?.result as string;
            autoCropImage(dataUrl).then(croppedImageUrl => {
                setPhotosData(prev => prev.map(photo => photo.id === id ? { ...photo, imageUrl: croppedImageUrl } : photo));
                setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
            }).catch(err => {
                console.error("Image crop failed", err);
                // Fall back to uncropped image
                setPhotosData(prev => prev.map(photo => photo.id === id ? { ...photo, imageUrl: dataUrl } : photo));
                setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
            });
        };
        reader.readAsDataURL(file);
    }, []);

    const renumberPhotos = (photos: PhotoData[]) => {
        let siteCount = 0;
        let mapCount = 0;
        return photos.map(photo => ({
            ...photo,
            photoNumber: photo.isMap ? `Map ${++mapCount}` : String(++siteCount),
        }));
    };

    const handleBatchImport = async (files: FileList | File[]) => {
        const fileArray = Array.from(files);
        const valid = fileArray.filter(f =>
            f.type === 'image/jpeg' || f.type === 'image/png' ||
            f.name.toLowerCase().endsWith('.jpg') || f.name.toLowerCase().endsWith('.jpeg') || f.name.toLowerCase().endsWith('.png')
        );
        const skipped = fileArray.length - valid.length;
        if (valid.length === 0) { setShowUnsupportedFileModal(true); return; }
        const nextId = photosData.length > 0 ? Math.max(...photosData.map(p => p.id)) + 1 : 1;
        const placeholders: PhotoData[] = valid.map((_, i) => ({
            id: nextId + i,
            photoNumber: '',
            date: headerData.date || '',
            location: '',
            description: '',
            imageUrl: null,
            direction: '',
        }));
        setPhotosData(prev => renumberPhotos([...prev, ...placeholders]));
        setBatchProgress({ current: 0, total: valid.length });
        for (let i = 0; i < valid.length; i++) {
            const targetId = nextId + i;
            await new Promise<void>(resolve => {
                const reader = new FileReader();
                reader.onload = async e => {
                    const dataUrl = e.target?.result as string;
                    const cropped = await autoCropImage(dataUrl).catch(() => dataUrl);
                    setPhotosData(prev => prev.map(p => p.id === targetId ? { ...p, imageUrl: cropped } : p));
                    setBatchProgress({ current: i + 1, total: valid.length });
                    resolve();
                };
                reader.onerror = () => {
                    setPhotosData(prev => prev.filter(p => p.id !== targetId));
                    setBatchProgress({ current: i + 1, total: valid.length });
                    resolve();
                };
                reader.readAsDataURL(valid[i]);
            });
        }
        setBatchProgress(null);
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
        toast(
            skipped > 0
                ? `${valid.length} photo${valid.length !== 1 ? 's' : ''} added · ${skipped} skipped (unsupported format)`
                : `${valid.length} photo${valid.length !== 1 ? 's' : ''} added`,
            skipped > 0 ? 'info' : 'success'
        );
    };

    const handleFileDragOver = (e: React.DragEvent) => {
        if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            setIsDroppingFiles(true);
        }
    };

    const handleFileDragLeave = (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDroppingFiles(false);
        }
    };

    const handleFileDrop = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDroppingFiles(false);
        if (e.dataTransfer.files.length > 0) {
            handleBatchImport(e.dataTransfer.files);
        }
    };

    const addPhoto = (insertAtIndex?: number) => {
        const newId = photosData.length > 0 ? Math.max(...photosData.map(p => p.id)) + 1 : 1;
        const newPhoto: PhotoData = {
            id: newId,
            photoNumber: '', 
            date: headerData.date || '',
            location: '',
            description: '',
            imageUrl: null,
            direction: '',
        };

        setPhotosData(prev => {
            let newPhotos;
            if (insertAtIndex !== undefined) {
                const insertionPoint = insertAtIndex + 1;
                newPhotos = [...prev.slice(0, insertionPoint), newPhoto, ...prev.slice(insertionPoint)];
            } else {
                newPhotos = [...prev, newPhoto];
            }
            return renumberPhotos(newPhotos);
        });
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    };

    const removePhoto = useCallback((id: number) => {
        setPhotosData(prev => {
            return renumberPhotos(prev.filter(photo => photo.id !== id));
        });
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    }, []);

    const handlePhotoDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (active.id !== over?.id) {
            const oldIndex = photosData.findIndex(p => p.id === active.id);
            const newIndex = photosData.findIndex(p => p.id === over!.id);
            setPhotosData(renumberPhotos(arrayMove(photosData, oldIndex, newIndex)));
            setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
        }
    };

    /** Exact + perceptual hashes of images already in the log, keyed by imageUrl, so repeat imports don't re-hash. */
    const logHashCacheRef = useRef(new Map<string, Omit<PhotoFingerprint, 'day'>>());

    const releaseBrowserImages = (reports: SourceReport[] | null) => {
        reports?.forEach(r => r.photos.forEach(p => { revokeBlobUrl(p.imageUrl); revokeBlobUrl(p.thumbUrl); }));
    };

    /**
     * Load images for the picker as blob: URLs (cheap, not base64), build small
     * thumbnails, hash each image, and mark photos already in the log or repeated
     * across the selected reports. Photos whose image can't be read are dropped.
     */
    const prepareReportsForBrowser = async (reports: SourceReport[]) => {
        // Hash what is already in the log
        const logPhotos = photosDataRef.current.filter(p => p.imageUrl);
        setStatusMessage('Checking photos already in this log…');
        // One decode per photo gives fingerprints + thumbnail (see analyzeImage)
        const analyse = async (blob: Blob, keepThumb: boolean) => {
            const [sha, a] = await Promise.all([hashBlob(blob), analyzeImage(blob)]);
            if (a && !keepThumb) revokeBlobUrl(a.thumbUrl);
            return { print: { sha, ph: a?.ph, fp: a?.fp, aspect: a?.aspect } as Omit<PhotoFingerprint, 'day'>, thumbUrl: keepThumb ? a?.thumbUrl : undefined };
        };
        const logPrints: PhotoFingerprint[] = [];
        await mapPool(logPhotos, 2, async p => {
            const url = p.imageUrl!;
            let h = logHashCacheRef.current.get(url);
            if (!h) {
                try { h = (await analyse(await urlToBlob(url), false)).print; logHashCacheRef.current.set(url, h); } catch { /* unreadable: skip */ }
                await yieldToUi();
            }
            if (h) logPrints.push({ ...h, day: dayKeyFromTs(parseLooseDate(p.date)) });
        });

        const all = reports.flatMap(r => r.photos);
        let failed = 0;
        const prepared = await mapPool(all, 2, async (p): Promise<BrowserPhoto | null> => {
            try {
                let src: string | null | undefined = p.imageUrl;
                if (!src && p.imageId) src = await retrieveImage(p.imageId);
                if (!src) { failed++; return null; }
                const blob = await urlToBlob(src);
                const imageUrl = src.startsWith('blob:') ? src : URL.createObjectURL(blob);
                const { print, thumbUrl } = await analyse(blob, true);
                await yieldToUi();
                return { ...p, imageUrl, hash: print.sha, phash: print.ph, fp: print.fp, aspect: print.aspect, thumbUrl };
            } catch (e) {
                console.warn('Could not load photo for import', e);
                failed++;
                return null;
            }
        }, (done, total) => setStatusMessage(`Preparing photos… ${done} of ${total}`));

        const byKey = new Map(prepared.filter((p): p is BrowserPhoto => !!p).map(p => [p.key, p]));
        const seen: PhotoFingerprint[] = [];
        const out = reports.map(r => ({
            ...r,
            photos: r.photos.flatMap(orig => {
                const p = byKey.get(orig.key);
                if (!p) return [];
                const me: PhotoFingerprint = { sha: p.hash, ph: p.phash, fp: p.fp, aspect: p.aspect, day: p.dayKey };
                if (logPrints.some(o => isSamePhoto(me, o))) p.duplicateOf = 'log';
                else if (seen.some(o => isSamePhoto(me, o))) p.duplicateOf = 'import';
                seen.push(me);
                return [p];
            }),
        }));
        return { reports: out, failed };
    };

    const openBrowserWith = async (reports: SourceReport[]) => {
        if (reports.every(r => r.photos.length === 0)) {
            toast('No photos found in the selected reports.', 'error');
            return;
        }
        const { reports: ready, failed } = await prepareReportsForBrowser(reports);
        if (failed > 0) toast(`${failed} photo${failed === 1 ? '' : 's'} couldn't be loaded and were skipped`, 'info');
        if (ready.every(r => r.photos.length === 0)) { releaseBrowserImages(ready); return; }
        setBrowserReports(ready);
    };

    const handleImportProjects = async (selectedProjects: RecentProject[]) => {
        setIsImportModalOpen(false);
        setShowStatusModal(true);

        try {
            const reports: SourceReport[] = [];
            for (let i = 0; i < selectedProjects.length; i++) {
                const proj = selectedProjects[i];
                setStatusMessage(`Loading reports… ${i + 1} of ${selectedProjects.length}`);
                const projectData = await retrieveProject(proj.timestamp);
                const report = buildSourceReport(projectData, proj.name, reports.length);
                if (report) reports.push(report);
            }
            await openBrowserWith(reports);
        } catch (e) {
            console.error("Import failed", e);
            toast('Failed to import some projects.', 'error');
        } finally {
            setShowStatusModal(false);
        }
    };

    const closeBrowser = () => {
        releaseBrowserImages(browserReports);
        setBrowserReports(null);
    };

    /** Convert picked photos to self-contained data URLs and merge them into the log by date. */
    const handleBrowserImport = async (picked: BrowserPhoto[]) => {
        if (picked.length === 0) { closeBrowser(); return; }
        setStatusMessage('Adding photos…');
        setShowStatusModal(true);
        try {
            let failed = 0;
            const converted = await mapPool(picked, 2, async p => {
                try {
                    const dataUrl = await blobToDataUrl(await urlToBlob(p.imageUrl!));
                    if (p.hash) logHashCacheRef.current.set(dataUrl, { sha: p.hash, ph: p.phash, fp: p.fp, aspect: p.aspect });
                    return { p, dataUrl };
                } catch { failed++; return null; }
            }, (done, total) => setStatusMessage(`Adding photos… ${done} of ${total}`));

            const ok = converted.filter((x): x is { p: BrowserPhoto; dataUrl: string } => !!x);
            setPhotosData(prev => {
                let nextId = prev.length > 0 ? Math.max(...prev.map(item => item.id)) + 1 : 1;
                const incoming: PhotoData[] = ok.map(({ p, dataUrl }) => {
                    const { key, sourceName, dayKey, flags, thumbUrl, hash, phash, fp, aspect, duplicateOf, ...rest } = p;
                    return { ...rest, id: nextId++, imageId: undefined, imageUrl: dataUrl };
                });
                return renumberPhotos(insertByDate(prev, incoming));
            });
            setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
            toast(`Added ${ok.length} photo${ok.length === 1 ? '' : 's'} by date` + (failed ? ` · ${failed} failed` : ''), failed ? 'info' : 'success');
        } finally {
            setShowStatusModal(false);
            closeBrowser();
        }
    };

    const handleSortByDate = () => {
        const before = photosDataRef.current;
        setPhotosData(prev => renumberPhotos(sortPhotosByDate(prev)));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
        toastWithAction('Photos sorted by date', 'Undo', () => {
            setPhotosData(current => {
                // Restore the old order, keeping any edits made since (matched by id)
                const byId = new Map(current.map(p => [p.id, p]));
                const restored = before.map(p => byId.get(p.id)).filter((p): p is PhotoData => !!p);
                const extra = current.filter(p => !before.some(b => b.id === p.id));
                return renumberPhotos([...restored, ...extra]);
            });
        });
    };

    const handleImportFromFiles = async () => {
        // @ts-ignore
        if (window.electronAPI && window.electronAPI.loadMultipleProjects) {
             // @ts-ignore
            const result = await window.electronAPI.loadMultipleProjects();
            if (result.success && result.data) {
                await processImportedFiles(result.data, result.names);
            } else if (result.error) {
                toast(`Couldn't open the selected files: ${result.error}`, 'error');
            }
        } else {
            importFileInputRef.current?.click();
        }
    };

    const handleImportFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = event.target.files;
        if (!files || files.length === 0) return;

        const fileContents: (string | Uint8Array)[] = [];
        const fileNames: string[] = [];
        for (let i = 0; i < files.length; i++) {
            const isPdf = files[i].name.toLowerCase().endsWith('.pdf');
            fileContents.push(isPdf ? new Uint8Array(await files[i].arrayBuffer()) : await files[i].text());
            fileNames.push(files[i].name);
        }

        await processImportedFiles(fileContents, fileNames);
        
        if (event.target) {
            event.target.value = '';
        }
    };

    /**
     * Files can be project files (JSON text) or DFR / SaskPower DFR PDFs, given
     * either as raw bytes (browser file input) or as a data:application/pdf URL (desktop dialog).
     */
    const processImportedFiles = async (fileContents: (string | Uint8Array)[], fileNames?: string[]) => {
        setShowStatusModal(true);
        const problems: string[] = [];
        let skippedPageTotal = 0, skippedPdfCount = 0, skippedSafety = false;

        try {
            const reports: SourceReport[] = [];
            for (let i = 0; i < fileContents.length; i++) {
                const content = fileContents[i];
                const name = fileNames?.[i] || `File ${i + 1}`;
                setStatusMessage(`Reading files… ${i + 1} of ${fileContents.length}`);
                try {
                    const pdfBytes = content instanceof Uint8Array ? content
                        : content.startsWith('data:application/pdf') ? null : undefined;
                    if (pdfBytes !== undefined) {
                        const { loadPdfReport, pdfDataUrlToBytes, isPdfBytes, ScannedPdfError } = await import('./pdfReportImport');
                        const bytes = pdfBytes ?? pdfDataUrlToBytes(content as string);
                        if (!isPdfBytes(bytes)) { problems.push(`${name} isn't a valid PDF`); continue; }
                        setStatusMessage(`Reading PDF ${name}…`);
                        try {
                            const { report, entriesWithoutImage, skippedPages } = await loadPdfReport(bytes, name, reports.length);
                            if (skippedPages.count > 0) {
                                skippedPageTotal += skippedPages.count;
                                skippedPdfCount++;
                                skippedSafety ||= skippedPages.looksLikeSafetyForms;
                            }
                            if (report.photos.length === 0 && report.sections.length === 0) problems.push(`${name}: nothing readable found`);
                            else reports.push(report);
                            if (entriesWithoutImage > 0) problems.push(`${name}: ${entriesWithoutImage} photo entr${entriesWithoutImage === 1 ? 'y' : 'ies'} had no image`);
                        } catch (e) {
                            if (e instanceof ScannedPdfError) problems.push(`${name} is a scanned PDF (no readable text)`);
                            else { console.error('PDF import failed', e); problems.push(`${name} couldn't be read`); }
                        }
                        continue;
                    }
                    const projectData = JSON.parse(content as string);
                    const report = buildSourceReport(projectData, name, reports.length);
                    if (report) reports.push(report);
                    else problems.push(`${name} has no photos`);
                } catch (e) {
                    console.error("Error parsing a file", e);
                    problems.push(`${name} isn't a valid project file`);
                }
            }
            if (skippedPageTotal > 0) {
                const what = skippedSafety ? 'tailgate / safety forms' : 'not part of the reports';
                toast(`Skipped ${skippedPageTotal} attached page${skippedPageTotal === 1 ? '' : 's'} in ${skippedPdfCount} PDF${skippedPdfCount === 1 ? '' : 's'} (${what})`, 'info');
            }
            if (problems.length) toast(problems.slice(0, 5).join(' · ') + (problems.length > 5 ? ` · and ${problems.length - 5} more` : ''), 'info');
            if (reports.length) await openBrowserWith(reports);
        } catch (e) {
            console.error("Import process failed", e);
            toast('An error occurred while importing files.', 'error');
        } finally {
            setShowStatusModal(false);
        }
    };

    const validateForm = (): boolean => {
        const newErrors = new Set<string>();
        (Object.keys(headerData) as Array<keyof HeaderData>).forEach(key => {
            if (!headerData[key]) {
                newErrors.add(key);
            }
        });
        photosData.filter(p => p.imageUrl || p.imageId).forEach(photo => {
            const prefix = `photo-${photo.id}-`;
            if (!photo.date) newErrors.add(`${prefix}date`);
            if (!photo.location) newErrors.add(`${prefix}location`);
            if (!photo.description) newErrors.add(`${prefix}description`);
            if (!photo.imageUrl) newErrors.add(`${prefix}imageUrl`);
            if (!photo.isMap && !photo.direction) newErrors.add(`${prefix}direction`);
        });

        setErrors(newErrors);
        if (newErrors.size > 0) {
            setShowValidationErrorModal(true);
            return false;
        }
        return true;
    };

    const performSave = async (hd = headerData) => {
        if (isSavingRef.current) { saveAgainRef.current = true; return; }
        isSavingRef.current = true;
        const genAtStart = editGenRef.current;
        setIsSyncing(true);
        try {
            const photosForExport = (await embedImagesForFile(photosDataRef.current)).map(({ imageId, ...p }: any) => p);
            const filePayload = JSON.stringify({ headerData: hd, photosData: photosForExport });
            let filePath = savedFilePathRef.current;

            if (!filePath) {
                if (!window.electronAPI?.saveProject) {
                    throw new Error('Save is unavailable — please restart the app.');
                }
                const sanitize = (s: string) => s.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
                const fname = `${sanitize(hd.projectNumber || 'project')}_${sanitize(hd.projectName || 'combinedlog')}.clog`;
                const result = await window.electronAPI.saveProject(filePayload, fname);
                if (!result?.path) {
                    if (result?.error) throw new Error(result.error);
                    return; // user cancelled the Save dialog
                }
                filePath = result.path;
                savedFilePathRef.current = filePath;
            } else {
                // @ts-ignore
                if ((window as any).electronAPI?.writeToFile) {
                    const writeResult = await (window as any).electronAPI.writeToFile(filePayload, filePath);
                    if (writeResult && !writeResult.success) {
                        throw new Error(writeResult.error || 'Could not write to file');
                    }
                } else {
                    // Fallback if handler not yet loaded (restart app to get write-to-file)
                    const fallbackResult = await window.electronAPI?.saveProject?.(filePayload, filePath);
                    if (!fallbackResult?.path) {
                        if (fallbackResult?.error) throw new Error(fallbackResult.error);
                        return; // user cancelled the Save dialog
                    }
                    filePath = fallbackResult.path;
                    savedFilePathRef.current = filePath;
                }
            }

            const persistPath = (ts: number | string | null | undefined, path: string) => {
                if (!ts || !path) return;
                try { const m=JSON.parse(localStorage.getItem('xtec_file_paths')?? '{}'); m[String(ts)]=path; localStorage.setItem('xtec_file_paths',JSON.stringify(m)); } catch {}
            };
            persistPath(projectTimestamp ?? (initialData as any)?.timestamp, filePath!);

            try {
            const stateForRecent = await prepareStateForRecentProjectStorage(hd, photosData);
            const formattedDate = formatDateForRecentProject(hd.date);
            const dateSuffix = formattedDate ? ` - ${formattedDate}` : '';
            const projectName = `${hd.projectName || 'Untitled Combine Logs'}${dateSuffix}`;
            const savedTs = await addRecentProject(stateForRecent, {
                type: 'combinedLog', name: projectName, projectNumber: hd.projectNumber, proponent: hd.proponent, date: hd.date,
            }, projectTimestamp ?? undefined);
            if (savedTs) { setProjectTimestamp(savedTs); persistPath(savedTs, filePath!); }

            } catch (recentsErr) {
                console.warn('Recent projects update failed (file was saved):', recentsErr);
            }

            if (editGenRef.current === genAtStart) setIsDirty(false); else saveAgainRef.current = true;
            pendingSyncRef.current = false;
            syncFailureCountRef.current = 0;
            clearPendingSave(savedFilePathRef.current);
            setServerSyncStatus('synced');
            setFileSynced(true);
            setAutosaveEnabled(true);
            setLastSyncedAt(new Date());
            setJustSaved(true);
            if (justSavedTimeoutRef.current) clearTimeout(justSavedTimeoutRef.current);
            justSavedTimeoutRef.current = setTimeout(() => setJustSaved(false), 2500);
            toast('Saved ✓');
        } catch (e) {
            console.error('Save failed:', e);
            if (e instanceof ImageNotEmbeddableError) toast(e.message, 'error');
            if (savedFilePathRef.current) {
                pendingSyncRef.current = true;
                setServerSyncStatus('pending');
                syncFailureCountRef.current += 1;
                markPendingSave(savedFilePathRef.current);
                const failures = syncFailureCountRef.current;
                if (failures === 3 || (failures > 3 && (failures - 3) % 10 === 0)) {
                    toast('Still unable to save to disk — check the file/drive is accessible. Will keep retrying automatically.', 'error');
                }
            } else {
                toast(`Save failed — ${e instanceof Error ? e.message : 'please try again.'}`, 'error');
            }
        } finally {
            isSavingRef.current = false;
            if (saveAgainRef.current) {
                saveAgainRef.current = false;
                setTimeout(() => performSaveCallbackRef.current(), 0);
            }
            setIsSyncing(false);
        }
    };
    performSaveCallbackRef.current = () => performSave();
    useEffect(() => {
        const id = setInterval(() => {
            if (pendingSyncRef.current && savedFilePathRef.current && !isSavingRef.current) {
                performSaveCallbackRef.current();
            }
        }, 30_000);
        return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleQuickSave = async () => {
        if (isSavingRef.current) { saveAgainRef.current = true; toast('Saving… your latest changes will be saved right after.', 'info'); return; }
        if (!headerData.projectName.trim() && !headerData.projectNumber?.trim() && !savedFilePathRef.current) {
            setFirstSaveHeader({ proponent: headerData.proponent, projectName: headerData.projectName, location: headerData.location, date: headerData.date, projectNumber: headerData.projectNumber });
            setShowFirstSaveModal(true);
            return;
        }
        await performSave();
    };

    const handleConfirmFirstSave = async () => {
        setShowFirstSaveModal(false);
        setHeaderData(h => ({ ...h, ...firstSaveHeader }));
        await performSave({ ...headerData, ...firstSaveHeader } as any);
    };

    const handleNewDay = () => {
        const todayStr = new Date().toLocaleDateString('en-CA', { year:'numeric', month:'long', day:'numeric' });
        setHeaderData(h => ({ ...h, date: todayStr }));
        savedFilePathRef.current = null;
        setProjectTimestamp(null);
        setIsDirty(true);
        setFileSynced(null);
        setAutosaveEnabled(false);
        toast(`New draft for ${todayStr} — click Save to save it`);
    };
    const handleSaveCopy = async () => {
        if (isSavingRef.current) return;
        isSavingRef.current = true;
        try {
            const photosForExport = (await embedImagesForFile(photosData)).map(({ imageId, ...p }: any) => p);
            const stateForCopy = { ...headerData, photosData: photosForExport };
            const sanitize = (s: string) => s.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
            const fName = `${sanitize(headerData.projectName || 'project')}_copy.clog`;
            // @ts-ignore
            await window.electronAPI?.saveProject?.(JSON.stringify(stateForCopy), fName);
            toast('Copy saved ✓');
        } catch (e) { console.error('Save copy failed:', e); } finally { isSavingRef.current = false; }
    };
    quickSaveRef.current = handleQuickSave;

    useEffect(() => {
        if (!initialData?.autoPdfExport) return;
        const t = setTimeout(() => handleSavePdf(), 400);
        return () => clearTimeout(t);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!(initialData as any)?.newDay) return;
        const todayStr = new Date().toLocaleDateString('en-CA', { year:'numeric', month:'long', day:'numeric' });
        setHeaderData(h => ({ ...h, date: todayStr }));
        savedFilePathRef.current = null;
        setProjectTimestamp(null);
        setFileSynced(null);
        setAutosaveEnabled(false);
        setIsDirty(true);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const handleSaveProject = async () => {
        if (isSavingRef.current) return;
        isSavingRef.current = true;
        try {
            const photosForExport = (await embedImagesForFile(photosData)).map(({ imageId, ...photo }) => photo);
            const stateForFileExport = { headerData, photosData: photosForExport };
            const sanitize = (name: string) => name.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
            const filename = `${sanitize(headerData.projectNumber) || 'project'}_${sanitize(headerData.projectName) || 'combinedlog'}.clog`;
            if (window.electronAPI) {
                const oldPath = savedFilePathRef.current;
                const result = await window.electronAPI.saveProject(JSON.stringify(stateForFileExport), oldPath || filename);
                if (result?.path) {
                    clearPendingSave(oldPath);
                    savedFilePathRef.current = result.path;
                    setProjectTimestamp(null); // detach from old entry — next save creates a new one
                    setIsDirty(false);
                    pendingSyncRef.current = false;
                    syncFailureCountRef.current = 0;
                    setServerSyncStatus('synced');
                    setFileSynced(true);
                    setAutosaveEnabled(true);
                    setLastSyncedAt(new Date());
                    setJustSaved(true);
                    if (justSavedTimeoutRef.current) clearTimeout(justSavedTimeoutRef.current);
                    justSavedTimeoutRef.current = setTimeout(() => setJustSaved(false), 2500);
                    toast('Saved ✓');
                } else if (result?.error) {
                    toast(`Save failed — ${result.error}`, 'error');
                }
            } else {
                const blob = new Blob([JSON.stringify(stateForFileExport)], { type: 'application/json;charset=utf-8;' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.setAttribute('download', filename);
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(link.href);
            }
        } catch (e) {
            console.error('Save As failed:', e);
            toast(`Save failed — ${e instanceof Error ? e.message : 'please try again.'}`, 'error');
        } finally {
            isSavingRef.current = false;
        }
    };

    const addSafeLogo = async (docInstance: any, x: number, y: number, w: number, h: number) => {
        const logoUrl = await getAssetUrl("xterra-logo.jpg");
        try {
            const response = await fetch(logoUrl);
            if (!response.ok) throw new Error('Logo fetch failed');
            const blob = await response.blob();
            const reader = new FileReader();
            return new Promise<void>((resolve) => {
                reader.onloadend = () => {
                    const base64data = reader.result as string;
                    docInstance.addImage(base64data, 'JPEG', x, y, w, h);
                    resolve();
                };
                reader.readAsDataURL(blob);
            });
        } catch (e) {
            console.error("Could not load logo:", e);
            docInstance.setFontSize(10);
            docInstance.setTextColor(0,0,0);
            docInstance.text("X-TERRA", x, y + 5);
        }
    };

    const handleSavePdf = async () => {
        if (!validateForm()) return;
        const stateForRecentProjects = await prepareStateForRecentProjectStorage(headerData, photosData);
        const formattedDate = formatDateForRecentProject(headerData.date);
        const dateSuffix = formattedDate ? ` - ${formattedDate}` : '';
        const projectName = `${headerData.projectName || 'Untitled Combine Logs'}${dateSuffix}`;

        await addRecentProject(stateForRecentProjects, {
            type: 'combinedLog',
            name: projectName,
            projectNumber: headerData.projectNumber,
            proponent: headerData.proponent,
            date: headerData.date,
        });

        // 🟢 EXACT PARITY WITH PHOTOLOG PDF GENERATION LOGIC
        perfMark('pdf-gen-start');
        const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'letter' });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        
        const borderMargin = 12.7;
        const contentPadding = 4;
        const contentMargin = borderMargin + contentPadding;
        const contentWidth = pageWidth - contentMargin * 2;
        
        const maxYPos = pageHeight - contentMargin;
        let pageNum = 1;

        const drawPageBorder = (docInstance: any) => {
            docInstance.setDrawColor(0, 125, 140); // Teal
            docInstance.setLineWidth(0.5);
            const startX = borderMargin;
            const endX = pageWidth - borderMargin;
            const bottomY = pageHeight - borderMargin;
            const BOTTOM_LINE_NUDGE_UP = 3; 

            docInstance.line(startX, bottomY - BOTTOM_LINE_NUDGE_UP, endX, bottomY - BOTTOM_LINE_NUDGE_UP);
        };

        const drawProjectInfoBlock = (docInstance: any, startY: number, options: { drawTopLine?: boolean, drawBottomLine?: boolean } = {}) => {
            const { drawTopLine = true, drawBottomLine = true } = options;
            const blockPaddingTop = 4;
            const blockPaddingBottom = 0; 
            let yPos = startY + blockPaddingTop;

            const drawField = (label: string, value: string, x: number, y: number, maxWidth: number): number => {
                const labelText = (label || '').toUpperCase() + ':';
                docInstance.setFontSize(12);
                docInstance.setFont('times', 'bold');
                const labelWidth = docInstance.getTextWidth(labelText);
                docInstance.text(labelText, x, y);
                docInstance.setFontSize(11);
                docInstance.setFont('times', 'normal');
                const valueMaxWidth = maxWidth - labelWidth - 2;
                const valueLines = docInstance.splitTextToSize(value || ' ', valueMaxWidth);
                docInstance.text(valueLines, x + labelWidth + 2, y);
                return docInstance.getTextDimensions(valueLines).h;
            };

            const col1Fields = [
                {label: 'Proponent', value: headerData.proponent},
                {label: 'Location', value: headerData.location},
            ];
            const col2Fields = [
                {label: 'Date', value: headerData.date},
                {label: 'Project', value: headerData.projectNumber},
            ];
            const fullWidthFields = [
                {label: 'Project Name', value: headerData.projectName},
            ];
        
            const col1X = contentMargin;
            const col1MaxWidth = contentWidth * 0.55;
            const col2X = contentMargin + contentWidth * 0.60;
            const col2MaxWidth = contentWidth * 0.40;
            
            let yPos1 = yPos;
            let yPos2 = yPos;
        
            col1Fields.forEach(field => {
                const height = drawField(field.label, field.value, col1X, yPos1, col1MaxWidth);
                yPos1 += height + 1.5;
            });
            col2Fields.forEach(field => {
                const height = drawField(field.label, field.value, col2X, yPos2, col2MaxWidth);
                yPos2 += height + 1.5;
            });
            yPos = Math.max(yPos1, yPos2);
            fullWidthFields.forEach(field => {
                const height = drawField(field.label, field.value, contentMargin, yPos, contentWidth);
                yPos += height + 1.5;
            });

            const fieldsEndY = yPos;
            const blockBottomY = fieldsEndY - 1.5 + blockPaddingBottom;
            
            docInstance.setDrawColor(0, 125, 140); 
            docInstance.setLineWidth(0.5);
            if (drawTopLine) docInstance.line(borderMargin, startY, pageWidth - borderMargin, startY);
            if (drawBottomLine) docInstance.line(borderMargin, blockBottomY, pageWidth - borderMargin, blockBottomY);

            return blockBottomY;
        };
        
        const drawPhotoPageHeader = async (docInstance: any) => {
            const headerContentStartY = contentMargin;
            await addSafeLogo(docInstance, contentMargin, headerContentStartY, 40, 10);
            docInstance.setFontSize(18);
            docInstance.setFont('times', 'bold');
            docInstance.setTextColor(0, 125, 140);
            docInstance.text('PHOTOGRAPHIC LOG', pageWidth / 2, headerContentStartY + 7, { align: 'center' });
            docInstance.setTextColor(0, 0, 0);
            let yPos = headerContentStartY + 15;
            docInstance.setDrawColor(0, 125, 140);
            docInstance.setLineWidth(0.5);
            const TOP_LINE_NUDGE_UP = 1; 
            docInstance.line(borderMargin, yPos - TOP_LINE_NUDGE_UP, pageWidth - borderMargin, yPos - TOP_LINE_NUDGE_UP);
            const yAfterBlock = drawProjectInfoBlock(docInstance, yPos, { drawTopLine: false });
            return yAfterBlock + 1;
        };

        const PHOTO_WIDTH_RATIO = 0.72; 
        const PHOTO_ASPECT_RATIO = 3 / 4; 
        const PHOTO_X_NUDGE = -5;

        const calculatePhotoEntryHeight = (docInstance: any, photo: PhotoData): number => {
            const gap = 5;
            const availableWidth = contentWidth - gap;
            const textBlockWidth = availableWidth * 0.33;
            const imageBlockWidth = availableWidth * PHOTO_WIDTH_RATIO;
            const imageBlockHeight = imageBlockWidth * PHOTO_ASPECT_RATIO;
            
            docInstance.setFontSize(12);
            let textHeight = 0;
            const measureField = (label: string, value: string) => {
                const labelText = `${label}:`;
                docInstance.setFont('times', 'bold');
                const labelWidth = docInstance.getTextWidth(labelText);
                docInstance.setFont('times', 'normal');
                const valueMaxWidth = textBlockWidth - labelWidth - 2;
                const valueLines = docInstance.splitTextToSize(value || ' ', valueMaxWidth);
                return docInstance.getTextDimensions(valueLines).h + 1.5;
            };

            textHeight += measureField(photo.isMap ? "Map" : "Photo", photo.photoNumber);
            if (!photo.isMap) textHeight += measureField("Direction", photo.direction || 'N/A');
            textHeight += measureField("Date", photo.date);
            textHeight += measureField("Location", photo.location);
            textHeight += 5;
            const descLines = docInstance.splitTextToSize(photo.description || ' ', textBlockWidth - 10);
            textHeight += docInstance.getTextDimensions(descLines).h;

            return Math.max(textHeight, imageBlockHeight);
        };
        
        const drawPhotoEntryText = (docInstance: any, photo: PhotoData, xStart: number, yStart: number, textBlockWidth: number) => {
            docInstance.setFontSize(12);
            docInstance.setFont('times', 'normal');
            const textMetrics = docInstance.getTextDimensions('Photo');
            const ascent = textMetrics.h * 0.75;
            let textY = yStart + ascent;

            const drawTextField = (label: string, value: string) => {
                docInstance.setFont('times', 'bold');
                const labelText = `${label}:`;
                docInstance.text(labelText, xStart, textY);
                docInstance.setFont('times', 'normal');
                const labelWidth = docInstance.getTextWidth(labelText);
                const valueMaxWidth = textBlockWidth - labelWidth - 2;
                const valueLines = docInstance.splitTextToSize(value || ' ', valueMaxWidth);
                docInstance.text(valueLines, xStart + labelWidth + 2, textY);
                textY += docInstance.getTextDimensions(valueLines).h + 1.5;
            };

            drawTextField(photo.isMap ? "Map" : "Photo", photo.photoNumber);
            if (!photo.isMap) drawTextField("Direction", photo.direction || 'N/A');
            drawTextField("Date", photo.date);
            drawTextField("Location", photo.location);
            docInstance.setFont('times', 'bold');
            docInstance.text(`Description:`, xStart, textY);
            textY += 5;
            docInstance.setFont('times', 'normal');
            const descLines = docInstance.splitTextToSize(photo.description || ' ', textBlockWidth - 10);
            docInstance.text(descLines, xStart, textY);
        };
        
        const drawPhotoEntry = (docInstance: any, photo: PhotoData, yStart: number) => {
            const gap = 5;
            const availableWidth = contentWidth - gap;
            const textBlockWidth = availableWidth * 0.33;
            const imageBlockWidth = availableWidth * PHOTO_WIDTH_RATIO;
            const imageBlockHeight = imageBlockWidth * PHOTO_ASPECT_RATIO;
            const imageX = contentMargin + textBlockWidth + gap + PHOTO_X_NUDGE;

            drawPhotoEntryText(docInstance, photo, contentMargin, yStart, textBlockWidth);

            if (photo.imageUrl) {
                docInstance.addImage(photo.imageUrl, 'JPEG', imageX, yStart, imageBlockWidth, imageBlockHeight);
            }
        };

        const sitePhotos = photosData.filter(p => p.imageUrl);
        if (sitePhotos.length > 0) {
            const entryHeights = sitePhotos.map(p => calculatePhotoEntryHeight(doc, p));
            const dummyDoc = new jsPDF({ format: 'letter', unit: 'mm' });
            const yAfterHeader = await drawPhotoPageHeader(dummyDoc);
            const pageContentHeight = maxYPos - yAfterHeader;
            
            const pages: number[][] = [];
            let currentPageGroup: number[] = [];
            let currentHeight = 0;

            sitePhotos.forEach((_, i) => {
                const photoHeight = entryHeights[i];
                if (currentPageGroup.length === 0) {
                    currentPageGroup.push(i);
                    currentHeight = photoHeight;
                } else if (currentPageGroup.length === 1) {
                    if (currentHeight + photoHeight + 10 <= pageContentHeight) { 
                        currentPageGroup.push(i);
                    } else {
                        pages.push(currentPageGroup);
                        currentPageGroup = [i];
                        currentHeight = photoHeight;
                    }
                }
                
                if (currentPageGroup.length === 2) {
                    pages.push(currentPageGroup);
                    currentPageGroup = [];
                    currentHeight = 0;
                }
            });

            if (currentPageGroup.length > 0) pages.push(currentPageGroup);

            for (let i = 0; i < pages.length; i++) {
                const group = pages[i];
                if (i > 0) {
                    doc.addPage();
                    pageNum++;
                }
                
                let yPos = await drawPhotoPageHeader(doc);
                const photosOnPage = group.map(i => sitePhotos[i]);
                const heightsOnPage = group.map(i => entryHeights[i]);
                const availableHeight = maxYPos - yPos;

                if (photosOnPage.length === 1) {
                    drawPhotoEntry(doc, photosOnPage[0], yPos);
                } else {
                    const totalContentHeight = heightsOnPage.reduce((sum, h) => sum + h, 0);
                    const tightGap = 4; 
                    const totalRemainingSpace = availableHeight - totalContentHeight - (tightGap * 2);
                    const largeGap = totalRemainingSpace > 0 ? totalRemainingSpace / 2 : 2;

                    yPos += tightGap;
                    drawPhotoEntry(doc, photosOnPage[0], yPos);
                    yPos += heightsOnPage[0];

                    yPos += largeGap;
                    doc.setDrawColor(0, 125, 140);
                    doc.setLineWidth(0.5);
                    const TEAL_LINE_NUDGE_UP = 1; 
                    doc.line(borderMargin, yPos - TEAL_LINE_NUDGE_UP, pageWidth - borderMargin, yPos - TEAL_LINE_NUDGE_UP);

                    yPos += tightGap;
                    drawPhotoEntry(doc, photosOnPage[1], yPos);
                }
                drawPageBorder(doc);
            }
        } else {
             await drawPhotoPageHeader(doc);
             drawPageBorder(doc);
        }  

        const sanitize = (name: string) => name.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
        const formattedFilenameDate = formatDateForFilename(headerData.date);
        const sanitizedProjectName = sanitize(headerData.projectName);
        const filename = `${sanitizedProjectName || 'project'}_${formattedFilenameDate}.pdf`;
        
        const totalPages = (doc.internal as any).getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            doc.setFontSize(10);
            doc.setFont('times', 'normal');
            doc.setTextColor(0, 0, 0);
            const footerTextY = pageHeight - borderMargin + 4;
            doc.text(`Page ${i} of ${totalPages}`, pageWidth - borderMargin, footerTextY, { align: 'right' });
        }
        
        perfMark('pdf-gen-end');
        perfMeasure('PDF generation (CombinedLog)', 'pdf-gen-start', 'pdf-gen-end');
        const pdfBlob = doc.output('blob');
        if (initialData?.autoPdfExport) {
            const ab = await pdfBlob.arrayBuffer();
            // @ts-ignore
            if (window.electronAPI?.savePdf) { // @ts-ignore
                await window.electronAPI.savePdf(ab, filename);
            }
            (onBackDirect ?? onBack)();
            return;
        }
        setPdfPreview({ blob: pdfBlob, filename });
    };

    const handleDownloadPhotos = useCallback(async () => {
        if (isDownloadingRef.current) return;
        isDownloadingRef.current = true;
    
        try {
            setStatusMessage('Checking for photos...');
            setShowStatusModal(true);
            await new Promise(resolve => setTimeout(resolve, 100));
    
            const photosWithImages = photosData.filter(p => p.imageUrl);
    
            if (photosWithImages.length === 0) {
                setStatusMessage('No photos found to download.');
                await new Promise(resolve => setTimeout(resolve, 2000));
                setShowStatusModal(false);
                return;
            }
    
            setStatusMessage(`Preparing ${photosWithImages.length} photos...`);
            await new Promise(resolve => setTimeout(resolve, 100));
    
            const zip = new JSZip();
            let metadata = '';
            const sanitizeFilename = (name: string) => name.replace(/[^a-z0-9_.\-]/gi, '_');
    
            for (const photo of photosWithImages) {
                const photoNumberSanitized = sanitizeFilename(photo.photoNumber);
                const filename = `${photoNumberSanitized}.jpg`;
    
                metadata += `---
File: ${filename}
Photo Number: ${photo.photoNumber}
Date: ${photo.date || 'N/A'}
Location: ${photo.location || 'N/A'}
Direction: ${photo.direction || 'N/A'}
Description: ${photo.description || 'N/A'}
---\n\n`;
    
                const response = await fetch(photo.imageUrl!);
                const blob = await response.blob();
                zip.file(filename, blob);
            }
    
            zip.file('metadata.txt', metadata);
            
            setStatusMessage('Creating zip file...');
            await new Promise(resolve => setTimeout(resolve, 100));
            
            const sanitize = (name: string) => name.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
            const zipFilename = `${sanitize(headerData.projectNumber) || 'project'}_${sanitize(headerData.projectName) || 'combinedlog'}_Photos.zip`;
            
            // @ts-ignore
            if (window.electronAPI?.saveZipFile) {
                const buffer = await zip.generateAsync({ type: 'arraybuffer' });
                // @ts-ignore
                await window.electronAPI.saveZipFile(buffer, zipFilename);
            } else {
                const zipBlob = await zip.generateAsync({ type: 'blob' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(zipBlob);
                link.setAttribute('download', zipFilename);
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(link.href);
            }
    
        } finally {
            setShowStatusModal(false);
            isDownloadingRef.current = false;
        }
    }, [photosData, headerData]);

    const downloadHandlerRef = useRef(handleDownloadPhotos);
    useEffect(() => {
        downloadHandlerRef.current = handleDownloadPhotos;
    }, [handleDownloadPhotos]);

    const stableListener = useCallback(() => {
        if (downloadHandlerRef.current) {
            downloadHandlerRef.current();
        }
    }, []);

    useEffect(() => {
        // @ts-ignore
        const api = window.electronAPI;
        if (api && api.onDownloadPhotos && api.removeAllDownloadPhotosListeners) {
            api.removeAllDownloadPhotosListeners();
            api.onDownloadPhotos(stableListener);
        }
        return () => {
            if (api && api.removeDownloadPhotosListener) {
                api.removeDownloadPhotosListener(stableListener);
            }
        };
    }, [stableListener]);

    // Keyboard shortcut listeners
    useEffect(() => {
        // @ts-ignore
        const api = window.electronAPI;
        if (api?.onQuickSaveShortcut) {
            api.removeQuickSaveShortcutListener?.();
            api.onQuickSaveShortcut(() => { quickSaveRef.current?.(); });
        }
        if (api?.onSaveProjectShortcut) {
            api.removeSaveProjectShortcutListener?.();
            api.onSaveProjectShortcut(() => {
                handleSaveProject();
            });
        }
        if (api?.onExportPdfShortcut) {
            api.removeExportPdfShortcutListener?.();
            api.onExportPdfShortcut(() => {
                handleSavePdf();
            });
        }
        return () => {
            api?.removeQuickSaveShortcutListener?.();
            api?.removeSaveProjectShortcutListener?.();
            api?.removeExportPdfShortcutListener?.();
        };
    }, [headerData, photosData]);

    // Project packaging — respond to Package Project… menu action
    useEffect(() => {
        const handlePackageRequest = () => {
            const photos = photosData
                .filter(p => p.imageUrl)
                .map((p, i) => ({
                    imageUrl: p.imageUrl!,
                    filename: `photo_${String(p.photoNumber ?? i + 1).padStart(3, '0')}.jpg`,
                    description: p.description ?? '',
                }));
            // Keep imageUrl so PackageProjectModal can map it to assetPath; strip only imageId
            const exportPhotos = photosData.map(({ imageId, ...rest }) => rest);
            window.dispatchEvent(new CustomEvent('xtec-project-data-response', {
                detail: {
                    projectData: { headerData, photosData: exportPhotos },
                    projectType: 'clog',
                    projectName: headerData.projectName || 'Untitled Combined Log',
                    photos,
                },
            }));
        };
        window.addEventListener('xtec-request-project-data', handlePackageRequest);
        return () => window.removeEventListener('xtec-request-project-data', handlePackageRequest);
    }, [headerData, photosData]);

    useEffect(() => {
        const name = headerData.projectName || '';
        const num = headerData.projectNumber || '';
        const prefix = [num, name].filter(Boolean).join(' – ');
        document.title = prefix ? `${prefix} | X-TEC` : 'X-TEC Digital Reporting';
        return () => { document.title = 'X-TEC Digital Reporting'; };
    }, [headerData.projectName, headerData.projectNumber]);

    // Autosave at configured interval when dirty
    useEffect(() => {
        const interval = setInterval(() => {
            if (isDirtyRef.current && autosaveEnabledRef.current) {
                quickSaveRef.current?.();
            }
        }, autosaveIntervalMs);
        return () => clearInterval(interval);
    }, [autosaveIntervalMs]);

    useEffect(() => () => { if (justSavedTimeoutRef.current) clearTimeout(justSavedTimeoutRef.current); }, []);

    useEffect(() => {
        if (!showMoreMenu) return;
        const handler = (e: MouseEvent) => {
            if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
                setShowMoreMenu(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [showMoreMenu]);

    useEffect(() => {
        if (!showImportMenu) return;
        const handler = (e: MouseEvent) => {
            if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
                setShowImportMenu(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [showImportMenu]);

    useEffect(() => {
        return () => {
            photosDataRef.current.forEach(p => { if (p.imageUrl) revokeImageUrl(p.imageUrl); });
        };
    }, []);

    const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;

        const fileContent = await file.text();
        await parseAndLoadProject(fileContent);
       
        if (event.target) {
            event.target.value = '';
        }
    };

    const handleOpenProject = async () => {
        // @ts-ignore
        if (window.electronAPI) {
            // @ts-ignore
            const fileContent = await window.electronAPI.loadProject('clog');
            if (fileContent) {
                await parseAndLoadProject(fileContent);
            }
        } else {
            fileInputRef.current?.click();
        }
    };

    const getHeaderErrors = (): Set<keyof HeaderData> => {
        const headerErrors = new Set<keyof HeaderData>();
        errors.forEach(errorKey => {
            if (!errorKey.startsWith('photo-') && Object.keys(headerData).includes(errorKey)) {
                headerErrors.add(errorKey as keyof HeaderData);
            }
        });
        return headerErrors;
    };
    
    const getPhotoErrors = (id: number): Set<keyof PhotoData> => {
        const photoErrors = new Set<keyof PhotoData>();
        errors.forEach(errorKey => {
            const prefix = `photo-${id}-`;
            if (errorKey.startsWith(prefix)) {
                photoErrors.add(errorKey.substring(prefix.length) as keyof PhotoData);
            }
        });
        return photoErrors;
    };


    return (
        <div
            className="bg-gray-50 dark:bg-[#161618] min-h-screen transition-colors duration-200 relative"
            onDragOver={handleFileDragOver}
            onDragLeave={handleFileDragLeave}
            onDrop={handleFileDrop}
        >
            {isDroppingFiles && (
                <div className="fixed inset-0 z-[999] bg-black/50 backdrop-blur-sm pointer-events-none flex items-center justify-center">
                    <div className="bg-white dark:bg-gray-900 border-2 border-[#007D8C] ring-8 ring-[#007D8C]/10 rounded-3xl px-16 py-12 flex flex-col items-center gap-5 shadow-2xl">
                        <div className="w-20 h-20 rounded-2xl bg-[#007D8C]/10 flex items-center justify-center">
                            <svg className="w-10 h-10 text-[#007D8C]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" /></svg>
                        </div>
                        <div className="text-center">
                            <p className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">Drop photos here</p>
                            <p className="text-sm text-gray-400 dark:text-gray-500 mt-1">JPEG and PNG supported</p>
                        </div>
                    </div>
                </div>
            )}
            {pdfPreview && (
                <PdfPreviewModal
                    pdfBlob={pdfPreview.blob}
                    filename={pdfPreview.filename}
                    onClose={() => setPdfPreview(null)}
                />
            )}
            {enlargedImageUrl && (
                <ImageModal imageUrl={enlargedImageUrl} onClose={() => setEnlargedImageUrl(null)} />
            )}
            {showStatusModal && <ActionStatusModal message={statusMessage} />}
            <SpecialCharacterPalette />
            
            <ImportProjectsModal
                isOpen={isImportModalOpen}
                onClose={() => setIsImportModalOpen(false)}
                onImport={handleImportProjects}
                currentProjectTimestamp={projectTimestamp}
            />

            {browserReports && (
                <AsBuiltPhotoBrowser
                    reports={browserReports}
                    onClose={closeBrowser}
                    onImport={handleBrowserImport}
                />
            )}

            <div className="sticky top-0 z-40 bg-gray-50/95 dark:bg-[#161618]/95 backdrop-blur-sm py-2.5 border-b border-gray-200/60 dark:border-white/5">
                <div className="max-w-7xl mx-auto px-4 md:px-8 flex flex-wrap justify-between items-center gap-2">
                    <button onClick={handleBack} className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition duration-200">
                        <ArrowLeftIcon /> <span>Home</span>
                    </button>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <div className="flex items-center gap-1.5">
                            <span className="text-xs text-gray-500 dark:text-gray-400">Autosave</span>
                            <button
                                onClick={() => {
                                    if (!autosaveEnabled && projectTimestamp === null) {
                                        setFirstSaveHeader({ proponent: headerData.proponent, projectName: headerData.projectName, location: headerData.location, date: headerData.date, projectNumber: headerData.projectNumber });
                                        setShowFirstSaveModal(true);
                                    } else {
                                        setAutosaveEnabled(v => !v);
                                    }
                                }}
                                className={`relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${autosaveEnabled ? 'bg-[#007D8C]' : 'bg-gray-300 dark:bg-gray-600'}`}
                                title={autosaveEnabled ? 'Autosave on — click to disable' : 'Autosave off — click to enable'}
                            >
                                <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition duration-200 ${autosaveEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                            {isSyncing ? (
                                <span className="flex items-center gap-1 text-[11px] text-gray-400 dark:text-gray-500">
                                    <svg className="w-3 h-3 animate-spin text-[#007D8C]" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                                    <span>Syncing…</span>
                                </span>
                            ) : serverSyncStatus === 'pending' ? (
                                <span className="flex items-center gap-1 text-[11px] text-amber-500 dark:text-amber-400">
                                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/></svg>
                                    <span>Saved locally · syncing</span>
                                    <button
                                        type="button"
                                        onClick={handleSaveProject}
                                        title="Redirect saving to a different file location"
                                        className="underline decoration-dotted hover:text-amber-600 dark:hover:text-amber-300"
                                    >
                                        Save As…
                                    </button>
                                </span>
                            ) : lastSyncedAt ? (
                                <span className="flex items-center gap-1 text-[11px] text-gray-400 dark:text-gray-500">
                                    <svg className="w-3 h-3 text-green-500" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>
                                    <span>Synced {lastSyncedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                                </span>
                            ) : null}
                        </div>
                        <button onClick={handleQuickSave} title={justSaved ? 'Saved' : 'Save (Ctrl+S)'}
                            className={`p-2.5 rounded-lg transition-all duration-200 ${justSaved?'bg-green-600 hover:bg-green-700 text-white':'bg-[#007D8C] hover:bg-[#006b7a] text-white'}`}>
                            {justSaved?<svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>:<SaveIcon className="w-4 h-4" />}
                        </button>
                        {/* Hidden file inputs */}
                        <input type="file" ref={fileInputRef} onChange={handleFileSelected} style={{ display: 'none' }} accept=".clog" />
                        <input type="file" ref={importFileInputRef} onChange={handleImportFileSelected} style={{ display: 'none' }} accept=".plog,.dfr,.spdfr,.clog,.json,.pdf" multiple />

                        {/* Import dropdown */}
                        <div className="relative" ref={importMenuRef}>
                            <button
                                onClick={() => setShowImportMenu(v => !v)}
                                className="border border-[#007D8C] text-[#007D8C] hover:bg-[#007D8C]/10 dark:hover:bg-[#007D8C]/10 font-semibold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition duration-200"
                            >
                                <FolderOpenIcon /> <span>Open / Import</span>
                                <ChevronDownIcon className="h-4 w-4" />
                            </button>
                            {showImportMenu && (
                                <div className="absolute left-0 top-full mt-1 z-50 bg-white dark:bg-[#1c1c1e] border border-gray-200 dark:border-[#007D8C]/20 rounded-xl shadow-lg py-1 min-w-[200px]">
                                    <button
                                        onClick={() => { setShowImportMenu(false); handleOpenProject(); }}
                                        className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2"
                                    >
                                        <FolderOpenIcon className="h-4 w-4 flex-shrink-0" /> Open Existing (.clog)
                                    </button>
                                    <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                    <button
                                        onClick={() => { setShowImportMenu(false); setIsImportModalOpen(true); }}
                                        className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2"
                                    >
                                        <DocumentDuplicateIcon className="h-4 w-4 flex-shrink-0" /> Import from Recent Projects
                                    </button>
                                    <button
                                        onClick={() => { setShowImportMenu(false); handleImportFromFiles(); }}
                                        className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2"
                                    >
                                        <FolderArrowDownIcon className="h-4 w-4 flex-shrink-0" /> Import from Files <span className="text-xs text-gray-400">(incl. DFR PDFs)</span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* File dropdown — Save As */}

                        <div className="relative" ref={moreMenuRef}>
                            <button onClick={() => setShowMoreMenu(v => !v)} title="File options"
                                className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-2 px-3 rounded-lg inline-flex items-center gap-1.5 transition duration-200">
                                <SaveIcon color="currentColor" className="w-4 h-4" /> <span>File</span>
                                <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform duration-200 ${showMoreMenu ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
                            </button>
                            {showMoreMenu && (
                                <div className="absolute right-0 top-full mt-1 z-50 bg-white dark:bg-[#1c1c1e] border border-gray-200 dark:border-[#007D8C]/20 rounded-xl shadow-xl py-1 min-w-[180px] overflow-hidden">
                                    <button onClick={() => { setShowMoreMenu(false); handleQuickSave(); }}
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <SaveIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" />
                                        Save
                                    </button>
                                    <button onClick={() => { setShowMoreMenu(false); handleSaveProject(); }}
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <SaveIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" />
                                        Save As…
                                    </button>
                                    <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                    <button onClick={() => { setShowMoreMenu(false); handleSavePdf(); }}
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <DownloadIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" />
                                        Export PDF
                                    </button>
                                </div>
                            )}
                        </div>

                    </div>
                </div>
            </div>
            <div className="max-w-7xl mx-auto p-4 md:p-8">
                <div className="main-content">
                    <div id="report-fields-section"><Header data={headerData} onDataChange={handleHeaderChange} errors={getHeaderErrors()} /></div>
                    {photosData.length > 0 && (
                        <div className="mt-8 flex flex-wrap items-center gap-2">
                            <div className="inline-flex rounded-lg bg-gray-100 dark:bg-white/5 p-0.5">
                                {(['list', 'gallery'] as const).map(m => (
                                    <button key={m} onClick={() => setViewMode(m)}
                                        className={`px-3 py-1.5 text-sm font-semibold rounded-md transition-colors ${viewMode === m ? 'bg-white dark:bg-[#2a2a2e] text-[#007D8C] shadow-sm' : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'}`}>
                                        {m === 'list' ? 'Edit List' : 'Gallery'}
                                    </button>
                                ))}
                            </div>
                            <button onClick={handleSortByDate} title="Reorder all photos by their date (undated photos go last)"
                                className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-1.5 px-3 rounded-lg text-sm">
                                Sort by date
                            </button>
                            <span className="text-xs text-gray-400 dark:text-gray-500 ml-auto">{photosData.length} photo{photosData.length === 1 ? '' : 's'}</span>
                        </div>
                    )}
                    {viewMode === 'gallery' && photosData.length > 0 && (
                        <div className="mt-4">
                            {(() => {
                                const groups: { key: string; photos: PhotoData[] }[] = [];
                                for (const p of photosData) {
                                    const key = dayKeyFromTs(parseLooseDate(p.date));
                                    const last = groups[groups.length - 1];
                                    if (last && last.key === key) last.photos.push(p);
                                    else groups.push({ key, photos: [p] });
                                }
                                return groups.map((g, gi) => (
                                    <section key={`${g.key}-${gi}`} className="mb-6">
                                        <h3 className="text-sm font-bold text-gray-700 dark:text-gray-200 mb-2">
                                            {formatDayLabel(g.key)} <span className="font-normal text-gray-400">· {g.photos.length}</span>
                                        </h3>
                                        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
                                            {g.photos.map(p => (
                                                <button key={p.id} type="button"
                                                    onClick={() => {
                                                        setViewMode('list');
                                                        requestAnimationFrame(() => document.getElementById(`photo-entry-${p.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
                                                    }}
                                                    title="Open in edit list"
                                                    className="text-left rounded-lg overflow-hidden bg-white dark:bg-[#1c1c1e] border border-gray-200 dark:border-white/10 hover:ring-2 hover:ring-[#007D8C] transition-all">
                                                    <div className="aspect-[4/3] bg-gray-100 dark:bg-black/40">
                                                        {p.imageUrl && <img src={p.imageUrl} alt={p.description} loading="lazy" decoding="async" className={`w-full h-full ${p.isMap ? 'object-contain' : 'object-cover'}`} />}
                                                    </div>
                                                    <div className="px-2 py-1.5 text-[11px] leading-snug">
                                                        <p className="font-semibold text-gray-700 dark:text-gray-200">{p.isMap ? p.photoNumber : `Photo ${p.photoNumber}`}</p>
                                                        <p className="text-gray-500 dark:text-gray-400 line-clamp-2">{p.description}</p>
                                                    </div>
                                                </button>
                                            ))}
                                        </div>
                                    </section>
                                ));
                            })()}
                        </div>
                    )}
                    <div className={viewMode === 'gallery' ? 'hidden' : 'mt-8'}>
                      <DndContext collisionDetection={closestCenter} onDragEnd={handlePhotoDragEnd}>
                        <SortableContext items={photosData.map(p => p.id)} strategy={verticalListSortingStrategy}>
                          {photosData.map((photo, index) => (
                             <div key={photo.id} id={`photo-entry-${photo.id}`}>
                                <PhotoEntry
                                    data={photo}
                                    onDataChange={handlePhotoDataChange}
                                    onImageChange={handleImageChange}
                                    onDropHandled={() => setIsDroppingFiles(false)}
                                    onRemove={removePhoto}
                                    onImageClick={setEnlargedImageUrl}
                                    errors={getPhotoErrors(photo.id)}
                                    showDirectionField={!photo.isMap}
                                    headerDate={headerData.date}
                                    headerLocation={headerData.location}
                                />
                                {index < photosData.length - 1 && (
                                     <div className="relative my-10 flex items-center justify-center">
                                        <div className="absolute inset-0 flex items-center" aria-hidden="true">
                                            <div className="w-full border-t border-gray-200 dark:border-white/10"></div>
                                        </div>
                                        <div className="relative">
                                            <button
                                                onClick={() => addPhoto(index)}
                                                className="bg-white hover:bg-gray-100 dark:bg-gray-800 dark:hover:bg-gray-700 text-[#007D8C] font-bold py-2 px-4 rounded-full border-2 border-[#007D8C] inline-flex items-center gap-2 transition duration-200 shadow-sm"
                                            >
                                                <PlusIcon />
                                                <span>Add Photo Here</span>
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                          ))}
                        </SortableContext>
                      </DndContext>
                    </div>

                    <div className="mt-8 flex flex-col items-center gap-3">
                        <div className="flex items-center gap-3">
                            <button
                                onClick={() => addPhoto()}
                                className="bg-[#007D8C] hover:bg-[#006b7a] text-white font-bold py-3 px-6 rounded-lg shadow-md inline-flex items-center gap-2 transition duration-200 text-lg"
                            >
                                <PlusIcon />
                                <span>Add Photo</span>
                            </button>
                            <button
                                onClick={() => batchInputRef.current?.click()}
                                disabled={!!batchProgress}
                                className="bg-white hover:bg-gray-100 dark:bg-gray-800 dark:hover:bg-gray-700 text-[#007D8C] font-bold py-3 px-6 rounded-lg shadow-md border-2 border-[#007D8C] inline-flex items-center gap-2 transition duration-200 text-lg disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <FolderArrowDownIcon />
                                <span>Import Photos</span>
                            </button>
                            <input
                                type="file"
                                ref={batchInputRef}
                                multiple
                                accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                                style={{ display: 'none' }}
                                onChange={e => { if (e.target.files?.length) { handleBatchImport(e.target.files); e.target.value = ''; } }}
                            />
                        </div>
                        {batchProgress && (
                            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                                <svg className="animate-spin h-4 w-4 text-[#007D8C]" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/></svg>
                                <span>Processing {batchProgress.current} of {batchProgress.total}…</span>
                            </div>
                        )}
                    </div>
                </div>
                {photosData.length > 0 && <div className="border-t border-gray-200 dark:border-white/10 my-8" />}
                <footer className="text-center text-gray-500 dark:text-gray-400 text-sm py-4">
                    X-TES Digital Reporting v1.1.6
                </footer>
            </div>
            {showUnsupportedFileModal && (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 transition-opacity duration-300">
                    <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl text-center relative max-w-md">
                        <button
                            onClick={() => setShowUnsupportedFileModal(false)}
                            className="absolute top-2 right-2 p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                            aria-label="Close"
                        >
                            <CloseIcon className="h-6 w-6" />
                        </button>
                        <SafeImage
                            fileName="loading-error.gif"
                            alt="Unsupported file type animation"
                            className="mx-auto mb-4 w-40 h-40"
                        />
                        <h3 className="text-2xl font-bold mb-2 text-gray-800 dark:text-white">Unsupported File Type</h3>
                        <p className="text-gray-600 dark:text-gray-300">
                            Please upload a supported image file.
                        </p>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-3">
                            Supported formats: <strong>JPG, PNG</strong>
                        </p>
                    </div>
                </div>
            )}
            {showValidationErrorModal && (() => {
                const reportLabels: Record<string, string> = {
                    proponent: 'Proponent', projectName: 'Project Name', location: 'Location',
                    date: 'Date', projectNumber: 'Project Number',
                };
                const photoFieldLabels: Record<string, string> = {
                    date: 'Date', location: 'Location', description: 'Description',
                    imageUrl: 'Image', direction: 'Direction',
                };
                const missingReport = Array.from(errors).filter(k => !k.startsWith('photo-')).map(k => reportLabels[k] || k);
                const photoErrors: Record<string, string[]> = {};
                Array.from(errors).filter(k => k.startsWith('photo-')).forEach(k => {
                    const match = k.match(/^photo-(\d+)-(.+)$/);
                    if (match) {
                        const photo = photosData.find(p => p.id === Number(match[1]));
                        const label = photo ? `Photo ${photo.photoNumber}` : 'Photo';
                        if (!photoErrors[label]) photoErrors[label] = [];
                        photoErrors[label].push(photoFieldLabels[match[2]] || match[2]);
                    }
                });
                const badgeClass = "inline-flex items-center gap-1.5 px-3 py-1 bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 rounded-full text-xs font-medium border border-red-200 dark:border-red-800";
                return (
                    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50">
                        <div role="alert" className="xtec-report-card rounded-xl shadow-2xl relative max-w-md w-full mx-4 overflow-hidden">
                            <div className="flex items-center gap-4 p-5 border-b border-gray-100 dark:border-white/5">
                                <SafeImage fileName="loading-error.gif" alt="Missing info" className="w-14 h-14 flex-shrink-0 rounded-lg" />
                                <div className="flex-1 min-w-0">
                                    <h3 className="text-lg font-bold text-gray-800 dark:text-white">Missing Information</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400">Fields highlighted in red need to be filled in.</p>
                                </div>
                                <button onClick={() => setShowValidationErrorModal(false)} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 flex-shrink-0">
                                    <CloseIcon className="h-5 w-5" />
                                </button>
                            </div>
                            <div className="p-5 space-y-4 max-h-72 overflow-y-auto">
                                {missingReport.length > 0 && (
                                    <div>
                                        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-2">Report</p>
                                        <div className="flex flex-wrap gap-2">
                                            {missingReport.map(label => (
                                                <span key={label} className={badgeClass}>
                                                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" />
                                                    {label}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {Object.entries(photoErrors).map(([photoLabel, fields]) => (
                                    <div key={photoLabel}>
                                        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500 mb-2">{photoLabel}</p>
                                        <div className="flex flex-wrap gap-2">
                                            {fields.map(f => (
                                                <span key={f} className={badgeClass}>
                                                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 flex-shrink-0" />
                                                    {f}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <div className="px-5 pb-5 pt-1">
                                <button onClick={() => setShowValidationErrorModal(false)} className="w-full bg-[#007D8C] hover:bg-[#006270] text-white font-semibold py-2.5 px-4 rounded-lg transition-colors text-sm">
                                    OK
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}
             {showNoInternetModal && (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50">
                    <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl text-center relative max-w-md">
                        <button
                            onClick={() => setShowNoInternetModal(false)}
                            className="absolute top-2 right-2 p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                            aria-label="Close"
                        >
                            <CloseIcon className="h-6 w-6" />
                        </button>
                        <h3 className="text-2xl font-bold mb-2 text-gray-800 dark:text-white">No Internet Connection</h3>
                        <p className="text-gray-600 dark:text-gray-300">
                            An internet connection is required to save the PDF. Please connect to the internet and try again.
                        </p>
                    </div>
                </div>
            )}

            {showFirstSaveModal && (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[200]">
                    <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl relative max-w-lg w-full border border-gray-200 dark:border-[#007D8C]/20">
                        <h3 className="text-lg font-bold mb-1 text-gray-800 dark:text-white">Save Project</h3>
                        <p className="text-gray-500 dark:text-gray-400 text-xs mb-4">Confirm project details before saving. Autosave will activate after this.</p>
                        <div className="grid grid-cols-2 gap-3 mb-5">
                            <div>
                                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Proponent</label>
                                <input type="text" value={firstSaveHeader.proponent} onChange={e => setFirstSaveHeader(h => ({...h, proponent: e.target.value}))} className="w-full border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 text-sm text-gray-800 dark:text-white bg-gray-50 dark:bg-transparent focus:outline-none focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C]" />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Project #</label>
                                <input type="text" value={firstSaveHeader.projectNumber} onChange={e => setFirstSaveHeader(h => ({...h, projectNumber: e.target.value}))} className="w-full border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 text-sm text-gray-800 dark:text-white bg-gray-50 dark:bg-transparent focus:outline-none focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C]" />
                            </div>
                            <div className="col-span-2">
                                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Project Name</label>
                                <input type="text" value={firstSaveHeader.projectName} onChange={e => setFirstSaveHeader(h => ({...h, projectName: e.target.value}))} className="w-full border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 text-sm text-gray-800 dark:text-white bg-gray-50 dark:bg-transparent focus:outline-none focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C]" />
                            </div>
                            <div className="col-span-2">
                                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Location</label>
                                <input type="text" value={firstSaveHeader.location} onChange={e => setFirstSaveHeader(h => ({...h, location: e.target.value}))} className="w-full border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 text-sm text-gray-800 dark:text-white bg-gray-50 dark:bg-transparent focus:outline-none focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C]" />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Date</label>
                                <input type="text" placeholder="e.g. October 1, 2025" value={firstSaveHeader.date} onChange={e => setFirstSaveHeader(h => ({...h, date: e.target.value}))} className="w-full border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 text-sm text-gray-800 dark:text-white bg-gray-50 dark:bg-transparent focus:outline-none focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C]" />
                            </div>
                        </div>
                        <div className="flex justify-end gap-3">
                            <button onClick={() => setShowFirstSaveModal(false)} className="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white text-sm font-semibold rounded-lg transition">Cancel</button>
                            <button onClick={handleConfirmFirstSave} disabled={!firstSaveHeader.projectName.trim()} className="px-4 py-2 bg-[#007D8C] hover:bg-[#006b7a] disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition">Save</button>
                        </div>
                    </div>
                </div>
            )}

            {showUnsavedModal && (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[200]">
                    <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl text-center relative max-w-md">
                        <h3 className="text-xl font-bold mb-3 text-gray-800 dark:text-white">Unsaved Changes</h3>
                        <p className="text-gray-600 dark:text-gray-300 mb-6">
                            You have unsaved changes. Are you sure you want to leave? Your changes will be lost.
                        </p>
                        <div className="flex justify-center gap-3">
                            <button
                                onClick={() => {
                                    setShowUnsavedModal(false);
                                    if (pendingCloseRef.current) {
                                        pendingCloseRef.current = false;
                                        // @ts-ignore
                                        window.electronAPI?.cancelClose();
                                    }
                                }}
                                className="px-5 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-white/5 dark:hover:bg-white/10 text-gray-800 dark:text-white font-semibold rounded-lg transition"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={() => {
                                    setShowUnsavedModal(false);
                                    if (pendingCloseRef.current) {
                                        // @ts-ignore
                                        window.electronAPI?.confirmClose();
                                    } else {
                                        (onBackDirect ?? onBack)();
                                    }
                                }}
                                className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition"
                            >
                                Leave Without Saving
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default CombinedLog;
