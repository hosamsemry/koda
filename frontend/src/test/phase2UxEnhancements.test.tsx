import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CommandPalette } from "../components/common/CommandPalette";
import {
  KeyValueEditor,
  bulkTextToRows,
  rowsToBulkText,
} from "../components/request/KeyValueEditor";
import { ResponsePane } from "../components/request/ResponsePane";
import { VariableInput } from "../components/request/VariableInput";
import { VariablePreviewBar } from "../components/request/VariablePreviewBar";
import { evaluateJsonPath } from "../lib/jsonPathFilter";
import type { ResolvedVariableEntry } from "../lib/variablePreview";
import { createDefaultTab } from "../store/useRequestStore";
import type { CollectionTreeNode, Environment } from "../types/collections";
import type { ExecutionResponse } from "../types/execution";
import type { Workspace } from "../types/workspace";

describe("KeyValueEditor Bulk Edit", () => {
  it("round-trips enabled and disabled rows with comments cleanly", () => {
    const rows = [
      { id: "1", key: "Accept", value: "application/json", enabled: true },
      { id: "2", key: "X-Debug", value: "1", enabled: false },
      { id: "3", key: "", value: "", enabled: true },
    ];

    const bulk = rowsToBulkText(rows, ":");
    expect(bulk).toBe("Accept: application/json\n# X-Debug: 1");

    const parsed = bulkTextToRows(bulk, ":", rows);
    expect(parsed.filter((r) => r.key)).toEqual([
      expect.objectContaining({ id: "1", key: "Accept", value: "application/json", enabled: true }),
      expect.objectContaining({ id: "2", key: "X-Debug", value: "1", enabled: false }),
    ]);
  });

  it("toggles between table and bulk edit mode in the UI", () => {
    const onChange = vi.fn();
    render(
      <KeyValueEditor
        rows={[
          { id: "1", key: "page", value: "1", enabled: true },
          { id: "2", key: "", value: "", enabled: true },
        ]}
        bulkSeparator="="
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Bulk Edit/i }));
    const textarea = screen.getByLabelText("Bulk edit entries") as HTMLTextAreaElement;
    expect(textarea.value).toBe("page=1");

    fireEvent.change(textarea, { target: { value: "page=2\nlimit=50\n# sort=asc" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ key: "page", value: "2", enabled: true }),
        expect.objectContaining({ key: "limit", value: "50", enabled: true }),
        expect.objectContaining({ key: "sort", value: "asc", enabled: false }),
      ])
    );

    fireEvent.click(screen.getByRole("button", { name: /Key-Value/i }));
    expect(screen.queryByLabelText("Bulk edit entries")).not.toBeInTheDocument();
  });
});

describe("CommandPalette (Ctrl+K)", () => {
  const collections: CollectionTreeNode[] = [
    {
      id: "col-1",
      workspace: "ws-1",
      name: "Core API",
      description: "",
      default_auth_type: "none",
      default_auth_config: {},
      position: 0,
      created_at: "",
      updated_at: "",
      requests: [
        {
          id: "req-1",
          collection: "col-1",
          folder: null,
          name: "List Users",
          description: "",
          method: "GET",
          url: "{{base_url}}/users",
          position: 0,
          updated_at: "",
        },
      ],
      folders: [
        {
          id: "f-1",
          collection: "col-1",
          parent: null,
          name: "Auth",
          description: "",
          position: 0,
          subfolders: [],
          requests: [
            {
              id: "req-2",
              collection: "col-1",
              folder: "f-1",
              name: "Login",
              description: "",
              method: "POST",
              url: "{{base_url}}/login",
              position: 0,
              updated_at: "",
            },
          ],
        },
      ],
    },
  ];

  const environments: Environment[] = [
    {
      id: "env-1",
      workspace: "ws-1",
      name: "Staging",
      description: "",
      is_active: true,
      variables: [],
      created_at: "",
      updated_at: "",
    },
  ];

  const workspaces: Workspace[] = [
    {
      id: "ws-1",
      name: "Default",
      description: "",
      is_default: true,
      history_retention_days: 30,
      default_timeout_ms: 30000,
      created_at: "",
      updated_at: "",
    },
  ];

  it("filters nested saved requests and opens the selected item on Enter", () => {
    const onOpenRequest = vi.fn();
    const onClose = vi.fn();

    render(
      <CommandPalette
        open
        onClose={onClose}
        collections={collections}
        environments={environments}
        activeEnvironment={environments[0]}
        workspaces={workspaces}
        activeWorkspace={workspaces[0]}
        theme="dark"
        onOpenRequest={onOpenRequest}
        onSelectEnvironment={vi.fn()}
        onSelectWorkspace={vi.fn()}
        onCreateTab={vi.fn()}
        onToggleTheme={vi.fn()}
        onToggleSplit={vi.fn()}
        onToggleSidebar={vi.fn()}
        onNavigateSection={vi.fn()}
      />
    );

    const search = screen.getByLabelText("Search commands and requests");
    fireEvent.change(search, { target: { value: "login" } });
    expect(screen.getByText("Login")).toBeInTheDocument();
    expect(screen.queryByText("List Users")).not.toBeInTheDocument();

    fireEvent.keyDown(search, { key: "Enter" });
    expect(onOpenRequest).toHaveBeenCalledWith("req-2");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("VariableInput autocomplete & VariablePreviewBar one-click define", () => {
  const vars: Record<string, ResolvedVariableEntry> = {
    base_url: {
      key: "base_url",
      value: "https://api.koda.local",
      isSecret: false,
      scope: "environment",
      scopeLabel: "Env: Local",
    },
    api_token: {
      key: "api_token",
      value: "••••••••",
      isSecret: true,
      scope: "global",
      scopeLabel: "Global",
    },
  };

  it("shows matching variables when typing '{{' and inserts selection on Enter", () => {
    const onChange = vi.fn();
    render(
      <VariableInput
        value="{{ba"
        onChange={onChange}
        resolvedVariables={vars}
        ariaLabel="URL input"
      />
    );

    const input = screen.getByLabelText("URL input") as HTMLInputElement;
    input.setSelectionRange(4, 4);
    fireEvent.click(input);

    expect(screen.getByRole("listbox", { name: "Variable suggestions" })).toBeInTheDocument();
    expect(screen.getByText("{{base_url}}")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("{{base_url}}");
  });

  it("invokes onDefineVariable when clicking an unresolved variable chip", () => {
    const onDefine = vi.fn();
    const tab = createDefaultTab({ url: "{{missing_host}}/health" });

    render(
      <VariablePreviewBar
        tab={tab}
        resolvedVariables={vars}
        onDefineVariable={onDefine}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Variable missing_host unresolved/i }));
    expect(onDefine).toHaveBeenCalledWith("missing_host");
  });
});

describe("JSONPath filter & ResponsePane search/download", () => {
  const sampleJson = JSON.stringify({
    meta: { total: 2 },
    items: [
      { id: 101, name: "Alpha", auth: { token: "t1" } },
      { id: 202, name: "Beta", auth: { token: "t2" } },
    ],
  });

  it("evaluates dot paths, wildcards, negative indices, and recursive descent", () => {
    const ids = evaluateJsonPath(sampleJson, "$.items[*].id");
    expect(ids.matched).toBe(true);
    expect(ids.count).toBe(2);
    expect(JSON.parse(ids.formatted)).toEqual([101, 202]);

    const last = evaluateJsonPath(sampleJson, "$.items[-1].name");
    expect(last.matched).toBe(true);
    expect(JSON.parse(last.formatted)).toBe("Beta");

    const tokens = evaluateJsonPath(sampleJson, "$..token");
    expect(tokens.count).toBe(2);
    expect(JSON.parse(tokens.formatted)).toEqual(["t1", "t2"]);

    const bad = evaluateJsonPath(sampleJson, "$.items[");
    expect(bad.error).toBeTruthy();
  });

  it("renders search, JSONPath filter, and Download button in ResponsePane", () => {
    const response: ExecutionResponse = {
      history_id: "h-1",
      method: "GET",
      url: "https://api.example.com/items",
      final_url: "https://api.example.com/items",
      status_code: 200,
      status_text: "OK",
      response_headers: { "content-type": "application/json" },
      response_body: sampleJson,
      response_body_truncated: false,
      response_content_type: "application/json",
      is_json: true,
      response_size_bytes: sampleJson.length,
      response_headers_size_bytes: 32,
      response_time_ms: 42,
      redirect_count: 0,
      is_error: false,
      error_message: "",
      unresolved_variables: ["missing_var"],
    };

    const onDefine = vi.fn();
    render(
      <ResponsePane
        response={response}
        isLoading={false}
        requestError={null}
        onDefineVariable={onDefine}
      />
    );

    // Unresolved variable button is clickable
    fireEvent.click(screen.getByRole("button", { name: "{{missing_var}}" }));
    expect(onDefine).toHaveBeenCalledWith("missing_var");

    // Search counts matches
    const findInput = screen.getByLabelText("Find in response body");
    fireEvent.change(findInput, { target: { value: "token" } });
    expect(screen.getByTitle("2 text matches")).toBeInTheDocument();

    // JSONPath filter shows match count
    const jpInput = screen.getByLabelText("Filter JSON by JSONPath");
    fireEvent.change(jpInput, { target: { value: "$.items[*].id" } });
    expect(screen.getByTitle("2 matches")).toBeInTheDocument();

    // Download button is present
    expect(screen.getByRole("button", { name: /Download response body/i })).toBeInTheDocument();
  });
});
