// Decides whether two photos are the same picture (for "Already in log" / "Duplicate").
//
// Measured on real DFR photos (same photo saved twice vs different photos;
// transmission-line sweeps, where shots look very alike):
//   - 64-bit dHash distance: same 0–7, different 18–45  → too close to rely on alone
//   - 32×32 grey mean abs difference: same 0.4–0.8, different 15.4+  → clear gap
// So: exact bytes always match; otherwise BOTH fingerprints must agree, and two
// photos dated on different days are never treated as the same picture (repeat
// visits to the same structure look alike but are separate records).

export interface PhotoFingerprint {
    sha?: string;          // exact bytes
    ph?: string;           // 64-bit dHash, hex
    fp?: Uint8Array;       // 32×32 greyscale
    aspect?: number;       // width / height
    day?: string;          // 'YYYY-MM-DD' or 'undated'
}

export const DHASH_MAX_DISTANCE = 10;
export const GREY_MAX_DIFF = 3;

export const hashDistance = (a: string, b: string): number => {
    let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
    while (x) { n += Number(x & 1n); x >>= 1n; }
    return n;
};

export const greyDiff = (a: Uint8Array, b: Uint8Array): number => {
    if (a.length !== b.length) return Infinity;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
};

export const isSamePhoto = (a: PhotoFingerprint, b: PhotoFingerprint): boolean => {
    if (a.sha && b.sha && a.sha === b.sha) return true;
    if (a.day && b.day && a.day !== 'undated' && b.day !== 'undated' && a.day !== b.day) return false;
    if (a.aspect && b.aspect && Math.abs(a.aspect - b.aspect) / Math.max(a.aspect, b.aspect) > 0.03) return false;
    if (!a.ph || !b.ph || !a.fp || !b.fp) return false;
    return hashDistance(a.ph, b.ph) <= DHASH_MAX_DISTANCE && greyDiff(a.fp, b.fp) <= GREY_MAX_DIFF;
};
