import { fireEvent, render, screen } from "@testing-library/react";
import { AxiosError } from "axios";
import { describe, expect, it, vi } from "vitest";

import { TestsPanel } from "../components/request/TestsPanel";
import { extractApiError } from "../lib/api";
import {
  buildCurlCommand,
  formatBytes,
  normalizeRequestUrl,
  tryFormatJson,
} from "../lib/format";
import { createDefaultTab, useRequestStore } from "../store/useRequestStore";

describe("format utilities", () => {
  it("formats bytes cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1024 * 1024 * 2)).toBe("2.00 MB");
  });

  it("pretty formats valid JSON and preserves invalid text", () => {
    const valid = tryFormatJson('{"a":1,"b":[2,3]}');
    expect(valid.valid).toBe(true);
    expect(valid.formatted).toContain('\n  "a": 1');

    const invalid = tryFormatJson("{bad json");
    expect(invalid.valid).toBe(false);
    expect(invalid.formatted).toBe("{bad json");
  });

  it("generates cURL command with method, headers, bearer auth, and JSON body", () => {
    const tab = createDefaultTab({
      method: "POST",
      url: "http://127.0.0.1:8000/api/items",
      queryParams: [{ id: "1", key: "dry_run", value: "true", enabled: true }],
      headers: [{ id: "2", key: "X-Client", value: "getman", enabled: true }],
      authType: "bearer",
      authConfig: { token: "tok123" },
      bodyType: "json",
      bodyRaw: '{"name":"widget"}',
    });

    const curl = buildCurlCommand(tab);
    expect(curl).toContain("curl -X 'POST'");
    expect(curl).toContain("X-Client: getman");
    expect(curl).toContain("Authorization: Bearer tok123");
    expect(curl).toContain("Content-Type: application/json");
    expect(curl).toContain("dry_run=true");
  });
});

describe("useRequestStore", () => {
  it("starts with a blank Untitled Request tab on first launch", () => {
    const initial = useRequestStore.getState().tabs[0];
    expect(initial.title).toBe("Untitled Request");
    expect(initial.url).toBe("");
    expect(initial.hasCustomTitle).toBe(false);
  });

  it("creates, duplicates, updates, and closes tabs cleanly", () => {
    const store = useRequestStore.getState();
    const initialCount = store.tabs.length;

    const newId = store.createTab({ title: "Users API", method: "POST", url: "http://localhost/users" });
    expect(useRequestStore.getState().tabs.length).toBe(initialCount + 1);
    expect(useRequestStore.getState().activeTabId).toBe(newId);

    useRequestStore.getState().updateActiveTab({ method: "PUT" });
    expect(useRequestStore.getState().tabs.find((t) => t.id === newId)?.method).toBe("PUT");

    useRequestStore.getState().duplicateTab(newId);
    expect(useRequestStore.getState().tabs.length).toBe(initialCount + 2);

    useRequestStore.getState().closeTab(newId);
    expect(useRequestStore.getState().tabs.find((t) => t.id === newId)).toBeUndefined();
  });

  it("updates auto-titled tab continuously as URL is typed", () => {
    const id = useRequestStore.getState().createTab();
    useRequestStore.getState().updateActiveTab({ url: "h" });
    useRequestStore.getState().updateActiveTab({ url: "http://127.0.0.1:8000/api/items" });
    expect(useRequestStore.getState().tabs.find((t) => t.id === id)?.title).toBe(
      "127.0.0.1:8000/api/items"
    );
    useRequestStore.getState().closeTab(id);
  });

  it("loads history without duplicating query params and restores form body", () => {
    useRequestStore.getState().loadFromHistory({
      id: "h-1",
      workspace: "ws-1",
      method: "POST",
      url: "http://127.0.0.1:8000/api/login?next=%2Fhome",
      query_params: [
        { key: "next", value: "/home", enabled: true },
        { key: "debug", value: "1", enabled: false },
      ],
      request_headers: { "X-Test": "1", Authorization: "[REDACTED]" },
      body_type: "urlencoded",
      request_body: "username=dev&password=%5BREDACTED%5D",
      auth_type: "bearer",
      status_code: 200,
      status_text: "OK",
      response_headers: {},
      response_body: '{"ok":true}',
      response_body_truncated: false,
      response_content_type: "application/json",
      response_size_bytes: 11,
      response_time_ms: 15,
      is_error: false,
      error_message: "",
      executed_at: "2026-12-25T12:00:00Z",
    });

    const loaded = useRequestStore.getState().tabs.at(-1)!;
    expect(loaded.url).toBe("http://127.0.0.1:8000/api/login");
    expect(loaded.queryParams.filter((p) => p.key === "next")).toHaveLength(1);
    expect(loaded.queryParams.find((p) => p.key === "debug")?.enabled).toBe(false);
    expect(loaded.headers.find((h) => h.key === "Authorization")).toBeUndefined();
    expect(loaded.bodyForm.find((f) => f.key === "username")?.value).toBe("dev");
    expect(loaded.bodyForm.find((f) => f.key === "password")?.value).toBe("");
    useRequestStore.getState().closeTab(loaded.id);
  });
});

describe("URL normalization and API error extraction", () => {
  it("normalizes missing http scheme while preserving explicit schemes", () => {
    expect(normalizeRequestUrl("127.0.0.1:8000/health")).toBe("http://127.0.0.1:8000/health");
    expect(normalizeRequestUrl("https://httpbin.org/get")).toBe("https://httpbin.org/get");
    expect(normalizeRequestUrl("file:///etc/passwd")).toBe("file:///etc/passwd");
    expect(normalizeRequestUrl("{{base_url}}/users")).toBe("{{base_url}}/users");
  });

  it("opens saved requests without duplicating tabs and tracks dirty state", () => {
    const saved = {
      id: "req-42",
      collection: "col-1",
      folder: null,
      name: "List Users",
      description: "Fetch users",
      method: "GET" as const,
      url: "{{base_url}}/users",
      query_params: [{ key: "page", value: "1", enabled: true }],
      headers: [],
      body_type: "none" as const,
      body_raw: "",
      body_form: [],
      body_raw_content_type: "text/plain",
      auth_type: "bearer" as const,
      auth_config: { token: "••••••••", prefix: "Bearer" },
      timeout_ms: null,
      follow_redirects: true,
      verify_ssl: true,
      position: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const countBefore = useRequestStore.getState().tabs.length;
    useRequestStore.getState().openSavedRequest(saved);
    useRequestStore.getState().openSavedRequest(saved); // should focus existing tab, not duplicate
    expect(useRequestStore.getState().tabs.length).toBe(countBefore + 1);

    const active = useRequestStore.getState().tabs.find(
      (t) => t.id === useRequestStore.getState().activeTabId
    )!;
    expect(active.isDirty).toBe(false);

    useRequestStore.getState().updateActiveTab({ url: "{{base_url}}/users?active=true" });
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === active.id)?.isDirty
    ).toBe(true);

    useRequestStore.getState().unlinkDeletedRequest("req-42");
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === active.id)?.savedRequestId
    ).toBeNull();
    useRequestStore.getState().closeTab(active.id);
  });

  it("isolates and preserves tabs when switching workspaces and unlinks deleted collections", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-alpha");
    const alphaTabId = useRequestStore.getState().createTab({
      title: "Alpha Endpoint",
      savedRequestId: "req-alpha",
      collectionId: "col-alpha",
    });

    useRequestStore.getState().setWorkspace("ws-beta");
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === alphaTabId)
    ).toBeUndefined();

    useRequestStore.getState().setWorkspace("ws-alpha");
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === alphaTabId)?.collectionId
    ).toBe("col-alpha");

    useRequestStore.getState().unlinkDeletedCollection("col-alpha");
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === alphaTabId)?.savedRequestId
    ).toBeNull();
    useRequestStore.getState().closeTab(alphaTabId);
  });

  it("extracts field validation details from DRF error envelope", () => {
    const err = new AxiosError("Bad Request", "400", undefined, undefined, {
      status: 400,
      statusText: "Bad Request",
      headers: {},
      config: {} as never,
      data: {
        error: {
          code: "invalid",
          message: "Request failed.",
          details: { name: ["Workspace name cannot be blank."] },
        },
      },
    });
    expect(extractApiError(err)).toBe("name: Workspace name cannot be blank.");
  });
});

describe("TestsPanel declarative assertions and extractors", () => {
  it("adds assertion and extractor rules via buttons", () => {
    const onAssertions = vi.fn();
    const onExtractors = vi.fn();

    render(
      <TestsPanel
        assertions={[]}
        extractors={[]}
        onChangeAssertions={onAssertions}
        onChangeExtractors={onExtractors}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Add Assertion/i }));
    expect(onAssertions).toHaveBeenCalledWith([
      expect.objectContaining({ target: "status_code", operator: "eq", expected_value: "200" }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Add Extractor/i }));
    expect(onExtractors).toHaveBeenCalledWith([
      expect.objectContaining({ source: "json_path", target_variable: "extracted_id" }),
    ]);
  });
});
