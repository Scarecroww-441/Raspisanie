import sqlite3

from backend.db import reuse_school_conn


def _homeroom_map(conn: sqlite3.Connection) -> dict:
    """КЧ1: class_id → (homeroom_teacher_id or None, homeroom_teacher_name or '').
    Единственная точка чтения «классрук класса»."""
    try:
        rows = conn.execute(
            "SELECT c.id, c.homeroom_teacher_id, COALESCE(t.name, '') AS hname "
            "FROM classes c LEFT JOIN teachers t ON t.id = c.homeroom_teacher_id"
        ).fetchall()
    except sqlite3.OperationalError:
        return {}
    out = {}
    for r in rows:
        out[int(r[0])] = (int(r[1]) if r[1] is not None else None, r[2] or "")
    return out


def _resolve_load_teacher(load, hmap) -> tuple:
    """КЧ1: (teacher_id, teacher_name, homeroom_unresolved) для нагрузки.
    Маркер teacher_is_homeroom=1 → классрук load'ового класса. Единая точка резолва."""
    is_hr = int(load.get("teacher_is_homeroom") or 0)
    if is_hr:
        rtid, rname = hmap.get(int(load.get("class_id") or 0), (None, ""))
        return rtid, rname or "", rtid is None
    tid = load.get("teacher_id")
    return (int(tid) if tid is not None else None), (load.get("teacher_name") or ""), False


class LoadsMixin:
    def _loads_conn(self):
        return reuse_school_conn(self)

    def _loads_cols(self, conn, table_name):
        rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
        return {
            (r["name"] if isinstance(r, sqlite3.Row) else r[1]): (
                (r["type"] if isinstance(r, sqlite3.Row) else r[2]) or ""
            ).upper()
            for r in rows
        }

    def _pick_col(self, cols, candidates):
        for name in candidates:
            if name in cols:
                return name
        return None

    def _ensure_loads_schema(self, conn):
        cols = self._loads_cols(conn, "loads")
        if not cols:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS loads (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    class_id INTEGER NOT NULL,
                    subject_id INTEGER NOT NULL,
                    teacher_id INTEGER,
                    hours INTEGER NOT NULL DEFAULT 0,
                    pair_mode INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT 'manual',
                    parent_load_id INTEGER,
                    subgroup_label TEXT,
                    comp_key TEXT NOT NULL DEFAULT '',
                    half_no INTEGER,
                    is_extra INTEGER NOT NULL DEFAULT 0,
                    note TEXT DEFAULT ''
                )
                """
            )
            cols = self._loads_cols(conn, "loads")

        additions = {
            "class_id": "INTEGER",
            "subject_id": "INTEGER",
            "teacher_id": "INTEGER",
            "hours": "INTEGER NOT NULL DEFAULT 0",
            "pair_mode": "INTEGER NOT NULL DEFAULT 0",
            "source": "TEXT NOT NULL DEFAULT 'manual'",
            "parent_load_id": "INTEGER",
            "subgroup_label": "TEXT",
            "comp_key": "TEXT NOT NULL DEFAULT ''",
            "half_no": "INTEGER",
            "is_extra": "INTEGER NOT NULL DEFAULT 0",
            "note": "TEXT DEFAULT ''",
            # КЧ1: маркер «педагог нагрузки = классрук этого класса» (резолвится в
            # get_loads/get_teacher_loads в одну точку). 1 → teacher_id игнорируется.
            "teacher_is_homeroom": "INTEGER NOT NULL DEFAULT 0",
            # А9: «сдвоенные уроки» нагрузки: 0=можно (по умолчанию, без эффектов),
            # 1=нельзя (решатель никогда не ставит два подряд), 2=любит (бонус за двойку одной смены).
            "double_mode": "INTEGER NOT NULL DEFAULT 0",
        }
        added = False
        for col_name, ddl in additions.items():
            aliases = {
                "class_id": ("class_id", "cls_id", "id_class", "class"),
                "subject_id": ("subject_id", "subj_id", "id_subject", "subject"),
                "teacher_id": ("teacher_id", "teach_id", "id_teacher", "teacher"),
                "hours": ("hours", "hours_per_week", "weekly_hours", "lessons_per_week"),
            }.get(col_name, (col_name,))
            if not any(a in cols for a in aliases):
                conn.execute(f"ALTER TABLE loads ADD COLUMN {col_name} {ddl}")
                added = True

        if added:
            conn.commit()
        cols = self._loads_cols(conn, "loads")

        s = {
            "cols": cols,
            "id_col": "id" if "id" in cols else "rowid",
            "class_col": self._pick_col(cols, ("class_id", "cls_id", "id_class", "class")),
            "subject_col": self._pick_col(cols, ("subject_id", "subj_id", "id_subject", "subject")),
            "teacher_col": self._pick_col(cols, ("teacher_id", "teach_id", "id_teacher", "teacher")),
            "hours_col": self._pick_col(cols, ("hours", "hours_per_week", "weekly_hours", "lessons_per_week")),
            "pair_mode_col": "pair_mode" if "pair_mode" in cols else None,
            "source_col": "source" if "source" in cols else None,
            "parent_col": "parent_load_id" if "parent_load_id" in cols else None,
            "subgroup_col": "subgroup_label" if "subgroup_label" in cols else None,
            "comp_key_col": "comp_key" if "comp_key" in cols else None,
            "half_no_col": "half_no" if "half_no" in cols else None,
            "extra_col": "is_extra" if "is_extra" in cols else None,
            "note_col": "note" if "note" in cols else None,
            # КЧ1: маркер «педагог нагрузки = классрук этого класса».
            "teacher_homeroom_col": "teacher_is_homeroom" if "teacher_is_homeroom" in cols else None,
            # А9: режим сдвоенных уроков нагрузки (0=можно/1=нельзя/2=любит).
            "double_mode_col": "double_mode" if "double_mode" in cols else None,
        }

        self._migrate_half_subjects(conn, s)

        # Д1.2 «пара предметов»: две обычные нагрузки одного класса ходят в одном слоте
        # двумя подгруппами (эталон «Био/Геом»). Нагрузки остаются обычными (свои часы,
        # уроки, кабинеты); связь живёт в отдельной таблице subject_pairs и не трогает
        # схему loads. Удаление нагрузки развязывает пару (триггер в delete_load).
        try:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS subject_pairs ("
                "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "class_id INTEGER NOT NULL, "
                "load_a_id INTEGER NOT NULL, "
                "load_b_id INTEGER NOT NULL)"
            )
            conn.commit()
        except Exception:
            pass

        return s

    def _migrate_subgroup_shared_hours(self, conn, s):
        parent_col = s.get("parent_col")
        hours_col = s.get("hours_col")
        id_col = s.get("id_col")
        if not (parent_col and hours_col and id_col):
            return

        parent_rows = conn.execute(
            f"SELECT {id_col}, COALESCE({hours_col}, 0) AS h FROM loads WHERE {parent_col} IS NULL"
        ).fetchall()
        changed = False
        for pr in parent_rows:
            pid = int(pr[0])
            p_hrs = int(pr[1] or 0)
            sub_rows = conn.execute(
                f"SELECT COALESCE({hours_col}, 0) AS h FROM loads WHERE {parent_col} = ?",
                (pid,),
            ).fetchall()
            if not sub_rows:
                continue
            sub_sum = sum(int(sr[0] or 0) for sr in sub_rows)
            shared_hrs = sub_sum if (p_hrs == 0 and sub_sum > 0) else (p_hrs if p_hrs > 0 else sub_sum)
            if p_hrs != shared_hrs:
                conn.execute(f"UPDATE loads SET {hours_col} = ? WHERE {id_col} = ?", (shared_hrs, pid))
                changed = True
            conn.execute(
                f"UPDATE loads SET {hours_col} = 0 WHERE {parent_col} = ? AND COALESCE({hours_col}, 0) != 0",
                (pid,),
            )
            changed = True

        if changed:
            conn.commit()

    def _migrate_half_subjects(self, conn, s):
        """Дочерние нагрузки (половины деления) хранят СОБСТВЕННЫЙ предмет в
        subject_id. Миграция: половинкам с NULL-предметом проставляем предмет
        родителя, чтобы ничего не потерять (JOIN по subjects в get_loads иначе
        молча скрывает такую половину)."""
        parent_col = s.get("parent_col")
        subject_col = s.get("subject_col")
        id_col = s.get("id_col")
        if not (parent_col and subject_col and id_col):
            return
        halves = conn.execute(
            f"SELECT {id_col}, {parent_col} FROM loads WHERE {parent_col} IS NOT NULL AND {subject_col} IS NULL"
        ).fetchall()
        changed = False
        for h in halves:
            hid = int(h[0])
            pid = int(h[1])
            prow = conn.execute(
                f"SELECT {subject_col} FROM loads WHERE {id_col} = ?", (pid,)
            ).fetchone()
            if prow and prow[0] is not None:
                conn.execute(
                    f"UPDATE loads SET {subject_col} = ? WHERE {id_col} = ?",
                    (int(prow[0]), hid),
                )
                changed = True
        if changed:
            conn.commit()

    def split_load(self, load_id, second_teacher_id=None, comp_key=None):
        lid = int(load_id)
        second_tid = int(second_teacher_id) if second_teacher_id not in (None, "", "null") else None
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            self._migrate_subgroup_shared_hours(conn, s)

            parent_col = s.get("parent_col")
            sub_col = s.get("subgroup_col")
            comp_col = s.get("comp_key_col")
            half_col = s.get("half_no_col")
            if not parent_col:
                return {"ok": False, "error": "Колонка parent_load_id недоступна"}

            row = conn.execute(f"SELECT * FROM loads WHERE {s['id_col']} = ?", (lid,)).fetchone()
            if not row:
                return {"ok": False, "error": "Нагрузка не найдена"}

            data = dict(row) if isinstance(row, sqlite3.Row) else {}
            if data.get(parent_col) is not None:
                return {"ok": False, "error": "Нельзя разделить уже являющуюся половинкой строку"}

            existing_subs = conn.execute(
                f"SELECT {s['id_col']} FROM loads WHERE {parent_col} = ? ORDER BY {s['id_col']} ASC",
                (lid,),
            ).fetchall()
            if existing_subs:
                return {"ok": True, "already_split": True, "parent_id": lid}

            cid = int(data[s["class_col"]])
            sid = int(data[s["subject_col"]])
            shared_hrs = int(data[s["hours_col"]] or 0)
            first_tid = int(data[s["teacher_col"]]) if (s["teacher_col"] and data.get(s["teacher_col"]) is not None) else None
            ext = int(data[s["extra_col"]] or 0) if s["extra_col"] else 0
            # КЧ1: если родитель — «класс.рук.», половины наследуют маркер (тот же резолв).
            parent_hr = int(data.get("teacher_is_homeroom") or 0)
            resolved_comp = (str(comp_key).strip() if comp_key and str(comp_key).strip() else "Общий")
            t2 = second_tid if second_tid is not None else first_tid
            half_specs = (
                (1, f"{resolved_comp}, 1-я половина", first_tid),
                (2, f"{resolved_comp}, 2-я половина", t2),
            )

            created_ids = []
            for half_num, lbl, t_id in half_specs:
                cols = [s["class_col"], s["subject_col"], s["hours_col"], parent_col]
                vals = [cid, sid, 0, lid]
                if s["teacher_col"]:
                    # КЧ1: половина «класс.рук.» наследует маркер, teacher_id в БД пустой.
                    t_id_to_store = None if parent_hr else t_id
                    cols.append(s["teacher_col"])
                    vals.append(t_id_to_store)
                if sub_col:
                    cols.append(sub_col)
                    vals.append(lbl)
                if comp_col:
                    cols.append(comp_col)
                    vals.append(resolved_comp)
                if half_col:
                    cols.append(half_col)
                    vals.append(half_num)
                if s["extra_col"]:
                    cols.append(s["extra_col"])
                    vals.append(ext)
                # КЧ1: маркер «класс.рук.» для половины.
                if parent_hr and s.get("teacher_homeroom_col"):
                    cols.append(s["teacher_homeroom_col"])
                    vals.append(1)
                ph = ",".join("?" for _ in vals)
                cur = conn.execute(f"INSERT INTO loads ({', '.join(cols)}) VALUES ({ph})", vals)
                created_ids.append(cur.lastrowid)

            set_parent = []
            vals_parent = []
            if s["hours_col"]:
                set_parent.append(f"{s['hours_col']} = ?")
                vals_parent.append(shared_hrs)
            if s["teacher_col"]:
                set_parent.append(f"{s['teacher_col']} = NULL")
            if comp_col:
                set_parent.append(f"{comp_col} = ?")
                vals_parent.append(resolved_comp)
            if set_parent:
                vals_parent.append(lid)
                conn.execute(f"UPDATE loads SET {', '.join(set_parent)} WHERE {s['id_col']} = ?", vals_parent)

            conn.commit()
            return {"ok": True, "parent_id": lid, "subgroup_ids": created_ids, "comp_key": resolved_comp, "hours": shared_hrs}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def create_subject_pair(self, class_id, load_a_id, load_b_id):
        """Д1.2 «пара предметов»: связь двух ОБЫЧНЫХ нагрузок одного класса (разные
        предметы), которые ходят в одном слоте двумя подгруппами (эталон «Био/Геом»).
        Часы/уроки/кабинеты у каждой нагрузки свои и не переносятся; связь — только
        предметная пометка для UI («в паре с …», совместная постановка)."""
        cid = int(class_id)
        a = int(load_a_id); b = int(load_b_id)
        if a == b:
            return {"ok": False, "error": "Нельзя составить пару нагрузки самой с собой"}
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            p_col = s.get("parent_col"); id_col = s.get("id_col"); cls_col = s.get("class_col"); subj_col = s.get("subject_col")
            if not (p_col and id_col and cls_col and subj_col):
                return {"ok": False, "error": "Схема loads недоступна"}
            def load_row(lid):
                r = conn.execute(f"SELECT * FROM loads WHERE {id_col} = ?", (lid,)).fetchone()
                return dict(r) if isinstance(r, sqlite3.Row) else {}
            ra = load_row(a); rb = load_row(b)
            if not ra or not rb:
                return {"ok": False, "error": "Одна из нагрузок пары не найдена"}
            if int(ra.get(cls_col) or -1) != cid or int(rb.get(cls_col) or -1) != cid:
                return {"ok": False, "error": "Обе нагрузки пары должны быть одного класса"}
            if ra.get(p_col) is not None or rb.get(p_col) is not None:
                return {"ok": False, "error": "Пара составляется только из обычных нагрузок (не половин деления)"}
            if int(ra.get(subj_col) or -1) == int(rb.get(subj_col) or -2):
                return {"ok": False, "error": "Пара предметов — это два РАЗНЫХ предмета"}
            exist = conn.execute(
                "SELECT id FROM subject_pairs WHERE class_id = ? AND ((load_a_id = ? AND load_b_id = ?) OR (load_a_id = ? AND load_b_id = ?))",
                (cid, a, b, b, a),
            ).fetchone()
            if exist:
                return {"ok": False, "error": "Такая пара уже существует", "pair_id": int(exist[0])}
            already = conn.execute(
                "SELECT id FROM subject_pairs WHERE class_id = ? AND (load_a_id IN (?,?) OR load_b_id IN (?,?))",
                (cid, a, b, a, b),
            ).fetchone()
            if already:
                return {"ok": False, "error": "Одна из нагрузок уже состоит в паре предметов", "pair_id": int(already[0])}
            cur = conn.execute(
                "INSERT INTO subject_pairs (class_id, load_a_id, load_b_id) VALUES (?, ?, ?)", (cid, a, b)
            )
            conn.commit()
            return {"ok": True, "pair_id": cur.lastrowid, "class_id": cid, "load_a_id": a, "load_b_id": b}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def unbind_subject_pair(self, pair_id):
        pid = int(pair_id)
        conn, should_close = self._loads_conn()
        try:
            self._ensure_loads_schema(conn)
            cur = conn.execute("DELETE FROM subject_pairs WHERE id = ?", (pid,))
            conn.commit()
            return {"ok": True, "deleted": cur.rowcount}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def list_subject_pairs(self, class_id=None):
        conn, should_close = self._loads_conn()
        try:
            self._ensure_loads_schema(conn)
            if class_id is not None:
                rows = conn.execute("SELECT id, class_id, load_a_id, load_b_id FROM subject_pairs WHERE class_id = ?", (int(class_id),)).fetchall()
            else:
                rows = conn.execute("SELECT id, class_id, load_a_id, load_b_id FROM subject_pairs").fetchall()
            return {"ok": True, "subject_pairs": [{"id": int(r[0]), "class_id": int(r[1]), "load_a_id": int(r[2]), "load_b_id": int(r[3])} for r in rows]}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def merge_load(self, load_id):
        lid = int(load_id)
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            parent_col = s.get("parent_col")
            if not parent_col:
                return {"ok": False, "error": "Колонка parent_load_id недоступна"}

            row = conn.execute(f"SELECT * FROM loads WHERE {s['id_col']} = ?", (lid,)).fetchone()
            if not row:
                return {"ok": False, "error": "Нагрузка не найдена"}

            data = dict(row) if isinstance(row, sqlite3.Row) else {}
            root_id = int(data[parent_col]) if data.get(parent_col) is not None else lid
            root_row = conn.execute(f"SELECT * FROM loads WHERE {s['id_col']} = ?", (root_id,)).fetchone()
            root_data = dict(root_row) if isinstance(root_row, sqlite3.Row) else {}

            subs = conn.execute(
                f"SELECT * FROM loads WHERE {parent_col} = ? ORDER BY {s['id_col']} ASC",
                (root_id,),
            ).fetchall()
            sub_dicts = [dict(r) if isinstance(r, sqlite3.Row) else {} for r in subs]

            parent_hrs = int(root_data.get(s["hours_col"]) or 0) if s["hours_col"] else 0
            sub_hrs = max([int(d.get(s["hours_col"]) or 0) for d in sub_dicts] or [0]) if s["hours_col"] else 0
            shared_hrs = parent_hrs if parent_hrs > 0 else sub_hrs

            first_tid = None
            for d in sub_dicts:
                if s["teacher_col"] and d.get(s["teacher_col"]) is not None:
                    first_tid = int(d[s["teacher_col"]])
                    break

            set_parts = []
            vals = []
            if s["hours_col"]:
                set_parts.append(f"{s['hours_col']} = ?")
                vals.append(shared_hrs)
            if s["teacher_col"]:
                set_parts.append(f"{s['teacher_col']} = ?")
                vals.append(first_tid)
            if s.get("subgroup_col"):
                set_parts.append(f"{s['subgroup_col']} = NULL")
            if s.get("comp_key_col"):
                set_parts.append(f"{s['comp_key_col']} = ''")
            if s.get("half_no_col"):
                set_parts.append(f"{s['half_no_col']} = NULL")

            if set_parts:
                vals.append(root_id)
                conn.execute(f"UPDATE loads SET {', '.join(set_parts)} WHERE {s['id_col']} = ?", vals)

            conn.execute(f"DELETE FROM loads WHERE {parent_col} = ?", (root_id,))
            conn.commit()
            return {"ok": True, "load_id": root_id, "hours": shared_hrs}
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def _get_allowed_teachers_by_subject(self, conn, subject_id):
        sid = int(subject_id)
        tables = {
            r[0] if not isinstance(r, sqlite3.Row) else r["name"]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        link_table = None
        for candidate in ("teacher_subjects", "subject_teachers", "teacher_subject"):
            if candidate in tables:
                link_table = candidate
                break

        if not link_table:
            rows = conn.execute(
                "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC"
            ).fetchall()
            return [{"id": int(r[0]), "name": r[1]} for r in rows]

        l_cols = self._loads_cols(conn, link_table)
        t_col = self._pick_col(l_cols, ("teacher_id", "teach_id", "id_teacher")) or next(iter(l_cols.keys()))
        s_col = self._pick_col(l_cols, ("subject_id", "subj_id", "id_subject")) or list(l_cols.keys())[1]

        rows = conn.execute(
            f"""
            SELECT DISTINCT t.id, t.name
            FROM teachers t
            JOIN {link_table} ts ON ts.{t_col} = t.id
            WHERE ts.{s_col} = ?
            ORDER BY t.name COLLATE NOCASE ASC
            """,
            (sid,),
        ).fetchall()
        return [{"id": int(r[0]), "name": r[1]} for r in rows]

    def _default_plan_hours(self, conn, class_id, subject_id):
        cls_cols = self._loads_cols(conn, "classes")
        g_col = self._pick_col(cls_cols, ("grade", "grade_num", "parallel", "class_grade"))
        if not g_col:
            return 1
        c_row = conn.execute(f"SELECT {g_col} FROM classes WHERE id = ?", (int(class_id),)).fetchone()
        if not c_row:
            return 1
        grade_val = c_row[0] if not isinstance(c_row, sqlite3.Row) else c_row[g_col]

        plan_cols = self._loads_cols(conn, "plan")
        if not plan_cols:
            return 1
        p_grade = self._pick_col(plan_cols, ("grade", "parallel")) or "grade"
        p_hours = self._pick_col(plan_cols, ("hours_per_week", "hours")) or "hours_per_week"
        p_row = conn.execute(
            f"SELECT {p_hours} FROM plan WHERE {p_grade} = ? AND subject_id = ?",
            (grade_val, int(subject_id)),
        ).fetchone()
        if not p_row:
            return 1
        h = p_row[0] if not isinstance(p_row, sqlite3.Row) else p_row[p_hours]
        try:
            return max(0, int(h))
        except (TypeError, ValueError):
            return 1

    def get_loads_context(self, class_id=None):
        conn, should_close = self._loads_conn()
        try:
            self._ensure_loads_schema(conn)
            cls_cols = self._loads_cols(conn, "classes")
            g_col = self._pick_col(cls_cols, ("grade", "grade_num", "parallel", "class_grade")) or "grade"
            l_col = self._pick_col(cls_cols, ("letter", "name", "title"))
            shift_col = "shift" if "shift" in cls_cols else None
            mlpd_col = "max_lessons_per_day" if "max_lessons_per_day" in cls_cols else None
            mlpd_expr = f"COALESCE({mlpd_col}, '')" if mlpd_col else "''"

            lbl_expr = f"COALESCE({l_col}, '')" if l_col else "''"
            sh_expr = shift_col if shift_col else "1"

            c_rows = conn.execute(
                f"""
                SELECT classes.id, {g_col} AS g, {lbl_expr} AS lbl, {sh_expr} AS sh, {mlpd_expr} AS mlpd,
                       classes.homeroom_teacher_id, COALESCE(ht.name, '') AS homeroom_teacher_name
                FROM classes
                LEFT JOIN teachers ht ON ht.id = classes.homeroom_teacher_id
                ORDER BY CAST({g_col} AS INTEGER) ASC, {lbl_expr} COLLATE NOCASE ASC, classes.id ASC
                """
            ).fetchall()

            classes = []
            for r in c_rows:
                row = dict(r) if isinstance(r, sqlite3.Row) else {
                    "id": r[0], "g": r[1], "lbl": r[2], "sh": r[3], "mlpd": r[4],
                    "homeroom_teacher_id": r[5], "homeroom_teacher_name": r[6],
                }
                mlpd_raw = row["mlpd"]
                mlpd_val = None
                if mlpd_raw not in ("", None):
                    try:
                        mlpd_val = int(mlpd_raw)
                    except (TypeError, ValueError):
                        mlpd_val = None
                classes.append({
                    "id": int(row["id"]),
                    "grade": row["g"],
                    "letter": row["lbl"] or "",
                    "label": f"{row['g']}{row['lbl'] or ''}",
                    "shift": int(row["sh"] or 1),
                    "max_lessons_per_day": mlpd_val,
                    # КЧ1: классрук класса (единственное место истины) — для «класс.рук.» в выпадающем списке педагога.
                    "homeroom_teacher_id": int(row["homeroom_teacher_id"]) if row.get("homeroom_teacher_id") is not None else None,
                    "homeroom_teacher_name": row.get("homeroom_teacher_name") or "",
                })

            plan_cols = self._loads_cols(conn, "plan")
            p_grade = (self._pick_col(plan_cols, ("grade", "parallel")) or "grade") if plan_cols else None
            p_hours = (self._pick_col(plan_cols, ("hours_per_week", "hours")) or "hours_per_week") if plan_cols else None

            for c in classes:
                c["loads"] = self.get_loads(c["id"])
                c_plan_map = {}
                if plan_cols and p_grade and p_hours:
                    for pr in conn.execute(
                        f"SELECT subject_id, {p_hours} FROM plan WHERE {p_grade} = ?",
                        (c["grade"],),
                    ).fetchall():
                        c_plan_map[str(int(pr[0]))] = int(pr[1] or 0)
                c["plan_hours_map"] = c_plan_map

            # У13: честность индикатора классов — «не всё размещено»: часы плана нагрузок класса,
            # не покрытые поставленными уроками (один запрос по всем классам, без N обращений к БД).
            # Если таблицы lessons ещё нет (свежая школа) — тихо считаем 0.
            basket_by_class = {}
            try:
                basket_rows = conn.execute(
                    """
                    SELECT c.id, COALESCE(SUM(l.hours), 0) - COALESCE((
                        SELECT COUNT(*) FROM lessons ls
                        JOIN loads ll ON ll.id = ls.load_id WHERE ll.class_id = c.id
                        AND ls.grid_id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')
                    ), 0) AS hours_basket
                    FROM classes c
                    LEFT JOIN loads l ON l.class_id = c.id
                    GROUP BY c.id
                    """
                ).fetchall()
                for br in basket_rows:
                    try:
                        basket_by_class[int(br[0])] = max(0, int(br[1] or 0))
                    except Exception:
                        basket_by_class[int(br[0])] = 0
            except Exception:
                basket_by_class = {}
            for c in classes:
                c["hours_basket"] = basket_by_class.get(c["id"], 0)

            selected_id = int(class_id) if class_id is not None else (classes[0]["id"] if classes else None)
            selected_cls = next((c for c in classes if c["id"] == selected_id), None)

            subj_cols = self._loads_cols(conn, "subjects")
            short_expr = "COALESCE(short_name, '')" if "short_name" in subj_cols else "''"
            color_expr = "COALESCE(color, '')" if "color" in subj_cols else "''"
            s_rows = conn.execute(
                f"SELECT id, name, {short_expr} AS short_name, {color_expr} AS color FROM subjects ORDER BY name COLLATE NOCASE ASC"
            ).fetchall()
            subjects = [
                {
                    "id": int(r[0]),
                    "name": r[1],
                    "short_name": r[2] or "",
                    "color": r[3] or "",
                }
                for r in s_rows
            ]

            plan_subject_ids = []
            plan_hours_map = {}
            if selected_cls and plan_cols and p_grade and p_hours:
                p_rows = conn.execute(
                    f"SELECT subject_id, {p_hours} FROM plan WHERE {p_grade} = ?",
                    (selected_cls["grade"],),
                ).fetchall()
                for pr in p_rows:
                    sid = int(pr[0])
                    hrs = int(pr[1] or 0)
                    plan_subject_ids.append(sid)
                    plan_hours_map[str(sid)] = hrs

            loads = self.get_loads(selected_id) if selected_id is not None else []
            assigned_subj_ids = {int(x["subject_id"]) for x in loads}
            unassigned_plan_subject_ids = [
                sid for sid in plan_subject_ids if sid not in assigned_subj_ids
            ]

            teachers_by_subject = {}
            for s in subjects:
                teachers_by_subject[str(s["id"])] = self._get_allowed_teachers_by_subject(conn, s["id"])

            school_info = self.get_school_info() if hasattr(self, "get_school_info") else {}

            return {
                "ok": True,
                "school_info": school_info,
                "classes": classes,
                "selected_class_id": selected_id,
                "subjects": subjects,
                "plan_hours_map": plan_hours_map,
                "unassigned_plan_subject_ids": unassigned_plan_subject_ids,
                "teachers_by_subject": teachers_by_subject,
                "loads": loads,
            }
        finally:
            if should_close:
                conn.close()

    def get_loads(self, class_id):
        cid = int(class_id)
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            if not (s["class_col"] and s["subject_col"] and s["hours_col"]):
                return []

            subj_cols = self._loads_cols(conn, "subjects")
            short_expr = "COALESCE(s.short_name, '')" if "short_name" in subj_cols else "''"
            color_expr = "COALESCE(s.color, '')" if "color" in subj_cols else "''"

            id_sel = f"l.{s['id_col']} AS id"
            t_sel = f"l.{s['teacher_col']} AS teacher_id" if s["teacher_col"] else "NULL AS teacher_id"
            pm_sel = f"COALESCE(l.{s['pair_mode_col']}, 0) AS pair_mode" if s["pair_mode_col"] else "0 AS pair_mode"
            dm_sel = f"COALESCE(l.{s['double_mode_col']}, 0) AS double_mode" if s["double_mode_col"] else "0 AS double_mode"
            src_sel = f"COALESCE(l.{s['source_col']}, 'manual') AS source" if s["source_col"] else "'manual' AS source"
            par_sel = f"l.{s['parent_col']} AS parent_load_id" if s["parent_col"] else "NULL AS parent_load_id"
            sub_sel = f"COALESCE(l.{s['subgroup_col']}, '') AS subgroup_label" if s["subgroup_col"] else "'' AS subgroup_label"
            ext_sel = f"COALESCE(l.{s['extra_col']}, 0) AS is_extra" if s["extra_col"] else "0 AS is_extra"
            note_sel = f"COALESCE(l.{s['note_col']}, '') AS note" if s["note_col"] else "'' AS note"
            hr_sel = (
                f"COALESCE(l.{s['teacher_homeroom_col']}, 0) AS teacher_is_homeroom"
                if s["teacher_homeroom_col"]
                else "0 AS teacher_is_homeroom"
            )
            join_teacher = (
                f"LEFT JOIN teachers t ON t.id = l.{s['teacher_col']}"
                if s["teacher_col"]
                else "LEFT JOIN teachers t ON 0"
            )
            t_name_sel = "COALESCE(t.name, '') AS teacher_name" if s["teacher_col"] else "'' AS teacher_name"
            order_par = f"COALESCE(l.{s['parent_col']}, l.{s['id_col']})" if s["parent_col"] else f"l.{s['id_col']}"

            rows = conn.execute(
                f"""
                SELECT
                    {id_sel},
                    l.{s['class_col']} AS class_id,
                    l.{s['subject_col']} AS subject_id,
                    {t_sel},
                    l.{s['hours_col']} AS hours,
                    {pm_sel},
                    {dm_sel},
                    {src_sel},
                    {par_sel},
                    {sub_sel},
                    {ext_sel},
                    {note_sel},
                    {hr_sel},
                    s.name AS subject_name,
                    {short_expr} AS short_name,
                    {color_expr} AS color,
                    {t_name_sel}
                FROM loads l
                JOIN subjects s ON s.id = l.{s['subject_col']}
                {join_teacher}
                WHERE l.{s['class_col']} = ?
                ORDER BY s.name COLLATE NOCASE ASC, {order_par} ASC, l.{s['id_col']} ASC
                """,
                (cid,),
            ).fetchall()

            cols = [
                "id", "class_id", "subject_id", "teacher_id", "hours",
                "pair_mode", "double_mode", "source", "parent_load_id", "subgroup_label",
                "is_extra", "note", "teacher_is_homeroom",
                "subject_name", "short_name", "color", "teacher_name"
            ]
            result = []
            hmap = _homeroom_map(conn)
            for r in rows:
                item = dict(r) if isinstance(r, sqlite3.Row) else dict(zip(cols, r))
                item["id"] = int(item["id"])
                item["class_id"] = int(item["class_id"])
                item["subject_id"] = int(item["subject_id"])
                item["teacher_is_homeroom"] = int(item.get("teacher_is_homeroom") or 0)
                # КЧ1: ЕДИНАЯ точка резолва «класс.рук.» → фамилия классрука класса.
                if item["teacher_is_homeroom"]:
                    rtid, rname, unresolved = _resolve_load_teacher(item, hmap)
                    item["teacher_id"] = rtid
                    item["teacher_name"] = rname
                    item["homeroom_unresolved"] = unresolved
                else:
                    item["teacher_id"] = int(item["teacher_id"]) if item["teacher_id"] is not None else None
                    item["homeroom_unresolved"] = False
                item["hours"] = int(item["hours"] or 0)
                item["pair_mode"] = int(item["pair_mode"] or 0)
                item["double_mode"] = int(item.get("double_mode") or 0)
                item["parent_load_id"] = int(item["parent_load_id"]) if item["parent_load_id"] is not None else None
                item["is_extra"] = int(item["is_extra"] or 0)
                result.append(item)

            # Д1.2: пометка пары предметов (subject_pairs). pair_id — id пары, в которой
            # состоит нагрузка; pair_other_subject — предмет второго участника пары.
            try:
                pairs = conn.execute(
                    "SELECT id, class_id, load_a_id, load_b_id FROM subject_pairs WHERE class_id = ?", (cid,)
                ).fetchall()
                pair_by_load = {}
                pair_partners = {}
                for p in pairs:
                    pid = int(p[0]); a = int(p[2]); b = int(p[3])
                    pair_by_load[a] = pid
                    pair_by_load[b] = pid
                    pair_partners[a] = b
                    pair_partners[b] = a
                name_by_id = {it["id"]: it["subject_name"] for it in result}
                for it in result:
                    pid = pair_by_load.get(it["id"])
                    partner = pair_partners.get(it["id"])
                    it["pair_id"] = pid if pid is not None else None
                    it["pair_other_subject"] = name_by_id.get(partner, "") if partner is not None else ""
            except Exception:
                for it in result:
                    it.setdefault("pair_id", None)
                    it.setdefault("pair_other_subject", "")

            return result
        finally:
            if should_close:
                conn.close()

    def add_load(self, class_id, subject_id, teacher_id=None, hours=None, pair_mode=0, double_mode=0, is_extra=0, note="", teacher_is_homeroom=0):
        cid = int(class_id)
        sid = int(subject_id)
        tid = int(teacher_id) if teacher_id not in (None, "", "null") else None
        pm = int(pair_mode or 0)
        dm = int(double_mode or 0)
        if dm < 0 or dm > 2:
            dm = 0
        extra_flag = 1 if is_extra in (1, True, "1", "true", "yes") else 0
        # КЧ1: «класс.рук.» — педагог нагрузки = классрук класса. Маркер храним в
        # teacher_is_homeroom, teacher_id в БД при этом пустой (резолв динамический).
        hr_flag = 1 if teacher_is_homeroom in (1, True, "1", "true", "yes") else 0
        if hr_flag:
            tid = None

        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            dup_sql = (
                f"SELECT {s['id_col']} FROM loads WHERE {s['class_col']} = ? AND {s['subject_col']} = ?"
            )
            if conn.execute(dup_sql, (cid, sid)).fetchone():
                return {
                    "ok": False,
                    "duplicate": True,
                    "error": "Этот предмет уже назначен этому классу",
                }

            if hours is None or str(hours).strip() == "":
                hrs = self._default_plan_hours(conn, cid, sid)
            else:
                hrs = int(hours)

            if hrs < 0 or hrs > 99:
                return {"ok": False, "error": "Часы должны быть в диапазоне от 0 до 99"}

            insert_cols = [s["class_col"], s["subject_col"], s["hours_col"]]
            insert_vals = [cid, sid, hrs]

            if s["teacher_col"]:
                insert_cols.append(s["teacher_col"])
                insert_vals.append(tid)
            if s["pair_mode_col"]:
                insert_cols.append(s["pair_mode_col"])
                insert_vals.append(pm)
            if s.get("double_mode_col"):
                insert_cols.append(s["double_mode_col"])
                insert_vals.append(dm)
            if s["source_col"]:
                insert_cols.append(s["source_col"])
                insert_vals.append("manual")
            if s["parent_col"]:
                insert_cols.append(s["parent_col"])
                insert_vals.append(None)
            if s["subgroup_col"]:
                insert_cols.append(s["subgroup_col"])
                insert_vals.append(None)
            if s["extra_col"]:
                insert_cols.append(s["extra_col"])
                insert_vals.append(extra_flag)
            if s["note_col"]:
                insert_cols.append(s["note_col"])
                insert_vals.append((note or "").strip())
            # КЧ1: маркер «класс.рук.».
            if s.get("teacher_homeroom_col"):
                insert_cols.append(s["teacher_homeroom_col"])
                insert_vals.append(hr_flag)

            ph = ",".join("?" for _ in insert_vals)
            cur = conn.execute(
                f"INSERT INTO loads ({', '.join(insert_cols)}) VALUES ({ph})",
                insert_vals,
            )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid}
        finally:
            if should_close:
                conn.close()

    def update_load(self, load_id, *args):
        """Обновляет ТОЛЬКО переданные (не-None) поля нагрузки; остальные колонки не трогает.

        Вызов (предпочтительный): update_load(load_id, {"teacher_id": ..., "hours": ...,
        "pair_mode": ..., "is_extra": ..., "note": ..., "subject_id": ...}) — передаются
        только изменённые поля. subject_id меняет предмет у любой нагрузки, в т.ч. у
        половины деления (у половины предмет собственный, не наследуется от родителя).
        Устаревшая позиционная форма update_load(load_id, teacher_id, hours, pair_mode,
        is_extra, note) тоже поддерживается (None = поле не меняется)."""
        lid = int(load_id)
        fields = {}
        if args:
            if len(args) == 1 and isinstance(args[0], dict):
                fields = dict(args[0])
            else:
                keys = ("teacher_id", "hours", "pair_mode", "is_extra", "note")
                for i, k in enumerate(keys):
                    if i < len(args) and args[i] is not None:
                        fields[k] = args[i]

        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            row = conn.execute(f"SELECT * FROM loads WHERE {s['id_col']} = ?", (lid,)).fetchone()
            if not row:
                return {"ok": False, "error": "Нагрузка не найдена"}
            row_data = dict(row) if isinstance(row, sqlite3.Row) else {}
            row_parent = row_data.get(s.get("parent_col")) if s.get("parent_col") else None
            is_half = row_parent is not None
            new_subject = fields.get("subject_id")
            # Д1.1: половина деления ВСЕГДА предмет родителя — смену предмета у половины
            # не принимаем (поле в базе есть, но менять нельзя).
            if is_half and new_subject is not None:
                return {"ok": False, "error": "У половины деления предмет не меняется — он всегда берётся у родителя"}

            col_map = {
                "teacher_id": s.get("teacher_col"),
                "hours": s.get("hours_col"),
                "pair_mode": s.get("pair_mode_col"),
                "double_mode": s.get("double_mode_col"),
                "is_extra": s.get("extra_col"),
                "note": s.get("note_col"),
                "subject_id": s.get("subject_col"),
                # КЧ1: маркер «педагог = классрук класса».
                "teacher_is_homeroom": s.get("teacher_homeroom_col"),
            }

            set_parts = []
            vals = []
            for key, val in fields.items():
                if val is None and key != "teacher_is_homeroom":
                    continue
                col = col_map.get(key) or key
                if col == s.get("hours_col"):
                    try:
                        hrs = int(val)
                    except (TypeError, ValueError):
                        return {"ok": False, "error": "Часы должны быть числом"}
                    if hrs < 0 or hrs > 99:
                        return {"ok": False, "error": "Часы должны быть в диапазоне от 0 до 99"}
                    set_parts.append(f"{col} = ?")
                    vals.append(hrs)
                elif col == s.get("teacher_col"):
                    tid = None if val in ("", "null") else int(val)
                    set_parts.append(f"{col} = ?")
                    vals.append(tid)
                elif col == s.get("double_mode_col"):
                    try:
                        dmv = int(val)
                    except (TypeError, ValueError):
                        dmv = 0
                    if dmv < 0 or dmv > 2:
                        dmv = 0
                    set_parts.append(f"{col} = ?")
                    vals.append(dmv)
                elif col == s.get("teacher_homeroom_col"):
                    # КЧ1: «класс.рук.» → педагог нагрузки = классрук класса; teacher_id в БД гасим.
                    hr_flag = 1 if val in (1, True, "1", "true", "yes") else 0
                    set_parts.append(f"{col} = ?")
                    vals.append(hr_flag)
                    if hr_flag and s.get("teacher_col"):
                        set_parts.append(f"{s['teacher_col']} = ?")
                        vals.append(None)
                elif col == s.get("pair_mode_col"):
                    set_parts.append(f"{col} = ?")
                    vals.append(int(val) if val is not None else 0)
                elif col == s.get("extra_col"):
                    set_parts.append(f"{col} = ?")
                    vals.append(1 if val in (1, True, "1", "true", "yes") else 0)
                elif col == s.get("note_col"):
                    set_parts.append(f"{col} = ?")
                    vals.append(str(val).strip())
                elif col == s.get("subject_col"):
                    try:
                        sid = int(val)
                    except (TypeError, ValueError):
                        return {"ok": False, "error": "Предмет должен быть числом"}
                    subj_check = conn.execute(
                        f"SELECT 1 FROM subjects WHERE id = ?", (sid,)
                    ).fetchone()
                    if not subj_check:
                        return {"ok": False, "error": "Такого предмета нет в справочнике"}
                    set_parts.append(f"{col} = ?")
                    vals.append(sid)
            if set_parts:
                if s.get("source_col"):
                    set_parts.append(f"{s['source_col']} = 'manual'")
                vals.append(lid)
                conn.execute(
                    f"UPDATE loads SET {', '.join(set_parts)} WHERE {s['id_col']} = ?",
                    vals,
                )
                conn.commit()
                # Д1.1: при смене предмета у родителя деления синхронизируем половины,
                # чтобы предмет половины всегда совпадал с предметом родителя.
                if (not is_half and new_subject is not None
                        and s.get("parent_col") and s.get("subject_col")):
                    try:
                        nsid = int(new_subject)
                    except (TypeError, ValueError):
                        nsid = None
                    if nsid is not None:
                        child_ids = conn.execute(
                            f"SELECT {s['id_col']} FROM loads WHERE {s['parent_col']} = ?", (lid,)
                        ).fetchall()
                        if child_ids:
                            conn.execute(
                                f"UPDATE loads SET {s['subject_col']} = ? WHERE {s['parent_col']} = ?",
                                (nsid, lid),
                            )
                            conn.commit()
            return {"ok": True}
        finally:
            if should_close:
                conn.close()

    def delete_load(self, load_id):
        lid = int(load_id)
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            # Д1.2: удаление нагрузки развязывает пару предметов (уроки остаются)
            if s.get("id_col"):
                conn.execute("DELETE FROM subject_pairs WHERE load_a_id = ? OR load_b_id = ?", (lid, lid))
            if s["parent_col"]:
                conn.execute(f"DELETE FROM loads WHERE {s['parent_col']} = ?", (lid,))
            conn.execute(f"DELETE FROM loads WHERE {s['id_col']} = ?", (lid,))
            conn.commit()
            return {"ok": True}
        finally:
            if should_close:
                conn.close()

    def _load_donor_items(self, conn, s, donor_id, subj_names):
        parent_where = f" AND {s['parent_col']} IS NULL" if s["parent_col"] else ""
        t_sel = s["teacher_col"] if s["teacher_col"] else "NULL"
        pair_sel = s["pair_mode_col"] if s["pair_mode_col"] else "0"
        extra_sel = s["extra_col"] if s["extra_col"] else "0"
        double_sel = s["double_mode_col"] if s["double_mode_col"] else "0"

        donor_rows = conn.execute(
            f"""
            SELECT {s['id_col']}, {s['subject_col']}, {s['hours_col']},
                   {t_sel}, {pair_sel}, {extra_sel}, {double_sel}
            FROM loads
            WHERE {s['class_col']} = ?{parent_where}
            ORDER BY {s['id_col']} ASC
            """,
            (donor_id,),
        ).fetchall()

        items = []
        for dr in donor_rows:
            if s["extra_col"] and int(dr[5] or 0) == 1:
                continue
            sid = int(dr[1])
            items.append({
                "subject_id": sid,
                "subject_name": subj_names.get(sid, f"Предмет #{sid}"),
                "hours": int(dr[2] or 0),
                "teacher_id": int(dr[3]) if dr[3] is not None else None,
                "pair_mode": int(dr[4] or 0),
                "is_extra": int(dr[5] or 0),
                "double_mode": int(dr[6] or 0) if len(dr) > 6 else 0,
            })
        return items

    def preview_copy_from_donor(self, donor_class_id, target_class_ids):
        donor_id = int(donor_class_id)
        target_ids = [int(x) for x in (target_class_ids or []) if int(x) != donor_id]
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            if not (s["class_col"] and s["subject_col"] and s["hours_col"]):
                return {"ok": False, "error": "Таблица loads не найдена или не готова"}

            cls_cols = self._loads_cols(conn, "classes")
            g_col = self._pick_col(cls_cols, ("grade", "grade_num", "parallel", "class_grade")) or "grade"
            l_col = self._pick_col(cls_cols, ("letter", "name", "title"))
            lbl_expr = f"COALESCE({l_col}, '')" if l_col else "''"

            c_rows = conn.execute(f"SELECT id, {g_col} AS g, {lbl_expr} AS lbl FROM classes").fetchall()
            cls_map = {}
            for r in c_rows:
                row = dict(r) if isinstance(r, sqlite3.Row) else {"id": r[0], "g": r[1], "lbl": r[2]}
                cls_map[int(row["id"])] = {
                    "id": int(row["id"]),
                    "grade": row["g"],
                    "label": f"{row['g']}{row['lbl'] or ''}",
                }

            donor_cls = cls_map.get(donor_id)
            if not donor_cls:
                return {"ok": False, "error": "Класс-донор не найден"}

            subj_cols = self._loads_cols(conn, "subjects")
            subj_name_col = self._pick_col(subj_cols, ("name", "title")) or "name"
            subj_rows = conn.execute(f"SELECT id, {subj_name_col} FROM subjects").fetchall()
            subj_names = {int(r[0]): r[1] for r in subj_rows}

            donor_items = self._load_donor_items(conn, s, donor_id, subj_names)

            parent_where = f" AND {s['parent_col']} IS NULL" if s["parent_col"] else ""
            t_sel = s["teacher_col"] if s["teacher_col"] else "NULL"
            pair_sel = s["pair_mode_col"] if s["pair_mode_col"] else "0"
            src_sel = s["source_col"] if s["source_col"] else "'manual'"

            to_create = []
            to_update = []
            unchanged = []
            manual_protected = []

            for tid in target_ids:
                t_cls = cls_map.get(tid)
                if not t_cls:
                    continue
                if str(t_cls["grade"]) != str(donor_cls["grade"]):
                    return {"ok": False, "error": f"Класс {t_cls['label']} другой параллели (ожидается {donor_cls['grade']})"}

                t_rows = conn.execute(
                    f"""
                    SELECT {s['id_col']}, {s['subject_col']}, {s['hours_col']},
                           {t_sel}, {pair_sel}, {src_sel}
                    FROM loads
                    WHERE {s['class_col']} = ?{parent_where}
                    """,
                    (tid,),
                ).fetchall()
                existing_by_subj = {int(tr[1]): tr for tr in t_rows}

                for d_item in donor_items:
                    sid = d_item["subject_id"]
                    ex = existing_by_subj.get(sid)
                    if not ex:
                        to_create.append({
                            "class_id": tid,
                            "class_label": t_cls["label"],
                            "subject_id": sid,
                            "subject_name": d_item["subject_name"],
                            "hours": d_item["hours"],
                            "teacher_id": d_item["teacher_id"],
                        })
                        continue

                    ex_hrs = int(ex[2] or 0)
                    ex_tid = int(ex[3]) if ex[3] is not None else None
                    ex_pair = int(ex[4] or 0)
                    ex_src = str(ex[5] or "manual")

                    if ex_src == "manual" and (ex_hrs != d_item["hours"] or ex_tid != d_item["teacher_id"]):
                        manual_protected.append({
                            "load_id": int(ex[0]),
                            "class_id": tid,
                            "class_label": t_cls["label"],
                            "subject_id": sid,
                            "subject_name": d_item["subject_name"],
                            "hours": ex_hrs,
                            "donor_hours": d_item["hours"],
                        })
                    elif ex_hrs != d_item["hours"] or ex_tid != d_item["teacher_id"] or ex_pair != d_item["pair_mode"]:
                        to_update.append({
                            "load_id": int(ex[0]),
                            "class_id": tid,
                            "class_label": t_cls["label"],
                            "subject_id": sid,
                            "subject_name": d_item["subject_name"],
                            "old_hours": ex_hrs,
                            "new_hours": d_item["hours"],
                            "teacher_id": d_item["teacher_id"],
                        })
                    else:
                        unchanged.append({
                            "class_id": tid,
                            "class_label": t_cls["label"],
                            "subject_id": sid,
                            "subject_name": d_item["subject_name"],
                            "hours": ex_hrs,
                        })

            return {
                "ok": True,
                "donor": donor_cls,
                "donor_count": len(donor_items),
                "to_create": to_create,
                "to_update": to_update,
                "unchanged": unchanged,
                "manual_protected": manual_protected,
            }
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def copy_loads_from_donor(self, donor_class_id, target_class_ids):
        donor_id = int(donor_class_id)
        target_ids = [int(x) for x in (target_class_ids or []) if int(x) != donor_id]
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            if not (s["class_col"] and s["subject_col"] and s["hours_col"]):
                return {"ok": False, "error": "Таблица loads не найдена или не готова"}

            prev = self.preview_copy_from_donor(donor_id, target_ids)
            if not prev.get("ok"):
                return prev

            donor_items = self._load_donor_items(conn, s, donor_id, {})
            donor_by_subj = {item["subject_id"]: item for item in donor_items}

            created = 0
            updated = 0
            unassigned = 0

            for item in prev["to_create"]:
                sid = int(item["subject_id"])
                d_info = donor_by_subj.get(sid)
                if not d_info:
                    continue
                cols = [s["class_col"], s["subject_col"], s["hours_col"]]
                vals = [int(item["class_id"]), sid, d_info["hours"]]
                if s["teacher_col"]:
                    cols.append(s["teacher_col"])
                    vals.append(d_info["teacher_id"])
                if s["pair_mode_col"]:
                    cols.append(s["pair_mode_col"])
                    vals.append(d_info["pair_mode"])
                if s["source_col"]:
                    cols.append(s["source_col"])
                    vals.append("plan")
                ph = ",".join("?" for _ in vals)
                conn.execute(f"INSERT INTO loads ({','.join(cols)}) VALUES ({ph})", vals)
                created += 1
                if d_info["teacher_id"] is None:
                    unassigned += 1

            for item in prev["to_update"]:
                sid = int(item["subject_id"])
                d_info = donor_by_subj.get(sid)
                if not d_info:
                    continue
                set_parts = [f"{s['hours_col']} = ?"]
                vals = [d_info["hours"]]
                if s["teacher_col"]:
                    set_parts.append(f"{s['teacher_col']} = ?")
                    vals.append(d_info["teacher_id"])
                if s["pair_mode_col"]:
                    set_parts.append(f"{s['pair_mode_col']} = ?")
                    vals.append(d_info["pair_mode"])
                vals.append(int(item["load_id"]))
                conn.execute(
                    f"UPDATE loads SET {', '.join(set_parts)} WHERE {s['id_col']} = ?",
                    vals,
                )
                updated += 1

            conn.commit()
            return {
                "ok": True,
                "created": created,
                "updated": updated,
                "unassigned": unassigned,
            }
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()

    def get_teacher_loads(self, teacher_id=None):
        conn, should_close = self._loads_conn()
        try:
            s = self._ensure_loads_schema(conn)
            if not (s["class_col"] and s["subject_col"] and s["hours_col"] and s["teacher_col"]):
                return {"ok": True, "teachers": [], "selected_teacher_id": None, "items": [], "total_hours": 0}

            t_rows = conn.execute(
                "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC"
            ).fetchall()
            teachers = [{"id": int(r[0]), "name": r[1]} for r in t_rows]
            if not teachers:
                return {"ok": True, "teachers": [], "selected_teacher_id": None, "items": [], "total_hours": 0}

            selected_tid = int(teacher_id) if teacher_id not in (None, "", "null") else teachers[0]["id"]
            if not any(t["id"] == selected_tid for t in teachers):
                selected_tid = teachers[0]["id"]

            cls_cols = self._loads_cols(conn, "classes")
            g_col = self._pick_col(cls_cols, ("grade", "grade_num", "parallel", "class_grade")) or "grade"
            l_col = self._pick_col(cls_cols, ("letter", "name", "title"))
            lbl_expr = f"COALESCE(c.{l_col}, '')" if l_col else "''"

            subj_cols = self._loads_cols(conn, "subjects")
            color_expr = "COALESCE(subj.color, '')" if "color" in subj_cols else "''"
            par_sel = f"l.{s['parent_col']} AS parent_load_id" if s["parent_col"] else "NULL AS parent_load_id"
            sub_sel = f"COALESCE(l.{s['subgroup_col']}, '') AS subgroup_label" if s["subgroup_col"] else "'' AS subgroup_label"
            comp_sel = f"COALESCE(l.{s['comp_key_col']}, '') AS comp_key" if s["comp_key_col"] else "'' AS comp_key"
            ext_sel = f"COALESCE(l.{s['extra_col']}, 0) AS is_extra" if s["extra_col"] else "0 AS is_extra"
            hr_sel = (
                f"COALESCE(l.{s['teacher_homeroom_col']}, 0) AS teacher_is_homeroom"
                if s["teacher_homeroom_col"]
                else "0 AS teacher_is_homeroom"
            )
            cls_hr_sel = "c.homeroom_teacher_id AS cls_homeroom_teacher_id"
            hr_t_name_sel = "COALESCE(ht.name, '') AS cls_homeroom_teacher_name"

            parent_hrs_expr = (
                f"CASE WHEN l.{s['parent_col']} IS NOT NULL "
                f"THEN COALESCE((SELECT p.{s['hours_col']} FROM loads p WHERE p.{s['id_col']} = l.{s['parent_col']}), l.{s['hours_col']}) "
                f"ELSE l.{s['hours_col']} END"
                if s["parent_col"]
                else f"l.{s['hours_col']}"
            )

            rows = conn.execute(
                f"""
                SELECT
                    l.{s['id_col']} AS id,
                    l.{s['class_col']} AS class_id,
                    l.{s['subject_col']} AS subject_id,
                    {parent_hrs_expr} AS hours,
                    {par_sel},
                    {sub_sel},
                    {comp_sel},
                    {ext_sel},
                    {hr_sel},
                    {cls_hr_sel},
                    {hr_t_name_sel},
                    c.{g_col} AS grade,
                    {lbl_expr} AS letter,
                    subj.name AS subject_name,
                    {color_expr} AS color
                FROM loads l
                JOIN classes c ON c.id = l.{s['class_col']}
                JOIN subjects subj ON subj.id = l.{s['subject_col']}
                LEFT JOIN teachers ht ON ht.id = c.homeroom_teacher_id
                WHERE (l.{s['teacher_col']} = ? OR (COALESCE(l.{s['teacher_homeroom_col']}, 0) = 1 AND c.homeroom_teacher_id = ?))
                ORDER BY CAST(c.{g_col} AS INTEGER) ASC, {lbl_expr} COLLATE NOCASE ASC, subj.name COLLATE NOCASE ASC, l.{s['id_col']} ASC
                """,
                (selected_tid, selected_tid),
            ).fetchall()

            tname_map = {t["id"]: t["name"] for t in teachers}
            sel_tname = tname_map.get(selected_tid, "")
            items = []
            total_hours = 0
            counted_shared_keys = set()
            for r in rows:
                row_id = int(r[0])
                class_id_val = int(r[1])
                subj_id_val = int(r[2])
                hrs = int(r[3] or 0)
                parent_id = int(r[4]) if r[4] is not None else None
                sub_lbl = r[5] or ""
                comp_k = r[6] or ""
                is_extra = int(r[7] or 0)
                is_hr = int(r[8] or 0)
                cls_hr_tid = r[9]
                cls_hr_name = r[10] or ""
                grade_val = r[11]
                letter_val = r[12] or ""
                class_label = f"{grade_val}{letter_val}"

                # КЧ1: «класс.рук.» в личном виде резолвится в фамилию классрука класса.
                if is_hr:
                    resolved_tid = int(cls_hr_tid) if cls_hr_tid is not None else None
                    resolved_tname = cls_hr_name or ""
                else:
                    resolved_tid = selected_tid
                    resolved_tname = sel_tname

                shared_key = ("parent", parent_id) if parent_id is not None else ("load", row_id)
                if shared_key not in counted_shared_keys:
                    counted_shared_keys.add(shared_key)
                    total_hours += hrs

                items.append({
                    "id": row_id,
                    "class_id": class_id_val,
                    "class_label": class_label,
                    "subject_id": subj_id_val,
                    "subject_name": r[13],
                    "color": r[14] or "",
                    "hours": hrs,
                    "parent_load_id": parent_id,
                    "subgroup_label": sub_lbl,
                    "comp_key": comp_k,
                    "is_extra": is_extra,
                    "teacher_id": resolved_tid,
                    "teacher_name": resolved_tname,
                    "teacher_is_homeroom": is_hr,
                    "homeroom_unresolved": bool(is_hr and resolved_tid is None),
                })

            return {
                "ok": True,
                "teachers": teachers,
                "selected_teacher_id": selected_tid,
                "items": items,
                "total_hours": total_hours,
            }
        finally:
            if should_close:
                conn.close()