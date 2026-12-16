/**
 * "Unsaved changes" dialog shared by every editor — Word's Save / Don't Save / Cancel.
 * Save leaves only once the save really succeeded; if it fails (or a form opens
 * first, e.g. the DFR's first-save details), the report stays open.
 */
import React, { useState } from 'react';

interface Props {
    /** Runs the editor's normal Save (Ctrl+S). */
    onSave: () => Promise<void>;
    /** True while the report still has unsaved changes (checked after saving). */
    isDirty: () => boolean;
    /** Leave without saving (close the app or go back). */
    onDiscard: () => void;
    /** Stay in the report. */
    onCancel: () => void;
    /** Leave after a successful save. Defaults to onDiscard. */
    onSavedLeave?: () => void;
    closingApp?: boolean;
}

const UnsavedChangesDialog: React.FC<Props> = ({ onSave, isDirty, onDiscard, onCancel, onSavedLeave, closingApp }) => {
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        try { await onSave(); } finally { setSaving(false); }
        if (!isDirty()) (onSavedLeave ?? onDiscard)();
        else onCancel(); // save failed or needs more input: stay in the report (the status bar / alert says why)
    };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[200]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl relative max-w-md w-full mx-4">
                <h3 className="text-base font-semibold mb-2 text-gray-800 dark:text-white">Save changes before {closingApp ? 'closing' : 'leaving'}?</h3>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-5">
                    This report has changes that haven’t been saved. If you don’t save, they’ll be lost.
                </p>
                <div className="flex justify-end gap-2">
                    <button onClick={onCancel} disabled={saving}
                        className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold rounded-lg transition disabled:opacity-50">
                        Cancel
                    </button>
                    <button onClick={onDiscard} disabled={saving}
                        className="px-4 py-2 text-sm border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 font-semibold rounded-lg transition disabled:opacity-50">
                        Don’t Save
                    </button>
                    <button onClick={save} disabled={saving} autoFocus
                        className="px-4 py-2 text-sm bg-[#007D8C] hover:bg-[#006b7a] text-white font-semibold rounded-lg transition disabled:opacity-70">
                        {saving ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default UnsavedChangesDialog;
