import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmModal } from "../components/common/Dialogs";
import { SecretHostConfirmDialog } from "../components/common/SecretHostConfirmDialog";
import { ApplyTokenModal } from "../components/request/ApplyTokenModal";
import { VariablePreviewBar } from "../components/request/VariablePreviewBar";
import { apiClient } from "../lib/api";
import { buildResolvedVariableMap } from "../lib/variablePreview";
import {
  postWithSecretHostConfirmation,
  useSecretHostPrompt,
} from "../lib/secretHosts";
import { useRequestStore } from "../store/useRequestStore";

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

describe("2026 Full Audit Frontend Regressions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSecretHostPrompt.setState({ queue: [], pending: null });
  });

  it("HIGH-10: queues concurrent secret-host prompts in FIFO order without cross-approval", async () => {
    const post = vi
      .spyOn(apiClient, "post")
      .mockRejectedValueOnce(confirmationError("first.example"))
      .mockRejectedValueOnce(confirmationError("second.example"))
      .mockResolvedValueOnce({ data: { which: "first" } })
      .mockResolvedValueOnce({ data: { which: "second" } });

    render(<SecretHostConfirmDialog />);

    const req1 = postWithSecretHostConfirmation("/execution/send/", { url: "https://first.example" });
    const req2 = postWithSecretHostConfirmation("/execution/send/", { url: "https://second.example" });

    expect(await screen.findByText("first.example")).toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Allow and send" }));
    await expect(req1).resolves.toEqual({ data: { which: "first" } });

    expect(await screen.findByText("second.example")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Allow and send" }));
    await expect(req2).resolves.toEqual({ data: { which: "second" } });

    expect(post).toHaveBeenCalledTimes(4);
    expect(post.mock.calls[2][1]).toEqual({
      url: "https://first.example",
      allow_secret_hosts: ["first.example"],
    });
    expect(post.mock.calls[3][1]).toEqual({
      url: "https://second.example",
      allow_secret_hosts: ["second.example"],
    });
  });

  it("HIGH-13: ConfirmModal preserves busy state and error banner across parent re-renders", async () => {
    let rejectConfirm!: (err: Error) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConfirm = reject;
        })
    );

    const { rerender } = render(
      <ConfirmModal
        open
        title="Delete Resource"
        message="Are you sure?"
        onClose={() => {}}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Deleting..." })).toBeDisabled();

    // Parent re-renders with a fresh inline onClose while mutation is in flight
    rerender(
      <ConfirmModal
        open
        title="Delete Resource"
        message="Are you sure?"
        onClose={() => {}}
        onConfirm={onConfirm}
      />
    );
    expect(screen.getByRole("button", { name: "Deleting..." })).toBeDisabled();

    await act(async () => {
      rejectConfirm(new Error("Server refused delete"));
    });

    expect(await screen.findByText("Server refused delete")).toBeInTheDocument();

    // Re-rendering with a new onClose must not wipe the error banner
    rerender(
      <ConfirmModal
        open
        title="Delete Resource"
        message="Are you sure?"
        onClose={() => {}}
        onConfirm={onConfirm}
      />
    );
    expect(screen.getByText("Server refused delete")).toBeInTheDocument();
  });

  it("MED-18: removeWorkspace resets active workspace tabs so they do not bleed into the next workspace", () => {
    useRequestStore.getState().setWorkspace("ws-delete-me");
    useRequestStore.getState().createTab({ title: "Secret WS Tab", url: "https://private.local" });
    expect(useRequestStore.getState().tabs.some((t) => t.title === "Secret WS Tab")).toBe(true);

    useRequestStore.getState().removeWorkspace("ws-delete-me");
    expect(useRequestStore.getState().currentWorkspaceId).toBeNull();
    expect(useRequestStore.getState().tabs.some((t) => t.title === "Secret WS Tab")).toBe(false);

    useRequestStore.getState().setWorkspace("ws-clean");
    expect(useRequestStore.getState().tabs.some((t) => t.title === "Secret WS Tab")).toBe(false);
  });

  it("MED-19: ApplyTokenModal keeps user token edits and unchecked tabs when otherTabs updates", () => {
    const baseTab = useRequestStore.getState().tabs[0];
    const initialTabs = [
      { ...baseTab, id: "tab-1", title: "Orders", url: "https://api.example.com/orders" },
      { ...baseTab, id: "tab-2", title: "Users", url: "https://api.example.com/users" },
    ];
    const onApply = vi.fn();
    const detected = [
      {
        id: "tok-1",
        token: "initial-jwt-token",
        prefix: "Bearer",
        source: "json" as const,
        path: "access_token",
        label: "access_token",
        isJwt: false,
        priority: 1,
      },
    ];

    const { rerender } = render(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={initialTabs}
        onClose={() => {}}
        onApply={onApply}
        onCreateTabWithToken={() => {}}
      />
    );

    const tokenInput = screen.getByDisplayValue("initial-jwt-token");
    fireEvent.change(tokenInput, { target: { value: "edited-jwt-token" } });

    const usersCheckbox = screen.getByLabelText(/Users/i);
    expect(usersCheckbox).toBeChecked();
    fireEvent.click(usersCheckbox); // uncheck tab-2
    expect(usersCheckbox).not.toBeChecked();

    // Background update to otherTabs (e.g., tab-1 title updated) must not wipe user edits or re-check tab-2
    rerender(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={[
          { ...initialTabs[0], title: "Orders (updated)" },
          initialTabs[1],
        ]}
        onClose={() => {}}
        onApply={onApply}
        onCreateTabWithToken={() => {}}
      />
    );

    expect(screen.getByDisplayValue("edited-jwt-token")).toBeInTheDocument();
    expect(screen.getByLabelText(/Orders \(updated\)/i)).toBeChecked();
    expect(screen.getByLabelText(/Users/i)).not.toBeChecked();
  });

  it("MED-20: VariablePreviewBar treats Object.prototype properties as unresolved", async () => {
    const vars = buildResolvedVariableMap({
      globalVars: [{ key: "base_url", value: "https://api.example.com", is_secret: false, enabled: true }],
    });

    expect(Object.prototype.hasOwnProperty.call(vars, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(vars, "toString")).toBe(false);

    const tab = {
      ...useRequestStore.getState().tabs[0],
      url: "{{base_url}}/{{constructor}}/{{toString}}",
    };

    render(<VariablePreviewBar tab={tab} resolvedVariables={vars} />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Variable constructor unresolved" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Variable toString unresolved" })
      ).toBeInTheDocument();
    });
  });
});
