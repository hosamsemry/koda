import { ShieldAlert } from "lucide-react";
import { useEffect, useRef } from "react";

import { useSecretHostPrompt, type SecretHostRequest } from "../../lib/secretHosts";

function describe(secret: SecretHostRequest["secrets"][number]): string {
  if (secret.kind === "variable") return `Secret variable ${secret.name}`;
  if (secret.kind === "collection_auth") return `Default credentials of collection “${secret.name}”`;
  return `Saved credentials of request “${secret.name}”`;
}

/** Asks before a stored secret is sent to a host it has not been sent to before. */
export function SecretHostConfirmDialog() {
  const pending = useSecretHostPrompt((s) => s.pending);
  const queueLength = useSecretHostPrompt((s) => s.queue.length);
  const answer = useSecretHostPrompt((s) => s.answer);
  const declineBtnRef = useRef<HTMLButtonElement>(null);
  const pendingId = pending?.id;

  useEffect(() => {
    if (!pending) return;
    const currentId = pending.id;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") answer(false, currentId);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pending, answer]);

  useEffect(() => {
    if (pendingId !== undefined) {
      declineBtnRef.current?.focus();
    }
  }, [pendingId]);

  if (!pending) return null;

  const currentId = pending.id;

  return (
    <div
      key={pending.id}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="secret-host-title"
      aria-describedby="secret-host-body"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) answer(false, currentId);
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-start gap-3 p-5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 id="secret-host-title" className="text-sm font-semibold text-slate-100">
                Send stored secrets to a new host?
              </h2>
              {queueLength > 1 && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  1 of {queueLength}
                </span>
              )}
            </div>
            <div id="secret-host-body" className="mt-1 text-xs leading-relaxed text-slate-400">
              <p>This request would send secrets Koda has stored for you to</p>
              <p className="my-2 break-all rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-slate-100">
                {pending.host}
              </p>
              <p>They have not been sent there before:</p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-slate-300">
                {pending.secrets.map((secret) => (
                  <li key={`${secret.kind}:${secret.name}`}>{describe(secret)}</li>
                ))}
              </ul>
              <p className="mt-2">
                Allow only if you recognise this host. Koda will not ask again for it.
              </p>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
          <button
            ref={declineBtnRef}
            type="button"
            autoFocus
            onClick={() => answer(false, currentId)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Don’t send
          </button>
          <button
            type="button"
            onClick={() => answer(true, currentId)}
            className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            Allow and send
          </button>
        </div>
      </div>
    </div>
  );
}
