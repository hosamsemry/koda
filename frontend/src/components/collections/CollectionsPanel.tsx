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
import { useEffect, useState, type DragEvent } from "react";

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
  useUpdateSavedRequest,
} from "../../hooks/useCollections";
import { extractApiError } from "../../lib/api";
import { methodTextClass } from "../../lib/format";
import { useAppStore } from "../../store/useAppStore";
import { useRequestStore } from "../../store/useRequestStore";
import type {
  CollectionTreeNode,
  FolderTreeNode,
  SavedRequestSummary,
} from "../../types/collections";
import type { HttpMethod } from "../../types/execution";
import { ConfirmModal, TextInputModal } from "../common/Dialogs";
import { VariableTableModal } from "../environments/VariableTableModal";
import { ImportCollectionModal } from "./ImportCollectionModal";

type CollectionDialogState =
  | { kind: "new-request"; collectionId: string; folderId: string | null; parentName: string }
  | { kind: "new-folder"; collectionId: string; parentId: string | null; parentName: string }
  | { kind: "rename-collection"; col: CollectionTreeNode }
  | { kind: "rename-folder"; folder: FolderTreeNode }
  | { kind: "rename-request"; req: SavedRequestSummary }
  | null;

type ConfirmDeleteState =
  | { kind: "collection"; id: string; name: string }
  | { kind: "folder"; id: string; name: string }
  | null;

interface CollectionsPanelProps {
  workspaceId: string | null;
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function collectFolderTreeIds(folders: FolderTreeNode[], targetId: string): string[] {
  const result: string[] = [];
  function gatherAll(node: FolderTreeNode) {
    result.push(node.id);
    for (const sub of node.subfolders) gatherAll(sub);
  }
  function search(list: FolderTreeNode[]): boolean {
    for (const node of list) {
      if (node.id === targetId) {
        gatherAll(node);
        return true;
      }
      if (search(node.subfolders)) return true;
    }
    return false;
  }
  search(folders);
  return result.length > 0 ? result : [targetId];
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
  const updateSavedRequest = useUpdateSavedRequest();
  const deleteSavedRequest = useDeleteSavedRequest();
  const duplicateSavedRequest = useDuplicateSavedRequest();
  const reorderCollection = useReorderCollection();

  const openSavedRequest = useRequestStore((s) => s.openSavedRequest);
  const setActiveTab = useRequestStore((s) => s.setActiveTab);
  const syncRenamedRequest = useRequestStore((s) => s.syncRenamedRequest);
  const syncMovedRequest = useRequestStore((s) => s.syncMovedRequest);
  const unlinkDeletedRequest = useRequestStore((s) => s.unlinkDeletedRequest);
  const unlinkDeletedFolders = useRequestStore((s) => s.unlinkDeletedFolders);
  const unlinkDeletedCollection = useRequestStore((s) => s.unlinkDeletedCollection);

  const collapsedNodes = useAppStore((s) => s.collapsedCollectionNodes);
  const toggleCollectionNode = useAppStore((s) => s.toggleCollectionNode);
  const setCollectionNodeExpanded = useAppStore((s) => s.setCollectionNodeExpanded);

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
  const [dialog, setDialog] = useState<CollectionDialogState>(null);
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteState>(null);

  useEffect(() => {
    setPanelError(null);
  }, [workspaceId]);

  function toggleExpand(id: string) {
    toggleCollectionNode(id);
  }

  function isExpanded(id: string): boolean {
    return !collapsedNodes?.[id];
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
    const originatingWorkspaceId = workspaceId;
    setPanelError(null);
    const existingTab = useRequestStore
      .getState()
      .tabs.find((t) => t.savedRequestId === reqSummary.id);
    if (existingTab) {
      setActiveTab(existingTab.id);
      return;
    }
    try {
      const full = await fetchSavedRequest(reqSummary.id);
      if (useRequestStore.getState().currentWorkspaceId !== originatingWorkspaceId) {
        return;
      }
      openSavedRequest(full);
    } catch (err) {
      if (useRequestStore.getState().currentWorkspaceId === originatingWorkspaceId) {
        setPanelError(extractApiError(err));
      }
    }
  }

  async function handleDialogSubmit(value: string, method?: HttpMethod) {
    if (!dialog) return;
    setPanelError(null);

    if (dialog.kind === "new-folder") {
      await createFolder.mutateAsync({
        collection: dialog.collectionId,
        parent: dialog.parentId,
        name: value,
      });
      setCollectionNodeExpanded(dialog.parentId ?? dialog.collectionId, true);
      return;
    }

    if (dialog.kind === "new-request") {
      const created = await createSavedRequest.mutateAsync({
        collection: dialog.collectionId,
        folder: dialog.folderId,
        name: value,
        description: "",
        method: method ?? "GET",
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
      setCollectionNodeExpanded(dialog.folderId ?? dialog.collectionId, true);
      openSavedRequest(created);
      return;
    }

    if (dialog.kind === "rename-collection") {
      if (value !== dialog.col.name) {
        await updateCollection.mutateAsync({ id: dialog.col.id, payload: { name: value } });
      }
      return;
    }

    if (dialog.kind === "rename-folder") {
      if (value !== dialog.folder.name) {
        await updateFolder.mutateAsync({ id: dialog.folder.id, payload: { name: value } });
      }
      return;
    }

    if (dialog.kind === "rename-request") {
      if (value !== dialog.req.name) {
        await updateSavedRequest.mutateAsync({
          id: dialog.req.id,
          payload: { name: value },
        });
        syncRenamedRequest(dialog.req.id, value);
      }
    }
  }

  async function handleExport(col: CollectionTreeNode, exportFormat: "native" | "postman") {
    setPanelError(null);
    try {
      const data = await exportCollectionJson(col.id, exportFormat);
      const slug = col.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "collection";
      const suffix = exportFormat === "postman" ? "postman_v21" : "koda";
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
      setDragOverId(null);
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
      syncMovedRequest(dragPayload.requestId, targetFolderId);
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
              setDialog({ kind: "rename-request", req });
            }}
            title="Rename request"
            className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
          >
            <Pencil className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPanelError(null);
              duplicateSavedRequest.mutate(req.id, {
                onError: (err) => setPanelError(extractApiError(err)),
              });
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
              setPanelError(null);
              deleteSavedRequest.mutate(req.id, {
                onSuccess: () => unlinkDeletedRequest(req.id),
                onError: (err) => setPanelError(extractApiError(err)),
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
        className={isDropTarget ? "rounded bg-emerald-500/10 ring-1 ring-emerald-400/50" : ""}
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
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
            )}
            <span className="truncate font-medium">{folder.name}</span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
            <button
              type="button"
              onClick={() =>
                setDialog({
                  kind: "new-request",
                  collectionId: folder.collection,
                  folderId: folder.id,
                  parentName: folder.name,
                })
              }
              title="Add request in folder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <FilePlus2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() =>
                setDialog({
                  kind: "new-folder",
                  collectionId: folder.collection,
                  parentId: folder.id,
                  parentName: folder.name,
                })
              }
              title="Add subfolder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setDialog({ kind: "rename-folder", folder })}
              title="Rename folder"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmDelete({ kind: "folder", id: folder.id, name: folder.name })
              }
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
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
        >
          <Plus className="h-3.5 w-3.5" />
          New Collection
        </button>
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          title="Import Postman v2.1 or Koda JSON"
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
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCreateCollection}
            disabled={!newColName.trim() || createCollection.isPending}
            className="rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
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
                  isColDropTarget ? "bg-emerald-500/10 ring-1 ring-emerald-400/50" : ""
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
                      onClick={() =>
                        setDialog({
                          kind: "new-request",
                          collectionId: col.id,
                          folderId: null,
                          parentName: col.name,
                        })
                      }
                      title="Add request"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <FilePlus2 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDialog({
                          kind: "new-folder",
                          collectionId: col.id,
                          parentId: null,
                          parentName: col.name,
                        })
                      }
                      title="Add folder"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <FolderPlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setVarsTarget({ id: col.id, name: col.name })}
                      title="Collection variables"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-emerald-300"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) =>
                        handleExport(col, e.shiftKey ? "native" : "postman")
                      }
                      title="Export Postman v2.1 JSON (Shift+Click for Koda JSON)"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-sky-300"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDialog({ kind: "rename-collection", col })}
                      title="Rename collection"
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmDelete({ kind: "collection", id: col.id, name: col.name })
                      }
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

      <TextInputModal
        open={Boolean(dialog)}
        title={
          dialog?.kind === "new-request"
            ? "New Request"
            : dialog?.kind === "new-folder"
              ? "New Folder"
              : dialog?.kind === "rename-collection"
                ? "Rename Collection"
                : dialog?.kind === "rename-folder"
                  ? "Rename Folder"
                  : "Rename Request"
        }
        subtitle={
          dialog?.kind === "new-request" || dialog?.kind === "new-folder"
            ? `Inside ${dialog.parentName}`
            : undefined
        }
        label={
          dialog?.kind === "new-request" || dialog?.kind === "rename-request"
            ? "Request Name"
            : dialog?.kind === "new-folder" || dialog?.kind === "rename-folder"
              ? "Folder Name"
              : "Collection Name"
        }
        placeholder={
          dialog?.kind === "new-request" || dialog?.kind === "rename-request"
            ? "e.g. Get User Profile"
            : dialog?.kind === "new-folder"
              ? "e.g. Authentication"
              : "Enter name..."
        }
        initialValue={
          dialog?.kind === "rename-collection"
            ? dialog.col.name
            : dialog?.kind === "rename-folder"
              ? dialog.folder.name
              : dialog?.kind === "rename-request"
                ? dialog.req.name
                : ""
        }
        confirmLabel={
          dialog?.kind === "new-request"
            ? "Create Request"
            : dialog?.kind === "new-folder"
              ? "Create Folder"
              : "Rename"
        }
        showMethodPicker={dialog?.kind === "new-request"}
        onClose={() => setDialog(null)}
        onSubmit={handleDialogSubmit}
      />

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={
          confirmDelete?.kind === "collection" ? "Delete Collection" : "Delete Folder"
        }
        message={
          confirmDelete?.kind === "collection"
            ? `Delete collection "${confirmDelete.name}" and all of its folders and requests?`
            : `Delete folder "${confirmDelete?.name ?? ""}" and all nested items?`
        }
        onClose={() => setConfirmDelete(null)}
        onConfirm={async () => {
          if (!confirmDelete) return;
          if (confirmDelete.kind === "collection") {
            await deleteCollection.mutateAsync(confirmDelete.id);
            unlinkDeletedCollection(confirmDelete.id);
          } else {
            const allFolderIds = collections.flatMap((c) =>
              collectFolderTreeIds(c.folders, confirmDelete.id)
            );
            await deleteFolder.mutateAsync(confirmDelete.id);
            unlinkDeletedFolders(allFolderIds);
          }
        }}
      />
    </div>
  );
}
