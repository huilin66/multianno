import os
import platform
import tempfile
from typing import List

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from models import MkdirRequest
from utils.logging_config import get_logger, shorten

router = APIRouter(prefix="/api/fs", tags=["FileSystem"])
logger = get_logger("filesystem")


@router.post("/check-workspace-writable")
def check_workspace_writable(path: str = Query(...)):
    if not os.path.isdir(path):
        raise HTTPException(status_code=404, detail="Workspace directory does not exist")
    try:
        with tempfile.TemporaryFile(dir=path) as probe:
            probe.write(b"workspace check")
            probe.flush()
    except OSError as error:
        logger.warning("WORKSPACE_WRITE_CHECK_FAILED path=%s", shorten(path))
        raise HTTPException(status_code=403, detail="Workspace directory is not writable") from error
    return {"writable": True}


@router.get("/dir_status")
def get_directory_status(path: str = Query("")):
    """Return lightweight safety info for a user-selected output directory."""
    logger.info("DIR_STATUS_START path=%s", shorten(path, 1500))
    if not path:
        logger.warning("DIR_STATUS_INVALID empty_path")
        raise HTTPException(status_code=400, detail="路径不能为空")

    abs_path = os.path.abspath(path)
    if not os.path.exists(abs_path):
        logger.info("DIR_STATUS_END path=%s exists=False", shorten(abs_path, 1500))
        return {
            "exists": False,
            "is_dir": False,
            "is_empty": True,
            "entry_count": 0,
            "sample_entries": [],
            "path": abs_path.replace("\\", "/"),
        }

    if not os.path.isdir(abs_path):
        logger.info("DIR_STATUS_END path=%s is_dir=False", shorten(abs_path, 1500))
        return {
            "exists": True,
            "is_dir": False,
            "is_empty": False,
            "entry_count": 1,
            "sample_entries": [os.path.basename(abs_path)],
            "path": abs_path.replace("\\", "/"),
        }

    try:
        sample_entries = []
        entry_count = 0
        with os.scandir(abs_path) as it:
            for entry in it:
                entry_count += 1
                if len(sample_entries) < 5:
                    sample_entries.append(entry.name)

        result = {
            "exists": True,
            "is_dir": True,
            "is_empty": entry_count == 0,
            "entry_count": entry_count,
            "sample_entries": sample_entries,
            "path": abs_path.replace("\\", "/"),
        }
        logger.info(
            "DIR_STATUS_END path=%s is_dir=True entries=%d",
            shorten(abs_path, 1500),
            entry_count,
        )
        return result
    except PermissionError:
        logger.exception("DIR_STATUS_PERMISSION_ERROR path=%s", shorten(abs_path, 1500))
        raise HTTPException(status_code=403, detail="没有权限访问该文件夹")
    except Exception as e:
        logger.exception("DIR_STATUS_ERROR path=%s error=%s", shorten(abs_path, 1500), e)
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/explore")
def explore_file_system(
    path: str = Query(""),
    history: List[str] = Query(default=[]),  # 🌟 新增：接收前端传来的历史记录
):
    logger.info("EXPLORE_START path=%s history=%d", shorten(path, 1500), len(history))
    # 1. 如果路径为空，返回系统盘符 + 前端传来的历史记录
    if not path:
        items = []
        if platform.system() == "Windows":
            import ctypes
            import string

            # A. 扫描本地盘符 (极其快速且安全，瞬间返回，绝不卡死)
            drives = []
            bitmask = ctypes.windll.kernel32.GetLogicalDrives()
            for i, letter in enumerate(string.ascii_uppercase):
                if bitmask & (1 << i):
                    drives.append(f"{letter}:/")

            for d in drives:
                # 🌟 改动：name 只传盘符，增加 tag="drive"
                items.append(
                    {"name": f"{d[0]}:", "path": d, "type": "dir", "tag": "drive"}
                )

            # B. 🌟 注入前端传来的历史记录
            seen = set()
            for h_path in history:
                if h_path and h_path not in seen and os.path.exists(h_path):
                    seen.add(h_path)
                    items.append(
                        {
                            # 🌟 改动：name 只传路径，增加 tag="history"
                            "name": h_path,
                            "path": h_path.replace("\\", "/"),
                            "type": "dir",
                            "tag": "history",
                        }
                    )
        else:
            path = "/"

        logger.info("EXPLORE_END path=<root> items=%d", len(items))
        return {"current_path": "", "parent_path": "", "items": items}
    # 2. 规范化路径
    try:
        path = os.path.abspath(path)
        parent_path = os.path.dirname(path)

        items = []
        # 使用 scandir 高效遍历目录
        with os.scandir(path) as it:
            for entry in it:
                # 过滤掉隐藏文件和系统文件 (以 . 开头的文件)
                if entry.name.startswith("."):
                    continue

                is_dir = entry.is_dir()
                items.append(
                    {
                        "name": entry.name,
                        "path": entry.path.replace("\\", "/"),  # 统一使用正斜杠
                        "type": "dir" if is_dir else "file",
                    }
                )

    except PermissionError:
        logger.exception("EXPLORE_PERMISSION_ERROR path=%s", shorten(path, 1500))
        return JSONResponse(
            status_code=403,
            content={"error": "Permission Denied (没有权限访问该文件夹)"},
        )
    except FileNotFoundError:
        logger.exception("EXPLORE_NOT_FOUND path=%s", shorten(path, 1500))
        return JSONResponse(
            status_code=404, content={"error": "Path not found (路径不存在)"}
        )
    except Exception as e:
        logger.exception("EXPLORE_ERROR path=%s error=%s", shorten(path, 1500), e)
        return JSONResponse(status_code=500, content={"error": str(e)})

    # 3. 排序：文件夹排在前面，然后再按字母顺序排
    items.sort(key=lambda x: (x["type"] != "dir", x["name"].lower()))

    logger.info("EXPLORE_END path=%s items=%d", shorten(path, 1500), len(items))

    return {
        "current_path": path.replace("\\", "/"),
        "parent_path": parent_path.replace("\\", "/"),
        "items": items,
    }


# 根据你的项目情况，把这个路由加到对应的 APIRouter 下
@router.post("/mkdir")
async def make_directory(req: MkdirRequest):
    """在指定路径下新建文件夹"""
    # 安全检查：防止目录穿越漏洞 (例如 name 传了 "../../../etc")
    safe_name = os.path.basename(req.name)
    target_dir = os.path.join(req.path, safe_name)
    logger.info(
        "MKDIR_START parent=%s name=%s target=%s",
        shorten(req.path, 1500),
        req.name,
        shorten(target_dir, 1500),
    )

    try:
        os.makedirs(target_dir, exist_ok=True)
        logger.info("MKDIR_END target=%s", shorten(target_dir, 1500))
        return {"status": "success", "path": target_dir}
    except PermissionError:
        logger.exception("MKDIR_PERMISSION_ERROR target=%s", shorten(target_dir, 1500))
        raise HTTPException(status_code=403, detail="没有权限在此目录创建文件夹")
    except Exception as e:
        logger.exception("MKDIR_ERROR target=%s error=%s", shorten(target_dir, 1500), e)
        raise HTTPException(status_code=400, detail=str(e))
