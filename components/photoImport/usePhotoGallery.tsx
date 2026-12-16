// Edit List / Gallery switch, "Sort photos" menu (with Undo) and a gallery you can
// drag to reorder. Shared by the Photo Log, DFR and SaskPower DFR photo sections.
import React, { useState } from 'react';
import { DndContext, closestCenter, PointerSensor, KeyboardSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable, arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { PhotoData } from '../../types';
import { toastWithAction } from '../Toast';
import { parseLooseDate, dayKeyFromTs, formatDayLabel, sortPhotosBy, PHOTO_ORDERS, type PhotoOrder } from '../combinedLogUtils';

export interface PhotoGalleryOptions {
    photosDataRef: React.MutableRefObject<PhotoData[]>;
    setPhotosData: React.Dispatch<React.SetStateAction<PhotoData[]>>;
    renumberPhotos: (photos: PhotoData[]) => PhotoData[];
    /** Mark the project as edited. */
    onChanged: () => void;
}

export const orderLabel = (o: PhotoOrder) => PHOTO_ORDERS.find(x => x.id === o)?.label.toLowerCase() ?? o;

/** One gallery card: drag to reorder (pointer or keyboard), click to open in the edit list. */
const SortableGalleryCard: React.FC<{ photo: PhotoData; onOpen: (id: number) => void }> = ({ photo: p, onOpen }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: p.id });
    return (
        <div ref={setNodeRef} {...attributes} {...listeners}
            style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 10 : undefined }}
            onClick={() => onOpen(p.id)}
            title="Drag to reorder · click to edit"
            className={`text-left rounded-lg overflow-hidden bg-white dark:bg-[#1c1c1e] border border-gray-200 dark:border-white/10 cursor-grab active:cursor-grabbing touch-none select-none transition-shadow ${isDragging ? 'shadow-2xl ring-2 ring-[#007D8C] opacity-90' : 'hover:ring-2 hover:ring-[#007D8C]'}`}>
            <div className="aspect-[4/3] bg-gray-100 dark:bg-black/40">
                {p.imageUrl && <img src={p.imageUrl} alt={p.description} loading="lazy" decoding="async" draggable={false} className={`w-full h-full pointer-events-none ${p.isMap ? 'object-contain' : 'object-cover'}`} />}
            </div>
            <div className="px-2 py-1.5 text-[11px] leading-snug">
                <p className="font-semibold text-gray-700 dark:text-gray-200">{p.isMap ? p.photoNumber : `Photo ${p.photoNumber}`}{p.location ? <span className="font-normal text-gray-400"> · {p.location}</span> : null}</p>
                <p className="text-gray-500 dark:text-gray-400 line-clamp-2">{p.description}</p>
            </div>
        </div>
    );
};

export const usePhotoGallery = ({ photosDataRef, setPhotosData, renumberPhotos, onChanged }: PhotoGalleryOptions) => {
    const [viewMode, setViewMode] = useState<'list' | 'gallery'>('list');

    const sortBy = (order: Exclude<PhotoOrder, 'report'>) => {
        const before = photosDataRef.current;
        setPhotosData(prev => renumberPhotos(sortPhotosBy(prev, order)));
        onChanged();
        toastWithAction(`Photos sorted ${orderLabel(order)}`, 'Undo', () => {
            setPhotosData(current => {
                const byId = new Map(current.map(p => [p.id, p]));
                const restored = before.map(p => byId.get(p.id)).filter((p): p is PhotoData => !!p);
                const extra = current.filter(p => !before.some(b => b.id === p.id));
                return renumberPhotos([...restored, ...extra]);
            });
            onChanged();
        });
    };
    const sortByDate = () => sortBy('date');

    const [sortMenuOpen, setSortMenuOpen] = useState(false);
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), // a plain click still opens the photo
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const onGalleryDragEnd = ({ active, over }: DragEndEvent) => {
        if (!over || active.id === over.id) return;
        setPhotosData(prev => {
            const from = prev.findIndex(p => p.id === active.id), to = prev.findIndex(p => p.id === over.id);
            return from < 0 || to < 0 ? prev : renumberPhotos(arrayMove(prev, from, to));
        });
        onChanged();
    };
    const openInList = (id: number) => {
        setViewMode('list');
        requestAnimationFrame(() => document.getElementById(`photo-entry-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    };

    /** Edit List / Gallery toggle, Sort by date, photo count. */
    const viewBar = (count: number) => count > 0 ? (
        <div className="mt-8 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-gray-100 dark:bg-white/5 p-0.5">
                {(['list', 'gallery'] as const).map(m => (
                    <button key={m} onClick={() => setViewMode(m)}
                        className={`px-3 py-1.5 text-sm font-semibold rounded-md transition-colors ${viewMode === m ? 'bg-white dark:bg-[#2a2a2e] text-[#007D8C] shadow-sm' : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'}`}>
                        {m === 'list' ? 'Edit List' : 'Gallery'}
                    </button>
                ))}
            </div>
            <div className="relative">
                <button onClick={() => setSortMenuOpen(o => !o)} aria-expanded={sortMenuOpen} aria-haspopup="menu"
                    className="border border-gray-300 dark:border-gray-600 bg-white dark:bg-[#1c1c1e] hover:bg-gray-50 dark:hover:bg-[#2a2a2e] text-gray-700 dark:text-gray-200 font-semibold py-1.5 px-3 rounded-lg text-sm">
                    Sort photos ▾
                </button>
                {sortMenuOpen && (
                    <>
                        <div className="fixed inset-0 z-20" onClick={() => setSortMenuOpen(false)} />
                        <div role="menu" className="absolute left-0 top-full mt-1 z-30 w-72 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#2a2a2e] shadow-xl py-1">
                            {PHOTO_ORDERS.filter(o => !o.importOnly).map(o => (
                                <button key={o.id} role="menuitem" onClick={() => { setSortMenuOpen(false); sortBy(o.id as Exclude<PhotoOrder, 'report'>); }}
                                    className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-white/5">
                                    <span className="block text-sm font-semibold text-gray-700 dark:text-gray-200">{o.label}</span>
                                    <span className="block text-[11px] text-gray-400">{o.id === 'date' ? 'Oldest first; undated photos go last.' : o.hint}</span>
                                </button>
                            ))}
                            <p className="px-3 pt-1 pb-2 text-[11px] text-gray-400 border-t border-gray-100 dark:border-white/5 mt-1">Undo appears after sorting. In Gallery you can also drag photos to reorder.</p>
                        </div>
                    </>
                )}
            </div>
            <span className="text-xs text-gray-400 dark:text-gray-500 ml-auto">{count} photo{count === 1 ? '' : 's'}</span>
        </div>
    ) : null;

    /** Photos with a day heading wherever the date changes; drag to reorder, click to edit. */
    const gallery = (photos: PhotoData[]) => {
        if (viewMode !== 'gallery' || photos.length === 0) return null;
        return (
            <div className="mt-4">
                <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">Drag photos to reorder · click one to edit it</p>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onGalleryDragEnd}>
                    <SortableContext items={photos.map(p => p.id)} strategy={rectSortingStrategy}>
                        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
                            {photos.map((p, i) => {
                                const key = dayKeyFromTs(parseLooseDate(p.date));
                                const newDay = i === 0 || key !== dayKeyFromTs(parseLooseDate(photos[i - 1].date));
                                return (
                                    <React.Fragment key={p.id}>
                                        {newDay && (
                                            <h3 className={`col-span-full text-sm font-bold text-gray-700 dark:text-gray-200 ${i > 0 ? 'mt-4' : ''}`}>{formatDayLabel(key)}</h3>
                                        )}
                                        <SortableGalleryCard photo={p} onOpen={openInList} />
                                    </React.Fragment>
                                );
                            })}
                        </div>
                    </SortableContext>
                </DndContext>
            </div>
        );
    };

    return { viewBar, gallery, viewMode, sortBy, sortByDate };
};
