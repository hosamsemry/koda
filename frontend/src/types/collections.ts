import type { AuthConfig, AuthType, BodyType, HttpMethod } from "./execution";
import type { AssertionRule, VariableExtractorRule } from "./testing";

export interface SavedKeyValue {
  key: string;
  value: string;
  enabled: boolean;
  field_type?: "text" | "file";
}

export interface SavedRequestSummary {
  id: string;
  collection: string;
  folder: string | null;
  name: string;
  description: string;
  method: HttpMethod;
  url: string;
  position: number;
  updated_at: string;
}

export interface SavedApiRequest extends SavedRequestSummary {
  query_params: SavedKeyValue[];
  headers: SavedKeyValue[];
  body_type: BodyType;
  body_raw: string;
  body_form: SavedKeyValue[];
  body_raw_content_type: string;
  auth_type: AuthType;
  auth_config: AuthConfig;
  timeout_ms: number | null;
  follow_redirects: boolean;
  verify_ssl: boolean;
  assertions?: AssertionRule[];
  extractors?: VariableExtractorRule[];
  created_at: string;
}

export interface FolderTreeNode {
  id: string;
  collection: string;
  parent: string | null;
  name: string;
  description: string;
  position: number;
  subfolders: FolderTreeNode[];
  requests: SavedRequestSummary[];
}

export interface CollectionTreeNode {
  id: string;
  workspace: string;
  name: string;
  description: string;
  default_auth_type: AuthType;
  default_auth_config: AuthConfig;
  position: number;
  folders: FolderTreeNode[];
  requests: SavedRequestSummary[];
  created_at: string;
  updated_at: string;
}

export type VariableScope = "global" | "collection" | "environment";

export interface ScopedVariable {
  id?: string;
  workspace?: string;
  scope?: VariableScope;
  collection?: string | null;
  environment?: string | null;
  key: string;
  value: string;
  has_value?: boolean;
  is_secret: boolean;
  enabled: boolean;
}

export interface Environment {
  id: string;
  workspace: string;
  name: string;
  description: string;
  is_active: boolean;
  variables: ScopedVariable[];
  created_at: string;
  updated_at: string;
}
