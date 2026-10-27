#!/usr/bin/env python3
from __future__ import annotations

import argparse
import io
import json
import os
import shutil
import sys
import time
import zipfile
from pathlib import Path
from typing import cast

from ba_downloader.bootstrap.container import ExecutionScope
from ba_downloader.domain.models.asset import (
    AssetCollection,
    AssetRecord,
    AssetType,
)
from ba_downloader.domain.models.execution import ExecutionContext
from ba_downloader.domain.models.region import Platform, Region
from ba_downloader.domain.models.workspace import WorkspaceLayout
from ba_downloader.infrastructure.logging.console_logger import ConsoleLogger
from ba_downloader.infrastructure.logging.runtime import configure_logging
from ba_downloader.infrastructure.progress import NullProgressReporterFactory
from ba_downloader.infrastructure.schema.crypto import zip_password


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
            "Refusing to run outside a container environment. "
            "Story asset extraction must run inside the Docker container."
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Selectively download and extract missing story assets inside a container.",
    )
    parser.add_argument(
        "--workspace",
        default="/data",
        help="Workspace directory mounted into the container (default: /data).",
    )
    parser.add_argument(
        "--region",
        choices=("jp", "gl", "cn"),
        default="jp",
        help="Game region (default: jp).",
    )
    parser.add_argument(
        "--platform",
        choices=("android", "ios", "windows"),
        default="android",
        help="Asset platform (default: android).",
    )
    parser.add_argument(
        "--proxy",
        default="",
        help="Optional HTTP proxy URL.",
    )
    parser.add_argument(
        "--asset",
        action="append",
        default=[],
        help="Relative story asset path (e.g. UIs/03_Scenario/01_Background/BG_xxx.jpg or spine/CH0344_spr/CH0344_spr.skel).",
    )
    parser.add_argument(
        "--output-dir",
        default="",
        help="Output root for extracted story assets (default: <workspace>/extracted/StoryAssets).",
    )
    parser.add_argument(
        "--cache-ttl",
        type=int,
        default=21600,
        help="Catalog cache TTL in seconds (default: 21600).",
    )
    return parser.parse_args()


def load_or_fetch_catalog(
    scope: ExecutionScope,
    context: ExecutionContext,
    cache_path: Path,
    cache_ttl: int,
) -> tuple[ExecutionContext, AssetCollection]:
    now = time.time()
    if cache_path.is_file() and (now - cache_path.stat().st_mtime) < cache_ttl:
        try:
            payload = json.loads(cache_path.read_text(encoding="utf8"))
            version = str(payload.get("resource_version", ""))
            items = payload.get("items", [])
            if version and isinstance(items, list) and items:
                resolved = context.resolve_resource_version(version)
                collection = AssetCollection()
                for item in items:
                    collection.add(
                        url=item["url"],
                        path=item["path"],
                        size=int(item["size"]),
                        checksum=str(item["checksum"]),
                        algorithm=item["checksum_type"],
                        asset_type=AssetType(item["asset_type"]),
                        metadata=item.get("metadata") or {},
                        member_paths=tuple(item.get("member_paths") or ()),
                    )
                return resolved, collection
        except Exception:
            pass

    catalog = scope.provider().load_catalog(context)
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    serialized_items = [
        {
            "url": r.url,
            "path": r.path,
            "size": r.size,
            "checksum": r.checksum.value,
            "checksum_type": r.checksum.algorithm,
            "asset_type": r.asset_type.value,
            "metadata": dict(r.metadata) if r.metadata else {},
            "member_paths": list(r.member_paths),
        }
        for r in catalog.resources
    ]
    tmp_path = cache_path.with_suffix(".tmp")
    tmp_path.write_text(
        json.dumps(
            {
                "resource_version": catalog.context.resource_version,
                "saved_at": int(now),
                "items": serialized_items,
            }
        ),
        encoding="utf8",
    )
    tmp_path.replace(cache_path)
    return catalog.context, catalog.resources


def _extract_text_asset_bytes(data_obj: object) -> bytes:
    raw = getattr(data_obj, "m_Script", None)
    if isinstance(raw, (bytes, bytearray, memoryview)):
        return bytes(raw)
    if isinstance(raw, str):
        return raw.encode("utf-8", "surrogateescape")
    script = getattr(data_obj, "script", None)
    if isinstance(script, (bytes, bytearray, memoryview)):
        return bytes(script)
    raise ValueError("Cannot extract bytes from UnityPy TextAsset")


def extract_spine_from_bundles(
    rel_path: str,
    resources: AssetCollection,
    scope: ExecutionScope,
    context: ExecutionContext,
    output_dir: Path,
) -> list[str]:
    import UnityPy

    parts = [p for p in rel_path.strip("/").split("/") if p]
    if len(parts) < 2 or parts[0].lower() != "spine":
        return []
    spine_dir = parts[1]
    spine_key = spine_dir.casefold()

    matching_packs: list[tuple[AssetRecord, list[str]]] = []
    for r in resources:
        if r.asset_type is not AssetType.bundle:
            continue
        members = [
            m
            for m in r.member_paths
            if f"-{spine_key}-" in m.casefold()
            and (
                "textassets" in m.casefold()
                or "textures" in m.casefold()
                or "assets-" in m.casefold()
            )
        ]
        if members:
            matching_packs.append((r, members))

    if not matching_packs:
        return []

    # Prefer smaller/newer UpdatePatch over FullPatch if both contain the same spine
    matching_packs.sort(
        key=lambda item: (
            0 if "updatepatch" in item[0].path.casefold() else 1,
            item[0].size,
        )
    )
    pack_record, target_members = matching_packs[0]
    scope.downloader().verify_and_download(
        AssetCollection([pack_record]),
        context,
        concurrency=4,
    )
    zip_path = context.workspace.raw_resource_path("bundle", pack_record.path)
    pwd = zip_password(zip_path.name)

    dest_folder = output_dir / "spine" / spine_dir
    dest_folder.mkdir(parents=True, exist_ok=True)
    extracted_rel_paths: list[str] = []

    with zipfile.ZipFile(zip_path) as zf:
        for member in target_members:
            if "textassets" not in member.casefold() and "textures" not in member.casefold():
                continue
            bundle_bytes = zf.read(member, pwd=pwd)
            env = UnityPy.load(bundle_bytes)
            for obj in env.objects:
                if obj.type.name == "TextAsset":
                    d = obj.read()
                    name = str(getattr(d, "m_Name", "")).strip()
                    if not name:
                        continue
                    raw_bytes = _extract_text_asset_bytes(d)
                    if name.casefold().endswith(".skel.bytes") or name.casefold().endswith(".skel"):
                        clean_name = name[:-6] if name.casefold().endswith(".bytes") else name
                        out_file = dest_folder / clean_name
                        out_file.write_bytes(raw_bytes)
                        extracted_rel_paths.append(str(out_file.relative_to(output_dir)))
                        expected_skel = dest_folder / f"{spine_dir}.skel"
                        if not expected_skel.exists():
                            shutil.copyfile(out_file, expected_skel)
                            extracted_rel_paths.append(str(expected_skel.relative_to(output_dir)))
                    elif name.casefold().endswith(".atlas.txt") or name.casefold().endswith(".atlas"):
                        clean_name = name[:-4] if name.casefold().endswith(".txt") else name
                        out_file = dest_folder / clean_name
                        out_file.write_bytes(raw_bytes)
                        extracted_rel_paths.append(str(out_file.relative_to(output_dir)))
                        expected_atlas = dest_folder / f"{spine_dir}.atlas"
                        if not expected_atlas.exists():
                            shutil.copyfile(out_file, expected_atlas)
                            extracted_rel_paths.append(str(expected_atlas.relative_to(output_dir)))
                elif obj.type.name == "Texture2D":
                    d = obj.read()
                    name = str(getattr(d, "m_Name", "")).strip()
                    if not name:
                        continue
                    out_file = dest_folder / f"{name}.png"
                    d.image.save(out_file)
                    extracted_rel_paths.append(str(out_file.relative_to(output_dir)))

    return sorted(set(extracted_rel_paths))


def find_media_resource(
    rel_path: str, resources: AssetCollection
) -> AssetRecord | None:
    clean_rel = rel_path.lstrip("/")
    # Shared backgrounds can live in the client's Prologue package.
    for package in ("GameData", "Prologue"):
        target = f"Media/{package}/{clean_rel}".casefold()
        for resource in resources:
            if resource.asset_type is AssetType.media and resource.path.casefold() == target:
                return resource
    return None


def extract_media_or_ui_asset(
    rel_path: str,
    resources: AssetCollection,
    scope: ExecutionScope,
    context: ExecutionContext,
    output_dir: Path,
) -> list[str]:
    clean_rel = rel_path.lstrip("/")
    matched_media = find_media_resource(clean_rel, resources)

    if matched_media is not None:
        scope.downloader().verify_and_download(
            AssetCollection([matched_media]),
            context,
            concurrency=4,
        )
        raw_file = context.workspace.raw_resource_path("media", matched_media.path)
        dest_file = output_dir / clean_rel
        dest_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(raw_file, dest_file)
        return [clean_rel]

    # Also check if a media zip archive contains the file stem
    stem = Path(clean_rel).stem.casefold()
    ext = Path(clean_rel).suffix.casefold()
    for r in resources:
        if r.asset_type is AssetType.media and r.path.casefold().endswith(".zip") and stem in r.path.casefold():
            scope.downloader().verify_and_download(
                AssetCollection([r]),
                context,
                concurrency=4,
            )
            raw_zip = context.workspace.raw_resource_path("media", r.path)
            pwd = zip_password(raw_zip.name.casefold())
            with zipfile.ZipFile(raw_zip) as zf:
                for member in zf.namelist():
                    if Path(member).name.casefold() == f"{stem}{ext}":
                        dest_file = output_dir / clean_rel
                        dest_file.parent.mkdir(parents=True, exist_ok=True)
                        dest_file.write_bytes(zf.read(member, pwd=pwd))
                        return [clean_rel]

    # Fallback: search Unity bundles for Texture2D / TextAsset matching the stem
    import UnityPy

    for r in resources:
        if r.asset_type is not AssetType.bundle:
            continue
        members = [m for m in r.member_paths if stem in m.casefold()]
        if not members:
            continue
        scope.downloader().verify_and_download(
            AssetCollection([r]),
            context,
            concurrency=4,
        )
        zip_path = context.workspace.raw_resource_path("bundle", r.path)
        pwd = zip_password(zip_path.name)
        with zipfile.ZipFile(zip_path) as zf:
            for member in members:
                env = UnityPy.load(zf.read(member, pwd=pwd))
                for obj in env.objects:
                    if obj.type.name in ("Texture2D", "Sprite") and ext in (".png", ".jpg", ".webp"):
                        d = obj.read()
                        name = str(getattr(d, "m_Name", "")).strip()
                        if name.casefold() == stem:
                            dest_file = output_dir / clean_rel
                            dest_file.parent.mkdir(parents=True, exist_ok=True)
                            img = d.image
                            if ext == ".jpg":
                                img = img.convert("RGB")
                            img.save(dest_file)
                            return [clean_rel]
    return []


def extract_sound_assets(
    requested: list[str],
    resources: AssetCollection,
    scope: ExecutionScope,
    context: ExecutionContext,
    output_dir: Path,
) -> list[str]:
    """Scenario sounds live in shared SFX bundles, not individually named packs."""
    import UnityPy

    # Legacy story/player names retained for compatibility with current client clips.
    aliases = {"sfx_emoticon_motion_surprise": "sfx_common_emotion_surprise"}
    pending = {
        aliases.get(Path(rel).stem.casefold(), Path(rel).stem.casefold()): rel for rel in requested
        if rel.casefold().startswith("audio/sound/") and rel.casefold().endswith(".wav")
    }
    extracted: list[str] = []
    for record in resources:
        if not pending:
            break
        if record.asset_type is not AssetType.bundle:
            continue
        members = [name for name in record.member_paths if "audio-sfx_" in name.casefold()]
        if not members:
            continue
        scope.downloader().verify_and_download(AssetCollection([record]), context, concurrency=4)
        zip_path = context.workspace.raw_resource_path("bundle", record.path)
        with zipfile.ZipFile(zip_path) as archive:
            for member in members:
                if not pending:
                    break
                env = UnityPy.load(archive.read(member, pwd=zip_password(zip_path.name)))
                for obj in env.objects:
                    if obj.type.name != "AudioClip":
                        continue
                    clip = obj.read()
                    stem = str(getattr(clip, "m_Name", "")).casefold()
                    if stem not in pending:
                        continue
                    samples = clip.samples
                    wav = samples.get(f"{clip.m_Name}.wav")
                    if wav is None and len(samples) == 1:
                        wav = next(iter(samples.values()))
                    if not wav or wav[:4] != b"RIFF" or wav[8:12] != b"WAVE":
                        raise RuntimeError(f"AudioClip {clip.m_Name} did not decode to WAV ({member})")
                    rel = pending.pop(stem)
                    dest = output_dir / rel
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(wav)
                    extracted.append(rel)
    return extracted


def main() -> int:
    require_container_environment()
    args = parse_args()
    configure_logging()
    logger = ConsoleLogger()

    workspace_root = Path(args.workspace).resolve()
    output_dir = (
        Path(args.output_dir).resolve()
        if args.output_dir
        else workspace_root / "extracted" / "StoryAssets"
    )
    output_dir.mkdir(parents=True, exist_ok=True)

    requested = [a.strip().lstrip("/") for a in args.asset if a.strip()]
    if not requested:
        print(json.dumps({"extracted": [], "missing": []}))
        return 0

    region = cast(Region, args.region)
    platform = cast(Platform, args.platform)
    layout = WorkspaceLayout.create(str(workspace_root), region, platform)
    context = ExecutionContext(
        region=region,
        platform=platform,
        workspace=layout,
        proxy_url=args.proxy,
        max_retries=5,
        sqlcipher_key="",
    )

    cache_path = workspace_root / "extracted" / f".catalog_cache_{region}_{platform}.json"
    extracted_all: list[str] = []
    missing_all: list[str] = []

    with ExecutionScope(
        context,
        logger=logger,
        progress_factory=NullProgressReporterFactory(),
    ) as scope:
        cat_context, resources = load_or_fetch_catalog(
            scope, context, cache_path, args.cache_ttl
        )
        for rel_path in requested:
            if rel_path.lower().startswith("spine/"):
                found = extract_spine_from_bundles(
                    rel_path, resources, scope, cat_context, output_dir
                )
            else:
                found = extract_media_or_ui_asset(
                    rel_path, resources, scope, cat_context, output_dir
                )
            if found:
                extracted_all.extend(found)
            else:
                missing_all.append(rel_path)

        sounds = extract_sound_assets(missing_all, resources, scope, cat_context, output_dir)
        extracted_all.extend(sounds)
        missing_all = [rel for rel in missing_all if rel not in sounds]

    result = {
        "extracted": sorted(set(extracted_all)),
        "missing": missing_all,
        "outputDir": str(output_dir),
    }
    print("__STORY_ASSETS_JSON__:" + json.dumps(result))
    return 0 if not missing_all else 2


if __name__ == "__main__":
    raise SystemExit(main())
