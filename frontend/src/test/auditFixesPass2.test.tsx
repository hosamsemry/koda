import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TextInputModal } from "../components/common/Dialogs";
import { SecretHostConfirmDialog } from "../components/common/SecretHostConfirmDialog";
import { VariableTableModal } from "../components/environments/VariableTableModal";
import { apiClient } from "../lib/api";
import {
  buildCurlCommand,
  normalizeRequestUrl,
  sanitizeAuthConfig,
} from "../lib/format";
import {
  postWithSecretHostConfirmation,
  useSecretHostPrompt,
} from "../lib/secretHosts";
import { extractTabVariableNames } from "../lib/variablePreview";
import { createDefaultTab, useRequestStore } from "../store/useRequestStore";

function confirmationError(host: string): AxiosError {
  const response = {
    status: 409,
    data: {
      error: {
        code: "secret_host_confirmation_required",
        message: "Not sent",
        details: { host, secrets: [{ kind: "variable", name: "api_secret" }] },
      },
    },
  } as AxiosResponse;
  return new AxiosError("Conflict", "ERR_BAD_REQUEST", undefined, undefined, response);
}

describe("Pass-2 Full Audit Frontend Regressions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSecretHostPrompt.setState({ queue: [], pending: null });
  });

  it("H-6 & Low: hardens cURL against -F file reads, CLI option injection, and normalizes templated ports", () => {
    const tab = createDefaultTab({
      method: "POST",
      url: "-K /etc/passwd",
      bodyType: "form_data",
      bodyForm: [{ id: "1", key: "bio", value: "@/etc/passwd", enabled: true }],
      authType: "api_key",
      authConfig: { key: "  X-Key  ", value: "tok", add_to: "header" },
    });

    const curl = buildCurlCommand(tab);
    expect(curl).toContain("curl -X 'POST'");
    expect(curl).toContain("--form-string 'bio=@/etc/passwd'");
    expect(curl).not.toContain(" -F ");
    expect(curl).toContain("-- '-K /etc/passwd'");
    expect(curl).toContain("-H 'X-Key: tok'");

    expect(normalizeRequestUrl("localhost:{{port}}/api")).toBe("http://localhost:{{port}}/api");
    expect(normalizeRequestUrl("https://api.example.com:{{port}}/v1")).toBe(
      "https://api.example.com:{{port}}/v1"
    );
  });

  it("H-7: sanitizeAuthConfig strips stale secrets and extractTabVariableNames ignores inactive auth keys", () => {
    const stale = {
      token: "••••••••",
      prefix: "Bearer",
      username: "admin",
      password: "{{basic_pass}}",
      key: "X-API-Key",
      value: "{{api_key}}",
    };

    expect(sanitizeAuthConfig("none", stale)).toEqual({});
    expect(sanitizeAuthConfig("bearer", stale)).toEqual({
      token: "••••••••",
      prefix: "Bearer",
    });
    expect(sanitizeAuthConfig("api_key", stale)).toEqual({
      key: "X-API-Key",
      value: "{{api_key}}",
    });

    const tab = createDefaultTab({
      url: "https://api.example.com",
      authType: "bearer",
      authConfig: stale,
    });
    const vars = extractTabVariableNames(tab);
    expect(vars).not.toContain("basic_pass");
    expect(vars).not.toContain("api_key");
  });

  it("M-4: SecretHostConfirmDialog resets keyboard focus to Don't send on queued prompts", async () => {
    vi.spyOn(apiClient, "post")
      .mockRejectedValueOnce(confirmationError("first.example"))
      .mockRejectedValueOnce(confirmationError("second.example"))
      .mockResolvedValueOnce({ data: { ok: 1 } })
      .mockResolvedValueOnce({ data: { ok: 2 } });

    render(<SecretHostConfirmDialog />);

    const p1 = postWithSecretHostConfirmation("/execution/send/", { url: "https://first.example" });
    const p2 = postWithSecretHostConfirmation("/execution/send/", { url: "https://second.example" });

    expect(await screen.findByText("first.example")).toBeInTheDocument();
    const allowBtn = screen.getByRole("button", { name: "Allow and send" });
    allowBtn.focus();
    expect(document.activeElement).toBe(allowBtn);

    fireEvent.click(allowBtn);
    await expect(p1).resolves.toEqual({ data: { ok: 1 } });

    expect(await screen.findByText("second.example")).toBeInTheDocument();
    const declineBtn = screen.getByRole("button", { name: "Don’t send" });
    await waitFor(() => {
      expect(document.activeElement).toBe(declineBtn);
    });

    fireEvent.click(declineBtn);
    await expect(p2).rejects.toThrow();
  });

  it("H-12: VariableTableModal waits for fresh refetch instead of latching stale cache on reopen", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Pre-seed stale cache and mark it invalidated
    qc.setQueryData(["scoped-variables", "ws-1", "environment", null, "env-1"], [
      { id: "v1", key: "OLD_VAR", value: "stale", is_secret: false, enabled: true },
    ]);
    await qc.invalidateQueries({ queryKey: ["scoped-variables"] });

    let resolveGet!: (val: { data: unknown[] }) => void;
    const getPromise = new Promise<{ data: unknown[] }>((res) => {
      resolveGet = res;
    });
    vi.spyOn(apiClient, "get").mockReturnValue(getPromise as never);

    render(
      <QueryClientProvider client={qc}>
        <VariableTableModal
          open={true}
          onClose={vi.fn()}
          title="Env Vars"
          workspaceId="ws-1"
          scope="environment"
          environmentId="env-1"
        />
      </QueryClientProvider>
    );

    // While refetch is in flight, Save must remain disabled and stale OLD_VAR must not latch
    expect(screen.getByRole("button", { name: /Save Variables/i })).toBeDisabled();

    resolveGet({
      data: [{ id: "v2", key: "FRESH_VAR", value: "latest", is_secret: false, enabled: true }],
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue("FRESH_VAR")).toBeInTheDocument();
    });
    expect(screen.queryByDisplayValue("OLD_VAR")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save Variables/i })).toBeEnabled();
  });

  it("Low: TextInputModal ignores Escape, backdrop, and Cancel while submission is in flight", async () => {
    let resolveSubmit!: () => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveSubmit = res;
        })
    );
    const onClose = vi.fn();

    render(
      <TextInputModal
        open={true}
        title="Rename"
        label="Name"
        initialValue="Alpha"
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();

    resolveSubmit();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("Low: markTabSaved supports keepDirty option until rule sync succeeds", () => {
    const fresh = createDefaultTab({ title: "Draft", isDirty: true });
    useRequestStore.setState({
      tabs: [fresh],
      activeTabId: fresh.id,
      currentWorkspaceId: "ws-1",
      tabsByWorkspace: {},
      activeTabByWorkspace: {},
    });

    useRequestStore.getState().markTabSaved(
      fresh.id,
      {
        id: "req-1",
        collection: "col-1",
        folder: null,
        name: "Saved Name",
        method: "GET",
        url: "https://api.example.com",
        query_params: [],
        headers: [],
        body_type: "none",
        body_raw: "",
        body_raw_content_type: "text/plain",
        body_form: [],
        auth_type: "none",
        auth_config: {},
        timeout_ms: null,
        verify_ssl: true,
        follow_redirects: true,
        description: "",
        position: 0,
        created_at: "",
        updated_at: "",
      },
      { keepDirty: true }
    );

    const updated = useRequestStore.getState().tabs[0];
    expect(updated.savedRequestId).toBe("req-1");
    expect(updated.isDirty).toBe(true);
  });

  it("Canceling AbortSignal dismisses a pending SecretHostPrompt and aborts postWithSecretHostConfirmation", async () => {
    vi.spyOn(apiClient, "post").mockRejectedValueOnce(confirmationError("new.example.com"));

    const controller = new AbortController();
    const promise = postWithSecretHostConfirmation(
      "/execution/send/",
      { url: "https://new.example.com" },
      { signal: controller.signal }
    );

    await waitFor(() => {
      expect(useSecretHostPrompt.getState().pending?.host).toBe("new.example.com");
    });

    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: "CanceledError" });
    expect(useSecretHostPrompt.getState().pending).toBeNull();
    expect(useSecretHostPrompt.getState().queue).toHaveLength(0);
  });
});
