import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import PdfPreviewModal from './PdfPreviewModal';
import Header from './Header';
import PhotoEntry from './PhotoEntry';
import type { HeaderData, PhotoData, TextComment, TextHighlight } from '../types';
import { PlusIcon, DownloadIcon, SaveIcon, FolderOpenIcon, CloseIcon, ArrowLeftIcon, FolderArrowDownIcon, ChevronDownIcon } from './icons';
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
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import SafeImage, { getAssetUrl } from './SafeImage';
import CommentsRail, { FieldComment, CommentAnchor } from './CommentsRail';
import { CommentAnchorPosition } from './BulletPointEditor';
import { toast } from './Toast';
import { useProjectSave } from './save/useProjectSave';
import UnsavedChangesDialog from './save/UnsavedChangesDialog';
import { perfMark, perfMeasure } from './perf';
import { usePhotoImport } from './photoImport/usePhotoImport';
import { useWorkspaceGuard, confirmReplaceWorkspace, fileNameOf } from './workspaceGuard';
import { rememberFilePath, openProjectFile, moveFilePath } from './projectFilePath';
import { CalendarPlus } from 'lucide-react';
import { sameDay, askDateChange, askNextDay, siblingPath } from './dayGuard';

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

    // If we have an existing timestamp, match by it directly — avoids name-mismatch duplicates
    const filteredProjects = existingTimestamp
        ? recentProjects.filter(p => p.timestamp !== existingTimestamp)
        : (() => {
            const identifier = `${projectInfo.type}-${projectInfo.name}-${projectInfo.projectNumber}`;
            const old = recentProjects.find(p => `${p.type}-${p.name}-${p.projectNumber}` === identifier);
            if (old) {
                moveFilePath(old.timestamp, timestamp); // keep the link to its saved file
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

// --- End Utility ---

// Helper function to get image dimensions asynchronously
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
        return dateString; // Fallback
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

interface PhotoLogProps {
  onBack: () => void;
  onBackDirect?: () => void;
  initialData?: any;
}

const PhotoLog: React.FC<PhotoLogProps> = ({ onBack, onBackDirect, initialData }) => {
    const [headerData, setHeaderData] = useState<HeaderData>({
        proponent: '',
        projectName: '',
        location: '',
        date: '',
        projectNumber: '',
    });

    const [photosData, setPhotosData] = useState<PhotoData[]>([]);
    
    const [errors, setErrors] = useState(new Set<string>());
    const [showUnsupportedFileModal, setShowUnsupportedFileModal] = useState<boolean>(false);
    const [showValidationErrorModal, setShowValidationErrorModal] = useState<boolean>(false);
    const [showNoInternetModal, setShowNoInternetModal] = useState<boolean>(false);
    const [enlargedImageUrl, setEnlargedImageUrl] = useState<string | null>(null);
    const [pdfPreview, setPdfPreview] = useState<{ blob: Blob; filename: string } | null>(null);
    const [showStatusModal, setShowStatusModal] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [showUnsavedModal, setShowUnsavedModal] = useState(false);
    const [showFirstSaveModal, setShowFirstSaveModal] = useState(false);
    const [firstSaveHeader, setFirstSaveHeader] = useState({ proponent: '', projectName: '', location: '', date: '', projectNumber: '' });
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const moreMenuRef = useRef<HTMLDivElement>(null);
    const quickSaveRef = useRef<() => Promise<void>>();
    const photosDataRef = useRef(photosData);
    photosDataRef.current = photosData;
    // imageUrl -> IndexedDB id already stored this session, so saves don't re-copy every photo
    const storedImageIdsRef = useRef(new Map<string, string>());
    // Saving: the same flow as every other editor (see save/useProjectSave).
    const sanitizeName = (s: string) => s.replace(/[^a-z0-9_]/gi, '-').toLowerCase();
    const save = useProjectSave<HeaderData>({
        label: 'Photo Log',
        appType: 'photoLog',
        projectKey: hd => hd.projectNumber,
        title: hd => [hd.projectName || 'Untitled Photo Log', hd.date].filter(Boolean).join(' – '),
        initialData,
        initialDate: (initialData as any)?.headerData?.date ?? null,
        getSnapshot: () => headerData,
        getDate: hd => hd.date,
        buildFile: async hd => {
            const photosForExport = (await embedImagesForFile(photosDataRef.current)).map(({ imageId, ...p }: any) => p);
            return JSON.stringify({ headerData: hd, photosData: photosForExport });
        },
        fileName: hd => `${sanitizeName(hd.projectName || 'project')}_${formatDateForFilename(hd.date)}.plog`,
        saveAsFileName: hd => `${sanitizeName(hd.projectNumber) || 'project'}_${sanitizeName(hd.projectName) || 'photolog'}.plog`,
        updateRecent: async (hd, _path, ts) => {
            const stateForRecent = await prepareStateForRecentProjectStorage(hd, photosDataRef.current);
            const formattedDate = formatDateForRecentProject(hd.date);
            const projectName = `${hd.projectName || 'Untitled Photo Log'}${formattedDate ? ` - ${formattedDate}` : ''}`;
            return addRecentProject(stateForRecent, { type: 'photoLog', name: projectName, projectNumber: hd.projectNumber, proponent: hd.proponent, date: hd.date }, ts);
        },
        watch: [headerData, photosData],
    });
    const {
        isDirty, setIsDirty, isDirtyRef, autosaveEnabled, setAutosaveEnabled, autosaveIntervalMs, setAutosaveIntervalMs,
        fileSynced, setFileSynced, isSyncing, lastSyncedAt, setLastSyncedAt, justSaved, serverSyncStatus, setServerSyncStatus,
        savedFilePathRef, projectTimestampRef, fileDateRef, detachedRef, isSavingRef, pendingSyncRef,
    } = save;
    useWorkspaceGuard(headerData.projectName || '', isDirty);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const batchInputRef = useRef<HTMLInputElement>(null);
    const isDownloadingRef = useRef(false);
    const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
    const [isDroppingFiles, setIsDroppingFiles] = useState(false);

    // --- Inline Comments State ---
    const [commentsCollapsed, setCommentsCollapsed] = useState(false);
    const [commentAnchors, setCommentAnchors] = useState<Map<string, CommentAnchor>>(new Map());
    const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null);

    const handleAnchorPositionsChange = useCallback((fieldId: string, anchors: CommentAnchorPosition[]) => {
        setCommentAnchors(prev => {
            // Bail out if nothing actually changed to avoid unnecessary re-renders
            const existing = [...prev.entries()].filter(([k]) => k.startsWith(`${fieldId}:`));
            const unchanged = existing.length === anchors.length &&
                anchors.every(a => {
                    const p = prev.get(`${a.fieldId}:${a.commentId}`);
                    return p && p.top === a.top && p.left === a.left && p.height === a.height;
                });
            if (unchanged) return prev;

            const newMap = new Map(prev);
            for (const key of newMap.keys()) {
                if (key.startsWith(`${fieldId}:`)) newMap.delete(key);
            }
            anchors.forEach(anchor => {
                newMap.set(`${anchor.fieldId}:${anchor.commentId}`, {
                    fieldId: anchor.fieldId,
                    commentId: anchor.commentId,
                    top: anchor.top,
                    left: anchor.left,
                    height: anchor.height,
                });
            });
            return newMap;
        });
    }, []);

    const handlePhotoCommentsChange = useCallback((photoId: number, comments: TextComment[]) => {
        setPhotosData(prev => prev.map(p => p.id === photoId ? { ...p, inlineComments: comments } : p));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    }, []);

    const handlePhotoHighlightsChange = useCallback((photoId: number, highlights: TextHighlight[]) => {
        setPhotosData(prev => prev.map(p => p.id === photoId ? { ...p, highlights } : p));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    }, []);

    const handlePhotoAnchorPositionsChange = useCallback((id: number, anchors: CommentAnchorPosition[]) => {
        handleAnchorPositionsChange(`photo-${id}-description`, anchors);
    }, [handleAnchorPositionsChange]);

    // Parse photo ID from fieldId like "photo-123-description"
    const getPhotoIdFromFieldId = (fieldId: string): number | null => {
        const match = fieldId.match(/^photo-(\d+)-description$/);
        return match ? parseInt(match[1], 10) : null;
    };

    const setPhotoFieldComments = (fieldId: string, updater: (comments: TextComment[]) => TextComment[]) => {
        const photoId = getPhotoIdFromFieldId(fieldId);
        if (photoId === null) return;
        setPhotosData(prev => prev.map(p =>
            p.id === photoId ? { ...p, inlineComments: updater(p.inlineComments || []) } : p
        ));
        setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
    };

    const fieldLabels: Record<string, string> = useMemo(() => {
        const labels: Record<string, string> = {};
        photosData.forEach(p => {
            labels[`photo-${p.id}-description`] = `Photo ${p.photoNumber}`;
        });
        return labels;
    }, [photosData]);

    const allComments: FieldComment[] = useMemo(() => {
        const comments: FieldComment[] = [];
        photosData.forEach(photo => {
            if (photo.inlineComments && Array.isArray(photo.inlineComments) && photo.inlineComments.length > 0) {
                const fid = `photo-${photo.id}-description`;
                photo.inlineComments.forEach(comment => {
                    if (!comment || !comment.id || typeof comment.start !== 'number' || typeof comment.end !== 'number') return;
                    comments.push({ ...comment, fieldId: fid, fieldLabel: fieldLabels[fid] || `Photo ${photo.photoNumber}` });
                });
            }
        });
        return comments;
    }, [photosData, fieldLabels]);

    const hasAnyInlineComments = allComments.length > 0;

    const handleDeleteComment = (fieldId: string, commentId: string) => {
        setPhotoFieldComments(fieldId, comments => comments.filter(c => c.id !== commentId));
    };

    const handleResolveComment = (fieldId: string, commentId: string) => {
        setPhotoFieldComments(fieldId, comments =>
            comments.map(c => c.id === commentId ? { ...c, resolved: !c.resolved } : c)
        );
    };

    const handleUpdateComment = (fieldId: string, commentId: string, newText: string) => {
        setPhotoFieldComments(fieldId, comments =>
            comments.map(c => c.id === commentId ? { ...c, text: newText } : c)
        );
    };

    const handleAddReply = (fieldId: string, commentId: string, replyText: string) => {
        setPhotoFieldComments(fieldId, comments =>
            comments.map(c => {
                if (c.id === commentId) {
                    const newReply = {
                        id: `reply_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`,
                        text: replyText,
                        author: (window as any).electronAPI?.getUserInfo?.()?.username || 'User',
                        timestamp: new Date(),
                    };
                    return { ...c, replies: [...(c.replies || []), newReply] };
                }
                return c;
            })
        );
    };

    const handleDeleteReply = (fieldId: string, commentId: string, replyId: string) => {
        setPhotoFieldComments(fieldId, comments =>
            comments.map(c => {
                if (c.id === commentId && c.replies) {
                    return { ...c, replies: c.replies.filter(r => r.id !== replyId) };
                }
                return c;
            })
        );
    };

    const handleFocusComment = (_fieldId: string, commentId: string) => {
        const element = document.querySelector(`[data-comment-id="${commentId}"]`);
        if (element) element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    const prepareStateForRecentProjectStorage = async (
    header: HeaderData,
    photos: PhotoData[]
) => {
    const photosForStorage = await Promise.all(
        photos.map(async (photo) => {
            if (photo.imageUrl) {
                const cachedId = storedImageIdsRef.current.get(photo.imageUrl);
                const imageId =
                    photo.imageId || cachedId ||
                    `${header.projectNumber || 'proj'}-${photo.id}-${Date.now()}`;

                // IndexedDB = optional cache only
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
        return { headerData: header, photosData: photosForStorage };
    };

    /** After File > Open: later saves go back to that file (or ask, if its location is unknown). */
    const adoptOpenedFile = (ts: number | null | undefined, filePath: string | null, date: string | null = null) => {
        fileDateRef.current = date;
        detachedRef.current = false;
        savedFilePathRef.current = filePath;
        setFileSynced(filePath ? true : null);
        if (ts) projectTimestampRef.current = ts;
        rememberFilePath(ts, filePath);
        setIsDirty(false);
    };

    const parseAndLoadProject = async (fileContent: string, filePath: string | null = null) => {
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
                const projectName = `${loadedHeader.projectName || 'Untitled Photo Log'}${dateSuffix}`;

                const stateForRecent = await prepareStateForRecentProjectStorage(loadedHeader, hydratedPhotos);
                const openedTs = await addRecentProject(stateForRecent, {
                    type: 'photoLog',
                    name: projectName,
                    projectNumber: loadedHeader.projectNumber,
                    proponent: loadedHeader.proponent,
                    date: loadedHeader.date,
                });
                adoptOpenedFile(openedTs, filePath, loadedHeader.date ?? null);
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
        const ts = projectTimestampRef.current ?? initialData?.timestamp;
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
                // Already the app's own format (1024×768 JPEG): keep the exact bytes, don't compress again.
                if (img.naturalWidth === 1024 && img.naturalHeight === 768 && /^data:image\/jpe?g/i.test(imageUrl)) { resolve(imageUrl); return; }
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
            const img = new Image();
            img.onload = async () => {
                try {
                    const finalImageUrl = await autoCropImage(dataUrl);
                    setPhotosData(prev => prev.map(photo => photo.id === id ? { ...photo, imageUrl: finalImageUrl } : photo));
                } catch (err) {
                    console.error("Image crop failed", err);
                    // Fall back to uncropped image
                    setPhotosData(prev => prev.map(photo => photo.id === id ? { ...photo, imageUrl: dataUrl } : photo));
                }
                setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false);
            };
            img.src = dataUrl;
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

    // Combining photos from other reports (replaces the separate Combined Log)
    const photoImport = usePhotoImport({
        photosDataRef, setPhotosData, renumberPhotos,
        onChanged: () => { setIsDirty(true); if (savedFilePathRef.current) setFileSynced(false); },
        setBusy: (m) => { if (m) { setStatusMessage(m); setShowStatusModal(true); } else setShowStatusModal(false); },
        currentProjectTimestamp: projectTimestampRef.current,
    });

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
            date: '',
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
            const photoToRemove = prev.find(p => p.id === id);
            if (photoToRemove && photoToRemove.imageId) {
                deleteImage(photoToRemove.imageId).catch(err => console.error("Failed to delete image from DB", err));
                if (photoToRemove.imageUrl) revokeImageUrl(photoToRemove.imageUrl);
            }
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

    const performSave = (hd?: HeaderData) => save.performSave(hd);

    const handleQuickSave = async () => {
        if (!headerData.projectName.trim() && !headerData.projectNumber?.trim() && !savedFilePathRef.current) {
            setFirstSaveHeader({ proponent: headerData.proponent, projectName: headerData.projectName, location: headerData.location, date: headerData.date, projectNumber: headerData.projectNumber });
            setShowFirstSaveModal(true);
            return;
        }
        await save.manualSave();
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
        projectTimestampRef.current = null;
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
            const fName = `${sanitize(headerData.projectName || 'project')}_copy.plog`;
            // @ts-ignore
            await window.electronAPI?.saveProject?.(JSON.stringify(stateForCopy), fName);
            toast('Copy saved ✓');
        } catch (e) { console.error('Save copy failed:', e); } finally { isSavingRef.current = false; }
    };
    /** New report for another day, copied from this one. This day's file is left as it is. */
    const handleStartNextDay = async () => {
        const r = await askNextDay(headerData.date, [{ id: 'photos', label: 'Photos', hint: 'Usually each day has its own', defaultOn: false }]);
        if (!r) return;
        // Unsaved edits belong to this day: save them to its file first.
        if (isDirtyRef.current && savedFilePathRef.current && (!fileDateRef.current?.trim() || sameDay(fileDateRef.current, headerData.date))) {
            await save.manualSave();
            if (pendingSyncRef.current && !save.heldRef.current) { toast("Couldn't save today's changes first, so the next day wasn't started. Check the file is reachable and try again.", 'error'); return; }
        }
        setHeaderData(h => ({ ...h, date: r.date }));
        if (!r.keep.has('photos')) setPhotosData([]);
        savedFilePathRef.current = null;
        projectTimestampRef.current = null;
        fileDateRef.current = null;
        detachedRef.current = true;
        pendingSyncRef.current = false;
        setServerSyncStatus('synced');
        setLastSyncedAt(null);
        setFileSynced(null);
        setAutosaveEnabled(false);
        setIsDirty(true);
        toast(`New report for ${r.date}. Press Save to save it as its own file.`);
    };
    quickSaveRef.current = handleQuickSave;

    // Auto-export PDF when opened from Projects View with autoPdfExport flag
    useEffect(() => {
        if (!initialData?.autoPdfExport) return;
        const t = setTimeout(() => handleSavePdf(), 400);
        return () => clearTimeout(t);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!(initialData as any)?.newDay) return;
        fileDateRef.current = null;
        detachedRef.current = true;
        const todayStr = new Date().toLocaleDateString('en-CA', { year:'numeric', month:'long', day:'numeric' });
        setHeaderData(h => ({ ...h, date: todayStr }));
        savedFilePathRef.current = null;
        projectTimestampRef.current = null;
        setFileSynced(null);
        setAutosaveEnabled(false);
        setIsDirty(true);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const handleSaveProject = () => save.saveAs();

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
            // Fallback: draw text if logo fails
            docInstance.setFontSize(10);
            docInstance.setTextColor(0,0,0);
            docInstance.text("X-TERRA", x, y + 5);
        }
    };

    const handleSavePdf = async () => {
        if (!validateForm()) return;

        const stateForSaving = await prepareStateForRecentProjectStorage(headerData, photosData);
    
        const formattedDate = formatDateForRecentProject(headerData.date);
        const dateSuffix = formattedDate ? ` - ${formattedDate}` : '';
        const projectName = `${headerData.projectName || 'Untitled Photo Log'}${dateSuffix}`;

        const pdfSameDay = !savedFilePathRef.current || !fileDateRef.current?.trim() || sameDay(fileDateRef.current, headerData.date);
        const pdfTs = await addRecentProject(stateForSaving, {
            type: 'photoLog',
            name: projectName,
            projectNumber: headerData.projectNumber,
            proponent: headerData.proponent,
            date: headerData.date,
        }, pdfSameDay ? projectTimestampRef.current ?? undefined : undefined);
        if (pdfTs && pdfSameDay) { projectTimestampRef.current = pdfTs; rememberFilePath(pdfTs, savedFilePathRef.current); }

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

            // Bottom line adjustments and spacing
           const BOTTOM_LINE_NUDGE_UP = 3; // mm (use 0.5–2)

            docInstance.line(
            startX,
            bottomY - BOTTOM_LINE_NUDGE_UP,
            endX,
            bottomY - BOTTOM_LINE_NUDGE_UP
);
        };

        const drawProjectInfoBlock = (docInstance: any, startY: number, options: { drawTopLine?: boolean, drawBottomLine?: boolean } = {}) => {
            const { drawTopLine = true, drawBottomLine = true } = options;
            
            const blockPaddingTop = 4;
            const blockPaddingBottom = 0; // Move line up
            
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
            
            docInstance.setDrawColor(0, 125, 140); // Teal
            docInstance.setLineWidth(0.5);
            if (drawTopLine) {
                docInstance.line(borderMargin, startY, pageWidth - borderMargin, startY);
            }
            if (drawBottomLine) {
                docInstance.line(borderMargin, blockBottomY, pageWidth - borderMargin, blockBottomY);
            }

            return blockBottomY;
        };
        
        const drawPhotoPageHeader = async (docInstance: any) => {
            const startY = borderMargin;

            const headerContentStartY = contentMargin;

            await addSafeLogo(docInstance, contentMargin, headerContentStartY, 40, 10);

            docInstance.setFontSize(18);
            docInstance.setFont('times', 'bold');
            docInstance.setTextColor(0, 125, 140);
            const titleY = headerContentStartY + 7;
            docInstance.text('PHOTOGRAPHIC LOG', pageWidth / 2, titleY, { align: 'center' });
            
            docInstance.setTextColor(0, 0, 0);
            
            let yPos = headerContentStartY + 15;
            
            // Manually draw the top line since drawPageBorder no longer does it.
            docInstance.setDrawColor(0, 125, 140); // Teal
            docInstance.setLineWidth(0.5);

            const TOP_LINE_NUDGE_UP = 1; // mm
            docInstance.line(
                borderMargin,
                yPos - TOP_LINE_NUDGE_UP,
                pageWidth - borderMargin,
                yPos - TOP_LINE_NUDGE_UP
            );
            const yAfterBlock = drawProjectInfoBlock(docInstance, yPos, { drawTopLine: false });
            return yAfterBlock + 1;
        };

        const sitePhotos = photosData.filter(p => !p.isMap && p.imageUrl);
        
const calculatePhotoEntryHeight = async (docInstance: any, photo: PhotoData): Promise<number> => {
            const gap = 5;
            const availableWidth = contentWidth - gap;
            const textBlockWidth = availableWidth * 0.35;
            const imageBlockWidth = availableWidth * 0.65;
            
            docInstance.setFontSize(12);
            let textHeight = 0;
            const textMetrics = docInstance.getTextDimensions('Photo');
            textHeight += textMetrics.h * 0.75;
            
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

            let imageH = 0;
            if (photo.imageUrl) {
                try {
                    const { width, height } = await getImageDimensions(photo.imageUrl);
                    imageH = height * (imageBlockWidth / width);
                } catch (e) {
                    console.error("Could not load image for height calculation", e);
                }
            }
            return Math.max(textHeight, imageH);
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
        
// ======================================================
// PHOTO SIZE CONSTANTS (easy future edits)
// ======================================================
const PHOTO_WIDTH_RATIO = 0.72;   // width relative to available space
const PHOTO_ASPECT_RATIO = 3 / 4; // 4:3 ratio
const PHOTO_X_NUDGE = -5;         // mm (negative = left, positive = right)

// ======================================================
// DRAW PHOTO ENTRY
// ======================================================
const drawPhotoEntry = async (
  docInstance: any,
  photo: PhotoData,
  yStart: number
) => {
  const gap = 5;
  const availableWidth = contentWidth - gap;

  // Text column
  const textBlockWidth = availableWidth * 0.33;

  // Photo size (fixed)
  const imageBlockWidth = availableWidth * PHOTO_WIDTH_RATIO;
  const imageBlockHeight = imageBlockWidth * PHOTO_ASPECT_RATIO;

  // Photo X position
  const imageX =
    contentMargin +
    textBlockWidth +
    gap +
    PHOTO_X_NUDGE;

  // LEFT TEXT
  drawPhotoEntryText(
    docInstance,
    photo,
    contentMargin,
    yStart,
    textBlockWidth
  );

  // RIGHT PHOTO (top edge fixed)
  if (photo.imageUrl) {
    docInstance.addImage(
      photo.imageUrl,
      'JPEG',
      imageX,
      yStart,               // DO NOT CHANGE
      imageBlockWidth,
      imageBlockHeight
    );
  }
};


        if (sitePhotos.length > 0) {
            const entryHeights = await Promise.all(sitePhotos.map(p => calculatePhotoEntryHeight(doc, p)));
            
            const pages: number[][] = [];
            let currentPageGroup: number[] = [];
            let currentHeight = 0;

            // Measure available height on page 1 (since doc starts with 1 page)
            const dummyDoc = new jsPDF({ format: 'letter', unit: 'mm' });
            const yAfterHeader = await drawPhotoPageHeader(dummyDoc);
            const pageContentHeight = maxYPos - yAfterHeader;
            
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
                    await drawPhotoEntry(doc, photosOnPage[0], yPos);
                } else {
                    const totalContentHeight = heightsOnPage.reduce((sum, h) => sum + h, 0);
                    const tightGap = 4; // The smaller gap above photos
                    
                    const totalRemainingSpace = availableHeight - totalContentHeight - (tightGap * 2);
                    const largeGap = totalRemainingSpace > 0 ? totalRemainingSpace / 2 : 2;

                    // Position first photo
                    yPos += tightGap;
                    await drawPhotoEntry(doc, photosOnPage[0], yPos);
                    yPos += heightsOnPage[0];

                    // Position separator line
                    yPos += largeGap;
                    doc.setDrawColor(0, 125, 140); // Teal
                    doc.setLineWidth(0.5);

                    const TEAL_LINE_NUDGE_UP = 1; // mm

                    doc.line(
                    borderMargin,
                     yPos - TEAL_LINE_NUDGE_UP,
                    pageWidth - borderMargin,
                    yPos - TEAL_LINE_NUDGE_UP
            );
                    // Position second photo
                    yPos += tightGap;
                    await drawPhotoEntry(doc, photosOnPage[1], yPos);
                }
                drawPageBorder(doc);
            }
        } else {
             // If no photos, just draw header on the single page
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
        perfMeasure('PDF generation (PhotoLog)', 'pdf-gen-start', 'pdf-gen-end');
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
            const zipFilename = `${sanitize(headerData.projectNumber) || 'project'}_${sanitize(headerData.projectName) || 'photolog'}_Photos.zip`;
            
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
                    projectType: 'plog',
                    projectName: headerData.projectName || 'Untitled Photo Log',
                    photos,
                },
            }));
        };
        window.addEventListener('xtec-request-project-data', handlePackageRequest);
        return () => window.removeEventListener('xtec-request-project-data', handlePackageRequest);
    }, [headerData, photosData]);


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
        const name = headerData.projectName || '';
        const num = headerData.projectNumber || '';
        const prefix = [num, name].filter(Boolean).join(' – ');
        document.title = prefix ? `${prefix} | X-TEC` : 'X-TEC Digital Reporting';
        return () => { document.title = 'X-TEC Digital Reporting'; };
    }, [headerData.projectName, headerData.projectNumber]);

    useEffect(() => {
        return () => {
            photosDataRef.current.forEach(p => { if (p.imageUrl) revokeImageUrl(p.imageUrl); });
        };
    }, []);

    const handleFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;

        const fileContent = await file.text();
        if (await confirmReplaceWorkspace(file.name)) await parseAndLoadProject(fileContent);
       
        if (event.target) {
            event.target.value = '';
        }
    };

    const handleOpenProject = async () => {
        // @ts-ignore
        if (window.electronAPI) {
            // @ts-ignore
            const picked = await openProjectFile('plog');
            if (picked && await confirmReplaceWorkspace(fileNameOf(picked.path))) {
                await parseAndLoadProject(picked.data, picked.path);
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
            {photoImport.importUi}
            
            <div className="flex justify-center gap-2 lg:gap-4 p-2 sm:p-4 lg:p-6 xl:p-8">
                <div className="flex-1 min-w-0 max-w-7xl">
                <div className="sticky top-0 z-40 bg-gray-50/95 dark:bg-[#161618]/95 backdrop-blur-sm py-2.5 mb-4 border-b border-gray-200/60 dark:border-white/5">
                <div className="flex flex-wrap justify-between items-center gap-2">
                    <button onClick={handleBack} className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition duration-200">
                        <ArrowLeftIcon /> <span>Home</span>
                    </button>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <div className="flex items-center gap-1.5">
                            <span className="text-xs text-gray-500 dark:text-gray-400">Autosave</span>
                            <button
                                onClick={() => {
                                    if (!autosaveEnabled && projectTimestampRef.current === null) {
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
                        <div className="relative" ref={moreMenuRef}>
                            <button onClick={() => setShowMoreMenu(v => !v)} title="File options"
                                className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-2 px-3 rounded-lg inline-flex items-center gap-1.5 transition duration-200">
                                <FolderOpenIcon className="w-4 h-4" /> <span>File</span>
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
                                    <button onClick={() => { setShowMoreMenu(false); save.moveToServer(); }} title="Put this report on the server; a local copy stays on this computer for offline work"
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16V8m0 0l-3 3m3-3l3 3M6.5 19h11a4.5 4.5 0 00.9-8.91A6 6 0 006.6 9.1 5 5 0 006.5 19z"/></svg> Move to server…
                                    </button>
                                    <button onClick={() => { setShowMoreMenu(false); save.showVersionHistory(); }} title="Earlier saved versions of this report, kept on this computer"
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 2m6-2a9 9 0 11-3-6.7M21 4v4h-4"/></svg> Version history…
                                    </button>
                                    <button onClick={() => { setShowMoreMenu(false); handleStartNextDay(); }} title="Copy this report for a new date; this day's file stays as it is"
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <CalendarPlus className="w-4 h-4 shrink-0 text-gray-400" aria-hidden />
                                        Start next day…
                                    </button>
                                    <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                    <button onClick={() => { setShowMoreMenu(false); handleSavePdf(); }}
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <DownloadIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" />
                                        Export PDF
                                    </button>
                                    <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                    {photoImport.importMenuItems(() => setShowMoreMenu(false))}
                                    <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                    <button onClick={() => { setShowMoreMenu(false); handleOpenProject(); }}
                                        className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                        <FolderOpenIcon className="w-4 h-4 shrink-0 text-gray-400" />
                                        Open…
                                    </button>
                                </div>
                            )}
                        </div>
                        <input type="file" ref={fileInputRef} onChange={handleFileSelected} style={{ display: 'none' }} accept=".plog,.clog" />

                        {/* @ts-ignore */}
                        {!window.electronAPI && (
                            <button onClick={handleDownloadPhotos} className="border border-[#007D8C] text-[#007D8C] hover:bg-[#007D8C]/10 dark:hover:bg-[#007D8C]/10 font-semibold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition duration-200">
                                <FolderArrowDownIcon /> <span>Photos</span>
                            </button>
                        )}
                    </div>
                </div>
                </div>

                <div className="main-content">
                    <div id="report-fields-section"><Header data={headerData} onDataChange={handleHeaderChange} errors={getHeaderErrors()} /></div>
                    {photoImport.viewBar(photosData.length)}
                    {photoImport.gallery(photosData)}
                    <div className={photoImport.viewMode === 'gallery' ? 'hidden' : 'mt-8'}>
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
                                    inlineComments={photo.inlineComments}
                                    onInlineCommentsChange={handlePhotoCommentsChange}
                                    highlights={photo.highlights}
                                    onHighlightsChange={handlePhotoHighlightsChange}
                                    onAnchorPositionsChange={handlePhotoAnchorPositionsChange}
                                    hoveredCommentId={hoveredCommentId}
                                />

                                {index < photosData.length - 1 && (
                                     <div className="relative my-10 flex items-center justify-center">
                                        <div className="absolute inset-0 flex items-center" aria-hidden="true">
                                            <div className="w-full border-t border-gray-200 dark:border-white/10"></div>
                                        </div>
                                        <div className="relative">
                                            <button
                                                onClick={() => addPhoto(index)}
                                                className="bg-white hover:bg-gray-50 dark:bg-[#1c1c1e] dark:hover:bg-[#2a2a2e] text-[#007D8C] font-bold py-2 px-4 rounded-full border-2 border-[#007D8C] inline-flex items-center gap-2 transition duration-200 shadow-sm"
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
                                className="bg-white hover:bg-gray-50 dark:bg-[#1c1c1e] dark:hover:bg-[#2a2a2e] text-[#007D8C] font-bold py-3 px-6 rounded-lg shadow-md border-2 border-[#007D8C] inline-flex items-center gap-2 transition duration-200 text-lg disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <FolderArrowDownIcon />
                                <span>Import Photos</span>
                            </button>
                            <button
                                onClick={() => photoImport.importFromFiles()}
                                title="Pick photos from DFRs, SaskPower DFRs, photo logs or DFR PDFs"
                                className="bg-white hover:bg-gray-50 dark:bg-[#1c1c1e] dark:hover:bg-[#2a2a2e] text-[#007D8C] font-bold py-3 px-6 rounded-lg shadow-md border-2 border-[#007D8C] inline-flex items-center gap-2 transition duration-200 text-lg"
                            >
                                <FolderOpenIcon />
                                <span>From Reports</span>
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

                {/* Comments pane - visible on large screens */}
                {hasAnyInlineComments && (
                    <div className="hidden lg:block flex-shrink-0 sticky top-4 self-start">
                        <CommentsRail
                            comments={allComments}
                            anchors={commentAnchors}
                            isCollapsed={commentsCollapsed}
                            onToggleCollapsed={() => setCommentsCollapsed(!commentsCollapsed)}
                            onDeleteComment={handleDeleteComment}
                            onResolveComment={handleResolveComment}
                            onUpdateComment={handleUpdateComment}
                            onAddReply={handleAddReply}
                            onDeleteReply={handleDeleteReply}
                            onHoverComment={setHoveredCommentId}
                            onFocusComment={handleFocusComment}
                            contentShiftAmount={160}
                            railWidth={300}
                        />
                    </div>
                )}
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
                        <div role="alert" className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl relative max-w-md w-full mx-4 overflow-hidden">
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
                            <button onClick={() => setShowFirstSaveModal(false)} className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-white/5 dark:hover:bg-white/10 text-gray-800 dark:text-white text-sm font-semibold rounded-lg transition">Cancel</button>
                            <button onClick={handleConfirmFirstSave} disabled={!firstSaveHeader.projectName.trim()} className="px-4 py-2 bg-[#007D8C] hover:bg-[#006b7a] disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition">Save</button>
                        </div>
                    </div>
                </div>
            )}

            {showUnsavedModal && (
                <UnsavedChangesDialog
                    closingApp={pendingCloseRef.current}
                    onSave={() => handleQuickSave()}
                    isDirty={() => isDirtyRef.current}
                    onCancel={() => {
                        setShowUnsavedModal(false);
                        if (pendingCloseRef.current) {
                            pendingCloseRef.current = false;
                            // @ts-ignore
                            window.electronAPI?.cancelClose();
                        }
                    }}
                    onDiscard={() => {
                        save.discardRecovery();
                        setShowUnsavedModal(false);
                        if (pendingCloseRef.current) {
                            // @ts-ignore
                            window.electronAPI?.confirmClose();
                        } else {
                            (onBackDirect ?? onBack)();
                        }
                    }}
                />
            )}
        </div>
    );
};

export default PhotoLog;