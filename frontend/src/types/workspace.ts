export interface Workspace {
  id: string;
  name: string;
  description: string;
  history_retention_days: number;
  default_timeout_ms: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface WorkspacePayload {
  name: string;
  description?: string;
  history_retention_days?: number;
  default_timeout_ms?: number;
  is_default?: boolean;
}

export interface HealthStatus {
  status: "ok" | "degraded";
  service: string;
  checks: {
    database: { status: string };
    cache: { status: string };
  };
}

export type NavSection =
  | "collections"
  | "history"
  | "environments"
  | "tests"
  | "monitors"
  | "docs"
  | "analytics";
