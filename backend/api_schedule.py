import json
import sqlite3

from backend.db import reuse_school_conn, read_school_settings, DEFAULT_STUDY_DAYS, DEFAULT_MAX_LESSONS_1, DEFAULT_MAX_LESSONS_2, active_grid_id


def _grid_id(conn: sqlite3.Connection) -> int:
    """id активной сетки для соединения (единственный источник settings.active_grid_id, фолбэк 1)."""
    return active_grid_id(conn)


def _grid_where(conn: sqlite3.Connection) -> str:
    """SQL-фрагмент «уроки только активной сетки» для добавления в WHERE (без самого WHERE)."""
    return f"lessons.grid_id = {_grid_id(conn)}"


def _grid_value(conn: sqlite3.Connection) -> int:
    return _grid_id(conn)
from backend.app_state import load_grid_copy, save_grid_copy


def _load_teacher_off(conn, school_info):
    """Teacher off-days/lessons for personal weeks (§6): day label → day number via study_days."""
    try:
        study_days = (school_info.get("study_days") or []) if isinstance(school_info, dict) else []
        day_to_num = {str(d).strip(): i + 1 for i, d in enumerate(study_days)}
        out = []
        for r in conn.execute(
            "SELECT teacher_id, day, lesson_no FROM teacher_off ORDER BY teacher_id ASC, day ASC, lesson_no ASC"
        ).fetchall():
            day_num = day_to_num.get(str(r[1]).strip()) if r[1] is not None else None
            if day_num is None:
                continue
            out.append({
                "teacher_id": int(r[0]),
                "day": int(day_num),
                "lesson_no": int(r[2]) if r[2] is not None else 1,
            })
        return out
    except Exception:
        return []


def _op_int_list(value):
    """Парсинг JSON-списка целых (days/slots оперативных правил) — оборонительно."""
    if value is None:
        return []
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            return []
    if isinstance(value, bool):
        return []
    if isinstance(value, (int, float)):
        return [int(value)]
    if not isinstance(value, (list, tuple)):
        return []
    out = []
    for v in value:
        if isinstance(v, bool):
            continue
        try:
            out.append(int(v))
        except (TypeError, ValueError):
            continue
    return out


def _load_operational_rules(conn, grid_id=None) -> Dict[str, List[Dict[str, Any]]]:
    """Оперативные правила (О1/О3) — слой для сетки: замены, недоступности, закрытые дни.
    grid_id: конкретная сетка (None = активная). Возвращаются общие (grid_id NULL) + этой сетки."""
    out = {
        "substitutions": [], "room": [], "teacher": [], "class": [], "school": [],
    }
    try:
        from backend.db import active_grid_id as _active_grid_id
        gid = grid_id if grid_id not in (None, 0, "0", "") else _active_grid_id(conn)
        gid = int(gid or 1)
    except Exception:
        gid = 1
    _W = "grid_id IS NULL OR grid_id = COALESCE(?, 0)"
    try:
        for r in conn.execute(
            f"SELECT id, load_id, substitute_teacher_id, days FROM operational_teacher_substitutions WHERE {_W} ORDER BY id ASC", (gid,)
        ).fetchall():
            out["substitutions"].append({
                "id": int(r[0]),
                "load_id": int(r[1]),
                "substitute_teacher_id": int(r[2]),
                "days": _op_int_list(r[3]),
            })
    except Exception:
        pass
    for key, table, col in [
        ("room", "operational_room_unavailability", "room_id"),
        ("teacher", "operational_teacher_unavailability", "teacher_id"),
        ("class", "operational_class_unavailability", "class_id"),
    ]:
        try:
            for r in conn.execute(
                f"SELECT id, {col}, day, slots FROM {table} WHERE {_W} ORDER BY id ASC", (gid,)
            ).fetchall():
                out[key].append({
                    "id": int(r[0]), "entity_id": int(r[1]), "day": int(r[2]), "slots": _op_int_list(r[3]),
                })
        except Exception:
            pass
    try:
        for r in conn.execute(
            f"SELECT id, day, slots FROM operational_school_unavailability WHERE {_W} ORDER BY id ASC", (gid,)
        ).fetchall():
            out["school"].append({"id": int(r[0]), "day": int(r[1]), "slots": _op_int_list(r[2])})
    except Exception:
        pass
    return out


def _load_class_unavailability(conn):
    """Class unavailability slots (§12) — empty until the table/data exist."""
    try:
        return [
            {"class_id": int(r[0]), "day": int(r[1]), "lesson_no": int(r[2]) if r[2] is not None else 1}
            for r in conn.execute(
                "SELECT class_id, day, lesson_no FROM class_unavailability ORDER BY class_id ASC, day ASC, lesson_no ASC"
            ).fetchall()
        ]
    except Exception:
        return []


class ScheduleMixin:
    def _schedule_conn(self):
        return reuse_school_conn(self)

    def _sched_cols(self, conn, table_name):
        rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
        return {
            (r["name"] if isinstance(r, sqlite3.Row) else r[1]): (
                (r["type"] if isinstance(r, sqlite3.Row) else r[2]) or ""
            ).upper()
            for r in rows
        }

    def _ensure_lessons_schema(self, conn):
        cols = self._sched_cols(conn, "lessons")
        base = {"id", "load_id", "day", "slot", "room_id", "grid_id"}
        missing = base - set(cols.keys())
        has_title = "lesson_title" in cols
        load_nullable = "NOT NULL" not in str(cols.get("load_id", "")).upper()
        need_rebuild = bool(missing) or not has_title or not load_nullable
        if not cols:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS lessons (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    load_id INTEGER,
                    day INTEGER NOT NULL,
                    slot INTEGER NOT NULL,
                    room_id INTEGER,
                    lesson_title TEXT,
                    lesson_teacher TEXT,
                    lesson_class_id INTEGER,
                    grid_id INTEGER NOT NULL DEFAULT 1
                )
                """
            )
            conn.commit()
            return

        # столбец grid_id мог отсутствовать в старом файле — добавить без потери (миграция сеток)
        if "grid_id" not in cols:
            try:
                conn.execute("ALTER TABLE lessons ADD COLUMN grid_id INTEGER NOT NULL DEFAULT 1")
            except sqlite3.OperationalError:
                pass
            cols = self._sched_cols(conn, "lessons")
        if need_rebuild:
            old_load = "load_id" if "load_id" in cols else "NULL"
            old_day = "day" if "day" in cols else "1"
            old_slot = "slot" if "slot" in cols else ("lesson_no" if "lesson_no" in cols else "1")
            old_room = "room_id" if "room_id" in cols else "NULL"
            old_title = "lesson_title" if "lesson_title" in cols else "''"
            old_teacher = "lesson_teacher" if "lesson_teacher" in cols else "''"
            old_class = "lesson_class_id" if "lesson_class_id" in cols else "0"
            old_grid = "grid_id" if "grid_id" in cols else "1"
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS lessons_v3 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    load_id INTEGER,
                    day INTEGER NOT NULL,
                    slot INTEGER NOT NULL,
                    room_id INTEGER,
                    lesson_title TEXT,
                    lesson_teacher TEXT,
                    lesson_class_id INTEGER,
                    grid_id INTEGER NOT NULL DEFAULT 1
                )
                """
            )
            conn.execute(
                f"""
                INSERT INTO lessons_v3 (load_id, day, slot, room_id, lesson_title, lesson_teacher, lesson_class_id, grid_id)
                SELECT {old_load}, {old_day}, {old_slot}, {old_room}, {old_title}, {old_teacher}, {old_class}, COALESCE({old_grid}, 1)
                FROM lessons
                """
            )
            conn.execute("DROP TABLE lessons")
            conn.execute("ALTER TABLE lessons_v3 RENAME TO lessons")
            conn.commit()
            return

        if "lesson_title" not in cols:
            conn.execute("ALTER TABLE lessons ADD COLUMN lesson_title TEXT")
        if "lesson_teacher" not in cols:
            conn.execute("ALTER TABLE lessons ADD COLUMN lesson_teacher TEXT")
        if "lesson_class_id" not in cols:
            conn.execute("ALTER TABLE lessons ADD COLUMN lesson_class_id INTEGER")
        if "grid_id" not in cols:
            try:
                conn.execute("ALTER TABLE lessons ADD COLUMN grid_id INTEGER NOT NULL DEFAULT 1")
            except sqlite3.OperationalError:
                pass
        conn.commit()

    def get_schedule_class_state(self, class_id=None):
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            loads_ctx = (
                self.get_loads_context(class_id)
                if hasattr(self, "get_loads_context")
                else {"ok": True, "classes": [], "loads": []}
            )
            classes = loads_ctx.get("classes") or []
            selected_id = loads_ctx.get("selected_class_id")
            if selected_id is None and classes:
                selected_id = classes[0]["id"]

            class_ids = [int(c["id"]) for c in classes]
            all_loads = []
            lessons_rows = []
            if class_ids:
                ph = ",".join("?" for _ in class_ids)
                for cid in class_ids:
                    if hasattr(self, "get_loads"):
                        all_loads.extend(self.get_loads(cid))

                rows = conn.execute(
                    """
                    SELECT
                        ls.id,
                        ls.load_id,
                        ls.day,
                        ls.slot,
                        ls.room_id,
                        COALESCE(r.name, '') AS room_name,
                        COALESCE(ls.lesson_title, '') AS lesson_title,
                        COALESCE(ls.lesson_teacher, '') AS lesson_teacher,
                        COALESCE(ls.lesson_class_id, 0) AS lesson_class_id
                    FROM lessons ls
                    LEFT JOIN loads l ON l.id = ls.load_id
                    LEFT JOIN rooms r ON r.id = ls.room_id
                    WHERE ls.grid_id = ?
                    ORDER BY ls.day ASC, ls.slot ASC, ls.id ASC
                    """, (_grid_id(conn),)
                ).fetchall()
                class_load_ids = {int(l["id"]) for l in all_loads}
                class_id_set = set(class_ids)
                for r in rows:
                    load_side = r[1] is not None and int(r[1]) in class_load_ids
                    class_side = (int(r[8]) or 0) in class_id_set
                    if not load_side and not class_side:
                        continue
                    lessons_rows.append({
                        "id": int(r[0]),
                        "load_id": (int(r[1]) if r[1] is not None else None),
                        "day": int(r[2]),
                        "slot": int(r[3]),
                        "room_id": (int(r[4]) if r[4] is not None else None),
                        "room_name": r[5] or "",
                        "lesson_title": r[6] or "",
                        "lesson_teacher": r[7] or "",
                        "lesson_class_id": int(r[8]) or 0,
                    })

            rooms = [
                {"id": int(r[0]), "name": r[1]}
                for r in conn.execute(
                    "SELECT id, name FROM rooms ORDER BY name COLLATE NOCASE ASC, id ASC"
                ).fetchall()
            ]
            teachers = [
                {"id": int(r[0]), "name": r[1]}
                for r in conn.execute(
                    "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC"
                ).fetchall()
            ]
            tr_rows = conn.execute(
                "SELECT teacher_id, room_id FROM teacher_rooms ORDER BY teacher_id ASC, room_id ASC"
            ).fetchall()
            teacher_rooms = {}
            for tr in tr_rows:
                tid = int(tr[0])
                teacher_rooms.setdefault(str(tid), []).append(int(tr[1]))

            school_info = (
                loads_ctx.get("school_info")
                or (self.get_school_info() if hasattr(self, "get_school_info") else {})
            )

            return {
                "ok": True,
                "school_info": school_info,
                "classes": classes,
                "selected_class_id": selected_id,
                "loads": all_loads,
                "lessons": lessons_rows,
                "rooms": rooms,
                "teachers": teachers,
                "teacher_rooms": teacher_rooms,
                "teacher_off": _load_teacher_off(conn, school_info),
                "class_unavailability": _load_class_unavailability(conn),
                "operational_rules": _load_operational_rules(conn),
            }
        finally:
            if should_close:
                conn.close()

    def _teacher_week_shift(self, m1, m2, s2, hs2):
        return {"max1": m1, "max2": m2, "shift2_start": s2, "has_shift2": bool(hs2),
                "max_row": max(m1, (s2 + m2 - 1) if hs2 else m1)}

    def get_teacher_week(self, teacher_id=None):
        """П4 read-only: личная неделя педагога — дни Пн-Пт, строки уроков (физ.слот, предмет, класс, кабинет),
        сортировка по физ.слоту, стыки смен физ.номерами, недоступности (teacher_off) пометками в дне."""
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            info = read_school_settings(conn)
            sd = list(info.get("study_days") or DEFAULT_STUDY_DAYS)
            m1 = int(info.get("max_lessons_1") or DEFAULT_MAX_LESSONS_1)
            m2 = int(info.get("max_lessons_2") or DEFAULT_MAX_LESSONS_2)
            r2 = info.get("shift2_start")
            s2 = int(r2) if r2 not in (None, "") else None
            hs2 = m2 > 0 and s2 is not None
            teachers = [{"id": int(r[0]), "name": r[1]} for r in conn.execute(
                "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC").fetchall()]
            if not teachers:
                return {"ok": True, "unassigned": True, "teacher_id": None, "teacher_name": "",
                        "study_days": sd, "shift": self._teacher_week_shift(m1, m2, s2, hs2), "days": []}
            tid = int(teacher_id) if teacher_id not in (None, "", "null") else teachers[0]["id"]
            if not any(t["id"] == tid for t in teachers):
                tid = teachers[0]["id"]
            tname = next((t["name"] for t in teachers if t["id"] == tid), "")
            ndays = min(5, len(sd))
            shift = self._teacher_week_shift(m1, m2, s2, hs2)
            meta = {}
            load_ids = []
            try:
                for r in conn.execute(
                    """SELECT l.id, COALESCE(CAST(cls.grade AS TEXT),'') || COALESCE(cls.letter,''),
                              COALESCE(cls.shift,1), COALESCE(cls.id,0), COALESCE(subj.name,''), COALESCE(subj.color,'')
                       FROM loads l JOIN classes cls ON cls.id=l.class_id LEFT JOIN subjects subj ON subj.id=l.subject_id
                       WHERE l.teacher_id=? OR (COALESCE(l.teacher_is_homeroom,0)=1 AND cls.homeroom_teacher_id=?)""",
                    (tid, tid)).fetchall():
                    load_ids.append(int(r[0]))
                    meta[int(r[0])] = (r[1] or "Класс", int(r[2]) if r[2] is not None else 1, int(r[3]) or 0, r[4] or "", r[5] or "")
            except Exception:
                pass
            by_day = [[] for _ in range(ndays + 1)]
            try:
                q = """SELECT ls.id, ls.load_id, ls.day, ls.slot, COALESCE(r.name,''), COALESCE(ls.lesson_title,''),
                           COALESCE(CAST(cls.grade AS TEXT),'') || COALESCE(cls.letter,''), COALESCE(cls.shift,1), COALESCE(cls.id,0)
                       FROM lessons ls LEFT JOIN rooms r ON r.id=ls.room_id LEFT JOIN classes cls ON cls.id=ls.lesson_class_id
                       WHERE ls.load_id IN (%s) OR (ls.load_id IS NULL AND COALESCE(ls.lesson_teacher,'')=?)
                        AND ls.grid_id = %s""" % (
                    ",".join("?" for _ in load_ids) if load_ids else "NULL", _grid_id(conn))
                args = (load_ids + [tname]) if load_ids else [tname]
                for r in conn.execute(q, args).fetchall():
                    day = int(r[2]); slot = int(r[3]) if r[3] is not None else 1
                    lid = r[1]
                    if lid is not None and int(lid) in meta:
                        cl, csh, cid, sn, sc = meta[int(lid)]; offplan = False
                    else:
                        cl = r[6] or "Класс"; csh = int(r[7]) if r[7] is not None else 1
                        cid = int(r[8]) if r[8] else 0; sn = r[5] or "Урок"; sc = ""; offplan = True
                    sh_no = slot; ov = False
                    if hs2 and csh == 2 and s2 is not None and slot >= s2:
                        sh_no = slot - s2 + 1
                        if slot <= m1: ov = True
                    if 1 <= day <= ndays:
                        by_day[day].append({"lesson_id": int(r[0]), "load_id": (int(lid) if lid is not None else None),
                                            "day": day, "slot": slot, "shift_no": sh_no, "class_shift": csh, "overlap": ov,
                                            "room_name": r[4] or "", "subject_name": sn, "subject_color": sc,
                                            "class_label": cl, "class_id": cid, "is_offplan": offplan})
            except Exception:
                pass
            day_to_num = {str(x).strip(): i + 1 for i, x in enumerate(sd)}
            off_by_day = {}
            try:
                for d, ln in conn.execute("SELECT day, lesson_no FROM teacher_off WHERE teacher_id=? ORDER BY day,lesson_no", (tid,)).fetchall():
                    dn = d if isinstance(d, int) else (int(d) if str(d).strip().isdigit() else day_to_num.get(str(d).strip()))
                    if dn is None:
                        continue
                    ln = int(ln)
                    if 1 <= dn <= ndays:
                        off_by_day.setdefault(dn, []).append(ln)
            except Exception:
                pass
            days = []
            for i in range(ndays):
                dn = i + 1
                offs = off_by_day.get(dn, [])
                wd = False
                if offs:
                    a1 = all(n in offs for n in range(1, m1 + 1))
                    a2 = hs2 and s2 is not None and all(n in offs for n in range(s2, s2 + m2))
                    wd = bool(a1 or a2)
                days.append({"day": dn, "label": sd[i], "lessons": sorted(by_day[dn], key=lambda x: (x["slot"], x["lesson_id"])),
                             "off_slots": offs, "whole_day_off": wd})
            return {"ok": True, "unassigned": False, "teacher_id": tid, "teacher_name": tname,
                    "study_days": sd, "shift": shift, "days": days}
        finally:
            if should_close:
                conn.close()

    def set_class_unavailability(self, class_id, day, lesson_no, unavailable=True, note="", spread_parallel=False):
        """К6: (не)доступность класса в день+слот; spread_parallel — на всю параллель."""
        cid = int(class_id)
        day = int(day)
        slot = int(lesson_no)
        if day < 1 or day > 5:
            return {"ok": False, "error": "День должен быть от 1 до 5"}
        if slot < 1:
            return {"ok": False, "error": "Номер слота должен быть больше 0"}

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cls_row = cur.execute("SELECT id, grade FROM classes WHERE id = ?", (cid,)).fetchone()
            if not cls_row:
                return {"ok": False, "error": "Класс не найден"}

            conn.execute(
                """CREATE TABLE IF NOT EXISTS class_unavailability(
                    class_id INTEGER NOT NULL,
                    day INTEGER NOT NULL,
                    lesson_no INTEGER NOT NULL,
                    note TEXT,
                    PRIMARY KEY (class_id, day, lesson_no),
                    FOREIGN KEY(class_id) REFERENCES classes(id)
                )"""
            )

            grade = cls_row[1]
            if spread_parallel:
                targets = [int(r[0]) for r in cur.execute("SELECT id FROM classes WHERE grade = ?", (grade,)).fetchall()]
            else:
                targets = [cid]

            applied = []
            if unavailable:
                for t in targets:
                    cur.execute(
                        "INSERT INTO class_unavailability(class_id, day, lesson_no, note) VALUES(?, ?, ?, ?) "
                        "ON CONFLICT(class_id, day, lesson_no) DO UPDATE SET note = excluded.note",
                        (t, day, slot, note or ""),
                    )
                    applied.append(t)
            else:
                for t in targets:
                    cur.execute("DELETE FROM class_unavailability WHERE class_id = ? AND day = ? AND lesson_no = ?", (t, day, slot))
                    applied.append(t)
            conn.commit()
            return {"ok": True, "class_id": cid, "day": day, "lesson_no": slot, "unavailable": bool(unavailable), "applied": applied}

    def set_class_lessons(self, class_id, entries):
        cid = int(class_id)
        items = entries if isinstance(entries, list) else []
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            gid = _grid_id(conn)
            conn.execute(
                "DELETE FROM lessons WHERE grid_id = ? AND (load_id IN (SELECT id FROM loads WHERE class_id = ?) OR lesson_class_id = ?)",
                (gid, cid, cid),
            )
            inserted = 0
            for it in items:
                if not isinstance(it, dict):
                    continue
                lid_raw = it.get("load_id")
                lid = int(lid_raw) if lid_raw not in (None, "", "null") else None
                day = int(it["day"])
                slot = int(it["slot"])
                rid_raw = it.get("room_id")
                rid = int(rid_raw) if rid_raw not in (None, "", "null") else None
                ltitle = str(it.get("lesson_title") or "")
                lteacher = str(it.get("lesson_teacher") or "")
                lclass = cid if lid is None else None
                if lid is None:
                    conn.execute(
                        "DELETE FROM lessons WHERE grid_id = ? AND load_id IS NULL AND (lesson_class_id = ? OR lesson_class_id IS NULL) AND day = ? AND slot = ?",
                        (gid, lclass if lclass is not None else cid, day, slot),
                    )
                conn.execute(
                    "INSERT INTO lessons (grid_id, load_id, day, slot, room_id, lesson_title, lesson_teacher, lesson_class_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (gid, lid, day, slot, rid, ltitle, lteacher, lclass),
                )
                inserted += 1
            conn.commit()
            return {"ok": True, "count": inserted}
        finally:
            if should_close:
                conn.close()

    # О5: «Очистить сетку» — удалить ВСЕ уроки всех классов тем же кодом, что
    # «Отмена»/ручное снятие (set_class_lessons): для каждого класса
    # DELETE ... load_id IN (loads класса) OR lesson_class_id. Покрывает уроки
    # делений (child loads с class_id) и произвольные уроки (lesson_class_id).
    # Нагрузки, справочники и пары (subject_pairs) НЕ трогаем — только lessons.
    def _clear_all_lessons(self, conn, grid_id: int = None) -> int:
        cur = conn.cursor()
        gid = grid_id if grid_id is not None else _grid_id(conn)
        total = 0
        class_ids = [int(r[0]) for r in cur.execute("SELECT id FROM classes").fetchall()]
        for cid in class_ids:
            cur.execute(
                "DELETE FROM lessons WHERE grid_id = ? AND (load_id IN (SELECT id FROM loads WHERE class_id = ?) OR lesson_class_id = ?)",
                (gid, cid, cid),
            )
            total += cur.rowcount if cur.rowcount is not None else 0
        cur.execute("DELETE FROM lessons WHERE grid_id = ? AND load_id IS NULL AND lesson_class_id IS NULL", (gid,))
        total += cur.rowcount if cur.rowcount is not None else 0
        return total

    def clear_grid(self) -> Dict:
        """О5: удалить все уроки активной сетки (нагрузки/справочники/пары не трогаем)."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            total = self._clear_all_lessons(conn)
            conn.commit()
            return {"ok": True, "count": total}
        except Exception as e:
            try:
                conn.rollback()
            except Exception:
                pass
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    # О5: буфер копии сетки (переживает перезапуск — app_state.json grid_copy по пути школы).
    def get_grid_copy_info(self) -> Dict:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта", "has_buffer": False, "count": 0}
        try:
            snap = load_grid_copy(self.current_school_path)
            return {
                "ok": True,
                "has_buffer": isinstance(snap, list) and len(snap) > 0,
                "count": len(snap) if isinstance(snap, list) else 0,
            }
        except Exception as e:
            return {"ok": False, "error": str(e), "has_buffer": False, "count": 0}

    def copy_grid_to_buffer(self) -> Dict:
        """О5: сохранить текущую сетку (все строки lessons) в буфер — источник для «Вставить». """
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            cols = self._sched_cols(conn, "lessons")
            sel = "load_id, day, slot, room_id, lesson_title, lesson_teacher, lesson_class_id"
            if "pair_id" in cols:
                sel += ", pair_id"
            rows = conn.execute(f"SELECT {sel} FROM lessons WHERE grid_id = ? ORDER BY id ASC", (_grid_id(conn),)).fetchall()
            snapshot = []
            has_pair = "pair_id" in cols
            idx = 0
            for r in rows:
                d = {
                    "load_id": (int(r[idx]) if r[idx] is not None else None),
                    "day": int(r[idx + 1]),
                    "slot": int(r[idx + 2]),
                    "room_id": (int(r[idx + 3]) if r[idx + 3] is not None else None),
                    "lesson_title": r[idx + 4] or "",
                    "lesson_teacher": r[idx + 5] or "",
                    "lesson_class_id": (int(r[idx + 6]) if r[idx + 6] is not None else None),
                }
                if has_pair:
                    d["pair_id"] = (int(r[idx + 7]) if r[idx + 7] is not None else None)
                snapshot.append(d)
            save_grid_copy(self.current_school_path, snapshot)
            return {"ok": True, "count": len(snapshot)}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def paste_grid_from_buffer(self) -> Dict:
        """О5: заменить сетку содержимым буфера (тот же код записи, что постановка уроков)."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        snapshot = load_grid_copy(self.current_school_path)
        if not isinstance(snapshot, list) or not snapshot:
            return {"ok": False, "error": "Буфер копии сетки пуст — сначала скопируйте сетку"}
        conn, should_close = self._schedule_conn()
        try:
            self._ensure_lessons_schema(conn)
            cols = self._sched_cols(conn, "lessons")
            has_pair = "pair_id" in cols
            cleared = self._clear_all_lessons(conn)
            inserted = 0
            for d in snapshot:
                if not isinstance(d, dict):
                    continue
                lid = d.get("load_id")
                load_id = int(lid) if lid not in (None, "", "null") else None
                day = int(d.get("day", 1))
                slot = int(d.get("slot", 1))
                rid = d.get("room_id")
                room_id = int(rid) if rid not in (None, "", "null") else None
                ltitle = str(d.get("lesson_title") or "")
                lteacher = str(d.get("lesson_teacher") or "")
                lclass = d.get("lesson_class_id")
                lesson_class_id = int(lclass) if lclass not in (None, "", "null") else None
                if has_pair:
                    pid = d.get("pair_id")
                    pair_id = int(pid) if pid not in (None, "", "null") else None
                    conn.execute(
                        "INSERT INTO lessons (grid_id, load_id, day, slot, room_id, lesson_title, lesson_teacher, lesson_class_id, pair_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (_grid_id(conn), load_id, day, slot, room_id, ltitle, lteacher, lesson_class_id, pair_id),
                    )
                else:
                    conn.execute(
                        "INSERT INTO lessons (grid_id, load_id, day, slot, room_id, lesson_title, lesson_teacher, lesson_class_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (_grid_id(conn), load_id, day, slot, room_id, ltitle, lteacher, lesson_class_id),
                    )
                inserted += 1
            conn.commit()
            return {"ok": True, "cleared": cleared, "count": inserted}
        except Exception as e:
            try:
                conn.rollback()
            except Exception:
                pass
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()