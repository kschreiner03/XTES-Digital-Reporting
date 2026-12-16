// Saved per-photo corrections ("not right" / "confirm") for automatic labels.
// Stored separately from reports and logs: saved logs are never modified, automatic
// labels are never stored, and clearing this key reverts every decision.

import type { OverrideMap, OverrideDecision } from '../combinedLogUtils';

const KEY = 'xtec_flag_overrides_v1';

export const loadOverrides = (): OverrideMap => {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') as OverrideMap; } catch { return {}; }
};

export const saveOverrides = (m: OverrideMap) => {
    try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage full / unavailable: keep in memory */ }
};

/** Set (or clear, with null) one decision for one photo and category. Returns a new map. */
export const withDecision = (m: OverrideMap, identity: string, category: string, decision: OverrideDecision | null): OverrideMap => {
    const next: OverrideMap = { ...m, [identity]: { ...(m[identity] ?? {}) } };
    if (decision) next[identity][category] = decision;
    else delete next[identity][category];
    if (!Object.keys(next[identity]).length) delete next[identity];
    return next;
};

export const clearAllOverrides = () => { try { localStorage.removeItem(KEY); } catch { /* ignore */ } };
