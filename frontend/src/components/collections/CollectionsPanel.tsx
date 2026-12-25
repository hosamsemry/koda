import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";
import { useState, type DragEvent } from "react";

import {
  exportCollectionJson,
  fetchSavedRequest,
  useCollectionsTree,
  useCreateCollection,
  useCreateFolder,
  useCreateSavedRequest,
  useDeleteCollection,
  useDeleteFolder,
  useDeleteSavedRequest,
  useDuplicateSavedRequest,
  useReorderCollection,
  useUpdateCollection,
  useUpdateFolder,
} from "../../hooks/useCollections";
import { extractApiError } from "../../lib/api";
import { methodTextClass } from "../../lib/format";
import { useRequestStore } from "../../store/useRequestStore";
import type {
  CollectionTreeNode,
  FolderTreeNode,
  SavedRequestSummary,
} from "../../types/collections";
import { VariableTableModal } from "../environments/VariableTableModal";
import { ImportCollectionModal } from "./ImportCollectionModal";

interface CollectionsPanelProps {
  workspaceId: string | null;
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function CollectionsPanel({ workspaceId }: CollectionsPanelProps) {
  const { data: collections = [], isLoading } = useCollectionsTree(workspaceId);
  const createCollection = useCreateCollection();
  const updateCollection = useUpdateCollection();
  const deleteCollection = useDeleteCollection();
  const createFolder = useCreateFolder();
  const updateFolder = useUpdateFolder();
  const deleteFolder = useDeleteFolder();
  const createSavedRequest = useCreateSavedRequest();
  const deleteSavedRequest = useDeleteSavedRequest();
  const duplicateSavedRequest = useDuplicateSavedRequest();
  const reorderCollection = useReorderCollection();

  const openSavedRequest = useRequestStore((s) => s.openSavedRequest);
  const unlinkDeletedRequest = useRequestStore((s) => s.unlinkDeletedRequest);
  const unlinkDeletedFolder = useRequestStore((s) => s.unlinkDeletedFolder);
  const unlinkDeletedCollection = useRequestStore((s) => s.unlinkDeletedCollection);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [importOpen, setImportOpen] = useState(false);
  const [varsTarget, setVarsTarget] = useState<{ id: string; name: string } | null>(null);
  const [newColOpen, setNewColOpen] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [panelError, setPanelError] = useState<string | null>(null);
  const [dragPayload, setDragPayload] = useState<{
    requestId: string;
    collectionId: string;
  } | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  function toggleExpand(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  }

  function isExpanded(id: string): boolean {
    return expanded[id] ?? true;
  }

  async function handleCreateCollection() {
    if (!workspaceId || !newColName.trim()) return;
    setPanelError(null);
    try {
      await createCollection.mutateAsync({
        workspace: workspaceId,
        name: newColName.trim(),
      });
      setNewColName("");
      setNewColOpen(false);
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleOpenRequest(reqSummary: SavedRequestSummary) {
    setPanelError(null);
    try {
      const full = await fetchSavedRequest(reqSummary.id);
      openSavedRequest(full);
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleAddFolder(collectionId: string, parentId: string | null) {
    const name = window.prompt("New folder name:");
    if (!name?.trim()) return;
    setPanelError(null);
    try {
      await createFolder.mutateAsync({
        collection: collectionId,
        parent: parentId,
        name: name.trim(),
      });
      setExpanded((prev) => ({ ...prev, [parentId ?? collectionId]: true }));
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleAddRequest(collectionId: string, folderId: string | null) {
    const name = window.prompt("New request name:", "New Request");
    if (!name?.trim()) return;
    setPanelError(null);
    try {
      const created = await createSavedRequest.mutateAsync({
        collection: collectionId,
        folder: folderId,
        name: name.trim(),
        description: "",
        method: "GET",
        url: "",
        query_params: [],
        headers: [],
        body_type: "none",
        body_raw: "",
        body_form: [],
        body_raw_content_type: "text/plain",
        auth_type: "none",
        auth_config: {},
        timeout_ms: null,
        follow_redirects: true,
        verify_ssl: true,
      });
      setExpanded((prev) => ({ ...prev, [folderId ?? collectionId]: true }));
      openSavedRequest(created);
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleRenameCollection(col: CollectionTreeNode) {
    const name = window.prompt("Rename collection:", col.name);
    if (!name?.trim() || name.trim() === col.name) return;
    try {
      await updateCollection.mutateAsync({ id: col.id, payload: { name: name.trim() } });
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleRenameFolder(fld: FolderTreeNode) {
    const name = window.prompt("Rename folder:", fld.name);
    if (!name?.trim() || name.trim() === fld.name) return;
    try {
      await updateFolder.mutateAsync({ id: fld.id, payload: { name: name.trim() } });
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleExport(col: CollectionTreeNode, exportFormat: "native" | "postman") {
    setPanelError(null);
    try {
      const data = await exportCollectionJson(col.id, exportFormat);
      const slug = col.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "collection";
      const suffix = exportFormat === "postman" ? "postman_v21" : "getman";
      downloadJson(`${slug}.${suffix}.json`, data);
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleMoveRequestOrder(
    collectionId: string,
    folderId: string | null,
    siblings: SavedRequestSummary[],
    index: number,
    direction: -1 | 1
  ) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= siblings.length) return;
    const reordered = [...siblings];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);

    try {
      await reorderCollection.mutateAsync({
        collectionId,
        requests: reordered.map((r, pos) => ({
          id: r.id,
          folder_id: folderId,
          position: pos,
        })),
      });
    } catch (err) {
      setPanelError(extractApiError(err));
    }
  }

  async function handleDropRequestOnto(
    e: DragEvent,
    targetCollectionId: string,
    targetFolderId: string | null,
    targetCount: number
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!dragPayload || dragPayload.collectionId !== targetCollectionId) {
      setDragPayload(null);
      return;
    }
    try {
      await reorderCollection.mutateAsync({
        collectionId: targetCollectionId,
        requests: [
          {
            id: dragPayload.requestId,
            folder_id: targetFolderId,
            position: targetCount,
          },
        ],
      });
    } catch (err) {
      setPanelError(extractApiError(err));
    } finally {
      setDragPayload(null);
      setDragOverId(null);
    }
  }

  function renderRequestRow(
    req: SavedRequestSummary,
    siblings: SavedRequestSummary[],
    index: number,
    depth: number
  ) {
    return (
      <div
        key={req.id}
        draggable
        onDragStart={() =>
          setDragPayload({ requestId: req.id, collectionId: req.collection })
        }
        onDragEnd={() => setDragPayload(null)}
        onClick={() => handleOpenRequest(req)}
        style={{ paddingLeft: `${depth * 14 + 12}px` }}
        className="group flex cursor-pointer items-center justify-between gap-1.5 py-1.5 pr-2 text-xs text-slate-300 hover:bg-slate-800/60"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={`w-10 shrink-0 font-mono text-[10px] font-bold ${methodTextClass(req.method)}`}>
            {req.method}
          </span>
          <span className="truncate">{req.name}</span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
          {index > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleMoveRequestOrder(req.collection, req.folder, siblings, index, -1);
              }}
              title="Move up"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <ArrowUp className="h-3 w-3" />
            </button>
          )}
          {index < siblings.length - 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleMoveRequestOrder(req.collection, req.folder, siblings, index, 1);
              }}
              title="Move down"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <ArrowDown className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              duplicateSavedRequest.mutate(req.id);
            }}
            title="Duplicate request"
            className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
          >
            <Copy className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              deleteSavedRequest.mutate(req.id, {
                onSuccess: () => unlinkDeletedRequest(req.id),
              });
            }}
            title="Delete request"
            className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-rose-400"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  function renderFolderNode(folder: FolderTreeNode, depth: number) {
    const open = isExpanded(folder.id);
    const isDropTarget = dragOverId === folder.id && dragPayload?.collectionId === folder.collection;
    return (
      <div
        key={folder.id}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOverId(folder.id);
        }}
        onDragLeave={() => setDragOverId((prev) => (prev === folder.id ? null : prev))}
        onDrop={(e) => handleDropRequestOnto(e, folder.collection, folder.id, folder.requests.length)}
        className={isDropTarget ? "rounded bg-amber-500/10 ring-1 ring-amber-400/50" : ""}
      >
        <div
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className="group flex items-center justify-between gap-1 py-1.5 pr-2 text-xs text-slate-300 hover:bg-slate-800/50"
        >
          <button
            type="button"
            onClick={() => toggleExpand(folder.id)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {open ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            )}
            {open ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
            )}
            <span className="truncate font-medium">{folder.name}</span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            <button
              type="button"
              onClick={() => handleAddRequest(folder.collection, folder.id)}
              title="Add request in folder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <FilePlus2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleAddFolder(folder.collection, folder.id)}
              title="Add subfolder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleRenameFolder(folder)}
              title="Rename folder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Delete folder "${folder.name}" and its contents?`)) {
                  deleteFolder.mutate(folder.id, {
                    onSuccess: () => unlinkDeletedFolder(folder.id),
                  });
                }
              }}
              title="Delete folder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-rose-400"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>

        {open && (
          <div>
            {folder.subfolders.map((sub) => renderFolderNode(sub, depth + 1))}
            {folder.requests.map((req, idx) =>
              renderRequestRow(req, folder.requests, idx, depth + 1)
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b border-slate-800 p-2.5">
        <button
          type="button"
          onClick={() => setNewColOpen((v) => !v)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/30 hover:bg-amber-500/25"
        >
          <Plus className="h-3.5 w-3.5" />
          New Collection
        </button>
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          title="Import Postman v2.1 or Getman JSON"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-slate-100"
        >
          <Upload className="h-3.5 w-3.5" />
          Import
        </button>
      </div>

      {newColOpen && (
        <div className="flex gap-1.5 border-b border-slate-800 bg-slate-900/60 p-2.5">
          <input
            type="text"
            value={newColName}
            onChange={(e) => setNewColName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateCollection();
            }}
            placeholder="Collection name..."
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCreateCollection}
            disabled={!newColName.trim() || createCollection.isPending}
            className="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            Add
          </button>
        </div>
      )}

      {panelError && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {panelError}
        </div>
      )}

      <div className="flex-1 overflow-y-auto py-1">
        {isLoading ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading collections...</div>
        ) : collections.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
            <Folder className="h-5 w-5 text-slate-600" />
            <p className="text-xs text-slate-500">No collections yet.</p>
            <p className="text-[11px] text-slate-600">
              Create one or import a Postman v2.1 JSON file.
            </p>
          </div>
        ) : (
          collections.map((col) => {
            const open = isExpanded(col.id);
            const isColDropTarget = dragOverId === col.id && dragPayload?.collectionId === col.id;
            return (
              <div
                key={col.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverId(col.id);
                }}
                onDragLeave={() => setDragOverId((prev) => (prev === col.id ? null : prev))}
                onDrop={(e) => handleDropRequestOnto(e, col.id, null, col.requests.length)}
                className={`border-b border-slate-800/40 pb-1 ${
                  isColDropTarget ? "bg-amber-500/10 ring-1 ring-amber-400/50" : ""
                }`}
              >
                <div className="group flex items-center justify-between gap-1 px-2 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800/50">
                  <button
                    type="button"
                    onClick={() => toggleExpand(col.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {open ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    )}
                    <span className="truncate">{col.name}</span>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => handleAddRequest(col.id, null)}
                      title="Add request"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <FilePlus2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddFolder(col.id, null)}
                      title="Add folder"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <FolderPlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setVarsTarget({ id: col.id, name: col.name })}
                      title="Collection variables"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-amber-300"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) =>
                        handleExport(col, e.shiftKey ? "native" : "postman")
                      }
                      title="Export Postman v2.1 JSON (Shift+Click for Getman JSON)"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-sky-300"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRenameCollection(col)}
                      title="Rename collection"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete collection "${col.name}" and all its folders/requests?`
                          )
                        ) {
                          deleteCollection.mutate(col.id, {
                            onSuccess: () => unlinkDeletedCollection(col.id),
                          });
                        }
                      }}
                      title="Delete collection"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {open && (
                  <div>
                    {col.folders.map((folder) => renderFolderNode(folder, 1))}
                    {col.requests.map((req, idx) =>
                      renderRequestRow(req, col.requests, idx, 1)
                    )}
                    {col.folders.length === 0 && col.requests.length === 0 && (
                      <div className="px-6 py-1.5 text-[11px] text-slate-600">
                        Empty collection
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <ImportCollectionModal
        open={importOpen}
        workspaceId={workspaceId}
        onClose={() => setImportOpen(false)}
      />

      <VariableTableModal
        open={Boolean(varsTarget)}
        title={`Collection Variables — ${varsTarget?.name ?? ""}`}
        subtitle="Overrides workspace Globals; overridden by the active Environment."
        workspaceId={workspaceId}
        scope="collection"
        collectionId={varsTarget?.id ?? null}
        onClose={() => setVarsTarget(null)}
      />
    </div>
  );
}
