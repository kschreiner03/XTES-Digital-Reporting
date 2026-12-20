import React, { useState, useEffect, useRef, useCallback, ReactElement, useMemo } from 'react';
import type { IogcLeaseAuditData, IogcCoverData, IogcSectionA, IogcSectionB, IogcSectionC, IogcSectionD, IogcSectionE, IogcSectionF, IogcAttachment, TextHighlight, TextComment } from '../types';
import { DownloadIcon, SaveIcon, FolderOpenIcon, ArrowLeftIcon, CloseIcon, ZoomInIcon, ZoomOutIcon, PrintIcon } from './icons';
import { AppType } from '../App';
import { storeProject, deleteProject, deleteThumbnail, storeThumbnail } from './db';
import { generateProjectThumbnail } from './thumbnailUtils';
import ActionStatusModal from './ActionStatusModal';
import { IogcCoverSection, IogcSectionAPanel, IogcSectionBPanel, IogcSectionCPanel, IogcSectionDPanel, IogcSectionEPanel, IogcSectionFPanel } from './iogc/IogcSections';
import { generateIogcPdf } from './iogc/IogcPdfGenerator';
import CommentsRail, { FieldComment, CommentAnchor } from './CommentsRail';
import { CommentAnchorPosition } from './BulletPointEditor';
import { useWorkspaceGuard, confirmReplaceWorkspace, fileNameOf } from './workspaceGuard';
import { rememberFilePath, openProjectFile, moveFilePath } from './projectFilePath';
import { useProjectSave, withoutOpenFlags } from './save/useProjectSave';
import UnsavedChangesDialog from './save/UnsavedChangesDialog';
import { toast } from './Toast';

// ─── Recent Projects Utility ───────────────────────────────────────

const RECENT_PROJECTS_KEY = 'xtec_recent_projects';
interface RecentProjectMetadata { type: AppType; name: string; projectNumber: string; timestamp: number; proponent?: string; date?: string; }

const getRecentProjects = (): RecentProjectMetadata[] => {
    try { return JSON.parse(localStorage.getItem(RECENT_PROJECTS_KEY) || '[]'); }
    catch { return []; }
};

const addRecentProject = async (projectData: any, info: { type: AppType; name: string; projectNumber: string; proponent?: string; date?: string }, existingTimestamp?: number): Promise<number | null> => {
    const projectsNow = getRecentProjects();
    const timestamp = existingTimestamp && projectsNow.some(p => p.timestamp === existingTimestamp) ? existingTimestamp : Date.now();
    try { await storeProject(timestamp, projectData); } catch (e) { console.error('Failed to save project:', e); return null; }
    try {
        const firstPhoto = projectData.photosData?.find((p: any) => p.imageUrl && !p.isMap);
        const thumbnail = await generateProjectThumbnail({ type: info.type, projectName: info.name, firstPhotoUrl: firstPhoto?.imageUrl || null });
        await storeThumbnail(timestamp, thumbnail);
    } catch (e) { console.warn('Thumbnail failed:', e); }

    const projects = getRecentProjects();
    const id = `${info.type}-${info.name}-${info.projectNumber}`;
    const existing = projects.find(p => p.timestamp !== timestamp && `${p.type}-${p.name}-${p.projectNumber}` === id);
    const filtered = projects.filter(p => p.timestamp !== timestamp && `${p.type}-${p.name}-${p.projectNumber}` !== id);
    if (existing) {
        moveFilePath(existing.timestamp, timestamp); // keep the link to its saved file
        try { await deleteProject(existing.timestamp); await deleteThumbnail(existing.timestamp); } catch {}
    }
    let updated = [{ ...info, timestamp }, ...filtered];
    if (updated.length > 50) {
        for (const p of updated.splice(50)) { try { await deleteProject(p.timestamp); await deleteThumbnail(p.timestamp); } catch {} }
    }
    try { localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(updated)); } catch {}
    return timestamp;
};

// ─── Helpers ───────────────────────────────────────────────────────

const formatDateForRecentProject = (s: string): string => {
    if (!s) return '';
    try { const d = new Date(s); if (isNaN(d.getTime())) return s; const u = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); return `${u.getUTCFullYear()}/${String(u.getUTCMonth()+1).padStart(2,'0')}/${String(u.getUTCDate()).padStart(2,'0')}`; } catch { return s; }
};
const formatDateForFilename = (s: string): string => {
    if (!s) return 'NoDate';
    try { const d = new Date(s); if (isNaN(d.getTime())) return s.replace(/[^a-z0-9]/gi,''); const u = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); return `${String(u.getUTCMonth()+1).padStart(2,'0')}-${String(u.getUTCDate()).padStart(2,'0')}-${u.getUTCFullYear()}`; } catch { return s.replace(/[^a-z0-9]/gi,''); }
};
// ─── PDF Preview Modal ─────────────────────────────────────────────

const PdfPreviewModal: React.FC<{ url: string; filename: string; onClose: () => void; pdfBlob?: Blob }> = ({ url, filename, onClose, pdfBlob }) => {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    useEffect(() => {
        const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', h); document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', h); document.body.style.overflow = 'auto'; if (url?.startsWith('blob:')) URL.revokeObjectURL(url); };
    }, [onClose, url]);
    const handleDownload = async () => {
        // @ts-ignore
        if (window.electronAPI?.savePdf) {
            try {
                const ab = pdfBlob ? await pdfBlob.arrayBuffer() : await (await fetch(url)).blob().then(b => b.arrayBuffer());
                // @ts-ignore
                const r = await window.electronAPI.savePdf(ab, filename);
                if (r.success) alert('PDF saved successfully!'); else if (r.error) alert(`Failed: ${r.error}`);
            } catch { alert('Error saving PDF.'); }
        } else {
            const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); document.body.removeChild(a);
        }
    };
    const handlePrint = async () => {
        // @ts-ignore
        if (window.electronAPI?.printPdf) {
            try {
                const ab = pdfBlob ? await pdfBlob.arrayBuffer() : await (await fetch(url)).blob().then(b => b.arrayBuffer());
                // @ts-ignore
                await window.electronAPI.printPdf(ab);
            } catch { alert('Error opening PDF for printing.'); }
        } else {
            // Web fallback
            iframeRef.current?.contentWindow?.print();
        }
    };
    return (
        <div className="fixed inset-0 bg-black bg-opacity-75 flex flex-col items-center justify-center z-[100] p-4" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl w-full h-full flex flex-col overflow-hidden">
                <div className="flex justify-between items-center p-4 border-b bg-gray-50 dark:bg-gray-700 dark:border-gray-600">
                    <h3 className="text-xl font-bold text-gray-800 dark:text-white">PDF Preview</h3>
                    <div className="flex items-center gap-4">
                        <button onClick={handlePrint} className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition"><PrintIcon className="h-5 w-5" /><span>Print</span></button>
                        <button onClick={handleDownload} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition"><DownloadIcon /><span>Download PDF</span></button>
                        <button onClick={onClose} className="text-gray-500 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white transition-colors"><CloseIcon className="h-8 w-8" /></button>
                    </div>
                </div>
                <div className="flex-grow bg-gray-200 dark:bg-gray-900 relative">
                    <iframe ref={iframeRef} src={url} className="w-full h-full" style={{ border: 'none' }} title="PDF Preview" />
                </div>
            </div>
        </div>
    );
};

// ─── Initial State ─────────────────────────────────────────────────

const emptyCover: IogcCoverData = {
    iogcFileNumber: '', legalLocation: '', province: '', reserveNameNumber: '',
    reserveNamePreset: '', lesseeName: '',
    wellSpudDate: '', siteStatus: '', siteTypes: [], gasFlags: [], auditDate: '',
    auditType: '', copySentToFirstNation: '', reportAddressesFacilities: '', reportAddressesVegetation: '',
    reportAddressesHousekeeping: '', reportAddressesProtection: '', reportAddressesSummary: '',
    reportAddressesTermsReview: '', attachTermsLetter: '', attachSiteSketch: '', attachSitePhotos: '',
    attachFollowUp: '', complianceStatus: '', nonComplianceSummaryIncluded: '', recommendationsIncluded: '', complianceDescriptionIncluded: '',
    declarationName: '', declarationDesignation: '', declarationDate: '', siteTypeOther: '',
};

const emptySectionA: IogcSectionA = {
    q1EnvMonitorRequired: '', q1MonitorName: '', q1MonitorCompany: '', q1StartConstructionDate: '',
    q1ConstructionMethod: '', q1ConstructionMethodOther: '', q1SoilHandling: '', q1SoilHandlingExplain: '',
    q1SpudDate: '', q1Setbacks: '', q1FederalDept: '', q1Comments: '',
    q2FnLiaison: '', q2LiaisonName: '', q2CulturalSites: '', q2Comments: '',
    q3WildlifeSurvey: '', q3Comments: '', q4AdditionalMitigation: '', q4Comments: '',
    q5FenceAlterations: '', q5Comments: '', q6WaterWellTesting: '', q6ResultsIncluded: '', q6Comments: '',
    q7WasteLocation: '', q7ReserveLocation: '', q7ComplianceWithRegs: '', q7MudType: '', q7SumpType: '',
    q7DisposalMethods: [], q7RemoteSumpOS: '', q7Comments: '', q7MudTypeOther: '', q7SumpTypeOther: '', q7DisposalOther: '',
    q8LandsprayOnReserve: '', q8ReportAttached: '', q8MeetsCriteria: '',
    q9TimberMethods: [], q9FnNotification: '', q9TimberOther: '',
    q10ProgressiveReclamation: '', q10SlopesContoured: '', q10SoilsRespread: '', q10VegetationMethod: '',
    q10CertifiedSeed: '', q10VegetationEstablishment: '', q10Comments: '', q10VegetationMethodOther: '',
    q11ConstructionCleanup: '', q11Comments: '',
};

const emptySectionB: IogcSectionB = {
    q12WeedList: '', q12Comments: '', q13VegetationStatus: '', q13StressedVegetation: '',
    q13BareSpots: '', q13Comments: '', q14WeedMonitoringPlan: '',
    q14WeedControlOptions: [], q14WeedControlStrategies: '',
    q14OngoingInspections: '', q14CompliantWithRegs: '', q14Comments: '',
};

const emptySectionC: IogcSectionC = {
    q15Activity: '', q15Comments: '', q16Landuse: '', q16AccessRoadConditions: '', q16Comments: '',
    q17LowSpotsSlumping: '', q17Rutting: '', q17LeaseAccessibility: '', q17Comments: '',
    q18Traffic: '', q18Comments: '', q19LeaseBermCondition: '', q19Comments: '',
    q20FlareStack: '', q20Comments: '', q21OdourDetection: '', q21Comments: '',
    q22UnusedEquipmentRemoved: '', q22FelledTreesRemoved: '', q22Comments: '',
    q23GarbageDebris: '', q23Comments: '', q24ReportedComplaints: '', q24Investigated: '', q24Comments: '',
    q25Drainage: '', q25Ponding: '', q25AquaticVegetation: '', q25Comments: '',
    q26PumpOff: '', q26Frequency: '', q26Erosion: '', q26Comments: '',
    q27ErosionControl: '', q27Comments: '', q28Waterbodies: '', q28Distance: '', q28Area: '',
    q28Buffer: '', q28Mitigation: '', q28Comments: '',
    q29PermitsAuthorization: '', q29OngoingPermits: '', q29Comments: '',
};

const emptySectionD: IogcSectionD = {
    q30Signage: '', q30Visible: '', q30Legible: '', q30Hotline: '', q30Comments: '',
    q31Fencing: '', q31HumanRestriction: '', q31LivestockRestriction: '', q31Maintained: '',
    q31TexasGateCondition: '', q31Comments: '', q32Culverts: '', q32ProperlyInstalled: '',
    q32CorrectSize: '', q32ProperlyMaintained: '', q32Comments: '',
    q33SurfaceCasingVent: '', q33OpenClosed: '', q33Clearance: '', q33Comments: '',
    q34WellheadValves: '', q34BullPlugs: '', q34Comments: '',
    q35ChemicalStorage: '', q35Sealed: '', q35Whmis: '', q35Msds: '', q35Comments: '',
    q36Tanks: '', q36InGoodRepair: '', q36Comments: '',
    q37ReportableSpills: '', q37SpillDate: '', q37Substance: '', q37Volume: '', q37Notified: '', q37Comments: '',
    q38SurfaceStaining: '', q38OnSite: '', q38OffSite: '', q38Comments: '',
    q39Erp: '', q39ErpInPlace: '', q39Comments: '', q40ErpExercise: '', q40Date: '', q40Comments: '',
    q41ExcavationHazards: '', q41Comments: '',
};

const emptySectionE: IogcSectionE = {
    q42IogcTerms: '', q42Comments: '', q43OtherRegulations: '', q43Comments: '',
    q44SummaryNonCompliance: '', q45NonComplianceFollowUp: '', q45Comments: '', q46OverallCompliance: '', q46Comments: '',
};

const emptyAttachment = (): IogcAttachment => ({ included: false });
const emptySectionF: IogcSectionF = {
    termsLetter: emptyAttachment(), siteSketch: emptyAttachment(),
    sitePhotos: emptyAttachment(), followUpReport: emptyAttachment(),
};

const emptyData: IogcLeaseAuditData = {
    projectNumber: '', surfaceLeaseOS: '', proponent: '', projectName: '', location: '', date: '',
    reportWrittenBy: '', professionalSignOff: '', followUpDate: '', reportDate: '',
    cover: emptyCover, sectionA: emptySectionA, sectionB: emptySectionB,
    sectionC: emptySectionC, sectionD: emptySectionD, sectionE: emptySectionE,
    sectionF: emptySectionF,
};

// ─── Older files → the report's answer choices ─────────────────────

const OPTS_SUMP = ['Earth Pit', 'Sump', 'Remote Earth Pit'];
const OPTS_VEG = ['Natural regenerations', 'Re-seeded with approved Native mix', 'Re-seeded with certified agronomic mix'];
const appendText = (a: string, b: string) => [a, b].filter(t => t && t.trim()).join('\n');

/** Fill in missing fields and move answers saved by earlier versions into the report's format. */
export const migrateIogcData = (pd: any): IogcLeaseAuditData => {
    const A = { ...emptySectionA, ...(pd.sectionA ?? {}) };
    const D = { ...emptySectionD, ...(pd.sectionD ?? {}) };
    const E = { ...emptySectionE, ...(pd.sectionE ?? {}) };
    // Q1: "Single lift" → "Single lift stripping"
    if (A.q1ConstructionMethod === 'Single lift') A.q1ConstructionMethod = 'Single lift stripping';
    if (A.q1ConstructionMethod === 'Two-lift') A.q1ConstructionMethod = 'Two-lift stripping';
    // Q2: cultural sites is Yes/No; older free text goes to the comments
    if (A.q2CulturalSites && !['Yes', 'No'].includes(A.q2CulturalSites)) {
        if (!/^n\/?a$/i.test(A.q2CulturalSites.trim())) A.q2Comments = appendText(A.q2CulturalSites, A.q2Comments);
        A.q2CulturalSites = '';
    }
    // Q7: mud type, sump type and disposal method are separate choices
    if (A.q7MudType && !['Gel-Chemical', 'Other'].includes(A.q7MudType)) {
        if (/gel/i.test(A.q7MudType)) A.q7MudType = 'Gel-Chemical';
        else { A.q7MudTypeOther = A.q7MudType; A.q7MudType = 'Other'; }
    }
    const disposal: string[] = Array.isArray(A.q7DisposalMethods) ? A.q7DisposalMethods : [];
    const sumpFromDisposal = disposal.find(d => OPTS_SUMP.includes(d));
    if (sumpFromDisposal) {
        if (!A.q7SumpType) A.q7SumpType = sumpFromDisposal;
        A.q7DisposalMethods = disposal.filter(d => !OPTS_SUMP.includes(d));
    }
    if (A.q7SumpType && ![...OPTS_SUMP, 'Other'].includes(A.q7SumpType)) { A.q7SumpTypeOther = A.q7SumpType; A.q7SumpType = 'Other'; }
    // Q10
    if (A.q10VegetationMethod && ![...OPTS_VEG, 'Other'].includes(A.q10VegetationMethod)) { A.q10VegetationMethodOther = A.q10VegetationMethod; A.q10VegetationMethod = 'Other'; }
    if (/^n\/?a$/i.test(A.q10VegetationEstablishment || '')) A.q10VegetationEstablishment = '';
    // Q30 / Q39 read "Compliant" in the report
    for (const k of ['q30Signage', 'q39Erp'] as const) {
        if (/^in compliance/i.test(D[k] || '')) D[k] = 'Compliant';
        else if (/^not in compliance/i.test(D[k] || '')) D[k] = 'Non-compliant';
    }
    // Q45: a short status line + comments; older files had one long field
    if (pd.sectionE && pd.sectionE.q45Comments === undefined && (E.q45NonComplianceFollowUp || '').length > 60) {
        E.q45Comments = E.q45NonComplianceFollowUp; E.q45NonComplianceFollowUp = '';
    }
    return {
        ...emptyData, ...withoutOpenFlags(pd),
        cover: { ...emptyCover, ...(pd.cover ?? {}) },
        sectionA: A,
        sectionB: { ...emptySectionB, ...(pd.sectionB ?? {}) },
        sectionC: { ...emptySectionC, ...(pd.sectionC ?? {}) },
        sectionD: D,
        sectionE: E,
        sectionF: { ...emptySectionF, ...(pd.sectionF ?? {}) },
    };
};

// ─── Main Component ────────────────────────────────────────────────

interface Props { onBack: () => void; initialData?: any; }

const IogcLeaseAudit = ({ onBack, initialData }: Props): ReactElement => {
    const [data, setData] = useState<IogcLeaseAuditData>(emptyData);
    const [errors, setErrors] = useState(new Set<string>());
    const [showValidationErrorModal, setShowValidationErrorModal] = useState(false);
    const [pdfPreview, setPdfPreview] = useState<{ url: string; filename: string; blob?: Blob } | null>(null);
    const [showStatusModal, setShowStatusModal] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [zoomLevel, setZoomLevel] = useState(100);
    // Saving: the same flow as every other editor (see save/useProjectSave).
    const save = useProjectSave<IogcLeaseAuditData>({
        label: 'IOGC Audit',
        appType: 'iogcLeaseAudit',
        lockWhileOpen: true, // audits can be shared (follow-up, reviewer)
        projectKey: d => d.projectNumber,
        title: d => [d.projectName || 'Untitled IOGC Audit', d.cover?.auditDate].filter(Boolean).join(' – '),
        initialData,
        initialDate: initialData?.cover?.auditDate ?? null,
        getSnapshot: () => data,
        getDate: d => d.cover?.auditDate,
        buildFile: async d => JSON.stringify(d),
        fileName: d => `${(d.projectName || '').replace(/[^a-z0-9_]/gi, '-').toLowerCase() || 'project'}_${formatDateForFilename(d.cover.auditDate)}.iogc`,
        updateRecent: (d, _path, ts) => addRecentProject(d, recentInfo(d), ts),
        watch: [data],
    });
    const { isDirty, setIsDirty, isDirtyRef, savedFilePathRef, projectTimestampRef, fileDateRef, lastSyncedAt: lastSavedAt, justSaved } = save;
    useWorkspaceGuard(data.projectName || '', isDirty);
    const [showUnsavedModal, setShowUnsavedModal] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const pendingCloseRef = useRef(false);
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const moreMenuRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!showMoreMenu) return;
        const close = (e: MouseEvent) => { if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) setShowMoreMenu(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [showMoreMenu]);

    // Comments rail state
    const [commentsCollapsed, setCommentsCollapsed] = useState(false);
    const [commentAnchors, setCommentAnchors] = useState<Map<string, CommentAnchor>>(new Map());
    const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null);

    // ─── Handlers ──────────────────────────────────────────────────

    const handleTopChange = (field: string, value: string) => {
        setData(prev => ({ ...prev, [field]: value }));
        setIsDirty(true);
    };

    const handleSectionChange = <T extends keyof IogcLeaseAuditData>(section: T, field: string, value: any) => {
        setData(prev => ({ ...prev, [section]: { ...(prev[section] as any), [field]: value } }));
        setIsDirty(true);
    };

    const handleAttachmentChange = (key: keyof IogcSectionF, changes: Partial<IogcAttachment>) => {
        setData(prev => ({
            ...prev,
            sectionF: {
                ...(prev.sectionF ?? emptySectionF),
                [key]: { ...(prev.sectionF?.[key] ?? emptyAttachment()), ...changes },
            },
        }));
        setIsDirty(true);
    };

    const handleToggleArray = <T extends keyof IogcLeaseAuditData>(section: T, field: string, item: string) => {
        setData(prev => {
            const sectionData = prev[section] as any;
            const arr: string[] = sectionData[field] || [];
            const updated = arr.includes(item) ? arr.filter((x: string) => x !== item) : [...arr, item];
            return { ...prev, [section]: { ...sectionData, [field]: updated } };
        });
        setIsDirty(true);
    };

    // ─── Anchor positions handler ──────────────────────────────────

    const handleAnchorPositionsChange = useCallback((fieldId: string, anchors: CommentAnchorPosition[]) => {
        setCommentAnchors(prev => {
            const newMap = new Map(prev);
            for (const key of newMap.keys()) {
                if (key.startsWith(`${fieldId}:`)) newMap.delete(key);
            }
            anchors.forEach(anchor => {
                newMap.set(`${anchor.fieldId}:${anchor.commentId}`, {
                    fieldId: anchor.fieldId, commentId: anchor.commentId,
                    top: anchor.top, left: anchor.left, height: anchor.height,
                });
            });
            if (newMap.size === prev.size) {
                let changed = false;
                for (const [k, v] of newMap) {
                    const p = prev.get(k);
                    if (!p || p.top !== v.top || p.left !== v.left || p.height !== v.height) { changed = true; break; }
                }
                if (!changed) return prev;
            }
            return newMap;
        });
    }, []);

    // ─── Highlight / comment change handlers ───────────────────────

    const handleSectionHighlightsChange = useCallback((section: keyof IogcLeaseAuditData, field: string, h: TextHighlight[]) => {
        setData(prev => ({
            ...prev,
            [section]: { ...(prev[section] as any), highlights: { ...(prev[section] as any)?.highlights, [field]: h } }
        }));
        setIsDirty(true);
    }, []);

    const handleSectionInlineCommentsChange = useCallback((section: keyof IogcLeaseAuditData, field: string, c: TextComment[]) => {
        setData(prev => ({
            ...prev,
            [section]: { ...(prev[section] as any), inlineComments: { ...(prev[section] as any)?.inlineComments, [field]: c } }
        }));
        setIsDirty(true);
    }, []);

    // ─── Collect all comments for CommentsRail ─────────────────────

    const allComments: FieldComment[] = useMemo(() => {
        const comments: FieldComment[] = [];
        const sections: Array<{ key: keyof IogcLeaseAuditData; label: string }> = [
            { key: 'cover', label: 'Cover' },
            { key: 'sectionA', label: 'Section A' },
            { key: 'sectionB', label: 'Section B' },
            { key: 'sectionC', label: 'Section C' },
            { key: 'sectionD', label: 'Section D' },
            { key: 'sectionE', label: 'Section E' },
        ];
        sections.forEach(({ key, label }) => {
            const section = data[key] as any;
            if (!section?.inlineComments) return;
            Object.entries(section.inlineComments as Record<string, TextComment[]>).forEach(([field, fieldComments]) => {
                if (!Array.isArray(fieldComments)) return;
                fieldComments.forEach(comment => {
                    if (!comment || !comment.id || typeof comment.start !== 'number' || typeof comment.end !== 'number') return;
                    comments.push({
                        ...comment,
                        fieldId: `${key === 'cover' ? 'cover' : key.replace('section', '').toLowerCase()}.${field}`,
                        fieldLabel: `${label} — ${field}`,
                    });
                });
            });
        });
        return comments;
    }, [data.cover, data.sectionA, data.sectionB, data.sectionC, data.sectionD, data.sectionE]);

    // ─── Comment CRUD handlers ─────────────────────────────────────

    const getSectionAndField = (fieldId: string): { section: keyof IogcLeaseAuditData; field: string } | null => {
        const parts = fieldId.split('.');
        if (parts.length < 2) return null;
        const [sectionKey, ...rest] = parts;
        const field = rest.join('.');
        const sectionMap: Record<string, keyof IogcLeaseAuditData> = {
            cover: 'cover', a: 'sectionA', b: 'sectionB', c: 'sectionC', d: 'sectionD', e: 'sectionE',
        };
        const section = sectionMap[sectionKey];
        if (!section) return null;
        return { section, field };
    };

    const getFieldComments = (fieldId: string): TextComment[] | undefined => {
        const sf = getSectionAndField(fieldId);
        if (!sf) return undefined;
        return (data[sf.section] as any)?.inlineComments?.[sf.field];
    };

    const setFieldComments = useCallback((fieldId: string, updater: (comments: TextComment[]) => TextComment[]) => {
        const sf = getSectionAndField(fieldId);
        if (!sf) return;
        setData(prev => ({
            ...prev,
            [sf.section]: {
                ...(prev[sf.section] as any),
                inlineComments: {
                    ...(prev[sf.section] as any)?.inlineComments,
                    [sf.field]: updater((prev[sf.section] as any)?.inlineComments?.[sf.field] || []),
                },
            },
        }));
        setIsDirty(true);
    }, []);

    const handleDeleteComment = useCallback((fieldId: string, commentId: string) => {
        if (getFieldComments(fieldId)) {
            setFieldComments(fieldId, comments => comments.filter(c => c.id !== commentId));
        }
    }, [setFieldComments]);

    const handleResolveComment = useCallback((fieldId: string, commentId: string) => {
        if (getFieldComments(fieldId)) {
            setFieldComments(fieldId, comments =>
                comments.map(c => c.id === commentId ? { ...c, resolved: !c.resolved } : c)
            );
        }
    }, [setFieldComments]);

    const handleUpdateComment = useCallback((fieldId: string, commentId: string, newText: string) => {
        if (getFieldComments(fieldId)) {
            setFieldComments(fieldId, comments =>
                comments.map(c => c.id === commentId ? { ...c, text: newText } : c)
            );
        }
    }, [setFieldComments]);

    const handleAddReply = useCallback((fieldId: string, commentId: string, replyText: string) => {
        if (getFieldComments(fieldId)) {
            setFieldComments(fieldId, comments =>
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
        }
    }, [setFieldComments]);

    const handleDeleteReply = useCallback((fieldId: string, commentId: string, replyId: string) => {
        if (getFieldComments(fieldId)) {
            setFieldComments(fieldId, comments =>
                comments.map(c => {
                    if (c.id === commentId && c.replies) {
                        return { ...c, replies: c.replies.filter(r => r.id !== replyId) };
                    }
                    return c;
                })
            );
        }
    }, [setFieldComments]);

    const handleFocusComment = useCallback((fieldId: string, commentId: string) => {
        const element = document.querySelector(`[data-comment-id="${commentId}"]`);
        if (element) {
            element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, []);

    // ─── Autofill: cover.siteStatus → sectionC.q15Activity ────────
    // Q15 asks the same question as the cover sheet site status — keep in sync.
    useEffect(() => {
        const status = data.cover.siteStatus;
        if (!status) return;
        setData(prev => ({ ...prev, sectionC: { ...prev.sectionC, q15Activity: status } }));
    }, [data.cover.siteStatus]);

    // ─── Load / Save ───────────────────────────────────────────────

    const processLoadedData = (projectData: any) => {
        setData(migrateIogcData(projectData));
    };

    const prepareStateForStorage = () => ({ ...data });

    const recentInfo = (d: IogcLeaseAuditData) => {
        const fd = formatDateForRecentProject(d.cover?.auditDate || d.date);
        return { type: 'iogcLeaseAudit' as AppType, name: `${d.projectName || 'Untitled IOGC Audit'}${fd ? ` - ${fd}` : ''}`, projectNumber: d.projectNumber, proponent: d.proponent, date: d.cover?.auditDate || d.date };
    };

    const parseAndLoadProject = async (content: string, filePath: string | null = null) => {
        try {
            const loaded = migrateIogcData(JSON.parse(content));
            setData(loaded);
            const ts = await addRecentProject(loaded, recentInfo(loaded));
            projectTimestampRef.current = ts;
            savedFilePathRef.current = filePath;
            fileDateRef.current = loaded.cover?.auditDate ?? null;
            rememberFilePath(ts, filePath);
            setIsDirty(false);
        } catch { alert('Error parsing project file.'); }
    };

    useEffect(() => {
        if (initialData) { processLoadedData(initialData); }
        else {
            try {
                const settings = JSON.parse(localStorage.getItem('xtec_general_settings') || '{}');
                if (settings.defaultMonitor) setData(prev => ({ ...prev, reportWrittenBy: settings.defaultMonitor }));
            } catch {}
        }
    }, [initialData]);

    // ─── Unsaved changes protection ────────────────────────────────

    useEffect(() => {
        const h = (e: BeforeUnloadEvent) => { if (isDirty) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', h);
        return () => window.removeEventListener('beforeunload', h);
    }, [isDirty]);

    useEffect(() => {
        // @ts-ignore
        const api = window.electronAPI;
        if (api?.onCloseAttempted) {
            api.removeCloseAttemptedListener?.();
            api.onCloseAttempted(() => { if (isDirty) { pendingCloseRef.current = true; setShowUnsavedModal(true); } else { api.confirmClose(); } });
        }
        return () => { // @ts-ignore
            window.electronAPI?.removeCloseAttemptedListener?.(); };
    }, [isDirty]);

    const handleBack = () => { if (isDirty) { pendingCloseRef.current = false; setShowUnsavedModal(true); } else { onBack(); } };

    // ─── Validation ────────────────────────────────────────────────

    const validateForm = (): boolean => {
        const errs = new Set<string>();
        if (!data.cover.iogcFileNumber.trim()) errs.add('cover.iogcFileNumber');
        if (!data.cover.legalLocation.trim()) errs.add('cover.legalLocation');
        if (!data.cover.lesseeName.trim()) errs.add('cover.lesseeName');
        if (!data.cover.auditDate.trim()) errs.add('cover.auditDate');
        if (!data.cover.auditType) errs.add('cover.auditType');
        if (!data.projectNumber.trim()) errs.add('projectNumber');
        if (!data.sectionE.q46OverallCompliance) errs.add('sectionE.q46OverallCompliance');
        setErrors(errs);
        if (errs.size > 0) { setShowValidationErrorModal(true); return false; }
        return true;
    };

    // ─── Save / Export ─────────────────────────────────────────────

    const handleQuickSave = () => save.manualSave();
    const handleSaveProject = () => save.saveAs();

    const handleSavePdf = async (printFriendly = false) => {
        if (!validateForm()) return;
        setStatusMessage('Generating PDF...'); setShowStatusModal(true);
        await new Promise(r => setTimeout(r, 50));
        try {
            const pdfTs = await addRecentProject(prepareStateForStorage(), recentInfo(data), projectTimestampRef.current ?? undefined);
            if (pdfTs) { projectTimestampRef.current = pdfTs; rememberFilePath(pdfTs, savedFilePathRef.current); }

            const result = await generateIogcPdf(data, setStatusMessage, { printFriendly });
            const blob = result.blob;
            const filename = printFriendly ? result.filename.replace(/\.pdf$/i, '_print.pdf') : result.filename;
            const pdfUrl = URL.createObjectURL(blob);
            setPdfPreview({ url: pdfUrl, filename, blob });
        } finally { setShowStatusModal(false); }
    };

    // Keyboard shortcuts
    useEffect(() => {
        const api = window.electronAPI;
        if (api?.onSaveProjectShortcut) { api.removeSaveProjectShortcutListener?.(); api.onSaveProjectShortcut(() => handleQuickSave()); }
        if (api?.onExportPdfShortcut) { api.removeExportPdfShortcutListener?.(); api.onExportPdfShortcut(() => handleSavePdf()); }
        return () => { api?.removeSaveProjectShortcutListener?.(); api?.removeExportPdfShortcutListener?.(); };
    }, [data]);

    // Project packaging — respond to Package Project… menu action
    useEffect(() => {
        const handlePackageRequest = () => {
            window.dispatchEvent(new CustomEvent('xtec-project-data-response', {
                detail: {
                    projectData: { ...data },
                    projectType: 'iogc',
                    projectName: data.projectName || 'Untitled IOGC Audit',
                    photos: [],
                },
            }));
        };
        window.addEventListener('xtec-request-project-data', handlePackageRequest);
        return () => window.removeEventListener('xtec-request-project-data', handlePackageRequest);
    }, [data]);

    const handleOpenProject = async () => {
        // @ts-ignore
        if (window.electronAPI) { const f = await openProjectFile('iogc'); if (f && await confirmReplaceWorkspace(fileNameOf(f.path))) await parseAndLoadProject(f.data, f.path); }
        else { fileInputRef.current?.click(); }
    };
    const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0]; if (!f) return;
        const text = await f.text();
        if (await confirmReplaceWorkspace(f.name)) await parseAndLoadProject(text);
        if (e.target) e.target.value = '';
    };

    // ─── Render ────────────────────────────────────────────────────

    const hasAnyInlineComments = allComments.length > 0;

    return (
        <div className="bg-gray-50 dark:bg-[#161618] min-h-screen transition-colors duration-200">
            {pdfPreview && <PdfPreviewModal url={pdfPreview.url} filename={pdfPreview.filename} onClose={() => setPdfPreview(null)} pdfBlob={pdfPreview.blob} />}
            {showStatusModal && <ActionStatusModal message={statusMessage} />}

            <div className="flex justify-center p-2 sm:p-4 lg:p-6 xl:p-8">
                <div className="flex-1 min-w-0 max-w-[1400px]">
                    {/* Toolbar — same layout as the DFR editors */}
                    <div className="sticky top-0 z-40 bg-gray-50/95 dark:bg-[#161618]/95 backdrop-blur-sm py-2.5 mb-4 border-b border-gray-200/60 dark:border-white/5">
                        <div className="flex flex-wrap justify-between items-center gap-2">
                            <button onClick={handleBack} className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 font-semibold py-2 px-4 rounded-lg inline-flex items-center gap-2 transition duration-200">
                                <ArrowLeftIcon /> <span>Home</span>
                            </button>
                            <div className="flex flex-wrap items-center justify-end gap-2">
                                {lastSavedAt && (
                                    <span className="flex items-center gap-1 text-[11px] text-gray-400 dark:text-gray-500">
                                        <svg className="w-3 h-3 text-green-500" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>
                                        <span>Saved {lastSavedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                                    </span>
                                )}
                                <button onClick={handleQuickSave} title={justSaved ? 'Saved' : 'Save (Ctrl+S)'}
                                    className={`p-2.5 rounded-lg transition-all duration-200 ${justSaved ? 'bg-green-600 hover:bg-green-700 text-white' : 'bg-[#007D8C] hover:bg-[#006b7a] text-white'}`}>
                                    {justSaved ? <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg> : <SaveIcon className="w-4 h-4" />}
                                </button>
                                <div className="relative" ref={moreMenuRef}>
                                    <button onClick={() => setShowMoreMenu(v => !v)} title="File options"
                                        className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-2 px-3 rounded-lg inline-flex items-center gap-1.5 transition duration-200">
                                        <FolderOpenIcon className="w-4 h-4" /> <span>File</span>
                                        <svg className={`w-3.5 h-3.5 text-gray-400 transition-transform duration-200 ${showMoreMenu ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
                                    </button>
                                    {showMoreMenu && (
                                        <div className="absolute right-0 top-full mt-1 z-50 bg-white dark:bg-[#1c1c1e] border border-gray-200 dark:border-[#007D8C]/20 rounded-xl shadow-xl py-1 min-w-[180px] overflow-hidden">
                                            <button onClick={() => { setShowMoreMenu(false); handleQuickSave(); }} className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <SaveIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" /> Save
                                            </button>
                                            <button onClick={() => { setShowMoreMenu(false); handleSaveProject(); }} className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <SaveIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" /> Save As…
                                            </button>
                                            <button onClick={() => { setShowMoreMenu(false); save.moveToServer(); }} title="Put this report on the server; a local copy stays on this computer for offline work"
                                                className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16V8m0 0l-3 3m3-3l3 3M6.5 19h11a4.5 4.5 0 00.9-8.91A6 6 0 006.6 9.1 5 5 0 006.5 19z"/></svg> Move to server…
                                            </button>
                                            <button onClick={() => { setShowMoreMenu(false); save.showVersionHistory(); }} title="Earlier saved versions of this report, kept on this computer"
                                                className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <svg className="w-4 h-4 shrink-0 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 2m6-2a9 9 0 11-3-6.7M21 4v4h-4"/></svg> Version history…
                                            </button>
                                            <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                            <button onClick={() => { setShowMoreMenu(false); handleSavePdf(); }} className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <DownloadIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" /> Export PDF
                                            </button>
                                            <button onClick={() => { setShowMoreMenu(false); handleSavePdf(true); }} title="Keeps the cover photo and teal bars inside the page edges, so office printers print them with an even white border" className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <DownloadIcon color="currentColor" className="w-4 h-4 shrink-0 text-gray-400" /> Export PDF for printing
                                            </button>
                                            <div className="my-1 border-t border-gray-100 dark:border-white/5" />
                                            <button onClick={() => { setShowMoreMenu(false); handleOpenProject(); }} className="w-full text-left px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-[#007D8C]/5 dark:hover:bg-[#007D8C]/10 flex items-center gap-2.5 transition-colors">
                                                <FolderOpenIcon className="w-4 h-4 shrink-0 text-gray-400" /> Open…
                                            </button>
                                        </div>
                                    )}
                                </div>
                                <input type="file" ref={fileInputRef} onChange={handleFileSelected} style={{ display: 'none' }} accept=".iogc" />
                            </div>
                        </div>
                    </div>

                    {/* Zoom */}
                    <div className="flex items-center justify-end gap-1 mb-4">
                        <button onClick={() => setZoomLevel(z => Math.max(z - 10, 70))} className="p-1.5 rounded-md bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 transition" title="Zoom out"><ZoomOutIcon className="h-4 w-4" /></button>
                        <button onClick={() => setZoomLevel(100)} className="px-2 py-1 text-xs font-medium rounded-md bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 transition min-w-[3rem]" title="Reset zoom">{zoomLevel}%</button>
                        <button onClick={() => setZoomLevel(z => Math.min(z + 10, 150))} className="p-1.5 rounded-md bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 transition" title="Zoom in"><ZoomInIcon className="h-4 w-4" /></button>
                    </div>

                    <div className="main-content space-y-8" style={{ transform: `scale(${zoomLevel / 100})`, transformOrigin: 'top left', width: `${10000 / zoomLevel}%` }}>
                        {/* Cover */}
                        <IogcCoverSection
                            cover={data.cover}
                            topLevel={data}
                            onChange={(f, v) => handleSectionChange('cover', f as string, v)}
                            onTopChange={handleTopChange}
                            onToggleArray={(f, item) => handleToggleArray('cover', f as string, item)}
                            errors={errors}
                            highlights={data.cover.highlights}
                            inlineComments={data.cover.inlineComments}
                            onHighlightsChange={(field, h) => handleSectionHighlightsChange('cover', field, h)}
                            onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('cover', field, c)}
                            onAnchorPositionsChange={handleAnchorPositionsChange}
                            hoveredCommentId={hoveredCommentId}
                            sectionKey="cover"
                        />

                        {/* Section A - only for 1st Year */}
                        {data.cover.auditType === '1st Year' && (
                            <IogcSectionAPanel
                                data={data.sectionA}
                                onChange={(f, v) => handleSectionChange('sectionA', f as string, v)}
                                onToggleArray={(f, item) => handleToggleArray('sectionA', f as string, item)}
                                highlights={data.sectionA.highlights}
                                inlineComments={data.sectionA.inlineComments}
                                onHighlightsChange={(field, h) => handleSectionHighlightsChange('sectionA', field, h)}
                                onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('sectionA', field, c)}
                                onAnchorPositionsChange={handleAnchorPositionsChange}
                                hoveredCommentId={hoveredCommentId}
                                sectionKey="a"
                            />
                        )}

                        {/* Section B */}
                        <IogcSectionBPanel
                            data={data.sectionB}
                            onChange={(f, v) => handleSectionChange('sectionB', f as string, v)}
                            onToggleArray={(f, item) => handleToggleArray('sectionB', f as string, item)}
                            highlights={data.sectionB.highlights}
                            inlineComments={data.sectionB.inlineComments}
                            onHighlightsChange={(field, h) => handleSectionHighlightsChange('sectionB', field, h)}
                            onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('sectionB', field, c)}
                            onAnchorPositionsChange={handleAnchorPositionsChange}
                            hoveredCommentId={hoveredCommentId}
                            sectionKey="b"
                        />

                        {/* Section C */}
                        <IogcSectionCPanel
                            data={data.sectionC}
                            onChange={(f, v) => handleSectionChange('sectionC', f as string, v)}
                            highlights={data.sectionC.highlights}
                            inlineComments={data.sectionC.inlineComments}
                            onHighlightsChange={(field, h) => handleSectionHighlightsChange('sectionC', field, h)}
                            onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('sectionC', field, c)}
                            onAnchorPositionsChange={handleAnchorPositionsChange}
                            hoveredCommentId={hoveredCommentId}
                            sectionKey="c"
                        />

                        {/* Section D */}
                        <IogcSectionDPanel
                            data={data.sectionD}
                            onChange={(f, v) => handleSectionChange('sectionD', f as string, v)}
                            highlights={data.sectionD.highlights}
                            inlineComments={data.sectionD.inlineComments}
                            onHighlightsChange={(field, h) => handleSectionHighlightsChange('sectionD', field, h)}
                            onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('sectionD', field, c)}
                            onAnchorPositionsChange={handleAnchorPositionsChange}
                            hoveredCommentId={hoveredCommentId}
                            sectionKey="d"
                        />

                        {/* Section E */}
                        <IogcSectionEPanel
                            data={data.sectionE}
                            onChange={(f, v) => handleSectionChange('sectionE', f as string, v)}
                            errors={errors}
                            highlights={data.sectionE.highlights}
                            inlineComments={data.sectionE.inlineComments}
                            onHighlightsChange={(field, h) => handleSectionHighlightsChange('sectionE', field, h)}
                            onInlineCommentsChange={(field, c) => handleSectionInlineCommentsChange('sectionE', field, c)}
                            onAnchorPositionsChange={handleAnchorPositionsChange}
                            hoveredCommentId={hoveredCommentId}
                            sectionKey="e"
                        />

                        {/* Section F: Attachments */}
                        <IogcSectionFPanel
                            data={data.sectionF ?? emptySectionF}
                            onChange={handleAttachmentChange}
                        />
                    </div>
                </div>

                {/* Comments rail */}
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

            {/* Modals */}
            {showValidationErrorModal && (
                <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
                    <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-xl max-w-md">
                        <h3 className="text-lg font-bold text-red-600 mb-2">Validation Error</h3>
                        <p className="text-gray-700 dark:text-gray-300 mb-4">Please fill in all required fields before exporting to PDF. Required fields are highlighted in red.</p>
                        <button onClick={() => setShowValidationErrorModal(false)} className="bg-[#007D8C] hover:bg-[#006b7a] text-white font-bold py-2 px-4 rounded-lg transition">OK</button>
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
                            (onBack)();
                        }
                    }}
                />
            )}
        </div>
    );
};

export default IogcLeaseAudit;
