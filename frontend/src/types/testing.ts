import type { HttpMethod } from "./execution";

export type AssertionTarget =
  | "status_code"
  | "header"
  | "json_path"
  | "response_time"
  | "body";

export type AssertionOperator =
  | "eq"
  | "neq"
  | "gt"
  | "lt"
  | "gte"
  | "lte"
  | "contains"
  | "not_contains"
  | "exists"
  | "not_exists"
  | "regex"
  | "type_is";

export type ExtractorSource = "json_path" | "header" | "status_code" | "regex";

export interface AssertionRule {
  id: string;
  target: AssertionTarget;
  property: string;
  operator: AssertionOperator;
  expected_value: string;
  enabled: boolean;
}

export interface VariableExtractorRule {
  id: string;
  source: ExtractorSource;
  expression: string;
  target_variable: string;
  is_secret: boolean;
  enabled: boolean;
}

export interface AssertionResult {
  target: AssertionTarget;
  property: string;
  operator: AssertionOperator;
  expected: string;
  actual: string;
  passed: boolean;
  message: string;
}

export interface TestSuiteStep {
  id?: string;
  request: string;
  request_name?: string;
  request_method?: HttpMethod;
  request_url?: string;
  position?: number;
  enabled: boolean;
  continue_on_failure: boolean;
  assertion_count?: number;
  extractor_count?: number;
  assertions?: AssertionRule[];
  extractors?: VariableExtractorRule[];
  referenced_vars?: string[];
}

export type TestRunStatus = "pending" | "running" | "passed" | "failed" | "error" | "skipped";
export type StepResultStatus = "passed" | "failed" | "skipped" | "error";

export interface TestRunSummary {
  id: string;
  test_suite: string;
  test_suite_name: string;
  environment: string | null;
  environment_name: string | null;
  trigger: "manual" | "scheduled";
  status: TestRunStatus;
  total_steps: number;
  passed_steps: number;
  failed_steps: number;
  skipped_steps: number;
  total_duration_ms: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface TestStepResult {
  id: string;
  step: string | null;
  history?: string | null;
  request_name: string;
  method: HttpMethod;
  resolved_url: string;
  status: StepResultStatus;
  status_code: number | null;
  response_time_ms: number;
  assertion_results: AssertionResult[];
  extracted_var_names: string[];
  extraction_warnings?: string[];
  error_message: string;
  position: number;
}

export interface TestRunDetail extends TestRunSummary {
  step_results: TestStepResult[];
}

export interface TestSuite {
  id: string;
  workspace: string;
  environment: string | null;
  name: string;
  description: string;
  stop_on_failure: boolean;
  schedule_enabled: boolean;
  cron_expression: string;
  steps: TestSuiteStep[];
  latest_run: TestRunSummary | null;
  created_at: string;
  updated_at: string;
}

export interface FlakyStepSummary {
  method: HttpMethod;
  request_name: string;
  passed_count: number;
  failed_count: number;
  pass_rate_pct: number;
}

export interface SuiteRunTrendPoint {
  id: string;
  status: TestRunStatus;
  trigger: "manual" | "scheduled";
  total_steps: number;
  passed_steps: number;
  failed_steps: number;
  skipped_steps: number;
  total_duration_ms: number;
  started_at: string | null;
  created_at: string;
}

export interface TestSuiteStats {
  total_runs: number;
  passed_runs: number;
  failed_runs: number;
  pass_rate_pct: number | null;
  avg_duration_ms: number | null;
  flaky_steps: FlakyStepSummary[];
  runs: SuiteRunTrendPoint[];
}
