import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MonitorsOverview } from "../components/monitoring/MonitorsOverview";
import { MonitorsPanel } from "../components/monitoring/MonitorsPanel";
import { MonitorWorkspace } from "../components/monitoring/MonitorWorkspace";
import { TestSuitesOverview } from "../components/testing/TestSuitesOverview";
import { TestSuitesPanel } from "../components/testing/TestSuitesPanel";
import { TestSuiteWorkspace } from "../components/testing/TestSuiteWorkspace";
import { apiClient } from "../lib/api";
import { describeCron } from "../lib/cronDescribe";
import type { CollectionTreeNode } from "../types/collections";
import type { Monitor, MonitorAlert, MonitorCheck, MonitorMetricsData } from "../types/monitoring";
import type { TestRunDetail, TestSuite } from "../types/testing";

function renderWithQueryClient(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const BASE_SUITE: TestSuite = {
  id: "suite-1",
  workspace: "ws-1",
  environment: null,
  name: "Auth Regression",
  description: "Checks login & profile",
  stop_on_failure: false,
  schedule_enabled: true,
  cron_expression: "*/10 * * * *",
  steps: [
    {
      id: "step-1",
      request: "req-1",
      request_name: "Login",
      request_method: "POST",
      request_url: "https://api.example.test/login",
      position: 0,
      enabled: true,
      continue_on_failure: false,
      assertion_count: 1,
      extractor_count: 1,
    },
  ],
  latest_run: {
    id: "run-1",
    test_suite: "suite-1",
    test_suite_name: "Auth Regression",
    environment: "env-1",
    environment_name: "Staging",
    trigger: "manual",
    status: "failed",
    total_steps: 1,
    passed_steps: 0,
    failed_steps: 1,
    skipped_steps: 0,
    total_duration_ms: 145,
    started_at: "2026-12-29T10:00:00Z",
    finished_at: "2026-12-29T10:00:01Z",
    created_at: "2026-12-29T10:00:00Z",
  },
  created_at: "2026-12-29T09:00:00Z",
  updated_at: "2026-12-29T09:00:00Z",
};

const BASE_RUN_DETAIL: TestRunDetail = {
  ...BASE_SUITE.latest_run!,
  step_results: [
    {
      id: "sr-1",
      step: "step-1",
      request_name: "Login",
      method: "POST",
      resolved_url: "https://api.example.test/login",
      status: "failed",
      status_code: 500,
      response_time_ms: 145,
      assertion_results: [
        {
          target: "json_path",
          property: "$.access_token",
          operator: "exists",
          expected: "",
          actual: "<non-JSON response>",
          passed: false,
          message: "Response body is not valid JSON.",
        },
      ],
      extracted_var_names: [],
      extraction_warnings: ["Extractor 'token' skipped: response body is not valid JSON."],
      error_message: "",
      position: 0,
    },
  ],
};

const BASE_MONITOR: Monitor = {
  id: "mon-1",
  workspace: "ws-1",
  request: "req-1",
  request_name: "Health Check",
  request_method: "GET",
  request_url: "https://svc.example.test/health",
  environment: null,
  environment_name: null,
  name: "API Health",
  interval_seconds: 60,
  is_active: true,
  failure_threshold: 2,
  latency_threshold_ms: 500,
  consecutive_failures: 0,
  current_status: "up",
  last_checked_at: "2026-12-29T10:00:00Z",
  last_response_time_ms: 95,
  last_status_code: 200,
  assertion_count: 2,
  stats: {
    checks_24h: 10,
    uptime_24h_pct: 90,
    avg_response_time_24h_ms: 120,
    unacknowledged_alerts: 1,
  },
  created_at: "2026-12-29T09:00:00Z",
  updated_at: "2026-12-29T09:00:00Z",
};

describe("Phase 1 Test Suites & Monitors UX and Reliability Fixes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("TestSuitesPanel disables quick-run when a suite has zero enabled steps", async () => {
    const emptySuite: TestSuite = {
      ...BASE_SUITE,
      id: "suite-empty",
      name: "Disabled Steps Suite",
      steps: [{ ...BASE_SUITE.steps[0], enabled: false }],
    };
    vi.spyOn(apiClient, "get").mockResolvedValue({ data: [BASE_SUITE, emptySuite] });

    renderWithQueryClient(
      <TestSuitesPanel
        workspaceId="ws-1"
        selectedSuiteId={null}
        onSelectSuite={() => {}}
        onQuickRunComplete={() => {}}
      />
    );

    const enabledRunBtn = await screen.findByRole("button", { name: "Run Auth Regression" });
    const disabledRunBtn = screen.getByRole("button", { name: "Run Disabled Steps Suite" });

    expect(enabledRunBtn).not.toBeDisabled();
    expect(disabledRunBtn).toBeDisabled();
  });

  it("TestSuiteWorkspace renders assertion failure messages, extraction warnings, preserves cron on disable, and guards unsaved changes", async () => {
    vi.spyOn(apiClient, "get").mockImplementation(async (url: string) => {
      if (url === "/collections/tree/") return { data: [] };
      if (url === "/testing/runs/") return { data: { count: 1, results: [BASE_SUITE.latest_run] } };
      if (url === "/testing/runs/run-1/") return { data: BASE_RUN_DETAIL };
      return { data: [] };
    });
    const patchSpy = vi
      .spyOn(apiClient, "patch")
      .mockResolvedValue({ data: { ...BASE_SUITE, schedule_enabled: false } });
    const onBack = vi.fn();

    renderWithQueryClient(
      <TestSuiteWorkspace
        workspaceId="ws-1"
        suite={BASE_SUITE}
        environments={[]}
        onBackToBuilder={onBack}
      />
    );

    // Diagnostic assertion message & extraction warning are visible
    expect(await screen.findByText("Response body is not valid JSON.")).toBeInTheDocument();
    expect(
      screen.getByText("Extractor 'token' skipped: response body is not valid JSON.")
    ).toBeInTheDocument();
    expect(screen.getByText("Staging")).toBeInTheDocument();

    // Unchecking schedule marks form dirty and preserves custom cron_expression on Save
    const scheduleCheckbox = screen.getByRole("checkbox", {
      name: /Enable Scheduled Execution/i,
    });
    fireEvent.click(scheduleCheckbox);
    expect(screen.getByText("Unsaved")).toBeInTheDocument();

    // Clicking Builder while dirty opens discard confirmation instead of losing edits
    fireEvent.click(screen.getByRole("button", { name: /Builder/i }));
    expect(screen.getByText("Unsaved Changes")).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Cancel discard, then save and verify custom cron was preserved
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: /Save Suite/i }));

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(
        "/testing/suites/suite-1/",
        expect.objectContaining({
          schedule_enabled: false,
          cron_expression: "*/10 * * * *",
        })
      );
    });
  });

  it("TestSuiteWorkspace disables Run Suite when all steps are unchecked", async () => {
    vi.spyOn(apiClient, "get").mockImplementation(async (url: string) => {
      if (url === "/collections/tree/") return { data: [] };
      if (url === "/testing/runs/") return { data: { count: 0, results: [] } };
      return { data: [] };
    });

    renderWithQueryClient(
      <TestSuiteWorkspace
        workspaceId="ws-1"
        suite={{ ...BASE_SUITE, latest_run: null }}
        environments={[]}
        onBackToBuilder={() => {}}
      />
    );

    const runBtn = screen.getByRole("button", { name: /Run Suite/i });
    expect(runBtn).not.toBeDisabled();

    const stepCheckbox = screen.getByRole("checkbox", { name: "Enable step Login" });
    fireEvent.click(stepCheckbox);
    expect(runBtn).toBeDisabled();
  });

  it("MonitorsPanel unread alerts banner jumps to alerting monitor and acknowledges all alerts", async () => {
    vi.spyOn(apiClient, "get").mockImplementation(async (url) => {
      if (url === "/monitoring/monitors/") return { data: [BASE_MONITOR] };
      return { data: [] };
    });
    const postSpy = vi.spyOn(apiClient, "post").mockResolvedValue({ data: { acknowledged_count: 1 } });
    const onSelect = vi.fn();

    renderWithQueryClient(
      <MonitorsPanel
        workspaceId="ws-1"
        environments={[]}
        selectedMonitorId={null}
        unacknowledgedAlerts={1}
        onSelectMonitor={onSelect}
      />
    );

    expect(await screen.findByText("API Health")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /1 unread alert/i }));
    expect(onSelect).toHaveBeenCalledWith("mon-1");

    fireEvent.click(screen.getByRole("button", { name: /Ack all/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/monitoring/alerts/acknowledge-all/", {
        workspace_id: "ws-1",
      });
    });
  });

  it("MonitorWorkspace syncs KPIs to selected range, renders incident duration, and auto-saves before Check Now", async () => {
    const metrics24h: MonitorMetricsData = {
      hours: 24,
      stats: {
        total_checks: 10,
        up_checks: 9,
        degraded_checks: 1,
        down_checks: 1,
        uptime_pct: 90,
        avg_response_time_ms: 120,
        p95_response_time_ms: 410,
        max_response_time_ms: 520,
      },
      points: [],
    };
    const metrics7d: MonitorMetricsData = {
      hours: 168,
      stats: {
        total_checks: 200,
        up_checks: 196,
        degraded_checks: 2,
        down_checks: 4,
        uptime_pct: 98,
        avg_response_time_ms: 88.5,
        p95_response_time_ms: 210,
        max_response_time_ms: 600,
      },
      points: [],
    };
    const alerts: MonitorAlert[] = [
      {
        id: "al-1",
        monitor: "mon-1",
        monitor_name: "API Health",
        alert_type: "down",
        message: "Monitor 'API Health' is DOWN after 2 consecutive failure(s): HTTP 503",
        is_acknowledged: false,
        triggered_at: "2026-12-29T09:00:00Z",
        resolved_at: "2026-12-29T09:12:00Z",
      },
    ];
    const checks: MonitorCheck[] = [
      {
        id: "chk-1",
        monitor: "mon-1",
        status_code: 200,
        response_time_ms: 95,
        is_up: true,
        is_degraded: false,
        assertions_passed: true,
        error_message: "",
        checked_at: "2026-12-29T10:00:00Z",
      },
    ];

    vi.spyOn(apiClient, "get").mockImplementation(async (url, config) => {
      const params = (config?.params ?? {}) as Record<string, unknown>;
      if (url === "/monitoring/monitors/mon-1/metrics/") {
        return { data: params.hours === 168 ? metrics7d : metrics24h };
      }
      if (url === "/monitoring/monitors/mon-1/checks/") {
        return { data: checks, headers: { "x-total-count": "1" } };
      }
      if (url === "/monitoring/alerts/") {
        return { data: alerts };
      }
      return { data: [] };
    });

    const patchSpy = vi
      .spyOn(apiClient, "patch")
      .mockResolvedValue({ data: { ...BASE_MONITOR, latency_threshold_ms: 750 } });
    const postSpy = vi
      .spyOn(apiClient, "post")
      .mockResolvedValue({ data: { monitor: BASE_MONITOR, check: checks[0] } });

    renderWithQueryClient(
      <MonitorWorkspace
        workspaceId="ws-1"
        monitor={BASE_MONITOR}
        environments={[]}
        onBackToBuilder={() => {}}
      />
    );

    // Displays assertion count badge & resolved incident duration (12m)
    expect(screen.getByText("2 assertions")).toBeInTheDocument();
    expect(await screen.findByText(/lasted 12m/i)).toBeInTheDocument();
    expect(await screen.findByText("90%")).toBeInTheDocument();
    expect(screen.getByText(/P95: 410 ms/i)).toBeInTheDocument();

    // Switching to 7d updates KPI cards to 7d metrics
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    expect(await screen.findByText("7d Uptime")).toBeInTheDocument();
    expect(await screen.findByText("98%")).toBeInTheDocument();
    expect(screen.getByText(/200 checks in 7d/i)).toBeInTheDocument();

    // Editing latency threshold and clicking Check Now auto-saves before running check
    const latencyInput = screen.getByLabelText("Latency threshold (ms)");
    fireEvent.change(latencyInput, { target: { value: "750" } });
    expect(screen.getByText("Unsaved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Check Now/i }));

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(
        "/monitoring/monitors/mon-1/",
        expect.objectContaining({ latency_threshold_ms: 750 })
      );
      expect(postSpy).toHaveBeenCalledWith(
        "/monitoring/monitors/mon-1/check/",
        {},
        { timeout: 130_000 }
      );
    });
  });

  it("describeCron formats valid cron schedules and flags invalid syntax", () => {
    expect(describeCron("*/15 * * * *")).toEqual({
      valid: true,
      summary: "Every 15 minutes (UTC)",
    });
    expect(describeCron("0 9 * * 1-5")).toEqual({
      valid: true,
      summary: "Weekdays (Mon–Fri) at 09:00 UTC",
    });
    expect(describeCron("99 * * * *").valid).toBe(false);
    expect(describeCron("bad").valid).toBe(false);
  });

  it("TestSuitesOverview displays suite KPIs and runs all runnable suites", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue({ data: [BASE_SUITE] });
    const postSpy = vi.spyOn(apiClient, "post").mockResolvedValue({ data: BASE_RUN_DETAIL });

    renderWithQueryClient(
      <TestSuitesOverview
        workspaceId="ws-1"
        onSelectSuite={() => {}}
        onQuickRunComplete={() => {}}
        onBackToBuilder={() => {}}
      />
    );

    expect(await screen.findByText("Auth Regression")).toBeInTheDocument();
    expect(screen.getByText("Every 10 minutes (UTC)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Run All \(1\)/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        "/testing/suites/suite-1/run/",
        {},
        { timeout: 180_000 }
      );
    });
  });

  it("TestSuiteWorkspace bulk-imports a collection, shows chaining badges, and inspects step response history", async () => {
    const collections: CollectionTreeNode[] = [
      {
        id: "col-1",
        workspace: "ws-1",
        name: "Core API",
        description: "",
        default_auth_type: "none",
        default_auth_config: {},
        position: 0,
        created_at: "2026-12-29T09:00:00Z",
        updated_at: "2026-12-29T09:00:00Z",
        folders: [],
        requests: [
          {
            id: "req-1",
            collection: "col-1",
            folder: null,
            name: "Login",
            description: "",
            method: "POST",
            url: "https://api.example.test/login",
            position: 0,
            updated_at: "2026-12-29T09:00:00Z",
          },
          {
            id: "req-2",
            collection: "col-1",
            folder: null,
            name: "Profile",
            description: "",
            method: "GET",
            url: "https://api.example.test/users/{{user_id}}",
            position: 1,
            updated_at: "2026-12-29T09:00:00Z",
          },
        ],
      },
    ];
    const chainedSuite: TestSuite = {
      ...BASE_SUITE,
      steps: [
        {
          ...BASE_SUITE.steps[0],
          extractors: [
            {
              id: "ext-1",
              source: "json_path",
              expression: "$.id",
              target_variable: "user_id",
              is_secret: false,
              enabled: true,
            },
          ],
        },
        {
          id: "step-2",
          request: "req-2",
          request_name: "Profile",
          request_method: "GET",
          request_url: "https://api.example.test/users/{{user_id}}",
          position: 1,
          enabled: true,
          continue_on_failure: false,
          referenced_vars: ["user_id"],
        },
      ],
    };
    const runWithHistory: TestRunDetail = {
      ...BASE_RUN_DETAIL,
      step_results: [{ ...BASE_RUN_DETAIL.step_results[0], history: "hist-1" }],
    };

    vi.spyOn(apiClient, "get").mockImplementation(async (url) => {
      if (url === "/collections/tree/") return { data: collections };
      if (url === "/testing/runs/") return { data: { count: 1, results: [BASE_SUITE.latest_run] } };
      if (url === "/testing/runs/run-1/") return { data: runWithHistory };
      if (url === "/execution/history/hist-1/") {
        return {
          data: {
            id: "hist-1",
            response_body: '{"error":"bad_gateway"}',
            response_headers: { "content-type": "application/json" },
          },
        };
      }
      return { data: [] };
    });

    renderWithQueryClient(
      <TestSuiteWorkspace
        workspaceId="ws-1"
        suite={chainedSuite}
        environments={[]}
        onBackToBuilder={() => {}}
      />
    );

    // Chained variable pill appears on downstream step
    expect(screen.getByText(/← \{\{user_id\}\}/)).toBeInTheDocument();

    // Inspect Response lazily loads linked RequestHistory body
    const inspectBtn = await screen.findByRole("button", { name: /Inspect Response/i });
    fireEvent.click(inspectBtn);
    expect(await screen.findByText(/"bad_gateway"/)).toBeInTheDocument();

    // Bulk import appends all requests from Core API collection
    fireEvent.change(screen.getByLabelText("Import all requests from collection or folder"), {
      target: { value: "col:col-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Import All/i }));
    expect(screen.getByText("Sequential Steps (4/4 enabled)")).toBeInTheDocument();
  });

  it("MonitorsOverview renders heartbeat cards and global Workspace Alert Inbox", async () => {
    const monWithHistory: Monitor = {
      ...BASE_MONITOR,
      recent_checks: [
        {
          checked_at: "2026-12-29T09:58:00Z",
          status_code: 200,
          response_time_ms: 85,
          is_up: true,
          is_degraded: false,
          error_message: "",
        },
        {
          checked_at: "2026-12-29T09:59:00Z",
          status_code: 503,
          response_time_ms: 140,
          is_up: false,
          is_degraded: false,
          error_message: "HTTP 503",
        },
      ],
    };
    const workspaceAlerts: MonitorAlert[] = [
      {
        id: "al-global-1",
        monitor: "mon-1",
        monitor_name: "API Health",
        alert_type: "down",
        message: "Monitor 'API Health' is DOWN",
        is_acknowledged: false,
        triggered_at: "2026-12-29T09:59:00Z",
        resolved_at: null,
      },
    ];
    vi.spyOn(apiClient, "get").mockImplementation(async (url) => {
      if (url === "/monitoring/monitors/") return { data: [monWithHistory] };
      if (url === "/monitoring/alerts/") return { data: workspaceAlerts };
      return { data: [] };
    });
    const onSelect = vi.fn();

    renderWithQueryClient(
      <MonitorsOverview
        workspaceId="ws-1"
        environments={[]}
        onSelectMonitor={onSelect}
        onBackToBuilder={() => {}}
      />
    );

    expect(await screen.findByText("Workspace Alert Inbox (1)")).toBeInTheDocument();
    expect(screen.getByLabelText("Heartbeat status across 2 recent checks")).toBeInTheDocument();

    // Clicking monitor name inside the global inbox jumps straight to that monitor
    fireEvent.click(screen.getByRole("button", { name: "API Health" }));
    expect(onSelect).toHaveBeenCalledWith("mon-1");
  });

  it("MonitorWorkspace expands failed check row to show per-assertion breakdown", async () => {
    const failedCheck: MonitorCheck = {
      id: "chk-fail",
      monitor: "mon-1",
      status_code: 200,
      response_time_ms: 113,
      is_up: false,
      is_degraded: false,
      assertions_passed: false,
      assertion_results: [
        {
          target: "json_path",
          property: "$.healthy",
          operator: "eq",
          expected: "true",
          actual: "false",
          passed: false,
          message: "Expected 'true', got 'false'.",
        },
      ],
      error_message: "Expected 'true', got 'false'.",
      checked_at: "2026-12-29T10:00:00Z",
    };

    vi.spyOn(apiClient, "get").mockImplementation(async (url) => {
      if (url === "/collections/tree/") return { data: [] };
      if (url === "/monitoring/monitors/mon-1/metrics/") {
        return {
          data: {
            hours: 24,
            stats: {
              total_checks: 1,
              up_checks: 0,
              degraded_checks: 0,
              down_checks: 1,
              uptime_pct: 0,
              avg_response_time_ms: 110,
              p95_response_time_ms: 110,
              max_response_time_ms: 110,
            },
            points: [],
          },
        };
      }
      if (url === "/monitoring/monitors/mon-1/checks/") {
        return { data: [failedCheck], headers: { "x-total-count": "1" } };
      }
      if (url === "/monitoring/alerts/") return { data: [] };
      return { data: [] };
    });

    renderWithQueryClient(
      <MonitorWorkspace
        workspaceId="ws-1"
        monitor={BASE_MONITOR}
        environments={[]}
        onBackToBuilder={() => {}}
      />
    );

    const checkCell = await screen.findByText("113 ms");
    fireEvent.click(checkCell.closest("tr")!);
    expect(await screen.findByText(/json_path\(\$\.healthy\) eq true/)).toBeInTheDocument();
  });

  it("TestSuiteWorkspace shows suite stability trend, compares runs with regression diff, filters steps, and exports JUnit/JSON", async () => {
    const runNew: TestRunDetail = {
      id: "run-new",
      test_suite: "suite-1",
      test_suite_name: "Auth Smoke",
      environment: null,
      environment_name: null,
      trigger: "manual",
      status: "failed",
      total_steps: 2,
      passed_steps: 1,
      failed_steps: 1,
      skipped_steps: 0,
      total_duration_ms: 210,
      started_at: "2026-12-29T10:05:00Z",
      finished_at: "2026-12-29T10:05:01Z",
      created_at: "2026-12-29T10:05:00Z",
      step_results: [
        {
          id: "sr-1",
          step: "step-1",
          request_name: "Health",
          method: "GET",
          resolved_url: "https://api.example.test/health",
          status: "passed",
          status_code: 200,
          response_time_ms: 60,
          assertion_results: [],
          extracted_var_names: [],
          error_message: "",
          position: 0,
        },
        {
          id: "sr-2",
          step: "step-2",
          request_name: "Checkout",
          method: "POST",
          resolved_url: "https://api.example.test/checkout",
          status: "failed",
          status_code: 500,
          response_time_ms: 150,
          assertion_results: [],
          extracted_var_names: [],
          error_message: "HTTP 500",
          position: 1,
        },
      ],
    };

    const runOld: TestRunDetail = {
      ...runNew,
      id: "run-old",
      status: "passed",
      passed_steps: 2,
      failed_steps: 0,
      total_duration_ms: 150,
      started_at: "2026-12-29T09:50:00Z",
      step_results: [
        { ...runNew.step_results[0], id: "sr-old-1", response_time_ms: 50 },
        {
          ...runNew.step_results[1],
          id: "sr-old-2",
          status: "passed",
          status_code: 200,
          response_time_ms: 100,
          error_message: "",
        },
      ],
    };

    const exportedUrls: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-report");
    URL.revokeObjectURL = vi.fn();

    vi.spyOn(apiClient, "get").mockImplementation(async (url, config) => {
      if (url === "/collections/tree/") return { data: [] };
      if (url === "/testing/runs/") {
        return { data: { results: [runNew, runOld], count: 2, next: null, previous: null } };
      }
      if (url === "/testing/suites/suite-1/stats/") {
        return {
          data: {
            total_runs: 2,
            passed_runs: 1,
            failed_runs: 1,
            pass_rate_pct: 50.0,
            avg_duration_ms: 180,
            flaky_steps: [
              {
                method: "POST",
                request_name: "Checkout",
                passed_count: 1,
                failed_count: 1,
                pass_rate_pct: 50.0,
              },
            ],
            runs: [
              {
                id: "run-old",
                status: "passed",
                trigger: "manual",
                total_steps: 2,
                passed_steps: 2,
                failed_steps: 0,
                skipped_steps: 0,
                total_duration_ms: 150,
                started_at: "2026-12-29T09:50:00Z",
                created_at: "2026-12-29T09:50:00Z",
              },
              {
                id: "run-new",
                status: "failed",
                trigger: "manual",
                total_steps: 2,
                passed_steps: 1,
                failed_steps: 1,
                skipped_steps: 0,
                total_duration_ms: 210,
                started_at: "2026-12-29T10:05:00Z",
                created_at: "2026-12-29T10:05:00Z",
              },
            ],
          },
        };
      }
      if (url === "/testing/runs/run-old/") return { data: runOld };
      if (url === "/testing/runs/run-new/export/") {
        const params = (config?.params ?? {}) as Record<string, unknown>;
        exportedUrls.push(String(params.export_format));
        return { data: "<testsuite/>" };
      }
      return { data: [] };
    });

    try {
      renderWithQueryClient(
        <TestSuiteWorkspace
          workspaceId="ws-1"
          suite={BASE_SUITE}
          environments={[]}
          initialRun={runNew}
          onBackToBuilder={() => {}}
        />
      );

      // Suite Trend & flaky badge
      expect(await screen.findByText(/50% pass/)).toBeInTheDocument();
      expect(screen.getByText(/1 flaky step/)).toBeInTheDocument();

      // Compare with previous run reveals regression badge & duration delta
      const compareSelect = await screen.findByLabelText("Compare with baseline run");
      fireEvent.change(compareSelect, { target: { value: "run-old" } });
      expect(await screen.findByText(/1 regression/)).toBeInTheDocument();
      expect(screen.getByText("Regression")).toBeInTheDocument();
      expect(screen.getByText(/Duration: \+60 ms/)).toBeInTheDocument();

      // Filter step results to Failed only
      fireEvent.click(screen.getByRole("button", { name: "Failed (1)" }));
      expect(screen.queryByText("Health")).not.toBeInTheDocument();
      expect(screen.getByText("Checkout")).toBeInTheDocument();

      // Export JUnit & JSON
      fireEvent.click(screen.getByRole("button", { name: "JUnit" }));
      await waitFor(() => expect(exportedUrls).toEqual(["junit"]));
      fireEvent.click(screen.getByRole("button", { name: "JSON" }));
      await waitFor(() => expect(exportedUrls).toEqual(["junit", "json"]));
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("MonitorWorkspace duplicates monitor, tests webhook URL, exports CSV/JSON, and cycles live auto-refresh", async () => {
    const onSelectMonitor = vi.fn();
    const exportedFormats: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-checks");
    URL.revokeObjectURL = vi.fn();

    vi.spyOn(apiClient, "get").mockImplementation(async (url, config) => {
      if (url === "/collections/tree/") return { data: [] };
      if (url === "/monitoring/monitors/mon-1/metrics/") {
        return {
          data: {
            hours: 24,
            stats: {
              total_checks: 1,
              up_checks: 1,
              degraded_checks: 0,
              down_checks: 0,
              uptime_pct: 100,
              avg_response_time_ms: 80,
              p95_response_time_ms: 80,
              max_response_time_ms: 80,
            },
            points: [],
          },
        };
      }
      if (url === "/monitoring/monitors/mon-1/checks/") {
        return { data: [], headers: { "x-total-count": "0" } };
      }
      if (url === "/monitoring/monitors/mon-1/export/") {
        const params = (config?.params ?? {}) as Record<string, unknown>;
        exportedFormats.push(String(params.export_format));
        return { data: "checked_at,status_code\n" };
      }
      if (url === "/monitoring/alerts/") return { data: [] };
      return { data: [] };
    });

    const patchSpy = vi.spyOn(apiClient, "patch").mockResolvedValue({
      data: { ...BASE_MONITOR, webhook_url: "https://hooks.example.test/slack" },
    });
    const postSpy = vi.spyOn(apiClient, "post").mockImplementation(async (url) => {
      if (url === "/monitoring/monitors/mon-1/test-webhook/") {
        return {
          data: { delivered: true, status_code: 200, response_time_ms: 35, error_message: "" },
        };
      }
      if (url === "/monitoring/monitors/mon-1/duplicate/") {
        return { data: { ...BASE_MONITOR, id: "mon-copy", name: "API Health (Copy)" } };
      }
      return { data: {} };
    });

    try {
      renderWithQueryClient(
        <MonitorWorkspace
          workspaceId="ws-1"
          monitor={BASE_MONITOR}
          environments={[]}
          onBackToBuilder={() => {}}
          onSelectMonitor={onSelectMonitor}
        />
      );

      // Cycle live polling toggle: Live 30s -> Live Off -> Live 10s
      const liveBtn = screen.getByLabelText("Toggle live auto-refresh");
      expect(liveBtn).toHaveTextContent("Live 30s");
      fireEvent.click(liveBtn);
      expect(liveBtn).toHaveTextContent("Live Off");
      fireEvent.click(liveBtn);
      expect(liveBtn).toHaveTextContent("Live 10s");

      // Enter webhook URL and click Test Webhook (auto-saves then sends test ping)
      const webhookInput = screen.getByLabelText("Alert webhook URL");
      fireEvent.change(webhookInput, { target: { value: "https://hooks.example.test/slack" } });
      fireEvent.click(screen.getByRole("button", { name: /Test Webhook/i }));

      expect(await screen.findByText(/Delivered · HTTP 200 \(35 ms\)/)).toBeInTheDocument();
      expect(patchSpy).toHaveBeenCalledWith(
        "/monitoring/monitors/mon-1/",
        expect.objectContaining({ webhook_url: "https://hooks.example.test/slack" })
      );
      expect(postSpy).toHaveBeenCalledWith(
        "/monitoring/monitors/mon-1/test-webhook/",
        {},
        expect.any(Object)
      );

      // Duplicate monitor selects cloned monitor ID
      fireEvent.click(screen.getByLabelText("Duplicate monitor"));
      await waitFor(() => expect(onSelectMonitor).toHaveBeenCalledWith("mon-copy"));

      // Export checks CSV & JSON
      fireEvent.click(screen.getByRole("button", { name: "CSV" }));
      await waitFor(() => expect(exportedFormats).toEqual(["csv"]));
      fireEvent.click(screen.getByRole("button", { name: "JSON" }));
      await waitFor(() => expect(exportedFormats).toEqual(["csv", "json"]));
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
