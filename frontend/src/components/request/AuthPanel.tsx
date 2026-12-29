import { Eye, EyeOff, KeyRound, Link2, Loader2, RefreshCw, Unlink } from "lucide-react";
import { useState } from "react";

import { useFetchOAuth2Token } from "../../hooks/useExecution";
import { extractApiError } from "../../lib/api";
import type { AuthConfig, AuthType } from "../../types/execution";

const MASKED_PLACEHOLDER = "••••••••";

export interface TargetTokenSyncStatus {
  state: "linked" | "excluded";
  sourceTabTitle: string;
  candidatePath: string;
  prefix: string;
  hasSessionToken?: boolean;
}

interface AuthPanelProps {
  tabId: string;
  workspaceId: string | null;
  savedRequestId: string | null;
  collectionId: string | null;
  activeEnvironmentId: string | null;
  authType: AuthType;
  authConfig: AuthConfig;
  onChangeType: (type: AuthType) => void;
  onChangeConfig: (config: AuthConfig) => void;
  onPatchTabAuthConfig: (tabId: string, patch: Partial<AuthConfig>) => void;
  tokenSyncStatus?: TargetTokenSyncStatus | null;
  onUnlinkTokenSync?: () => void;
  onRelinkTokenSync?: () => void;
}

const AUTH_OPTIONS: { value: AuthType; label: string }[] = [
  { value: "none", label: "No Auth" },
  { value: "bearer", label: "Bearer Token" },
  { value: "basic", label: "Basic Auth" },
  { value: "api_key", label: "API Key" },
  { value: "oauth2", label: "OAuth 2.0" },
];

export function AuthPanel({
  tabId,
  workspaceId,
  savedRequestId,
  collectionId,
  activeEnvironmentId,
  authType,
  authConfig,
  onChangeType,
  onChangeConfig,
  onPatchTabAuthConfig,
  tokenSyncStatus = null,
  onUnlinkTokenSync,
  onRelinkTokenSync,
}: AuthPanelProps) {
  const [showSecret, setShowSecret] = useState(false);
  const [oauthMessage, setOauthMessage] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const fetchToken = useFetchOAuth2Token();

  function patchConfig(patch: Partial<AuthConfig>) {
    onChangeConfig({ ...authConfig, ...patch });
  }

  function secretValue(raw: string | undefined): string {
    if (!raw || raw === MASKED_PLACEHOLDER) return "";
    return raw;
  }

  function secretPlaceholder(raw: string | undefined, fallback: string): string {
    return raw === MASKED_PLACEHOLDER ? "•••••••• (saved — type to replace)" : fallback;
  }

  async function handleFetchOAuthToken() {
    setOauthError(null);
    setOauthMessage(null);
    if (!authConfig.token_url?.trim() || !authConfig.client_id?.trim()) {
      setOauthError("Token URL and Client ID are required.");
      return;
    }
    if (authConfig.client_secret === MASKED_PLACEHOLDER && !savedRequestId) {
      setOauthError("Please enter the Client Secret before fetching a new token.");
      return;
    }
    const originatingTabId = tabId;
    try {
      const data = await fetchToken.mutateAsync({
        token_url: authConfig.token_url.trim(),
        client_id: authConfig.client_id.trim(),
        client_secret: authConfig.client_secret ?? "",
        scope: authConfig.scope ?? "",
        workspace_id: workspaceId,
        request_id: savedRequestId,
        collection_id: collectionId,
        environment_id: activeEnvironmentId,
      });
      onPatchTabAuthConfig(originatingTabId, {
        access_token: data.access_token,
        header_prefix: data.token_type || "Bearer",
      });
      setOauthMessage(
        data.expires_in
          ? `Access token acquired (expires in ${data.expires_in}s).`
          : "Access token acquired."
      );
    } catch (err) {
      setOauthError(extractApiError(err));
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none";

  const hasAppliedToken =
    (authType === "bearer" && Boolean((authConfig.token ?? "").trim())) ||
    (authType === "oauth2" && Boolean((authConfig.access_token ?? "").trim()));
  const isWaitingForToken = tokenSyncStatus?.state === "linked" && !hasAppliedToken;

  return (
    <div className="space-y-4 p-4">
      {tokenSyncStatus?.state === "linked" && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            isWaitingForToken
              ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${
                isWaitingForToken ? "text-amber-400" : "text-emerald-400"
              }`}
            />
            {isWaitingForToken ? (
              <span>
                Linked to{" "}
                <strong className="font-semibold text-amber-100">
                  {tokenSyncStatus.sourceTabTitle}
                </strong>{" "}
                token auto-sync —{" "}
                {tokenSyncStatus.hasSessionToken === false
                  ? `send ${tokenSyncStatus.sourceTabTitle} to populate token`
                  : "no token applied yet"}
              </span>
            ) : (
              <span>
                Token auto-synced from{" "}
                <strong className="font-semibold text-emerald-100">
                  {tokenSyncStatus.sourceTabTitle}
                </strong>
              </span>
            )}
            <span
              className={`rounded bg-slate-950/60 px-1.5 py-0.5 font-mono text-[11px] ${
                isWaitingForToken ? "text-amber-300" : "text-emerald-300"
              }`}
            >
              {tokenSyncStatus.candidatePath}
            </span>
          </div>
          {onUnlinkTokenSync && (
            <button
              type="button"
              onClick={onUnlinkTokenSync}
              className={`inline-flex items-center gap-1 rounded-md border bg-slate-950/60 px-2 py-1 text-[11px] font-medium ${
                isWaitingForToken
                  ? "border-amber-500/30 text-amber-200 hover:bg-amber-500/20"
                  : "border-emerald-500/30 text-emerald-200 hover:bg-emerald-500/20"
              }`}
            >
              <Unlink className="h-3 w-3" />
              Unlink
            </button>
          )}
        </div>
      )}

      {tokenSyncStatus?.state === "excluded" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-400">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Unlink className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span>
              Excluded from{" "}
              <strong className="font-medium text-slate-200">
                {tokenSyncStatus.sourceTabTitle}
              </strong>{" "}
              token auto-sync
            </span>
          </div>
          {onRelinkTokenSync && (
            <button
              type="button"
              onClick={onRelinkTokenSync}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/40 hover:bg-emerald-500/10"
            >
              <Link2 className="h-3 w-3" />
              Re-link
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-3">
          <label htmlFor="auth-type-select" className="text-xs font-medium text-slate-300">
            Auth Type
          </label>
          <select
            id="auth-type-select"
            value={authType}
            onChange={(e) => onChangeType(e.target.value as AuthType)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
          >
            {AUTH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {authType !== "none" && (
          <button
            type="button"
            onClick={() => setShowSecret((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {showSecret ? "Hide secrets" : "Show secrets"}
          </button>
        )}
      </div>

      {authType === "none" && (
        <p className="text-xs text-slate-500">
          This request will use no auth (or inherit its collection&apos;s default auth if configured).
        </p>
      )}

      {authType === "bearer" && (
        <div className="grid max-w-xl gap-3">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Token</label>
            <input
              type={showSecret ? "text" : "password"}
              value={secretValue(authConfig.token)}
              onChange={(e) => patchConfig({ token: e.target.value })}
              placeholder={secretPlaceholder(authConfig.token, "Paste bearer token...")}
              className={inputClass}
            />
          </div>
          <div className="max-w-xs">
            <label className="mb-1 block text-xs text-slate-400">Prefix</label>
            <input
              type="text"
              value={authConfig.prefix ?? "Bearer"}
              onChange={(e) => patchConfig({ prefix: e.target.value })}
              placeholder="Bearer"
              className={inputClass}
            />
          </div>
        </div>
      )}

      {authType === "basic" && (
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Username</label>
            <input
              type="text"
              value={authConfig.username ?? ""}
              onChange={(e) => patchConfig({ username: e.target.value })}
              placeholder="Username"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Password</label>
            <input
              type={showSecret ? "text" : "password"}
              value={secretValue(authConfig.password)}
              onChange={(e) => patchConfig({ password: e.target.value })}
              placeholder={secretPlaceholder(authConfig.password, "Password")}
              className={inputClass}
            />
          </div>
        </div>
      )}

      {authType === "api_key" && (
        <div className="grid max-w-xl gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Key</label>
            <input
              type="text"
              value={authConfig.key ?? ""}
              onChange={(e) => patchConfig({ key: e.target.value })}
              placeholder="X-API-Key"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Value</label>
            <input
              type={showSecret ? "text" : "password"}
              value={secretValue(authConfig.value)}
              onChange={(e) => patchConfig({ value: e.target.value })}
              placeholder={secretPlaceholder(authConfig.value, "Secret key value")}
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Add to</label>
            <select
              value={authConfig.add_to ?? "header"}
              onChange={(e) => patchConfig({ add_to: e.target.value as "header" | "query" })}
              className={inputClass}
            >
              <option value="header">Header</option>
              <option value="query">Query Params</option>
            </select>
          </div>
        </div>
      )}

      {authType === "oauth2" && (
        <div className="max-w-2xl space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs text-slate-400">Access Token</label>
              <input
                type={showSecret ? "text" : "password"}
                value={secretValue(authConfig.access_token)}
                onChange={(e) => patchConfig({ access_token: e.target.value })}
                placeholder={secretPlaceholder(
                  authConfig.access_token,
                  "Enter token directly or fetch below"
                )}
                className={inputClass}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Header Prefix</label>
              <input
                type="text"
                value={authConfig.header_prefix ?? "Bearer"}
                onChange={(e) => patchConfig({ header_prefix: e.target.value })}
                placeholder="Bearer"
                className={inputClass}
              />
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/50 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">
                Fetch Token (Client Credentials Grant)
              </span>
              <button
                type="button"
                onClick={handleFetchOAuthToken}
                disabled={fetchToken.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                {fetchToken.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                Get New Token
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-slate-400">Token URL</label>
                <input
                  type="text"
                  value={authConfig.token_url ?? ""}
                  onChange={(e) => patchConfig({ token_url: e.target.value })}
                  placeholder="https://auth.example.com/oauth/token"
                  className={inputClass}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Client ID</label>
                <input
                  type="text"
                  value={authConfig.client_id ?? ""}
                  onChange={(e) => patchConfig({ client_id: e.target.value })}
                  placeholder="client_id"
                  className={inputClass}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Client Secret</label>
                <input
                  type={showSecret ? "text" : "password"}
                  value={secretValue(authConfig.client_secret)}
                  onChange={(e) => patchConfig({ client_secret: e.target.value })}
                  placeholder={secretPlaceholder(authConfig.client_secret, "client_secret")}
                  className={inputClass}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-slate-400">Scope (optional)</label>
                <input
                  type="text"
                  value={authConfig.scope ?? ""}
                  onChange={(e) => patchConfig({ scope: e.target.value })}
                  placeholder="read:users write:orders"
                  className={inputClass}
                />
              </div>
            </div>

            {oauthMessage && <p className="text-xs text-emerald-400">{oauthMessage}</p>}
            {oauthError && <p className="text-xs text-rose-400">{oauthError}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
