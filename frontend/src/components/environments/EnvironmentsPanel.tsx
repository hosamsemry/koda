import {
  CheckCircle2,
  Copy,
  Globe,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  useActivateEnvironment,
  useCreateEnvironment,
  useDeleteEnvironment,
  useDuplicateEnvironment,
  useEnvironments,
} from "../../hooks/useEnvironments";
import { extractApiError } from "../../lib/api";
import type { Environment } from "../../types/collections";
import { ConfirmModal } from "../common/Dialogs";
import { VariableTableModal } from "./VariableTableModal";

interface EnvironmentsPanelProps {
  workspaceId: string | null;
}

export function EnvironmentsPanel({ workspaceId }: EnvironmentsPanelProps) {
  const { data: environments = [], isLoading } = useEnvironments(workspaceId);
  const createEnv = useCreateEnvironment();
  const deleteEnv = useDeleteEnvironment();
  const duplicateEnv = useDuplicateEnvironment();
  const activateEnv = useActivateEnvironment();

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [globalsOpen, setGlobalsOpen] = useState(false);
  const [editingEnv, setEditingEnv] = useState<Environment | null>(null);
  const [confirmDeleteEnv, setConfirmDeleteEnv] = useState<Environment | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setCreating(false);
    setNewName("");
  }, [workspaceId]);

  async function handleCreate() {
    if (!workspaceId || !newName.trim()) return;
    setError(null);
    try {
      const created = await createEnv.mutateAsync({
        workspace: workspaceId,
        name: newName.trim(),
      });
      setNewName("");
      setCreating(false);
      setEditingEnv(created);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-slate-800 p-2.5">
        <button
          type="button"
          onClick={() => setGlobalsOpen(true)}
          className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800"
        >
          <span className="flex items-center gap-2">
            <Globe className="h-3.5 w-3.5 text-sky-400" />
            Workspace Globals
          </span>
          <span className="text-[10px] text-slate-500">Edit</span>
        </button>

        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
        >
          <Plus className="h-3.5 w-3.5" />
          New Environment
        </button>
      </div>

      {creating && (
        <div className="flex gap-1.5 border-b border-slate-800 bg-slate-900/60 p-2.5">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
            }}
            placeholder="e.g. Development, Staging..."
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCreate}
            disabled={!newName.trim() || createEnv.isPending}
            className="rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            Add
          </button>
        </div>
      )}

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      <div className="flex-1 divide-y divide-slate-800/60 overflow-y-auto">
        {isLoading ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading environments...</div>
        ) : environments.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
            <SlidersHorizontal className="h-5 w-5 text-slate-600" />
            <p className="text-xs text-slate-500">No environments yet.</p>
            <p className="text-[11px] text-slate-600">
              Create Development, Staging, or Production variable sets.
            </p>
          </div>
        ) : (
          environments.map((env) => (
            <div
              key={env.id}
              className="group flex items-center justify-between gap-2 px-3 py-2.5 text-xs hover:bg-slate-800/40"
            >
              <button
                type="button"
                onClick={() => setEditingEnv(env)}
                className="flex min-w-0 flex-1 flex-col text-left"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      env.is_active ? "bg-emerald-400" : "bg-slate-600"
                    }`}
                  />
                  <span className="truncate font-medium text-slate-200">{env.name}</span>
                </div>
                <span className="mt-0.5 pl-3.5 font-mono text-[10px] text-slate-500">
                  {env.variables.length} variable{env.variables.length === 1 ? "" : "s"}
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-0.5">
                {workspaceId && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      activateEnv.mutate(
                        {
                          workspace_id: workspaceId,
                          environment_id: env.is_active ? null : env.id,
                        },
                        { onError: (err) => setError(extractApiError(err)) }
                      );
                    }}
                    title={env.is_active ? "Deactivate environment" : "Set as active environment"}
                    className={`rounded p-1 ${
                      env.is_active
                        ? "text-emerald-400 hover:bg-slate-700"
                        : "text-slate-500 opacity-0 hover:bg-slate-700 hover:text-emerald-300 group-hover:opacity-100"
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditingEnv(env)}
                  title="Edit variables"
                  className="rounded p-1 text-slate-500 opacity-0 hover:bg-slate-700 hover:text-slate-200 group-hover:opacity-100"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    duplicateEnv.mutate(env.id, {
                      onError: (err) => setError(extractApiError(err)),
                    });
                  }}
                  title="Duplicate environment"
                  className="rounded p-1 text-slate-500 opacity-0 hover:bg-slate-700 hover:text-slate-200 group-hover:opacity-100"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEnv(env)}
                  title="Delete environment"
                  className="rounded p-1 text-slate-500 opacity-0 hover:bg-slate-700 hover:text-rose-400 group-hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <VariableTableModal
        open={globalsOpen}
        title="Workspace Global Variables"
        subtitle="Lowest precedence — available to every request in this workspace."
        workspaceId={workspaceId}
        scope="global"
        onClose={() => setGlobalsOpen(false)}
      />

      <VariableTableModal
        open={Boolean(editingEnv)}
        title={`Environment — ${editingEnv?.name ?? ""}`}
        subtitle="Highest static precedence — overrides Global and Collection variables."
        workspaceId={workspaceId}
        scope="environment"
        environmentId={editingEnv?.id ?? null}
        onClose={() => setEditingEnv(null)}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteEnv)}
        title="Delete Environment"
        message={`Delete "${confirmDeleteEnv?.name ?? ""}" and all of its variables?`}
        onClose={() => setConfirmDeleteEnv(null)}
        onConfirm={async () => {
          if (confirmDeleteEnv) {
            await deleteEnv.mutateAsync(confirmDeleteEnv.id);
          }
        }}
      />
    </div>
  );
}
