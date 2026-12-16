import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { CloseIcon, ArrowsPointingOutIcon } from './icons';
import { Bird, Droplet, Wrench, ShieldAlert, Mountain, Waves, Landmark, FileWarning, Highlighter, Flag, Feather, CirclePause, CircleHelp, Sprout, Fish, PawPrint, Truck, Fence, Egg, Search, Plus, Bomb, Axe, Droplets, SlidersHorizontal, ChevronDown, Check, type LucideIcon } from 'lucide-react';
import {
    type SourceReport, type BrowserPhoto, type DaySummary, type FlagHit, type PickerFilter, type OverrideMap,
    groupByDay, formatDayLabel, getFlagCategory, FLAG_CATEGORIES, HIGHLIGHT_CATEGORY, TOPIC_CATEGORIES, sortPhotosByDate,
    effectiveLabels, photoMatches, dayMatches, reportTextMatches, emptyFilter, filterActive,
    PHOTO_ORDERS, type PhotoOrder,
} from './combinedLogUtils';
import { loadOverrides, saveOverrides, withDecision } from './flagging/overrides';

interface Props {
    reports: SourceReport[];
    onClose: () => void;
    onImport: (photos: BrowserPhoto[], order: PhotoOrder) => void | Promise<void>;
    /** Load more reports into this picker (what's ticked stays ticked). */
    onAddReports?: (source: 'files' | 'recent') => void;
}

type Tab = 'summary' | 'gallery';
type Size = 'sm' | 'md' | 'lg';

const SIZE_CLASS: Record<Size, string> = {
    sm: 'grid-cols-[repeat(auto-fill,minmax(110px,1fr))]',
    md: 'grid-cols-[repeat(auto-fill,minmax(170px,1fr))]',
    lg: 'grid-cols-[repeat(auto-fill,minmax(260px,1fr))]',
};

const ALL_CATEGORIES = [...FLAG_CATEGORIES, HIGHLIGHT_CATEGORY];

const uniqueCategories = (flags: FlagHit[]) => [...new Set(flags.map(f => f.category))];

// ─── Event tag tokens ────────────────────────────────────────────────────────
// Same tint recipe as the project status badges (ProjectsView STATUS_CONFIG):
// bg-*-100 / text-*-800, dark: bg-*-900/40 / text-*-300, rounded-md.
const EVENT_STYLE: Record<string, { icon: LucideIcon; tint: string; ink: string }> = {
    wildlife:   { icon: Bird,        tint: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300', ink: 'text-emerald-600 dark:text-emerald-400' },
    sar:        { icon: Feather,     tint: 'bg-lime-100 text-lime-800 dark:bg-lime-900/40 dark:text-lime-300',             ink: 'text-lime-600 dark:text-lime-400' },
    spill:      { icon: Droplet,     tint: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',                 ink: 'text-red-600 dark:text-red-400' },
    equipment:  { icon: Wrench,      tint: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',     ink: 'text-orange-600 dark:text-orange-400' },
    safety:     { icon: ShieldAlert, tint: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300',             ink: 'text-rose-600 dark:text-rose-400' },
    erosion:    { icon: Mountain,    tint: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',         ink: 'text-amber-600 dark:text-amber-400' },
    water:      { icon: Waves,       tint: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',                 ink: 'text-sky-600 dark:text-sky-400' },
    heritage:   { icon: Landmark,    tint: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',     ink: 'text-violet-600 dark:text-violet-400' },
    compliance: { icon: FileWarning, tint: 'bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-900/40 dark:text-fuchsia-300', ink: 'text-fuchsia-600 dark:text-fuchsia-400' },
    stoppage:   { icon: CirclePause, tint: 'bg-slate-200 text-slate-800 dark:bg-slate-700/60 dark:text-slate-200',         ink: 'text-slate-600 dark:text-slate-300' },
    highlight:  { icon: Highlighter, tint: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',     ink: 'text-yellow-600 dark:text-yellow-400' },
    review:     { icon: CircleHelp,  tint: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-300 dark:bg-amber-900/20 dark:text-amber-300 dark:ring-amber-700', ink: 'text-amber-600 dark:text-amber-400' },
};

// Subjects describe what a photo shows; neutral styling so they never read as alerts.
const SUBJECT_ICON: Record<string, LucideIcon> = {
    wetland: Sprout, watercourse: Waves, nest: Egg, wildlife: PawPrint, fish: Fish, equipment: Truck, controls: Fence,
    dewatering: Droplets, blasting: Bomb, slashing: Axe,
};
const topicLabel = (id: string) => TOPIC_CATEGORIES.find(t => t.id === id)?.label ?? id;
const isTagTopic = (id: string) => !!TOPIC_CATEGORIES.find(t => t.id === id)?.tag;

/** Topic tag: neutral (never reads as a problem). */
const TopicTag: React.FC<{ id: string; count?: number }> = ({ id, count }) => {
    const Icon = SUBJECT_ICON[id] ?? Flag;
    return (
        <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${SUBJECT_TINT}`}>
            <Icon className="w-3 h-3" strokeWidth={2.25} aria-hidden />{topicLabel(id)}
            {count && count > 1 ? <span className="opacity-60">{count}</span> : null}
        </span>
    );
};
const SUBJECT_TINT = 'bg-gray-100 text-gray-700 dark:bg-white/10 dark:text-gray-200';
/** "Why flagged?" text with the matched phrase emphasised. */
const Why: React.FC<{ f: FlagHit }> = ({ f }) => (
    <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
        <span className="font-semibold">Why:</span> {f.matched ? <><mark className="bg-transparent text-gray-700 dark:text-gray-200 font-semibold">“{f.matched}”</mark> — </> : null}
        {f.reason ?? 'matched a rule'}{f.affects?.length ? ` · affects ${f.affects.join(', ')}` : ''}
        {f.status === 'corrective' ? ' · corrective action' : ''}
    </p>
);
const eventStyle = (id: string) => EVENT_STYLE[id] ?? EVENT_STYLE.highlight;

/** Labelled tag: icon + text. Used in headers and the preview panel. */
const EventTag: React.FC<{ category: string; count?: number }> = ({ category, count }) => {
    const { icon: Icon, tint } = eventStyle(category);
    return (
        <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${tint}`}>
            <Icon className="w-3 h-3" strokeWidth={2.25} aria-hidden />
            {getFlagCategory(category).label}
            {count && count > 1 ? <span className="opacity-60 font-medium">{count}</span> : null}
        </span>
    );
};

/** Icon-only tile for tight spaces: day list, thumbnails, summary bullets. */
const EventIcon: React.FC<{ category: string; count?: number; size?: 'sm' | 'md'; className?: string }> = ({ category, count, size = 'sm', className = '' }) => {
    const { icon: Icon, tint } = eventStyle(category);
    const label = getFlagCategory(category).label + (count && count > 1 ? ` (${count})` : '');
    return (
        <span title={label} aria-label={label} role="img"
            className={`relative inline-flex items-center justify-center rounded-md flex-shrink-0 ${size === 'md' ? 'w-6 h-6' : 'w-5 h-5'} ${tint} ${className}`}>
            <Icon className={size === 'md' ? 'w-3.5 h-3.5' : 'w-3 h-3'} strokeWidth={2.25} aria-hidden />
            {count && count > 1 ? (
                <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-gray-700 dark:bg-gray-200 text-white dark:text-gray-900 text-[9px] font-bold leading-[14px] text-center">{count}</span>
            ) : null}
        </span>
    );
};

const CheckBadge: React.FC<{ checked: boolean }> = ({ checked }) => (
    <span className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-full border-2 flex items-center justify-center shadow transition-colors ${checked ? 'bg-[#007D8C] border-[#007D8C]' : 'bg-white/80 border-white'}`}>
        {checked && <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" strokeWidth={3} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>}
    </span>
);

const IMPORT_ORDER_KEY = 'xtec_import_order';

const FilterRow: React.FC<{ on: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number }> = ({ on, onClick, icon, label, count }) => (
    <button onClick={onClick} role="menuitemcheckbox" aria-checked={on}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-white/5">
        <span className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-[#007D8C] border-[#007D8C]' : 'border-gray-300 dark:border-white/20'}`}>
            {on && <Check className="w-3 h-3 text-white" strokeWidth={3} aria-hidden />}
        </span>
        {icon}<span className="flex-1">{label}</span>
        {count ? <span className="text-xs text-gray-400">{count}</span> : null}
    </button>
);

const AsBuiltPhotoBrowser: React.FC<Props> = ({ reports, onClose, onImport, onAddReports }) => {
    const days = useMemo(() => groupByDay(reports), [reports]);
    const allPhotos = useMemo(() => days.flatMap(d => d.photos), [days]);
    const dupCount = useMemo(() => allPhotos.filter(p => p.duplicateOf).length, [allPhotos]);

    const [tab, setTab] = useState<Tab>('summary');
    const [size, setSize] = useState<Size>('md');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [filter, setFilter] = useState<PickerFilter>(emptyFilter);
    const [overrides, setOverrides] = useState<OverrideMap>(loadOverrides);
    const decide = (p: BrowserPhoto, category: string, decision: 'dismissed' | 'confirmed' | null) =>
        setOverrides(prev => { const next = withDecision(prev, p.identity, category, decision); saveOverrides(next); return next; });
    const labelsOf = useCallback((p: BrowserPhoto) => effectiveLabels(p, overrides), [overrides]);
    const toggleIn = (key: 'categories' | 'topics', id: string) =>
        setFilter(prev => { const n = new Set(prev[key]); n.has(id) ? n.delete(id) : n.add(id); return { ...prev, [key]: n }; });
    const active = filterActive(filter);
    const [filterOpen, setFilterOpen] = useState(false);
    const [addOpen, setAddOpen] = useState(false);
    const pickedCount = filter.categories.size + filter.topics.size + (filter.review ? 1 : 0);
    const [activeDay, setActiveDay] = useState<string | null>(days[0]?.key ?? null);
    const [preview, setPreview] = useState<BrowserPhoto | null>(null);
    const [expandedNotes, setExpandedNotes] = useState<Set<string>>(new Set());
    const scrollRef = useRef<HTMLDivElement>(null);
    const pendingScroll = useRef<string | null>(null);

    // Alerts for a day = its report text + each photo's own (corrected) labels
    const dayAlerts = useCallback((d: DaySummary) => [...d.reportFlags, ...d.photos.flatMap(p => labelsOf(p).flags)], [labelsOf]);
    const dayReview = useCallback((d: DaySummary) => [...d.reportReview, ...d.photos.flatMap(p => labelsOf(p).review)], [labelsOf]);

    const presentCats = useMemo(() => {
        const ids = new Set(days.flatMap(d => [...dayAlerts(d), ...dayReview(d)].map(f => f.category)));
        return ALL_CATEGORIES.filter(c => ids.has(c.id) && c.id !== 'highlight');
    }, [days, dayAlerts, dayReview]);
    const reviewCount = useMemo(() => days.reduce((n, d) => n + dayReview(d).length, 0), [days, dayReview]);
    const presentTopics = useMemo(() => {
        const ids = new Set(allPhotos.flatMap(p => p.topics));
        return TOPIC_CATEGORIES.filter(t => ids.has(t.id));
    }, [allPhotos]);

    const visibleDays = useMemo(() => days.filter(d => dayMatches(d, filter, overrides)), [days, filter, overrides]);
    // Photo-level filtering: only a photo's OWN labels decide whether it shows
    const photosFor = (d: DaySummary) => (active ? d.photos.filter(p => photoMatches(p, filter, overrides)) : d.photos);

    const toggle = useCallback((key: string) => {
        setSelected(prev => {
            const next = new Set(prev);
            next.has(key) ? next.delete(key) : next.add(key);
            return next;
        });
    }, []);

    const setDaySelected = (day: DaySummary, on: boolean) => {
        setSelected(prev => {
            const next = new Set(prev);
            day.photos.forEach(p => on ? (!p.duplicateOf && next.add(p.key)) : next.delete(p.key));
            return next;
        });
    };

    const scrollToDay = (key: string) => {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-day="${key}"]`);
        if (el && scrollRef.current) {
            scrollRef.current.scrollTo({ top: el.offsetTop - 8, behavior: 'smooth' });
        }
    };

    const jumpTo = (key: string, targetTab?: Tab) => {
        setActiveDay(key);
        if (targetTab && targetTab !== tab) {
            pendingScroll.current = key;
            setTab(targetTab);
        } else {
            scrollToDay(key);
        }
    };

    useEffect(() => {
        if (pendingScroll.current) {
            const key = pendingScroll.current;
            pendingScroll.current = null;
            requestAnimationFrame(() => scrollToDay(key));
        }
    }, [tab]);

    // Track which day is in view so the sidebar follows scrolling.
    const handleScroll = () => {
        const root = scrollRef.current;
        if (!root) return;
        const sections = root.querySelectorAll<HTMLElement>('[data-day]');
        let current: string | null = null;
        for (const s of sections) {
            if (s.offsetTop - root.scrollTop <= 80) current = s.dataset.day!;
            else break;
        }
        if (current && current !== activeDay) setActiveDay(current);
    };

    // Keyboard: Esc closes preview / browser, arrows step through preview.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            // A window opened over the picker (e.g. Recent Projects) handles its own keys.
            if (document.querySelector('[data-over-picker]')) return;
            if (e.key === 'Escape') { preview ? setPreview(null) : onClose(); }
            if (!preview) return;
            const idx = allPhotos.findIndex(p => p.key === preview.key);
            if (e.key === 'ArrowRight' && idx < allPhotos.length - 1) setPreview(allPhotos[idx + 1]);
            if (e.key === 'ArrowLeft' && idx > 0) setPreview(allPhotos[idx - 1]);
            if (e.key === ' ') { e.preventDefault(); toggle(preview.key); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [preview, allPhotos, onClose, toggle]);

    const [order, setOrder] = useState<PhotoOrder>(() => {
        try { const v = localStorage.getItem(IMPORT_ORDER_KEY) as PhotoOrder | null; return PHOTO_ORDERS.some(o => o.id === v) ? v! : 'date'; } catch { return 'date'; }
    });
    const chooseOrder = (o: PhotoOrder) => { setOrder(o); try { localStorage.setItem(IMPORT_ORDER_KEY, o); } catch { /* ignore */ } };

    // One click = one import: a quick double-click used to add every photo twice.
    const [importing, setImporting] = useState(false);
    const importingRef = useRef(false);
    const handleImport = async () => {
        if (importingRef.current) return;
        importingRef.current = true;
        setImporting(true);
        const picked = sortPhotosByDate(allPhotos.filter(p => selected.has(p.key)));
        try { await onImport(picked, order); }
        finally { importingRef.current = false; setImporting(false); }
    };

    const renderThumb = (p: BrowserPhoto, thumbSize: Size = size) => {
        const checked = selected.has(p.key);
        const lab = labelsOf(p);
        const photoCats = uniqueCategories(lab.flags);
        const needsReview = lab.review.length > 0;
        return (
            <div
                key={p.key}
                onClick={() => toggle(p.key)}
                className={`group relative rounded-lg overflow-hidden cursor-pointer bg-gray-100 dark:bg-white/5 ring-2 transition-all ${checked ? 'ring-[#007D8C]' : 'ring-transparent hover:ring-gray-300 dark:hover:ring-white/20'}`}
                title={p.description || undefined}
            >
                <div className="aspect-[4/3] bg-gray-200 dark:bg-black/40">
                    {(p.thumbUrl || p.imageUrl)
                        ? <img src={p.thumbUrl || p.imageUrl!} alt={p.description} loading="lazy" decoding="async" draggable={false} className={`w-full h-full ${p.isMap ? 'object-contain' : 'object-cover'} ${p.duplicateOf && !checked ? 'opacity-40' : ''}`} />
                        : <div className="w-full h-full flex items-center justify-center text-xs text-gray-400">No image</div>}
                </div>
                <CheckBadge checked={checked} />
                {p.duplicateOf && (
                    <span className="absolute bottom-1/4 left-1/2 -translate-x-1/2 rounded-md bg-gray-900/80 text-white text-[10px] font-semibold px-1.5 py-0.5 whitespace-nowrap pointer-events-none">
                        {p.duplicateOf === 'log' ? 'Already in log' : 'Duplicate'}
                    </span>
                )}
                <button
                    onClick={(e) => { e.stopPropagation(); setPreview(p); }}
                    className="absolute top-1.5 right-1.5 p-1 rounded-md bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Preview"
                >
                    <ArrowsPointingOutIcon className="w-4 h-4" />
                </button>
                {(photoCats.length > 0 || needsReview) && (() => {
                    const icons = [...photoCats, ...(needsReview ? ['review'] : [])];
                    return (
                        <div className="absolute left-1.5 flex gap-1" style={{ top: 'calc(75% - 1.6rem)' }}>
                            {icons.slice(0, 2).map(c => <EventIcon key={c} category={c} className="shadow-sm ring-1 ring-white/70 dark:ring-black/40" />)}
                            {icons.length > 2 && <span className="h-5 px-1 rounded-md bg-white/90 dark:bg-black/60 text-[10px] font-bold text-gray-700 dark:text-gray-200 leading-5 shadow-sm">+{icons.length - 2}</span>}
                        </div>
                    );
                })()}
                {thumbSize !== 'sm' && (
                    <div className="px-2 py-1.5 text-[11px] leading-snug">
                        <p className="font-semibold text-gray-700 dark:text-gray-200 truncate">{p.isMap ? (p.photoNumber || 'Map') : `#${p.photoNumber}`} · {p.sourceName}</p>
                        {thumbSize === 'lg'
                            ? <p className="text-gray-500 dark:text-gray-400 line-clamp-3">{p.description}</p>
                            : <p className="text-gray-500 dark:text-gray-400 truncate">{p.description}</p>}
                    </div>
                )}
            </div>
        );
    };

    const renderDayHeader = (day: DaySummary, sticky = false) => {
        const nSel = day.photos.filter(p => selected.has(p.key)).length;
        const selectable = day.photos.filter(p => !p.duplicateOf);
        const allOn = selectable.length > 0 && selectable.every(p => selected.has(p.key));
        return (
            <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 ${sticky ? 'sticky top-0 z-10 bg-white/95 dark:bg-[#1c1c1e]/95 backdrop-blur-sm' : ''}`}>
                <h3 className="text-base font-bold text-gray-800 dark:text-white">{formatDayLabel(day.key)}</h3>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                    {day.photos.length} photo{day.photos.length === 1 ? '' : 's'}{nSel > 0 ? ` · ${nSel} selected` : ''}
                </span>
                <div className="flex flex-wrap gap-1">
                    {uniqueCategories(dayAlerts(day)).map(c => <EventTag key={c} category={c} count={dayAlerts(day).filter(f => f.category === c).length} />)}
                    {dayReview(day).length > 0 && <EventTag category="review" count={dayReview(day).length} />}
                </div>
                {day.photos.length > 0 && (
                    <button
                        onClick={() => setDaySelected(day, !allOn)}
                        className="ml-auto text-xs font-semibold text-[#007D8C] hover:underline"
                    >
                        {allOn ? 'Deselect day' : 'Select all for day'}
                    </button>
                )}
            </div>
        );
    };

    const renderSummaryDay = (day: DaySummary) => {
        const reportFlags = [...dayAlerts(day), ...dayReview(day).map(r => ({ ...r, category: r.category, _review: true } as FlagHit & { _review?: boolean }))];
        const textOnly = active && photosFor(day).length === 0 && reportTextMatches(day, filter).length > 0;
        const notesOpen = expandedNotes.has(day.key);
        const reportsWithNotes = day.reports.filter(r => r.sections.length > 0);
        return (
            <section key={day.key} data-day={day.key} className={`rounded-xl border p-4 mb-4 transition-colors ${activeDay === day.key ? 'border-[#007D8C]/50 bg-[#007D8C]/[0.03]' : 'border-gray-200 dark:border-white/10'}`}>
                {renderDayHeader(day)}
                <p className="text-xs text-gray-400 dark:text-gray-500 mb-2 truncate">
                    {day.reports.map(r => r.name).join(' · ') || 'Photos only'}
                </p>

                {reportFlags.length > 0 ? (
                    <ul className="divide-y divide-gray-100 dark:divide-white/5 mb-3 rounded-lg border border-gray-100 dark:border-white/5">
                        {reportFlags.map((f, i) => {
                            const isReview = (f as { _review?: boolean })._review;
                            return (
                                <li key={i} className="flex gap-3 px-3 py-2">
                                    <EventIcon category={isReview ? 'review' : f.category} size="md" className="mt-0.5" />
                                    <div className="min-w-0">
                                        <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                                            {isReview ? `Needs review · ${getFlagCategory(f.category).label}` : getFlagCategory(f.category).label}
                                            <span className="font-normal normal-case tracking-normal"> · {/^(?:Photo|Map)\b/.test(f.source) ? f.source : 'report text'}</span>
                                        </p>
                                        <p className="text-sm text-gray-700 dark:text-gray-200">{f.sentence}</p>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="text-sm text-gray-400 dark:text-gray-500 mb-3">Nothing flagged.</p>
                )}

                {reportsWithNotes.length > 0 && (
                    <div className="mb-3">
                        <button
                            onClick={() => setExpandedNotes(prev => { const n = new Set(prev); n.has(day.key) ? n.delete(day.key) : n.add(day.key); return n; })}
                            className="text-xs font-semibold text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
                        >
                            {notesOpen ? '▾ Hide full DFR notes' : '▸ Show full DFR notes'}
                        </button>
                        {notesOpen && reportsWithNotes.map((r, ri) => (
                            <div key={ri} className="mt-2 pl-3 border-l-2 border-gray-200 dark:border-white/10 space-y-2">
                                {r.sections.map((s, si) => (
                                    <div key={si}>
                                        <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400">{s.label}</p>
                                        <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-line">{s.text}</p>
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                )}

                {textOnly && (
                    <p className="text-xs text-gray-500 dark:text-gray-400 italic mb-2">The report text mentions this, but no photo on this day is tagged with it.</p>
                )}
                {photosFor(day).length > 0 && (
                    <>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                            {photosFor(day).map(p => <div key={p.key} className="w-32 flex-shrink-0">{renderThumb(p, 'sm')}</div>)}
                        </div>
                        <button onClick={() => jumpTo(day.key, 'gallery')} className="mt-2 text-xs font-semibold text-[#007D8C] hover:underline">
                            Open day in gallery →
                        </button>
                    </>
                )}
            </section>
        );
    };

    const previewIdx = preview ? allPhotos.findIndex(p => p.key === preview.key) : -1;

    /** Labels from this photo's own text, why they were given, and the person's corrections. */
    const renderWhyPanel = (p: BrowserPhoto) => {
        const o = overrides[p.identity] ?? {};
        const items: { f: FlagHit; review: boolean }[] = [...p.flags.map(f => ({ f, review: false })), ...p.review.map(f => ({ f, review: true }))];
        const btn = 'text-[11px] font-semibold px-2 py-0.5 rounded-md border';
        return (
            <div className="flex flex-col gap-2 border-t border-gray-100 dark:border-white/10 pt-2">
                <p className="text-[10px] font-semibold uppercase tracking-widest text-gray-400">Why flagged?</p>
                {items.length === 0 && <p className="text-xs text-gray-400 italic">No events in this photo's description.</p>}
                {items.map(({ f, review }, i) => {
                    const decision = o[f.category];
                    const dismissed = decision === 'dismissed';
                    return (
                        <div key={i} className={`rounded-md p-2 bg-gray-50 dark:bg-white/5 ${dismissed ? 'opacity-50' : ''}`}>
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <EventTag category={review && decision !== 'confirmed' ? 'review' : f.category} />
                                {review && <span className="text-[11px] text-gray-500">{getFlagCategory(f.category).label}</span>}
                                {dismissed && <span className="text-[11px] text-gray-500">· marked not right</span>}
                                {decision === 'confirmed' && <span className="text-[11px] text-gray-500">· confirmed by you</span>}
                            </div>
                            <Why f={f} />
                            <div className="flex gap-1.5 mt-1.5">
                                {decision
                                    ? <button className={`${btn} border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300`} onClick={() => decide(p, f.category, null)}>Undo</button>
                                    : <>
                                        {review && <button className={`${btn} border-[#007D8C] text-[#007D8C]`} onClick={() => decide(p, f.category, 'confirmed')}>Confirm</button>}
                                        <button className={`${btn} border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300`} onClick={() => decide(p, f.category, 'dismissed')}>{review ? 'Dismiss' : 'Not right'}</button>
                                    </>}
                            </div>
                        </div>
                    );
                })}
                {p.topics.some(isTagTopic) && (
                    <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] font-semibold uppercase tracking-widest text-gray-400 mr-1">Tagged</span>
                        {p.topics.filter(isTagTopic).map(t => <TopicTag key={t} id={t} />)}
                    </div>
                )}
                <p className="text-[10px] text-gray-400">Based on this photo's description. Corrections are saved on this computer.</p>
            </div>
        );
    };

    return (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white dark:bg-[#1c1c1e] rounded-2xl shadow-2xl w-full h-full max-w-[1500px] flex flex-col overflow-hidden">
                {/* Top bar */}
                <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b border-gray-200 dark:border-white/10">
                    <div className="mr-2">
                        <h2 className="text-lg font-bold text-gray-800 dark:text-white leading-tight">Select Photos for As-Built</h2>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{allPhotos.length} photos over {days.length} day{days.length === 1 ? '' : 's'}{dupCount > 0 ? ` · ${dupCount} already in log` : ''}</p>
                    </div>
                    <div className="inline-flex rounded-lg bg-gray-100 dark:bg-white/5 p-0.5">
                        {(['summary', 'gallery'] as Tab[]).map(t => (
                            <button key={t} onClick={() => { if (activeDay) pendingScroll.current = activeDay; setTab(t); }}
                                className={`px-3 py-1.5 text-sm font-semibold rounded-md transition-colors ${tab === t ? 'bg-white dark:bg-[#2a2a2e] text-[#007D8C] shadow-sm' : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'}`}>
                                {t === 'summary' ? 'By Day' : 'Gallery'}
                            </button>
                        ))}
                    </div>
                    {tab === 'gallery' && (
                        <div className="inline-flex rounded-lg bg-gray-100 dark:bg-white/5 p-0.5" title="Thumbnail size">
                            {(['sm', 'md', 'lg'] as Size[]).map(s => (
                                <button key={s} onClick={() => setSize(s)}
                                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-md ${size === s ? 'bg-white dark:bg-[#2a2a2e] text-[#007D8C] shadow-sm' : 'text-gray-500'}`}>
                                    {s === 'sm' ? 'S' : s === 'md' ? 'M' : 'L'}
                                </button>
                            ))}
                        </div>
                    )}
                    {onAddReports && (
                        <div className="relative">
                            <button onClick={() => setAddOpen(o => !o)} aria-expanded={addOpen} title="Bring in more reports without losing what you've selected"
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#007D8C] text-[#007D8C] px-3 py-1.5 text-sm font-semibold hover:bg-[#007D8C]/10">
                                <Plus className="w-4 h-4" aria-hidden /> Add reports <ChevronDown className="w-3.5 h-3.5" aria-hidden />
                            </button>
                            {addOpen && (
                                <>
                                    <div className="fixed inset-0 z-20" onClick={() => setAddOpen(false)} />
                                    <div role="menu" className="absolute left-0 top-full mt-1 z-30 w-60 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#2a2a2e] shadow-xl py-1">
                                        <button role="menuitem" onClick={() => { setAddOpen(false); onAddReports('files'); }}
                                            className="w-full text-left px-3 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/5">From files (PDFs or project files)…</button>
                                        <button role="menuitem" onClick={() => { setAddOpen(false); onAddReports('recent'); }}
                                            className="w-full text-left px-3 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/5">From Recent Projects…</button>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                    <div className="ml-auto flex items-center gap-2">
                        <button onClick={() => setSelected(new Set(allPhotos.filter(p => !p.duplicateOf).map(p => p.key)))} title="Selects every photo except ones already in the log or duplicated" className="text-sm font-semibold text-gray-600 dark:text-gray-300 hover:text-[#007D8C] px-2">Select all</button>
                        <button onClick={() => setSelected(new Set())} className="text-sm font-semibold text-gray-600 dark:text-gray-300 hover:text-[#007D8C] px-2">Clear</button>
                        <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"><CloseIcon /></button>
                    </div>
                </div>

                {/* Filters: one row. A photo shows only if ITS OWN description matches. */}
                {allPhotos.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 px-5 py-2 border-b border-gray-100 dark:border-white/5">
                        <label className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 dark:border-white/10 px-2 py-1.5 bg-white dark:bg-white/5">
                            <Search className="w-3.5 h-3.5 text-gray-400" aria-hidden />
                            <input value={filter.query} onChange={e => setFilter(f => ({ ...f, query: e.target.value }))} placeholder="Search descriptions…"
                                className="bg-transparent outline-none text-sm w-56 text-gray-700 dark:text-gray-200 placeholder:text-gray-400" />
                        </label>
                        {(presentCats.length > 0 || reviewCount > 0) && (
                            <button onClick={() => setFilter(f => ({ ...f, anyEvent: !f.anyEvent }))} aria-pressed={filter.anyEvent}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-semibold transition-colors ${filter.anyEvent ? 'bg-[#007D8C] border-[#007D8C] text-white' : 'border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                                <Flag className="w-3.5 h-3.5" strokeWidth={2.25} aria-hidden /> Flagged only
                            </button>
                        )}
                        {(presentCats.length > 0 || presentTopics.length > 0 || reviewCount > 0) && (
                            <div className="relative">
                                <button onClick={() => setFilterOpen(o => !o)} aria-expanded={filterOpen}
                                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-semibold transition-colors ${pickedCount > 0 ? 'border-[#007D8C] text-[#007D8C]' : 'border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                                    <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden /> Filter{pickedCount > 0 ? ` (${pickedCount})` : ''}
                                    <ChevronDown className="w-3.5 h-3.5" aria-hidden />
                                </button>
                                {filterOpen && (
                                    <>
                                        <div className="fixed inset-0 z-20" onClick={() => setFilterOpen(false)} />
                                        <div role="menu" className="absolute left-0 top-full mt-1 z-30 w-64 max-h-[60vh] overflow-y-auto rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#2a2a2e] shadow-xl py-1">
                                            {reviewCount > 0 && (
                                                <FilterRow on={filter.review} onClick={() => setFilter(f => ({ ...f, review: !f.review }))}
                                                    icon={<CircleHelp className="w-3.5 h-3.5 text-amber-500" aria-hidden />} label="Needs review" count={reviewCount} />
                                            )}
                                            {presentCats.length > 0 && <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-gray-400">Events</p>}
                                            {presentCats.map(c => {
                                                const { icon: Icon, ink } = eventStyle(c.id);
                                                return <FilterRow key={c.id} on={filter.categories.has(c.id)} onClick={() => toggleIn('categories', c.id)}
                                                    icon={<Icon className={`w-3.5 h-3.5 ${ink}`} aria-hidden />} label={c.label} />;
                                            })}
                                            {presentTopics.length > 0 && <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-gray-400">Topics</p>}
                                            {presentTopics.map(t => {
                                                const Icon = SUBJECT_ICON[t.id] ?? Flag;
                                                return <FilterRow key={t.id} on={filter.topics.has(t.id)} onClick={() => toggleIn('topics', t.id)}
                                                    icon={<Icon className="w-3.5 h-3.5 text-gray-500" aria-hidden />} label={t.label} />;
                                            })}
                                        </div>
                                    </>
                                )}
                            </div>
                        )}
                        {active && (
                            <button onClick={() => setFilter(emptyFilter())} className="text-sm font-semibold text-[#007D8C] hover:underline">Clear filters</button>
                        )}
                    </div>
                )}

                <div className="flex flex-1 min-h-0">
                    {/* Day list */}
                    <aside className="w-64 flex-shrink-0 border-r border-gray-200 dark:border-white/10 overflow-y-auto py-2">
                        {visibleDays.map(d => {
                            const nSel = d.photos.filter(p => selected.has(p.key)).length;
                            return (
                                <button key={d.key} onClick={() => jumpTo(d.key)}
                                    className={`w-full text-left px-4 py-2 border-l-4 transition-colors ${activeDay === d.key ? 'border-[#007D8C] bg-[#007D8C]/5' : 'border-transparent hover:bg-gray-50 dark:hover:bg-white/5'}`}>
                                    <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{formatDayLabel(d.key)}</p>
                                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                                        {d.photos.length} photo{d.photos.length === 1 ? '' : 's'}{nSel ? ` · ${nSel} ✓` : ''}
                                    </p>
                                    {(dayAlerts(d).length > 0 || dayReview(d).length > 0) && (
                                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                                            {uniqueCategories(dayAlerts(d)).map(c => <EventIcon key={c} category={c} count={dayAlerts(d).filter(f => f.category === c).length} />)}
                                            {dayReview(d).length > 0 && <EventIcon category="review" count={dayReview(d).length} />}
                                        </div>
                                    )}
                                </button>
                            );
                        })}
                        {visibleDays.length === 0 && <p className="px-4 py-6 text-sm text-gray-400">No days match the filter.</p>}
                    </aside>

                    {/* Main pane */}
                    <div ref={scrollRef} onScroll={handleScroll} className="relative flex-1 overflow-y-auto px-6 py-4">
                        {tab === 'summary'
                            ? visibleDays.map(renderSummaryDay)
                            : visibleDays.map(day => (
                                <section key={day.key} data-day={day.key} className="mb-6">
                                    {renderDayHeader(day, true)}
                                    {photosFor(day).length > 0
                                        ? <div className={`grid gap-3 ${SIZE_CLASS[size]}`}>{photosFor(day).map(p => renderThumb(p))}</div>
                                        : <p className="text-sm text-gray-400 italic">{active ? 'No photo on this day matches — the report text mentions it (see By Day).' : 'No photos on this day.'}</p>}
                                </section>
                            ))}
                        {allPhotos.length === 0 && <p className="text-center text-gray-400 py-16">No photos found in the selected reports.</p>}
                    </div>
                </div>

                {/* Footer */}
                <div className="flex items-center gap-3 px-5 py-3 border-t border-gray-200 dark:border-white/10">
                    <p className="text-sm text-gray-600 dark:text-gray-300">
                        <span className="font-bold">{selected.size}</span> selected
                    </p>
                    <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300" title={PHOTO_ORDERS.find(o => o.id === order)?.hint}>
                        <span className="text-gray-400">Add in order:</span>
                        <select value={order} onChange={e => chooseOrder(e.target.value as PhotoOrder)}
                            className="rounded-md border border-gray-200 dark:border-white/10 bg-white dark:bg-[#2a2a2e] px-2 py-1.5 text-sm font-semibold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-[#007D8C]/40">
                            {PHOTO_ORDERS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                        </select>
                    </label>
                    <p className="hidden xl:block text-xs text-gray-400 dark:text-gray-500 max-w-sm">{PHOTO_ORDERS.find(o => o.id === order)?.hint}</p>
                    <div className="ml-auto flex gap-2">
                        <button onClick={onClose} className="bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-white text-gray-800 font-bold py-2 px-4 rounded-lg">Cancel</button>
                        <button onClick={handleImport} disabled={selected.size === 0 || importing}
                            className="bg-[#007D8C] hover:bg-[#006b7a] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold py-2 px-5 rounded-lg">
                            {importing ? 'Adding…' : `Add ${selected.size} Photo${selected.size === 1 ? '' : 's'}`}
                        </button>
                    </div>
                </div>
            </div>

            {/* Preview / lightbox */}
            {preview && (
                <div className="fixed inset-0 z-[70] bg-black/85 flex items-center justify-center p-6" onClick={() => setPreview(null)}>
                    <div className="flex flex-col lg:flex-row gap-5 max-w-6xl w-full max-h-full" onClick={e => e.stopPropagation()}>
                        <div className="flex-1 flex items-center justify-center min-h-0">
                            {preview.imageUrl && <img src={preview.imageUrl} alt={preview.description} draggable={false} className="max-h-[80vh] max-w-full object-contain rounded-lg" />}
                        </div>
                        <div className="lg:w-80 bg-white dark:bg-[#1c1c1e] rounded-xl p-4 flex flex-col gap-2 text-sm">
                            <p className="text-xs text-gray-500">{previewIdx + 1} of {allPhotos.length}</p>
                            <p className="font-bold text-gray-800 dark:text-white">{preview.isMap ? preview.photoNumber : `Photo ${preview.photoNumber}`} · {preview.sourceName}</p>
                            <p className="text-gray-600 dark:text-gray-300"><b>Date:</b> {preview.date || '—'}</p>
                            {preview.location && <p className="text-gray-600 dark:text-gray-300"><b>Location:</b> {preview.location}</p>}
                            {preview.direction && <p className="text-gray-600 dark:text-gray-300"><b>Direction:</b> {preview.direction}</p>}
                            <p className="text-gray-700 dark:text-gray-200 whitespace-pre-line">{preview.description}</p>
                            {renderWhyPanel(preview)}
                            <div className="mt-auto pt-3 flex gap-2">
                                <button disabled={previewIdx <= 0} onClick={() => setPreview(allPhotos[previewIdx - 1])} className="px-3 py-2 rounded-lg bg-gray-100 dark:bg-white/10 disabled:opacity-40 dark:text-white">←</button>
                                <button onClick={() => toggle(preview.key)}
                                    className={`flex-1 py-2 rounded-lg font-bold ${selected.has(preview.key) ? 'bg-[#007D8C] text-white' : 'border-2 border-[#007D8C] text-[#007D8C]'}`}>
                                    {selected.has(preview.key) ? '✓ Selected' : 'Select'}
                                </button>
                                <button disabled={previewIdx >= allPhotos.length - 1} onClick={() => setPreview(allPhotos[previewIdx + 1])} className="px-3 py-2 rounded-lg bg-gray-100 dark:bg-white/10 disabled:opacity-40 dark:text-white">→</button>
                            </div>
                            <p className="text-[11px] text-gray-400 text-center">← → to browse · Space to select · Esc to close</p>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AsBuiltPhotoBrowser;
