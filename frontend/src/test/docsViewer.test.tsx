import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DocsViewer } from "../components/docs/DocsViewer";
import { ResponsePane } from "../components/request/ResponsePane";
import { apiClient } from "../lib/api";
import type { CollectionDoc } from "../types/docs";
import type { ExecutionResponse } from "../types/execution";

vi.mock("../lib/api", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
  extractApiError: (e: unknown) => String(e),
}));

const SAMPLE_DOC: CollectionDoc = {
  id: "col-1",
  name: "Payments API",
  description: "Billing endpoints",
  default_auth_type: "bearer",
  variables: [
    { key: "base_url", value: "https://api.example.com", is_secret: false, enabled: true },
    { key: "api_key", value: "••••••••", is_secret: true, enabled: true },
  ],
  folders: [
    {
      id: "fld-1",
      name: "Invoices",
      description: "Invoice resources",
      folders: [],
      requests: [
        {
          id: "req-1",
          name: "List Invoices",
          description: "Returns recent invoices",
          method: "GET",
          url: "https://api.example.com/v1/invoices",
          auth_type: "bearer",
          query_params: [{ key: "limit", value: "25", enabled: true }],
          headers: [{ key: "Authorization", value: "[REDACTED]", enabled: true }],
          body_type: "none",
          body_raw: "",
          body_form: [],
          body_raw_content_type: "text/plain",
          curl: "curl -X GET 'https://api.example.com/v1/invoices'",
          examples: [
            {
              id: "ex-1",
              name: "200 OK",
              request_method: "GET",
              request_url: "https://api.example.com/v1/invoices",
              request_headers: { Authorization: "[REDACTED]" },
              request_body: "",
              response_status: 200,
              response_headers: { "content-type": "application/json" },
              response_body: '{"invoices":[]}',
              created_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  ],
  requests: [],
  total_requests: 1,
};

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("Phase 6 API Docs & Examples", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders collection documentation tree, variables, examples, and export buttons", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: SAMPLE_DOC });

    renderWithQuery(<DocsViewer collectionId="col-1" />);

    expect(await screen.findByText("Payments API")).toBeInTheDocument();
    expect(screen.getByText("Invoices")).toBeInTheDocument();
    expect(screen.getAllByText("List Invoices").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("••••••••")).toBeInTheDocument();
    expect(screen.getByText("200 OK")).toBeInTheDocument();
    expect(screen.getByText("HTTP 200")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Markdown/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /HTML/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OpenAPI 3.0/i })).toBeInTheDocument();
  });

  it("exposes Save Example button on ResponsePane only for saved requests", () => {
    const response: ExecutionResponse = {
      history_id: "h-1",
      method: "GET",
      url: "http://127.0.0.1:8000/api/v1/health/",
      final_url: "http://127.0.0.1:8000/api/v1/health/",
      status_code: 200,
      status_text: "OK",
      response_time_ms: 12,
      response_size_bytes: 15,
      response_headers_size_bytes: 32,
      response_headers: { "content-type": "application/json" },
      response_body: '{"ok":true}',
      response_body_truncated: false,
      response_content_type: "application/json",
      is_json: true,
      redirect_count: 0,
      is_error: false,
      error_message: "",
    };

    const onSave = vi.fn();
    const { rerender } = render(
      <ResponsePane response={response} isLoading={false} requestError={null} />
    );
    expect(screen.queryByRole("button", { name: /Save Example/i })).not.toBeInTheDocument();

    rerender(
      <ResponsePane
        response={response}
        isLoading={false}
        requestError={null}
        canSaveExample
        onSaveExample={onSave}
      />
    );
    const btn = screen.getByRole("button", { name: /Save Example/i });
    fireEvent.click(btn);
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
