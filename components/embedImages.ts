// Project files must carry the images themselves. Photos loaded from Recent
// Projects (IndexedDB) hold short-lived blob: URLs; writing those to a .dfr /
// .spdfr / .plog / .clog makes a file with NO photos once the app closes.
// Every file save goes through embedImagesForFile first.
import { retrieveImage, revokeImageUrl } from './db';

const cache = new Map<string, string>(); // blob: URL → data: URL (blob URLs never change content)

const blobUrlToDataUrl = async (url: string): Promise<string> => {
    const blob = await (await fetch(url)).blob();
    return await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as string);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
    });
};

export class ImageNotEmbeddableError extends Error {
    constructor(label: string) { super(`Photo ${label} couldn't be read for saving. Re-attach that photo, then save again.`); }
}

/** Returns photos whose imageUrl is a data: URL (or unchanged if it already was). Throws rather than write a broken file. */
export const embedImagesForFile = async <T extends { imageUrl?: string | null; imageId?: string; photoNumber?: string }>(photos: T[]): Promise<T[]> =>
    Promise.all(photos.map(async (p, i) => {
        const url = p.imageUrl;
        if (!url || !url.startsWith('blob:')) return p;
        let data = cache.get(url);
        if (!data) {
            try {
                data = await blobUrlToDataUrl(url);
            } catch {
                // the blob URL was revoked — reload the image from IndexedDB by its id
                const fresh = p.imageId ? await retrieveImage(p.imageId) : undefined;
                if (!fresh) throw new ImageNotEmbeddableError(p.photoNumber || String(i + 1));
                data = fresh.startsWith('blob:') ? await blobUrlToDataUrl(fresh) : fresh;
                if (fresh.startsWith('blob:')) revokeImageUrl(fresh);
            }
            cache.set(url, data);
        }
        return { ...p, imageUrl: data };
    }));

/** Photos in a loaded file whose image was saved as a dead blob: link (written by older versions). */
export const countMissingImages = (photos: { imageUrl?: string | null }[]) =>
    photos.filter(p => typeof p.imageUrl === 'string' && p.imageUrl.startsWith('blob:')).length;
