import { X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { useCollectionsTree } from "../../hooks/useCollections";
import { useCreateMonitor } from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import type { CollectionTreeNode, Environment, FolderTreeNode } from "../../types/collections";
import type { Monitor } from "../../types/monitoring";

interface CreateMonitorModalProps {
  open: boolean;
  workspaceId: string | null;
  environments: Environment[];
  onClose: () => void;
  onCreated: (monitor: Monitor) => void;
}

const INTERVAL_OPTIONS = [
  { value: 30, label: "Every 30 seconds" },
  { value: 60, label: "Every 1 minute" },
  { value: 300, label: "Every 5 minutes" },
  { value: 900, label: "Every 15 minutes" },
  { value: 1800, label: "Every 30 minutes" },
  { value: 3600, label: "Every 1 hour" },
  { value: 21600, label: "Every 6 hours" },
  { value: 86400, label: "Every 24 hours" },
];

function flattenCollectionRequests(collections: CollectionTreeNode[]) {
  const items: { id: string; label: string; name: string }[] = [];
  function walk(folder: FolderTreeNode, prefix: string) {
    const next = `${prefix} / ${folder.name}`;
    for (const r of folder.requests) {
      items.push({ id: r.id, label: `${next} / [${r.method}] ${r.name}`, name: r.name });
    }
    for (const sub of folder.subfolders) walk(sub, next);
  }
  for (const c of collections) {
    for (const r of c.requests) {
      items.push({ id: r.id, label: `${c.name} / [${r.method}] ${r.name}`, name: r.name });
    }
    for (const f of c.folders) walk(f, c.name);
  }
  return items;
}

export function CreateMonitorModal({
  open,
  workspaceId,
  environments,
  onClose,
  onCreated,
}: CreateMonitorModalProps) {
  const { data: collections = [] } = useCollectionsTree(open ? workspaceId : null);
  const createMonitor = useCreateMonitor();

  const requests = useMemo(() => flattenCollectionRequests(collections), [collections]);

  const [name, setName] = useState("");
  const [requestId, setRequestId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [intervalSeconds, setIntervalSeconds] = useState(60);
  const [failureThreshold, setFailureThreshold] = useState("2");
  const [latencyThreshold, setLatencyThreshold] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName("");
    setRequestId(requests[0]?.id ?? "");
    setEnvironmentId("");
    setIntervalSeconds(60);
    setFailureThreshold("2");
    setLatencyThreshold("");
    setWebhookUrl("");
    // Reset only when modal opens; do not wipe form on background collection refetches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open && !requestId && requests.length > 0) {
      setRequestId(requests[0].id);
    }
  }, [open, requestId, requests]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!workspaceId) return;
    setError(null);
    if (!name.trim()) {
      setError("Monitor name is required.");
      return;
    }
    if (!requestId) {
      setError("Save a request into a Collection first to monitor it.");
      return;
    }
    const parsedFail = Number(failureThreshold);
    if (!Number.isInteger(parsedFail) || parsedFail < 1 || parsedFail > 20) {
      setError("Failure threshold must be an integer between 1 and 20.");
      return;
    }
    let parsedLatency: number | null = null;
    if (latencyThreshold.trim() !== "") {
      const num = Number(latencyThreshold);
      if (!Number.isFinite(num) || num < 50 || num > 120000) {
        setError("Latency alert threshold must be between 50 ms and 120,000 ms.");
        return;
      }
      parsedLatency = Math.round(num);
    }
    try {
      const created = await createMonitor.mutateAsync({
        workspace: workspaceId,
        request: requestId,
        environment: environmentId || null,
        name: name.trim(),
        interval_seconds: intervalSeconds,
        is_active: true,
        failure_threshold: parsedFail,
        latency_threshold_ms: parsedLatency,
        webhook_url: webhookUrl.trim(),
      });
      onCreated(created);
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
      aria-label="Create API Monitor"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-100">Create API Monitor</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close create monitor dialog"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5 text-xs">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-300"
            >
              {error}
            </div>
          )}

          <div>
            <label className="mb-1.5 block font-medium text-slate-300">Monitor Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Local API Health Check"
              autoFocus
              required
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-slate-300">Saved Request</label>
            {requests.length === 0 ? (
              <p className="text-slate-500">
                No saved requests yet — save a request into a Collection first.
              </p>
            ) : (
              <select
                value={requestId}
                onChange={(e) => {
                  setRequestId(e.target.value);
                  const found = requests.find((r) => r.id === e.target.value);
                  if (found && !name.trim()) setName(`${found.name} Monitor`);
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {requests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block font-medium text-slate-300">Check Interval</label>
              <select
                value={intervalSeconds}
                onChange={(e) => setIntervalSeconds(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block font-medium text-slate-300">Environment</label>
              <select
                value={environmentId}
                onChange={(e) => setEnvironmentId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">None</option>
                {environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block font-medium text-slate-300">
                Failure Threshold
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={failureThreshold}
                onChange={(e) => setFailureThreshold(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block font-medium text-slate-300">
                Latency Alert (ms)
              </label>
              <input
                type="number"
                min={50}
                max={120000}
                value={latencyThreshold}
                onChange={(e) => setLatencyThreshold(e.target.value)}
                placeholder="Optional (e.g. 500)"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-slate-300">
              Alert Webhook URL <span className="font-normal text-slate-500">(optional)</span>
            </label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://hooks.slack.com/services/..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMonitor.isPending || requests.length === 0}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {createMonitor.isPending ? "Creating..." : "Create Monitor"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
