import { dataUrlToBlob } from './db';

// Helpers for loading many photos into the as-built picker without holding
// every full-size image in memory as a base64 string.
//
// CSP note: connect-src allows blob: but not data:, so data URLs are decoded
// locally rather than fetched.

export const urlToBlob = async (url: string): Promise<Blob> => {
    if (url.startsWith('data:')) return dataUrlToBlob(url);
    return (await fetch(url)).blob();
};

export const blobToDataUrl = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });

export const hashBlob = async (blob: Blob): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-1', await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
};

/**
 * Perceptual "difference hash": shrink to 9×8 greyscale and record whether each
 * pixel is brighter than its right neighbour. The same photo re-encoded or
 * re-cropped from a PDF gives (nearly) the same 64 bits even though its bytes differ.
 */
export const dHashBlob = async (blob: Blob): Promise<string | null> => {
    try {
        const bmp = await createImageBitmap(blob, { resizeWidth: 9, resizeHeight: 8, resizeQuality: 'medium' });
        const canvas = new OffscreenCanvas(9, 8);
        const ctx = canvas.getContext('2d');
        if (!ctx) { bmp.close(); return null; }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const { data } = ctx.getImageData(0, 0, 9, 8);
        const grey = (i: number) => data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
        let bits = '';
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += grey(y * 9 + x) > grey(y * 9 + x + 1) ? '1' : '0';
        return BigInt('0b' + bits).toString(16).padStart(16, '0');
    } catch {
        return null;
    }
};

/** 32×32 greyscale thumbnail + aspect ratio, for confirming a dHash match (see photoMatch.ts). */
export const greyFingerprint = async (blob: Blob): Promise<{ fp: Uint8Array; aspect: number } | null> => {
    try {
        const full = await createImageBitmap(blob);
        const aspect = full.width / full.height;
        full.close();
        const bmp = await createImageBitmap(blob, { resizeWidth: 32, resizeHeight: 32, resizeQuality: 'high' });
        const canvas = new OffscreenCanvas(32, 32);
        const ctx = canvas.getContext('2d');
        if (!ctx) { bmp.close(); return null; }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const d = ctx.getImageData(0, 0, 32, 32).data;
        const fp = new Uint8Array(1024);
        for (let i = 0; i < 1024; i++) fp[i] = Math.round(d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114);
        return { fp, aspect };
    } catch {
        return null;
    }
};

/** Downscaled JPEG preview as a blob: URL. Falls back to null if the image can't be decoded. */
export const makeThumbnailUrl = async (blob: Blob, maxSize = 360): Promise<string | null> => {
    try {
        const probe = await createImageBitmap(blob);
        const scale = Math.min(1, maxSize / Math.max(probe.width, probe.height));
        const w = Math.max(1, Math.round(probe.width * scale));
        const h = Math.max(1, Math.round(probe.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) { probe.close(); return null; }
        ctx.drawImage(probe, 0, 0, w, h);
        probe.close();
        const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        return URL.createObjectURL(out);
    } catch {
        return null;
    }
};

export interface ImageAnalysis {
    ph: string;          // 64-bit dHash, hex
    fp: Uint8Array;      // 32×32 greyscale
    aspect: number;      // width / height
    thumbUrl: string;    // small JPEG preview (blob: URL)
}

/**
 * Decode the image ONCE and derive everything the picker needs from that one
 * bitmap (decoding a full photo is the expensive part; doing it three times per
 * photo for 100+ photos is what made large imports lag and run out of memory).
 */
export const analyzeImage = async (blob: Blob, thumbMax = 360): Promise<ImageAnalysis | null> => {
    let bmp: ImageBitmap | null = null;
    try {
        bmp = await createImageBitmap(blob);
        const aspect = bmp.width / bmp.height;

        // 64×64 high-quality reduction first; the tiny fingerprints come from that
        const mid = new OffscreenCanvas(64, 64);
        const mctx = mid.getContext('2d')!;
        mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(bmp, 0, 0, 64, 64);
        const greyOf = (w: number, h: number) => {
            const c = new OffscreenCanvas(w, h);
            const x = c.getContext('2d')!;
            x.imageSmoothingQuality = 'high';
            x.drawImage(mid, 0, 0, w, h);
            const d = x.getImageData(0, 0, w, h).data;
            const g = new Uint8Array(w * h);
            for (let i = 0; i < w * h; i++) g[i] = Math.round(d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114);
            return g;
        };
        const fp = greyOf(32, 32);
        const d9 = greyOf(9, 8);
        let bits = '';
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += d9[y * 9 + x] > d9[y * 9 + x + 1] ? '1' : '0';
        const ph = BigInt('0b' + bits).toString(16).padStart(16, '0');

        const scale = Math.min(1, thumbMax / Math.max(bmp.width, bmp.height));
        const tw = Math.max(1, Math.round(bmp.width * scale)), th = Math.max(1, Math.round(bmp.height * scale));
        const tc = new OffscreenCanvas(tw, th);
        const tctx = tc.getContext('2d')!;
        tctx.imageSmoothingQuality = 'high';
        tctx.drawImage(bmp, 0, 0, tw, th);
        const thumbUrl = URL.createObjectURL(await tc.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
        return { ph, fp, aspect, thumbUrl };
    } catch {
        return null;
    } finally {
        bmp?.close();
    }
};

/** Give the UI a chance to repaint between heavy steps. */
export const yieldToUi = () => new Promise<void>(r => setTimeout(r, 0));

/** Run async work over items with a small concurrency limit, reporting progress. */
export const mapPool = async <T, R>(
    items: T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
    onProgress?: (done: number, total: number) => void,
): Promise<R[]> => {
    const results = new Array<R>(items.length);
    let next = 0, done = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i], i);
            onProgress?.(++done, items.length);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
};

export const revokeBlobUrl = (url?: string | null) => {
    if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
};
