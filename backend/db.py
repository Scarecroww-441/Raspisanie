"""
SQLite wrapper for school files (.school).
Each school file is a standalone SQLite database with settings, dictionaries,
loads, and schedule tables.
"""

from __future__ import annotations

import json
import os
import pathlib
import sqlite3
from typing import Any, Dict, List, Optional, Union

# Единственная точка правды для дефолтов расписания. Зеркало в браузере —
# window.__gridMeta (ui/core_ui.js, грузится первым в index.html). Менять в обоих местах.
DEFAULT_STUDY_DAYS: List[str] = ["Пн", "Вт", "Ср", "Чт", "Пт"]
DEFAULT_MAX_LESSONS_1: int = 8
DEFAULT_MAX_LESSONS_2: int = 0
DEFAULT_SHIFT2_START: Optional[int] = None

# Единственная точка правды для открытия файла школы: создать родительские
# каталоги, включить foreign_keys, при init=True прогнать init_db.
# Возвращает (conn, should_close): свежему соединению should_close всегда True;
# переиспользование существующего conn-атрибута — зона ответственности
# reuse_school_conn() (там should_close=False).
def open_school_conn(path: Union[pathlib.Path, str], init: bool = True) -> tuple:
    p = pathlib.Path(path)
    # Диагностика CP-SAT: значение пути НЕПОСРЕДСТВЕННО перед открытием соединения с БД
    # (пишется в <writable_base>/logs/cp_sat_debug.log, только stdlib, не ломает открытие БД).
    try:
        from backend._cp_debug import cp_debug_log

        cp_debug_log(f"open_school_conn: путь={str(p)!r}, exists={p.exists()}, parent_exists={p.parent.exists()}, cwd={os.getcwd()!r}")
    except Exception:
        pass
    if not p.parent.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(p))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    if init:
        init_db(conn)
    return conn, True


def reuse_school_conn(owner: object) -> tuple:
    """Существующий conn-атрибут владельца (should_close=False) либо свежее
    соединение для owner.current_school_path (через open_school_conn).
    Явно кидает RuntimeError, если файл школы не открыт (раньше молча
    возвращал None в _plan_conn/_loads_conn — латентный баг цепочки)."""
    def _as_rows(conn):
        # Единая точка: все соединения со школьным файлом должны отдавать
        # sqlite3.Row (name-based доступ + dict(row)), а не голые tuple.
        try:
            conn.row_factory = sqlite3.Row
        except Exception:
            pass
        return conn

    for attr in ("_conn", "conn", "connection", "_db", "db"):
        obj = getattr(owner, attr, None)
        if obj is not None and hasattr(obj, "execute"):
            return _as_rows(obj), False
        if obj is not None:
            for inner in ("_conn", "conn", "connection"):
                inner_conn = getattr(obj, inner, None)
                if inner_conn is not None and hasattr(inner_conn, "execute"):
                    return _as_rows(inner_conn), False
    school_path = getattr(owner, "current_school_path", None)
    if not school_path:
        raise RuntimeError("Файл школы не открыт")
    return open_school_conn(str(school_path))


class SchoolIntegrityError(Exception):
    """Raised when a school SQLite file fails integrity check."""


class DBConnection:
    """Context manager for SQLite connections to an explicit school file path."""

    def __init__(self, db_path: Union[pathlib.Path, str]):
        self._db_path = pathlib.Path(db_path)
        self.conn: Optional[sqlite3.Connection] = None
        self.connect()

    def connect(self) -> None:
        """Open the database connection."""
        if self.conn is None:
            self.conn, _ = open_school_conn(self._db_path, init=False)

    def __enter__(self) -> sqlite3.Connection:
        if self.conn is None:
            self.connect()
        return self.conn

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        if self.conn:
            if exc_type is None:
                self.conn.commit()
            else:
                self.conn.rollback()
            self.conn.close()
            self.conn = None


def check_db_integrity(db_path: Union[pathlib.Path, str]) -> bool:
    """Check SQLite file integrity via PRAGMA integrity_check."""
    p = pathlib.Path(db_path)
    if not p.exists() or not p.is_file():
        return False
    conn, _ = open_school_conn(p, init=False)
    try:
        row = conn.execute("PRAGMA integrity_check;").fetchone()
        return bool(row and str(row[0]).strip().lower() == "ok")
    except sqlite3.Error:
        return False
    finally:
        conn.close()


def read_school_settings(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Read school settings, migrating legacy 'max_lessons' on read if needed."""
    cur = conn.cursor()
    raw_map: Dict[str, str] = {}
    try:
        for k, v in cur.execute("SELECT key, value FROM settings").fetchall():
            if k is not None:
                raw_map[str(k)] = "" if v is None else str(v)
    except sqlite3.OperationalError:
        raw_map = {}

    school_name = (raw_map.get("school_name") or "").strip() or "Новая школа"

    study_days = list(DEFAULT_STUDY_DAYS)
    raw_days = raw_map.get("study_days")
    if raw_days:
        try:
            parsed = json.loads(raw_days)
            if isinstance(parsed, list):
                cleaned = [str(d).strip() for d in parsed if str(d).strip()]
                if cleaned:
                    study_days = cleaned
        except Exception:
            parts = [x.strip() for x in raw_days.split(",") if x.strip()]
            if parts:
                study_days = parts

    if "max_lessons_1" in raw_map and raw_map["max_lessons_1"] != "":
        max_lessons_1 = max(1, min(12, int(raw_map["max_lessons_1"])))
    elif "max_lessons" in raw_map and raw_map["max_lessons"] != "":
        max_lessons_1 = max(1, min(12, int(raw_map["max_lessons"])))
    else:
        max_lessons_1 = DEFAULT_MAX_LESSONS_1

    raw_m2 = raw_map.get("max_lessons_2", "")
    max_lessons_2 = max(0, min(10, int(raw_m2))) if raw_m2 != "" else DEFAULT_MAX_LESSONS_2

    raw_s2 = raw_map.get("shift2_start", "")
    if max_lessons_2 <= 0 or not raw_s2 or raw_s2.strip().lower() in ("none", "null"):
        shift2_start: Optional[int] = None
    else:
        shift2_start = int(raw_s2)

    return {
        "school_name": school_name,
        "study_days": study_days,
        "max_lessons_1": max_lessons_1,
        "max_lessons_2": max_lessons_2,
        "shift2_start": shift2_start,
    }


def write_school_settings(conn: sqlite3.Connection, info: Dict[str, Any]) -> None:
    """Persist school settings keys into settings table."""
    cur = conn.cursor()
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS settings(
            key TEXT PRIMARY KEY,
            value TEXT
        );
        """
    )
    school_name = str(info.get("school_name") or "Новая школа").strip()
    study_days = list(info.get("study_days") or DEFAULT_STUDY_DAYS)
    max_l1 = max(1, min(12, int(info.get("max_lessons_1", DEFAULT_MAX_LESSONS_1))))
    max_l2 = max(0, min(10, int(info.get("max_lessons_2", DEFAULT_MAX_LESSONS_2))))
    shift2_start = info.get("shift2_start")
    if max_l2 <= 0:
        shift2_start = None
    elif shift2_start is not None and str(shift2_start).strip() != "":
        shift2_start = int(shift2_start)
    else:
        shift2_start = None

    pairs = [
        ("school_name", school_name),
        ("study_days", json.dumps(study_days, ensure_ascii=False)),
        ("max_lessons_1", str(max_l1)),
        ("max_lessons_2", str(max_l2)),
        ("shift2_start", "" if shift2_start is None else str(shift2_start)),
    ]
    for k, v in pairs:
        cur.execute(
            """
            INSERT INTO settings(key, value) VALUES(?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (k, v),
        )


def init_db(conn: sqlite3.Connection) -> None:
    """Create tables if they do not exist."""
    cur = conn.cursor()

    cur.executescript("""
CREATE TABLE IF NOT EXISTS settings(
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS classes(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    grade INTEGER NOT NULL,
    letter TEXT NOT NULL,
    shift INTEGER,
    homeroom_room_id TEXT,
    max_lessons_per_day INTEGER,
    max_lessons_1 INTEGER,
    max_lessons_2 INTEGER
);

CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 1,
    room_type TEXT NOT NULL DEFAULT 'standard',
    subject_profile TEXT,
    preferred_teacher TEXT,
    notes TEXT
);

CREATE TABLE IF NOT EXISTS subjects(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    short_name TEXT,
    color TEXT
);

CREATE TABLE IF NOT EXISTS teachers(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    note TEXT,
    parallel_capacity INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS teacher_subjects(
    teacher_id INTEGER,
    subject_id INTEGER,
    PRIMARY KEY (teacher_id, subject_id),
    FOREIGN KEY(teacher_id) REFERENCES teachers(id),
    FOREIGN KEY(subject_id) REFERENCES subjects(id)
);

CREATE TABLE IF NOT EXISTS teacher_off(
    teacher_id INTEGER,
    day TEXT,
    lesson_no INTEGER,
    PRIMARY KEY (teacher_id, day, lesson_no),
    FOREIGN KEY(teacher_id) REFERENCES teachers(id)
);

CREATE TABLE IF NOT EXISTS teacher_rooms(
    teacher_id INTEGER,
    room_id INTEGER,
    PRIMARY KEY (teacher_id, room_id),
    FOREIGN KEY(teacher_id) REFERENCES teachers(id),
    FOREIGN KEY(room_id) REFERENCES rooms(id)
);

CREATE TABLE IF NOT EXISTS class_unavailability(
    class_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    lesson_no INTEGER NOT NULL,
    note TEXT,
    PRIMARY KEY (class_id, day, lesson_no),
    FOREIGN KEY(class_id) REFERENCES classes(id)
);

-- О1: оперативные правила — отдельный слой (не трогает справочники и уроки).
CREATE TABLE IF NOT EXISTS operational_teacher_substitutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    load_id INTEGER NOT NULL,
    substitute_teacher_id INTEGER NOT NULL,
    days TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(load_id) REFERENCES loads(id) ON DELETE CASCADE,
    FOREIGN KEY(substitute_teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_room_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_teacher_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teacher_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_class_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_school_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS groups(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL,
    name TEXT
);

CREATE TABLE IF NOT EXISTS plan(
    grade INTEGER,
    subject_id INTEGER,
    hours_per_week INTEGER,
    has_groups TEXT,
    PRIMARY KEY (grade, subject_id)
);

CREATE TABLE IF NOT EXISTS loads(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER,
    teacher_id INTEGER,
    hours INTEGER,
    source TEXT,
    note TEXT,
    pair_mode TEXT,
    double_mode INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS load_targets(
    load_id INTEGER,
    class_id INTEGER,
    group_id INTEGER,
    PRIMARY KEY(load_id, class_id, group_id)
);

CREATE TABLE IF NOT EXISTS subject_rules(
    subject_a_id INTEGER,
    subject_b_id INTEGER,
    rule TEXT,
    PRIMARY KEY(subject_a_id, subject_b_id, rule)
);

CREATE TABLE IF NOT EXISTS grids(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    modified_at TEXT NOT NULL DEFAULT (datetime('now')),
    opened_at TEXT
);

CREATE TABLE IF NOT EXISTS lessons(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    load_id INTEGER,
    day INTEGER,
    lesson_no INTEGER,
    room_id INTEGER,
    pair_id INTEGER,
    lesson_title TEXT,
    lesson_teacher TEXT,
    lesson_class_id INTEGER,
    grid_id INTEGER NOT NULL DEFAULT 1
);
""")
    conn.commit()
    _migrate_classes_max_lessons(conn)
    _migrate_classes_homeroom_teacher(conn)
    _migrate_drop_class_size(conn)
    _migrate_room_capacity_int(conn)
    _migrate_teacher_parallel_capacity(conn)
    _migrate_grids(conn)


def _migrate_classes_max_lessons(conn: sqlite3.Connection) -> None:
    """КЛ1: per-class max_lessons_1/max_lessons_2 (по сменам, как школьные max_lessons_1/2).
    Добавляет колонки в уже существующие файлы школ (no-op если есть) и переносит старое
    единое значение max_lessons_per_day в колонку соответствующей смены класса."""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(classes)").fetchall()}
    except sqlite3.OperationalError:
        return
    added = []
    for c in ("max_lessons_per_day", "max_lessons_1", "max_lessons_2"):
        if c not in cols:
            conn.execute(f"ALTER TABLE classes ADD COLUMN {c} INTEGER")
            added.append(c)
    if added:
        conn.commit()
    # перенос legacy max_lessons_per_day в max_lessons_N по смене класса (только для ещё пустых)
    if "max_lessons_per_day" in cols:
        try:
            rows = conn.execute(
                "SELECT id, shift, max_lessons_per_day, max_lessons_1, max_lessons_2 FROM classes"
            ).fetchall()
            upd = []
            for r in rows:
                cid, shift, mlpd, ml1, ml2 = r[0], r[1], r[2], r[3], r[4]
                if mlpd is None:
                    continue
                src = int(mlpd)
                if src <= 0:
                    continue
                if shift == 2 and (ml2 is None):
                    upd.append((src, cid))
                elif shift != 2 and (ml1 is None):
                    upd.append((src, cid))
            if upd:
                conn.executemany("UPDATE classes SET max_lessons_1 = ? WHERE id = ? AND shift <> 2", [(v, i) for v, i in upd])
                conn.executemany("UPDATE classes SET max_lessons_2 = ? WHERE id = ? AND shift = 2", [(v, i) for v, i in upd])
                conn.commit()
        except Exception:
            pass


def _migrate_classes_homeroom_teacher(conn: sqlite3.Connection) -> None:
    """КЧ1: classes.homeroom_teacher_id — единственное место истины по классрукам.
    nullable INTEGER → teachers.id."""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(classes)").fetchall()}
    except sqlite3.OperationalError:
        return
    if "homeroom_teacher_id" not in cols:
        conn.execute("ALTER TABLE classes ADD COLUMN homeroom_teacher_id INTEGER")
        conn.commit()


# ---- Ш1v2: сетки расписания внутри файла школы --------------------------------

def _migrate_drop_class_size(conn: sqlite3.Connection) -> None:
    """Р-1: убираем отладочное поле classes.size (не влияло ни на что). Сносим колонку
    из уже существующих файлов школ (best-effort: SQLite >=3.35). Старые файлы открываются
    и без сноса — колонка просто остаётся пустой/неиспользуемой."""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(classes)").fetchall()}
    except sqlite3.OperationalError:
        return
    if "size" in cols:
        try:
            conn.execute("ALTER TABLE classes DROP COLUMN size")
            conn.commit()
        except sqlite3.OperationalError:
            pass


def _migrate_room_capacity_int(conn: sqlite3.Connection) -> None:
    """Р-2: вместимость кабинета — целое число «классов за один урок» (дефолт 1).
    Догнать старые файлы: колонка capacity была TEXT (small/standard/big) — нормализуем к 1,
    числовую строку (напр. '4') конвертируем в int, пустое/NULL → 1. Best-effort, не падает."""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(rooms)").fetchall()}
    except sqlite3.OperationalError:
        return
    if "capacity" not in cols:
        return
    try:
        conn.execute(
            """UPDATE rooms SET capacity = CASE
                   WHEN capacity IS NULL OR CAST(capacity AS TEXT) IN ('', 'small', 'standard', 'big',
                                                                      'малый', 'стандарт', 'стандартный', 'большой')
                       THEN 1
                   ELSE CAST(capacity AS INTEGER)
               END"""
        )
        conn.execute(
            "UPDATE rooms SET capacity = 1 WHERE capacity IS NULL OR CAST(capacity AS TEXT) = '' OR capacity < 1"
        )
        conn.commit()
    except sqlite3.OperationalError:
        pass


def _migrate_teacher_parallel_capacity(conn: sqlite3.Connection) -> None:
    """Р-3: teachers.parallel_capacity — «может вести одновременно N классов» (необязательное, 1 = обычная
    однопоточность, как раньше). Best-effort: добавляем колонку в старые файлы (no-op если есть)."""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(teachers)").fetchall()}
    except sqlite3.OperationalError:
        return
    if "parallel_capacity" not in cols:
        try:
            conn.execute("ALTER TABLE teachers ADD COLUMN parallel_capacity INTEGER NOT NULL DEFAULT 1")
            conn.commit()
        except sqlite3.OperationalError:
            pass


def _migrate_grids(conn: sqlite3.Connection) -> None:
    """Догнать схему сеток: таблица grids, lessons.grid_id, ряд «По умолчанию», миграция данных."""
    cur = conn.cursor()
    cur.execute(
        """CREATE TABLE IF NOT EXISTS grids(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            modified_at TEXT NOT NULL DEFAULT (datetime('now')),
            opened_at TEXT
        )"""
    )
    lcols = {r[1] for r in conn.execute("PRAGMA table_info(lessons)").fetchall()}
    if "grid_id" not in lcols:
        try:
            conn.execute("ALTER TABLE lessons ADD COLUMN grid_id INTEGER NOT NULL DEFAULT 1")
        except sqlite3.OperationalError:
            pass
    row = cur.execute("SELECT id FROM grids WHERE id = 1").fetchone()
    if row is None:
        cur.execute(
            "INSERT OR IGNORE INTO grids(id, name, created_at, modified_at, opened_at) "
            "VALUES(1, 'По умолчанию', datetime('now'), datetime('now'), datetime('now'))"
        )
    nm = cur.execute("SELECT name FROM grids WHERE id = 1").fetchone()
    if nm is None or not str(nm[0]).strip():
        cur.execute("UPDATE grids SET name = 'По умолчанию' WHERE id = 1")
    try:
        conn.execute("UPDATE lessons SET grid_id = 1 WHERE grid_id IS NULL")
    except sqlite3.OperationalError:
        pass
    srow = cur.execute("SELECT value FROM settings WHERE key = 'active_grid_id'").fetchone()
    if srow is None or str(srow[0]).strip() in ("", "None", "null"):
        cur.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('active_grid_id', '1')")
    cur.execute("UPDATE grids SET opened_at = datetime('now') WHERE id = 1 AND opened_at IS NULL")
    conn.commit()
    # Н4-4: привязка оперативных правил к сетке (NULL = «все сетки»), без потери данных
    for _t in (
        "operational_teacher_substitutions", "operational_room_unavailability",
        "operational_teacher_unavailability", "operational_class_unavailability",
        "operational_school_unavailability",
    ):
        try:
            conn.execute(f"ALTER TABLE {_t} ADD COLUMN grid_id INTEGER")
        except sqlite3.OperationalError:
            pass
    conn.commit()


def active_grid_id(conn: sqlite3.Connection) -> int:
    """id активной сетки (последняя открытая) для соединения. Фолбэк 1, никогда не падает."""
    try:
        row = conn.execute("SELECT value FROM settings WHERE key = 'active_grid_id'").fetchone()
        if row is not None and str(row[0]).strip() not in ("", "None", "null"):
            v = int(row[0])
            if conn.execute("SELECT 1 FROM grids WHERE id = ?", (v,)).fetchone():
                return v
    except Exception:
        pass
    try:
        row = conn.execute("SELECT id FROM grids ORDER BY opened_at DESC, id ASC LIMIT 1").fetchone()
        if row is not None:
            v = int(row[0])
            if conn.execute("SELECT 1 FROM grids WHERE id = ?", (v,)).fetchone():
                return v
    except Exception:
        pass
    return 1


# SQL-фрагмент «id активной сетки» (безопасный фолбэк 1). Для WHERE: `ls.grid_id = ` + ACTIVE_GRID_SQL.
ACTIVE_GRID_SQL = "(SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')"


def list_grids(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """Все сетки, сортировка по последней дате изменения (свежая сверху), потом id."""
    out: List[Dict[str, Any]] = []
    try:
        rows = conn.execute(
            "SELECT id, name, created_at, modified_at, opened_at FROM grids "
            "ORDER BY modified_at DESC, id ASC"
        ).fetchall()
        for r in rows:
            out.append({"id": int(r[0]), "name": (r[1] or "").strip(), "created_at": r[2] or "",
                        "modified_at": r[3] or "", "opened_at": r[4] or ""})
    except Exception:
        pass
    return out


def grid_row(conn: sqlite3.Connection, grid_id: int) -> Optional[Dict[str, Any]]:
    try:
        r = conn.execute("SELECT id, name, created_at, modified_at, opened_at FROM grids WHERE id = ?", (int(grid_id),)).fetchone()
        if r is None:
            return None
        return {"id": int(r[0]), "name": (r[1] or "").strip(), "created_at": r[2] or "", "modified_at": r[3] or "", "opened_at": r[4] or ""}
    except Exception:
        return None


def is_default_grid(conn: sqlite3.Connection, grid_id: int) -> bool:
    try:
        r = conn.execute("SELECT name FROM grids WHERE id = ?", (int(grid_id),)).fetchone()
        if r is None:
            return False
        return str(r[0]).strip().lower() == "по умолчанию"
    except Exception:
        return False


def grid_touch(conn: sqlite3.Connection, grid_id: int) -> None:
    """Сделать сетку активной (opened_at=now, settings.active_grid_id) и коснуться modified_at."""
    gid = int(grid_id)
    conn.execute("UPDATE grids SET opened_at = datetime('now') WHERE id = ?", (gid,))
    conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('active_grid_id', ?)", (str(gid),))
    conn.execute("UPDATE grids SET modified_at = datetime('now') WHERE id = ?", (gid,))


def grid_bump_modified(conn: sqlite3.Connection, grid_id: int) -> None:
    try:
        conn.execute("UPDATE grids SET modified_at = datetime('now') WHERE id = ?", (int(grid_id),))
    except Exception:
        pass


def grid_create(conn: sqlite3.Connection, name: str) -> int:
    name = (name or "").strip() or "Новая сетка"
    cur = conn.cursor()
    cur.execute("INSERT INTO grids(name, created_at, modified_at, opened_at) VALUES(?, datetime('now'), datetime('now'), NULL)", (name,))
    conn.commit()
    return int(cur.lastrowid)


def grid_rename(conn: sqlite3.Connection, grid_id: int, name: str) -> str:
    name = (name or "").strip() or "По умолчанию"
    conn.execute("UPDATE grids SET name = ?, modified_at = datetime('now') WHERE id = ?", (name, int(grid_id)))
    conn.commit()
    return name


def grid_copy_empty(conn: sqlite3.Connection, source_grid_id: int, new_name: str) -> int:
    """Пустая копия: только имя (настройки сетки). НИ ОДНОГО урока — уроки переносят копированием/вставкой."""
    src = grid_row(conn, int(source_grid_id))
    base = (src.get("name") if src else "Сетка") or "Сетка"
    name = (new_name or "").strip() or f"Копия {base}"
    cur = conn.cursor()
    cur.execute("INSERT INTO grids(name, created_at, modified_at, opened_at) VALUES(?, datetime('now'), datetime('now'), NULL)", (name,))
    conn.commit()
    return int(cur.lastrowid)


def grid_delete(conn: sqlite3.Connection, grid_id: int) -> Dict[str, Any]:
    """Удалить сетку + её уроки. «По умолчанию» удалить нельзя (только очистить). Справочники/нагрузки/пары не трогаем."""
    gid = int(grid_id)
    if is_default_grid(conn, gid):
        return {"ok": False, "error": "Сетку «По умолчанию» нельзя удалить — можно только очистить"}
    conn.execute("DELETE FROM lessons WHERE grid_id = ?", (gid,))
    conn.execute("DELETE FROM grids WHERE id = ?", (gid,))
    try:
        row = conn.execute("SELECT value FROM settings WHERE key = 'active_grid_id'").fetchone()
        if row is not None and str(row[0]).strip() not in ("", "None", "null") and int(row[0]) == gid:
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('active_grid_id', '1')")
    except Exception:
        pass
    conn.commit()
    return {"ok": True, "deleted_id": gid}


def grid_clear_lessons(conn: sqlite3.Connection, grid_id: int) -> int:
    """Очистить уроки сетки (в т.ч. «По умолчанию»). Справочники/нагрузки/пары не трогаем."""
    cur = conn.cursor()
    cur.execute("DELETE FROM lessons WHERE grid_id = ?", (int(grid_id),))
    conn.commit()
    return cur.rowcount if cur.rowcount is not None else 0