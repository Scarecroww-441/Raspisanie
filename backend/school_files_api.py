from __future__ import annotations

import json
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend._paths import service_backup_dir, writable_base
from backend.db import (
    DEFAULT_MAX_LESSONS_1,
    DEFAULT_MAX_LESSONS_2,
    DEFAULT_STUDY_DAYS,
    DBConnection,
    SchoolIntegrityError,
    check_db_integrity,
    init_db,
    read_school_settings,
    write_school_settings,
)

CONFIG_PATH = writable_base() / "config.json"
MAX_RECENT = 5


_ALLOWED_SOLVE_TIMES = (15, 30, 60, 120, 300, 600, 900)
_DEFAULT_SOLVE_TIME = 900

# А15: режим решателя (пресет лимита + остановки) и флаг «расставлять кабинеты».
_ALLOWED_SOLVE_MODES = ("fast", "balance", "quality")
_DEFAULT_SOLVE_MODE = "quality"
_DEFAULT_SOLVE_ROOMS = True


class SchoolFilesMixin:
    """Mixin for school files, recents, backups, and school settings."""

    current_school_path: Optional[str] = None
    _webview_window: Any = None

    def set_window(self, window: Any) -> None:
        self._webview_window = window

    def pick_open_school_file(self) -> str:
        if self._webview_window is None or not hasattr(self._webview_window, "create_file_dialog"):
            return ""
        import webview

        result = self._webview_window.create_file_dialog(
            webview.OPEN_DIALOG,
            allow_multiple=False,
            file_types=("Файлы школ (*.school)", "All files (*.*)"),
        )
        if not result:
            return ""
        first = result[0] if isinstance(result, (list, tuple)) else result
        return str(first or "")

    def pick_save_new_school_file(self, suggested_name: str = "Школа.school") -> str:
        if self._webview_window is None or not hasattr(self._webview_window, "create_file_dialog"):
            return ""
        import webview

        result = self._webview_window.create_file_dialog(
            webview.SAVE_DIALOG,
            save_filename=str(suggested_name or "Школа.school"),
            file_types=("Файлы школ (*.school)", "All files (*.*)"),
        )
        if not result:
            return ""
        first = result[0] if isinstance(result, (list, tuple)) else result
        return str(first or "")

    def pick_save_school_copy_file(self, suggested_name: str = "Школа (копия).school") -> str:
        return self.pick_save_new_school_file(suggested_name=suggested_name)

    def _load_app_config(self) -> Dict[str, Any]:
        if not CONFIG_PATH.exists():
            return {"recent": [], "cp_sat_max_time": _DEFAULT_SOLVE_TIME,
                    "solve_mode": _DEFAULT_SOLVE_MODE, "solve_with_rooms": _DEFAULT_SOLVE_ROOMS}
        try:
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("recent"), list):
                out: Dict[str, Any] = {"recent": data["recent"][:MAX_RECENT]}
                v = data.get("cp_sat_max_time")
                if v in _ALLOWED_SOLVE_TIMES:
                    out["cp_sat_max_time"] = int(v)
                else:
                    out["cp_sat_max_time"] = _DEFAULT_SOLVE_TIME
                vm = data.get("solve_mode")
                out["solve_mode"] = vm if vm in _ALLOWED_SOLVE_MODES else _DEFAULT_SOLVE_MODE
                vr = data.get("solve_with_rooms")
                out["solve_with_rooms"] = bool(vr) if isinstance(vr, bool) else _DEFAULT_SOLVE_ROOMS
                return out
        except Exception:
            pass
        return {"recent": [], "cp_sat_max_time": _DEFAULT_SOLVE_TIME,
                "solve_mode": _DEFAULT_SOLVE_MODE, "solve_with_rooms": _DEFAULT_SOLVE_ROOMS}

    def _save_app_config(self, cfg: Dict[str, Any]) -> None:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        payload: Dict[str, Any] = {"recent": (cfg.get("recent") or [])[:MAX_RECENT]}
        v = cfg.get("cp_sat_max_time")
        if v in _ALLOWED_SOLVE_TIMES:
            payload["cp_sat_max_time"] = int(v)
        vm = cfg.get("solve_mode")
        payload["solve_mode"] = vm if vm in _ALLOWED_SOLVE_MODES else _DEFAULT_SOLVE_MODE
        vr = cfg.get("solve_with_rooms")
        payload["solve_with_rooms"] = bool(vr) if isinstance(vr, bool) else _DEFAULT_SOLVE_ROOMS
        CONFIG_PATH.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def get_solve_time_limit(self) -> int:
        """А10: лимит времени CP-SAT из настроек приложения (15/30/60/120/300/600/900, по умолчанию 900 — замер Титаника +15%)."""
        cfg = self._load_app_config()
        v = cfg.get("cp_sat_max_time")
        return int(v) if v in _ALLOWED_SOLVE_TIMES else _DEFAULT_SOLVE_TIME

    def set_solve_time_limit(self, value: int) -> Dict[str, Any]:
        """А10: сохранить лимит времени CP-SAT в настройки приложения (переживает перезапуск)."""
        try:
            v = int(value)
        except (TypeError, ValueError):
            v = -1
        if v not in _ALLOWED_SOLVE_TIMES:
            return {"ok": False, "error": "Допустимые значения лимита времени: 15, 30, 60, 120, 300, 600, 900 секунд.",
                    "value": value, "limit": self.get_solve_time_limit()}
        cfg = self._load_app_config()
        cfg["cp_sat_max_time"] = v
        self._save_app_config(cfg)
        return {"ok": True, "value": v, "limit": v}

    def get_solver_mode(self) -> str:
        """А15: выбранный режим решателя (fast/balance/quality) из настроек приложения (по умолчанию quality)."""
        cfg = self._load_app_config()
        v = cfg.get("solve_mode")
        return v if v in _ALLOWED_SOLVE_MODES else _DEFAULT_SOLVE_MODE

    def set_solver_mode(self, value: str) -> Dict[str, Any]:
        """А15: сохранить режим решателя в настройки приложения (переживает перезапуск)."""
        v = str(value or "").strip()
        if v not in _ALLOWED_SOLVE_MODES:
            return {"ok": False, "error": f"Допустимые режимы решателя: {', '.join(_ALLOWED_SOLVE_MODES)}.",
                    "value": value, "mode": self.get_solver_mode()}
        cfg = self._load_app_config()
        cfg["solve_mode"] = v
        self._save_app_config(cfg)
        return {"ok": True, "value": v, "mode": v}

    def get_solver_rooms(self) -> bool:
        """А15: «расставлять кабинеты» из настроек приложения (по умолчанию True)."""
        cfg = self._load_app_config()
        vr = cfg.get("solve_with_rooms")
        return bool(vr) if isinstance(vr, bool) else _DEFAULT_SOLVE_ROOMS

    def set_solver_rooms(self, value: Any) -> Dict[str, Any]:
        """А15: сохранить флаг «расставлять кабинеты» в настройки приложения (переживает перезапуск)."""
        v = bool(value)
        cfg = self._load_app_config()
        cfg["solve_with_rooms"] = v
        self._save_app_config(cfg)
        return {"ok": True, "value": v, "with_rooms": v}

    def _record_recent_school(self, file_path: Path) -> None:
        resolved = str(file_path.resolve())
        cfg = self._load_app_config()
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
        entry = {
            "path": resolved,
            "name": file_path.stem,
            "last_opened": now_str,
        }
        filtered = [
            item for item in cfg.get("recent", [])
            if isinstance(item, dict) and str(item.get("path") or "") != resolved
        ]
        cfg["recent"] = [entry, *filtered][:MAX_RECENT]
        self._save_app_config(cfg)

    @staticmethod
    def _backup_name_for(file_path: Path) -> str:
        """Детерминированное имя копии из полного пути школы: один stem без коллизий
        для школ с одинаковым именем в разных папках, без пути в самом имени."""
        import hashlib

        stem = (file_path.stem or "school").strip() or "school"
        h = hashlib.sha1(str(file_path.resolve()).encode("utf-8", errors="ignore")).hexdigest()[:12]
        return f"{stem}_{h}.bak"

    def _backup_path_for(self, file_path: Path) -> Path:
        """Резервная копия живёт в служебной папке рядом с приложением, НЕ рядом со школой."""
        try:
            return service_backup_dir() / self._backup_name_for(file_path)
        except Exception:
            return Path(f"{file_path}.bak")

    def _make_backup(self, file_path: Path) -> None:
        """Страховочная копия школы перед открытием — в служебную папку, best-effort.

        Никогда не бросает и не пишет рядом со школой: потеря копии не должна
        ломать запись самой школы, а рядом с файлом должно быть чисто.
        """
        if not (file_path.exists() and file_path.is_file()):
            return
        try:
            dst = self._backup_path_for(file_path)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(file_path), str(dst))
        except OSError:
            pass

    def _clean_school_dir_leftovers(self, school_path: Path) -> None:
        """Аккуратно убрать прежние хвосты (.bak/.temp/.tmp), что остались рядом со школой.

        Удаляются только файлы, относящиеся к этой школе (имя/стрем + расширение и
        полный путь + .bak). Новые копии пишутся в служебную папку (_backup_path_for),
        поэтому здесь лишь зачистка старых следов, чтобы рядом с файлом школы было чисто.
        """
        try:
            parent = school_path.parent
            if not parent.exists():
                return
            stem = (school_path.stem or "").strip()
            name = school_path.name or ""
            candidates: set[Path] = set()
            for base in (name, stem):
                if not base:
                    continue
                for ext in (".bak", ".temp", ".tmp"):
                    candidates.add(parent / f"{base}{ext}")
            for extra in (str(school_path) + ".bak", str(school_path.with_suffix(".school.bak"))):
                candidates.add(Path(extra))
            for p in candidates:
                try:
                    if p.exists() and p.is_file():
                        p.unlink()
                except OSError:
                    pass
        except OSError:
            pass

    def get_startup_state(self) -> Dict[str, Any]:
        """Auto-open last used school file if available, or return welcome state."""
        cfg = self._load_app_config()
        recent_list: List[Dict[str, Any]] = []
        for item in cfg.get("recent", []):
            if not isinstance(item, dict):
                continue
            p_str = str(item.get("path") or "")
            p = Path(p_str)
            recent_list.append({
                "path": p_str,
                "name": str(item.get("name") or p.stem or "Школа"),
                "last_opened": str(item.get("last_opened") or ""),
                "exists": p.exists() and p.is_file(),
            })

        if recent_list:
            top = recent_list[0]
            if top["exists"]:
                res = self.open_school(top["path"])
                if res.get("ok"):
                    return {
                        "has_school": True,
                        "school_info": self.get_school_info(),
                        "recent": self.get_recent_schools(),
                    }
                return {
                    "has_school": False,
                    "integrity_error": res.get("integrity_error", False),
                    "path": top["path"],
                    "backup_exists": self._backup_path_for(Path(top["path"])).exists(),
                    "error": res.get("error", ""),
                    "recent": self.get_recent_schools(),
                }

        self.current_school_path = None
        return {
            "has_school": False,
            "recent": recent_list,
        }

    def get_recent_schools(self) -> List[Dict[str, Any]]:
        cfg = self._load_app_config()
        out = []
        for item in cfg.get("recent", []):
            if not isinstance(item, dict):
                continue
            p_str = str(item.get("path") or "")
            p = Path(p_str)
            out.append({
                "path": p_str,
                "name": str(item.get("name") or p.stem or "Школа"),
                "last_opened": str(item.get("last_opened") or ""),
                "exists": p.exists() and p.is_file(),
            })
        return out

    def open_school(self, path: str) -> Dict[str, Any]:
        """Open an existing or new school file, create backup, and initialize schema."""
        target = Path(str(path or "").strip())
        if not str(target):
            return {"ok": False, "error": "Укажите путь к файлу школы"}

        # Убираем прежние хвосты (.bak/.temp/.tmp), что могли лежать рядом со школой
        # от старых версий; новые резервные копии живут в служебной папке (_backup_path_for).
        self._clean_school_dir_leftovers(target)

        if target.exists():
            if not check_db_integrity(target):
                return {
                    "ok": False,
                    "integrity_error": True,
                    "path": str(target.resolve()),
                    "backup_exists": self._backup_path_for(target).exists(),
                    "error": "Файл повреждён. Открыть резервную копию?",
                }
            self._make_backup(target)

        try:
            with DBConnection(target) as conn:
                init_db(conn)
                info = read_school_settings(conn)
                write_school_settings(conn, info)
        except sqlite3.Error as exc:
            return {
                "ok": False,
                "integrity_error": True,
                "path": str(target.resolve()),
                "backup_exists": self._backup_path_for(target).exists(),
                "error": f"Ошибка открытия файла: {exc}",
            }

        self.current_school_path = str(target.resolve())
        self._record_recent_school(target)
        return {
            "ok": True,
            "path": self.current_school_path,
            "school_info": self.get_school_info(),
        }

    def restore_school_backup(self, path: str) -> Dict[str, Any]:
        """Restore <path>.bak over <path> and open the school."""
        target = Path(str(path or "").strip())
        bak = self._backup_path_for(target)
        if not bak.exists():
            return {"ok": False, "error": "Резервная копия не найдена"}
        if not check_db_integrity(bak):
            return {"ok": False, "error": "Резервная копия также повреждена"}
        shutil.copy2(str(bak), str(target))
        return self.open_school(str(target))

    def create_school(self, file_path: str, settings_data: Dict[str, Any]) -> Dict[str, Any]:
        """Create a new .school file and write initial settings."""
        target = Path(str(file_path or "").strip())
        if not str(target):
            return {"ok": False, "error": "Не указан путь сохранения"}
        if target.suffix.lower() != ".school":
            target = Path(f"{target}.school")

        school_name = str((settings_data or {}).get("school_name") or "").strip()
        if not school_name:
            return {"ok": False, "error": "Укажите название школы"}

        max_l1 = int((settings_data or {}).get("max_lessons_1", DEFAULT_MAX_LESSONS_1))
        shifts_count = int((settings_data or {}).get("shifts_count", 1))
        max_l2 = int((settings_data or {}).get("max_lessons_2", DEFAULT_MAX_LESSONS_2)) if shifts_count == 2 else 0
        raw_s2 = (settings_data or {}).get("shift2_start")

        if max_l1 < 1 or max_l1 > 12:
            return {"ok": False, "error": "Максимум уроков 1 смены должен быть от 1 до 12"}

        shift2_start: Optional[int] = None
        if shifts_count == 2:
            if max_l2 < 1 or max_l2 > 10:
                return {"ok": False, "error": "Максимум уроков 2 смены должен быть от 1 до 10"}
            if raw_s2 is None or str(raw_s2).strip() == "":
                return {"ok": False, "error": "Укажите номер урока 1 смены для стыка со 2 сменой"}
            shift2_start = int(raw_s2)
            if shift2_start < 2:
                return {"ok": False, "error": "Стык смен не может быть меньше 2"}
            if shift2_start + max_l2 - 1 > 18:
                return {"ok": False, "error": "Суммарная длина дня по слотам не может превышать 18"}

        study_days = list((settings_data or {}).get("study_days") or DEFAULT_STUDY_DAYS)
        if not study_days:
            return {"ok": False, "error": "Выберите хотя бы один учебный день"}

        if target.exists():
            target.unlink()
        # новая школа — заодно зачистить прежние хвосты (.bak/.temp/.tmp), если были
        self._clean_school_dir_leftovers(target)

        with DBConnection(target) as conn:
            init_db(conn)
            write_school_settings(
                conn,
                {
                    "school_name": school_name,
                    "study_days": study_days,
                    "max_lessons_1": max_l1,
                    "max_lessons_2": max_l2,
                    "shift2_start": shift2_start,
                },
            )

        self.current_school_path = str(target.resolve())
        self._record_recent_school(target)
        return {
            "ok": True,
            "path": self.current_school_path,
            "school_info": self.get_school_info(),
        }

    def save_school_copy_as(self, dest_path: str) -> Dict[str, Any]:
        """Save a copy of the current school file to dest_path."""
        if not self.current_school_path:
            return {"ok": False, "error": "Нет открытого файла школы"}
        src = Path(self.current_school_path)
        if not src.exists():
            return {"ok": False, "error": "Исходный файл школы не найден"}

        dst = Path(str(dest_path or "").strip())
        if not str(dst):
            return {"ok": False, "error": "Не указан путь копии"}
        if dst.suffix.lower() != ".school":
            dst = Path(f"{dst}.school")

        with DBConnection(src) as conn:
            conn.commit()
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(str(src), str(dst))
        return {"ok": True, "path": str(dst.resolve())}

    def get_school_info(self) -> Dict[str, Any]:
        """Return school_name, study_days, max_lessons_1, max_lessons_2, shift2_start."""
        if not self.current_school_path:
            return {
                "school_name": "",
                "study_days": list(DEFAULT_STUDY_DAYS),
                "max_lessons_1": DEFAULT_MAX_LESSONS_1,
                "max_lessons_2": DEFAULT_MAX_LESSONS_2,
                "shift2_start": None,
                "file_path": "",
            }
        with DBConnection(self.current_school_path) as conn:
            init_db(conn)
            info = read_school_settings(conn)
            try:
                row = conn.execute(
                    "SELECT g.name FROM grids g WHERE g.id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')"
                ).fetchone()
                info["active_grid_name"] = (str(row[0]).strip() if row and str(row[0]).strip() else "По умолчанию")
            except Exception:
                info["active_grid_name"] = "По умолчанию"
            info["file_path"] = self.current_school_path
            return info
    
    def update_school_settings(self, settings_data: Dict[str, Any]) -> Dict[str, Any]:
        """Update settings of the currently open school file."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}

        school_name = str((settings_data or {}).get("school_name") or "").strip()
        if not school_name:
            return {"ok": False, "error": "Укажите название школы"}

        max_l1 = int((settings_data or {}).get("max_lessons_1", DEFAULT_MAX_LESSONS_1))
        shifts_count = int((settings_data or {}).get("shifts_count", 1))
        max_l2 = (
            int((settings_data or {}).get("max_lessons_2", DEFAULT_MAX_LESSONS_2))
            if shifts_count == 2
            else 0
        )
        raw_s2 = (settings_data or {}).get("shift2_start")

        if max_l1 < 1 or max_l1 > 12:
            return {"ok": False, "error": "Максимум уроков 1 смены должен быть от 1 до 12"}

        shift2_start: Optional[int] = None
        if shifts_count == 2:
            if max_l2 < 1 or max_l2 > 10:
                return {"ok": False, "error": "Максимум уроков 2 смены должен быть от 1 до 10"}
            if raw_s2 is None or str(raw_s2).strip() == "":
                return {"ok": False, "error": "Укажите урок стыка со 2 сменой"}
            shift2_start = int(raw_s2)
            if shift2_start < 2:
                return {"ok": False, "error": "Урок стыка должен быть не меньше 2"}

        study_days = list((settings_data or {}).get("study_days") or DEFAULT_STUDY_DAYS)
        if not study_days:
            return {"ok": False, "error": "Выберите хотя бы один учебный день"}

        with DBConnection(self.current_school_path) as conn:
            init_db(conn)
            write_school_settings(
                conn,
                {
                    "school_name": school_name,
                    "study_days": study_days,
                    "max_lessons_1": max_l1,
                    "max_lessons_2": max_l2,
                    "shift2_start": shift2_start,
                },
            )

        target = Path(self.current_school_path)
        self._record_recent_school(target)
        return {
            "ok": True,
            "path": self.current_school_path,
            "school_info": self.get_school_info(),
        }