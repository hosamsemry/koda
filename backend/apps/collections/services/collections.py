"""Business logic for Collections, nested Folders, saved ApiRequests, and reordering."""

from __future__ import annotations

from typing import Any

from django.db import transaction
from django.db.models import F, Max
from rest_framework import status

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.services.auth_crypto import (
    mask_auth_config,
    merge_auth_config,
    rebound_allowed_hosts,
)
from apps.core.exceptions import DomainError
from apps.execution.services.secret_hosts import literal_host_key
from apps.workspaces.models import Workspace

MAX_FOLDER_DEPTH = 20


def _folder_depth(folder: Folder | None) -> int:
    depth = 0
    cursor = folder
    seen: set[str] = set()
    while cursor is not None:
        fid = str(cursor.id)
        if fid in seen:
            break
        seen.add(fid)
        depth += 1
        cursor = cursor.parent
    return depth


def _subtree_height(folder: Folder) -> int:
    """Height of the subtree rooted at `folder` (1 when it has no children)."""
    children_by_parent: dict[str, list[str]] = {}
    for fid, pid in Folder.objects.filter(collection_id=folder.collection_id).values_list(
        "id", "parent_id"
    ):
        if pid is not None:
            children_by_parent.setdefault(str(pid), []).append(str(fid))

    def _walk(node_id: str, visited: set[str]) -> int:
        if node_id in visited:
            return 0
        visited.add(node_id)
        kids = children_by_parent.get(node_id, [])
        if not kids:
            return 1
        return 1 + max(_walk(kid, visited) for kid in kids)

    return _walk(str(folder.id), set())


class CollectionService:
    """Encapsulates collection hierarchy invariants and CRUD operations."""

    @staticmethod
    def get_workspace_tree(workspace_id: str) -> list[dict[str, Any]]:
        """Build the full Collection -> nested Folder -> ApiRequest tree in 3 flat queries."""
        collections = list(
            Collection.objects.filter(workspace_id=workspace_id).order_by("position", "created_at")
        )
        if not collections:
            return []

        col_ids = [c.id for c in collections]
        folders = list(
            Folder.objects.filter(collection_id__in=col_ids).order_by("position", "created_at")
        )
        requests = list(
            ApiRequest.objects.filter(collection_id__in=col_ids).order_by("position", "created_at")
        )

        folders_by_col: dict[str, list[Folder]] = {str(cid): [] for cid in col_ids}
        for folder in folders:
            folders_by_col[str(folder.collection_id)].append(folder)

        requests_by_folder: dict[str, list[dict[str, Any]]] = {}
        root_requests_by_col: dict[str, list[dict[str, Any]]] = {str(cid): [] for cid in col_ids}
        for req in requests:
            summary = {
                "id": str(req.id),
                "collection": str(req.collection_id),
                "folder": str(req.folder_id) if req.folder_id else None,
                "name": req.name,
                "description": req.description,
                "method": req.method,
                "url": req.url,
                "position": req.position,
                "updated_at": req.updated_at.isoformat(),
            }
            if req.folder_id:
                requests_by_folder.setdefault(str(req.folder_id), []).append(summary)
            else:
                root_requests_by_col[str(req.collection_id)].append(summary)

        def build_folder_nodes(col_folders: list[Folder]) -> list[dict[str, Any]]:
            folders_by_id = {str(f.id): f for f in col_folders}
            children_by_parent: dict[str | None, list[Folder]] = {}
            for f in col_folders:
                pid = str(f.parent_id) if f.parent_id else None
                if pid not in folders_by_id or pid == str(f.id):
                    pid = None
                children_by_parent.setdefault(pid, []).append(f)

            visited: set[str] = set()

            def _build_node(f: Folder, depth: int) -> dict[str, Any]:
                fid = str(f.id)
                visited.add(fid)
                subfolders: list[dict[str, Any]] = []
                if depth < MAX_FOLDER_DEPTH:
                    for child in children_by_parent.get(fid, []):
                        cid = str(child.id)
                        if cid not in visited:
                            subfolders.append(_build_node(child, depth + 1))
                return {
                    "id": fid,
                    "collection": str(f.collection_id),
                    "parent": str(f.parent_id) if f.parent_id else None,
                    "name": f.name,
                    "description": f.description,
                    "position": f.position,
                    "subfolders": subfolders,
                    "requests": requests_by_folder.get(fid, []),
                }

            roots = [
                _build_node(f, 1)
                for f in children_by_parent.get(None, [])
                if str(f.id) not in visited
            ]
            # Surface any folders trapped in an isolated cycle without introducing circular refs
            for f in col_folders:
                if str(f.id) not in visited:
                    roots.append(_build_node(f, 1))
            return roots

        tree: list[dict[str, Any]] = []
        for col in collections:
            cid = str(col.id)
            tree.append(
                {
                    "id": cid,
                    "workspace": str(col.workspace_id),
                    "name": col.name,
                    "description": col.description,
                    "default_auth_type": col.default_auth_type,
                    "default_auth_config": mask_auth_config(col.default_auth_config_encrypted),
                    "position": col.position,
                    "folders": build_folder_nodes(folders_by_col[cid]),
                    "requests": root_requests_by_col[cid],
                    "created_at": col.created_at.isoformat(),
                    "updated_at": col.updated_at.isoformat(),
                }
            )
        return tree

    @staticmethod
    @transaction.atomic
    def create_collection(workspace: Workspace, validated_data: dict[str, Any]) -> Collection:
        max_pos = Collection.objects.filter(workspace=workspace).aggregate(m=Max("position"))["m"]
        next_pos = 0 if max_pos is None else max_pos + 1
        auth_config = validated_data.pop("default_auth_config", None)
        encrypted_auth = merge_auth_config(auth_config).encrypted
        return Collection.objects.create(
            workspace=workspace,
            name=validated_data["name"].strip(),
            description=validated_data.get("description", ""),
            default_auth_type=validated_data.get("default_auth_type", "none"),
            default_auth_config_encrypted=encrypted_auth,
            position=validated_data.get("position", next_pos),
        )

    @staticmethod
    @transaction.atomic
    def update_collection(collection: Collection, validated_data: dict[str, Any]) -> Collection:
        if "name" in validated_data:
            collection.name = validated_data["name"].strip()
        if "description" in validated_data:
            collection.description = validated_data["description"]
        if "default_auth_type" in validated_data:
            collection.default_auth_type = validated_data["default_auth_type"]
        if "default_auth_config" in validated_data:
            merge = merge_auth_config(
                validated_data["default_auth_config"],
                collection.default_auth_config_encrypted,
            )
            collection.default_auth_config_encrypted = merge.encrypted
            collection.default_auth_allowed_hosts = rebound_allowed_hosts(
                merge, collection.default_auth_allowed_hosts
            )
        if "position" in validated_data:
            collection.position = validated_data["position"]
        collection.save()
        return collection

    @staticmethod
    @transaction.atomic
    def create_folder(validated_data: dict[str, Any]) -> Folder:
        collection: Collection = validated_data["collection"]
        Collection.objects.select_for_update().filter(pk=collection.pk).first()
        parent: Folder | None = validated_data.get("parent")
        if parent is not None:
            parent = Folder.objects.filter(pk=parent.pk).first()
            if parent is None:
                raise DomainError(
                    "Parent folder not found.",
                    code="invalid_folder_parent",
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
        if parent is not None and parent.collection_id != collection.id:
            raise DomainError(
                "Parent folder must belong to the same collection.",
                code="invalid_folder_parent",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if parent is not None and _folder_depth(parent) + 1 > MAX_FOLDER_DEPTH:
            raise DomainError(
                f"Folder nesting cannot exceed maximum depth of {MAX_FOLDER_DEPTH}.",
                code="max_folder_depth_exceeded",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        max_pos = Folder.objects.filter(collection=collection, parent=parent).aggregate(
            m=Max("position")
        )["m"]
        next_pos = 0 if max_pos is None else max_pos + 1
        return Folder.objects.create(
            collection=collection,
            parent=parent,
            name=validated_data["name"].strip(),
            description=validated_data.get("description", ""),
            position=validated_data.get("position", next_pos),
        )

    @staticmethod
    @transaction.atomic
    def update_folder(folder: Folder, validated_data: dict[str, Any]) -> Folder:
        Collection.objects.select_for_update().filter(pk=folder.collection_id).first()
        try:
            folder.refresh_from_db()
        except Folder.DoesNotExist as exc:
            raise DomainError(
                "Folder not found.",
                code="not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc

        if "parent" in validated_data:
            new_parent: Folder | None = validated_data["parent"]
            if new_parent is not None:
                try:
                    new_parent.refresh_from_db()
                except Folder.DoesNotExist as exc:
                    raise DomainError(
                        "Parent folder not found.",
                        code="invalid_folder_parent",
                    ) from exc
                if new_parent.collection_id != folder.collection_id:
                    raise DomainError(
                        "Parent folder must belong to the same collection.",
                        code="invalid_folder_parent",
                    )
                # Guard against moving a folder into itself or one of its descendants
                cursor: Folder | None = new_parent
                seen: set[str] = set()
                while cursor is not None:
                    cid = str(cursor.id)
                    if cursor.id == folder.id:
                        raise DomainError(
                            "Cannot move a folder inside itself or its descendant.",
                            code="circular_folder_parent",
                        )
                    if cid in seen:
                        raise DomainError(
                            "Circular folder nesting detected.",
                            code="circular_folder_parent",
                        )
                    seen.add(cid)
                    cursor = cursor.parent
                if _folder_depth(new_parent) + _subtree_height(folder) > MAX_FOLDER_DEPTH:
                    raise DomainError(
                        f"Folder nesting cannot exceed maximum depth of {MAX_FOLDER_DEPTH}.",
                        code="max_folder_depth_exceeded",
                    )
            folder.parent = new_parent

        if "name" in validated_data:
            folder.name = validated_data["name"].strip()
        if "description" in validated_data:
            folder.description = validated_data["description"]
        if "position" in validated_data:
            folder.position = validated_data["position"]
        folder.save()
        return folder

    @staticmethod
    @transaction.atomic
    def create_request(validated_data: dict[str, Any]) -> ApiRequest:
        collection: Collection = validated_data["collection"]
        folder: Folder | None = validated_data.get("folder")
        if folder is not None and folder.collection_id != collection.id:
            raise DomainError(
                "Folder must belong to the target collection.",
                code="invalid_request_folder",
            )

        max_pos = ApiRequest.objects.filter(collection=collection, folder=folder).aggregate(
            m=Max("position")
        )["m"]
        next_pos = 0 if max_pos is None else max_pos + 1
        auth_config = validated_data.pop("auth_config", None)
        merge = merge_auth_config(auth_config)
        encrypted_auth = merge.encrypted
        allowed_hosts = rebound_allowed_hosts(
            merge, [], literal_host_key(validated_data.get("url", ""))
        )

        return ApiRequest.objects.create(
            collection=collection,
            folder=folder,
            name=validated_data["name"].strip(),
            description=validated_data.get("description", ""),
            method=validated_data.get("method", "GET"),
            url=validated_data.get("url", ""),
            query_params=validated_data.get("query_params", []),
            headers=validated_data.get("headers", []),
            body_type=validated_data.get("body_type", "none"),
            body_raw=validated_data.get("body_raw", ""),
            body_form=validated_data.get("body_form", []),
            body_raw_content_type=validated_data.get("body_raw_content_type", "text/plain"),
            auth_type=validated_data.get("auth_type", "none"),
            auth_config_encrypted=encrypted_auth,
            auth_allowed_hosts=allowed_hosts,
            timeout_ms=validated_data.get("timeout_ms"),
            follow_redirects=validated_data.get("follow_redirects", True),
            verify_ssl=validated_data.get("verify_ssl", True),
            position=validated_data.get("position", next_pos),
        )

    @staticmethod
    @transaction.atomic
    def update_request(req_obj: ApiRequest, validated_data: dict[str, Any]) -> ApiRequest:
        target_collection = validated_data.get("collection", req_obj.collection)
        if target_collection.workspace_id != req_obj.collection.workspace_id:
            raise DomainError(
                "Cannot move a request to a collection in another workspace.",
                code="cross_workspace_access",
            )
        if "folder" in validated_data:
            new_folder: Folder | None = validated_data["folder"]
            if new_folder is not None and new_folder.collection_id != target_collection.id:
                raise DomainError(
                    "Folder must belong to the request's collection.",
                    code="invalid_request_folder",
                )
            req_obj.folder = new_folder
        elif "collection" in validated_data and req_obj.folder is not None:
            if req_obj.folder.collection_id != target_collection.id:
                req_obj.folder = None

        req_obj.collection = target_collection

        simple_fields = (
            "description",
            "method",
            "url",
            "query_params",
            "headers",
            "body_type",
            "body_raw",
            "body_form",
            "body_raw_content_type",
            "auth_type",
            "timeout_ms",
            "follow_redirects",
            "verify_ssl",
            "position",
        )
        if "name" in validated_data:
            req_obj.name = validated_data["name"].strip()
        for field_name in simple_fields:
            if field_name in validated_data:
                setattr(req_obj, field_name, validated_data[field_name])

        if "auth_config" in validated_data:
            merge = merge_auth_config(
                validated_data["auth_config"],
                req_obj.auth_config_encrypted,
            )
            req_obj.auth_config_encrypted = merge.encrypted
            req_obj.auth_allowed_hosts = rebound_allowed_hosts(
                merge, req_obj.auth_allowed_hosts, literal_host_key(req_obj.url)
            )

        req_obj.save()
        return req_obj

    @staticmethod
    @transaction.atomic
    def duplicate_request(req_obj: ApiRequest) -> ApiRequest:
        from apps.testing.models import Assertion, VariableExtractor

        ApiRequest.objects.filter(
            collection=req_obj.collection,
            folder=req_obj.folder,
            position__gt=req_obj.position,
        ).update(position=F("position") + 1)

        cloned = ApiRequest.objects.create(
            collection=req_obj.collection,
            folder=req_obj.folder,
            name=f"{req_obj.name} (copy)"[:200],
            description=req_obj.description,
            method=req_obj.method,
            url=req_obj.url,
            query_params=list(req_obj.query_params or []),
            headers=list(req_obj.headers or []),
            body_type=req_obj.body_type,
            body_raw=req_obj.body_raw,
            body_form=list(req_obj.body_form or []),
            body_raw_content_type=req_obj.body_raw_content_type,
            auth_type=req_obj.auth_type,
            auth_config_encrypted=req_obj.auth_config_encrypted,
            auth_allowed_hosts=list(req_obj.auth_allowed_hosts or []),
            timeout_ms=req_obj.timeout_ms,
            follow_redirects=req_obj.follow_redirects,
            verify_ssl=req_obj.verify_ssl,
            position=req_obj.position + 1,
        )

        assertions = [
            Assertion(
                request=cloned,
                target=a.target,
                property=a.property,
                operator=a.operator,
                expected_value=a.expected_value,
                enabled=a.enabled,
                position=a.position,
            )
            for a in req_obj.assertions.all()
        ]
        if assertions:
            Assertion.objects.bulk_create(assertions)

        extractors = [
            VariableExtractor(
                request=cloned,
                source=e.source,
                expression=e.expression,
                target_variable=e.target_variable,
                is_secret=e.is_secret,
                enabled=e.enabled,
            )
            for e in req_obj.extractors.all()
        ]
        if extractors:
            VariableExtractor.objects.bulk_create(extractors)

        return cloned

    @staticmethod
    @transaction.atomic
    def reorder_collection_items(
        *,
        collection: Collection,
        folders: list[dict[str, Any]],
        requests: list[dict[str, Any]],
    ) -> None:
        """Atomically reorder or move folders and requests within a collection."""
        Collection.objects.select_for_update().filter(pk=collection.pk).first()
        valid_folders = {str(f.id): f for f in Folder.objects.filter(collection=collection)}
        valid_requests = {str(r.id): r for r in ApiRequest.objects.filter(collection=collection)}

        for entry in folders:
            fid = str(entry["id"])
            if fid not in valid_folders:
                raise DomainError(f"Folder '{fid}' not found in collection.", code="not_found")
            folder = valid_folders[fid]
            parent_id = str(entry["parent_id"]) if entry.get("parent_id") else None
            if parent_id is not None:
                if parent_id not in valid_folders:
                    raise DomainError(
                        f"Parent folder '{parent_id}' not found in collection.",
                        code="invalid_folder_parent",
                    )
                if parent_id == fid:
                    raise DomainError(
                        "Cannot move a folder inside itself.",
                        code="circular_folder_parent",
                    )
                folder.parent_id = parent_id
            elif "parent_id" in entry:
                folder.parent_id = None
            folder.position = int(entry["position"])
            folder.save(update_fields=["parent", "position", "updated_at"])

        # Verify no cycles or excessive nesting depth were introduced across batch parent updates
        for folder in Folder.objects.filter(collection=collection).only("id", "parent_id"):
            seen: set[str] = {str(folder.id)}
            curr_parent = folder.parent_id
            while curr_parent is not None:
                pid = str(curr_parent)
                if pid in seen:
                    raise DomainError(
                        "Circular folder nesting detected.",
                        code="circular_folder_parent",
                    )
                seen.add(pid)
                if len(seen) > MAX_FOLDER_DEPTH:
                    raise DomainError(
                        f"Folder nesting cannot exceed maximum depth of {MAX_FOLDER_DEPTH}.",
                        code="max_folder_depth_exceeded",
                    )
                parent_obj = valid_folders.get(pid)
                curr_parent = parent_obj.parent_id if parent_obj else None

        for entry in requests:
            rid = str(entry["id"])
            if rid not in valid_requests:
                raise DomainError(f"Request '{rid}' not found in collection.", code="not_found")
            req_obj = valid_requests[rid]
            folder_id = str(entry["folder_id"]) if entry.get("folder_id") else None
            if folder_id is not None:
                if folder_id not in valid_folders:
                    raise DomainError(
                        f"Folder '{folder_id}' not found in collection.",
                        code="invalid_request_folder",
                    )
                req_obj.folder_id = folder_id
            elif "folder_id" in entry:
                req_obj.folder_id = None
            req_obj.position = int(entry["position"])
            req_obj.save(update_fields=["folder", "position", "updated_at"])
