import type { AssertionResult, AssertionRule, VariableExtractorRule } from "./testing";

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";

export const HTTP_METHODS: HttpMethod[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

export type BodyType = "none" | "json" | "form_data" | "urlencoded" | "raw" | "binary";
export type AuthType = "none" | "basic" | "bearer" | "api_key" | "oauth2";

export interface FileAttachment {
  name: string;
  type: string;
  size: number;
  /** Base64-encoded bytes; kept in memory only and never persisted to localStorage. */
  base64: string;
}

export interface KeyValueRow {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  fieldType?: "text" | "file";
  /** In-memory file attachment for form-data file fields; never persisted to localStorage. */
  file?: FileAttachment | null;
}

export interface AuthConfig {
  // Basic
  username?: string;
  password?: string;
  // Bearer
  token?: string;
  prefix?: string;
  // API Key
  key?: string;
  value?: string;
  add_to?: "header" | "query";
  // OAuth 2.0
  access_token?: string;
  header_prefix?: string;
  token_url?: string;
  client_id?: string;
  client_secret?: string;
  scope?: string;
}

export interface ExecutionResponse {
  history_id: string | null;
  method: HttpMethod;
  url: string;
  final_url: string;
  status_code: number | null;
  status_text: string;
  response_headers: Record<string, string>;
  response_headers_list?: { key: string; value: string }[];
  response_body: string;
  response_body_truncated: boolean;
  response_content_type: string;
  is_json: boolean;
  response_size_bytes: number;
  response_headers_size_bytes: number;
  response_time_ms: number;
  redirect_count: number;
  is_error: boolean;
  error_message: string;
  resolved_variables_count?: number;
  unresolved_variables?: string[];
  assertion_results?: AssertionResult[];
}

export interface RequestTab {
  id: string;
  savedRequestId?: string | null;
  collectionId?: string | null;
  folderId?: string | null;
  title: string;
  description?: string;
  hasCustomTitle?: boolean;
  isDirty?: boolean;
  method: HttpMethod;
  url: string;
  queryParams: KeyValueRow[];
  headers: KeyValueRow[];
  bodyType: BodyType;
  bodyRaw: string;
  bodyForm: KeyValueRow[];
  /** In-memory file attachment for binary request body; never persisted to localStorage. */
  bodyBinary?: FileAttachment | null;
  bodyRawContentType: string;
  authType: AuthType;
  authConfig: AuthConfig;
  assertions: AssertionRule[];
  extractors: VariableExtractorRule[];
  timeoutMs: number | null;
  followRedirects: boolean;
  verifySsl: boolean;
  response: ExecutionResponse | null;
}

export interface TokenSyncRule {
  collectionId: string | null;
  sourceTabId: string;
  sourceSavedRequestId: string | null;
  sourceTabTitle: string;
  candidateId: string;
  candidatePath: string;
  prefix: string;
  excludedTabIds: string[];
  excludedSavedRequestIds: string[];
  /** In-memory only for session token inheritance; never persisted to localStorage. */
  lastToken?: string;
}

export interface HistoryListItem {
  id: string;
  workspace: string;
  method: HttpMethod;
  url: string;
  auth_type: AuthType;
  body_type: BodyType;
  status_code: number | null;
  status_text: string;
  response_content_type: string;
  response_size_bytes: number;
  response_time_ms: number;
  is_error: boolean;
  error_message: string;
  executed_at: string;
}

export interface HistoryDetailItem extends HistoryListItem {
  query_params: { key: string; value: string; enabled: boolean }[];
  request_headers: Record<string, string>;
  request_body: string;
  response_headers: Record<string, string>;
  response_body: string;
  response_body_truncated: boolean;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface HistoryFilters {
  workspace?: string;
  method?: string;
  status_class?: string;
  search?: string;
  page?: number;
}
