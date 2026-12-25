import { FolderPlus, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { useCreateCollection } from "../../hooks/useCollections";
import { extractApiError } from "../../lib/api";
import type { CollectionTreeNode, FolderTreeNode } from "../../types/collections";

interface SaveRequestModalProps {
  open: boolean;
  workspaceId: string | null;
  collections: CollectionTreeNode[];
  initialName: string;
  initialDescription?: string;
  initialCollectionId?: string | null;
  initialFolderId?: string | null;
  isSubmitting?: boolean;
  onClose: () => void;
  onSave: (target: {
    name: string;
    description: string;
    collectionId: string;
    folderId: string | null;
  }) => Promise<void>;
}

function flattenFolders(
  folders: FolderTreeNode[],
  prefix = ""
): { id: string; label: string }[] {
  const result: { id: string; label: string }[] = [];
  for (const f of folders) {
    const label = prefix ? `${prefix} / ${f.name}` : f.name;
    result.push({ id: f.id, label });
    result.push(...flattenFolders(f.subfolders, label));
  }
  return result;
}

export function SaveRequestModal({
  open,
  workspaceId,
  collections,
  initialName,
  initialDescription = "",
  initialCollectionId,
  initialFolderId,
  isSubmitting = false,
  onClose,
  onSave,
}: SaveRequestModalProps) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [collectionId, setCollectionId] = useState(initialCollectionId ?? "");
  const [folderId, setFolderId] = useState(initialFolderId ?? "");
  const [newCollectionName, setNewCollectionName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createCollection = useCreateCollection();

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName(initialName);
    setDescription(initialDescription);
    setCollectionId(initialCollectionId || collections[0]?.id || "");
    setFolderId(initialFolderId || "");
    setNewCollectionName("");
    // Only reset form state when the modal opens (not when inline quick-create refetches collections)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || collectionId || collections.length === 0) return;
    setCollectionId(collections[0].id);
  }, [open, collectionId, collections]);

  const folderOptions = useMemo(() => {
    const col = collections.find((c) => c.id === collectionId);
    return col ? flattenFolders(col.folders) : [];
  }, [collections, collectionId]);

  if (!open) return null;

  async function handleQuickCreateCollection() {
    if (!workspaceId || !newCollectionName.trim()) return;
    setError(null);
    try {
      const created = await createCollection.mutateAsync({
        workspace: workspaceId,
        name: newCollectionName.trim(),
      });
      setCollectionId(created.id);
      setFolderId("");
      setNewCollectionName("");
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Request name is required.");
      return;
    }
    if (!collectionId) {
      setError("Select or create a collection first.");
      return;
    }
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        collectionId,
        folderId: folderId || null,
      });
      onClose();
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-100">Save Request to Collection</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Request Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. List Active Users"
              maxLength={200}
              required
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Description (optional)
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Documentation notes for this endpoint"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Collection</label>
            {collections.length > 0 ? (
              <select
                value={collectionId}
                onChange={(e) => {
                  setCollectionId(e.target.value);
                  setFolderId("");
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-slate-500">No collections yet — create one below.</p>
            )}

            <div className="mt-2 flex gap-2">
              <input
                type="text"
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                placeholder="Or create new collection..."
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleQuickCreateCollection}
                disabled={!newCollectionName.trim() || createCollection.isPending}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Create
              </button>
            </div>
          </div>

          {folderOptions.length > 0 && (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Folder (optional)
              </label>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Collection Root</option>
                {folderOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !collectionId}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {isSubmitting ? "Saving..." : "Save Request"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
