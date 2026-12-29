import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MonitorsPanel } from "../components/monitoring/MonitorsPanel";
import { MonitorWorkspace } from "../components/monitoring/MonitorWorkspace";
import { TestSuitesPanel } from "../components/testing/TestSuitesPanel";
import { TestSuiteWorkspace } from "../components/testing/TestSuiteWorkspace";
import { apiClient } from "../lib/api";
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
});
