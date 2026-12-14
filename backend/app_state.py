"""
Модуль для работы с состоянием приложения.

Хранит геометрию окна и последний открытый раздел в JSON-файле app_state.json
рядом с main.py. Использует атомарное сохранение через временный файл.
"""

import json
import os
from pathlib import Path

from backend._paths import service_tmp_dir, writable_base

APP_STATE_FILE = writable_base() / "app_state.json"


def _state_temp_path() -> Path:
    """Временный файл атомарной записи — в служебную папку, не рядом с app_state.json."""
    try:
        d = service_tmp_dir()
        if d.exists():
            return d / (APP_STATE_FILE.name + ".tmp")
    except OSError:
        pass
    return APP_STATE_FILE.with_suffix(".tmp")


def load_state() -> dict:
    """Загрузить состояние из JSON файла.
    
    Если файл отсутствует или повреждён, возвращает пустой словарь без ошибок.
    """
    try:
        if APP_STATE_FILE.exists():
            with open(APP_STATE_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
    except (json.JSONDecodeError, IOError):
        pass
    return {}


def save_state(state: dict) -> None:
    """Сохранить состояние атомарно.
    
    Пишет во временный файл, затем заменяет существующий через os.replace().
    Это гарантирует целостность данных даже при прерывании в середине записи.
    """
    temp_path = _state_temp_path()
    with open(temp_path, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(temp_path, APP_STATE_FILE)


# У13: состояние «скрыть индикатор конфликтов у классов» переживает перезапуск.
# Хранится в app_state.json ключом ui_prefs: { "<pref_key>": "<value>" } (строковые значения).
UI_PREFS_KEY = "ui_prefs"


def load_ui_prefs() -> dict:
    """Вернуть сохранённые UI-префы (пустой dict, если их нет)."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            return {}
        prefs = st.get(UI_PREFS_KEY)
        if isinstance(prefs, dict):
            return {str(k): str(v) for k, v in prefs.items()}
    except Exception:
        pass
    return {}


def save_ui_pref(key: str, value: str) -> None:
    """Атомарно сохранить одно UI-преф-значение (переживает перезапуск)."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            st = {}
        prefs = st.get(UI_PREFS_KEY)
        if not isinstance(prefs, dict):
            prefs = {}
        prefs[str(key)] = str(value)
        st[UI_PREFS_KEY] = prefs
        save_state(st)
    except Exception as exc:
        print(f"[app_state] Не удалось сохранить UI-преф {key}: {exc}", flush=True)


# Ф3: последний пакет отмены решателя переживает перезапуск. Хранится в app_state.json
# ключом grid_undo: { "<path_to_school>": {"snapshot": [строки lessons до применения] } }.
# snapshot — строки уроков «до» последнего применения результата решателя (источник правды — БД).
GRID_UNDO_KEY = "grid_undo"


def load_grid_undo(school_path):
    """Вернуть сохранённый пакет отмены решателя для школы или None."""
    try:
        st = load_state()
        gu = st.get(GRID_UNDO_KEY) if isinstance(st, dict) else None
        if not isinstance(gu, dict):
            return None
        pkg = gu.get(str(school_path))
        if isinstance(pkg, dict) and isinstance(pkg.get("snapshot"), list):
            return pkg["snapshot"]
    except Exception:
        pass
    return None


def save_grid_undo(school_path, snapshot) -> None:
    """Сохранить «до-снимок» последнего пакета решателя (переживает перезапуск)."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            st = {}
        gu = st.get(GRID_UNDO_KEY)
        if not isinstance(gu, dict):
            gu = {}
        gu[str(school_path)] = {"snapshot": list(snapshot) if snapshot else []}
        st[GRID_UNDO_KEY] = gu
        save_state(st)
    except Exception as exc:
        print(f"[app_state] Не удалось сохранить пакет отмены решателя: {exc}", flush=True)


def clear_grid_undo(school_path) -> None:
    """Убрать сохранённый пакет отмены решателя (применён/устарел)."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            st = {}
        gu = st.get(GRID_UNDO_KEY)
        if isinstance(gu, dict):
            gu.pop(str(school_path), None)
            st[GRID_UNDO_KEY] = gu
            save_state(st)
    except Exception:
        pass


# О5: копия сетки «до очистки» / «скопировать сетку» — переживает перезапуск.
# Хранится в app_state.json ключом grid_copy: { "<path_to_school>": {"snapshot": [строки lessons]} }.
GRID_COPY_KEY = "grid_copy"


def load_grid_copy(school_path):
    """Вернуть сохранённую копию сетки (список строк lessons) для школы или None."""
    try:
        st = load_state()
        gc = st.get(GRID_COPY_KEY) if isinstance(st, dict) else None
        if not isinstance(gc, dict):
            return None
        pkg = gc.get(str(school_path))
        if isinstance(pkg, dict) and isinstance(pkg.get("snapshot"), list):
            return pkg["snapshot"]
    except Exception:
        pass
    return None


def save_grid_copy(school_path, snapshot) -> None:
    """Сохранить копию сетки (список строк lessons) для школы — переживает перезапуск."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            st = {}
        gc = st.get(GRID_COPY_KEY)
        if not isinstance(gc, dict):
            gc = {}
        gc[str(school_path)] = {"snapshot": list(snapshot) if snapshot else []}
        st[GRID_COPY_KEY] = gc
        save_state(st)
    except Exception as exc:
        print(f"[app_state] Не удалось сохранить копию сетки: {exc}", flush=True)


def clear_grid_copy(school_path) -> None:
    """Убрать сохранённую копию сетки для школы."""
    try:
        st = load_state()
        if not isinstance(st, dict):
            st = {}
        gc = st.get(GRID_COPY_KEY)
        if isinstance(gc, dict):
            gc.pop(str(school_path), None)
            st[GRID_COPY_KEY] = gc
            save_state(st)
    except Exception:
        pass


def save_window_geometry(state: dict, window: object) -> None:
    """Persist the current window geometry (x, y, width, height) into state
    and write app_state.json atomically. Mirrors main.py's old inline logic."""
    try:
        geometry = {
            "x": window.x,
            "y": window.y,
            "width": window.width,
            "height": window.height,
        }
        current_window = state.get("window")
        if not isinstance(current_window, dict):
            current_window = {}
        current_window.update(geometry)
        state["window"] = dict(current_window)
        save_state(state)
    except Exception as exc:
        print(f"[app_state] Failed to save window geometry: {exc}", flush=True)
