import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApplyTokenModal } from "../components/request/ApplyTokenModal";
import { ResponsePane } from "../components/request/ResponsePane";
import { detectResponseTokens, maskTokenPreview } from "../lib/tokenDetector";
import { createDefaultTab, useRequestStore } from "../store/useRequestStore";
import type { ExecutionResponse } from "../types/execution";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const REFRESH_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ0eXBlIjoicmVmcmVzaCJ9.abc1234567890defghijklmnop";

function makeResponse(overrides?: Partial<ExecutionResponse>): ExecutionResponse {
  return {
    history_id: "hist-1",
    method: "POST",
    url: "http://127.0.0.1:8000/api/auth/login",
    final_url: "http://127.0.0.1:8000/api/auth/login",
    status_code: 200,
    status_text: "OK",
    response_headers: { "content-type": "application/json" },
    response_body: "{}",
    response_body_truncated: false,
    response_content_type: "application/json",
    is_json: true,
    response_size_bytes: 2,
    response_headers_size_bytes: 32,
    response_time_ms: 42,
    redirect_count: 0,
    is_error: false,
    error_message: "",
    ...overrides,
  };
}

describe("tokenDetector", () => {
  it("detects access_token ahead of refresh_token and picks up token_type prefix", () => {
    const resp = makeResponse({
      response_body: JSON.stringify({
        refresh_token: REFRESH_JWT,
        access_token: SAMPLE_JWT,
        token_type: "jwt",
      }),
    });

    const detected = detectResponseTokens(resp);
    expect(detected).toHaveLength(2);
    expect(detected[0].path).toBe("$.access_token");
    expect(detected[0].token).toBe(SAMPLE_JWT);
    expect(detected[0].prefix).toBe("JWT");
    expect(detected[0].isJwt).toBe(true);
    expect(detected[1].path).toBe("$.refresh_token");
  });

  it("detects nested tokens, Django SimpleJWT access/refresh, and custom JWT keys", () => {
    const nested = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({
          data: { accessToken: "Bearer tok_live_9876543210" },
        }),
      })
    );
    expect(nested).toHaveLength(1);
    expect(nested[0].path).toBe("$.data.accessToken");
    expect(nested[0].token).toBe("tok_live_9876543210");
    expect(nested[0].prefix).toBe("Bearer");

    const simpleJwt = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({ access: SAMPLE_JWT, refresh: REFRESH_JWT }),
      })
    );
    expect(simpleJwt.map((t) => t.path)).toEqual(["$.access", "$.refresh"]);

    const customKeyJwt = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({ payload: { credential: SAMPLE_JWT } }),
      })
    );
    expect(customKeyJwt).toHaveLength(1);
    expect(customKeyJwt[0].path).toBe("$.payload.credential");
  });

  it("detects token headers, ignores Basic auth, and deduplicates matching body/header tokens", () => {
    const resp = makeResponse({
      response_headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${SAMPLE_JWT}`,
        "X-Auth-Token": "opaque_header_token_12345",
      },
      response_body: JSON.stringify({ access_token: SAMPLE_JWT }),
    });

    const detected = detectResponseTokens(resp);
    expect(detected).toHaveLength(2);
    expect(detected[0].path).toBe("$.access_token");
    expect(detected[1].path).toBe("Header: X-Auth-Token");
    expect(detected[1].token).toBe("opaque_header_token_12345");

    const basicHeader = detectResponseTokens(
      makeResponse({
        response_headers: { Authorization: "Basic dXNlcjpwYXNz" },
        response_body: JSON.stringify({ ok: true }),
      })
    );
    expect(basicHeader).toEqual([]);
  });

  it("ignores non-2xx responses, network errors, and non-token false positives", () => {
    expect(
      detectResponseTokens(
        makeResponse({
          status_code: 401,
          response_body: JSON.stringify({ access_token: SAMPLE_JWT }),
        })
      )
    ).toEqual([]);

    expect(
      detectResponseTokens(
        makeResponse({
          is_error: true,
          response_body: JSON.stringify({ access_token: SAMPLE_JWT }),
        })
      )
    ).toEqual([]);

    expect(
      detectResponseTokens(
        makeResponse({
          response_body: JSON.stringify({
            access: "read-only",
            token: "expired",
            auth_token: "https://example.com/auth",
            api_token: "[REDACTED]",
            id_token: "user@example.com",
          }),
        })
      )
    ).toEqual([]);

    expect(maskTokenPreview(SAMPLE_JWT)).toBe("eyJhbGci•••sR8U");
  });
});

describe("useRequestStore.applyTokenToTabs", () => {
  it("applies token only to approved tabs, preserves oauth2 config, and disables conflicting Authorization headers", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-token-share");

    const loginTabId = store.createTab({
      title: "Login",
      method: "POST",
      url: "http://127.0.0.1:8000/api/login",
    });
    const usersTabId = store.createTab({
      title: "Get Users",
      method: "GET",
      url: "http://127.0.0.1:8000/api/users",
      savedRequestId: "saved-users-1",
      isDirty: false,
      headers: [
        { id: "h-auth", key: "Authorization", value: "Bearer old_token", enabled: true },
        { id: "h-accept", key: "Accept", value: "application/json", enabled: true },
      ],
    });
    const oauthTabId = store.createTab({
      title: "OAuth Endpoint",
      method: "GET",
      url: "http://127.0.0.1:8000/api/oauth-resource",
      authType: "oauth2",
      authConfig: {
        token_url: "https://auth.example.com/token",
        client_id: "cid",
        access_token: "old_oauth_tok",
        header_prefix: "Bearer",
      },
    });
    const untouchedTabId = store.createTab({
      title: "Public Health",
      method: "GET",
      url: "http://127.0.0.1:8000/api/health",
      authType: "none",
    });

    const updatedCount = useRequestStore
      .getState()
      .applyTokenToTabs([usersTabId, oauthTabId], SAMPLE_JWT, { prefix: "JWT" });

    expect(updatedCount).toBe(2);

    const tabs = useRequestStore.getState().tabs;
    const usersTab = tabs.find((t) => t.id === usersTabId)!;
    expect(usersTab.authType).toBe("bearer");
    expect(usersTab.authConfig).toEqual({ token: SAMPLE_JWT, prefix: "JWT" });
    expect(usersTab.isDirty).toBe(true);
    expect(usersTab.headers.find((h) => h.id === "h-auth")?.enabled).toBe(false);
    expect(usersTab.headers.find((h) => h.id === "h-accept")?.enabled).toBe(true);

    const oauthTab = tabs.find((t) => t.id === oauthTabId)!;
    expect(oauthTab.authType).toBe("oauth2");
    expect(oauthTab.authConfig.access_token).toBe(SAMPLE_JWT);
    expect(oauthTab.authConfig.header_prefix).toBe("JWT");
    expect(oauthTab.authConfig.client_id).toBe("cid");

    const untouchedTab = tabs.find((t) => t.id === untouchedTabId)!;
    expect(untouchedTab.authType).toBe("none");
    expect(untouchedTab.authConfig).toEqual({});

    const loginTab = tabs.find((t) => t.id === loginTabId)!;
    expect(loginTab.authType).toBe("none");
  });

  it("enforces strict collection isolation so tokens cannot cross between collections or saved/unsaved scopes", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-collection-strict");

    const colATargetId = store.createTab({
      title: "Col A Users",
      collectionId: "col-a",
      savedRequestId: "req-a-1",
      isDirty: false,
    });
    const colBTargetId = store.createTab({
      title: "Col B Invoices",
      collectionId: "col-b",
      savedRequestId: "req-b-1",
      isDirty: false,
    });
    const unsavedTargetId = store.createTab({
      title: "Scratch Tab",
      collectionId: null,
    });

    // Attempt to apply a Collection A token to tabs across Col A, Col B, and Unsaved
    const countFromColA = useRequestStore
      .getState()
      .applyTokenToTabs([colATargetId, colBTargetId, unsavedTargetId], SAMPLE_JWT, {
        prefix: "Bearer",
        sourceCollectionId: "col-a",
      });

    expect(countFromColA).toBe(1);
    const tabsAfterA = useRequestStore.getState().tabs;
    expect(tabsAfterA.find((t) => t.id === colATargetId)?.authConfig.token).toBe(SAMPLE_JWT);
    expect(tabsAfterA.find((t) => t.id === colBTargetId)?.authType).toBe("none");
    expect(tabsAfterA.find((t) => t.id === colBTargetId)?.isDirty).toBe(false);
    expect(tabsAfterA.find((t) => t.id === unsavedTargetId)?.authType).toBe("none");

    // Attempt to apply an Unsaved tab's token to Col B and Unsaved: only Unsaved should update
    const countFromUnsaved = useRequestStore
      .getState()
      .applyTokenToTabs([colBTargetId, unsavedTargetId], REFRESH_JWT, {
        prefix: "Bearer",
        sourceCollectionId: null,
      });

    expect(countFromUnsaved).toBe(1);
    const tabsAfterUnsaved = useRequestStore.getState().tabs;
    expect(tabsAfterUnsaved.find((t) => t.id === unsavedTargetId)?.authConfig.token).toBe(
      REFRESH_JWT
    );
    expect(tabsAfterUnsaved.find((t) => t.id === colBTargetId)?.authType).toBe("none");
  });
});

describe("ResponsePane & ApplyTokenModal opt-in UX", () => {
  it("shows opt-in banner when token is detected, lets user dismiss and reopen via toolbar", () => {
    const resp = makeResponse({
      response_body: JSON.stringify({ access_token: SAMPLE_JWT }),
    });
    const detected = detectResponseTokens(resp);
    const onUseToken = vi.fn();

    render(
      <ResponsePane
        response={resp}
        isLoading={false}
        requestError={null}
        detectedTokens={detected}
        onUseTokenInTabs={onUseToken}
      />
    );

    expect(screen.getByText("Auth token detected")).toBeInTheDocument();
    expect(screen.getByText("$.access_token")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Use in other tabs/i }));
    expect(onUseToken).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss token suggestion" }));
    expect(screen.queryByText("Auth token detected")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Use Token/i }));
    expect(onUseToken).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Auth token detected")).toBeInTheDocument();
  });

  it("requires explicit user approval in ApplyTokenModal and respects tab checklist selection", () => {
    const resp = makeResponse({
      response_body: JSON.stringify({
        access_token: SAMPLE_JWT,
        refresh_token: REFRESH_JWT,
      }),
    });
    const detected = detectResponseTokens(resp);
    const tabA = createDefaultTab({ id: "tab-a", title: "List Orders", url: "https://api.test/orders" });
    const tabB = createDefaultTab({ id: "tab-b", title: "Get Profile", url: "https://api.test/me" });
    const onClose = vi.fn();
    const onApply = vi.fn();

    render(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={[tabA, tabB]}
        scopeLabel="Collection: Billing API"
        excludedOtherTabsCount={2}
        onClose={onClose}
        onApply={onApply}
      />
    );

    expect(screen.getByText("Collection: Billing API")).toBeInTheDocument();
    expect(
      screen.getByText(/2 tabs from other collections are excluded/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply to 2 Tabs" })).toBeInTheDocument();

    // Uncheck one tab
    fireEvent.click(screen.getByText("Get Profile"));
    expect(screen.getByRole("button", { name: "Apply to 1 Tab" })).toBeInTheDocument();

    // Toggle Select all back on then off then pick tabA
    const selectAll = screen.getByLabelText("Select all other tabs");
    fireEvent.click(selectAll);
    expect(screen.getByRole("button", { name: "Apply to 2 Tabs" })).toBeInTheDocument();
    fireEvent.click(selectAll);
    expect(screen.getByRole("button", { name: "Apply to 0 Tabs" })).toBeDisabled();

    fireEvent.click(screen.getByText("List Orders"));
    fireEvent.click(screen.getByRole("button", { name: "Apply to 1 Tab" }));

    expect(onApply).toHaveBeenCalledWith(["tab-a"], SAMPLE_JWT, "Bearer");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not apply anything when user clicks Cancel and supports creating a new tab when none exist", () => {
    const resp = makeResponse({
      response_body: JSON.stringify({ token: "tok_custom_1234567890" }),
    });
    const detected = detectResponseTokens(resp);
    const onClose = vi.fn();
    const onApply = vi.fn();
    const onCreateTabWithToken = vi.fn();

    render(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={[]}
        scopeLabel="Collection: Auth API"
        excludedOtherTabsCount={1}
        onClose={onClose}
        onApply={onApply}
        onCreateTabWithToken={onCreateTabWithToken}
      />
    );

    expect(
      screen.getByText(/1 tab from other collections is excluded/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onCreateTabWithToken).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Open New Tab with Token/i }));
    expect(onCreateTabWithToken).toHaveBeenCalledWith("tok_custom_1234567890", "Bearer");
  });
});
