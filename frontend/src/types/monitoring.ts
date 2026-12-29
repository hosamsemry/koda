import type { HttpMethod } from "./execution";
import type { AssertionResult } from "./testing";

export type MonitorStatus = "unknown" | "up" | "degraded" | "down";
export type AlertType = "down" | "high_latency" | "recovered";
export type AnalyticsRange = "24h" | "7d" | "30d" | "all";

export interface MonitorStats {
  checks_24h: number;
  uptime_24h_pct: number | null;
  avg_response_time_24h_ms: number | null;
  unacknowledged_alerts: number;
}

export interface MonitorHeartbeatTick {
  checked_at: string;
  status_code: number | null;
  response_time_ms: number;
  is_up: boolean;
  is_degraded: boolean;
  error_message: string;
}

export type MonitorCheckStatusFilter = "all" | "failed" | "degraded" | "up";

export interface Monitor {
  id: string;
  workspace: string;
  request: string;
  request_name: string;
  request_method: HttpMethod;
  request_url: string;
  environment: string | null;
  environment_name: string | null;
  name: string;
  interval_seconds: number;
  is_active: boolean;
  failure_threshold: number;
  latency_threshold_ms: number | null;
  webhook_url?: string;
  consecutive_failures: number;
  current_status: MonitorStatus;
  last_checked_at: string | null;
  last_response_time_ms: number | null;
  last_status_code: number | null;
  assertion_count?: number;
  stats: MonitorStats;
  recent_checks?: MonitorHeartbeatTick[];
  created_at: string;
  updated_at: string;
}

export interface WebhookTestResult {
  delivered: boolean;
  status_code: number | null;
  response_time_ms: number;
  error_message: string;
}

export interface MonitorCheck {
  id: string;
  monitor: string;
  status_code: number | null;
  response_time_ms: number;
  is_up: boolean;
  is_degraded: boolean;
  assertions_passed: boolean;
  assertion_results?: AssertionResult[];
  error_message: string;
  checked_at: string;
}

export interface MonitorChecksPage {
  items: MonitorCheck[];
  total: number;
}

export interface MonitorMetricsPoint {
  timestamp: string;
  response_time_ms: number;
  max_response_time_ms: number;
  status_code: number | null;
  is_up: boolean;
  is_degraded: boolean;
  assertions_passed: boolean;
  error_message: string;
  sample_count: number;
  failed_count: number;
  degraded_count: number;
}

export interface MonitorWindowStats {
  total_checks: number;
  up_checks: number;
  degraded_checks: number;
  down_checks: number;
  uptime_pct: number | null;
  avg_response_time_ms: number | null;
  p95_response_time_ms: number | null;
  max_response_time_ms: number | null;
}

export interface MonitorMetricsData {
  hours: number;
  stats: MonitorWindowStats;
  points: MonitorMetricsPoint[];
}

export interface MonitorAlert {
  id: string;
  monitor: string;
  monitor_name: string;
  alert_type: AlertType;
  message: string;
  is_acknowledged: boolean;
  triggered_at: string;
  resolved_at: string | null;
}

export interface AnalyticsDashboardData {
  range: AnalyticsRange;
  generated_at: string;
  requests_summary: {
    total: number;
    success_count: number;
    failure_count: number;
    success_rate_pct: number;
    avg_response_time_ms: number;
    max_response_time_ms: number;
  };
  by_method: { method: HttpMethod; count: number }[];
  time_series: {
    bucket: string;
    total: number;
    success: number;
    failed: number;
    avg_ms: number;
  }[];
  slowest_endpoints: {
    method: HttpMethod;
    url: string;
    count: number;
    avg_ms: number;
    max_ms: number;
  }[];
  recent_activity: {
    id: string;
    method: HttpMethod;
    url: string;
    status_code: number | null;
    response_time_ms: number;
    is_error: boolean;
    executed_at: string;
  }[];
  testing_summary: {
    total_suites: number;
    total_runs: number;
    passed_runs: number;
    failed_runs: number;
    pass_rate_pct: number;
    avg_duration_ms: number;
    recent_runs: {
      id: string;
      test_suite_id: string;
      test_suite_name: string;
      status: string;
      passed_steps: number;
      failed_steps: number;
      skipped_steps: number;
      total_duration_ms: number;
      started_at: string;
    }[];
  };
  monitoring_summary: {
    total_monitors: number;
    active_monitors: number;
    up_count: number;
    degraded_count: number;
    down_count: number;
    unknown_count: number;
    avg_uptime_24h_pct: number | null;
    avg_latency_24h_ms: number | null;
    unacknowledged_alerts: number;
  };
}
