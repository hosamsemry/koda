import type { AuthType, BodyType, HttpMethod } from "./execution";

export interface DocKeyValue {
  key: string;
  value: string;
  enabled: boolean;
}

export interface DocVariable {
  key: string;
  value: string;
  is_secret: boolean;
  enabled: boolean;
}

export interface RequestExampleItem {
  id: string;
  request?: string;
  name: string;
  request_method: HttpMethod;
  request_url: string;
  request_headers: Record<string, string>;
  request_body: string;
  response_status: number;
  response_headers: Record<string, string>;
  response_body: string;
  created_at: string;
}

export interface RequestDoc {
  id: string;
  name: string;
  description: string;
  method: HttpMethod;
  url: string;
  auth_type: AuthType;
  query_params: DocKeyValue[];
  headers: DocKeyValue[];
  body_type: BodyType;
  body_raw: string;
  body_form: DocKeyValue[];
  body_raw_content_type: string;
  curl: string;
  examples: RequestExampleItem[];
}

export interface FolderDoc {
  id: string;
  name: string;
  description: string;
  folders: FolderDoc[];
  requests: RequestDoc[];
}

export interface CollectionDoc {
  id: string;
  name: string;
  description: string;
  default_auth_type: AuthType;
  variables: DocVariable[];
  folders: FolderDoc[];
  requests: RequestDoc[];
  total_requests: number;
}

export interface CreateRequestExamplePayload {
  request: string;
  name: string;
  request_method: HttpMethod;
  request_url: string;
  request_headers?: Record<string, string>;
  request_body?: string;
  response_status: number;
  response_headers?: Record<string, string>;
  response_body?: string;
}

export type DocsExportFormat = "markdown" | "html" | "openapi";
