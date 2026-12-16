import { describe, it, expect } from 'vitest';
import { validateReport, reportIdentity } from './validateReport';

const img = 'data:image/jpeg;base64,' + 'A'.repeat(64);
const dfr = (photos: any[] = []) => JSON.stringify({ headerData: { projectName: 'P', projectNumber: '99001', date: 'December 16, 2026' }, bodyData: {}, photosData: photos });

describe('validateReport', () => {
    it('accepts complete reports of each kind', () => {
        expect(validateReport('dfrStandard', dfr([{ imageUrl: img }, { imageUrl: '' }]))).toBeNull(); // empty photo slot is fine
        expect(validateReport('photoLog', JSON.stringify({ headerData: {}, photosData: [] }))).toBeNull();
        expect(validateReport('dfrSaskpower', JSON.stringify({ date: '2026-12-16', photosData: [] }))).toBeNull();
        expect(validateReport('iogcLeaseAudit', JSON.stringify({ cover: {}, sectionA: {}, sectionB: {}, sectionC: {}, sectionD: {}, sectionE: {} }))).toBeNull();
    });
    it('rejects damaged or incomplete data', () => {
        expect(validateReport('dfrStandard', '{oops')).toMatch(/isn’t valid/);
        expect(validateReport('dfrStandard', JSON.stringify({ headerData: {} }))).toMatch(/header or body/);
        expect(validateReport('iogcLeaseAudit', JSON.stringify({ cover: {} }))).toMatch(/missing section/);
        expect(validateReport('photoLog', JSON.stringify({ headerData: {}, photosData: {} }))).toMatch(/photo list/);
    });
    it('rejects photos whose image is not stored in the report', () => {
        expect(validateReport('dfrStandard', dfr([{ photoNumber: '3', imageId: 'abc', imageUrl: '' }]))).toMatch(/Photo 3 lost its image/);
        expect(validateReport('dfrStandard', dfr([{ photoNumber: '4', imageUrl: 'blob:http://x/1' }]))).toMatch(/Photo 4 refers to an image/);
    });
});

describe('reportIdentity', () => {
    it('same project and date → same report; another day → different', () => {
        const a = dfr([{ imageUrl: img }]);
        const b = JSON.stringify({ headerData: { projectName: 'P', projectNumber: '99001', date: 'December 16, 2026' }, bodyData: { x: 1 } });
        const c = JSON.stringify({ headerData: { projectName: 'P', projectNumber: '99001', date: 'December 17, 2026' }, bodyData: {} });
        expect(reportIdentity(a)).toBe(reportIdentity(b));
        expect(reportIdentity(a)).not.toBe(reportIdentity(c));
        expect(reportIdentity('{}')).toBeNull();
    });
});
