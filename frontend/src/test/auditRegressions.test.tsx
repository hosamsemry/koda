import { fireEvent, render, screen } from "@testing-library/react";
import { AxiosError } from "axios";
import { describe, expect, it, vi } from "vitest";

import { ConfirmModal } from "../components/common/Dialogs";
import { extractApiError } from "../lib/api";
import { buildCurlCommand } from "../lib/format";
import { useRequestStore } from "../store/useRequestStore";
import type { SavedApiRequest } from "../types/collections";
import type { ExecutionResponse } from "../types/execution";

describe("Full Audit Frontend Regressions", () => {
  it("strips masked auth secrets when duplicating or unlinking a saved request tab", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-audit-1");
    const savedReq: SavedApiRequest = {
      id: "req-secret-1",
      collection: "col-1",
      folder: "fld-1",
      name: "Secret API",
      description: "",
      method: "GET",
      url: "https://api.example.com/secret",
      query_params: [],
      headers: [],
      body_type: "none",
      body_raw: "",
      body_form: [],
      body_raw_content_type: "text/plain",
      auth_type: "bearer",
      auth_config: { token: "••••••••", prefix: "Bearer" },
      timeout_ms: null,
      follow_redirects: true,
      verify_ssl: true,
      position: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    store.openSavedRequest(savedReq);
    const savedTab = useRequestStore.getState().tabs.find((t) => t.savedRequestId === "req-secret-1")!;
    expect(savedTab.authConfig.token).toBe("••••••••");

    useRequestStore.getState().duplicateTab(savedTab.id);
    const dupTab = useRequestStore.getState().tabs.find((t) => t.id === useRequestStore.getState().activeTabId)!;
    expect(dupTab.savedRequestId).toBeNull();
    expect(dupTab.authConfig.token).toBe("");

    useRequestStore.getState().unlinkDeletedRequest("req-secret-1");
    const unlinked = useRequestStore.getState().tabs.find((t) => t.id === savedTab.id)!;
    expect(unlinked.savedRequestId).toBeNull();
    expect(unlinked.authConfig.token).toBe("");
  });

  it("applies in-flight setTabResponse even after switching workspaces", () => {
    useRequestStore.getState().setWorkspace("ws-a");
    const tabAId = useRequestStore.getState().createTab({ title: "WS A Request" });
    useRequestStore.getState().setWorkspace("ws-b");

    const resp: ExecutionResponse = {
      history_id: "h-1",
      method: "GET",
      url: "https://api.example.com/ping",
      final_url: "https://api.example.com/ping",
      status_code: 200,
      status_text: "OK",
      response_headers: {},
      response_body: '{"ok":true}',
      response_body_truncated: false,
      response_content_type: "application/json",
      is_json: true,
      response_size_bytes: 11,
      response_headers_size_bytes: 0,
      response_time_ms: 15,
      redirect_count: 0,
      is_error: false,
      error_message: "",
    };

    useRequestStore.getState().setTabResponse(tabAId, resp);
    useRequestStore.getState().setWorkspace("ws-a");
    const restored = useRequestStore.getState().tabs.find((t) => t.id === tabAId);
    expect(restored?.response?.status_code).toBe(200);
  });

  it("builds accurate cURL without leaking masked secrets or corrupting fragments", () => {
    const tab = {
      ...useRequestStore.getState().tabs[0],
      method: "POST" as const,
      url: "https://api.example.com/items#section",
      queryParams: [{ id: "1", key: "page", value: "2", enabled: true }],
      headers: [{ id: "2", key: "content-type", value: "application/custom+json", enabled: true }],
      bodyType: "json" as const,
      bodyRaw: '{"a":1}',
      authType: "bearer" as const,
      authConfig: { token: "••••••••", prefix: "Bearer" },
    };

    const cmd = buildCurlCommand(tab);
    expect(cmd).not.toContain("••••••••");
    expect(cmd).toContain("Bearer <TOKEN>");
    expect(cmd).toContain("https://api.example.com/items?page=2#section");
    expect(cmd).not.toContain("Content-Type: application/json");
  });

  it("formats nested DRF validation details and JSON string error payloads cleanly", () => {
    const nestedErr = new AxiosError("Bad Request", "400", undefined, undefined, {
      status: 400,
      statusText: "Bad Request",
      headers: {},
      config: {} as never,
      data: {
        error: {
          message: "Request failed.",
          details: { assertions: [{}, { target: ["Invalid choice"] }] },
        },
      },
    });
    const formatted = extractApiError(nestedErr);
    expect(formatted).not.toContain("[object Object]");
    expect(formatted).toContain("Invalid choice");

    const textErr = new AxiosError("Bad Request", "400", undefined, undefined, {
      status: 400,
      statusText: "Bad Request",
      headers: {},
      config: {} as never,
      data: JSON.stringify({ error: { message: "Unsupported export format" } }),
    });
    expect(extractApiError(textErr)).toBe("Unsupported export format");
  });

  it("ConfirmModal catches rejected onConfirm and renders error banner", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn().mockRejectedValue(new Error("Delete forbidden"));

    render(
      <ConfirmModal
        open
        title="Delete Item"
        message="Are you sure?"
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete forbidden")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
