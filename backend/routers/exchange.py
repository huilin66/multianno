# backend/routers/exchange.py
import asyncio
from copy import deepcopy
import json
import os
import random
import shutil
import uuid
import warnings
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from models import ExportRequest, ImportRequest
from skimage import io
from skimage.transform import resize
from utils.format_converters import (
    coco_ann_to_shape,
    convert_to_coco_anns,
    convert_to_yolo,
    filter_multianno,
    ma_to_voc,
    ma_to_yolo,
    mask_to_shapes,
    normalize_multianno_shape,
    parse_attributes_config,
    render_mask_array,
    yolo_to_shapes,
)
from utils.annotation_ids import ensure_shape_ids
from utils.image_io import (
    RAW_IMAGE_EXTS,
    find_image_path,
    is_raw_image,
    read_for_export,
    read_metadata,
)
from utils.logging_config import get_logger, shorten

router = APIRouter(prefix="/api/exchange", tags=["Data Exchange"])
logger = get_logger("exchange")

ANNOTATION_ATTRIBUTE_FILE_NAMES = frozenset({
    "attribute.yaml",
    "attributes.yaml",
    "attribute.yml",
    "attributes.yml",
})


# ==========================================
# 辅助类与函数
# ==========================================
def _find_nearby_attribute_file(path: str) -> str:
    """Find a conventional attribute schema beside an annotation source.

    MultiAnno exports commonly keep ``attributes.yaml`` next to the
    ``annotations`` directory. The import UI does not need to force users to
    select that file again, so search the source directory and its two nearest
    parents. A generic ``data.yaml`` remains explicit because it may be a
    dataset file without an attributes block.
    """
    if not path:
        return ""

    current = os.path.dirname(path) if os.path.isfile(path) else path
    for _ in range(3):
        if not current:
            break
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    if (
                        entry.is_file()
                        and entry.name.casefold() in ANNOTATION_ATTRIBUTE_FILE_NAMES
                    ):
                        return entry.path
        except (OSError, PermissionError):
            return ""

        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    return ""


class ExportReporter:
    def __init__(self, target_dir, generate_report=True):
        self.target_dir = target_dir
        self.generate_report = generate_report
        self.parent_dir = os.path.dirname(target_dir.rstrip("/\\")) or target_dir
        self.summary = {"total_scenes": 0, "native": 0, "converted": 0, "discarded": 0}
        self.details = {}

    def log_scene(self, scene_name, stats):
        self.summary["total_scenes"] += 1
        for k in ["native", "converted", "discarded"]:
            self.summary[k] += stats.get(k, 0)
        self.details[scene_name] = stats

    def save_report(self, task_type, format_name):
        if not self.generate_report:
            return
        report_path = os.path.join(self.parent_dir, "export_report.txt")
        with open(report_path, "w", encoding="utf-8") as f:
            f.write("=== Dataset Export Report ===\n")
            f.write(f"Time: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
            f.write(f"Task: {task_type.upper()} | Format: {format_name.upper()}\n\n")
            f.write("[Global Summary]\n")
            for k, v in self.summary.items():
                f.write(f"- {k}: {v}\n")


def get_native_jsons(source_dirs):
    jsons = []
    for d in source_dirs:
        if os.path.exists(d):
            jsons.extend(
                sorted(
                    os.path.join(d, f)
                    for f in os.listdir(d)
                    if f.lower().endswith(".json")
                    and os.path.isfile(os.path.join(d, f))
                )
            )
    return jsons


def _find_multianno_source_file(
    source_dir: str,
    stem: str,
    custom_suffix: str = "",
    extension: str = ".json",
    source_file_lookup: dict[str, str] | None = None,
) -> str:
    """Find a MultiAnno source JSON without depending on filename case."""
    if not source_dir or not os.path.isdir(source_dir):
        return os.path.join(source_dir, f"{stem}{custom_suffix}{extension}")

    normalized_extension = extension or ".json"
    if not normalized_extension.startswith("."):
        normalized_extension = f".{normalized_extension}"
    candidates = [
        f"{stem}{custom_suffix}{normalized_extension}",
        f"{stem}{normalized_extension}",
        f"{stem}{custom_suffix}.json",
        f"{stem}.json",
    ]
    entries = source_file_lookup
    if entries is None:
        entries = {
            name.lower(): os.path.join(source_dir, name)
            for name in os.listdir(source_dir)
            if name.lower().endswith(".json")
            and os.path.isfile(os.path.join(source_dir, name))
        }
    for candidate in candidates:
        path = entries.get(candidate.lower())
        if path:
            return path
    return os.path.join(source_dir, candidates[0])


def _target_dir_has_contents(target_dir: str) -> bool:
    if not os.path.exists(target_dir):
        return False
    if not os.path.isdir(target_dir):
        raise HTTPException(status_code=400, detail="目标路径已存在但不是文件夹")

    with os.scandir(target_dir) as entries:
        return any(True for _ in entries)


def _ensure_dataset_target_safe(req: ExportRequest):
    if _target_dir_has_contents(req.target_dir) and not req.overwrite_target:
        raise HTTPException(
            status_code=409,
            detail="目标文件夹已存在内容。请确认覆盖后再导出。",
        )


def _annotation_extension(req: ExportRequest) -> str:
    extension = req.extension or {
        "multianno": ".json",
        "yolo": ".txt",
        "coco": ".json",
        "mask": ".png",
    }.get(req.format, "")
    if extension and not extension.startswith("."):
        extension = f".{extension}"
    return extension


def _get_requested_annotation_stems(req: ExportRequest) -> list[str]:
    """Return output stems before empty-label filtering is applied.

    Annotation export may intentionally skip empty results.  We still need the
    original selection so a confirmed overwrite can remove a stale output that
    would otherwise survive from a previous export.
    """
    if req.stems:
        source_dir = req.source_dirs[0] if req.source_dirs else ""
        paths = [
            os.path.join(source_dir, f"{stem}.json")
            for stem in dict.fromkeys(req.stems)
        ]
    else:
        paths = _get_annotation_json_paths(req)

    output_stems = []
    for path in paths:
        fallback_stem = Path(path).stem
        base_stem = fallback_stem
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and data.get("stem"):
                base_stem = str(data["stem"])
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            # The export stream will report the actual source-file error.  A
            # fallback stem keeps cleanup deterministic without masking it.
            pass
        output_stems.append(base_stem)

    return list(dict.fromkeys(output_stems))


def _get_annotation_output_paths(req: ExportRequest, stems: list[str]):
    """Resolve only files that this confirmed annotation export can replace."""
    extension = _annotation_extension(req)
    if req.format == "coco":
        yield os.path.join(
            req.target_dir,
            f"instances_default{req.custom_suffix}{extension}",
        )
        return

    if req.format not in {"multianno", "yolo", "mask"}:
        return

    for stem in stems:
        yield os.path.join(
            req.target_dir,
            f"{stem}{req.custom_suffix}{extension}",
        )


def _ensure_annotation_target_safe(req: ExportRequest):
    """Require confirmation before replacing annotation output files."""
    source_dirs = {
        os.path.abspath(os.path.normpath(path))
        for path in req.source_dirs
        if path
    }
    target_dir = os.path.abspath(os.path.normpath(req.target_dir))
    if target_dir in source_dirs:
        raise HTTPException(
            status_code=400,
            detail="导出目标不能与源标注文件夹相同。",
        )

    if _target_dir_has_contents(req.target_dir) and not req.overwrite_target:
        raise HTTPException(
            status_code=409,
            detail="目标文件夹已存在内容。请确认覆盖后再导出。",
        )


def _clear_annotation_outputs(req: ExportRequest, stems: list[str]):
    """Delete only selected annotation outputs after explicit confirmation."""
    removed = 0
    for output_path in _get_annotation_output_paths(req, stems):
        if not os.path.isfile(output_path):
            continue
        try:
            os.remove(output_path)
            removed += 1
        except OSError as exc:
            raise HTTPException(
                status_code=409,
                detail=f"无法覆盖导出文件 {output_path}: {exc}",
            ) from exc

    if removed:
        logger.info(
            "EXPORT_ANNOTATION_OUTPUTS_CLEARED format=%s target=%s files=%d",
            req.format,
            shorten(req.target_dir, 1500),
            removed,
        )
    return removed


def _prepare_dataset_target_dir(req: ExportRequest):
    _ensure_dataset_target_safe(req)
    if os.path.exists(req.target_dir):
        if req.overwrite_target:
            shutil.rmtree(req.target_dir, ignore_errors=True)
    os.makedirs(req.target_dir, exist_ok=True)


def _stem_has_exportable_annotations(source_dir: str, stem: str, req: ExportRequest) -> bool:
    json_path = os.path.join(source_dir, f"{stem}.json")
    if not os.path.exists(json_path):
        return False
    try:
        with open(json_path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return False

    filtered_shapes, _ = filter_multianno(
        data.get("shapes", []),
        req.selected_classes,
        req.allowed_shapes,
    )
    return len(filtered_shapes) > 0


def _apply_unlabeled_filter(req: ExportRequest):
    if req.include_unlabeled_images:
        return
    if not req.source_dirs:
        return
    before_count = len(req.stems)
    source_dir = req.source_dirs[0]
    req.stems = [
        stem
        for stem in req.stems
        if _stem_has_exportable_annotations(source_dir, stem, req)
    ]
    logger.info(
        "EXPORT_EMPTY_FILTER before=%d after=%d removed=%d source=%s",
        before_count,
        len(req.stems),
        before_count - len(req.stems),
        shorten(source_dir, 1500),
    )


def _get_annotation_json_paths(req: ExportRequest):
    if req.stems and req.source_dirs:
        source_dir = req.source_dirs[0]
        paths = [os.path.join(source_dir, f"{stem}.json") for stem in req.stems]
        return [path for path in paths if os.path.exists(path)]
    return get_native_jsons(req.source_dirs)


def _progress_event(current: int, total: int):
    percent = int((current / total) * 100) if total else 100
    logger.info("EXPORT_PROGRESS current=%d total=%d percent=%d", current, total, percent)
    return json.dumps(
        {
            "type": "progress",
            "current": current,
            "total": total,
            "percent": percent,
        }
    ) + "\n"


def _complete_event(exported: int, **extra):
    logger.info("EXPORT_COMPLETE exported=%d extra=%s", exported, shorten(extra, 1000))
    return json.dumps(
        {
            "type": "complete",
            "percent": 100,
            "exported": exported,
            **extra,
        }
    ) + "\n"


def _report_import_progress(progress_callback, current: int, total: int, format_name: str, stem: str):
    """Report one completed import scene when a streaming caller is present."""

    if progress_callback is not None:
        progress_callback(current, total, format_name, stem)


def _write_classes_file(target_dir: str, selected_classes: list[str]):
    with open(os.path.join(target_dir, "classes.txt"), "w", encoding="utf-8") as cf:
        cf.write("\n".join(selected_classes))


def _write_yolo_classes_file(target_dir: str, selected_classes: list[str]) -> str:
    """Write the YOLO class map beside the export directory with a unique name.

    YOLO label files stay in ``target_dir``. The class map is placed in the
    parent directory so repeated exports do not overwrite a previous map.
    """
    target_path = os.path.abspath(os.path.normpath(target_dir))
    parent_dir = os.path.dirname(target_path) or target_path
    os.makedirs(parent_dir, exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    classes_path = os.path.join(parent_dir, f"classes_{timestamp}.txt")
    suffix = 1
    while os.path.exists(classes_path):
        classes_path = os.path.join(parent_dir, f"classes_{timestamp}_{suffix}.txt")
        suffix += 1

    with open(classes_path, "w", encoding="utf-8") as cf:
        cf.write("\n".join(selected_classes))

    logger.info(
        "EXPORT_YOLO_CLASSES_FILE target=%s path=%s classes=%d",
        shorten(target_dir, 1500),
        shorten(classes_path, 1500),
        len(selected_classes),
    )
    return classes_path


def _write_attribute_config_file(target_dir: str, attributes_map: dict):
    """把属性配置写为 target_dir/attributes.yaml，便于回灌 ultralytics。

    这是可合并到 Ultralytics data.yaml 的属性片段，不是包含 path/train/val/names
    的完整数据集配置。

    属性名/级别名一律加引号写出：避免 ``yes/no/on/off``、数字等被 YAML 1.1 把
    ``yes`` 解析成布尔、``2`` 解析成整数，从而保证任意读取方（含 ultralytics）获得原文。
    """
    if not attributes_map:
        return
    path = os.path.join(target_dir, "attributes.yaml")
    nal = max((len(levels) for levels in attributes_map.values()), default=0)
    lines = [
        "# MultiAnno 属性配置片段 (ultralytics mdet 兼容)",
        "# 请将本文件的 attributes/na/nal 合并到完整的 data.yaml。",
        f"na: {len(attributes_map)}",
        f"nal: {nal}",
        "attributes:",
    ]
    for name, levels in attributes_map.items():
        lines.append(f"  {json.dumps(name, ensure_ascii=False)}:")
        for level in levels:
            lines.append(f"    - {json.dumps(level, ensure_ascii=False)}")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def _resolve_attributes_map(attributes_file, *, for_export: bool = False, export_attributes: bool = False):
    """解析可选的属性配置文件，返回有序 {属性名: [级别名...]}；未提供时返回 None。

    - 已提供文件但解析失败：无论导入/导出都返回 400（用户显式选择了文件）。
    - for_export 且开启 export_attributes 但未提供文件：拒绝（避免静默回退成标准 YOLO）。
    """
    if for_export and not export_attributes:
        return None
    if not attributes_file:
        if for_export and export_attributes:
            raise HTTPException(
                status_code=400, detail="已开启属性导出，但未提供属性配置文件 (attributes.yaml)"
            )
        return None
    try:
        return parse_attributes_config(attributes_file)
    except Exception as e:
        logger.warning(
            "ATTRIBUTES_PARSE_ERROR file=%s error=%s", shorten(attributes_file, 1500), e
        )
        raise HTTPException(
            status_code=400, detail=f"属性配置文件解析失败: {e}"
        ) from e


def _build_attribute_definitions(attributes_map: dict | None) -> list[dict]:
    """将属性配置转换成前端可注册的 taxonomy 定义。"""
    if not attributes_map:
        return []

    return [
        {
            "name": str(name),
            "type": "select",
            "options": [str(level) for level in levels],
            "defaultValue": str(levels[0]) if levels else "",
            "applyToAll": True,
        }
        for name, levels in attributes_map.items()
    ]


def _mdet_export_enabled(req: ExportRequest) -> bool:
    """仅允许 YOLO 目标检测分支启用 mdet，防止前端隐藏状态污染其他导出格式。"""
    return bool(
        req.format == "yolo"
        and req.task_type == "object_detection"
        and req.export_attributes
    )


@router.get("/resolve_attributes")
async def resolve_attribute_config(source_path: str):
    """Resolve the attribute schema for the import dialog.

    The import worker can discover this file when it starts, but the dialog
    also needs the concrete path so the user can verify which schema will be
    used. Keep this endpoint read-only and return an empty result when the
    source has no conventional attribute file.
    """
    resolved_path = _find_nearby_attribute_file(source_path)
    if not resolved_path:
        return {"found": False, "path": "", "attribute_definitions": []}

    attributes_map = _resolve_attributes_map(resolved_path)
    return {
        "found": True,
        "path": os.path.abspath(resolved_path),
        "attribute_definitions": _build_attribute_definitions(attributes_map),
    }


@router.get("/read_text")
async def read_text_file(path: str):
    return await asyncio.to_thread(_read_text_file, path)


def _read_text_file(path: str):
    # Keep this START record immediately before filesystem calls.  If a
    # network share blocks in exists/open, the missing END record identifies
    # the exact file that is holding the request.
    from time import perf_counter

    started = perf_counter()
    logger.info("READ_TEXT_START path=%s", shorten(path, 1500))
    try:
        exists = os.path.exists(path)
        logger.info("READ_TEXT_EXISTS path=%s exists=%s", shorten(path, 1500), exists)
        if not exists:
            logger.warning("READ_TEXT_MISSING path=%s", shorten(path, 1500))
            raise HTTPException(status_code=404, detail="文件不存在")
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
        logger.info(
            "READ_TEXT_END path=%s bytes=%d duration_ms=%.1f",
            shorten(path, 1500),
            len(content.encode("utf-8")),
            (perf_counter() - started) * 1000,
        )
        return {"content": content}
    except HTTPException:
        raise
    except Exception:
        logger.exception("READ_TEXT_ERROR path=%s", shorten(path, 1500))
        raise


# ==========================================
# 🌟 路由 1：导出接口 (/export)
# ==========================================
@router.post("/export")
async def handle_export(req: ExportRequest):
    logger.info(
        "EXPORT_REQUEST format=%s mode=%s task=%s source_dirs=%d stems=%d "
        "target=%s strategy_overwrite=%s include_empty=%s",
        req.format,
        req.export_mode,
        req.task_type,
        len(req.source_dirs),
        len(req.stems),
        shorten(req.target_dir, 1000),
        req.overwrite_target,
        req.include_unlabeled_images,
    )
    if not os.path.exists(req.target_dir):
        os.makedirs(req.target_dir, exist_ok=True)

    requested_annotation_stems = None
    if req.export_mode == "annotation":
        _ensure_annotation_target_safe(req)
        requested_annotation_stems = _get_requested_annotation_stems(req)

    # The same option applies to dataset and annotation exports.  For
    # annotation-only exports this decides whether empty JSON/YOLO/COCO/mask
    # results are written or skipped.
    _apply_unlabeled_filter(req)

    # Validate mdet configuration before creating a streaming response so
    # missing/invalid attribute files remain an actual HTTP 400 response.
    if req.format == "yolo":
        _resolve_attributes_map(
            req.attributes_file,
            for_export=True,
            export_attributes=_mdet_export_enabled(req),
        )

    if req.export_mode == "annotation" and req.overwrite_target:
        _clear_annotation_outputs(req, requested_annotation_stems or [])

    if req.export_mode == "dataset":
        _ensure_dataset_target_safe(req)
        if req.format == "yolo":
            return StreamingResponse(
                export_yolo_dataset_stream(req), media_type="application/x-ndjson"
            )
        if req.format == "coco":
            return StreamingResponse(
                export_coco_dataset_stream(req), media_type="application/x-ndjson"
            )
        if req.format == "voc":
            return StreamingResponse(
                export_voc_dataset_stream(req), media_type="application/x-ndjson"
            )
        if req.format == "multianno":
            return StreamingResponse(
                export_multianno_dataset_stream(req), media_type="application/x-ndjson"
            )
        if req.format == "mask":
            return StreamingResponse(
                export_mask_dataset_stream(req), media_type="application/x-ndjson"
            )
        raise HTTPException(status_code=400, detail="不支持的导出格式")

    if req.format == "multianno":
        return StreamingResponse(
            export_multianno_annotation_stream(req), media_type="application/x-ndjson"
        )
    if req.format == "yolo":
        return StreamingResponse(
            export_yolo_annotation_stream(req), media_type="application/x-ndjson"
        )
    if req.format == "coco":
        return StreamingResponse(
            export_coco_annotation_stream(req), media_type="application/x-ndjson"
        )
    if req.format == "mask":
        return StreamingResponse(
            export_mask_annotation_stream(req), media_type="application/x-ndjson"
        )
    raise HTTPException(status_code=400, detail="不支持的导出格式")


async def export_yolo_dataset_stream(req: ExportRequest):
    """流式导出，每处理一个 stem 回传进度"""
    logger.info(
        "EXPORT_STREAM_START format=YOLO mode=dataset stems=%d target=%s",
        len(req.stems),
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        attributes_map = _resolve_attributes_map(
            req.attributes_file, for_export=True, export_attributes=_mdet_export_enabled(req)
        )
        stems = req.stems
        if not stems:
            yield json.dumps({"type": "error", "message": "未找到任何场景"}) + "\n"
            return

        source_dir = req.source_dirs[0]
        total = len(stems)

        # 随机分割
        random.seed(req.random_seed)
        shuffled = sorted(stems)
        random.shuffle(shuffled)
        p_train = req.split.get("train", 80)
        p_val = req.split.get("val", 15)
        p_test = req.split.get("test", 5)
        n_train = int(total * p_train / 100) if p_train > 0 else 0
        n_val = int(total * p_val / 100) if p_val > 0 else 0
        n_test = int(total * p_test / 100) if p_test > 0 else 0
        # Distribute remainder from int() truncation to the largest non-zero split
        remainder = total - n_train - n_val - n_test
        if remainder > 0:
            splits_ranked = sorted([(p_train, 'train'), (p_val, 'val'), (p_test, 'test')], key=lambda x: x[0], reverse=True)
            for pct, name in splits_ranked:
                if pct > 0:
                    if name == 'train': n_train += remainder
                    elif name == 'val': n_val += remainder
                    else: n_test += remainder
                    break
        train_stems = shuffled[:n_train]
        val_stems = shuffled[n_train : n_train + n_val]
        test_stems = shuffled[n_train + n_val :]

        # 创建目录
        _prepare_dataset_target_dir(req)
        anno_dir = os.path.join(req.target_dir, req.anno_subdir)
        os.makedirs(anno_dir, exist_ok=True)
        for vc in req.view_configs:
            os.makedirs(os.path.join(req.target_dir, vc.subdir), exist_ok=True)

        # 逐文件处理 + 进度
        exported_count = 0
        for idx, stem in enumerate(stems):
            result_yolo = ma_to_yolo(
                os.path.join(source_dir, f"{stem}.json"),
                os.path.join(anno_dir, f"{stem}{req.custom_suffix}{req.extension}"),
                req.selected_classes,
                req.allowed_shapes,
                req.task_type,
                include_empty=req.include_unlabeled_images,
                attributes_map=attributes_map,
                include_attributes=_mdet_export_enabled(req),
            )
            exported_count += int(result_yolo)

            _copy_images_for_stem(stem, req.view_configs, req.target_dir)

            # 🆕 进度回传
            progress = int(((idx + 1) / total) * 100)
            logger.info(
                "EXPORT_PROGRESS current=%d total=%d percent=%d",
                idx + 1,
                total,
                progress,
            )
            yield (
                json.dumps(
                    {
                        "type": "progress",
                        "current": idx + 1,
                        "total": total,
                        "percent": progress,
                    }
                )
                + "\n"
            )
            await asyncio.sleep(0)

        # 生成 split 文件
        _write_split_files(
            req.target_dir, req.split_files, train_stems, val_stems, test_stems,
            req.split_content_mode, req.view_configs,
        )

        # classes.txt 放在标注目录的上一级，并带时间戳。
        # 数据集导出时标签位于 target_dir/anno_subdir；因此这里传入
        # anno_dir，避免把 class 文件错误地写到数据集根目录的上一级。
        classes_file = _write_yolo_classes_file(anno_dir, req.selected_classes)

        # attributes.yaml (多属性导出配套)
        _write_attribute_config_file(req.target_dir, attributes_map)

        reporter.save_report(req.task_type, req.format)

        # 🆕 完成
        yield (
            json.dumps(
                {
                    "type": "complete",
                    "percent": 100,
                    "exported": exported_count,
                    "split": {
                        "train": len(train_stems),
                        "val": len(val_stems),
                        "test": len(test_stems),
                    },
                    "classes_file": classes_file,
                }
            )
            + "\n"
        )

    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_coco_dataset_stream(req: ExportRequest):
    """COCO 数据集导出（流式）"""
    logger.info(
        "EXPORT_STREAM_START format=COCO mode=dataset stems=%d target=%s",
        len(req.stems),
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        stems = req.stems
        if not stems:
            yield json.dumps({"type": "error", "message": "未找到任何场景"}) + "\n"
            return

        source_dir = req.source_dirs[0]
        total = len(stems)

        random.seed(req.random_seed)
        shuffled = sorted(stems)
        random.shuffle(shuffled)
        p_train = req.split.get("train", 80)
        p_val = req.split.get("val", 15)
        p_test = req.split.get("test", 5)
        n_train = int(total * p_train / 100) if p_train > 0 else 0
        n_val = int(total * p_val / 100) if p_val > 0 else 0
        n_test = int(total * p_test / 100) if p_test > 0 else 0
        remainder = total - n_train - n_val - n_test
        if remainder > 0:
            splits_ranked = sorted([(p_train, 'train'), (p_val, 'val'), (p_test, 'test')], key=lambda x: x[0], reverse=True)
            for pct, name in splits_ranked:
                if pct > 0:
                    if name == 'train': n_train += remainder
                    elif name == 'val': n_val += remainder
                    else: n_test += remainder
                    break
        train_stems = shuffled[:n_train]
        val_stems = shuffled[n_train : n_train + n_val]
        test_stems = shuffled[n_train + n_val :]
        test_stems = shuffled[n_train + n_val :]

        _prepare_dataset_target_dir(req)
        anno_dir = os.path.join(req.target_dir, req.anno_subdir)
        os.makedirs(anno_dir, exist_ok=True)
        for vc in req.view_configs:
            os.makedirs(os.path.join(req.target_dir, vc.subdir), exist_ok=True)

        coco_dict = {
            "images": [],
            "annotations": [],
            "categories": [
                {"id": i, "name": name} for i, name in enumerate(req.selected_classes)
            ],
        }
        img_id, ann_id = 1, 1
        exported_count = 0

        for idx, stem in enumerate(stems):
            if stem not in shuffled:
                continue
            j_path = os.path.join(source_dir, f"{stem}.json")
            if not os.path.exists(j_path):
                progress = int(((idx + 1) / total) * 100)
                yield (
                    json.dumps(
                        {
                            "type": "progress",
                            "current": idx + 1,
                            "total": total,
                            "percent": progress,
                        }
                    )
                    + "\n"
                )
                await asyncio.sleep(0)
                continue

            with open(j_path, "r", encoding="utf-8") as f:
                data = json.load(f)

            base_stem = data.get("stem", Path(j_path).stem)
            coco_dict["images"].append(
                {
                    "id": img_id,
                    "file_name": f"{base_stem}.jpg",
                    "width": data.get("imageWidth", 1),
                    "height": data.get("imageHeight", 1),
                }
            )
            anns, stats, ann_id = convert_to_coco_anns(
                data.get("shapes", []),
                img_id,
                ann_id,
                req.selected_classes,
                req.allowed_shapes,
            )
            coco_dict["annotations"].extend(anns)
            reporter.log_scene(base_stem, stats)
            exported_count += 1
            img_id += 1

            _copy_images_for_stem(stem, req.view_configs, req.target_dir)

            progress = int(((idx + 1) / total) * 100)
            yield (
                json.dumps(
                    {
                        "type": "progress",
                        "current": idx + 1,
                        "total": total,
                        "percent": progress,
                    }
                )
                + "\n"
            )
            await asyncio.sleep(0)

        with open(
            os.path.join(
                anno_dir, f"instances_default{req.custom_suffix}{req.extension}"
            ),
            "w",
            encoding="utf-8",
        ) as f:
            json.dump(coco_dict, f, ensure_ascii=False)

        _write_split_files(
            req.target_dir, req.split_files, train_stems, val_stems, test_stems,
            req.split_content_mode, req.view_configs,
        )
        with open(os.path.join(req.target_dir, "classes.txt"), "w") as f:
            f.write("\n".join(req.selected_classes))
        reporter.save_report(req.task_type, req.format)

        yield (
            json.dumps(
                {
                    "type": "complete",
                    "percent": 100,
                    "exported": exported_count,
                    "split": {
                        "train": len(train_stems),
                        "val": len(val_stems),
                        "test": len(test_stems),
                    },
                }
            )
            + "\n"
        )
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_voc_dataset_stream(req: ExportRequest):
    """VOC 数据集导出（流式）"""
    logger.info(
        "EXPORT_STREAM_START format=VOC mode=dataset stems=%d target=%s",
        len(req.stems),
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        stems = req.stems
        if not stems:
            yield json.dumps({"type": "error", "message": "未找到任何场景"}) + "\n"
            return

        source_dir = req.source_dirs[0]
        total = len(stems)

        random.seed(req.random_seed)
        shuffled = sorted(stems)
        random.shuffle(shuffled)
        p_train = req.split.get("train", 80)
        p_val = req.split.get("val", 15)
        p_test = req.split.get("test", 5)
        n_train = int(total * p_train / 100) if p_train > 0 else 0
        n_val = int(total * p_val / 100) if p_val > 0 else 0
        n_test = int(total * p_test / 100) if p_test > 0 else 0
        remainder = total - n_train - n_val - n_test
        if remainder > 0:
            splits_ranked = sorted([(p_train, 'train'), (p_val, 'val'), (p_test, 'test')], key=lambda x: x[0], reverse=True)
            for pct, name in splits_ranked:
                if pct > 0:
                    if name == 'train': n_train += remainder
                    elif name == 'val': n_val += remainder
                    else: n_test += remainder
                    break
        train_stems = shuffled[:n_train]
        val_stems = shuffled[n_train : n_train + n_val]
        test_stems = shuffled[n_train + n_val :]
        test_stems = shuffled[n_train + n_val :]

        _prepare_dataset_target_dir(req)
        anno_dir = os.path.join(req.target_dir, req.anno_subdir)
        os.makedirs(anno_dir, exist_ok=True)
        for vc in req.view_configs:
            os.makedirs(os.path.join(req.target_dir, vc.subdir), exist_ok=True)

        exported_count = 0
        for idx, stem in enumerate(stems):
            if stem not in shuffled:
                continue

            result_voc = ma_to_voc(
                os.path.join(source_dir, f"{stem}.json"),
                os.path.join(anno_dir, f"{stem}{req.custom_suffix}{req.extension}"),
                req.selected_classes,
                req.allowed_shapes,
                req.task_type,
                include_empty=req.include_unlabeled_images,
            )
            exported_count += int(result_voc)
            reporter.log_scene(
                stem,
                {
                    "native": int(result_voc),
                    "converted": 0,
                    "discarded": 0 if result_voc else 1,
                },
            )

            _copy_images_for_stem(stem, req.view_configs, req.target_dir)

            progress = int(((idx + 1) / total) * 100)
            yield (
                json.dumps(
                    {
                        "type": "progress",
                        "current": idx + 1,
                        "total": total,
                        "percent": progress,
                    }
                )
                + "\n"
            )
            await asyncio.sleep(0)

        _write_split_files(
            req.target_dir, req.split_files, train_stems, val_stems, test_stems,
            req.split_content_mode, req.view_configs,
        )
        with open(os.path.join(req.target_dir, "classes.txt"), "w") as f:
            f.write("\n".join(req.selected_classes))
        reporter.save_report(req.task_type, req.format)

        yield (
            json.dumps(
                {
                    "type": "complete",
                    "percent": 100,
                    "exported": exported_count,
                    "split": {
                        "train": len(train_stems),
                        "val": len(val_stems),
                        "test": len(test_stems),
                    },
                }
            )
            + "\n"
        )
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_multianno_dataset_stream(req: ExportRequest):
    """MultiAnno 数据集导出（流式）"""
    logger.info(
        "EXPORT_STREAM_START format=MultiAnno mode=dataset stems=%d target=%s",
        len(req.stems),
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        stems = req.stems
        if not stems:
            yield json.dumps({"type": "error", "message": "未找到任何场景"}) + "\n"
            return

        source_dir = req.source_dirs[0]
        total = len(stems)

        random.seed(req.random_seed)
        shuffled = sorted(stems)
        random.shuffle(shuffled)
        p_train = req.split.get("train", 80)
        p_val = req.split.get("val", 15)
        p_test = req.split.get("test", 5)
        n_train = int(total * p_train / 100) if p_train > 0 else 0
        n_val = int(total * p_val / 100) if p_val > 0 else 0
        n_test = int(total * p_test / 100) if p_test > 0 else 0
        remainder = total - n_train - n_val - n_test
        if remainder > 0:
            splits_ranked = sorted([(p_train, 'train'), (p_val, 'val'), (p_test, 'test')], key=lambda x: x[0], reverse=True)
            for pct, name in splits_ranked:
                if pct > 0:
                    if name == 'train': n_train += remainder
                    elif name == 'val': n_val += remainder
                    else: n_test += remainder
                    break
        train_stems = shuffled[:n_train]
        val_stems = shuffled[n_train : n_train + n_val]
        test_stems = shuffled[n_train + n_val :]
        test_stems = shuffled[n_train + n_val :]

        _prepare_dataset_target_dir(req)
        anno_dir = os.path.join(req.target_dir, req.anno_subdir)
        os.makedirs(anno_dir, exist_ok=True)
        for vc in req.view_configs:
            os.makedirs(os.path.join(req.target_dir, vc.subdir), exist_ok=True)

        exported_count = 0
        for idx, stem in enumerate(stems):
            if stem not in shuffled:
                continue
            j_path = os.path.join(source_dir, f"{stem}.json")
            if os.path.exists(j_path):
                with open(j_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                base_stem = data.get("stem", Path(j_path).stem)
                filtered_shapes, stats = filter_multianno(
                    data.get("shapes", []), req.selected_classes, req.allowed_shapes
                )
                if req.include_unlabeled_images or filtered_shapes:
                    data["shapes"] = filtered_shapes
                    with open(
                        os.path.join(
                            anno_dir, f"{base_stem}{req.custom_suffix}{req.extension}"
                        ),
                        "w",
                        encoding="utf-8",
                    ) as wf:
                        json.dump(data, wf, ensure_ascii=False, indent=2)
                    exported_count += 1
                reporter.log_scene(base_stem, stats)

            _copy_images_for_stem(stem, req.view_configs, req.target_dir)

            progress = int(((idx + 1) / total) * 100)
            yield (
                json.dumps(
                    {
                        "type": "progress",
                        "current": idx + 1,
                        "total": total,
                        "percent": progress,
                    }
                )
                + "\n"
            )
            await asyncio.sleep(0)

        _write_split_files(
            req.target_dir, req.split_files, train_stems, val_stems, test_stems,
            req.split_content_mode, req.view_configs,
        )
        with open(os.path.join(req.target_dir, "classes.txt"), "w") as f:
            f.write("\n".join(req.selected_classes))
        reporter.save_report(req.task_type, req.format)

        yield (
            json.dumps(
                {
                    "type": "complete",
                    "percent": 100,
                    "exported": exported_count,
                    "split": {
                        "train": len(train_stems),
                        "val": len(val_stems),
                        "test": len(test_stems),
                    },
                }
            )
            + "\n"
        )
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_mask_dataset_stream(req: ExportRequest):
    """Mask 数据集导出（流式）"""
    logger.info(
        "EXPORT_STREAM_START format=Mask mode=dataset stems=%d target=%s",
        len(req.stems),
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        stems = req.stems
        if not stems:
            yield json.dumps({"type": "error", "message": "未找到任何场景"}) + "\n"
            return

        source_dir = req.source_dirs[0]
        total = len(stems)

        random.seed(req.random_seed)
        shuffled = sorted(stems)
        random.shuffle(shuffled)
        p_train = req.split.get("train", 80)
        p_val = req.split.get("val", 15)
        p_test = req.split.get("test", 5)
        n_train = int(total * p_train / 100) if p_train > 0 else 0
        n_val = int(total * p_val / 100) if p_val > 0 else 0
        n_test = int(total * p_test / 100) if p_test > 0 else 0
        remainder = total - n_train - n_val - n_test
        if remainder > 0:
            splits_ranked = sorted([(p_train, 'train'), (p_val, 'val'), (p_test, 'test')], key=lambda x: x[0], reverse=True)
            for pct, name in splits_ranked:
                if pct > 0:
                    if name == 'train': n_train += remainder
                    elif name == 'val': n_val += remainder
                    else: n_test += remainder
                    break
        train_stems = shuffled[:n_train]
        val_stems = shuffled[n_train : n_train + n_val]
        test_stems = shuffled[n_train + n_val :]
        test_stems = shuffled[n_train + n_val :]

        _prepare_dataset_target_dir(req)
        anno_dir = os.path.join(req.target_dir, req.anno_subdir)
        os.makedirs(anno_dir, exist_ok=True)
        for vc in req.view_configs:
            os.makedirs(os.path.join(req.target_dir, vc.subdir), exist_ok=True)

        exported_count = 0
        for idx, stem in enumerate(stems):
            if stem not in shuffled:
                continue
            j_path = os.path.join(source_dir, f"{stem}.json")
            if os.path.exists(j_path):
                with open(j_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                img_w, img_h = data.get("imageWidth"), data.get("imageHeight")
                if img_w and img_h:
                    mask, stats = render_mask_array(
                        data.get("shapes", []),
                        img_w,
                        img_h,
                        req.selected_classes,
                        req.allowed_shapes,
                    )
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore")
                        io.imsave(
                            os.path.join(
                                anno_dir, f"{stem}{req.custom_suffix}{req.extension}"
                            ),
                            mask,
                            check_contrast=False,
                        )
                    exported_count += 1
                    reporter.log_scene(stem, stats)

            _copy_images_for_stem(stem, req.view_configs, req.target_dir)

            progress = int(((idx + 1) / total) * 100)
            yield (
                json.dumps(
                    {
                        "type": "progress",
                        "current": idx + 1,
                        "total": total,
                        "percent": progress,
                    }
                )
                + "\n"
            )
            await asyncio.sleep(0)

        _write_split_files(
            req.target_dir, req.split_files, train_stems, val_stems, test_stems,
            req.split_content_mode, req.view_configs,
        )
        with open(os.path.join(req.target_dir, "classes.txt"), "w") as f:
            f.write("\n".join(req.selected_classes))
        reporter.save_report(req.task_type, req.format)

        yield (
            json.dumps(
                {
                    "type": "complete",
                    "percent": 100,
                    "exported": exported_count,
                    "split": {
                        "train": len(train_stems),
                        "val": len(val_stems),
                        "test": len(test_stems),
                    },
                }
            )
            + "\n"
        )
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_multianno_annotation_stream(req: ExportRequest):
    logger.info(
        "EXPORT_STREAM_START format=MultiAnno mode=annotation target=%s",
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        json_paths = _get_annotation_json_paths(req)
        total = len(json_paths)
        if not total:
            yield json.dumps({"type": "error", "message": "未找到任何标注文件"}) + "\n"
            return

        exported_count = 0
        for idx, j_path in enumerate(json_paths):
            with open(j_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            base_stem = data.get("stem", Path(j_path).stem)
            filtered_shapes, stats = filter_multianno(
                data.get("shapes", []), req.selected_classes, req.allowed_shapes
            )
            if req.include_unlabeled_images or filtered_shapes:
                data["shapes"] = filtered_shapes
                with open(
                    os.path.join(
                        req.target_dir,
                        f"{base_stem}{req.custom_suffix}{req.extension}",
                    ),
                    "w",
                    encoding="utf-8",
                ) as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                exported_count += 1

            reporter.log_scene(base_stem, stats)
            yield _progress_event(idx + 1, total)
            await asyncio.sleep(0)

        reporter.save_report(req.task_type, req.format)
        _write_classes_file(req.target_dir, req.selected_classes)
        yield _complete_event(exported_count)
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_yolo_annotation_stream(req: ExportRequest):
    logger.info(
        "EXPORT_STREAM_START format=YOLO mode=annotation target=%s",
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        attributes_map = _resolve_attributes_map(
            req.attributes_file, for_export=True, export_attributes=_mdet_export_enabled(req)
        )
        source_dir = req.source_dirs[0] if req.source_dirs else ""
        if req.stems:
            export_stems = list(dict.fromkeys(req.stems))
        else:
            json_paths = _get_annotation_json_paths(req)
            export_stems = [Path(path).stem for path in json_paths]
        total = len(export_stems)
        if not total:
            yield json.dumps({"type": "error", "message": "未找到任何标注文件"}) + "\n"
            return

        exported_count = 0
        empty_count = 0
        for idx, stem in enumerate(export_stems):
            j_path = os.path.join(source_dir, f"{stem}.json") if source_dir else ""
            data = {"shapes": []}
            if j_path and os.path.exists(j_path):
                with open(j_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
            base_stem = data.get("stem", stem)
            yolo_lines, stats = convert_to_yolo(
                data.get("shapes", []),
                data.get("imageWidth", 1),
                data.get("imageHeight", 1),
                req.selected_classes,
                req.allowed_shapes,
                req.task_type,
                attributes_map=attributes_map,
                include_attributes=_mdet_export_enabled(req),
            )
            should_write = bool(yolo_lines) or req.include_unlabeled_images
            if should_write:
                with open(
                    os.path.join(
                        req.target_dir,
                        f"{base_stem}{req.custom_suffix}{req.extension}",
                    ),
                    "w",
                    encoding="utf-8",
                ) as tf:
                    tf.write("\n".join(yolo_lines))
                exported_count += 1
                if not yolo_lines:
                    empty_count += 1
            else:
                empty_count += 1

            reporter.log_scene(base_stem, stats)
            yield _progress_event(idx + 1, total)
            await asyncio.sleep(0)

        reporter.save_report(req.task_type, req.format)
        classes_file = _write_yolo_classes_file(req.target_dir, req.selected_classes)
        _write_attribute_config_file(req.target_dir, attributes_map)
        yield _complete_event(
            exported_count,
            empty_annotations=empty_count,
            classes_file=classes_file,
        )
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_coco_annotation_stream(req: ExportRequest):
    logger.info(
        "EXPORT_STREAM_START format=COCO mode=annotation target=%s",
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        json_paths = _get_annotation_json_paths(req)
        total = len(json_paths)
        if not total:
            yield json.dumps({"type": "error", "message": "未找到任何标注文件"}) + "\n"
            return

        coco_dict = {
            "images": [],
            "annotations": [],
            "categories": [
                {"id": i, "name": name}
                for i, name in enumerate(req.selected_classes)
            ],
        }
        img_id, ann_id = 1, 1
        for idx, j_path in enumerate(json_paths):
            with open(j_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            base_stem = data.get("stem", Path(j_path).stem)
            anns, stats, next_ann_id = convert_to_coco_anns(
                data.get("shapes", []),
                img_id,
                ann_id,
                req.selected_classes,
                req.allowed_shapes,
            )
            if anns or req.include_unlabeled_images:
                coco_dict["images"].append(
                    {
                        "id": img_id,
                        "file_name": f"{base_stem}.jpg",
                        "width": data.get("imageWidth", 1),
                        "height": data.get("imageHeight", 1),
                    }
                )
                coco_dict["annotations"].extend(anns)
                ann_id = next_ann_id
                img_id += 1
            reporter.log_scene(base_stem, stats)
            yield _progress_event(idx + 1, total)
            await asyncio.sleep(0)

        reporter.save_report(req.task_type, req.format)
        with open(
            os.path.join(
                req.target_dir,
                f"instances_default{req.custom_suffix}{req.extension}",
            ),
            "w",
            encoding="utf-8",
        ) as f:
            json.dump(coco_dict, f, ensure_ascii=False)
        _write_classes_file(req.target_dir, req.selected_classes)
        yield _complete_event(img_id - 1)
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_mask_annotation_stream(req: ExportRequest):
    logger.info(
        "EXPORT_STREAM_START format=Mask mode=annotation target=%s",
        shorten(req.target_dir, 1500),
    )
    try:
        reporter = ExportReporter(req.target_dir, req.generate_report)
        json_paths = _get_annotation_json_paths(req)
        total = len(json_paths)
        if not total:
            yield json.dumps({"type": "error", "message": "未找到任何标注文件"}) + "\n"
            return

        exported_count = 0
        for idx, j_path in enumerate(json_paths):
            with open(j_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            base_stem = data.get("stem", Path(j_path).stem)
            img_w, img_h = data.get("imageWidth"), data.get("imageHeight")
            if img_w and img_h:
                mask, stats = render_mask_array(
                    data.get("shapes", []),
                    img_w,
                    img_h,
                    req.selected_classes,
                    req.allowed_shapes,
                )
                has_exportable_shapes = bool(
                    stats.get("native", 0) or stats.get("converted", 0)
                )
                if req.include_unlabeled_images or has_exportable_shapes:
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore")
                        io.imsave(
                            os.path.join(
                                req.target_dir,
                                f"{base_stem}{req.custom_suffix}{req.extension}",
                            ),
                            mask,
                            check_contrast=False,
                        )
                    exported_count += 1
            else:
                stats = {"native": 0, "converted": 0, "discarded": 0}

            reporter.log_scene(base_stem, stats)
            yield _progress_event(idx + 1, total)
            await asyncio.sleep(0)

        reporter.save_report(req.task_type, req.format)
        _write_classes_file(req.target_dir, req.selected_classes)
        yield _complete_event(exported_count)
    except asyncio.CancelledError:
        logger.warning("EXPORT_CANCELLED client_disconnected")
    except Exception as e:
        logger.exception(
            "EXPORT_STREAM_ERROR format=%s mode=%s error=%s",
            req.format,
            req.export_mode,
            e,
        )
        yield json.dumps({"type": "error", "message": str(e)}) + "\n"


async def export_to_multianno(req: ExportRequest):
    reporter = ExportReporter(req.target_dir, req.generate_report)
    exported_count = 0
    for j_path in get_native_jsons(req.source_dirs):
        with open(j_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        base_stem = data.get("stem", Path(j_path).stem)
        filtered_shapes, stats = filter_multianno(
            data.get("shapes", []), req.selected_classes, req.allowed_shapes
        )
        if not filtered_shapes and len(data.get("shapes", [])) > 0:
            reporter.log_scene(base_stem, stats)
            continue
        data["shapes"] = filtered_shapes
        with open(
            os.path.join(
                req.target_dir, f"{base_stem}{req.custom_suffix}{req.extension}"
            ),
            "w",
            encoding="utf-8",
        ) as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        exported_count += 1
        reporter.log_scene(base_stem, stats)
    reporter.save_report(req.task_type, req.format)
    return {
        "status": "success",
        "message": f"MultiAnno: 成功导出 {exported_count} 个场景。",
    }


async def export_to_yolo(req: ExportRequest):
    reporter = ExportReporter(req.target_dir, req.generate_report)
    attributes_map = _resolve_attributes_map(
        req.attributes_file, for_export=True, export_attributes=_mdet_export_enabled(req)
    )
    exported_count = 0
    for j_path in get_native_jsons(req.source_dirs):
        with open(j_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        base_stem = data.get("stem", Path(j_path).stem)
        yolo_lines, stats = convert_to_yolo(
            data.get("shapes", []),
            data.get("imageWidth", 1),
            data.get("imageHeight", 1),
            req.selected_classes,
            req.allowed_shapes,
            req.task_type,
            attributes_map=attributes_map,
            include_attributes=_mdet_export_enabled(req),
        )
        if yolo_lines:
            with open(
                os.path.join(
                    req.target_dir, f"{base_stem}{req.custom_suffix}{req.extension}"
                ),
                "w",
            ) as tf:
                tf.write("\n".join(yolo_lines))
            exported_count += 1
        reporter.log_scene(base_stem, stats)
    reporter.save_report(req.task_type, req.format)
    classes_file = _write_yolo_classes_file(req.target_dir, req.selected_classes)
    _write_attribute_config_file(req.target_dir, attributes_map)
    return {
        "status": "success",
        "message": f"YOLO: 生成 {exported_count} 个 txt。",
        "classes_file": classes_file,
    }


async def export_to_coco(req: ExportRequest):
    reporter = ExportReporter(req.target_dir, req.generate_report)
    coco_dict = {
        "images": [],
        "annotations": [],
        "categories": [
            {"id": i, "name": name} for i, name in enumerate(req.selected_classes)
        ],
    }
    img_id, ann_id = 1, 1
    for j_path in get_native_jsons(req.source_dirs):
        with open(j_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        base_stem = data.get("stem", Path(j_path).stem)
        coco_dict["images"].append(
            {
                "id": img_id,
                "file_name": f"{base_stem}.jpg",
                "width": data.get("imageWidth", 1),
                "height": data.get("imageHeight", 1),
            }
        )
        anns, stats, ann_id = convert_to_coco_anns(
            data.get("shapes", []),
            img_id,
            ann_id,
            req.selected_classes,
            req.allowed_shapes,
        )
        coco_dict["annotations"].extend(anns)
        img_id += 1
        reporter.log_scene(base_stem, stats)
    reporter.save_report(req.task_type, req.format)
    with open(
        os.path.join(
            req.target_dir, f"instances_default{req.custom_suffix}{req.extension}"
        ),
        "w",
        encoding="utf-8",
    ) as f:
        json.dump(coco_dict, f, ensure_ascii=False)
    return {"status": "success", "message": f"COCO: 成功导出 {img_id - 1} 张图的标注。"}


async def export_to_images_only(req: ExportRequest):
    reporter = ExportReporter(req.target_dir, req.generate_report)
    exported_count = 0
    for j_path in get_native_jsons(req.source_dirs):
        with open(j_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        base_stem = data.get("stem", Path(j_path).stem)
        img_w, img_h = data.get("imageWidth"), data.get("imageHeight")
        if not img_w or not img_h:
            continue
        mask, stats = render_mask_array(
            data.get("shapes", []),
            img_w,
            img_h,
            req.selected_classes,
            req.allowed_shapes,
        )
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            io.imsave(
                os.path.join(
                    req.target_dir, f"{base_stem}{req.custom_suffix}{req.extension}"
                ),
                mask,
                check_contrast=False,
            )
        exported_count += 1
        reporter.log_scene(base_stem, stats)
    reporter.save_report(req.task_type, req.format)
    _write_classes_file(req.target_dir, req.selected_classes)
    return {
        "status": "success",
        "message": f"语义分割: 成功渲染并导出 {exported_count} 张掩码图。",
    }


# ==========================================
# 🌟 镜像模式清洗器
# ==========================================
def apply_mirror_cleanup(target_dir: str, processed_stems: set) -> int:
    """
    遍历目标文件夹，如果某个 scene 不在 processed_stems (外部源) 中，
    则将其标注完全清空，实现绝对镜像同步。
    """
    cleaned_count = 0
    for f_name in os.listdir(target_dir):
        target_json = os.path.join(target_dir, f_name)
        if (
            not f_name.lower().endswith(".json")
            or not os.path.isfile(target_json)
        ):
            continue
        base_stem = Path(f_name).stem
        if base_stem not in processed_stems:
            try:
                with open(target_json, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if len(data.get("shapes", [])) > 0:
                    data["shapes"] = []
                    _write_import_json_atomic(target_json, data)
                    cleaned_count += 1
            except Exception:
                pass
    return cleaned_count


# ==========================================
# 🌟 路由 2：导入接口 (/import)
# ==========================================
def _load_import_annotation(path: str) -> dict:
    """读取目标原生标注，并保证 shapes 始终是列表。"""
    if not os.path.exists(path):
        return {"shapes": []}
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
    if not isinstance(data.get("shapes"), list):
        data["shapes"] = []
    return data


def _merge_multianno_root_metadata(
    target_data: dict,
    source_data: dict,
    merge_strategy: str,
):
    """Merge native MultiAnno root fields without touching ``shapes``.

    A native MultiAnno file may contain more than annotations and dimensions:
    ``imageMeta`` (GPS/pose), project fields, and extension fields must survive
    a normal import. The old importer copied only ``shapes``, which silently
    discarded those fields when the target file was created.

    For overwrite/mirror, the source is authoritative for fields it contains.
    Append/skip keep existing target values and only fill fields that are
    missing (or explicitly empty). Existing target-only extension fields are
    intentionally preserved in every mode.
    """
    if not isinstance(target_data, dict) or not isinstance(source_data, dict):
        return

    source_is_authoritative = merge_strategy in {"overwrite", "mirror"}
    source_image_meta = source_data.get("imageMeta")
    if source_image_meta is None:
        source_image_meta = source_data.get("image_meta")

    # imageMeta is a structured object.  For append/skip, merge at field level
    # instead of treating it as one opaque root value; this preserves existing
    # target values while filling GPS/pose fields that are only in the source.
    if source_image_meta is not None:
        target_image_meta = target_data.get("imageMeta")
        if target_image_meta is None:
            target_image_meta = target_data.get("image_meta")

        if source_is_authoritative or not isinstance(target_image_meta, dict):
            merged_image_meta = deepcopy(source_image_meta)
        elif isinstance(source_image_meta, dict):
            merged_image_meta = deepcopy(source_image_meta)
            merged_image_meta.update(deepcopy(target_image_meta))
        else:
            merged_image_meta = deepcopy(target_image_meta)

        target_data["imageMeta"] = merged_image_meta
        target_data.pop("image_meta", None)

    for key, value in source_data.items():
        if key in {"shapes", "imageMeta", "image_meta"}:
            continue

        target_value = target_data.get(key)
        should_copy = source_is_authoritative or key not in target_data
        if not should_copy and target_value in (None, ""):
            should_copy = True

        if should_copy:
            target_data[key] = deepcopy(value)

    # Avoid leaving two competing spellings of the same metadata block after
    # an authoritative import. imageMeta is the canonical spelling; the
    # legacy image_meta spelling remains accepted on read.
    if source_is_authoritative:
        if "imageMeta" in source_data:
            target_data.pop("image_meta", None)
        elif "image_meta" in source_data:
            target_data.pop("imageMeta", None)


def _positive_dimensions(width, height):
    try:
        width = int(width or 0)
        height = int(height or 0)
    except (TypeError, ValueError):
        return None
    if width > 0 and height > 0:
        return width, height
    return None


def _image_basename(path: str) -> str:
    return str(path).replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]


def _resolve_import_dimensions(
    req: ImportRequest,
    stem: str,
    existing_data: dict,
    preferred_dimensions=None,
):
    """按真实图像、格式元数据、已有 JSON、默认值的顺序确定尺寸。"""
    logger.info(
        "IMPORT_DIMENSIONS_START stem=%s target=%s preferred=%s",
        stem,
        shorten(req.target_dir, 1000),
        preferred_dimensions,
    )
    image_path = (req.image_paths or {}).get(stem)
    if not image_path:
        image_path = (req.image_paths or {}).get(Path(stem).stem)

    if not image_path:
        for folder in (req.target_dir, req.source_path):
            if folder and os.path.isdir(folder):
                image_path = find_image_path(folder, stem)
                if image_path:
                    break

    if image_path and os.path.exists(image_path):
        logger.info(
            "IMPORT_METADATA_START stem=%s image=%s",
            stem,
            shorten(image_path, 1500),
        )
        try:
            image_meta = read_metadata(
                image_path,
                raw_profile=req.image_raw_profile,
            )
            dimensions = _positive_dimensions(
                image_meta.get("width"), image_meta.get("height")
            )
            if dimensions:
                logger.info(
                    "IMPORT_DIMENSIONS_END stem=%s width=%s height=%s source=image "
                    "image=%s",
                    stem,
                    dimensions[0],
                    dimensions[1],
                    shorten(image_path, 1500),
                )
                return (*dimensions, image_path, False)
        except Exception as exc:
            logger.exception(
                "IMPORT_METADATA_ERROR stem=%s image=%s error=%s",
                stem,
                shorten(image_path, 1500),
                exc,
            )

    dimensions = _positive_dimensions(
        *(preferred_dimensions or (None, None))
    )
    if dimensions:
        logger.info(
            "IMPORT_DIMENSIONS_END stem=%s width=%s height=%s source=format_meta",
            stem,
            dimensions[0],
            dimensions[1],
        )
        return (*dimensions, image_path, False)

    dimensions = _positive_dimensions(
        existing_data.get("imageWidth"), existing_data.get("imageHeight")
    )
    if dimensions:
        logger.info(
            "IMPORT_DIMENSIONS_END stem=%s width=%s height=%s source=existing_json",
            stem,
            dimensions[0],
            dimensions[1],
        )
        return (*dimensions, image_path, False)

    logger.warning(
        "IMPORT_DIMENSIONS_FALLBACK stem=%s width=1024 height=1024 image=%s",
        stem,
        shorten(image_path, 1500),
    )
    return 1024, 1024, image_path, True


def _finalize_import_annotation(
    target_path: str,
    data: dict,
    stem: str,
    width: int,
    height: int,
    image_path: str | None = None,
    image_name: str | None = None,
):
    normalized_shapes, generated_ids, duplicate_ids = ensure_shape_ids(
        data.get("shapes", [])
    )
    data["shapes"] = normalized_shapes
    if generated_ids or duplicate_ids:
        logger.info(
            "IMPORT_IDS_NORMALIZED stem=%s generated=%d duplicates=%d",
            stem,
            generated_ids,
            duplicate_ids,
        )

    logger.info(
        "IMPORT_JSON_WRITE_START stem=%s path=%s shapes=%d dimensions=%sx%s",
        stem,
        shorten(target_path, 1500),
        len(data.get("shapes", [])) if isinstance(data.get("shapes"), list) else -1,
        width,
        height,
    )
    data["stem"] = stem
    data["imageWidth"] = width
    data["imageHeight"] = height
    if image_name and not data.get("imageNameMain"):
        data["imageNameMain"] = image_name
    elif image_path and not data.get("imageNameMain"):
        data["imageNameMain"] = _image_basename(image_path)
    _write_import_json_atomic(target_path, data)
    logger.info(
        "IMPORT_JSON_WRITE_END stem=%s path=%s",
        stem,
        shorten(target_path, 1500),
    )


@router.post("/import")
async def handle_import(req: ImportRequest):
    logger.info(
        "IMPORT_REQUEST format=%s strategy=%s source=%s target=%s stems=%d "
        "task_type=%s image_paths=%d extension=%s suffix=%s",
        req.format,
        req.merge_strategy,
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(req.stems),
        req.task_type or "-",
        len(req.image_paths or {}),
        req.extension or "-",
        req.custom_suffix or "-",
    )
    if not os.path.exists(req.target_dir):
        os.makedirs(req.target_dir, exist_ok=True)

    return await asyncio.to_thread(_run_import_in_worker, req, None)


async def _dispatch_import(req: ImportRequest, progress_callback=None):
    if req.task_type == "image_meta":
        return await import_from_image_meta(req, progress_callback)
    if req.format == "yolo":
        return await import_from_yolo(req, progress_callback)
    elif req.format == "coco":
        return await import_from_coco(req, progress_callback)
    # 🌟 新增的两种格式分发
    elif req.format == "multianno":
        return await import_from_multianno(req, progress_callback)
    elif req.format in ("images_only", "mask"):
        return await import_from_images_only(req, progress_callback)
    else:
        raise HTTPException(status_code=400, detail="不支持的导入格式")


def _run_import_in_worker(req: ImportRequest, progress_callback):
    """Run the existing async import implementation outside the API event loop."""

    return asyncio.run(_dispatch_import(req, progress_callback))


@router.post("/import/stream")
async def handle_import_stream(req: ImportRequest):
    """Import annotations with per-scene progress and periodic heartbeats."""

    logger.info(
        "IMPORT_STREAM_REQUEST format=%s strategy=%s task_type=%s source=%s target=%s stems=%d",
        req.format,
        req.merge_strategy,
        req.task_type or "-",
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(req.stems),
    )
    if not os.path.exists(req.target_dir):
        os.makedirs(req.target_dir, exist_ok=True)

    event_queue: asyncio.Queue = asyncio.Queue()
    loop = asyncio.get_running_loop()
    stream_end = object()

    def publish_progress(current: int, total: int, format_name: str, stem: str):
        event = {
            "type": "progress",
            "current": current,
            "total": total,
            "percent": int((current / total) * 100) if total else 100,
            "format": format_name,
            "stem": stem,
        }
        loop.call_soon_threadsafe(event_queue.put_nowait, event)

    async def run_worker():
        try:
            result = await asyncio.to_thread(
                _run_import_in_worker,
                req,
                publish_progress,
            )
            complete_event = {"type": "complete"}
            if isinstance(result, dict):
                complete_event.update(result)
            else:
                complete_event["result"] = result
            loop.call_soon_threadsafe(event_queue.put_nowait, complete_event)
        except asyncio.CancelledError:
            logger.warning("IMPORT_STREAM_WORKER_CANCELLED target=%s", shorten(req.target_dir, 1500))
            raise
        except Exception as exc:
            message = exc.detail if isinstance(exc, HTTPException) else str(exc)
            logger.exception(
                "IMPORT_STREAM_ERROR format=%s source=%s target=%s error=%s",
                req.format,
                shorten(req.source_path, 1500),
                shorten(req.target_dir, 1500),
                message,
            )
            loop.call_soon_threadsafe(
                event_queue.put_nowait,
                {"type": "error", "message": message or "Annotation import failed"},
            )
        finally:
            loop.call_soon_threadsafe(event_queue.put_nowait, stream_end)

    worker_task = asyncio.create_task(run_worker())

    async def event_stream():
        client_disconnected = False
        try:
            while True:
                try:
                    event = await asyncio.wait_for(event_queue.get(), timeout=5)
                except asyncio.TimeoutError:
                    # Keep proxies and the frontend health check from treating
                    # a slow image read as a dead backend.
                    yield json.dumps({"type": "heartbeat"}) + "\n"
                    continue

                if event is stream_end:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        except asyncio.CancelledError:
            client_disconnected = True
            logger.info(
                "IMPORT_STREAM_CLIENT_DISCONNECTED target=%s; worker continues",
                shorten(req.target_dir, 1500),
            )
            raise
        finally:
            # Keep a strong reference to the worker if the client closes the
            # stream. The import is intentionally allowed to finish so a
            # transient browser/network disconnect cannot leave half a merge.
            if client_disconnected and not worker_task.done():
                logger.info("IMPORT_STREAM_WORKER_ACTIVE_AFTER_DISCONNECT target=%s", shorten(req.target_dir, 1500))

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def import_from_yolo(req: ImportRequest, progress_callback=None):
    if not os.path.exists(req.source_path):
        raise HTTPException(status_code=404, detail="YOLO目录不存在")
    classes_map = []
    if req.classes_file and os.path.exists(req.classes_file):
        with open(req.classes_file, "r", encoding="utf-8") as f:
            classes_map = [line.strip() for line in f if line.strip()]

    # 多属性检测 (mdet):提供了属性配置文件时才启用属性行解析。
    attributes_map = _resolve_attributes_map(req.attributes_file)
    attribute_definitions = _build_attribute_definitions(attributes_map)
    if attributes_map:
        logger.info(
            "IMPORT_YOLO_ATTRIBUTES enabled na=%d names=%s",
            len(attributes_map),
            list(attributes_map.keys()),
        )

    imported_count = 0
    empty_json_count = 0
    missing_label_count = 0
    processed_stems = set()
    total_shapes = 0
    total_attribute_bboxes = 0
    total_attribute_dropped = 0
    dimension_fallback_count = 0
    # 使用 stems 列表按 {stem}{custom_suffix}{extension} 规则定位文件
    label_stems = [
        Path(f).stem
        for f in os.listdir(req.source_path)
        if f.endswith(".txt") and f != "classes.txt"
    ]
    if req.stems:
        stems = req.stems
    elif req.image_paths:
        stems = list(dict.fromkeys([*req.image_paths.keys(), *label_stems]))
    else:
        # 回退：扫描目录
        stems = label_stems

    logger.info(
        "IMPORT_YOLO_PLAN source=%s target=%s stems=%d label_files=%d strategy=%s",
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(stems),
        len(label_stems),
        req.merge_strategy,
    )

    for index, stem in enumerate(stems, start=1):
        scene_started = asyncio.get_running_loop().time()
        filename = f"{stem}{req.custom_suffix}{req.extension}" if req.extension else f"{stem}{req.custom_suffix}.txt"
        txt_path = os.path.join(req.source_path, filename)
        base_stem = stem
        target_json = os.path.join(req.target_dir, f"{base_stem}.json")
        logger.info(
            "IMPORT_SCENE_START format=YOLO index=%d/%d stem=%s label=%s target=%s",
            index,
            len(stems),
            stem,
            shorten(txt_path, 1500),
            shorten(target_json, 1500),
        )

        # YOLO 数据集允许通过“没有对应 txt 文件”表示负样本。
        # MultiAnno 则按场景保存原生 JSON，因此即使没有标签文件，也要为
        # 这个场景创建一个 shapes 为空的 JSON，避免前端加载时得到 404。
        label_file_exists = os.path.exists(txt_path)
        if not label_file_exists:
            missing_label_count += 1

        target_exists = os.path.exists(target_json)
        existing_data = _load_import_annotation(target_json)

        # 让 mirror 模式把所有项目场景视为已处理；即使某个场景没有
        # YOLO 标签文件，也会被写成空标注 JSON，而不是被后续清洗器误判。
        processed_stems.add(base_stem)

        if req.merge_strategy == "skip" and target_exists and existing_data.get("shapes"):
            logger.info(
                "IMPORT_SCENE_SKIP format=YOLO index=%d/%d stem=%s reason=existing_nonempty",
                index,
                len(stems),
                stem,
            )
            _report_import_progress(progress_callback, index, len(stems), "YOLO", stem)
            continue

        # YOLO 坐标是相对于原图宽高归一化的。优先读取前端传来的
        # 主视图真实图像路径，避免把 workspace 中不存在图像时的旧默认值
        # 1024x1024 写入标注 JSON。
        img_w, img_h, image_path, used_dimension_fallback = _resolve_import_dimensions(
            req, base_stem, existing_data
        )
        if used_dimension_fallback:
            dimension_fallback_count += 1

        if req.merge_strategy in ["overwrite", "mirror"]:
            existing_data["shapes"] = []

        new_shapes = []
        if label_file_exists:
            with open(txt_path, "r", encoding="utf-8") as f:
                lines = f.readlines()
            new_shapes, yolo_stats = yolo_to_shapes(
                lines, img_w, img_h, classes_map, attributes_map=attributes_map
            )
            total_attribute_bboxes += yolo_stats.get("imported_attribute_bboxes", 0)
            total_attribute_dropped += yolo_stats.get("attribute_dropped", 0)

        # 无论是否有有效目标，都落盘一个完整的原生 JSON。
        existing_data["shapes"].extend(new_shapes)
        _finalize_import_annotation(target_json, existing_data, base_stem, img_w, img_h, image_path)
        imported_count += 1
        total_shapes += len(new_shapes)
        if not existing_data["shapes"]:
            empty_json_count += 1
        logger.info(
            "IMPORT_SCENE_END format=YOLO index=%d/%d stem=%s labels=%d total_shapes=%d "
            "empty=%s dimensions=%sx%s dimension_source=%s duration_ms=%.1f",
            index,
            len(stems),
            stem,
            len(new_shapes),
            len(existing_data["shapes"]),
            not existing_data["shapes"],
            img_w,
            img_h,
            shorten(image_path, 1500) if image_path else "fallback/no-image",
            (asyncio.get_running_loop().time() - scene_started) * 1000,
        )
        _report_import_progress(progress_callback, index, len(stems), "YOLO", stem)

    cleaned_count = 0
    if req.merge_strategy == "mirror":
        cleaned_count = apply_mirror_cleanup(req.target_dir, processed_stems)

    logger.info(
        "IMPORT_YOLO_END imported=%d shapes=%d empty=%d missing_labels=%d "
        "dimension_fallback=%d mirror_cleaned=%d attribute_bboxes=%d attribute_dropped=%d",
        imported_count,
        total_shapes,
        empty_json_count,
        missing_label_count,
        dimension_fallback_count,
        cleaned_count,
        total_attribute_bboxes,
        total_attribute_dropped,
    )

    return {
        "status": "success",
        "message": f"成功合并导入 {imported_count} 个 YOLO 场景，其中 {empty_json_count} 个为空标注场景。",
        "format": "YOLO",
        "imported_count": imported_count,
        "shape_count": total_shapes,
        "empty_json_count": empty_json_count,
        "missing_label_count": missing_label_count,
        "dimension_fallback_count": dimension_fallback_count,
        "attribute_bbox_count": total_attribute_bboxes,
        "attribute_dropped_count": total_attribute_dropped,
        "attribute_definitions": attribute_definitions,
    }


async def import_from_coco(req: ImportRequest, progress_callback=None):
    if not os.path.exists(req.source_path) or not req.source_path.endswith(".json"):
        raise HTTPException(status_code=400, detail="COCO文件无效")
    with open(req.source_path, "r", encoding="utf-8") as f:
        coco_data = json.load(f)

    cat_map = {c["id"]: c["name"] for c in coco_data.get("categories", [])}
    img_info = {}
    coco_stem_map = {}
    for img in coco_data.get("images", []):
        raw_stem = Path(img["file_name"]).stem
        base_stem = raw_stem
        if req.custom_suffix and raw_stem.endswith(req.custom_suffix):
            base_stem = raw_stem[: -len(req.custom_suffix)]
        info = {
            "id": img["id"],
            "stem": base_stem,
            "raw_stem": raw_stem,
            "w": img.get("width"),
            "h": img.get("height"),
            "image_name": os.path.basename(str(img["file_name"])),
        }
        img_info[img["id"]] = info
        coco_stem_map.setdefault(base_stem, info)
        coco_stem_map.setdefault(raw_stem, info)

    grouped_anns = {}
    for ann in coco_data.get("annotations", []):
        grouped_anns.setdefault(ann["image_id"], []).append(ann)

    imported_count = 0
    empty_json_count = 0
    missing_source_count = 0
    dimension_fallback_count = 0
    processed_stems = set()
    total_shapes = 0
    if req.stems:
        stems = req.stems
    else:
        stems = []
        for info in img_info.values():
            if info["stem"] not in stems:
                stems.append(info["stem"])
        stems = list(dict.fromkeys([*(req.image_paths or {}).keys(), *stems]))

    logger.info(
        "IMPORT_COCO_PLAN source=%s target=%s stems=%d images=%d annotations=%d strategy=%s",
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(stems),
        len(img_info),
        len(coco_data.get("annotations", [])),
        req.merge_strategy,
    )

    for index, stem in enumerate(stems, start=1):
        scene_started = asyncio.get_running_loop().time()
        info = coco_stem_map.get(stem)
        base_stem = stem
        anns = grouped_anns.get(info["id"], []) if info else []
        if info is None:
            missing_source_count += 1
        target_json = os.path.join(req.target_dir, f"{base_stem}.json")
        logger.info(
            "IMPORT_SCENE_START format=COCO index=%d/%d stem=%s source_image=%s "
            "annotations=%d target=%s",
            index,
            len(stems),
            stem,
            info["image_name"] if info else "missing",
            len(anns),
            shorten(target_json, 1500),
        )

        target_exists = os.path.exists(target_json)
        existing_data = _load_import_annotation(target_json)
        processed_stems.add(base_stem)

        if req.merge_strategy == "skip" and target_exists and existing_data.get("shapes"):
            logger.info(
                "IMPORT_SCENE_SKIP format=COCO index=%d/%d stem=%s reason=existing_nonempty",
                index,
                len(stems),
                stem,
            )
            _report_import_progress(progress_callback, index, len(stems), "COCO", stem)
            continue
        if req.merge_strategy in ["overwrite", "mirror"]:
            existing_data["shapes"] = []

        scene_shape_count = 0
        for ann in anns:
            shape = coco_ann_to_shape(ann, cat_map, req.coco_mode)
            if shape:
                existing_data["shapes"].append(shape)
                scene_shape_count += 1

        preferred_dimensions = (info["w"], info["h"]) if info else None
        img_w, img_h, image_path, used_dimension_fallback = _resolve_import_dimensions(
            req, base_stem, existing_data, preferred_dimensions
        )
        if used_dimension_fallback:
            dimension_fallback_count += 1
        _finalize_import_annotation(
            target_json,
            existing_data,
            base_stem,
            img_w,
            img_h,
            image_path,
            info["image_name"] if info else None,
        )
        imported_count += 1
        total_shapes += scene_shape_count
        if not existing_data["shapes"]:
            empty_json_count += 1
        logger.info(
            "IMPORT_SCENE_END format=COCO index=%d/%d stem=%s new_shapes=%d total_shapes=%d "
            "empty=%s dimensions=%sx%s dimension_source=%s duration_ms=%.1f",
            index,
            len(stems),
            stem,
            scene_shape_count,
            len(existing_data["shapes"]),
            not existing_data["shapes"],
            img_w,
            img_h,
            shorten(image_path, 1500) if image_path else "fallback/no-image",
            (asyncio.get_running_loop().time() - scene_started) * 1000,
        )
        _report_import_progress(progress_callback, index, len(stems), "COCO", stem)

    cleaned_count = 0
    if req.merge_strategy == "mirror":
        cleaned_count = apply_mirror_cleanup(req.target_dir, processed_stems)

    logger.info(
        "IMPORT_COCO_END imported=%d shapes=%d empty=%d missing_source=%d "
        "dimension_fallback=%d mirror_cleaned=%d",
        imported_count,
        total_shapes,
        empty_json_count,
        missing_source_count,
        dimension_fallback_count,
        cleaned_count,
    )

    return {
        "status": "success",
        "message": f"成功合并导入 {imported_count} 个 COCO 场景，其中 {empty_json_count} 个为空标注场景。",
        "format": "COCO",
        "imported_count": imported_count,
        "shape_count": total_shapes,
        "empty_json_count": empty_json_count,
        "missing_source_count": missing_source_count,
        "dimension_fallback_count": dimension_fallback_count,
    }


# ==========================================
# 🌟 新增：导入 MultiAnno
# ==========================================
async def import_from_multianno(req: ImportRequest, progress_callback=None):
    """
    直接导入原生的 JSON 标注文件，重点在于处理冲突合并策略、ID去重、以及 Stem 校准
    """
    if not os.path.exists(req.source_path):
        raise HTTPException(status_code=404, detail="源目录不存在")

    # MultiAnno keeps its editable attribute schema beside the annotation
    # files. Honor an explicitly selected file first, then discover the
    # conventional attributes.yaml automatically so taxonomy and Object
    # Editor receive the same schema as the imported JSON shapes.
    attributes_file = req.attributes_file or _find_nearby_attribute_file(req.source_path)
    attributes_map = _resolve_attributes_map(attributes_file)
    attribute_definitions = _build_attribute_definitions(attributes_map)
    if attributes_map:
        logger.info(
            "IMPORT_MULTIANNOTATION_ATTRIBUTES enabled file=%s names=%s",
            shorten(attributes_file, 1500),
            list(attributes_map.keys()),
        )

    imported_count = 0
    empty_json_count = 0
    missing_source_count = 0
    dimension_fallback_count = 0
    total_shapes = 0
    processed_stems = set()

    # 使用 stems 列表按 {stem}{custom_suffix}.json 规则定位文件，同时兼容
    # .JSON 等大小写差异。未显式传入 stems 时，去掉文件名中实际存在的
    # custom_suffix，避免再次拼接后缀导致源文件找不到。
    source_stems = []
    source_file_lookup = {}
    for file_name in os.listdir(req.source_path):
        file_path = os.path.join(req.source_path, file_name)
        if not file_name.lower().endswith(".json") or not os.path.isfile(file_path):
            continue
        source_file_lookup[file_name.lower()] = file_path
        source_stem = Path(file_name).stem
        if req.custom_suffix and source_stem.endswith(req.custom_suffix):
            source_stem = source_stem[: -len(req.custom_suffix)]
        source_stems.append(source_stem)
    source_stems = list(dict.fromkeys(source_stems))
    if req.stems:
        stems = req.stems
    elif req.image_paths:
        stems = list(dict.fromkeys([*req.image_paths.keys(), *source_stems]))
    else:
        stems = source_stems

    logger.info(
        "IMPORT_MULTIANNOTATION_PLAN source=%s target=%s stems=%d source_jsons=%d strategy=%s",
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(stems),
        len(source_stems),
        req.merge_strategy,
    )

    for index, stem in enumerate(stems, start=1):
        scene_started = asyncio.get_running_loop().time()
        source_json_path = _find_multianno_source_file(
            req.source_path,
            stem,
            req.custom_suffix,
            req.extension or ".json",
            source_file_lookup,
        )
        base_stem = stem
        source_exists = os.path.exists(source_json_path)
        if not source_exists:
            missing_source_count += 1

        # 🌟 修正 3：目标路径必须是绝对纯净的 base_stem.json
        target_json_path = os.path.join(req.target_dir, f"{base_stem}.json")
        target_exists = os.path.exists(target_json_path)
        logger.info(
            "IMPORT_SCENE_START format=MultiAnno index=%d/%d stem=%s source=%s target=%s",
            index,
            len(stems),
            stem,
            shorten(source_json_path, 1500),
            shorten(target_json_path, 1500),
        )

        # 🌟 增加一道保险：防止用户把 source 和 target 选成同一个文件夹导致死循环追加
        if (
            os.path.abspath(source_json_path) == os.path.abspath(target_json_path)
            and req.merge_strategy == "append"
        ):
            processed_stems.add(base_stem)
            logger.info(
                "IMPORT_SCENE_SKIP format=MultiAnno index=%d/%d stem=%s reason=source_target_same_append",
                index,
                len(stems),
                stem,
            )
            _report_import_progress(progress_callback, index, len(stems), "MultiAnno", stem)
            continue

        # 1. 读取外部 JSON
        source_data = _load_import_annotation(source_json_path) if source_exists else {"shapes": []}

        # 2. 读取或初始化目标 JSON
        existing_data = _load_import_annotation(target_json_path)

        # 3. 冲突策略拦截
        processed_stems.add(base_stem)
        if req.merge_strategy == "skip" and target_exists and existing_data.get("shapes"):
            logger.info(
                "IMPORT_SCENE_SKIP format=MultiAnno index=%d/%d stem=%s reason=existing_nonempty",
                index,
                len(stems),
                stem,
            )
            _report_import_progress(progress_callback, index, len(stems), "MultiAnno", stem)
            continue
        if req.merge_strategy in ["overwrite", "mirror"]:
            existing_data["shapes"] = []

        # Preserve native root metadata such as imageMeta/GPS. Dimensions are
        # resolved from the actual image below and finalized afterwards.
        _merge_multianno_root_metadata(
            existing_data,
            source_data,
            req.merge_strategy,
        )

        # 4. 执行合并写入 (核心修复区)
        new_shapes = source_data.get("shapes", [])
        if not isinstance(new_shapes, list):
            new_shapes = []

        # Canonicalize existing shapes too.  This repairs append imports where
        # the target already contains legacy `trackId`/`trackID` fields.
        existing_data["shapes"] = [
            normalize_multianno_shape(shape)
            for shape in existing_data.get("shapes", [])
            if isinstance(shape, dict)
        ]

        # Append 模式下绝对不能直接 extend，必须遍历赋予新 ID。
        imported_shape_count = 0
        for shape in new_shapes:
            if not isinstance(shape, dict):
                continue
            normalized_shape = normalize_multianno_shape(shape)
            normalized_shape["id"] = str(uuid.uuid4())
            normalized_shape["stem"] = base_stem
            existing_data["shapes"].append(normalized_shape)
            imported_shape_count += 1

        preferred_dimensions = (
            source_data.get("imageWidth"),
            source_data.get("imageHeight"),
        )
        img_w, img_h, image_path, used_dimension_fallback = _resolve_import_dimensions(
            req, base_stem, existing_data, preferred_dimensions
        )
        if used_dimension_fallback:
            dimension_fallback_count += 1
        _finalize_import_annotation(
            target_json_path,
            existing_data,
            base_stem,
            img_w,
            img_h,
            image_path,
            source_data.get("imageNameMain"),
        )
        imported_count += 1
        total_shapes += imported_shape_count
        if not existing_data["shapes"]:
            empty_json_count += 1
        logger.info(
            "IMPORT_SCENE_END format=MultiAnno index=%d/%d stem=%s new_shapes=%d "
            "total_shapes=%d empty=%s dimensions=%sx%s dimension_source=%s duration_ms=%.1f",
            index,
            len(stems),
            stem,
            imported_shape_count,
            len(existing_data["shapes"]),
            not existing_data["shapes"],
            img_w,
            img_h,
            shorten(image_path, 1500) if image_path else "fallback/no-image",
            (asyncio.get_running_loop().time() - scene_started) * 1000,
        )
        _report_import_progress(progress_callback, index, len(stems), "MultiAnno", stem)

    cleaned_count = 0
    if req.merge_strategy == "mirror":
        cleaned_count = apply_mirror_cleanup(req.target_dir, processed_stems)

    logger.info(
        "IMPORT_MULTIANNOTATION_END imported=%d shapes=%d empty=%d missing_source=%d "
        "dimension_fallback=%d mirror_cleaned=%d",
        imported_count,
        total_shapes,
        empty_json_count,
        missing_source_count,
        dimension_fallback_count,
        cleaned_count,
    )

    # 🌟 修改：返回信息中带上清理数量
    msg = f"成功合并导入 {imported_count} 个 MultiAnno 场景，其中 {empty_json_count} 个为空标注场景。"
    if req.merge_strategy == "mirror":
        msg += f" 镜像清理了 {cleaned_count} 个场景。"

    return {
        "status": "success",
        "message": msg,
        "format": "MultiAnno",
        "imported_count": imported_count,
        "shape_count": total_shapes,
        "empty_json_count": empty_json_count,
        "missing_source_count": missing_source_count,
        "dimension_fallback_count": dimension_fallback_count,
        "attribute_definitions": attribute_definitions,
        "attribute_source": attributes_file or "",
    }


# ==========================================
# 导入图像元数据 (Image Meta)
# ==========================================
def _write_import_json_atomic(path: str, data: dict):
    """Write an import result without leaving a partially written JSON file."""
    temp_path = f"{path}.tmp-{uuid.uuid4().hex}"
    try:
        with open(temp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                logger.warning(
                    "IMPORT_IMAGE_META_TEMP_REMOVE_FAILED path=%s",
                    shorten(temp_path, 1500),
                )


async def import_from_image_meta(req: ImportRequest, progress_callback=None):
    """Import one image-keyed JSON into each scene's MultiAnno JSON.

    The source shape is intentionally different from the normal MultiAnno
    folder import: one JSON file contains ``{image_name: metadata}`` records.
    Each record is copied verbatim to the corresponding scene JSON under the
    ``imageMeta`` field. Existing ``shapes`` and other annotation metadata are
    preserved. Mirror only removes stale ``imageMeta`` fields; it never deletes
    annotations or annotation files.
    """
    if req.merge_strategy != "mirror":
        raise HTTPException(
            status_code=400,
            detail="Image Meta import only supports the mirror merge strategy",
        )

    source_path = os.path.abspath(os.path.expanduser(req.source_path))
    if not os.path.isfile(source_path):
        raise HTTPException(status_code=404, detail="Image Meta JSON file does not exist")
    if Path(source_path).suffix.lower() != ".json":
        raise HTTPException(status_code=400, detail="Image Meta source must be a .json file")

    try:
        with open(source_path, "r", encoding="utf-8-sig") as f:
            source_records = json.load(f)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid Image Meta JSON: {exc}") from exc
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"Cannot read Image Meta JSON: {exc}") from exc

    if not isinstance(source_records, dict):
        raise HTTPException(
            status_code=400,
            detail="Image Meta JSON must be an object keyed by image file name",
        )

    records = list(source_records.items())
    total_records = len(records)
    imported_count = 0
    updated_count = 0
    created_count = 0
    invalid_count = 0
    removed_count = 0
    processed_stems: set[str] = set()

    logger.info(
        "IMPORT_IMAGE_META_PLAN source=%s target=%s records=%d strategy=%s",
        shorten(source_path, 1500),
        shorten(req.target_dir, 1500),
        total_records,
        req.merge_strategy,
    )

    for index, (image_name, metadata) in enumerate(records, start=1):
        image_name = str(image_name or "").strip()
        image_basename = _image_basename(image_name)
        stem = Path(image_basename).stem

        if not image_name or not stem or not isinstance(metadata, dict):
            invalid_count += 1
            logger.warning(
                "IMPORT_IMAGE_META_SKIP index=%d/%d image=%s reason=invalid_record",
                index,
                total_records,
                shorten(image_name, 500),
            )
            _report_import_progress(
                progress_callback,
                index,
                total_records,
                "Image Meta",
                stem or image_name,
            )
            continue

        target_json_path = os.path.join(req.target_dir, f"{stem}.json")
        target_exists = os.path.isfile(target_json_path)
        if target_exists:
            try:
                with open(target_json_path, "r", encoding="utf-8") as f:
                    target_data = json.load(f)
                if not isinstance(target_data, dict):
                    raise ValueError("target JSON root is not an object")
            except Exception as exc:
                logger.exception(
                    "IMPORT_IMAGE_META_TARGET_READ_ERROR stem=%s path=%s error=%s",
                    stem,
                    shorten(target_json_path, 1500),
                    exc,
                )
                raise HTTPException(
                    status_code=400,
                    detail=f"Cannot read target annotation JSON for {stem}: {exc}",
                ) from exc
        else:
            target_data = {"shapes": []}

        # Copy the record as-is. The source key remains represented by the
        # existing MultiAnno imageNameMain field, while every source property
        # (GPS, UTC, height, heading, etc.) stays under imageMeta.
        target_data["imageMeta"] = dict(metadata)
        target_data.setdefault("stem", stem)
        target_data.setdefault("imageNameMain", image_basename)
        if not isinstance(target_data.get("shapes"), list):
            target_data["shapes"] = []

        _write_import_json_atomic(target_json_path, target_data)
        processed_stems.add(stem)
        imported_count += 1
        if target_exists:
            updated_count += 1
        else:
            created_count += 1

        logger.info(
            "IMPORT_IMAGE_META_WRITE index=%d/%d stem=%s image=%s target=%s fields=%d existed=%s",
            index,
            total_records,
            stem,
            image_basename,
            shorten(target_json_path, 1500),
            len(metadata),
            target_exists,
        )
        _report_import_progress(
            progress_callback,
            index,
            total_records,
            "Image Meta",
            stem,
        )

    # Mirror applies only to the imported metadata field. Existing annotation
    # shapes and unrelated JSON files are deliberately left untouched.
    for file_name in os.listdir(req.target_dir):
        if not file_name.lower().endswith(".json"):
            continue
        stem = Path(file_name).stem
        if stem in processed_stems:
            continue
        target_json_path = os.path.join(req.target_dir, file_name)
        try:
            with open(target_json_path, "r", encoding="utf-8") as f:
                target_data = json.load(f)
            if not isinstance(target_data, dict):
                continue
            removed_fields = False
            for field_name in ("imageMeta", "image_meta"):
                if field_name in target_data:
                    target_data.pop(field_name, None)
                    removed_fields = True
            if removed_fields:
                _write_import_json_atomic(target_json_path, target_data)
                removed_count += 1
                logger.info(
                    "IMPORT_IMAGE_META_MIRROR_REMOVE stem=%s target=%s",
                    stem,
                    shorten(target_json_path, 1500),
                )
        except (OSError, json.JSONDecodeError):
            logger.warning(
                "IMPORT_IMAGE_META_MIRROR_SKIP path=%s",
                shorten(target_json_path, 1500),
            )

    logger.info(
        "IMPORT_IMAGE_META_END records=%d updated=%d created=%d invalid=%d removed=%d",
        imported_count,
        updated_count,
        created_count,
        invalid_count,
        removed_count,
    )
    return {
        "status": "success",
        "message": f"Imported image metadata for {imported_count} images.",
        "format": "Image Meta",
        "imported_count": imported_count,
        "shape_count": 0,
        "record_count": imported_count,
        "updated_count": updated_count,
        "created_count": created_count,
        "files_written": updated_count + created_count,
        "invalid_count": invalid_count,
        "metadata_removed_count": removed_count,
        "metadata_source": source_path,
    }


# ==========================================
# 🌟 新增：导入纯图像 (Semantic Mask 逆向解析)
# ==========================================
async def import_from_images_only(req: ImportRequest, progress_callback=None):
    """
    从灰度掩码图像中提取多边形
    """
    if not os.path.exists(req.source_path):
        raise HTTPException(status_code=404, detail="源目录不存在")

    # 掩码图中的像素值(0,1,2...)需要依赖 classes.txt 还原为真实的 Label 名称
    classes_map = []
    if req.classes_file and os.path.exists(req.classes_file):
        with open(req.classes_file, "r", encoding="utf-8") as f:
            classes_map = [line.strip() for line in f if line.strip()]

    if not classes_map:
        raise HTTPException(
            status_code=400, detail="导入掩码图必须提供有效的 classes.txt"
        )

    valid_exts = (".png", ".tif", ".bmp", ".jpg", ".jpeg")
    imported_count = 0
    empty_json_count = 0
    missing_source_count = 0
    dimension_fallback_count = 0
    total_shapes = 0
    processed_stems = set()

    # 使用 stems 列表按 {stem}{custom_suffix}{ext} 规则定位文件
    source_stems = [
        Path(f).stem for f in os.listdir(req.source_path)
        if f.lower().endswith(valid_exts)
    ]
    if req.stems:
        stems = req.stems
    elif req.image_paths:
        stems = list(dict.fromkeys([*req.image_paths.keys(), *source_stems]))
    else:
        stems = source_stems

    logger.info(
        "IMPORT_MASK_PLAN source=%s target=%s stems=%d source_masks=%d strategy=%s",
        shorten(req.source_path, 1500),
        shorten(req.target_dir, 1500),
        len(stems),
        len(source_stems),
        req.merge_strategy,
    )

    for index, stem in enumerate(stems, start=1):
        scene_started = asyncio.get_running_loop().time()
        # 尝试所有有效扩展名
        mask_path = None
        base_stem = stem
        for ext in valid_exts:
            candidate = os.path.join(req.source_path, f"{stem}{req.custom_suffix}{ext}")
            if os.path.exists(candidate):
                mask_path = candidate
                break
        target_json_path = os.path.join(req.target_dir, f"{base_stem}.json")
        target_exists = os.path.exists(target_json_path)
        logger.info(
            "IMPORT_SCENE_START format=Mask index=%d/%d stem=%s mask=%s target=%s",
            index,
            len(stems),
            stem,
            shorten(mask_path, 1500) if mask_path else "missing",
            shorten(target_json_path, 1500),
        )
        if mask_path is None:
            missing_source_count += 1

        # 读取或初始化目标 JSON
        existing_data = _load_import_annotation(target_json_path)

        # 冲突策略拦截
        processed_stems.add(base_stem)
        if req.merge_strategy == "skip" and target_exists and existing_data.get("shapes"):
            logger.info(
                "IMPORT_SCENE_SKIP format=Mask index=%d/%d stem=%s reason=existing_nonempty",
                index,
                len(stems),
                stem,
            )
            _report_import_progress(progress_callback, index, len(stems), "Mask", stem)
            continue
        if req.merge_strategy in ["overwrite", "mirror"]:
            existing_data["shapes"] = []

        # 有掩码时先解析；没有掩码时按无标注场景处理。
        new_shapes = []
        preferred_dimensions = None
        if mask_path:
            new_shapes, _, mask_w, mask_h = mask_to_shapes(
                mask_path, classes_map, import_zero_class=req.import_zero_class
            )
            preferred_dimensions = (mask_w, mask_h)
        existing_data["shapes"].extend(new_shapes)

        img_w, img_h, image_path, used_dimension_fallback = _resolve_import_dimensions(
            req, base_stem, existing_data, preferred_dimensions
        )
        if used_dimension_fallback:
            dimension_fallback_count += 1
        _finalize_import_annotation(
            target_json_path,
            existing_data,
            base_stem,
            img_w,
            img_h,
            image_path,
        )
        total_shapes += len(new_shapes)
        imported_count += 1
        if not existing_data["shapes"]:
            empty_json_count += 1
        logger.info(
            "IMPORT_SCENE_END format=Mask index=%d/%d stem=%s new_shapes=%d "
            "total_shapes=%d empty=%s dimensions=%sx%s dimension_source=%s duration_ms=%.1f",
            index,
            len(stems),
            stem,
            len(new_shapes),
            len(existing_data["shapes"]),
            not existing_data["shapes"],
            img_w,
            img_h,
            shorten(image_path, 1500) if image_path else "fallback/no-image",
            (asyncio.get_running_loop().time() - scene_started) * 1000,
        )
        _report_import_progress(progress_callback, index, len(stems), "Mask", stem)

    cleaned_count = 0
    if req.merge_strategy == "mirror":
        cleaned_count = apply_mirror_cleanup(req.target_dir, processed_stems)

    logger.info(
        "IMPORT_MASK_END imported=%d shapes=%d empty=%d missing_source=%d "
        "dimension_fallback=%d mirror_cleaned=%d",
        imported_count,
        total_shapes,
        empty_json_count,
        missing_source_count,
        dimension_fallback_count,
        cleaned_count,
    )

    # 🌟 修改：返回信息中带上清理数量
    msg = f"成功逆向提取并导入 {imported_count} 个掩码场景，其中 {empty_json_count} 个为空标注场景。"
    if req.merge_strategy == "mirror":
        msg += f" 镜像清理了 {cleaned_count} 个场景。"

    return {
        "status": "success",
        "message": msg,
        "format": "Mask",
        "imported_count": imported_count,
        "shape_count": total_shapes,
        "empty_json_count": empty_json_count,
        "missing_source_count": missing_source_count,
        "dimension_fallback_count": dimension_fallback_count,
    }


async def export_dataset(req: ExportRequest):
    reporter = ExportReporter(req.target_dir, req.generate_report)
    attributes_map = _resolve_attributes_map(
        req.attributes_file, for_export=True, export_attributes=_mdet_export_enabled(req)
    )

    stems = req.stems
    if not stems or len(stems) == 0:
        raise HTTPException(status_code=400, detail="未找到任何场景")

    source_dir = req.source_dirs[0]

    # 1. 随机分割
    random.seed(req.random_seed)
    shuffled = sorted(stems)
    random.shuffle(shuffled)

    n_train = int(len(shuffled) * req.split.get("train", 80) / 100)
    n_val = int(len(shuffled) * req.split.get("val", 15) / 100)

    train_stems = shuffled[:n_train]
    val_stems = shuffled[n_train : n_train + n_val]
    test_stems = shuffled[n_train + n_val :]

    # 2. 创建目录（平层，不分子文件夹）
    _prepare_dataset_target_dir(req)

    anno_dir = os.path.join(req.target_dir, req.anno_subdir)
    os.makedirs(anno_dir, exist_ok=True)
    for vc in req.view_configs:
        d = os.path.join(req.target_dir, vc.subdir)
        os.makedirs(d, exist_ok=True)

    # 3. 导出标注 + 复制图像
    exported_count = 0
    for stem in stems:
        if stem not in shuffled:
            continue
        result_yolo = ma_to_yolo(
            os.path.join(source_dir, f"{stem}.json"),
            os.path.join(anno_dir, f"{stem}{req.custom_suffix}{req.extension}"),
            req.selected_classes,
            req.allowed_shapes,
            req.task_type,
            include_empty=req.include_unlabeled_images,
            attributes_map=attributes_map,
            include_attributes=_mdet_export_enabled(req),
        )
        exported_count += int(result_yolo)

        _copy_images_for_stem(stem, req.view_configs, req.target_dir)

    # 4. 生成 split 文件
    _write_split_files(
        req.target_dir, req.split_files, train_stems, val_stems, test_stems,
        req.split_content_mode, req.view_configs,
    )

    # 5. classes.txt（保存到导出目录的上一级，并带时间戳）
    classes_file = _write_yolo_classes_file(req.target_dir, req.selected_classes)

    # attributes.yaml (多属性导出配套)
    _write_attribute_config_file(req.target_dir, attributes_map)

    reporter.save_report(req.task_type, req.format)

    return {
        "status": "success",
        "message": f"Dataset: 导出 {exported_count} 个场景",
        "split": {
            "train": len(train_stems),
            "val": len(val_stems),
            "test": len(test_stems),
        },
        "classes_file": classes_file,
    }


def _copy_images_for_stem(stem, view_configs, target_dir):
    """复制源图像到目标目录"""
    for vc in view_configs:
        dst_dir = os.path.join(target_dir, vc.subdir)
        os.makedirs(dst_dir, exist_ok=True)

        src_suffix = vc.source_suffix
        src_ext = vc.source_extension
        src_dir = vc.folder_path

        out_suffix = vc.suffix
        out_ext = vc.extension

        normalized_src_ext = src_ext if str(src_ext).startswith(".") else f".{src_ext}"
        src_img_path = os.path.join(src_dir, f"{stem}{src_suffix}{normalized_src_ext}")
        if not os.path.exists(src_img_path):
            src_img_path = find_image_path(src_dir, f"{stem}{src_suffix}{normalized_src_ext}") or ""
        if not out_ext:
            out_ext = ".jpg" if is_raw_image(src_img_path) else normalized_src_ext
        if not str(out_ext).startswith("."):
            out_ext = f".{out_ext}"
        if is_raw_image(src_img_path) and str(out_ext).lower() in RAW_IMAGE_EXTS:
            out_ext = ".jpg"
        out_img_path = os.path.join(dst_dir, f"{stem}{out_suffix}{out_ext}")

        if not os.path.exists(src_img_path):
            logger.warning(
                "EXPORT_IMAGE_MISSING stem=%s source=%s",
                stem,
                shorten(src_img_path, 1500),
            )
            continue

        try:
            if is_raw_image(src_img_path):
                img = read_for_export(
                    src_img_path,
                    bands=vc.bands,
                    raw_profile=getattr(vc, "raw_profile", None),
                )
            else:
                img = io.imread(src_img_path)
            if img is None:
                continue
            h, w = img.shape[:2]
            bands = vc.bands
            if (not is_raw_image(src_img_path)) and len(img.shape) > 2 and img.shape[2] != len(bands):
                selected = [b - 1 for b in bands]
                img = img[:, :, selected]

            crop = vc.crop
            crop_t, crop_r, crop_b, crop_l = (
                crop.get("t", 0),
                crop.get("r", 0),
                crop.get("b", 0),
                crop.get("l", 0),
            )
            if sum([crop_t, crop_r, crop_b, crop_l]) != 0:
                t = int(h * crop_t / 100)
                b = int(h * crop_b / 100)
                l = int(w * crop_l / 100)
                r = int(w * crop_r / 100)

                if t > 0 and r > 0 and b < h and l < w:
                    img = img[t:b, l:r]

            transform = vc.transform
            scale_x = transform.get("scaleX", 1.0)
            scale_y = transform.get("scaleY", 1.0)
            if scale_x != 1.0 or scale_y != 1.0:
                if (
                    scale_x > 0
                    and scale_y > 0
                    and not np.isnan(scale_x)
                    and not np.isnan(scale_y)
                ):
                    h, w = img.shape[:2]
                    new_h = int(h * scale_y)
                    new_w = int(w * scale_x)
                    if new_h > 0 and new_w > 0:
                        img = resize(
                            img, (new_h, new_w), preserve_range=True, anti_aliasing=True
                        ).astype(img.dtype)

            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                os.makedirs(os.path.dirname(out_img_path), exist_ok=True)
                io.imsave(out_img_path, img, check_contrast=False)

        except Exception as e:
            logger.exception(
                "EXPORT_IMAGE_COPY_ERROR path=%s error=%s",
                shorten(src_img_path, 1500),
                e,
            )


def _write_split_files(target_dir, split_files, train, val, test, split_content_mode=None, view_configs=None):
    """生成 train.txt, val.txt, test.txt"""
    effective_mode = split_content_mode
    if effective_mode is None:
        effective_mode = "main_view" if view_configs and len(view_configs) == 1 else "stem"

    if effective_mode == "main_view" and view_configs:
        main_vc = next((vc for vc in view_configs if vc.is_main), view_configs[0])
        main_suffix = getattr(main_vc, "suffix", "")
        main_ext = getattr(main_vc, "extension", ".jpg")
        train = [f"{s}{main_suffix}{main_ext}" for s in train]
        val = [f"{s}{main_suffix}{main_ext}" for s in val]
        test = [f"{s}{main_suffix}{main_ext}" for s in test]

    subsets = {
        split_files.get("train", "train.txt"): train,
        split_files.get("val", "val.txt"): val,
        split_files.get("test", "test.txt"): test,
    }
    for filename, stems in subsets.items():
        if not stems:
            continue
        with open(os.path.join(target_dir, filename), "w") as f:
            f.write("\n".join(stems))
