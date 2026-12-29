import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApplyTokenModal } from "../components/request/ApplyTokenModal";
import { AuthPanel } from "../components/request/AuthPanel";
import { ResponsePane } from "../components/request/ResponsePane";
import { detectResponseTokens, maskTokenPreview } from "../lib/tokenDetector";
import {
  createDefaultTab,
  getTokenScopeKey,
  useRequestStore,
} from "../store/useRequestStore";
import type { SavedApiRequest } from "../types/collections";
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

function makeSavedRequest(overrides: Partial<SavedApiRequest>): SavedApiRequest {
  return {
    id: "req-default",
    collection: "col-auto",
    folder: null,
    name: "Saved Endpoint",
    description: "",
    method: "GET",
    url: "https://api.example.com/resource",
    query_params: [],
    headers: [],
    body_type: "none",
    body_raw: "",
    body_form: [],
    body_raw_content_type: "text/plain",
    auth_type: "none",
    auth_config: {},
    timeout_ms: null,
    follow_redirects: true,
    verify_ssl: true,
    position: 0,
    created_at: "2026-12-29T00:00:00Z",
    updated_at: "2026-12-29T00:00:00Z",
    ...overrides,
  };
}

describe("Collection-wide token auto-sync, exclusions & session inheritance", () => {
  it("auto-syncs new responses across same collection, respects exclusions, marks saved tabs dirty, and enforces isolation", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-auto-sync-1");

    const loginTabId = store.createTab({
      title: "Login",
      collectionId: "col-auto",
      savedRequestId: "req-login",
      isDirty: false,
    });
    const ordersTabId = store.createTab({
      title: "Get Orders",
      collectionId: "col-auto",
      savedRequestId: "req-orders",
      isDirty: false,
      headers: [
        { id: "h-auth-1", key: "Authorization", value: "Bearer stale", enabled: true },
      ],
    });
    const healthTabId = store.createTab({
      title: "Public Health",
      collectionId: "col-auto",
      savedRequestId: "req-health",
      isDirty: false,
    });
    const otherColTabId = store.createTab({
      title: "Other Collection Tab",
      collectionId: "col-other",
      savedRequestId: "req-other",
      isDirty: false,
    });

    // Save collection-wide rule from Login excluding Public Health
    const rule = useRequestStore.getState().setTokenSyncRule({
      sourceTabId: loginTabId,
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "Bearer",
      excludedTabIds: [healthTabId],
      lastToken: SAMPLE_JWT,
    });
    expect(rule).not.toBeNull();
    expect(rule?.excludedSavedRequestIds).toEqual(["req-health"]);

    // Verify localStorage persists rule metadata without the secret token
    const rawStorage = window.localStorage.getItem("koda-request-tabs-v1") ?? "";
    expect(rawStorage).toContain("json:$.access_token");
    expect(rawStorage).toContain("req-health");
    expect(rawStorage).not.toContain(SAMPLE_JWT);

    // Simulate a fresh login response with a new token
    const newAccessToken =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI5OTk5OSJ9.fresh_signature_abcdef123456";
    const freshDetected = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({
          access_token: newAccessToken,
          refresh_token: REFRESH_JWT,
        }),
      })
    );

    const result = useRequestStore
      .getState()
      .syncTokenFromSourceResponse(loginTabId, freshDetected);

    expect(result.appliedCount).toBe(1);
    expect(result.matchedCandidate?.token).toBe(newAccessToken);

    const tabs = useRequestStore.getState().tabs;
    const ordersTab = tabs.find((t) => t.id === ordersTabId)!;
    expect(ordersTab.authType).toBe("bearer");
    expect(ordersTab.authConfig).toEqual({ token: newAccessToken, prefix: "Bearer" });
    expect(ordersTab.isDirty).toBe(true);
    expect(ordersTab.headers.find((h) => h.id === "h-auth-1")?.enabled).toBe(false);

    // Excluded tab and other collection tab remain untouched
    const healthTab = tabs.find((t) => t.id === healthTabId)!;
    expect(healthTab.authType).toBe("none");
    expect(healthTab.isDirty).toBe(false);

    const otherColTab = tabs.find((t) => t.id === otherColTabId)!;
    expect(otherColTab.authType).toBe("none");
    expect(otherColTab.isDirty).toBe(false);

    // Response missing the remembered candidateId does not overwrite targets
    const onlyRefresh = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({ refresh_token: REFRESH_JWT }),
      })
    );
    const missResult = useRequestStore
      .getState()
      .syncTokenFromSourceResponse(loginTabId, onlyRefresh);
    expect(missResult.appliedCount).toBe(0);
    expect(missResult.matchedCandidate).toBeNull();
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === ordersTabId)?.authConfig.token
    ).toBe(newAccessToken);
  });

  it("inherits in-memory session token on newly opened saved requests, respects saved exclusions, and reconnects reopened source tab", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-auto-sync-inherit");

    const loginTabId = store.createTab({
      title: "Login",
      collectionId: "col-inherit",
      savedRequestId: "req-login-inherit",
      isDirty: false,
    });
    const publicTabId = store.createTab({
      title: "Public Docs",
      collectionId: "col-inherit",
      savedRequestId: "req-public-inherit",
      isDirty: false,
    });

    useRequestStore.getState().setTokenSyncRule({
      sourceTabId: loginTabId,
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "JWT",
      excludedTabIds: [publicTabId],
      lastToken: SAMPLE_JWT,
    });

    // Open a brand-new saved request in the same collection -> inherits token & is marked dirty
    useRequestStore.getState().openSavedRequest(
      makeSavedRequest({
        id: "req-invoices",
        collection: "col-inherit",
        name: "List Invoices",
      })
    );
    const invoicesTab = useRequestStore
      .getState()
      .tabs.find((t) => t.savedRequestId === "req-invoices")!;
    expect(invoicesTab.authType).toBe("bearer");
    expect(invoicesTab.authConfig).toEqual({ token: SAMPLE_JWT, prefix: "JWT" });
    expect(invoicesTab.isDirty).toBe(true);

    // Close and reopen the excluded saved tab -> stays excluded & does not inherit
    useRequestStore.getState().closeTab(publicTabId);
    useRequestStore.getState().openSavedRequest(
      makeSavedRequest({
        id: "req-public-inherit",
        collection: "col-inherit",
        name: "Public Docs",
      })
    );
    const reopenedPublic = useRequestStore
      .getState()
      .tabs.find((t) => t.savedRequestId === "req-public-inherit")!;
    expect(reopenedPublic.authType).toBe("none");
    expect(reopenedPublic.isDirty).toBe(false);

    // Open a saved request in a different collection -> does NOT inherit
    useRequestStore.getState().openSavedRequest(
      makeSavedRequest({
        id: "req-foreign",
        collection: "col-foreign",
        name: "Foreign Request",
      })
    );
    const foreignTab = useRequestStore
      .getState()
      .tabs.find((t) => t.savedRequestId === "req-foreign")!;
    expect(foreignTab.authType).toBe("none");

    // Close and reopen the saved Login source tab -> rule reconnects to the new tab ID
    useRequestStore.getState().closeTab(loginTabId);
    useRequestStore.getState().openSavedRequest(
      makeSavedRequest({
        id: "req-login-inherit",
        collection: "col-inherit",
        name: "Login",
      })
    );
    const reopenedLogin = useRequestStore
      .getState()
      .tabs.find((t) => t.savedRequestId === "req-login-inherit")!;
    expect(reopenedLogin.authType).toBe("none");

    const refreshedDetected = detectResponseTokens(
      makeResponse({
        response_body: JSON.stringify({ access_token: REFRESH_JWT }),
      })
    );
    const syncAfterReopen = useRequestStore
      .getState()
      .syncTokenFromSourceResponse(reopenedLogin.id, refreshedDetected);
    expect(syncAfterReopen.appliedCount).toBe(1);
    expect(
      useRequestStore.getState().tabs.find((t) => t.savedRequestId === "req-invoices")?.authConfig
        .token
    ).toBe(REFRESH_JWT);
  });

  it("inherits collection session token when a new (+) unsaved tab is saved into that collection, without overwriting explicit auth", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-auto-sync-save-into");

    const loginTabId = store.createTab({
      title: "Auth",
      collectionId: "col-save",
      savedRequestId: "req-auth-save",
      isDirty: false,
    });

    useRequestStore.getState().setTokenSyncRule({
      sourceTabId: loginTabId,
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "Bearer",
      lastToken: SAMPLE_JWT,
    });

    // Created via + button (unsaved, no collection yet)
    const draftTabId = useRequestStore.getState().createTab();
    expect(useRequestStore.getState().tabs.find((t) => t.id === draftTabId)?.authType).toBe("none");

    // Saved into the synced collection -> inherits token
    useRequestStore.getState().markTabSaved(
      draftTabId,
      makeSavedRequest({
        id: "req-draft-saved",
        collection: "col-save",
        name: "Get Profile",
      })
    );
    const savedDraft = useRequestStore.getState().tabs.find((t) => t.id === draftTabId)!;
    expect(savedDraft.authType).toBe("bearer");
    expect(savedDraft.authConfig).toEqual({ token: SAMPLE_JWT, prefix: "Bearer" });

    // Unsaved tab with explicit auth saved into the same collection -> keeps its own auth
    const customAuthTabId = useRequestStore.getState().createTab({
      authType: "bearer",
      authConfig: { token: "custom-manual-token", prefix: "Token" },
    });
    useRequestStore.getState().markTabSaved(
      customAuthTabId,
      makeSavedRequest({
        id: "req-custom-auth",
        collection: "col-save",
        name: "Custom Auth Request",
        auth_type: "bearer",
        auth_config: { token: "custom-manual-token", prefix: "Token" },
      })
    );
    const savedCustom = useRequestStore.getState().tabs.find((t) => t.id === customAuthTabId)!;
    expect(savedCustom.authConfig).toEqual({ token: "custom-manual-token", prefix: "Token" });

    // Clearing auth on an already-saved tab and re-saving in the same collection does not re-inject
    useRequestStore.getState().updateTab(draftTabId, { authType: "none", authConfig: {} });
    useRequestStore.getState().markTabSaved(
      draftTabId,
      makeSavedRequest({
        id: "req-draft-saved",
        collection: "col-save",
        name: "Get Profile",
      })
    );
    expect(useRequestStore.getState().tabs.find((t) => t.id === draftTabId)?.authType).toBe("none");
  });

  it("supports unlinking and re-linking a tab, single-source replacement, and collection deletion cleanup", () => {
    const store = useRequestStore.getState();
    store.setWorkspace("ws-auto-sync-unlink");

    const loginTabId = store.createTab({
      title: "Login",
      collectionId: "col-u",
      savedRequestId: "req-login-u",
    });
    const refreshTabId = store.createTab({
      title: "Refresh",
      collectionId: "col-u",
      savedRequestId: "req-refresh-u",
    });
    const profileTabId = store.createTab({
      title: "Profile",
      collectionId: "col-u",
      savedRequestId: "req-profile-u",
      isDirty: false,
    });

    useRequestStore.getState().setTokenSyncRule({
      sourceTabId: loginTabId,
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "Bearer",
      lastToken: SAMPLE_JWT,
    });

    // Unlink Profile -> future sync skips it
    useRequestStore.getState().excludeTabFromTokenSync(profileTabId);
    const sync1 = useRequestStore.getState().syncTokenFromSourceResponse(
      loginTabId,
      detectResponseTokens(makeResponse({ response_body: JSON.stringify({ access_token: REFRESH_JWT }) }))
    );
    expect(sync1.appliedCount).toBe(1); // Only Refresh updated, Profile excluded
    expect(useRequestStore.getState().tabs.find((t) => t.id === profileTabId)?.authType).toBe("none");

    // Re-link Profile -> immediately receives in-memory session token and marks dirty
    const appliedImmediately = useRequestStore.getState().includeTabInTokenSync(profileTabId);
    expect(appliedImmediately).toBe(true);
    const relinkedProfile = useRequestStore.getState().tabs.find((t) => t.id === profileTabId)!;
    expect(relinkedProfile.authType).toBe("bearer");
    expect(relinkedProfile.authConfig.token).toBe(REFRESH_JWT);
    expect(relinkedProfile.isDirty).toBe(true);

    // Unlink Profile after it holds the synced token -> clears auth back to none
    useRequestStore.getState().excludeTabFromTokenSync(profileTabId);
    const unlinkedProfile = useRequestStore.getState().tabs.find((t) => t.id === profileTabId)!;
    expect(unlinkedProfile.authType).toBe("none");
    expect(unlinkedProfile.authConfig).toEqual({});

    // Re-link again -> restores synced token immediately
    expect(useRequestStore.getState().includeTabInTokenSync(profileTabId)).toBe(true);
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === profileTabId)?.authConfig.token
    ).toBe(REFRESH_JWT);

    // Unlink a tab whose token was manually replaced with a different value -> preserves custom token
    useRequestStore.getState().updateTab(profileTabId, {
      authType: "bearer",
      authConfig: { token: "manual-override-token", prefix: "Bearer" },
    });
    useRequestStore.getState().excludeTabFromTokenSync(profileTabId);
    expect(
      useRequestStore.getState().tabs.find((t) => t.id === profileTabId)?.authConfig.token
    ).toBe("manual-override-token");

    // Setting Refresh as the new source cleanly replaces Login for this collection
    useRequestStore.getState().setTokenSyncRule({
      sourceTabId: refreshTabId,
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "Bearer",
      lastToken: SAMPLE_JWT,
    });
    const scopeRule = useRequestStore.getState().tokenSyncRules[getTokenScopeKey("col-u")];
    expect(scopeRule?.sourceTabId).toBe(refreshTabId);

    // Deleting the collection cleans up its sync rule
    useRequestStore.getState().unlinkDeletedCollection("col-u");
    expect(useRequestStore.getState().tokenSyncRules[getTokenScopeKey("col-u")]).toBeUndefined();
  });

  it("renders auto-sync controls in ApplyTokenModal, ResponsePane, and AuthPanel", () => {
    const resp = makeResponse({
      response_body: JSON.stringify({
        access_token: SAMPLE_JWT,
        refresh_token: REFRESH_JWT,
      }),
    });
    const detected = detectResponseTokens(resp);
    const tabA = createDefaultTab({ id: "tab-a", title: "List Orders", url: "https://api.test/orders" });
    const tabB = createDefaultTab({ id: "tab-b", title: "Public Health", url: "https://api.test/health" });

    const onApply = vi.fn();
    const onConfigureSync = vi.fn();
    const onStopSync = vi.fn();
    const onClose = vi.fn();

    // 1. ApplyTokenModal: Remember & auto-sync checked by default, unchecking a tab records it as excluded
    const { rerender, unmount: unmountModal } = render(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={[tabA, tabB]}
        scopeLabel="Collection: Billing API"
        otherSourceRule={{
          collectionId: "col-1",
          sourceTabId: "tab-old",
          sourceSavedRequestId: null,
          sourceTabTitle: "Old Login",
          candidateId: "json:$.access_token",
          candidatePath: "$.access_token",
          prefix: "Bearer",
          excludedTabIds: [],
          excludedSavedRequestIds: [],
        }}
        onClose={onClose}
        onApply={onApply}
        onConfigureSync={onConfigureSync}
        onStopSync={onStopSync}
      />
    );

    const rememberCheckbox = screen.getByLabelText(/Remember & auto-sync future tokens/i);
    expect(rememberCheckbox).toBeChecked();
    expect(screen.getByText(/This will replace/i)).toBeInTheDocument();

    // Uncheck Public Health -> excludedTabIds should include "tab-b"
    fireEvent.click(screen.getByText("Public Health"));
    fireEvent.click(screen.getByRole("button", { name: "Apply to 1 Tab" }));

    expect(onApply).toHaveBeenCalledWith(["tab-a"], SAMPLE_JWT, "Bearer");
    expect(onConfigureSync).toHaveBeenCalledWith({
      candidateId: "json:$.access_token",
      candidatePath: "$.access_token",
      prefix: "Bearer",
      excludedTabIds: ["tab-b"],
      token: SAMPLE_JWT,
    });

    // Reopen modal with activeSyncRule -> pre-unchecks excluded tab and shows Stop auto-sync button
    rerender(
      <ApplyTokenModal
        open={false}
        detectedTokens={detected}
        otherTabs={[tabA, tabB]}
        onClose={onClose}
        onApply={onApply}
        onConfigureSync={onConfigureSync}
        onStopSync={onStopSync}
      />
    );
    rerender(
      <ApplyTokenModal
        open
        detectedTokens={detected}
        otherTabs={[tabA, tabB]}
        activeSyncRule={{
          collectionId: "col-1",
          sourceTabId: "tab-login",
          sourceSavedRequestId: null,
          sourceTabTitle: "Login",
          candidateId: "json:$.access_token",
          candidatePath: "$.access_token",
          prefix: "JWT",
          excludedTabIds: ["tab-b"],
          excludedSavedRequestIds: [],
        }}
        onClose={onClose}
        onApply={onApply}
        onConfigureSync={onConfigureSync}
        onStopSync={onStopSync}
      />
    );

    expect(screen.getByRole("button", { name: "Apply to 1 Tab" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Stop auto-sync/i }));
    expect(onStopSync).toHaveBeenCalledTimes(1);

    // Manually editing token disables auto-sync checkbox
    fireEvent.change(screen.getByLabelText(/^Token/i), { target: { value: "manual_override_token" } });
    expect(screen.getByLabelText(/Remember & auto-sync future tokens/i)).toBeDisabled();
    unmountModal();

    // 2. ResponsePane shows Manage sync and Stop auto-sync when activeTokenSync is provided
    const onStopPaneSync = vi.fn();
    const { rerender: rerenderPane, unmount: unmountPane } = render(
      <ResponsePane
        response={resp}
        isLoading={false}
        requestError={null}
        detectedTokens={detected}
        appliedTokenMessage="Auto-synced $.access_token to 2 tabs"
        onUseTokenInTabs={vi.fn()}
        activeTokenSync={{
          candidatePath: "$.access_token",
          prefix: "Bearer",
          scopeLabel: "Collection: Billing API",
        }}
        onStopTokenSync={onStopPaneSync}
      />
    );
    expect(screen.getByText("Auto-synced $.access_token to 2 tabs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Manage sync/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Stop auto-sync/i }));
    expect(onStopPaneSync).toHaveBeenCalledTimes(1);

    // Empty state still shows remembered auto-sync indicator
    rerenderPane(
      <ResponsePane
        response={null}
        isLoading={false}
        requestError={null}
        activeTokenSync={{
          candidatePath: "$.access_token",
          prefix: "Bearer",
          scopeLabel: "Collection: Billing API",
        }}
        onStopTokenSync={onStopPaneSync}
      />
    );
    expect(screen.getByText(/Auto-sync active for/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Stop$/i }));
    expect(onStopPaneSync).toHaveBeenCalledTimes(2);
    unmountPane();

    // 3. AuthPanel shows linked banner with Unlink and excluded banner with Re-link
    const qc = new QueryClient();
    const onUnlink = vi.fn();
    const onRelink = vi.fn();
    const { rerender: rerenderAuth } = render(
      <QueryClientProvider client={qc}>
        <AuthPanel
          tabId="tab-a"
          workspaceId="ws-1"
          savedRequestId={null}
          collectionId="col-1"
          activeEnvironmentId={null}
          authType="bearer"
          authConfig={{ token: SAMPLE_JWT, prefix: "Bearer" }}
          onChangeType={vi.fn()}
          onChangeConfig={vi.fn()}
          onPatchTabAuthConfig={vi.fn()}
          tokenSyncStatus={{
            state: "linked",
            sourceTabTitle: "Login",
            candidatePath: "$.access_token",
            prefix: "Bearer",
          }}
          onUnlinkTokenSync={onUnlink}
          onRelinkTokenSync={onRelink}
        />
      </QueryClientProvider>
    );

    expect(screen.getByText(/Token auto-synced from/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Unlink/i }));
    expect(onUnlink).toHaveBeenCalledTimes(1);

    rerenderAuth(
      <QueryClientProvider client={qc}>
        <AuthPanel
          tabId="tab-a"
          workspaceId="ws-1"
          savedRequestId={null}
          collectionId="col-1"
          activeEnvironmentId={null}
          authType="none"
          authConfig={{}}
          onChangeType={vi.fn()}
          onChangeConfig={vi.fn()}
          onPatchTabAuthConfig={vi.fn()}
          tokenSyncStatus={{
            state: "excluded",
            sourceTabTitle: "Login",
            candidatePath: "$.access_token",
            prefix: "Bearer",
          }}
          onUnlinkTokenSync={onUnlink}
          onRelinkTokenSync={onRelink}
        />
      </QueryClientProvider>
    );

    expect(screen.getByText(/Excluded from/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Re-link/i }));
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Linked tab without an applied token (e.g. after reload before re-running auth) shows waiting notice
    rerenderAuth(
      <QueryClientProvider client={qc}>
        <AuthPanel
          tabId="tab-a"
          workspaceId="ws-1"
          savedRequestId={null}
          collectionId="col-1"
          activeEnvironmentId={null}
          authType="none"
          authConfig={{}}
          onChangeType={vi.fn()}
          onChangeConfig={vi.fn()}
          onPatchTabAuthConfig={vi.fn()}
          tokenSyncStatus={{
            state: "linked",
            sourceTabTitle: "Login",
            candidatePath: "$.access_token",
            prefix: "Bearer",
            hasSessionToken: false,
          }}
          onUnlinkTokenSync={onUnlink}
          onRelinkTokenSync={onRelink}
        />
      </QueryClientProvider>
    );
    expect(screen.getByText(/send Login to populate token/i)).toBeInTheDocument();
  });

  it("ResponsePane renders duplicate Set-Cookie headers as separate rows when response_headers_list is present", () => {
    const resp = makeResponse({
      response_headers: {
        "set-cookie": "sid=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT\ncsrf=xyz",
      },
      response_headers_list: [
        { key: "Set-Cookie", value: "sid=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT" },
        { key: "Set-Cookie", value: "csrf=xyz" },
      ],
    });
    render(<ResponsePane response={resp} isLoading={false} requestError={null} />);
    fireEvent.click(screen.getByRole("button", { name: /headers/i }));
    expect(
      screen.getByText("sid=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT")
    ).toBeInTheDocument();
    expect(screen.getByText("csrf=xyz")).toBeInTheDocument();
  });
});

