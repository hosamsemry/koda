import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RequestBuilder } from "../components/request/RequestBuilder";
import { apiClient } from "../lib/api";
import { looksLikeCurl, parseCurlCommand } from "../lib/curlParser";
import { composeDisplayUrl, syncUrlToQueryParams } from "../lib/urlParams";
import { createEmptyRow, useRequestStore } from "../store/useRequestStore";

describe("cURL command parser", () => {
  it("detects cURL commands and ignores normal URLs", () => {
    expect(looksLikeCurl("curl https://api.example.com/users")).toBe(true);
    expect(looksLikeCurl("$ curl -X POST https://api.example.com")).toBe(true);
    expect(looksLikeCurl("https://api.example.com/curl")).toBe(false);
  });

  it("parses multiline POSIX cURL with Bearer auth, headers, query params, and JSON body", () => {
    const cmd = `curl -X POST 'https://api.example.com/v1/orders?dry_run=true&env={{env}}' \\
      -H 'Authorization: Bearer tok_secret_123' \\
      -H 'X-Trace-Id: trace-9' \\
      -H 'Content-Type: application/json' \\
      --data-raw '{"item":"widget","qty":2}' \\
      -k -L -m 15`;

    const parsed = parseCurlCommand(cmd);
    expect(parsed).not.toBeNull();
    expect(parsed!.method).toBe("POST");
    expect(parsed!.url).toBe("https://api.example.com/v1/orders");
    expect(parsed!.queryParams.filter((p) => p.key)).toEqual([
      expect.objectContaining({ key: "dry_run", value: "true", enabled: true }),
      expect.objectContaining({ key: "env", value: "{{env}}", enabled: true }),
    ]);
    expect(parsed!.authType).toBe("bearer");
    expect(parsed!.authConfig).toEqual({ prefix: "Bearer", token: "tok_secret_123" });
    // Redundant Content-Type: application/json is omitted when bodyType is json
    expect(parsed!.headers.filter((h) => h.key)).toEqual([
      expect.objectContaining({ key: "X-Trace-Id", value: "trace-9", enabled: true }),
    ]);
    expect(parsed!.bodyType).toBe("json");
    expect(JSON.parse(parsed!.bodyRaw)).toEqual({ item: "widget", qty: 2 });
    expect(parsed!.verifySsl).toBe(false);
    expect(parsed!.followRedirects).toBe(true);
    expect(parsed!.timeoutMs).toBe(15_000);
  });

  it("handles Basic auth (-u), -G query data, form-data (-F), and ANSI-C quotes", () => {
    const getCmd = `curl -G -u admin:pass123 --data-urlencode 'q=hello world' https://api.example.com/search`;
    const parsedGet = parseCurlCommand(getCmd);
    expect(parsedGet!.method).toBe("GET");
    expect(parsedGet!.authType).toBe("basic");
    expect(parsedGet!.authConfig).toEqual({ username: "admin", password: "pass123" });
    expect(parsedGet!.queryParams.find((p) => p.key === "q")?.value).toBe("hello world");

    const formCmd = `curl -F 'name=Koda' --form-string $'note=line1\\nline2' https://api.example.com/upload`;
    const parsedForm = parseCurlCommand(formCmd);
    expect(parsedForm!.method).toBe("POST");
    expect(parsedForm!.bodyType).toBe("form_data");
    expect(parsedForm!.bodyForm.find((r) => r.key === "name")?.value).toBe("Koda");
    expect(parsedForm!.bodyForm.find((r) => r.key === "note")?.value).toBe("line1\nline2");
  });
});

describe("Bidirectional URL and Query Params sync", () => {
  it("preserves {{variables}}, fragments, and disabled rows across sync", () => {
    const existing = [
      { id: "row-1", key: "page", value: "1", enabled: true },
      { id: "row-disabled", key: "debug", value: "true", enabled: false },
      createEmptyRow(),
    ];

    const synced = syncUrlToQueryParams(
      "{{base_url}}/users?page=2&role={{role}}#top",
      existing
    );
    expect(synced.baseUrl).toBe("{{base_url}}/users#top");
    expect(synced.queryParams.find((r) => r.key === "page")).toMatchObject({
      id: "row-1",
      value: "2",
      enabled: true,
    });
    expect(synced.queryParams.find((r) => r.key === "role")).toMatchObject({
      value: "{{role}}",
      enabled: true,
    });
    expect(synced.queryParams.find((r) => r.key === "debug")).toMatchObject({
      id: "row-disabled",
      value: "true",
      enabled: false,
    });

    const composed = composeDisplayUrl(synced.baseUrl, synced.queryParams);
    expect(composed).toBe("{{base_url}}/users?page=2&role={{role}}#top");
  });
});

describe("Safe tab persistence and closed-tab reopen", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("persists open tabs without leaking auth secrets, sensitive headers, or responses", () => {
    useRequestStore.getState().setWorkspace("ws-persist");
    const tabId = useRequestStore.getState().createTab({
      title: "Secret Endpoint",
      method: "POST",
      url: "https://api.example.com/private",
      authType: "bearer",
      authConfig: { token: "super-secret-token", prefix: "Bearer" },
      headers: [
        { id: "h1", key: "Authorization", value: "Bearer top-secret", enabled: true },
        { id: "h2", key: "X-Public", value: "ok", enabled: true },
        createEmptyRow(),
      ],
    });

    const rawStored = window.localStorage.getItem("koda-request-tabs-v1") || "";
    expect(rawStored).toContain("Secret Endpoint");
    expect(rawStored).toContain("X-Public");
    expect(rawStored).not.toContain("super-secret-token");
    expect(rawStored).not.toContain("top-secret");

    // Closing a non-blank tab pushes it onto the closed-tab stack and reopen restores it
    const closed = useRequestStore.getState().closeTab(tabId);
    expect(closed?.title).toBe("Secret Endpoint");
    expect(useRequestStore.getState().tabs.find((t) => t.id === tabId)).toBeUndefined();

    const reopened = useRequestStore.getState().reopenLastClosedTab();
    expect(reopened?.id).toBe(tabId);
    expect(useRequestStore.getState().tabs.find((t) => t.id === tabId)?.url).toBe(
      "https://api.example.com/private"
    );

    useRequestStore.getState().removeWorkspace("ws-persist");
  });
});

describe("RequestBuilder Phase 1 UX integration", () => {
  function renderBuilder() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <RequestBuilder workspaceId="ws-ux" activeEnvironmentId={null} />
      </QueryClientProvider>
    );
  }

  beforeEach(() => {
    window.localStorage.clear();
    useRequestStore.getState().removeWorkspace("ws-ux");
    useRequestStore.getState().setWorkspace("ws-ux");
    vi.spyOn(apiClient, "get").mockResolvedValue({ data: [] } as never);
  });

  it("imports cURL pasted into the URL bar and allows Undo", async () => {
    renderBuilder();
    const urlInput = screen.getByLabelText("Request URL") as HTMLInputElement;

    fireEvent.paste(urlInput, {
      clipboardData: {
        getData: () =>
          `curl -X PATCH 'https://api.example.com/items/42?force=1' -H 'X-App: koda' -d '{"status":"done"}'`,
      },
    });

    expect(screen.getByText(/Imported from cURL/i)).toBeInTheDocument();
    expect((screen.getByLabelText("HTTP Method") as HTMLSelectElement).value).toBe("PATCH");
    expect(urlInput.value).toBe("https://api.example.com/items/42?force=1");

    fireEvent.click(screen.getByRole("button", { name: /Undo/i }));
    expect(screen.queryByText(/Imported from cURL/i)).not.toBeInTheDocument();
    expect((screen.getByLabelText("HTTP Method") as HTMLSelectElement).value).toBe("GET");
    expect(urlInput.value).toBe("");
  });

  it("supports Ctrl+Enter to send and Cancel button to abort an in-flight request", async () => {
    const postSpy = vi.spyOn(apiClient, "post").mockImplementation(
      (_url, _body, config) =>
        new Promise((_resolve, reject) => {
          config?.signal?.addEventListener?.("abort", () => {
            reject(new axios.CanceledError("canceled"));
          });
        })
    );

    renderBuilder();
    const urlInput = screen.getByLabelText("Request URL");
    fireEvent.change(urlInput, { target: { value: "https://api.example.com/slow" } });

    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });

    const cancelBtn = await screen.findByRole("button", { name: /^Cancel$/i });
    expect(cancelBtn).toBeInTheDocument();

    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(screen.getByText("Request canceled.")).toBeInTheDocument();
    });

    postSpy.mockRestore();
  });

  it("shows Reopen notice when closing a non-blank tab and restores via Ctrl+Shift+T", async () => {
    renderBuilder();
    const urlInput = screen.getByLabelText("Request URL") as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: "https://api.example.com/users" } });

    const closeBtn = screen.getByRole("button", { name: /Close api\.example\.com\/users/i });
    fireEvent.click(closeBtn);

    expect(screen.getByText(/Reopen \(Ctrl\+Shift\+T\)/i)).toBeInTheDocument();
    expect(urlInput.value).toBe("");

    fireEvent.keyDown(window, { key: "T", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect((screen.getByLabelText("Request URL") as HTMLInputElement).value).toBe(
        "https://api.example.com/users"
      );
    });
  });
});
