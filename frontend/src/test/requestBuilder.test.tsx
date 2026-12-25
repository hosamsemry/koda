import { describe, expect, it } from "vitest";

import { buildCurlCommand, formatBytes, tryFormatJson } from "../lib/format";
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
    expect(curl).toContain("curl -X POST");
    expect(curl).toContain("X-Client: getman");
    expect(curl).toContain("Authorization: Bearer tok123");
    expect(curl).toContain("Content-Type: application/json");
    expect(curl).toContain("dry_run=true");
  });
});

describe("useRequestStore", () => {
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
});
