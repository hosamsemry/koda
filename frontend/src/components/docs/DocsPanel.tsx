import { BookOpen, FileCode2, FolderGit2, Loader2 } from "lucide-react";
import { useState } from "react";

import { useCollectionsTree } from "../../hooks/useCollections";
import type { CollectionTreeNode, FolderTreeNode } from "../../types/collections";
import { ImportOpenApiModal } from "./ImportOpenApiModal";

function countFolderRequests(folders: FolderTreeNode[]): number {
  return folders.reduce(
    (sum, folder) => sum + folder.requests.length + countFolderRequests(folder.subfolders),
    0
  );
}

function countCollectionRequests(col: CollectionTreeNode): number {
  return col.requests.length + countFolderRequests(col.folders);
}

interface DocsPanelProps {
  workspaceId: string | null;
  selectedCollectionId: string | null;
  onSelectCollection: (collectionId: string) => void;
}

export function DocsPanel({
  workspaceId,
  selectedCollectionId,
  onSelectCollection,
}: DocsPanelProps) {
  const { data: collections = [], isLoading } = useCollectionsTree(workspaceId);
  const [importOpen, setImportOpen] = useState(false);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-1.5 border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] text-slate-400">
          {collections.length} collection{collections.length === 1 ? "" : "s"}
        </span>
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          disabled={!workspaceId}
          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
          title="Import an OpenAPI 3.x JSON or YAML spec"
        >
          <FileCode2 className="h-3 w-3" />
          Import OpenAPI
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-xs text-slate-500">
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            Loading collections...
          </div>
        ) : collections.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-center">
            <BookOpen className="h-6 w-6 text-slate-600" />
            <p className="text-xs font-medium text-slate-400">No collections to document</p>
            <p className="text-[11px] text-slate-500">
              Create a collection or import an OpenAPI 3.x spec to generate API docs.
            </p>
          </div>
        ) : (
          <ul className="space-y-1">
            {collections.map((col) => {
              const active = col.id === selectedCollectionId;
              const reqCount = countCollectionRequests(col);
              return (
                <li key={col.id}>
                  <button
                    type="button"
                    onClick={() => onSelectCollection(col.id)}
                    className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      active
                        ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                        : "border border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
                    }`}
                  >
                    <FolderGit2
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                        active ? "text-emerald-400" : "text-slate-500"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">{col.name}</div>
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        {reqCount} endpoint{reqCount === 1 ? "" : "s"}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ImportOpenApiModal
        open={importOpen}
        workspaceId={workspaceId}
        onClose={() => setImportOpen(false)}
        onImported={(col) => onSelectCollection(col.id)}
      />
    </div>
  );
}
