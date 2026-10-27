#!/usr/bin/env python3
"""Download only ExcelDB.db and export only the ExcelDB tables needed by the story pipeline."""

from __future__ import annotations

import argparse
import json
import os
import shutil
from pathlib import Path
from typing import cast

from ba_downloader.application.use_cases.schema_preparation import (
    SchemaPreparationService,
)
from ba_downloader.bootstrap.container import ExecutionScope
from ba_downloader.domain.models.asset import AssetCollection, AssetType
from ba_downloader.domain.models.database import DatabaseSourceIdentity
from ba_downloader.domain.models.execution import ExecutionContext
from ba_downloader.domain.models.region import Platform, Region
from ba_downloader.domain.models.schema import PreparedSchemaSnapshot, SchemaPurpose
from ba_downloader.domain.models.workspace import WorkspaceLayout
from ba_downloader.infrastructure.extraction.table.extractor import TableExtractor
from ba_downloader.infrastructure.logging.console_logger import ConsoleLogger
from ba_downloader.infrastructure.logging.runtime import configure_logging
from ba_downloader.infrastructure.progress import RichProgressReporterFactory
from ba_downloader.infrastructure.schema.workflow import SchemaWorkflow
from ba_downloader.infrastructure.storage import TableDatabase


DEFAULT_TABLES = (
    "ScenarioScriptDBSchema",
    "ScenarioModeDBSchema",
    "EventContentScenarioDBSchema",
    "EventContentSeasonDBSchema",
    "LocalizeDBSchema",
    "LocalizeEtcDBSchema",
    "ScenarioCharacterNameDBSchema",
    "ScenarioBGNameDBSchema",
    "BGMDBSchema",
    "ScenarioTransitionDBSchema",
    "ScenarioBGEffectDBSchema",
    "ScenarioCharacterEmotionDBSchema",
)


def is_running_in_container() -> bool:
    if os.environ.get("BA_IN_CONTAINER") == "1":
        return True
    if Path("/.dockerenv").is_file() or Path("/run/.containerenv").is_file():
        return True
    try:
        cgroup = Path("/proc/1/cgroup").read_text(encoding="utf8", errors="ignore")
        return any(
            token in cgroup
            for token in ("docker", "containerd", "kubepods", "libpod")
        )
    except OSError:
        return False


def require_container_environment() -> None:
    if not is_running_in_container():
        raise RuntimeError(
            "extract-story-tables.py is only allowed to run inside a container environment."
        )


class FocusedSchemaWorkflow(SchemaWorkflow):
    def __init__(
        self,
        *args: object,
        target_types: tuple[str, ...],
        **kwargs: object,
    ) -> None:
        super().__init__(*args, **kwargs)  # type: ignore[arg-type]
        self.CHARACTER_INDEX_TARGET_TYPES = target_types


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Reuse Blue-Archive-Asset-Downloader v3 internals in a container to "
            "download only ExcelDB.db and export only the ExcelDB tables required "
            "by the story workflow."
        )
    )
    parser.add_argument("--region", choices=("gl", "jp"), default="jp")
    parser.add_argument("--platform", choices=("android", "windows", "ios"), default="android")
    parser.add_argument("--workspace", default="")
    parser.add_argument("--raw-dir", required=True)
    parser.add_argument("--extract-dir", required=True)
    parser.add_argument("--temp-dir", required=True)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--proxy", default="")
    parser.add_argument("--max-retries", type=int, default=5)
    parser.add_argument("--sqlcipher-key", default="")
    parser.add_argument("--skip-download", action="store_true")
    parser.add_argument(
        "--table",
        action="append",
        dest="tables",
        help="database table to export; repeat to override the default table set",
    )
    return parser.parse_args()


def build_execution_context(args: argparse.Namespace) -> ExecutionContext:
    region = cast(Region, args.region)
    platform = cast(Platform, args.platform)
    raw_dir = Path(args.raw_dir).resolve()
    workspace_root = (
        Path(args.workspace).resolve()
        if args.workspace
        else raw_dir.parent
    )
    workspace = WorkspaceLayout.create(workspace_root, region, platform)
    return ExecutionContext(
        region=region,
        platform=platform,
        workspace=workspace,
        proxy_url=args.proxy,
        max_retries=args.max_retries,
        sqlcipher_key=args.sqlcipher_key,
    )


def sync_file_atomic(source_path: Path, destination_path: Path) -> None:
    if source_path.resolve() == destination_path.resolve():
        return
    if (
        destination_path.is_file()
        and destination_path.stat().st_size == source_path.stat().st_size
        and destination_path.stat().st_mtime_ns >= source_path.stat().st_mtime_ns
    ):
        return
    destination_path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = destination_path.with_name(f".{destination_path.name}.tmp")
    try:
        shutil.copy2(source_path, temp_path)
        os.replace(temp_path, destination_path)
    finally:
        temp_path.unlink(missing_ok=True)


def find_cached_resource_version(context: ExecutionContext) -> str:
    runtime_root = context.workspace.runtime_state
    if not runtime_root.is_dir():
        return ""
    candidates = sorted(
        (
            entry
            for entry in runtime_root.iterdir()
            if entry.is_dir()
            and (
                (entry / "Runtime" / "manifest.json").is_file()
                or (entry / "Package" / "Extracted").is_dir()
            )
        ),
        key=lambda entry: entry.stat().st_mtime_ns,
        reverse=True,
    )
    return candidates[0].name if candidates else ""


def resolve_excel_db_and_context(
    scope: ExecutionScope,
    context: ExecutionContext,
    args: argparse.Namespace,
) -> tuple[ExecutionContext, Path, DatabaseSourceIdentity | None]:
    legacy_raw_db = Path(args.raw_dir).resolve() / "Table" / "ExcelDB.db"
    v3_raw_db = context.workspace.raw_tables / "ExcelDB.db"

    if not args.skip_download:
        provider = scope.provider()
        catalog_loader = getattr(
            provider,
            "load_character_index_catalog",
            provider.load_catalog,
        )
        catalog = catalog_loader(context)
        active_context = catalog.context
        scope.workflow_profile().catalog_metadata.on_catalog_loaded(
            active_context,
            catalog.resources,
        )
        excel_candidates = [
            resource
            for resource in catalog.resources
            if resource.asset_type is AssetType.table
            and (
                Path(resource.path).name.casefold() == "exceldb.db"
                or any(
                    Path(include).name.casefold() == "exceldb.db"
                    for include in resource.metadata.get("includes", [])
                    if isinstance(include, str)
                )
            )
        ]
        if len(excel_candidates) != 1:
            raise RuntimeError(
                f"Expected one ExcelDB.db resource in {args.region.upper()} catalog, "
                f"found {len(excel_candidates)}"
            )
        excel_resource = excel_candidates[0]
        database_source_identity = DatabaseSourceIdentity(
            region=active_context.region,
            platform=active_context.platform,
            release=active_context.resource_version or "",
            size=excel_resource.size,
            checksum=f"{excel_resource.checksum.algorithm}:{excel_resource.checksum.value}",
        )
        scope.downloader().verify_and_download(
            AssetCollection((excel_resource,)),
            active_context,
            concurrency=max(1, args.threads),
        )
        resolved_db = active_context.workspace.raw_tables / "ExcelDB.db"
        if not resolved_db.is_file():
            raise FileNotFoundError(
                f"Focused download did not produce {resolved_db}"
            )
        sync_file_atomic(resolved_db, legacy_raw_db)
        return active_context, resolved_db, database_source_identity

    if not v3_raw_db.is_file() and legacy_raw_db.is_file():
        sync_file_atomic(legacy_raw_db, v3_raw_db)
    if not v3_raw_db.is_file():
        raise FileNotFoundError(
            f"{v3_raw_db} (and {legacy_raw_db}) is missing; run without --skip-download first"
        )
    sync_file_atomic(v3_raw_db, legacy_raw_db)

    cached_version = find_cached_resource_version(context)
    if cached_version:
        return context.resolve_resource_version(cached_version), v3_raw_db, None

    provider = scope.provider()
    catalog_loader = getattr(
        provider,
        "load_character_index_catalog",
        provider.load_catalog,
    )
    catalog = catalog_loader(context)
    return catalog.context, v3_raw_db, None


def prepare_focused_schemas(
    scope: ExecutionScope,
    context: ExecutionContext,
    tables: tuple[str, ...],
) -> PreparedSchemaSnapshot:
    schema_tables = (*DEFAULT_TABLES, *tables)
    target_types = tuple(
        sorted({table_name.replace("DBSchema", "Excel") for table_name in schema_tables})
    )
    definition = scope.definition()
    preparer = definition.runtime.asset_preparer(
        scope.http_client(),
        scope.logger,
        None,
        scope.cancellation,
    )
    workflow = FocusedSchemaWorkflow(
        scope.http_client(),
        scope.logger,
        dumper_backend_factory=definition.runtime.dump_backend,
        cancellation=scope.cancellation,
        target_types=target_types,
    )
    service = SchemaPreparationService(
        workflow,
        preparer,
        cancellation=scope.cancellation,
    )
    print(
        f"Preparing focused {context.region.upper()} FlatBuffer schemas "
        f"for {len(target_types)} table types...",
        flush=True,
    )
    snapshot = service.prepare(context, SchemaPurpose.CHARACTER_INDEX)
    if snapshot is None or not (snapshot.flatbuffer_path / "_registry.py").is_file():
        raise RuntimeError(
            "Focused schema preparation did not produce a valid FlatBuffer registry."
        )
    return snapshot


def write_table_atomic(
    output_dir: Path,
    table_name: str,
    table: object,
) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"{table_name}.json"
    temporary_path = output_path.with_suffix(".json.tmp")
    try:
        with temporary_path.open("w", encoding="utf8") as file_handle:
            json.dump(
                TableDatabase.convert_to_list_dict(table),  # type: ignore[arg-type]
                file_handle,
                indent=4,
                ensure_ascii=False,
            )
            file_handle.write("\n")
        os.replace(temporary_path, output_path)
    finally:
        temporary_path.unlink(missing_ok=True)
    return output_path


def main() -> int:
    require_container_environment()
    args = parse_args()
    configure_logging()
    logger = ConsoleLogger()
    tables = tuple(dict.fromkeys(args.tables or DEFAULT_TABLES))
    context = build_execution_context(args)

    with ExecutionScope(
        context,
        logger=logger,
        progress_factory=RichProgressReporterFactory(),
    ) as scope:
        active_context, database_path, database_source_identity = (
            resolve_excel_db_and_context(scope, context, args)
        )
        schema_snapshot = prepare_focused_schemas(scope, active_context, tables)
        table_profile = scope.definition().tables.extraction_profile(
            active_context,
            database_source_identity,
        )
        extractor = TableExtractor(
            str(active_context.workspace.raw_tables),
            str(Path(args.extract_dir).resolve() / "Table"),
            str(schema_snapshot.flatbuffer_path),
            logger=logger,
            context=active_context,
            table_profile=table_profile,
            schema_cache_identity=schema_snapshot.fingerprint,
        )

        output_dir = Path(args.extract_dir).resolve() / "Table" / "ExcelDB"
        print(f"Reading {database_path}", flush=True)
        print(
            f"Exporting {len(tables)} story tables to {output_dir}",
            flush=True,
        )
        for index, table_name in enumerate(tables, start=1):
            db_tables = extractor.process_db_file(
                str(database_path),
                table_name=table_name,
            )
            if len(db_tables) != 1:
                raise RuntimeError(
                    f"Expected one table for {table_name}, got {len(db_tables)}"
                )
            output_path = write_table_atomic(output_dir, table_name, db_tables[0])
            print(
                f"[{index}/{len(tables)}] {table_name}: "
                f"{len(db_tables[0].data)} rows, {output_path.stat().st_size} bytes",
                flush=True,
            )

    print("Focused story table extraction complete.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
