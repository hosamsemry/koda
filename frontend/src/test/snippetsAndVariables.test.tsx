import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CodeSnippetMenu } from "../components/request/CodeSnippetMenu";
import { VariablePreviewBar } from "../components/request/VariablePreviewBar";
import { buildCodeSnippet } from "../lib/codeSnippets";
import {
  buildResolvedVariableMap,
  extractTabVariableNames,
  parseTemplateSegments,
} from "../lib/variablePreview";
import { createDefaultTab } from "../store/useRequestStore";

describe("Multi-language code snippets", () => {
  const sampleTab = createDefaultTab({
    method: "POST",
    url: "https://api.example.com/v1/orders",
    queryParams: [{ id: "p1", key: "dry_run", value: "true", enabled: true }],
    headers: [{ id: "h1", key: "X-Trace", value: "abc-123", enabled: true }],
    authType: "bearer",
    authConfig: { token: "••••••••", prefix: "Bearer" },
    bodyType: "json",
    bodyRaw: '{"item":"book","qty":2}',
  });

  it("generates fetch, axios, and Python requests snippets without leaking masked secrets", () => {
    const fetchCode = buildCodeSnippet(sampleTab, "fetch");
    expect(fetchCode).toContain('await fetch("https://api.example.com/v1/orders?dry_run=true"');
    expect(fetchCode).toContain('"Authorization": "Bearer <TOKEN>"');
    expect(fetchCode).toContain('"X-Trace": "abc-123"');
    expect(fetchCode).toContain("JSON.stringify");
    expect(fetchCode).not.toContain("••••••••");

    const axiosCode = buildCodeSnippet(sampleTab, "axios");
    expect(axiosCode).toContain('import axios from "axios"');
    expect(axiosCode).toContain('method: "POST"');
    expect(axiosCode).toContain('"Authorization": "Bearer <TOKEN>"');
    expect(axiosCode).toContain('"item": "book"');
    expect(axiosCode).not.toContain("••••••••");

    const pythonCode = buildCodeSnippet(sampleTab, "python");
    expect(pythonCode).toContain("import requests");
    expect(pythonCode).toContain('"Authorization": "Bearer <TOKEN>"');
    expect(pythonCode).toContain("json=payload");
    expect(pythonCode).not.toContain("••••••••");
  });

  it("handles Basic auth, API key query params, and form-data across languages", () => {
    const basicTab = createDefaultTab({
      method: "POST",
      url: "https://api.example.com/upload",
      authType: "basic",
      authConfig: { username: "dev", password: "••••••••" },
      bodyType: "form_data",
      bodyForm: [{ id: "f1", key: "title", value: "spec", enabled: true }],
    });

    expect(buildCodeSnippet(basicTab, "fetch")).toContain('btoa("dev:<PASSWORD>")');
    expect(buildCodeSnippet(basicTab, "axios")).toContain('password: "<PASSWORD>"');
    expect(buildCodeSnippet(basicTab, "python")).toContain('auth=("dev", "<PASSWORD>")');
    expect(buildCodeSnippet(basicTab, "python")).toContain("files=files");
  });

  it("opens CodeSnippetMenu popover and switches live preview between languages", () => {
    render(<CodeSnippetMenu tab={sampleTab} />);

    fireEvent.click(screen.getByRole("button", { name: "Open code snippets" }));
    expect(screen.getByRole("region", { name: "Code Snippet Preview" })).toBeInTheDocument();
    expect(screen.getByText(/curl -X 'POST'/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Python" }));
    expect(screen.getByText(/import requests/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "axios" }));
    expect(screen.getByText(/import axios from "axios"/)).toBeInTheDocument();
  });
});

describe("Variable resolution preview", () => {
  it("resolves variables using strict Global < Collection < Environment precedence and masks secrets", () => {
    const map = buildResolvedVariableMap({
      globalVars: [
        { key: "base_url", value: "http://global.local", is_secret: false, enabled: true },
        { key: "api_key", value: "plain-global", is_secret: false, enabled: true },
        { key: "disabled_var", value: "ignored", is_secret: false, enabled: false },
      ],
      collectionVars: [
        { key: "base_url", value: "http://collection.local", is_secret: false, enabled: true },
        { key: "api_key", value: "super-secret-value", is_secret: true, enabled: true },
      ],
      environmentVars: [
        { key: "base_url", value: "https://staging.api.test", is_secret: false, enabled: true },
      ],
      environmentName: "Staging",
    });

    expect(map.base_url).toMatchObject({
      value: "https://staging.api.test",
      scope: "environment",
      scopeLabel: "Env: Staging",
      isSecret: false,
    });
    expect(map.api_key).toMatchObject({
      value: "••••••••",
      scope: "collection",
      scopeLabel: "Collection",
      isSecret: true,
    });
    expect(map.disabled_var).toBeUndefined();
  });

  it("extracts unique variables across enabled request fields and parses template segments", () => {
    const tab = createDefaultTab({
      url: "{{base_url}}/users/{{user_id}}",
      queryParams: [
        { id: "1", key: "org", value: "{{org_id}}", enabled: true },
        { id: "2", key: "skip", value: "{{disabled_param}}", enabled: false },
      ],
      headers: [{ id: "3", key: "X-Key", value: "{{api_key}}", enabled: true }],
      bodyType: "json",
      bodyRaw: '{"owner": "{{user_id}}"}',
    });

    expect(extractTabVariableNames(tab)).toEqual(["base_url", "user_id", "org_id", "api_key"]);
    expect(parseTemplateSegments("{{base_url}}/ping")).toEqual([
      { type: "variable", raw: "{{base_url}}", name: "base_url" },
      { type: "text", text: "/ping" },
    ]);
  });

  it("renders nothing without variables and shows resolved URL, secret mask, and unresolved tooltips when present", () => {
    const plainTab = createDefaultTab({ url: "https://api.example.com/health" });
    const { container } = render(
      <VariablePreviewBar tab={plainTab} resolvedVariables={{}} />
    );
    expect(container.firstChild).toBeNull();

    const templatedTab = createDefaultTab({
      url: "{{base_url}}/v1/items",
      headers: [
        { id: "h1", key: "X-API-Key", value: "{{api_key}}", enabled: true },
        { id: "h2", key: "X-Missing", value: "{{missing_var}}", enabled: true },
      ],
    });
    const resolved = buildResolvedVariableMap({
      environmentName: "Staging",
      environmentVars: [
        { key: "base_url", value: "https://staging.example.com", is_secret: false, enabled: true },
        { key: "api_key", value: "secret123", is_secret: true, enabled: true },
      ],
    });

    render(<VariablePreviewBar tab={templatedTab} resolvedVariables={resolved} />);

    expect(screen.getByText("https://staging.example.com")).toBeInTheDocument();

    // Hover resolved variable chip -> tooltip shows value & scope
    const baseUrlBtn = screen.getByRole("button", {
      name: /Variable base_url resolved from Env: Staging/i,
    });
    fireEvent.mouseEnter(baseUrlBtn.parentElement!);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Env: Staging");
    expect(screen.getByRole("tooltip")).toHaveTextContent("https://staging.example.com");

    // Hover secret variable chip -> tooltip masks value
    const apiKeyBtn = screen.getByRole("button", {
      name: /Variable api_key resolved from Env: Staging/i,
    });
    fireEvent.mouseEnter(apiKeyBtn.parentElement!);
    expect(screen.getByRole("tooltip")).toHaveTextContent("encrypted secret");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("secret123");

    // Hover unresolved variable chip -> tooltip warns undefined
    const missingBtn = screen.getByRole("button", { name: /Variable missing_var unresolved/i });
    fireEvent.mouseEnter(missingBtn.parentElement!);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Unresolved");
  });
});
