import { describe, it, expect } from 'vitest';
import { isSamePhoto, hashDistance, greyDiff, type PhotoFingerprint } from './photoMatch';

const grey = (base: number, noise = 0) => Uint8Array.from({ length: 1024 }, (_, i) => Math.max(0, Math.min(255, base + (i % 7) * 10 + (i % 2 ? noise : -noise))));
const flipBits = (hex: string, n: number) => (BigInt('0x' + hex) ^ ((1n << BigInt(n)) - 1n)).toString(16).padStart(16, '0');

const photo = (over: Partial<PhotoFingerprint> = {}): PhotoFingerprint => ({
    sha: 'aaa', ph: '0f0f0f0f0f0f0f0f', fp: grey(100), aspect: 4 / 3, day: '2026-07-29', ...over,
});

describe('photoMatch helpers', () => {
    it('measures hash and grey distances', () => {
        expect(hashDistance('0f0f0f0f0f0f0f0f', flipBits('0f0f0f0f0f0f0f0f', 7))).toBe(7);
        expect(greyDiff(grey(100), grey(100))).toBe(0);
        expect(greyDiff(grey(100), grey(120))).toBe(20);
    });
});

describe('isSamePhoto', () => {
    it('matches identical files', () => {
        expect(isSamePhoto(photo(), photo())).toBe(true);
    });

    it('matches the same photo re-encoded (e.g. cropped from a PDF): small hash drift, grey diff < 1', () => {
        const reencoded = photo({ sha: 'bbb', ph: flipBits('0f0f0f0f0f0f0f0f', 7), fp: grey(100, 1) });
        expect(isSamePhoto(photo(), reencoded)).toBe(true);
    });

    it('does NOT match look-alike sweep photos: hash close but picture differs (grey diff ≥ 15)', () => {
        const lookAlike = photo({ sha: 'ccc', ph: flipBits('0f0f0f0f0f0f0f0f', 8), fp: grey(115) });
        expect(isSamePhoto(photo(), lookAlike)).toBe(false);
    });

    it('does NOT match photos dated on different days, even if they look identical', () => {
        const revisit = photo({ sha: 'ddd', day: '2026-07-30' });
        expect(isSamePhoto(photo(), revisit)).toBe(false);
    });

    it('still matches when one side is undated', () => {
        expect(isSamePhoto(photo(), photo({ sha: 'eee', day: 'undated' }))).toBe(true);
    });

    it('does NOT match different shapes (portrait vs landscape)', () => {
        expect(isSamePhoto(photo(), photo({ sha: 'fff', aspect: 3 / 4 }))).toBe(false);
    });

    it('needs both fingerprints when the bytes differ', () => {
        expect(isSamePhoto(photo(), photo({ sha: 'ggg', fp: undefined }))).toBe(false);
    });
});
