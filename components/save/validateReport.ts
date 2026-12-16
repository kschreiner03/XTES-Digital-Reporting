/**
 * Checks a report file's contents before it is written (Move to Server spec §1: "validate
 * the schema, required fields and photo references"). A checksum only proves the file
 * matches what was serialised — this catches a broken serialisation before it is saved.
 */
export type ReportKind = 'dfrStandard' | 'dfrSaskpower' | 'photoLog' | 'iogcLeaseAudit';

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Returns null if the report is fine, otherwise a plain-English reason. */
export function validateReport(kind: ReportKind, payload: string): string | null {
    let data: any;
    try { data = JSON.parse(payload); } catch { return 'The report data couldn’t be prepared for saving (it isn’t valid).'; }
    if (!isObj(data)) return 'The report data is empty or damaged.';

    // Required structure for each kind of report.
    if (kind === 'dfrStandard' && (!isObj(data.headerData) || !isObj(data.bodyData))) return 'The DFR is missing its header or body sections.';
    if (kind === 'photoLog' && !isObj(data.headerData)) return 'The photo log is missing its header.';
    if (kind === 'dfrSaskpower' && typeof data.date !== 'string') return 'The SaskPower DFR is missing its date field.';
    if (kind === 'iogcLeaseAudit') {
        for (const k of ['cover', 'sectionA', 'sectionB', 'sectionC', 'sectionD', 'sectionE']) {
            if (!isObj(data[k])) return `The IOGC audit is missing section ${k.replace('section', '') || k}.`;
        }
    }

    // Photo references: every photo that has a picture must carry its image data in the file.
    if (data.photosData !== undefined) {
        if (!Array.isArray(data.photosData)) return 'The photo list is damaged.';
        for (let i = 0; i < data.photosData.length; i++) {
            const p = data.photosData[i];
            if (!isObj(p)) return `Photo ${i + 1} is damaged.`;
            const url = typeof p.imageUrl === 'string' ? p.imageUrl : '';
            if (p.imageId && !url) return `Photo ${p.photoNumber || i + 1} lost its image while preparing the save. Re-attach it, then save again.`;
            if (url && !/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/i.test(url.slice(0, 200))) {
                return `Photo ${p.photoNumber || i + 1} refers to an image that isn’t stored in the report. Re-attach it, then save again.`;
            }
        }
    }
    return null;
}

/** "Same report?" — project number + report date (+ project name as a fallback). */
export function reportIdentity(payload: string): string | null {
    try {
        const d = JSON.parse(payload);
        const h = isObj(d.headerData) ? d.headerData : d;
        const date = h.date || d.cover?.auditDate || d.date || '';
        const num = String(h.projectNumber || d.projectNumber || '').trim().toLowerCase();
        const name = String(h.projectName || d.projectName || '').trim().toLowerCase();
        if (!num && !name) return null;
        return `${num}|${name}|${String(date).trim().toLowerCase()}`;
    } catch { return null; }
}
