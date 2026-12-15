from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
import traceback as _traceback
from typing import Any, Dict, List, Optional, Tuple

# Bootstrap: при запуске `python backend/solver.py` в sys.path попадает каталог
# backend/, а не корень проекта — добавляем корень, чтобы `from backend.db import ...`
# работал и из консоли, и как пакет.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend._cp_debug import (  # noqa: E402
    cp_debug_env_lines,
    cp_debug_log,
    cp_debug_traceback,
    cp_debug_write_env,
)
from backend.doubles_report import _load_is_love, _print_double_reasons  # noqa: E402

# Импорт ortools вынесен на уровень модуля (был внутри build_model/solve_model),
# чтобы падать предсказуемо и проверяться отдельно кнопкой «Проверить импорт
# OR-Tools». Защита try/except обязательна: если ortools не установлен/битый,
# приложение всё равно должно запуститься и написать причину в cp_sat_debug.log,
# а не упасть на импорте backend.solver (Backend наследует SolverMixin).
try:
    from ortools.sat.python import cp_model
except Exception as _cp_model_import_exc:  # noqa: BLE001
    cp_model = None
    _cp_model_import_exc_repr = repr(_cp_model_import_exc)
else:
    _cp_model_import_exc_repr = None


def _require_cp_model() -> Any:
    """Явная ошибка, если модульный импорт ortools не удался (видна в логе/UI)."""
    if cp_model is None:
        raise ImportError(
            "ortools не импортируется на уровне модуля backend.solver"
            + (f": {_cp_model_import_exc_repr}" if _cp_model_import_exc_repr else "")
            + " (см. cp_sat_debug.log, кнопка «Проверить импорт OR-Tools»)"
        )
    return cp_model


def _norm_int(v: Any, default: Optional[int] = None) -> Optional[int]:
    if v is None:
        return default
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _day_indices(school_info: Dict[str, Any]) -> List[int]:
    days = school_info.get("study_days") or []
    n = len(days) if isinstance(days, (list, tuple)) else 0
    if n <= 0:
        n = 5
    return list(range(1, n + 1))


def _action_reason_text(r: str) -> str:
    """У11: переводит слот-факт из жадного аудита А12 в СОВЕТ завуча (что мешает + что сделать),
    без формулировок-оправданий («не хватило слотов под правила» и подобных не выпускаем)."""
    low = r.lower()
    head = ""
    m = re.match(r"слот\s+[\d.]+", r)
    if m:
        head = m.group(0) + ": "
    if "не соседний с уроком «любит»" in low or "нет соседних свободных слотов той же смены" in low:
        return head + ("у «любит»-предмета второй час обязан стоять вплотную к уже стоящему в тот же день "
                       "той же смены. Поставьте час соседним слотом или снимите «любит» у предмета.")
    if "деление" in low and "родитель" in low:
        return head + "деление — родительская нагрузка не стоит в сетке. Сначала поставьте родитель, потом этот час."
    if "пара" in low and "большая" in low:
        return head + "пара — большая нагрузка не стоит в сетке. Сначала поставьте большую половину пары."
    if "закреплённые кабинеты педагога заняты" in low:
        return head + "закреплённые кабинеты педагога заняты. Освободите один из них в этот слот или переведите «расставлять кабинеты» в мягкий режим (жонглирование)."
    if "все кабинеты заняты" in low:
        return head + "все кабинеты школы заняты в этот слот. Освободите кабинет или добавьте школе свободный кабинет."
    if "закрыт недоступностью класса" in low:
        return head + "класс недоступен (стоит «нет урока»). Снимите недоступность класса в этот слот или поставьте час в соседний свободный слот этого дня."
    if "занят уроком класса" in low:
        return head + "у класса уже стоит урок. Перенесите или снимите этот урок — слот освободится."
    if "педагог недоступен" in low or "teacher_off" in low:
        return head + "педагог недоступен в этот слот (teacher_off). Снимите недоступность педагога или поставьте час в другой свободный слот."
    if "занят педагогом" in low:
        return head + "педагог уже ведёт урок в этот слот. Сдвиньте/временно снимите тот урок или поставьте час в свободный слот."
    if "нет свободных слотов смены класса" in low or "нет свободных слотов смены" in low:
        return "Нет ни одного слота смены, где класс свободен. Снимите недоступность/урок класса или добавьте классу слоты смены."
    if "лимит уроков предмета в день" in low:
        return head + "лимит уроков предмета классу в день уже исчерпан поставленными. Снимите «любит»/«2 в день» у предмета или перенесите лишний час на другой день."
    if "лимит дня" in low:
        return head + "у класса исчерпан лимит уроков в день. Поставьте час в другой день или поднимите «максимум уроков в день» у класса/параллели."
    return head + r.rstrip(" .") + ". Освободите этот слот или поставьте час в соседний свободный слот этого дня."

def _rough_cause_for_load(snapshot: Dict[str, Any], load_id: int,
                         audit: List[Dict[str, Any]] = None) -> str:
    """А7: причина «почему час не влез» для нагрузки по паспорту (read-only).

    А12: если передан жадный аудит `audit` (результат _audit_placeable), приоритет у него —
    конкретика вместо общего «не хватило слотов под правила»: если пустой слот есть, а решатель
    не поставил — «БАГ А12: пустой слот есть (д.слот) — час легально встаёт»; иначе список
    блокирующих правил (какое правило, какой день/педагог/кабинет). Без аудита — старый ярлык.
    """
    try:
        loads = snapshot.get("loads") or []
        ld = next((l for l in loads if int(l.get("id") or 0) == int(load_id)), None)
        if ld is None:
            return "нагрузка не найдена в паспорте"
        # А12: конкретика из жадного аудита (если передан) — приоритетнее грубого ярлыка.
        if audit:
            for a in audit:
                try:
                    if int(a.get("load_id") or 0) != int(load_id):
                        continue
                    ex = a.get("example_slot") or "?"
                    if a.get("placeable"):
                        return (f"Ближайший почти-легальный слот {ex} свободен — час легально встаёт, "
                                f"но решатель его не поставил. Проверьте цель/лимит, нажмите «Стоп» (применить лучшее) или запустите снова.")
                    # А-Ф1: у часа нет НИ ОДНОГО легального слота по жёстким ограничениям.
                    # Ч-2 (честная причина): если аудит собрал конкретные блокирующие правила
                    # (в т.ч. «вместимость кабинета/зала»), выносим их в отчёт корзины как есть,
                    # без обобщения «не было подходящих слотов».
                    ars = a.get("reasons") or []
                    specific = []
                    seen = set()
                    for r in ars:
                        r = str(r)
                        k = r.strip().lower()
                        if k and k not in seen:
                            seen.add(k)
                            specific.append(r)
                    if specific:
                        return "; ".join(specific[:6])
                    return "не было подходящих слотов (все заняты или запрещены правилами)"
                except Exception:
                    continue
            # аудит передан, но нагрузки в нём нет — падаем на грубый разбор ниже
        si = snapshot.get("school_info") or {}
        classes = snapshot.get("classes") or []
        cls = next((c for c in classes if int(c.get("id") or 0) == int(ld.get("class_id") or 0)), None)
        if cls is None:
            return "класс нагрузки не найден"
        cid = int(cls["id"])
        shift = int(cls.get("shift") or 1)
        slots = _shift_slots(si, shift)
        days = _day_indices(si)
        n_days = len(days) if days else 5
        basket = max(0, int(ld.get("hours_basket") or 0))
        cap_day = 2 if basket > n_days else 1
        tid = _norm_int(ld.get("teacher_id"))

        lessons = snapshot.get("lessons") or []
        loads_by_id = {int(l.get("id") or 0): l for l in loads}

        placed_by_load_day: Dict[int, int] = {}
        class_occupied = set()
        for ls in lessons:
            try:
                d = int(ls.get("day") or 1)
                s = int(ls.get("slot") or 1)
            except Exception:
                continue
            lcd = _norm_int(ls.get("class_id"))
            if lcd is not None:
                class_occupied.add((lcd, d, s))
            lld = _norm_int(ls.get("load_id"))
            if lld == int(load_id):
                placed_by_load_day[d] = placed_by_load_day.get(d, 0) + 1
        teacher_occupied = set()
        if tid is not None:
            for ls in lessons:
                try:
                    lld = _norm_int(ls.get("load_id"))
                except Exception:
                    continue
                if lld is None:
                    continue
                pld = loads_by_id.get(lld)
                ptid = _norm_int(pld.get("teacher_id")) if pld else None
                if ptid == tid:
                    try:
                        teacher_occupied.add((tid, int(ls.get("day") or 1), int(ls.get("slot") or 1)))
                    except Exception:
                        pass

        class_unavail = set()
        for c in classes:
            ccid = int(c.get("id") or 0)
            for u in c.get("unavailable") or []:
                try:
                    class_unavail.add((ccid, int(u["day"]), int(u["slot"])))
                except Exception:
                    pass
        teacher_off = set()
        for t in (snapshot.get("teacher_off") or []):
            ttid = _norm_int(t.get("teacher_id"))
            if ttid is not None:
                try:
                    teacher_off.add((ttid, int(t["day"]), int(t["slot"])))
                except Exception:
                    pass

        free_slots = 0
        blocked_unavail = 0
        blocked_class_occ = 0
        blocked_teacher_off = 0
        blocked_teacher_occ = 0
        blocked_cap = 0
        for d in days:
            placed_today = placed_by_load_day.get(d, 0)
            if placed_today >= cap_day:
                blocked_cap += 1
                continue
            for s in slots:
                if (cid, d, s) in class_unavail:
                    blocked_unavail += 1
                    continue
                if (cid, d, s) in class_occupied:
                    blocked_class_occ += 1
                    continue
                if tid is not None and (tid, d, s) in teacher_off:
                    blocked_teacher_off += 1
                    continue
                if tid is not None and (tid, d, s) in teacher_occupied:
                    blocked_teacher_occ += 1
                    continue
                free_slots += 1

        if free_slots <= 0:
            # А-Ф1: у часа нет ни одного легального слота по жёстким ограничениям —
            # ОДНОЙ строкой обобщение (без детального разбора по категориям/слотам).
            return "не было подходящих слотов (все заняты или запрещены правилами)"
        if basket > free_slots:
            return (f"слотов смены, где ничего не мешает, меньше, чем часов в корзине "
                    f"({free_slots} свободных < {basket} нужно). Освободите {basket - free_slots} слотов: "
                    f"снимите недоступности/уроки класса или уроки педагога.")
        return ("не нашлось слота, где сразу свободно у класса, педагога и по кабинету. "
                "Освободите слот в день предмета: снимите недоступность/урок класса или урок педагога, "
                "или поставьте час в соседний свободный слот.")
    except Exception as e:
        return f"причина не определена ({e})"

def _audit_placeable(snapshot: Dict[str, Any], placements: List[Dict[str, int]]) -> List[Dict[str, Any]]:
    """А12 ЖАДНЫЙ АУДИТ (read-only): для каждой нагрузки с часами в корзине ищем ХОТЯ БЫ ОДИН
    жёстко-легальный ПУСТОЙ слот (день, слот) против уже поставленных уроков паспорта + размещений
    решателя. Если слот есть, а решатель час не поставил — это БАГ (решатель/цель виноваты).
    Если слота нет — возвращаем конкретные блокирующие правила (какое правило, какой день/педагог/
    кабинет), а не общее «не хватило слотов под правила».

    Жёсткие правила — зеркало build_model (только чтение паспорта):
      - смена класса, недоступности класса, уже стоящие уроки класса (class_unavailable/class_occupied);
      - teacher_off, уже стоящие уроки педагога;
      - кап дня: 2 урока предмета классу в день при «любит» (double_mode=2) или basket>n_days, иначе 1;
      - «любит»: в день с уже поставленным уроком второй слот обязан быть соседним той же смены;
      - деление (parent_load_id): ребёнок встаёт только в (день, слот), где стоит родитель;
      - пары предметов (pair_mode!=1): меньшая нагрузка — только в (день, слот), где стоит большая;
      - кабинет А4 (scope=auto, А16 мягкий дефолт): у педагога с закреплённым кабинетом урок может
        занять ЛЮБОЙ свободный кабинет школы (жонглирование); закреплённый предпочитается штрафом.
        Слот непланируем по кабинету только если все кабинеты школы заняты. В жёстком режиме
        (A16_ROOM_HARD=True) — хотя бы один закреплённый кабинет должен быть свободен в слоте.
        Остальные (педагог без закрепления) — автокабинет, жёсткого ограничения нет.
    Возвращает dict: load_id, class_name, subject_name, hours, placeable, reasons(list), example_slot.
    """
    loads = snapshot.get("loads") or []
    classes = snapshot.get("classes") or []
    lessons = snapshot.get("lessons") or []
    si = snapshot.get("school_info") or {}
    days = _day_indices(si)
    s2_raw = si.get("shift2_start")
    s2 = int(s2_raw) if s2_raw not in (None, "", "None", "null") else None
    n_days = len(days) if days else 5

    class_shift: Dict[int, int] = {int(c["id"]): int(c.get("shift") or 1) for c in classes}
    class_slots_map: Dict[int, List[int]] = {cid: _shift_slots(si, sh) for cid, sh in class_shift.items()}
    loads_by_id: Dict[int, Dict[str, Any]] = {int(l["id"]): l for l in loads}
    class_names: Dict[int, str] = {int(c["id"]): str(c.get("name") or "") for c in classes}

    class_unavail = set()
    for c in classes:
        cid = int(c["id"])
        for u in c.get("unavailable") or []:
            try:
                class_unavail.add((cid, int(u["day"]), int(u["slot"])))
            except Exception:
                pass
    teacher_off = set()
    for t in (snapshot.get("teacher_off") or []):
        try:
            tid = _norm_int(t.get("teacher_id"))
            if tid:
                teacher_off.add((tid, int(t["day"]), int(t["slot"])))
        except Exception:
            pass
    school_closed = set()
    for ru in (snapshot.get("operational_school_unavailability") or []):
        try:
            d = int(ru.get("day") or 0)
            slots = ru.get("slots")
            if slots is None:
                slots = [ru.get("slot")] if ru.get("slot") is not None else []
            for sl in slots:
                if sl is None:
                    continue
                school_closed.add((d, int(sl)))
        except Exception:
            pass
    teacher_rooms_by_teacher: Dict[int, set] = {}
    for tr in (snapshot.get("teacher_rooms") or []):
        tid = _norm_int(tr.get("teacher_id")); rid = _norm_int(tr.get("room_id"))
        if tid is not None and rid is not None:
            teacher_rooms_by_teacher.setdefault(tid, set()).add(rid)
    with_rooms = bool(snapshot.get("rooms") or [])
    rooms_list: List[Dict[str, Any]] = snapshot.get("rooms") or []
    room_ids: List[int] = sorted({int(r["id"]) for r in rooms_list if _norm_int(r.get("id")) is not None})
    room_id_set: set = set(room_ids)
    room_name: Dict[int, str] = {int(r["id"]): str(r.get("name") or f"каб. {r['id']}") for r in rooms_list}
    # Р-2/Р-4: вместимость кабинета + фактическое число уроков в кабинете на слот (учёт заполненности).
    room_capacity: Dict[int, int] = {}
    for r in (snapshot.get("rooms") or []):
        try:
            room_capacity[int(r["id"])] = max(1, int(r.get("capacity") or 1))
        except Exception:
            room_capacity[int(r["id"])] = 1
    room_slot_used: Dict[Tuple[int, int, int], int] = {}
    def _count_room(rid, d, s):
        if rid is None: return
        room_slot_used[(int(rid), int(d), int(s))] = room_slot_used.get((int(rid), int(d), int(s)), 0) + 1
    for ls in (lessons or []):
        _count_room(_norm_int(ls.get("room_id")), int(ls.get("day") or 1), int(ls.get("slot") or 1))
    for p in (placements or []):
        _count_room(_norm_int(p.get("room_id")), int(p.get("day") or 1), int(p.get("slot") or 1))

    class_occ = set()
    teacher_occ = set()
    fixed_room_occ = set()
    placed_by_load_day: Dict[int, Dict[int, int]] = {}
    load_placed_slots: Dict[int, Dict[int, set]] = {}

    def add_lesson(ld_id, cls_id, t_id, rid, d, sl):
        if cls_id:
            class_occ.add((cls_id, d, sl))
        if t_id:
            teacher_occ.add((t_id, d, sl))
        if rid is not None:
            fixed_room_occ.add((rid, d, sl))
        if ld_id is not None:
            pbd = placed_by_load_day.setdefault(ld_id, {})
            pbd[d] = pbd.get(d, 0) + 1
            lps = load_placed_slots.setdefault(ld_id, {})
            lps.setdefault(d, set()).add(sl)

    new_placed_by_load: Dict[int, int] = {}
    for ls in lessons:
        try:
            lid = _norm_int(ls.get("load_id"))
            ld = loads_by_id.get(lid) if lid is not None else None
            add_lesson(lid, _norm_int(ls.get("class_id")), _norm_int(ld.get("teacher_id")) if ld else None,
                       _norm_int(ls.get("room_id")), int(ls.get("day") or 1), int(ls.get("slot") or 1))
        except Exception:
            pass
    for p in (placements or []):
        try:
            lid = _norm_int(p.get("load_id"))
            new_placed_by_load[lid] = new_placed_by_load.get(lid, 0) + 1
            ld = loads_by_id.get(lid) if lid is not None else None
            add_lesson(lid, _norm_int(ld.get("class_id")) if ld else None,
                       _norm_int(ld.get("teacher_id")) if ld else None,
                       _norm_int(p.get("room_id")), int(p.get("day") or 1), int(p.get("slot") or 1))
        except Exception:
            pass

    pair_small_of: Dict[int, int] = {}
    for p in (snapshot.get("subject_pairs") or []):
        a = int(p.get("load_a_id") or 0); b = int(p.get("load_b_id") or 0)
        la = loads_by_id.get(a); lb = loads_by_id.get(b)
        if la is None or lb is None:
            continue
        if int(la.get("pair_mode") or 0) == 1 or int(lb.get("pair_mode") or 0) == 1:
            continue
        ba = int(la.get("hours_basket") or 0); bb = int(lb.get("hours_basket") or 0)
        big, small = (a, b) if ba >= bb else (b, a)
        pair_small_of[small] = big

    parent_of: Dict[int, int] = {int(l["id"]): _norm_int(l.get("parent_load_id")) for l in loads}

    out: List[Dict[str, Any]] = []
    for l in loads:
        lid = int(l["id"])
        basket = max(0, int(l.get("hours_basket") or 0))
        if basket <= 0:
            continue
        placed_day = placed_by_load_day.get(lid, {})
        placed_total = new_placed_by_load.get(lid, 0)
        rem = basket - placed_total
        if rem <= 0:
            continue
        cid = int(l["class_id"])
        tid = _norm_int(l.get("teacher_id"))
        slots = class_slots_map.get(cid, [])
        love = A9_DOUBLE and (int(l.get("double_mode") or 0) == 2 or int(l.get("pair_mode") or 0) == 2)
        cap_day = 2 if (love or basket > n_days) else 1
        is_child = parent_of.get(lid) is not None
        par = parent_of.get(lid)
        reasons: List[str] = []
        placeable = False
        example = None
        placed_day_slots = load_placed_slots.get(lid, {})
        par_placed_slots = set()
        if is_child and par is not None:
            for d, ss in load_placed_slots.get(par, {}).items():
                for s in ss:
                    par_placed_slots.add((d, s))
        big = pair_small_of.get(lid)
        big_placed_slots = set()
        if big is not None:
            for d, ss in load_placed_slots.get(big, {}).items():
                for s in ss:
                    big_placed_slots.add((d, s))
        t_rooms = teacher_rooms_by_teacher.get(tid, set()) if tid is not None else set()
        for d in days:
            if placed_day.get(d, 0) >= cap_day:
                continue
            for s in slots:
                rs = f"{d}.{s}"
                if (d, s) in school_closed:
                    reasons.append(f"слот {rs} закрыт недоступностью школы")
                    continue
                if (cid, d, s) in class_unavail:
                    reasons.append(f"слот {rs} закрыт недоступностью класса")
                    continue
                if (cid, d, s) in class_occ:
                    reasons.append(f"слот {rs} занят уроком класса")
                    continue
                if tid is not None and (tid, d, s) in teacher_off:
                    reasons.append(f"слот {rs} — педагог недоступен (teacher_off)")
                    continue
                if tid is not None and (tid, d, s) in teacher_occ:
                    reasons.append(f"слот {rs} занят педагогом")
                    continue
                if love and placed_day_slots.get(d):
                    if not any(_same_shift_adjacent(min(s, ps), max(s, ps), s2) for ps in placed_day_slots[d]):
                        reasons.append(f"слот {rs} не соседний с уроком «любит» в день {d}")
                        continue
                if is_child:
                    if (d, s) not in par_placed_slots:
                        if not par_placed_slots:
                            reasons.append(f"слот {rs}: деление — родитель (load {par}) не стоит в сетке")
                        else:
                            reasons.append(f"слот {rs}: деление — родитель стоит в {sorted(par_placed_slots)}")
                        continue
                if big is not None:
                    if (d, s) not in big_placed_slots:
                        if not big_placed_slots:
                            reasons.append(f"слот {rs}: пара — большая нагрузка {big} не стоит в сетке")
                        else:
                            reasons.append(f"слот {rs}: пара — большая стоит в {sorted(big_placed_slots)}")
                        continue
                if with_rooms and room_ids:
                    def _room_has_space(rid):
                        return room_slot_used.get((rid, d, s), 0) < room_capacity.get(rid, 1)
                    if A16_ROOM_HARD and t_rooms:
                        # жёсткий режим: обязан стоять в закреплённом кабинете — слот легален по
                        # кабинету, если ХОТЯ БЫ один закреплённый кабинет не заполнен до вместимости.
                        if not any(_room_has_space(rid) for rid in t_rooms if rid in room_id_set):
                            reasons.append(f"слот {rs}: закреплённые кабинеты педагога заняты под вместимость")
                            continue
                    elif t_rooms:
                        # А16 мягкий режим (дефолт): домен = все кабинеты школы; урок жонглирует в
                        # любой свободный кабинет. Слот непланируем по кабинету, только если ВСЕ кабинеты
                        # школы заполнены до вместимости (Р-2/Р-4: «вместимость кабинета — N классов за урок»).
                        saturated = [rid for rid in room_ids if not _room_has_space(rid)]
                        if len(saturated) == len(room_ids) and room_ids:
                            if len(saturated) == 1:
                                rid0 = saturated[0]
                                reasons.append(f"слот {rs}: вместимость кабинета «{room_name.get(rid0, 'каб. ' + str(rid0))}» — {room_capacity.get(rid0, 1)} класса за урок, слот заполнен")
                            else:
                                reasons.append(f"слот {rs}: вместимость кабинетов исчерпана ({', '.join(str(room_capacity.get(rid, 1)) for rid in room_ids)} кл./урок)")
                            continue
                    else:
                        # педагог без закрепления — автокабинет, жёсткого ограничения по кабинету нет
                        pass
                placeable = True
                example = rs
                break
            if placeable:
                break
        if not placeable and not reasons:
            reasons.append("нет свободных слотов смены класса")
        out.append({
            "load_id": lid, "class_name": class_names.get(cid, f"класс {cid}"),
            "subject_name": l.get("subject_name") or "урок", "hours": rem,
            "placeable": placeable, "reasons": reasons[:6], "example_slot": example,
        })
    return out

def _core_extra_tags(snapshot: Dict[str, Any], lid: int,
                     placements: List[Dict[str, int]]) -> List[str]:
    """А13: короткие теги причины для нагрузки из unsat core (дополняют слот-разбор А12):
    «лимит дня», «педагог занят в соседнем слоте («любит»)», «деление/пара не стоит».
    Read-only, не трогает А12/модель/веса. Не падает."""
    tags: List[str] = []
    try:
        loads = snapshot.get("loads") or []
        ld = next((l for l in loads if int(l.get("id") or 0) == int(lid)), None)
        if not ld:
            return tags
        classes = snapshot.get("classes") or []
        cls = next((c for c in classes if int(c.get("id") or 0) == int(ld.get("class_id") or 0)), None)
        if not cls:
            return tags
        si = snapshot.get("school_info") or {}
        days = _day_indices(si) or list(range(1, 6))
        n_days = len(days)
        shift = int(cls.get("shift") or 1)
        slots = _shift_slots(si, shift) or list(range(1, 9))
        basket = max(0, int(ld.get("hours_basket") or 0))
        dm = int(ld.get("double_mode") or 0)
        pm = int(ld.get("pair_mode") or 0)
        love = A9_DOUBLE and (dm == 2 or pm == 2)
        cap_day = 2 if (love or basket > n_days) else 1
        placed_day: Dict[int, int] = {}
        for p in placements or []:
            if int(p.get("load_id") or 0) == int(lid):
                placed_day[int(p.get("day") or 0)] = placed_day.get(int(p.get("day") or 0), 0) + 1
        if days and sum(1 for d in days if placed_day.get(d, 0) >= cap_day) >= n_days:
            tags.append("лимит дня (уроков предмета классу в день)")
        # КЛ1: жёсткий лимит «максимум уроков в день» у класса (по его смене) — если у класса на
        # какой-то день уже стоит >= лимита, добавление часа блокируется потолком.
        _ml1 = _norm_int(cls.get("max_lessons_1"))
        _ml2 = _norm_int(cls.get("max_lessons_2"))
        _legacy = _norm_int(cls.get("max_lessons_per_day"))
        if shift == 2:
            _cap_eff = _ml2 if _ml2 not in (None, 0) else (int(si.get("max_lessons_2") or 0))
            if _cap_eff in (None, 0) and _legacy not in (None, 0):
                _cap_eff = _legacy
        else:
            _cap_eff = _ml1 if _ml1 not in (None, 0) else (int(si.get("max_lessons_1") or 8))
            if _cap_eff in (None, 0) and _legacy not in (None, 0):
                _cap_eff = _legacy
        if _cap_eff and _cap_eff > 0:
            _cls_day: Dict[int, int] = {}
            _loads_by_id = {int(l["id"]): l for l in (snapshot.get("loads") or [])}
            for _pl in (placements or []):
                try:
                    _pl_lid = int(_pl.get("load_id") or 0)
                    _pl_ld = _loads_by_id.get(_pl_lid)
                    if _pl_ld is None or int(_pl_ld.get("class_id") or 0) != int(cls["id"]):
                        continue
                    _pd = int(_pl.get("day") or 0)
                    _cls_day[_pd] = _cls_day.get(_pd, 0) + 1
                except Exception:
                    pass
            for _ls in (snapshot.get("lessons") or []):
                try:
                    if int(_ls.get("class_id") or 0) == int(cls["id"]):
                        _cls_day[int(_ls.get("day") or 0)] = _cls_day.get(int(_ls.get("day") or 0), 0) + 1
                except Exception:
                    pass
            if any(_cnt >= _cap_eff for _cnt in _cls_day.values()):
                _cname = cls.get("name") or f"{cls.get('parallel')}{cls.get('letter') or ''}".strip()
                tags.append(f"у {_cname} лимит дня {_cap_eff}")
        # «любит»-двойка: есть ли день со свободными слотами, но без пары соседних одной смены,
        # и блокирует ли педагог/класс соседа.
        if love and basket >= 2:
            tid = _norm_int(ld.get("teacher_id"))
            cid = int(cls["id"])
            lessons = snapshot.get("lessons") or []
            teacher_occ = set()
            class_occ = set()
            for ls in lessons:
                try:
                    d = int(ls.get("day") or 1); s = int(ls.get("slot") or 1)
                except Exception:
                    continue
                if int(ls.get("class_id") or 0) == cid:
                    class_occ.add((d, s))
                olid = _norm_int(ls.get("load_id"))
                if olid is not None and tid is not None:
                    oload = next((l for l in loads if int(l.get("id") or 0) == olid), None)
                    if oload is not None and _norm_int(oload.get("teacher_id")) == tid:
                        teacher_occ.add((d, s))
            teacher_off = set()
            for t in snapshot.get("teacher_off") or []:
                try:
                    if _norm_int(t.get("teacher_id")) == tid:
                        teacher_off.add((int(t["day"]), int(t["slot"])))
                except Exception:
                    pass
            class_unavail = set()
            for c in classes:
                if int(c.get("id") or 0) == cid:
                    for u in c.get("unavailable") or []:
                        try:
                            class_unavail.add((int(u["day"]), int(u["slot"])))
                        except Exception:
                            pass
            s2raw = si.get("shift2_start")
            s2 = int(s2raw) if s2raw not in (None, "", "None", "null") else None
            for d in days:
                if placed_day.get(d, 0) >= cap_day:
                    continue
                free = [s for s in slots
                        if (d, s) not in class_unavail and (d, s) not in class_occ
                        and (d, s) not in teacher_off and (d, s) not in teacher_occ]
                if len(free) >= 2 and not any(
                        _same_shift_adjacent(min(a, b), max(a, b), s2)
                        for a in free for b in free if a != b):
                    teacher_blocks = any(
                        (d, b) in teacher_occ or (d, b) in teacher_off
                        for b in slots
                        if any(_same_shift_adjacent(min(b, f), max(b, f), s2) for f in free))
                    if teacher_blocks:
                        tags.append("педагог занят в соседнем слоте («любит»)")
                    else:
                        tags.append("нет соседних свободных слотов той же смены («любит»)")
                    break
        # деление / пары
        par = _norm_int(ld.get("parent_load_id"))
        if par is not None:
            par_placed = sum(1 for p in placements or [] if int(p.get("load_id") or 0) == par)
            if par_placed <= 0:
                tags.append("деление: родитель не стоит в сетке")
        pair_big = None
        for p in snapshot.get("subject_pairs") or []:
            a = int(p.get("load_a_id") or 0); b = int(p.get("load_b_id") or 0)
            if a == int(lid) or b == int(lid):
                other = b if a == int(lid) else a
                oload = next((l for l in loads if int(l.get("id") or 0) == other), None)
                if oload is not None:
                    pair_big = other
                break
        if pair_big is not None:
            big_placed = sum(1 for p in placements or [] if int(p.get("load_id") or 0) == pair_big)
            if big_placed <= 0:
                tags.append("пара: большая нагрузка не стоит в сетке")
    except Exception:
        pass
    return tags



def _unsat_core_reasons(snapshot: Dict[str, Any], placements: List[Dict[str, int]],
                       basket_by_load: Dict[int, int], max_sec: int = 0) -> List[Dict[str, Any]]:
    """А13: probe-докид — принудительно «докинуть» остаток корзины как жёсткие
    требования через assumption-литералы must_place[load_id] (варианты «час L в слот D»
    остаются обычными x-переменными модели; докид-литерал — «нагрузка L обязана
    разместить оставшиеся часы»). Если решатель доказывает несовместимость (INFEASIBLE),
    снимаем unsat core (sufficient_assumptions_for_infeasibility) и мапим литералы в
    нагрузки → причины. Литералы вне списка (баг presolve #5141) пропускаем, не падаем;
    если core пуст — [] (фолбэк на ручную классификацию А9v3/А12 на вызывающем).

    Read-only: отдельная модель (build_model), БД и основной прогон не трогаем.
    """
    if not A13_CORE_PROBE:
        return []
    try:
        cp = _require_cp_model()
    except Exception:
        return []
    try:
        bundle = build_model(snapshot)
        model = bundle.get("model"); x = bundle.get("variables") or {}
        if model is None or not x:
            return []
        loads = snapshot.get("loads") or []
        placed_by: Dict[int, int] = {}
        for p in placements or []:
            try:
                placed_by[int(p.get("load_id") or 0)] += 1
            except Exception:
                pass
        must_map: Dict[int, int] = {}   # boolvar-индекс assumption-литерала -> load_id
        for l in loads:
            try:
                lid = int(l["id"] or 0)
                rem = max(0, int(basket_by_load.get(lid, 0) or 0) - placed_by.get(lid, 0))
            except Exception:
                continue
            if rem <= 0:
                continue
            xs = [v for (k, v) in x.items() if k[0] == lid]
            if not xs:
                continue
            mv = model.new_bool_var("mp_%d" % lid)
            try:
                model.add_assumption(mv)
            except Exception:
                continue
            must_map[mv.index] = lid
            try:
                model.add(sum(xs) >= rem).only_enforce_if(mv)
            except Exception:
                pass
        if not must_map:
            return []
        solver = cp.CpSolver()
        solver.parameters.max_time_in_seconds = float(max_sec or A13_CORE_PROBE_SEC)
        solver.parameters.num_search_workers = 1
        solver.parameters.log_search_progress = False
        st = solver.solve(model)
        status_name = solver.status_name(st)
        if status_name != "INFEASIBLE":
            return []   # core пуст / несовместимость не доказана -> фолбэк на ручную классификацию
        core = list(solver.sufficient_assumptions_for_infeasibility())
        core_lids: set = set()
        skipped = 0
        for idx in core:
            lid = must_map.get(idx)
            if lid is None:
                skipped += 1   # литерал вне списка (баг presolve #5141) — пропускаем, не падаем
                continue
            core_lids.add(lid)
        if not core_lids:
            return []          # core пуст -> фолбэк
        audit = _audit_placeable(snapshot, placements or [])
        audit_by = {a.get("load_id"): a for a in audit}
        out: List[Dict[str, Any]] = []
        for lid in sorted(core_lids):
            a = audit_by.get(lid)
            if not a:
                continue
            reasons = list(a.get("reasons") or [])
            if not reasons:
                reasons = ["нет свободных слотов смены под правила (доказано решателем)"]
            reasons.extend(_core_extra_tags(snapshot, lid, placements or []))
            shown = "; ".join(dict.fromkeys(reasons))
            out.append({"load_id": lid,
                        "class_name": a.get("class_name") or f"класс {a.get('class_id') or ''}",
                        "subject_name": a.get("subject_name") or "урок",
                        "hours": int(a.get("hours") or 0),
                        "reason": f"{A13_CORE_TAG} конфликт «час {lid} не влезает»: {shown}",
                        "from_core": True, "skipped_lits": skipped})
        return out
    except Exception:
        return []


def _shift_slots(school_info: Dict[str, Any], shift: int) -> List[int]:
    """Слоты смены класса по физической шкале (стык shift2_start)."""
    raw_s2 = school_info.get("shift2_start")
    m1 = int(school_info.get("max_lessons_1") or 0)
    m2 = int(school_info.get("max_lessons_2") or 0)
    s2 = int(raw_s2) if raw_s2 not in (None, "", "None", "null") else None
    if shift == 2 and s2 is not None and m2 >= s2:
        return list(range(s2, m2 + 1))
    if s2 is not None and s2 > 1:
        slots = list(range(1, s2))
    else:
        slots = list(range(1, m1 + 1)) if m1 > 0 else []
    if not slots:
        slots = list(range(1, 9))  # DEFAULT_MAX_LESSONS_1 fallback
    return slots


def _same_shift_adjacent(a: int, b: int, s2: Optional[int]) -> bool:
    """Соседние физические слоты одной смены (не через стык shift2_start)."""
    return b - a == 1 and not (s2 is not None and sorted((a, b)) == [s2 - 1, s2])


# А5: мягкие ограничения качества расстановки — штрафы/бонусы в целевой функции решателя.
# Главная цель «разместить максимум часов» (place_weight) ВСЕГДА сильнее любого мягкого
# штрафа: в build_model каждый вес зажимается в [1, place_weight-1], чтобы ни один мягкий
# штраф не вытолкнул час в корзину. Недоступности (жёсткие, А2) сильнее выравнивания:
# закрытые слоты не попадают в «доступные» и штрафом не облагаются (если первый слот
# закрыт — день начинается со следующего доступного). Веса — именованные константы; при
# требовании завуча «буквально с 1-го» переключить ALIGN_FIRST_LESSON_HARD в True одной
# правкой (жёсткий якорь первого урока; конфликт с недоступностями может вытолкнуть час
# в корзину, поэтому по умолчанию мягко).
A5_ALIGN = True            # включить выравнивание по первому уроку (и жёсткий якорь при HARD)
A5_WINDOWS = True          # включить окна у класса и педагога
A5_THRICE = True           # включить «трижды в день»
A5_PAIR_NO = True          # включить «нельзя» (pair_mode=1)
A5_PAIR_MUST = True        # включить «обязательно» (pair_mode=2): бонус за пару + штраф за одиночку
A5_UNIFORMITY = True       # включить равномерность по дням
A5_EMPTY_DAY = True        # А9: включить штраф за пустой день класса (при ненулевом плане)
# А14v2 выравнивание вверх: пустой ДОСТУПНЫЙ слот ПЕРЕД первым уроком дня — мягкий штраф (с учётом смены:
# для 2-й смены день начинается со слота shift2_start; недоступные слоты не штрафуются). Ниже окна (20),
# чтобы «в окно» побеждало «в пустой ведущий слот»; «бог битвы» (разместить час) всегда сильнее.
ALIGN_UP_WEIGHT = 10           # [тюнить] штраф за каждый пустой ведущий слот дня (старт 10)
ALIGN_FIRST_LESSON_WEIGHT = ALIGN_UP_WEIGHT   # обратная совместимость (А5.1 «выравнивание по первому уроку»)
ALIGN_FIRST_LESSON_HARD = False    # True → жёсткий запрет пустого слота перед первым уроком дня класса
WINDOW_CLASS_WEIGHT = 20         # окно у класса в середине дня (выше пустого дня, чтобы единственный час шёл в окно)
WINDOW_TEACHER_WEIGHT = 5        # окно у педагога (меньше, чем у класса)
THRICE_A_DAY_WEIGHT = 8          # «трижды в день»: 3-й и далее урок предмета классу в день
PAIR_NO_WEIGHT = 8               # pair_mode=1 «нельзя»: два урока нагрузки в один день
PAIR_MUST_BONUS = 6              # pair_mode=2 «обязательно»: бонус за настоящую (соседнюю, одной смены) пару
PAIR_MUST_LONELY_WEIGHT = 8      # pair_mode=2: штраф за одиночку, если пара влезала
# --- А-Ф3: неполная пара (занятие полугруппы/одиночного предмета вместо полного двойного) ---
# Мягкий штраф вместо жёсткого запрета (деление: ребёнок без родителя в слоте; пара предметов:
# меньшая нагрузка без большей в том же слоте). Вес: НЕ больше place_weight (доминирование А12 —
# заполнить слот неполной парой всегда лучше, чем оставить пустым, т.к. place_weight > веса), но
# ощутимо выше «микро-выигрышей» (окно 20/выравнивание 10/обрывок 6), чтобы решатель НЕ рассыпал
# полные пары (пара без штрафа) ради мелкой выгоды. Полная пара (родитель+ребёнок в одном слоте /
# обе нагрузки пары в слоте) — без штрафа.
INCOMPLETE_PAIR_WEIGHT = 30      # [тюнить] штраф за «неполную пару» (полугруппа/одиночный предмет)
# --- А14v2: прогрессивная равномерность недели — range = max(уроков в день) − min(уроков в день) класса
# (совпадает с метрикой замера, не зависит от среднего). Штраф за КАЖДУЮ единицу range сверх маржи
# (SPREAD_BASE_WEIGHT, линейно) + догоняющий повышенный вес за range сверх УДВОЕННОЙ маржи
# (SPREAD_QUAD_WEIGHT, кусочно-выпукло — «квадратичный эффект» с ограниченной крутизной, не ломает «бога битвы»).
# Цель: разброс по дням класса <= 2, пятница не пустеет, понедельник не раздут. Маргинальный штраф за ОДИН
# доп. час в перегруженный день (base+quad = 90) держится ниже place_weight — иерархия А12 (поставить всегда лучше) не тронута.
A14_SPREAD = True            # включить прогрессивный штраф разброса (range = max−min по дням класса, штрафуется range > SPREAD_MARGIN)
A14_ALIGN_UP = True          # включить выравнивание вверх (штраф за пустой ведущий слот дня, с учётом смены)
SPREAD_MARGIN = 2            # допуск разброса: штраф начинается с range > SPREAD_MARGIN (цель разброс <= 2)
SPREAD_BASE_WEIGHT = 30      # [тюнить] линейный штраф за каждую единицу range сверх маржи (старт 30)
SPREAD_QUAD_WEIGHT = 60      # [тюнить] догоняющий вес за каждую единицу range сверх УДВОЕННОЙ маржи (старт 60)
SPREAD_WEIGHT = SPREAD_BASE_WEIGHT   # обратная совместимость (равномерность = прогрессивный разброс)
A14_STUB_DAY = True          # включить штраф «обрывок дня»: 1–2 урока в Пн–Чт у класса с достаточной корзиной
STUB_DAY_WEIGHT = 6          # обрывок дня (меньше пустого дня 15 — обрывок лучше пустого, но ощутимый)
UNIFORMITY_WEIGHT = SPREAD_BASE_WEIGHT  # А5.7/А14: одно понятие «равномерность» = прогрессивный разброс (SPREAD_MARGIN)
UNIFORMITY_MARGIN = SPREAD_MARGIN  # допуск разброса (обёртка над SPREAD_MARGIN для совместимости ключей разбора)
# А9: «сдвоенные уроки» одного предмета (нагрузки). Режимы — именованные константы.
A9_DOUBLE = True                 # включить сдвоенные уроки (нельзя/можно/любит)
DOUBLE_MODE_OK = 0               # «можно» — по умолчанию, без эффектов
DOUBLE_MODE_NEVER = 1            # «нельзя» — решатель никогда не ставит два подряд (жёстко; руками можно)
DOUBLE_MODE_LOVE = 2             # «любит» — мягкий бонус за два соседних слота одной смены


# --- А16: закрепление кабинета за педагогом — МЯГКОЕ по умолчанию (жонглирование) ---
# У педагога с закреплённым кабинетом домен кабинета = ВСЕ кабинеты школы: урок может
# занять другой свободный кабинет, когда свой занят («бог битвы» — это кадровое решение
# завуча, робот лишь ПРЕДПОЧИТАЕТ закреплённый кабинет лёгким штрафом rooms_unfixed, вес 1,
# ниже веса размещения place_weight). Жёсткий режим (домен = только закреплённые кабинеты,
# без жонглирования) — опциональный флаг A16_ROOM_HARD=True, НЕ дефолт.
A16_ROOM_HARD = False

def _cap_day(love: bool, basket: int, n_days: int, policy: str = "spread") -> int:
    """Потолок уроков нагрузки классу в день (КЛ1-основа) с учётом политики О4 «праздник до генерации».

    "spread" (по умолчанию) — часы закрытого дня раскладываются по оставшимся дням в пределах
      лимитов: двойка (2/день) разрешается при «любит» ИЛИ когда корзина не влезает по 1 часу в день.
    "basket" — «не добивать»: обычная плотность оставшихся дней, двойка только при «любит»;
      часы закрытого дня уходят в корзину. Жёсткий лимит дня класса (КЛ1) потолком остаётся в любой политике.
    """
    if policy == "basket":
        return 2 if love else 1
    return 2 if (love or basket > n_days) else 1
DOUBLE_LOVE_WEIGHT = 25          # бонус «любит» за двойку одной смены (отрицательный штраф = бонус; выше пустого дня 15 — «любит» реально ставит двойку, когда она влезает)
EMPTY_DAY_WEIGHT = 15            # пустой день класса при ненулевом плане (БОЛЬШОЙ; ниже оконного)

# --- А12: штраф неразмещения — поставить час ВСЕГДА строго лучше, чем не поставить ---
# Константа доминирования: каждый РАЗМЕЩЁННЫЙ час приносит reward не меньше PLACE_DOMINANCE,
# а любой мягкий штраф от постановки одного часа в любой слот ограничен суммой положительных
# мягких весов (окно/пустой день/«трижды»/пары/«любит»-одиночка/равномерность/кабинет) —
# она СВЕРХУ меньше PLACE_DOMINANCE. Значит +reward за размещение всегда перевешивает
# суммарный мягкий проигрыш от этого размещения → неразмещённый час объективно «дороже
# красоты». Мягкие веса А9 НЕ трогаем: относительные размеры сохраняются (кап _cap зажимает
# только веса выше place_weight-1, а константа выше любого из них). «Бог битвы»: сетка не
# блокирует завуча — поставить всегда лучше, чем не поставить.
PLACE_DOMINANCE = (
    ALIGN_FIRST_LESSON_WEIGHT + WINDOW_CLASS_WEIGHT + WINDOW_TEACHER_WEIGHT
    + THRICE_A_DAY_WEIGHT + PAIR_NO_WEIGHT + PAIR_MUST_LONELY_WEIGHT
    + UNIFORMITY_WEIGHT + STUB_DAY_WEIGHT + EMPTY_DAY_WEIGHT + 1   # rooms_unfixed (вес 1) + разброс/обрывок А14
    + ALIGN_UP_WEIGHT + SPREAD_QUAD_WEIGHT       # А14v2: выравнивание вверх + догоняющий разброс (base уже в UNIFORMITY_WEIGHT)
    + INCOMPLETE_PAIR_WEIGHT                      # А-Ф3: неполная пара (полугруппа/одиночный предмет) — мягкий штраф
    + 100                                        # запас «бог битвы»
)

# --- А11: умная остановка CP-SAT — зазор, прирост, подводка сеткой (только ручки, модель НЕ трогаем) ---
A11_RELATIVE_GAP_LIMIT = 0.02    # остановиться, когда решение в 2% от границы оптимальности (relative_gap_limit)
A11_IMPROVE_DELTA = 1.0          # N: прирост objective меньше этого за окно НЕ считается улучшением (константа)
A11_IMPROVE_WINDOW_SEC = 20.0    # M: секунд без прироста >= N → ранняя остановка stop_search() (константа)
A11_LOG_INTERVAL_SEC = 5.0       # как часто печатать строку прогресса (objective / gap / placed / wall)
A11_HINT_ENABLED = True          # подводка: повторный запуск стартует от прошлой лучшей сетки (model.add_hint)
_A11_HINT_STATE = {"placements": []}   # последняя лучшая сетка (load_id, day, slot) для подводки следующего запуска

# --- А15: пресеты режима решателя. Меняют ТОЛЬКО лимит и параметры остановки (НЕ модель):
#     max_time_in_seconds (А10), окно «без улучшения» (А11 п.3), relative_gap_limit (А11 п.2).
#     А12-доминирование, А14v2 и оперативные правила (О4) одинаковы во всех режимах.
#     «Ручной» лимит А10 (15..900 из настроек) использует режим «Качество» (max_time=None).
A15_DEFAULT_MODE = "quality"
A15_PRESETS = {
    # режим: (лимит_с | None=ручной А10, окно_без_улучшения_с, relative_gap_limit, подпись для отчёта/UI)
    "fast":    {"max_time": 180,  "improve_window_sec": 40.0,  "relative_gap_limit": 0.05,
                "label": "БЫСТРЫЙ (≈3 мин, стоп без улучшения ~40 c)"},
    "balance": {"max_time": 420,  "improve_window_sec": 110.0, "relative_gap_limit": 0.03,
                "label": "БАЛАНС (≈7 мин, стоп без улучшения ~110 c)"},
    "quality": {"max_time": None, "improve_window_sec": A11_IMPROVE_WINDOW_SEC,
                "relative_gap_limit": A11_RELATIVE_GAP_LIMIT,
                "label": "КАЧЕСТВО (лимит из настроек, gap 0.02)"},
}
A15_MODE_LABELS = {"fast": "Быстрый", "balance": "Баланс", "quality": "Качество"}

def _solver_mode_params(mode: str, fallback_max_time: int):
    """А15: разрешить параметры решателя для выбранного режима.

    fallback_max_time — ручной лимит А10 (из настроек приложения); используется только
    режимом «Качество» (max_time=None). Остальные режимы берут свой фиксированный лимит.
    Возвращает (max_time, improve_window_sec, relative_gap_limit, label).
    """
    preset = A15_PRESETS.get(mode or A15_DEFAULT_MODE)
    if preset is None:
        preset = A15_PRESETS[A15_DEFAULT_MODE]
    max_time = fallback_max_time if preset["max_time"] is None else preset["max_time"]
    return int(max_time), float(preset["improve_window_sec"]), float(preset["relative_gap_limit"]), preset["label"]

def _fill_teacher_rooms(placements: List[Dict[str, int]], snapshot: Dict[str, Any]) -> Tuple[List[Dict[str, int]], int]:
    """А15 п.5 (ВЫКЛ кабинетов): после генерации проставить кабинет по закреплению педагога.

    Решатель при with_rooms=False кабинеты не назначает (room_id=None). Здесь каждому
    размещению, у которого нет кабинета, даём закреплённый кабинет его педагога (если есть).
    Возвращает (placements, lessons_without_room) — число уроков, оставшихся без кабинета
    (у педагога нет закреплённого кабинета). Не трогает уже назначенные кабинеты.
    """
    loads_by_id: Dict[int, Any] = {}
    for l in (snapshot.get("loads") or []):
        try:
            loads_by_id[int(l["id"])] = l
        except Exception:
            pass
    tr_by_teacher: Dict[int, set] = {}
    for tr in (snapshot.get("teacher_rooms") or []):
        tid = _norm_int(tr.get("teacher_id")); rid = _norm_int(tr.get("room_id"))
        if tid is not None and rid is not None:
            tr_by_teacher.setdefault(tid, set()).add(rid)
    out: List[Dict[str, int]] = []
    without_room = 0
    for p in placements:
        p = dict(p)
        if p.get("room_id") is None:
            ld = loads_by_id.get(int(p.get("load_id") or 0))
            tid = _norm_int(ld.get("teacher_id")) if ld else None
            rooms = sorted(tr_by_teacher.get(tid, set())) if tid is not None else []
            if rooms:
                p["room_id"] = rooms[0]
            else:
                without_room += 1
        out.append(p)
    return out, without_room

# --- А13: unsat-core причины «почему не встал час» (ДОПОЛНЕНИЕ к ручной классификации А9v3/А12) ---
A13_CORE_PROBE = True           # включить probe-докид: принудительно «докинуть» остаток корзины и снять unsat core
A13_CORE_PROBE_SEC = 8          # лимит времени probe-решения (не тормозим основной прогон)
A13_CORE_TAG = "[unsat-core]"   # префикс причин, полученных из unsat core решателя


def build_model(snapshot: Dict[str, Any], with_rooms: bool = True, room_scope: str = "auto",
                closed_day_policy: str = "spread") -> Dict[str, Any]:
    """Собрать CP-SAT модель расстановки корзины из паспорта школы (А1).

    closed_day_policy (О4 «праздник до генерации»):
      "spread" (по умолчанию) — часы закрытого дня раскладываются по оставшимся дням
        в пределах лимитов класса (корзина > открытых дней → двойки 2/день разрешены);
      "basket" — «не добивать»: обычная плотность оставшихся дней (двойка только «любит»),
        часы закрытого дня уходят в корзину. Лимит дня класса (КЛ1) остаётся жёстким потолком
        в любой политике.
    Возвращает dict: model, variables {(load_id, day, slot): BoolVar}, room_vars

    room_scope="auto" (по умолчанию): кабинеты в модели у нагрузок, педагог которых имеет
    закреплённый кабинет (А16, мягкий дефолт) — домен = ВСЕ кабинеты школы, закреплённый
    предпочитается лёгким штрафом rooms_unfixed (вес 1); урок может занять другой свободный
    кабинет, когда свой занят (жонглирование). A16_ROOM_HARD=True возвращает жёсткий дефолт
    (домен = только закреплённые кабинеты, без жонглирования). У нагрузок педагога без
    закреплённого кабинета room_id=None (автокабинет после вставки). room_scope="all": буквальный
    вариант А4 — y у всех нагрузок, домен = все кабинеты школы, мягко предпочитаем закреплённый.
    """
    _require_cp_model()
    cp_debug_log(f"build_model: вход snapshot: loads={len(snapshot.get('loads') or [])}, classes={len(snapshot.get('classes') or [])}, lessons={len(snapshot.get('lessons') or [])}, school_info.keys={sorted(snapshot.get('school_info') or {}).copy() if isinstance(snapshot.get('school_info'), dict) else type(snapshot.get('school_info')).__name__}")
    t0 = time.perf_counter()
    model = cp_model.CpModel()

    si = snapshot.get("school_info") or {}
    loads: List[Dict[str, Any]] = snapshot.get("loads") or []
    classes: List[Dict[str, Any]] = snapshot.get("classes") or []
    lessons: List[Dict[str, Any]] = snapshot.get("lessons") or []
    teacher_off_raw: List[Dict[str, Any]] = snapshot.get("teacher_off") or []

    # --- О4: оперативные правила, которые решатель уважает как жёсткие ---
    op_subs: List[Dict[str, Any]] = snapshot.get("operational_substitutions") or []
    op_room_unavail_raw: List[Dict[str, int]] = snapshot.get("operational_room_unavailability") or []
    op_school_unavail_raw: List[Dict[str, int]] = snapshot.get("operational_school_unavailability") or []
    # нагрузка -> {день: id заместителя}
    load_sub_day: Dict[int, Dict[int, int]] = {}
    for s in op_subs:
        lid = int(s.get("load_id") or 0)
        if lid <= 0:
            continue
        sub = int(s.get("substitute_teacher_id") or 0)
        if sub <= 0:
            continue
        for d in s.get("days") or []:
            try:
                di = int(d)
            except (TypeError, ValueError):
                continue
            if 1 <= di <= 5:
                load_sub_day.setdefault(lid, {})[di] = sub

    def _eff_teacher(lid: int, d: int):
        """О4: в день замены нагрузку ведёт заместитель (числится за основным, но ведёт заместитель).
        Возвращает id педагога, чья занятость «держит» урок нагрузки в (день)."""
        sub_day = load_sub_day.get(lid)
        if sub_day and d in sub_day:
            return sub_day[d]
        ld = loads_by_id.get(lid)
        return _norm_int(ld.get("teacher_id")) if ld else None

    room_unavail_set: set = set()  # (room_id, day, slot) — кабинет на ремонте/закрыт (О4)
    for r in op_room_unavail_raw:
        try:
            room_unavail_set.add((int(r["room_id"]), int(r["day"]), int(r["slot"])))
        except Exception:
            pass
    school_closed: set = set()  # (day, slot) — праздник/закрытый день для всей школы (О4)
    for r in op_school_unavail_raw:
        try:
            school_closed.add((int(r["day"]), int(r["slot"])))
        except Exception:
            pass

    loads_by_id: Dict[int, Dict[str, Any]] = {int(l["id"]): l for l in loads}

    class_shift: Dict[int, int] = {int(c["id"]): int(c.get("shift") or 1) for c in classes}

    # --- А4: кабинеты, закрепления педагогов, занятость кабинетов уже поставленными уроками ---
    rooms: List[Dict[str, Any]] = snapshot.get("rooms") or []
    room_ids: List[int] = sorted({int(r["id"]) for r in rooms if _norm_int(r.get("id")) is not None})
    # Р-2: вместимость кабинета — сколько классов помещается за один слот (число, по умолчанию 1).
    # Текстовые хвосты старых файлов (small/standard/big) нормализуем к 1.
    room_capacity: Dict[int, int] = {}
    for r in rooms:
        cap = 1
        raw = r.get("capacity")
        if raw not in (None, "", "None", "null"):
            try:
                cap = int(raw)
            except (TypeError, ValueError):
                # Р-2: старые текстовые метки вместимости (small/standard/big) → 1 (дефолт)
                cap = 1
        room_capacity[int(r["id"])] = max(1, cap)
    teacher_rooms_by_teacher: Dict[int, set] = {}
    for tr in (snapshot.get("teacher_rooms") or []):
        tid = _norm_int(tr.get("teacher_id")); rid = _norm_int(tr.get("room_id"))
        if tid is not None and rid is not None:
            teacher_rooms_by_teacher.setdefault(tid, set()).add(rid)
    if with_rooms and not room_ids:
        # А7-деградация: школа без кабинетов — честно, без падения; кабинет после вставки автокабинет.
        print("[solver] А7-деградация: в школе нет кабинетов — расстановка без кабинетов (автокабинет после вставки).")
    if with_rooms and room_ids and not teacher_rooms_by_teacher:
        print("[solver] А7-деградация: кабинеты есть, но закреплений teacher_rooms нет — домен кабинета у всех нагрузок пустой (автокабинет после вставки).")
    fixed_room_occupied: set = set()  # (room_id, day, slot) — кабинет уже занят поставленным уроком
    for ls in lessons:
        rid = _norm_int(ls.get("room_id"))
        if rid is not None:
            fixed_room_occupied.add((rid, int(ls.get("day") or 1), int(ls.get("slot") or 1)))

    # --- недоступности и уже поставленные уроки (ТОЛЬКО как занятость) ---
    class_unavail = set()
    for c in classes:
        cid = int(c["id"])
        for u in c.get("unavailable") or []:
            class_unavail.add((cid, int(u["day"]), int(u["slot"])))
    # О4: закрытый день/слот всей школы (праздник) — ни один класс не получает урок от решателя.
    if school_closed:
        for c in classes:
            cid = int(c["id"])
            for d, s in school_closed:
                class_unavail.add((cid, d, s))

    teacher_off = set()
    for t in teacher_off_raw:
        tid = _norm_int(t.get("teacher_id"))
        if tid is not None:
            teacher_off.add((tid, int(t["day"]), int(t["slot"])))
    # О4: закрытый день/слот всей школы — ни один кабинет не получает урок от решателя.
    if school_closed:
        for rid in room_ids:
            for d, s in school_closed:
                room_unavail_set.add((rid, d, s))

    class_occupied = set()  # (class_id, day, slot) — уже стоит урок класса
    teacher_occupied = set()  # (teacher_id, day, slot) — уже стоит урок педагога
    placed_by_load_day: Dict[int, Dict[int, int]] = {}  # load_id -> day -> кол-во
    load_placed_slots: Dict[int, Dict[int, set]] = {}  # load_id -> day -> set(слотов уже поставлено)
    for ls in lessons:
        lid = _norm_int(ls.get("load_id"))
        d = int(ls.get("day") or 1)
        sl = int(ls.get("slot") or 1)
        cid = _norm_int(ls.get("class_id"))
        if cid is not None:
            class_occupied.add((cid, d, sl))
        if lid is not None:
            ld = loads_by_id.get(lid)
            # О4: уже поставленный урок нагрузки в день замены «держит» заместитель, а не основной педагог.
            tid = _eff_teacher(lid, d) if ld else None
            if tid is not None:
                teacher_occupied.add((tid, d, sl))
            pbd = placed_by_load_day.setdefault(lid, {})
            pbd[d] = pbd.get(d, 0) + 1
            lps = load_placed_slots.setdefault(lid, {})
            lps.setdefault(d, set()).add(sl)

    days = _day_indices(si)
    n_days = len(days)
    _s2_raw = si.get("shift2_start")
    _s2 = int(_s2_raw) if _s2_raw not in (None, "", "None", "null") else None

    # --- кандидаты (день, слот) для каждой нагрузки ---
    candidates: Dict[int, List[Tuple[int, int]]] = {}
    is_division_child: Dict[int, bool] = {}
    pair_small_of: Dict[int, int] = {}  # small_load_id -> big_load_id
    pair_skip: set = set()  # pair id, где связка снята (pair_mode=1)

    for l in loads:
        lid = int(l["id"])
        basket = int(l.get("hours_basket") or 0)
        is_division_child[lid] = l.get("parent_load_id") is not None
        if basket <= 0:
            continue
        cid = int(l["class_id"])
        shift = class_shift.get(cid, 1)
        slots = _shift_slots(si, shift)
        dm = int(l.get("double_mode") or 0)
        love = A9_DOUBLE and dm == DOUBLE_MODE_LOVE
        cap_day = _cap_day(love, basket, n_days, closed_day_policy)
        placed_today = placed_by_load_day.get(lid, {})
        tid = _norm_int(l.get("teacher_id"))
        cand: List[Tuple[int, int]] = []
        for d in days:
            if placed_today.get(d, 0) >= cap_day:
                continue
            # О4: в день замены занятость «держит» заместитель, а не основной педагог.
            etid = _eff_teacher(lid, d)
            for s in slots:
                if (cid, d, s) in class_unavail:
                    continue
                if (cid, d, s) in class_occupied:
                    continue
                if etid is not None and (etid, d, s) in teacher_off:
                    continue
                if etid is not None and (etid, d, s) in teacher_occupied:
                    continue
                cand.append((d, s))
        # А9.1 «любит» (double_mode=2): если в день уже стоит урок нагрузки, второй можно
        # ставить только в соседний слот той же смены (жёсткое «при 2 — соседние одной смены»).
        if love and basket > 0:
            placed_day_slots = load_placed_slots.get(lid, {})
            cand = [(d, s) for (d, s) in cand
                    if not placed_day_slots.get(d)
                    or any(_same_shift_adjacent(min(s, ps), max(s, ps), _s2) for ps in placed_day_slots.get(d, set()))]
        candidates[lid] = cand

    # пары предметов: меньшая нагрузка идёт только вместе с большей (остаток большей соло)
    subject_pairs: List[Dict[str, Any]] = snapshot.get("subject_pairs") or []
    pair_big_of: Dict[int, int] = {}  # pair_id -> big load_id
    pair_small_of_tmp: Dict[int, int] = {}  # pair_id -> small load_id
    for p in subject_pairs:
        pid = int(p["id"] or 0)
        a = int(p.get("load_a_id") or 0)
        b = int(p.get("load_b_id") or 0)
        la = loads_by_id.get(a)
        lb = loads_by_id.get(b)
        if la is None or lb is None:
            # А7-деградация: пара ссылается на несуществующую нагрузку — связку снимаем, в консоль детали.
            print(f"[solver] А7-деградация: пара id={pid} ссылается на отсутствующую нагрузку (a={a} la={la is not None}, b={b} lb={lb is not None}) — связка снята.")
            continue
        if int(la.get("pair_mode") or 0) == 1 or int(lb.get("pair_mode") or 0) == 1:
            pair_skip.add(pid)
            continue
        ba = int(la.get("hours_basket") or 0)
        bb = int(lb.get("hours_basket") or 0)
        if ba >= bb:
            big, small = a, b
        else:
            big, small = b, a
        pair_big_of[pid] = big
        pair_small_of_tmp[pid] = small
        pair_small_of[small] = big


    # --- А-Ф3: зависимости-области (деление/пары) больше НЕ сужают кандидаты жёстко ---
    # «Неполная пара» (полугруппа без родителя / меньший предмет пары без большего) разрешена
    # мягким штрафом (см. блок ниже), поэтому детские/меньшие кандидаты НЕ ограничиваются
    # областью родителя/большей. Цепочки не нужны.
    for _ in range(1):
        pass

    # --- переменные x[нагрузка, день, слот] ---
    x: Dict[Tuple[int, int, int], Any] = {}
    for lid, cand in candidates.items():
        for (d, s) in cand:
            x[(lid, d, s)] = model.new_bool_var(f"x_{lid}_{d}_{s}")

    n_vars = len(x)
    n_cons = 0
    x_keys = set(x.keys())

    room_scope = room_scope if room_scope in ("auto", "all") else "auto"

    # --- А4: переменные y[нагрузка, день, слот, кабинет] ---
    # room_scope="auto" (по умолчанию): кабинеты в модели ТОЛЬКО у нагрузок со спецкабинетом
    # (у педагога есть закреплённый кабинет); домен = закреплённые кабинеты педагога. Остальные
    # нагрузки получают room_id=None из решателя (автокабинет после вставки, как раньше) и НЕ
    # участвуют в ограничении «один кабинет — один урок в слот».
    # room_scope="all": буквальный вариант А4 — y у ВСЕХ нагрузок, домен = все кабинеты школы,
    # мягко предпочитаем закреплённый кабинет (штраф в целевой функции).
    # Связь: ровно один кабинет, когда урок стоит (сумма y == x).
    room_id_set = set(room_ids)
    slot_domain: Dict[Tuple[int, int, int], List[int]] = {}  # (load,day,slot) -> [room_ids...]
    y: Dict[Tuple[int, int, int, int], Any] = {}
    if with_rooms and room_ids:
        for (lid, d, s) in x_keys:
            ld = loads_by_id.get(lid)
            tid = _norm_int(ld.get("teacher_id")) if ld else None
            if room_scope == "auto":
                t_rooms = teacher_rooms_by_teacher.get(tid, set()) if tid is not None else set()
                if A16_ROOM_HARD:
                    # жёсткий режим (опциональный флаг, не дефолт): домен = только закреплённые
                    # кабинеты педагога — урок НЕ жонглирует в другой кабинет, если свой занят.
                    domain = sorted(r for r in t_rooms if r in room_id_set)
                else:
                    # А16 мягкий режим (дефолт): у педагога с закреплённым кабинетом домен = ВСЕ
                    # кабинеты школы — урок может занять другой свободный кабинет, когда свой
                    # занят (жонглирование); закреплённый предпочитается штрафом rooms_unfixed
                    # (вес 1, ниже place_weight — «бог битвы»: разместить всегда лучше).
                    # У педагога без закрепления — как раньше: без переменной кабинета
                    # (автокабинет после вставки), в ограничении «один кабинет — один урок» не участвует.
                    domain = list(room_ids) if t_rooms else []
            else:
                domain = list(room_ids)
            if not domain:
                continue
            slot_domain[(lid, d, s)] = domain
            for rid in domain:
                y[(lid, d, s, rid)] = model.new_bool_var(f"y_{lid}_{d}_{s}_{rid}")
    n_vars += len(y)
    room_vars = y

    # Р-2 (жёсткое): вместимость кабинета — суммарное число уроков (классов) в кабинете в один
    # слот, включая уже поставленные уроки, не превышает capacity кабинета.
    # (только для моделируемых y-переменных: закреплённые педагоги при room_scope=auto / все при all;
    # автокабинеты room_id=None в домене не участвуют — согласовано с А16).
    fixed_room_slot_count: Dict[Tuple[int, int, int], int] = {}
    for (rid, d, s) in fixed_room_occupied:
        fixed_room_slot_count[(rid, d, s)] = fixed_room_slot_count.get((rid, d, s), 0) + 1
    if with_rooms and room_ids:
        room_slot_y: Dict[Tuple[int, int, int], List[Any]] = {}
        for (lid, d, s, rid), v in y.items():
            room_slot_y.setdefault((rid, d, s), []).append(v)
        for (rid, d, s), vs in room_slot_y.items():
            cap = room_capacity.get(rid, 1)
            already = fixed_room_slot_count.get((rid, d, s), 0)
            room_left = max(0, cap - already)
            if len(vs) > room_left:
                model.add(sum(vs) <= room_left)
                n_cons += 1

    class_slot_vars: Dict[Tuple[int, int, int], List[Any]] = {}
    teacher_slot_vars: Dict[Tuple[int, int, int], List[Any]] = {}
    # А-Ф3: индикаторы «неполной пары» (деление: ребёнок без родителя в слоте), которые занимают
    # слот класса при самостоятельном размещении полугруппы — добавляются в «не больше 1 урока на слот».
    class_slot_extra: Dict[Tuple[int, int, int], List[Any]] = {}
    # А-Ф3: накопители мягкого штрафа за неполную пару (заполняются ДО создания penalty_terms,
    # сливаются сразу после — ниже). Вес сырой INCOMPLETE_PAIR_WEIGHT (< пола place_weight=50,
    # поэтому _cap не нужен и блоки вне «if x:» работают).
    incomplete_pair_terms: List[Any] = []
    incomplete_pair_report: List[Tuple[Any, int]] = []

    # --- по нагрузке: сумма x <= часы корзины; per-day cap; занятость класса/педагога ---
    for l in loads:
        lid = int(l["id"])
        basket = int(l.get("hours_basket") or 0)
        if basket <= 0:
            continue
        dm = int(l.get("double_mode") or 0)
        love = A9_DOUBLE and dm == DOUBLE_MODE_LOVE
        vars_all = [v for (k, v) in x.items() if k[0] == lid]
        if not vars_all:
            continue
        model.add(sum(vars_all) <= basket)
        n_cons += 1
        cap_day = _cap_day(love, basket, n_days, closed_day_policy)
        placed_today = placed_by_load_day.get(lid, {})
        for d in days:
            day_vars = [v for (k, v) in x.items() if k[0] == lid and k[1] == d]
            if not day_vars:
                continue
            bound = cap_day - placed_today.get(d, 0)
            model.add(sum(day_vars) <= max(0, bound))
            n_cons += 1
        # --- А9.1 «любит» (double_mode=2): жёсткая замена «не больше 1 урока предмета в день»:
        # 0, 1 или 2 урока нагрузки в день; при 2 в один день слоты СТРОГО соседние в одной смене.
        # Режимы «нельзя» (1) и «можно» (0) не трогаем — у них cap_day остаётся 1 (или 2 при basket>n_days). ---
        if love and basket > 0:
            day_slots: Dict[int, List[Tuple[int, Any]]] = {}
            for (k, v) in x.items():
                if k[0] == lid:
                    day_slots.setdefault(k[1], []).append((k[2], v))
            for d, sv in day_slots.items():
                svs = sorted(sv, key=lambda t: t[0])
                for i in range(len(svs)):
                    a, av = svs[i]
                    for j in range(i + 1, len(svs)):
                        b, bv = svs[j]
                        if a > b:
                            a, b = b, a; av, bv = bv, av
                        if not _same_shift_adjacent(a, b, _s2):
                            model.add(av + bv <= 1)  # два урока «любит» в один день — только соседние одной смены
                            n_cons += 1
        if not is_division_child.get(lid):
            cid = int(l["class_id"])
            for (k, v) in x.items():
                if k[0] != lid:
                    continue
                class_slot_vars.setdefault((cid, k[1], k[2]), []).append(v)
                # О4: в день замены нагрузку в «педагог на слот» относит заместитель.
                etid = _eff_teacher(lid, k[1])
                if etid is not None:
                    teacher_slot_vars.setdefault((etid, k[1], k[2]), []).append(v)
        else:
            # деление — «тень» родителя: занятость педагога деления учитываем,
            # занятость класса НЕ считаем (класс уже занят родителем в том же слоте)
            for (k, v) in x.items():
                if k[0] == lid:
                    # О4: день замены у деления — тоже заместитель.
                    etid = _eff_teacher(lid, k[1])
                    if etid is not None:
                        teacher_slot_vars.setdefault((etid, k[1], k[2]), []).append(v)

    # --- класс: не больше 1 урока на физический слот (+ индикаторы неполной пары А-Ф3) ---
    for key, vlist in class_slot_vars.items():
        total = list(vlist) + list(class_slot_extra.get(key, []))
        if len(total) >= 2:
            model.add(sum(total) <= 1)
            n_cons += 1

    # --- педагог (резолвнутый): не больше 1 урока на слот ---
    for vlist in teacher_slot_vars.values():
        if len(vlist) >= 2:
            model.add(sum(vlist) <= 1)
            n_cons += 1

    # --- А-Ф3 (мягко, деление): дети одного parent могут стоять БЕЗ родителя в слоте ---
    # «Неполная пара» (полугруппа одна, без второй половины/родителя в том же слоте) получает
    # небольшой штраф вместо жёсткого запрета. Полная пара (ребёнок в том же слоте, что родитель)
    # — без штрафа и не занимает слот класса (класс уже занят родителем). Самостоятельная полугруппа
    # занимает слот класса (индикатор в class_slot_extra) и штрафуется.
    children_by_parent: Dict[int, List[int]] = {}
    for l in loads:
        par = _norm_int(l.get("parent_load_id"))
        if par is not None:
            children_by_parent.setdefault(par, []).append(int(l["id"]))
    for par, child_ids in children_by_parent.items():
        for cid_ in child_ids:
            for (d, s) in candidates.get(cid_, []):
                vc = x.get((cid_, d, s))
                if vc is None:
                    continue
                vp = x.get((par, d, s))  # родитель может не моделироваться в этом слоте (вне его области)
                ld_c = loads_by_id.get(cid_)
                cid_c = int(ld_c["class_id"]) if ld_c else None
                if vp is None:
                    standalone = vc  # родителя в слоте нет вовсе → ребёнок всегда «самостоятельный»
                else:
                    standalone = model.new_bool_var(f"nph_{cid_}_{d}_{s}")
                    model.add(standalone <= vc)
                    model.add(standalone <= 1 - vp)
                    model.add(standalone >= vc - vp)
                if cid_c is not None:
                    class_slot_extra.setdefault((cid_c, d, s), []).append(standalone)
                incomplete_pair_terms.append(standalone * INCOMPLETE_PAIR_WEIGHT)
                incomplete_pair_report.append((standalone, INCOMPLETE_PAIR_WEIGHT))

    # --- А-Ф3 (мягко, пары предметов): меньшая может стоять без большей в слоте ---
    # «Неполная пара» (меньший предмет пары без большего в том же слоте) — небольшой штраф вместо
    # жёсткой связки «меньшая только вместе с большей». Полная пара (обе нагрузки в одном слоте)
    # остаётся предметом жёсткого «не больше 1 урока на слот класса» — не трогаем (А-Ф3: жёсткие
    # конфликты не меняем); неполная пара заполняет слот и штрафуется.
    for p in subject_pairs:
        pid = int(p["id"] or 0)
        if pid in pair_skip:
            continue
        big = pair_big_of.get(pid)
        small = pair_small_of_tmp.get(pid)
        if big is None or small is None or big == small:
            continue
        for (d, s) in candidates.get(small, []):
            vs = x.get((small, d, s))
            if vs is None:
                continue
            vb = x.get((big, d, s))
            if vb is None:
                standalone = vs  # большой в слоте не моделируется → меньшая всегда «самостоятельная»
            else:
                standalone = model.new_bool_var(f"nps_{small}_{d}_{s}")
                model.add(standalone <= vs)
                model.add(standalone <= 1 - vb)
                model.add(standalone >= vs - vb)
            incomplete_pair_terms.append(standalone * INCOMPLETE_PAIR_WEIGHT)
            incomplete_pair_report.append((standalone, INCOMPLETE_PAIR_WEIGHT))

    # --- А4: связь y == x (ровно один кабинет у поставленного урока, ни одного у непоставленного) ---
    if y:
        for (lid, d, s), domain in slot_domain.items():
            xv = x.get((lid, d, s))
            if xv is None:
                continue
            ysum = sum(y[(lid, d, s, rid)] for rid in domain)
            model.add(ysum == xv)
            n_cons += 1

    # --- А4 жёстко: один кабинет — один урок в слот; кабинеты уже поставленных уроков заняты ---
    room_slot_y: Dict[Tuple[int, int, int], List[Any]] = {}
    for (lid, d, s, rid), v in y.items():
        room_slot_y.setdefault((rid, d, s), []).append(v)
    for (rid, d, s), vlist in room_slot_y.items():
        if (rid, d, s) in room_unavail_set:
            # О4: кабинет на ремонте/закрыт в слот — не получает ни одного урока от решателя
            model.add(sum(vlist) == 0)
        else:
            # Р-2 (вместимость кабинета — жёсткая верхняя граница): суммарное число уроков
            # (классов) в кабинете в слот, включая уже поставленные вручную уроки, не больше
            # capacity кабинета (>=1). Снимает старый жёсткий «<=1», из-за которого
            # вместимость >1 никогда не работала — пачка классов в один слот зала была
            # невозможна даже при capacity>1.
            cap = int(room_capacity.get(rid, 1) or 1)
            already = int(fixed_room_slot_count.get((rid, d, s), 0))
            model.add(sum(vlist) <= max(0, cap - already))
        n_cons += 1

    # --- А4 мягко: штраф за незакреплённый кабинет, если у педагога есть закрепление ---
    penalty_terms: List[Any] = []
    penalty_report: Dict[str, List[Tuple[Any, int]]] = {
        # «остаётся навсегда» разбор по видам: сколько каждого вида штрафа/бонуса сработало в решении
        "align_first": [], "class_windows": [], "teacher_windows": [], "thrice_a_day": [],
        "pair_no": [], "pair_must_bonus": [], "pair_must_lonely": [], "uniformity": [],
        "spread": [], "stub_day": [],
        "empty_days": [], "doubles_love": [], "rooms_unfixed": [],
        "incomplete_pair": [],  # А-Ф3: неполная пара (полугруппа/одиночный предмет вместо полного двойного)
    }
    # А-Ф3: сливаем накопленные (в блоках деления/пар предметов, до создания penalty_terms) мягкие штрафы
    penalty_terms.extend(incomplete_pair_terms)
    penalty_report["incomplete_pair"].extend(incomplete_pair_report)
    if y:
        for (lid, d, s, rid), v in y.items():
            ld = loads_by_id.get(lid)
            tid = _norm_int(ld.get("teacher_id")) if ld else None
            if tid is not None:
                t_rooms = teacher_rooms_by_teacher.get(tid, set())
                if t_rooms and rid not in t_rooms:
                    penalty_terms.append(v)
                    penalty_report["rooms_unfixed"].append((v, 1))

    if x:
        _bt = 0
        for l in loads:
            try:
                _bt += max(0, int(l.get("hours_basket") or 0))
            except Exception:
                pass

            # place_weight ВСЕГДА сильнее любого единичного мягкого штрафа, но с полом 50,
        # чтобы у маленьких корзин веса не схлопывались в 1 (иначе «окно»/«пустой день»/«любит»
        # не различались и не работали для единичных часов). _cap сохраняет ОТНОСИТЕЛЬНЫЕ размеры весов.
        _pw = max(_bt + 1, 50) if _bt > 0 else 50
        def _cap(w):
            if _pw <= 1:
                return 1
            return max(1, min(int(w), _pw - 1))
        align_w = _cap(ALIGN_FIRST_LESSON_WEIGHT)
        win_cls_w = _cap(WINDOW_CLASS_WEIGHT)
        win_teach_w = _cap(WINDOW_TEACHER_WEIGHT)
        thrice_w = _cap(THRICE_A_DAY_WEIGHT)
        pair_no_w = _cap(PAIR_NO_WEIGHT)
        pair_bonus_w = _cap(PAIR_MUST_BONUS)
        pair_lonely_w = _cap(PAIR_MUST_LONELY_WEIGHT)
        uniform_w = _cap(UNIFORMITY_WEIGHT)
        base_w = _cap(SPREAD_BASE_WEIGHT)     # А14v2 прогрессивный разброс — линейная часть (за единицу range сверх маржи)
        quad_w = _cap(SPREAD_QUAD_WEIGHT)    # А14v2 догоняющий вес за range сверх УДВОЕННОЙ маржи
        stub_w = _cap(STUB_DAY_WEIGHT)
        s2 = None  # стык смен shift2_start (для пары «одной смены»); окончательно считается в блоке окон педагога

        # --- доступные слоты класса по дням (смена класса, минус class_unavail) ---
        class_day_slots: Dict[Tuple[int, int], List[int]] = {}
        for c in classes:
            cid = int(c["id"])
            shift = class_shift.get(cid, 1)
            slots = _shift_slots(si, shift)
            for d in days:
                av = [s for s in slots if (cid, d, s) not in class_unavail]
                if av:
                    class_day_slots[(cid, d)] = av

        # --- индикатор «у класса стоит урок в (день, слот)» (0/1) ---
        cls_L: Dict[Tuple[int, int, int], Any] = {}
        for c in classes:
            cid = int(c["id"])
            shift = class_shift.get(cid, 1)
            slots = _shift_slots(si, shift)
            for d in days:
                for s in slots:
                    if (cid, d, s) in class_unavail:
                        continue
                    iv = model.new_bool_var(f"cl_{cid}_{d}_{s}")
                    occ = (cid, d, s) in class_occupied
                    vlist = class_slot_vars.get((cid, d, s), [])
                    if occ:
                        model.add(iv == 1)
                    elif vlist:
                        model.add(iv <= sum(vlist))
                        for v in vlist:
                            model.add(iv >= v)
                    else:
                        model.add(iv == 0)
                    cls_L[(cid, d, s)] = iv

        # --- КЛ1: жёсткий лимит «максимум уроков в день» у класса, по сменам отдельно ---
        # Потолок: per-class max_lessons_1/2 (массово по параллели / карточка), иначе школьные
        # max_lessons_1/2 (границы сетки, как раньше). Считаем по физическим слотам смены
        # (1-я смена — слоты < стыка shift2_start, 2-я — >= стыка); недоступные слоты в cls_L нет.
        _s1_slots = _shift_slots(si, 1)
        _s2_slots = _shift_slots(si, 2)
        _school_m1 = int(si.get("max_lessons_1") or 8)
        _school_m2 = int(si.get("max_lessons_2") or 0)
        _cls_caps = {}
        for _c in classes:
            _cid = int(_c["id"])
            _sh = class_shift.get(_cid, 1)
            _ml1 = _norm_int(_c.get("max_lessons_1"))
            _ml2 = _norm_int(_c.get("max_lessons_2"))
            _legacy = _norm_int(_c.get("max_lessons_per_day"))
            if _ml1 in (None, 0) and _legacy not in (None, 0) and _sh != 2:
                _ml1 = _legacy
            if _ml2 in (None, 0) and _legacy not in (None, 0) and _sh == 2:
                _ml2 = _legacy
            _cap1 = _ml1 if _ml1 not in (None, 0) else _school_m1
            _cap2 = _ml2 if _ml2 not in (None, 0) else (_school_m2 or 0)
            _cls_caps[_cid] = (_cap1, _cap2)
        for _cid, (_cap1, _cap2) in _cls_caps.items():
            for d in days:
                _s1v = [cls_L[(_cid, d, s)] for s in _s1_slots if (_cid, d, s) in cls_L]
                if _s1v and _cap1 and _cap1 > 0:
                    model.add(sum(_s1v) <= int(_cap1))
                    n_cons += 1
                _s2v = [cls_L[(_cid, d, s)] for s in _s2_slots if (_cid, d, s) in cls_L]
                if _s2v and _cap2 and _cap2 > 0:
                    model.add(sum(_s2v) <= int(_cap2))
                    n_cons += 1

        # --- А5.1 выравнивание по первому уроку (мягкое; недоступности не штрафуются) ---
        # День совсем без уроков НЕ штрафуется выравниванием (это берёт на себя штраф «пустой день» А9.1),
        # иначе ведущие пустые слоты полностью пустого дня перевешивали «окно».
        if A5_ALIGN:
            for (cid, d), avs in class_day_slots.items():
                avs = sorted(avs)
                inds = [cls_L[(cid, d, s)] for s in avs]
                m = len(inds)
                if m == 0:
                    continue
                day_sum = sum(inds)
                nz = model.new_bool_var(f"dn_{cid}_{d}")
                for iv in inds:
                    model.add(nz >= iv)          # урок есть → nz=1
                model.add(nz <= day_sum)         # уроков нет → nz=0
                pno: List[Any] = []
                for i in range(m):
                    iv = inds[i]
                    p = model.new_bool_var(f"ap_{cid}_{d}_{avs[i]}")
                    if i == 0:
                        model.add(p <= 1 - iv)
                        model.add(p >= (1 - iv) - (1 - nz))   # пустой день → p=0
                    else:
                        model.add(p <= pno[i - 1])
                        model.add(p <= 1 - iv)
                        model.add(p >= pno[i - 1] + (1 - iv) - 1)
                    pno.append(p)
                    if not ALIGN_FIRST_LESSON_HARD:
                        penalty_terms.append(p * align_w)  # пустой слот перед первым уроком дня
                        penalty_report["align_first"].append((p, align_w))
                    elif i > 0:
                        model.add(inds[i] <= inds[0])  # жёсткий якорь «буквально с первого доступного»
        # --- А14v2 выравнивание вверх: штраф за каждый пустой ДОСТУПНЫЙ слот ПЕРЕД первым уроком дня,
        # с учётом смены (для 2-й смены день начинается со слота shift2_start; недоступные слоты не штрафуются).
        # Мягкий: ниже окна (20), чтобы «в окно» побеждало «в пустой ведущий слот»; «бог битвы» не трогаем. ---
        if A14_ALIGN_UP:
            aup_w = _cap(ALIGN_UP_WEIGHT)
            for c in classes:
                cid = int(c["id"])
                shift_c = class_shift.get(cid, 1)
                _fs = _shift_slots(si, shift_c)
                first_slot_c = _fs[0] if _fs else 1
                for d in days:
                    avs = sorted(class_day_slots.get((cid, d), []))
                    inds = [cls_L[(cid, d, s)] for s in avs]
                    if not inds:
                        continue
                    nz = model.new_bool_var(f"au_nz_{cid}_{d}")
                    for iv in inds:
                        model.add(nz >= iv)
                    model.add(nz <= sum(inds))
                    pprev = None
                    for i, iv in enumerate(inds):
                        p = model.new_bool_var(f"au_p_{cid}_{d}_{avs[i]}")
                        if i == 0:
                            model.add(p <= 1 - iv)
                            model.add(p >= (1 - iv) - (1 - nz))  # пустой день → p=0
                        else:
                            model.add(p <= pprev)
                            model.add(p <= 1 - iv)
                            model.add(p >= pprev + (1 - iv) - 1)
                        pprev = p
                        if avs[i] < first_slot_c:
                            continue  # слот вне смены дня — не «ведущий» слот
                        penalty_terms.append(p * aup_w)
                        penalty_report.setdefault("align_up", []).append((p, aup_w))
        # --- А5.2 окна у класса (пустой доступный слот строго между первым и последним уроком дня) ---
        if A5_WINDOWS:
            for (cid, d), avs in class_day_slots.items():
                avs = sorted(avs)
                inds = [cls_L[(cid, d, s)] for s in avs]
                m = len(inds)
                if m < 3:
                    continue
                w_pno: List[Any] = []
                for i in range(m):
                    iv = inds[i]
                    p = model.new_bool_var(f"wp_{cid}_{d}_{avs[i]}")
                    if i == 0:
                        model.add(p == 1 - iv)
                    else:
                        model.add(p <= w_pno[i - 1])
                        model.add(p <= 1 - iv)
                        model.add(p >= w_pno[i - 1] + (1 - iv) - 1)
                    w_pno.append(p)
                w_sno = [None] * m
                for i in range(m - 1, -1, -1):
                    iv = inds[i]
                    q = model.new_bool_var(f"ws_{cid}_{d}_{avs[i]}")
                    if i == m - 1:
                        model.add(q == 1 - iv)
                    else:
                        model.add(q <= w_sno[i + 1])
                        model.add(q <= 1 - iv)
                        model.add(q >= w_sno[i + 1] + (1 - iv) - 1)
                    w_sno[i] = q
                for i in range(1, m - 1):
                    iv = inds[i]
                    hb = 1 - w_pno[i - 1]
                    ha = 1 - w_sno[i + 1]
                    w = model.new_bool_var(f"winc_{cid}_{d}_{avs[i]}")
                    model.add(w <= 1 - iv)
                    model.add(w <= hb)
                    model.add(w <= ha)
                    model.add(w >= (1 - iv) + hb + ha - 2)
                    penalty_terms.append(w * win_cls_w)
                    penalty_report["class_windows"].append((w, win_cls_w))
        # --- А5.3 окна у педагога (только окна, без выравнивания; закрытые teacher_off не в списке) ---
        if A5_WINDOWS:
            teacher_ids = sorted({tt for (tt, _, _) in teacher_slot_vars} | {tt for (tt, _, _) in teacher_occupied})
            tch_day_slots: Dict[Tuple[int, int], List[int]] = {}
            s2_raw = si.get("shift2_start")
            s2 = int(s2_raw) if s2_raw not in (None, "", "None", "null") else None
            for t in teacher_ids:
                for d in days:
                    slots = set()
                    for (tt, dd, ss) in teacher_slot_vars:
                        if tt == t and dd == d:
                            slots.add(ss)
                    for (tt, dd, ss) in teacher_occupied:
                        if tt == t and dd == d:
                            slots.add(ss)
                    slots = {sg for sg in slots if (t, d, sg) not in teacher_off}
                    if slots:
                        tch_day_slots[(t, d)] = sorted(slots)
            for t in teacher_ids:
                for d in days:
                    avs = tch_day_slots.get((t, d), [])
                    m = len(avs)
                    if m < 3:
                        continue
                    inds: List[Any] = []
                    for s in avs:
                        iv = model.new_bool_var(f"tl_{t}_{d}_{s}")
                        occ = (t, d, s) in teacher_occupied
                        vlist = teacher_slot_vars.get((t, d, s), [])
                        if occ:
                            model.add(iv == 1)
                        elif vlist:
                            model.add(iv <= sum(vlist))
                            for vv in vlist:
                                model.add(iv >= vv)
                        else:
                            model.add(iv == 0)
                        inds.append(iv)
                    t_pno: List[Any] = []
                    for i in range(m):
                        iv = inds[i]
                        p = model.new_bool_var(f"tp_{t}_{d}_{avs[i]}")
                        if i == 0:
                            model.add(p == 1 - iv)
                        else:
                            model.add(p <= t_pno[i - 1])
                            model.add(p <= 1 - iv)
                            model.add(p >= t_pno[i - 1] + (1 - iv) - 1)
                        t_pno.append(p)
                    t_sno = [None] * m
                    for i in range(m - 1, -1, -1):
                        iv = inds[i]
                        q = model.new_bool_var(f"ts_{t}_{d}_{avs[i]}")
                        if i == m - 1:
                            model.add(q == 1 - iv)
                        else:
                            model.add(q <= t_sno[i + 1])
                            model.add(q <= 1 - iv)
                            model.add(q >= t_sno[i + 1] + (1 - iv) - 1)
                        t_sno[i] = q
                    for i in range(1, m - 1):
                        iv = inds[i]
                        hb = 1 - t_pno[i - 1]
                        ha = 1 - t_sno[i + 1]
                        w = model.new_bool_var(f"wt_{t}_{d}_{avs[i]}")
                        model.add(w <= 1 - iv)
                        model.add(w <= hb)
                        model.add(w <= ha)
                        model.add(w >= (1 - iv) + hb + ha - 2)
                        penalty_terms.append(w * win_teach_w)
                        penalty_report["teacher_windows"].append((w, win_teach_w))
        # --- А5.4 «трижды в день»: 3-й и далее РАЗНЫЙ слот предмета классу в день ---
        if A5_THRICE:
            placed_ss: Dict[Tuple[int, int, int, int], bool] = {}
            for ls in lessons:
                ld = loads_by_id.get(ls.get("load_id")) if ls.get("load_id") is not None else None
                if ld is None:
                    continue
                cid = ls.get("class_id") if ls.get("class_id") is not None else ld.get("class_id")
                if cid is None:
                    continue
                key = (int(cid), int(ld["subject_id"]), int(ls["day"]), int(ls["slot"]))
                placed_ss[key] = True
            x_by_css: Dict[Tuple[int, int, int, int], List[Any]] = {}
            for (lid, d, s), v in x.items():
                ld = loads_by_id.get(lid)
                if ld is None:
                    continue
                key = (int(ld["class_id"]), int(ld["subject_id"]), int(d), int(s))
                x_by_css.setdefault(key, []).append(v)
            thrice_day: Dict[Tuple[int, int, int], List[Any]] = {}
            for key in set(list(placed_ss.keys()) + list(x_by_css.keys())):
                cid, sid, d, s = key
                pv = model.new_bool_var(f"tpv_{cid}_{sid}_{d}_{s}")
                if placed_ss.get(key):
                    model.add(pv == 1)
                else:
                    xvlist = x_by_css.get(key, [])
                    if xvlist:
                        model.add(pv <= sum(xvlist))
                        for vv in xvlist:
                            model.add(pv >= vv)
                    else:
                        model.add(pv == 0)
                thrice_day.setdefault((cid, sid, d), []).append(pv)
            for (cid, sid, d), pvlist in thrice_day.items():
                if len(pvlist) < 3:
                    continue
                dcount = sum(pvlist)
                tv = model.new_int_var(0, 16, f"thv_{cid}_{sid}_{d}")
                model.add(tv >= dcount - 2)
                penalty_terms.append(tv * thrice_w)
                penalty_report["thrice_a_day"].append((tv, thrice_w))
        # --- А5.5 pair_mode=1 «нельзя»: штраф за два урока нагрузки в один день ---
        if A5_PAIR_NO:
            for l in loads:
                lid = int(l["id"])
                if int(l.get("pair_mode") or 0) != 1:
                    continue
                if int(l.get("hours_basket") or 0) <= 0:
                    continue
                for d in days:
                    day_vars = [v for (k, v) in x.items() if k[0] == lid and k[1] == d]
                    if not day_vars:
                        continue
                    placed_today = placed_by_load_day.get(lid, {}).get(d, 0)
                    dc = placed_today + sum(day_vars)
                    pn = model.new_int_var(0, 2, f"pn_{lid}_{d}")
                    model.add(pn >= dc - 1)
                    penalty_terms.append(pn * pair_no_w)
                    penalty_report["pair_no"].append((pn, pair_no_w))
        # --- А5.6 pair_mode=2 «обязательно»: бонус за настоящую пару (соседние слоты одной смены), штраф за одиночку ---
        if A5_PAIR_MUST:
            placed_load_slots: Dict[int, Dict[int, set]] = {}
            for ls in lessons:
                lid = ls.get("load_id")
                if lid is None:
                    continue
                dmap = placed_load_slots.setdefault(int(lid), {})
                dmap.setdefault(int(ls["day"]), set()).add(int(ls["slot"]))
            for l in loads:
                lid = int(l["id"])
                if int(l.get("pair_mode") or 0) != 2:
                    continue
                if int(l.get("hours_basket") or 0) <= 0:
                    continue
                for d in days:
                    slot_ind: Dict[int, Any] = {}
                    for s in placed_load_slots.get(lid, {}).get(d, set()):
                        slot_ind[s] = 1
                    for (k, v) in x.items():
                        if k[0] == lid and k[1] == d:
                            slot_ind.setdefault(k[2], v)
                    slots_sorted = sorted(slot_ind)
                    if len(slots_sorted) < 2:
                        continue
                    day_vars = [v for (k, v) in x.items() if k[0] == lid and k[1] == d]
                    placed_today = placed_by_load_day.get(lid, {}).get(d, 0)
                    dc_expr = placed_today + sum(day_vars)
                    ge2 = model.new_bool_var(f"ge2_{lid}_{d}")
                    model.add(ge2 >= dc_expr - 1)
                    pa_vars: List[Any] = []
                    for a, b in zip(slots_sorted, slots_sorted[1:]):
                        if b - a != 1:
                            continue
                        if s2 is not None and sorted((a, b)) == [s2 - 1, s2]:
                            continue  # стык смен — не «одна смена»
                        pa = model.new_bool_var(f"pa_{lid}_{d}_{a}")
                        A = slot_ind[a]
                        B = slot_ind[b]
                        model.add(pa <= A)
                        model.add(pa <= B)
                        model.add(pa >= A + B - 1)
                        pa_vars.append(pa)
                    hp = model.new_bool_var(f"hp_{lid}_{d}")
                    if pa_vars:
                        model.add(hp <= sum(pa_vars))
                        for pa in pa_vars:
                            model.add(hp >= pa)
                        penalty_terms.append(-hp * pair_bonus_w)  # бонус: минус штраф = плюс в целевой
                        penalty_report["pair_must_bonus"].append((hp, pair_bonus_w))
                    else:
                        model.add(hp == 0)
                    lone = model.new_bool_var(f"lone_{lid}_{d}")
                    model.add(lone <= ge2)
                    model.add(lone <= 1 - hp)
                    model.add(lone >= ge2 + (1 - hp) - 1)
                    penalty_terms.append(lone * pair_lonely_w)
                    penalty_report["pair_must_lonely"].append((lone, pair_lonely_w))

        # --- А14v2 разброс (прогрессивный, range-based): range = max(уроков в день) − min(уроков в день) класса.
        # Штраф за КАЖДУЮ единицу range сверх SPREAD_MARGIN (SPREAD_BASE_WEIGHT, линейно) + догоняющий вес
        # за range сверх УДВОЕННОЙ маржи (SPREAD_QUAD_WEIGHT, кусочно-выпукло — «квадратичный эффект» с ограниченной
        # крутизной: маргинальный штраф за один доп. час в перегруженный день = base+quad < place_weight, «бог битвы»/А12 не тронуты).
        # Совпадает с метрикой замера (max−min по дням), не зависит от среднего. ---
        if A14_SPREAD and n_days > 1:
            _spr_max = 16  # потолок range (уроков в день у класса не больше слотов смены)
            for c in classes:
                cid = int(c["id"])
                dc_exprs: List[Any] = []
                for d in days:
                    avs = class_day_slots.get((cid, d), [])
                    if not avs:
                        continue
                    dc_exprs.append(sum(cls_L[(cid, d, s)] for s in avs))
                if len(dc_exprs) < 2:
                    continue
                max_dc = model.new_int_var(0, _spr_max, f"sprmax_{cid}")
                min_dc = model.new_int_var(0, _spr_max, f"sprmin_{cid}")
                model.add_max_equality(max_dc, *dc_exprs)
                model.add_min_equality(min_dc, *dc_exprs)
                range_c = model.new_int_var(0, _spr_max, f"sprrng_{cid}")
                model.add(range_c == max_dc - min_dc)
                # линейная часть: max(0, range − маржа) × base
                ex1 = model.new_int_var(0, _spr_max, f"sprex1_{cid}")
                model.add_max_equality(ex1, range_c - SPREAD_MARGIN, 0)
                penalty_terms.append(ex1 * base_w)
                penalty_report["spread"].append((ex1, base_w))
                # догоняющий за УДВОЕННУЮ маржу: max(0, range − 2*маржа) × quad (выпуклый отрыв за большим разбросом)
                ex2 = model.new_int_var(0, _spr_max, f"sprex2_{cid}")
                model.add_max_equality(ex2, range_c - 2 * SPREAD_MARGIN, 0)
                penalty_terms.append(ex2 * quad_w)
                penalty_report["spread"].append((ex2, quad_w))
        # --- А14 «обрывок дня»: 1–2 урока в Пн–Чт у класса с достаточной корзиной (штраф меньше пустого дня) ---
        if A14_STUB_DAY and n_days > 1:
            class_basket: Dict[int, int] = {}
            for l in loads:
                try:
                    class_basket[int(l["class_id"])] = class_basket.get(int(l["class_id"]), 0) + max(0, int(l.get("hours_basket") or 0))
                except Exception:
                    pass
            for c in classes:
                cid = int(c["id"])
                day_counts: List[Tuple[int, Any]] = []
                for d in days:
                    avs = class_day_slots.get((cid, d), [])
                    if not avs:
                        continue
                    dc = sum(cls_L[(cid, d, s)] for s in avs)
                    day_counts.append((d, dc))
                if not day_counts:
                    continue
                total_basket = class_basket.get(cid, 0)
                if total_basket <= 2 * len(day_counts):
                    continue  # малая корзина: 1–2 урока в день — норма, не «обрывок»
                for d, dc in day_counts:
                    if d not in (1, 2, 3, 4):
                        continue  # «обрывок» штрафуем только в Пн–Чт (пятницу не трогаем)
                    ge1 = model.new_bool_var(f"stub_ge1_{cid}_{d}")
                    n_ge1 = model.new_bool_var(f"stub_nge1_{cid}_{d}")
                    model.add(n_ge1 + ge1 == 1)
                    model.add(dc >= 1).only_enforce_if(ge1)
                    model.add(dc <= 0).only_enforce_if(n_ge1)
                    le2 = model.new_bool_var(f"stub_le2_{cid}_{d}")
                    n_le2 = model.new_bool_var(f"stub_nle2_{cid}_{d}")
                    model.add(n_le2 + le2 == 1)
                    model.add(dc <= 2).only_enforce_if(le2)
                    model.add(dc >= 3).only_enforce_if(n_le2)
                    stub = model.new_bool_var(f"stub_{cid}_{d}")
                    model.add(stub >= ge1 + le2 - 1)
                    model.add(stub <= ge1)
                    model.add(stub <= le2)
                    penalty_terms.append(stub * stub_w)
                    penalty_report["stub_day"].append((stub, stub_w))
    # --- А9.1 пустой день класса: день без уроков при ненулевом плане — БОЛЬШОЙ штраф ---
        if A5_EMPTY_DAY:
            empty_day_w = _cap(EMPTY_DAY_WEIGHT)
            class_plan_hours: Dict[int, int] = {}
            for l in loads:
                try:
                    class_plan_hours[int(l["class_id"])] = class_plan_hours.get(int(l["class_id"]), 0) + max(0, int(l.get("hours_total") or 0))
                except Exception:
                    pass
            for c in classes:
                cid = int(c["id"])
                if class_plan_hours.get(cid, 0) <= 0:
                    continue
                for d in days:
                    avs = class_day_slots.get((cid, d), [])
                    if not avs:
                        continue
                    day_sum = sum(cls_L[(cid, d, s)] for s in avs)
                    ed = model.new_bool_var(f"ed_{cid}_{d}")
                    model.add(ed >= 1 - day_sum)  # пустой доступный день → ed=1
                    penalty_terms.append(ed * empty_day_w)
                    penalty_report["empty_days"].append((ed, empty_day_w))
        # --- А9.2 «нельзя» (double_mode=1): решатель никогда не ставит два урока нагрузки подряд (жёстко; руками можно) ---
        if A9_DOUBLE:
            for l in loads:
                lid = int(l["id"])
                dm = int(l.get("double_mode") or 0)
                if dm != DOUBLE_MODE_NEVER:
                    continue
                if int(l.get("hours_basket") or 0) <= 0:
                    continue
                placed_today_slots = load_placed_slots.get(lid, {})
                day_cand: Dict[int, List[Tuple[int, Any]]] = {}
                for (k, v) in x.items():
                    if k[0] != lid:
                        continue
                    day_cand.setdefault(k[1], []).append((k[2], v))
                for d, slv in day_cand.items():
                    placed_set = placed_today_slots.get(d, set())
                    for (s, v) in slv:
                        for ps in placed_set:
                            if _same_shift_adjacent(min(s, ps), max(s, ps), _s2):
                                model.add(v == 0)  # вплотную к уже поставленному — нельзя
                                n_cons += 1
                    for i in range(len(slv)):
                        for j in range(i + 1, len(slv)):
                            a, av = slv[i]; b, bv = slv[j]
                            if a > b:
                                a, b = b, a; av, bv = bv, av
                            if _same_shift_adjacent(a, b, _s2):
                                model.add(av + bv <= 1)  # два новых урока не соседствуют
                                n_cons += 1
        # --- А9.3 «любит» (double_mode=2): бонус за два соседних слота одной смены ---
        if A9_DOUBLE:
            double_love_w = _cap(DOUBLE_LOVE_WEIGHT)
            for l in loads:
                lid = int(l["id"])
                dm = int(l.get("double_mode") or 0)
                if dm != DOUBLE_MODE_LOVE:
                    continue
                if int(l.get("hours_basket") or 0) <= 0:
                    continue
                for d in days:
                    slot_ind: Dict[int, Any] = {}
                    for s in load_placed_slots.get(lid, {}).get(d, set()):
                        bv = model.new_bool_var(f"plv_{lid}_{d}_{s}")
                        model.add(bv == 1)
                        slot_ind[s] = bv
                    for (k, v) in x.items():
                        if k[0] == lid and k[1] == d:
                            slot_ind.setdefault(k[2], v)
                    slots_sorted = sorted(slot_ind)
                    if len(slots_sorted) < 2:
                        continue
                    pa_vars: List[Any] = []
                    for a, b in zip(slots_sorted, slots_sorted[1:]):
                        if not _same_shift_adjacent(a, b, _s2):
                            continue
                        A = slot_ind[a]; B = slot_ind[b]
                        pa = model.new_bool_var(f"pd_{lid}_{d}_{a}")
                        model.add(pa <= A); model.add(pa <= B); model.add(pa >= A + B - 1)
                        pa_vars.append(pa)
                    if pa_vars:
                        hp = model.new_bool_var(f"ph_{lid}_{d}")
                        model.add(hp <= sum(pa_vars))
                        for pa in pa_vars:
                            model.add(hp >= pa)
                        penalty_terms.append(-hp * double_love_w)  # бонус: минус штраф = плюс в целевой
                        penalty_report["doubles_love"].append((hp, double_love_w))
    # --- целевая функция: максимизировать сумму размещённых часов; при равенстве — минимум штрафов за кабинеты ---
    basket_total = 0
    for l in loads:
        try:
            basket_total += max(0, int(l.get("hours_basket") or 0))
        except Exception:
            pass
    # place_weight ВСЕГДА сильнее любого единичного мягкого штрафа (пол 50 — чтобы малые корзины
    # не схлопывали веса в 1 и «окно»/«пустой день»/«любит» различались и работали для единичных часов).
    # А12: плюс доминирующий штраф неразмещения — поставить час всегда строго лучше, чем не
    # поставить (PLACE_DOMINANCE > максимальный мягкий проигрыш от постановки часа в любой слот).
    place_weight = max(basket_total + 1, PLACE_DOMINANCE) if basket_total > 0 else PLACE_DOMINANCE
    if x:
        if penalty_terms:
            model.maximize(sum(x.values()) * place_weight - sum(penalty_terms))
        else:
            model.maximize(sum(x.values()))
    else:
        model.maximize(0)

    build_sec = time.perf_counter() - t0
    return {
        "model": model,
        "variables": x,
        "room_vars": room_vars,
        "room_ids": room_ids,
        "with_rooms": bool(y),
        "room_scope": room_scope,
        "n_vars": n_vars,
        "n_constraints": n_cons,
        "build_sec": build_sec,
        "snapshot": snapshot,
        "penalty_report": penalty_report,
        "n_penalty_terms": len(penalty_terms),
        "place_weight": place_weight,
    }


def _print_penalty_breakdown(model_bundle: Dict[str, Any], solver: Any) -> Dict[str, Tuple[int, float]]:
    """А9v2: «остаётся навсегда» — после каждого решения печатать ObjectiveValue и разбор
    по видам: сколько каждого вида штрафа/бонуса сработало в найденном решении.
    Возвращает dict вид -> (сколько сработало, суммарный вклад) для сверки в тестах."""
    pr = model_bundle.get("penalty_report") or {}
    pw = model_bundle.get("place_weight")
    npt = model_bundle.get("n_penalty_terms")
    try:
        obj_val = solver.objective_value
    except Exception:
        try:
            obj_val = solver.ObjectiveValue()
        except Exception:
            obj_val = None
    print(f"[solver] objective_value={obj_val} place_weight={pw} n_penalty_terms={npt}")
    total = 0.0
    breakdown: Dict[str, Tuple[int, float]] = {}
    order = ("class_windows", "empty_days", "teacher_windows", "doubles_love",
             "align_first", "align_up", "thrice_a_day", "pair_no", "pair_must_bonus", "pair_must_lonely",
             "spread", "stub_day", "uniformity", "rooms_unfixed", "incomplete_pair")
    for key in order:
        items = pr.get(key) or []
        cnt = 0
        contrib = 0.0
        for v, w in items:
            try:
                if bool(solver.value(v)):
                    cnt += 1
                    contrib += w
            except Exception:
                pass
        total += contrib
        breakdown[key] = (cnt, contrib)
        print(f"[solver]   штраф {key}: {cnt} (вклад {contrib:.0f})")
    print(f"[solver]   сумма учтённых штрафов/бонусов: {total:.0f}")
    return breakdown


def solve_model(model_bundle: Dict[str, Any], max_time_in_seconds: int = 15,
                improve_window_sec: float = None, relative_gap_limit: float = None,
                mode_label: str = None) -> Dict[str, Any]:
    """А3: решить собранную CP-SAT модель, зафиксировать статус и число размещённых часов.

    model_bundle — результат build_model() (model, variables x[(load_id,day,slot)], snapshot).
    Решает с лимитом max_time_in_seconds, печатает в консоль статус/время/размещено/осталось.
    А15: improve_window_sec (окно «без улучшения», А11 п.3) и relative_gap_limit (А11 п.2)
    переопределяют константы А11 — это параметры остановки режима решателя (НЕ модель);
    режим «Качество» оставляет их как в А11 (None → значения констант).
    Возвращает status (OPTIMAL/FEASIBLE/INFEASIBLE/UNKNOWN), placed_hours, remaining_hours,
    placements [{load_id,day,slot,room_id}] (куда встали часы), unplaced [{class_name,subject_name,hours}],
    solve_sec, message (человеческий отчёт для UI). БД не трогает — применение делает вызывающий.
    """
    _require_cp_model()

    t0 = time.perf_counter()
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(max_time_in_seconds)
    solver.parameters.num_search_workers = _cp_sat_num_workers()  # А11 (п.4): потоки = числу ядер машины (не 1)
    solver.parameters.log_search_progress = True  # А9v2/А11 (п.1): постоянный лог решателя в консоль
    _res_gap = A11_RELATIVE_GAP_LIMIT if relative_gap_limit is None else float(relative_gap_limit)
    solver.parameters.relative_gap_limit = float(_res_gap)  # А11 (п.2)/А15: стоп при зазоре; качество — 0.02
    _res_win = A11_IMPROVE_WINDOW_SEC if improve_window_sec is None else float(improve_window_sec)
    model = model_bundle["model"]
    x: Dict[Tuple[int, int, int], Any] = model_bundle.get("variables", {})
    room_vars: Dict[Tuple[int, int, int, int], Any] = model_bundle.get("room_vars") or {}
    room_ids: List[int] = model_bundle.get("room_ids") or []
    snapshot: Dict[str, Any] = model_bundle.get("snapshot", {}) or {}
    loads: List[Dict[str, Any]] = snapshot.get("loads") or []

    basket_by_load: Dict[int, int] = {}
    for l in loads:
        try:
            basket_by_load[int(l["id"])] = max(0, int(l.get("hours_basket") or 0))
        except Exception:
            pass
    basket_total = sum(basket_by_load.values())

    _a11_wd = _a11_watchdog_start(solver, _res_win)
    _apply_solution_hint(model, x, room_vars, room_ids)  # А11 (п.5): подводка от прошлой лучшей сетки, старт не с нуля
    _model_cb = _A11ProgressCb(x, room_vars, room_ids, snapshot, write_progress=False, label="модель", num_workers=_cp_sat_num_workers(), watchdog=_a11_wd, improve_window_sec=_res_win)
    try:
        status = solver.solve(model, _model_cb)
    finally:
        _a11_watchdog_stop(_a11_wd)
    penalty_breakdown = _print_penalty_breakdown(model_bundle, solver)
    solve_sec = time.perf_counter() - t0
    raw_name = solver.status_name(status)
    STATUS_CANON = {"OPTIMAL": "OPTIMAL", "FEASIBLE": "FEASIBLE", "INFEASIBLE": "INFEASIBLE", "UNKNOWN": "UNKNOWN", "MODEL_INVALID": "UNKNOWN"}
    status_name = STATUS_CANON.get(raw_name, "UNKNOWN")

    placements: List[Dict[str, int]] = []
    placed_by_load: Dict[int, int] = {}
    for (lid, d, s), var in x.items():
        try:
            val = bool(solver.value(var))
        except Exception:
            val = False
        if val:
            room_id = None
            if room_vars and room_ids:
                for rid in room_ids:
                    rv = room_vars.get((lid, d, s, rid))
                    if rv is None:
                        continue
                    try:
                        if bool(solver.value(rv)):
                            room_id = rid
                            break
                    except Exception:
                        pass
            placements.append({"load_id": int(lid), "day": int(d), "slot": int(s), "room_id": room_id})
            placed_by_load[int(lid)] = placed_by_load.get(int(lid), 0) + 1

    placed_hours = len(placements)
    _record_placements_for_hint(placements)  # А11 (п.5): сетка для подводки следующего запуска
    # А7: UNKNOWN — допустимого решения за лимит времени нет. «Мусорную частичность»
    # таймаута в сетку не выпускаем: placements опустошаем, placed_hours=0, ok=False.
    if status_name == "UNKNOWN":
        placements = []
        placed_hours = 0

    class_names: Dict[int, str] = {}
    for c in (snapshot.get("classes") or []):
        try:
            class_names[int(c["id"])] = str(c.get("name") or "")
        except Exception:
            pass

    remaining_total = 0
    unplaced: List[Dict[str, Any]] = []
    for l in loads:
        lid = int(l["id"])
        b = basket_by_load.get(lid, 0)
        pl = placed_by_load.get(lid, 0)
        rem = max(0, b - pl)
        remaining_total += rem
        if rem > 0:
            unplaced.append({
                "load_id": lid, "class_id": int(l.get("class_id") or 0),
                "class_name": class_names.get(int(l.get("class_id") or 0), ""),
                "subject_name": str(l.get("subject_name") or ""), "hours": rem,
            })

    print(f"[solver] статус={status_name} время={solve_sec:.2f}c размещено={placed_hours} осталось={remaining_total}")

    # А9v3 (п.1a): постоянный диагностический лог — сколько «любит»-нагрузок решатель
    # РЕАЛЬНО видит в payload (double_mode=2 или pair_mode=2) и у скольких корзина>=2.
    _love_all = sum(1 for l in loads if _load_is_love(l))
    _love_basket = sum(1 for l in loads if _load_is_love(l) and max(0, int(l.get("hours_basket") or 0)) >= 2)
    print(f"[solver] двойки: нагрузок «любит» в payload={_love_all} (корзина>=2: {_love_basket})")

    # А7: человекочитаемый отчёт. UNKNOWN — «не успел, ничего не тронул» (пустой список
    # placements, ok=False — сетка не меняется). INFEASIBLE/0 часов — доказанная
    # несовместимость + список нагрузок с причиной. FEASIBLE с остатком — «время
    # вышло, расставлено частично». Причины считаем из паспорта (read-only), без БД.
    _CAUSE_TOKENS = [
        ("лимит уроков предмета в день", "лимит в день"),
        ("не хватило слотов под правила", "лимит в день"),
        ("класс занят уже поставленными уроками", "лимит в день"),
        ("свободных слотов меньше, чем часов в корзине", "лимит в день"),
        ("нет свободных слотов смены", "нет соседних слотов"),
        ("слоты закрыты недоступностью", "окно"),
        ("всё занято недоступностями", "окно"),
        ("слоты закрыты недоступностями класса/педагога", "окно"),
        ("конфликт педагога", "конфликт педагога"),
    ]

    def _token_for(load, cause):
        if load.get("parent_load_id"):
            return "деление"
        low = cause.lower()
        for pattern, token in _CAUSE_TOKENS:
            if pattern in low:
                return token
        return cause

    cause_groups: Dict[Tuple[str, int, str], Dict[str, Any]] = {}
    _solve_causes_audit = _audit_placeable(snapshot, placements or [])
    # У11: у каждой невставшей нагрузки — конкретный совет (что мешает + что сделать) из аудита А12.
    try:
        for u in unplaced:
            u.setdefault("advice", _rough_cause_for_load(snapshot, int(u.get("load_id") or 0), audit=_solve_causes_audit))
    except Exception:
        pass
    for u in unplaced:
        cls = u["class_name"] or f"класс {u['class_id']}"
        subj = u["subject_name"] or "урок"
        load = next((l for l in loads if int(l.get("id") or 0) == int(u["load_id"])), None) or {}
        sid = int(load.get("subject_id") or 0)
        cls = u["class_name"] or f"класс {u['class_id']}"
        subj = u["subject_name"] or "урок"
        detail = _rough_cause_for_load(snapshot, u["load_id"], audit=_solve_causes_audit)
        token = _token_for(load, detail)
        key = (cls, sid, token)
        g = cause_groups.get(key)
        if g is None:
            cause_groups[key] = {"cls": cls, "subj": subj, "hours": int(u["hours"]), "count": 1,
                                 "token": token, "details": [detail]}
        else:
            g["hours"] += int(u["hours"])
            g["count"] += 1
            g["details"].append(detail)
    causes_lines = []
    for g in cause_groups.values():
        shown = "; ".join(dict.fromkeys(g["details"])) if g.get("details") else g["token"]
        causes_lines.append(f"  • {g['cls']} {g['subj']} ({g['hours']} ч) ×{g['count']}: {shown}")
    causes_text = "\n".join(causes_lines) if cause_groups else ""

    # А13 (ДОПОЛНЕНИЕ, не замена): причины «почему не встал час» из unsat core решателя —
    # probe-докид принудительно «докидывает» остаток корзины как жёсткие требования через
    # assumption-литералы; при INFEASIBLE снимаем core и мапим в нагрузки. Литералы вне
    # списка (presolve #5141) пропускаем; core пуст -> [] (ниже остаётся ручная А9v3/А12).
    core_reasons: List[Dict[str, Any]] = []
    if remaining_total > 0:
        try:
            core_reasons = _unsat_core_reasons(snapshot, placements or [], basket_by_load, A13_CORE_PROBE_SEC)
        except Exception:
            core_reasons = []
    if core_reasons:
        for c in core_reasons:
            cls = c.get("class_name") or "класс"
            subj = c.get("subject_name") or "урок"
            hrs = c.get("hours", 0)
            causes_lines.append(f"  • {cls} {subj} ({hrs} ч): {c.get('reason') or A13_CORE_TAG}")
        causes_text = "\n".join(causes_lines) if causes_lines else causes_text
        try:
            skipped_total = sum(int(c.get("skipped_lits") or 0) for c in core_reasons)
            print(f"[solver] А13 unsat-core: нагрузок в core={len(core_reasons)}, пропущено литералов(presolve#5141)={skipped_total}")
        except Exception:
            pass

    # А9v3 (п.3/п.4): у «любит»-нагрузок, где двойка не сложилась, — конкретная причина
    # («нет соседних свободных слотов у класса» / «педагог занят в соседнем слоте» /
    # «кабинет занят» / «слоты через стык смен») — в консоль и в отчёт А3.
    double_reasons: List[str] = _print_double_reasons(snapshot, placements)

    if basket_total <= 0:
        message = "Расставлять нечего — корзина пуста. Сетка не менялась."
    elif status_name == "UNKNOWN":
        message = ("Не успел расставить за лимит времени — ничего не тронул, сетка не изменилась. "
                   "Попробуйте смягчить правила (снять недоступности педагога/класса, пары «нельзя», "
                   "добавить свободные слоты или кабинеты) либо увеличить лимит времени.")
    elif placed_hours == 0:
        if status_name == "INFEASIBLE":
            head = ("При текущих правилах ничего не влезает (решатель доказал несовместимость). "
                    "Сетка не менялась.")
        else:
            head = ("При текущих правилах не влезает: размещено 0 часов. Сетка не менялась.")
        message = head
        if causes_text:
            message += "\nНе разместилось по нагрузкам:\n" + causes_text
        else:
            message += ("\nСмягчите правила — снимите недоступности педагога/класса, пары «нельзя», "
                        "добавьте свободные слоты или кабинеты — и запустите снова.")
    else:
        lines = [f"Размещено {placed_hours} часов, осталось в корзине: {remaining_total}."]
        if remaining_total > 0:
            lines.append("Не разместилось по нагрузкам:")
            lines.append(causes_text if causes_text else "  • см. детали в консоли")
            if status_name == "FEASIBLE":
                lines.append("Время вышло — расставлено частично (решатель не доказал оптимальность за лимит).")
            elif status_name == "INFEASIBLE":
                lines.append("Решатель доказал несовместимость оставшейся части — эти часы не влезают при текущих правилах.")
        else:
            lines.append("Корзина пуста — всё влезло.")
            if status_name == "FEASIBLE":
                lines.append("Решатель не доказал оптимальность за лимит, но всё разместилось.")
        message = "\n".join(lines)

    if double_reasons:
        message += "\nНе сложились двойки:\n" + "\n".join(double_reasons)
    return {
        "status": status_name, "placed_hours": placed_hours, "remaining_hours": remaining_total,
        "applicable_hours": _applicable_hours(placements, snapshot),
        "placements": placements, "unplaced": unplaced, "solve_sec": solve_sec, "message": message,
        "n_vars": model_bundle.get("n_vars"), "n_constraints": model_bundle.get("n_constraints"),
        "penalty_breakdown": penalty_breakdown, "double_reasons": double_reasons,
    }



_ALLOWED_TIMES = (15, 30, 60, 120, 300, 600, 900)
_DEFAULT_MAX_TIME = 900


def _clamp_time(value: Any) -> int:
    try:
        v = int(value)
    except (TypeError, ValueError):
        v = _DEFAULT_MAX_TIME
    return v if v in _ALLOWED_TIMES else _DEFAULT_MAX_TIME


# Прогресс/отмена решения корзины (А10): состояние в памяти, пишется из рабочего потока
# решателя, читается/останавливается из потока API. Техничка (CP-SAT, версии, статусы)
# уходит только в консоль/лог — UI получает человеческий итог из _basket_report.
_PROGRESS: Dict[str, Any] = {
    "running": False, "cancel": False, "status": None, "placed_hours": 0,
    "applicable_hours": 0, "placements": [], "message": "", "solve_sec": 0.0, "best_updated": 0, "solver": None, "error": "",
    "basket_total": 0, "remaining_hours": 0, "unplaced": [],
}
_PROGRESS_LOCK = threading.Lock()


def _progress_set_done(state: Dict[str, Any]) -> None:
    with _PROGRESS_LOCK:
        for k in ("ok", "status", "placed_hours", "placements", "applicable_hours", "message", "solve_sec", "best_updated", "error",
                  "mode", "mode_label", "with_rooms", "lessons_without_room", "basket_total", "remaining_hours", "unplaced"):
            if k in state:
                _PROGRESS[k] = state[k]
        _PROGRESS["running"] = False
        _PROGRESS["solver"] = None


def _applicable_hours(placements: List[Dict[str, int]], snapshot: Dict[str, Any]) -> int:
    """Ф3: сколько placements РЕАЛЬНО ляжет в БД новым уроком — placements, которых ещё
    нет среди уже поставленных уроков паспорта (load_id, day, slot). Честнее placed_hours
    (всего найденных решателем): уже стоящие часы повторно в БД не пишутся, поэтому именно
    это число показывается как «лучший результат» в окне прогресса."""
    placed_keys: set = set()
    for ls in (snapshot.get("lessons") or []):
        try:
            placed_keys.add((int(ls.get("load_id") or 0), int(ls.get("day") or 1), int(ls.get("slot") or 1)))
        except Exception:
            pass
    applicable = 0
    for p in (placements or []):
        try:
            key = (int(p.get("load_id") or 0), int(p.get("day") or 1), int(p.get("slot") or 1))
        except Exception:
            continue
        if key not in placed_keys:
            applicable += 1
    return applicable


# --- А11 (п.5): подводка повторного запуска прошлой лучшей сеткой (model.add_hint) ---
def _apply_solution_hint(model: Any, x: Dict[Tuple[int, int, int], Any],
                         room_vars: Dict[Tuple[int, int, int, int], Any],
                         room_ids: List[int]) -> int:
    """А11 (п.5): передаёт прошлую лучшую сетку как solution hint CP-SAT перед стартом поиска.

    Hint частичный: подсказываются только переменные, которые есть в текущей модели (уже
    поставленные уроки в модель как переменные не входят — их не подсказываем). Возвращает
    число подсказанных переменных. Старт с хорошего решения, а не с нуля.
    """
    if not A11_HINT_ENABLED:
        return 0
    placements = _A11_HINT_STATE.get("placements") or []
    if not placements:
        return 0
    hinted = 0
    for p in placements:
        try:
            key = (int(p.get("load_id") or 0), int(p.get("day") or 0), int(p.get("slot") or 0))
        except Exception:
            continue
        var = x.get(key)
        if var is None:
            continue
        try:
            model.add_hint(var, True)
            hinted += 1
        except Exception:
            pass
    if hinted:
        print(f"[solver] А11 подводка: подсказано {hinted} переменных из прошлой лучшей сетки (model.add_hint)")
    return hinted


def _record_placements_for_hint(placements: List[Dict[str, Any]]) -> None:
    """А11 (п.5): запоминаем лучшую сетку текущего запуска для подводки следующего."""
    try:
        clean: List[Dict[str, int]] = []
        for p in (placements or []):
            clean.append({"load_id": int(p.get("load_id") or 0), "day": int(p.get("day") or 0), "slot": int(p.get("slot") or 0)})
        _A11_HINT_STATE["placements"] = clean
    except Exception:
        pass


def _cp_sat_num_workers() -> int:
    """А11 (п.4): число потоков CP-SAT = числу ядер машины (не 1)."""
    return max(1, int(os.cpu_count() or 1))


class _A11ProgressCb(cp_model.CpSolverSolutionCallback):
    """А11 (п.1/п.3): колбэк решателя.

    - постоянный лог прогресса в консоль: objective / best_bound / gap / placed / wall_time;
    - ранняя остановка по приросту: если objective не улучшался >= A11_IMPROVE_DELTA и размещённых
      часов не прибавилось за A11_IMPROVE_WINDOW_SEC секунд → stop_search();
    - (фоновый поток А10) запись лучшего решения в _PROGRESS для окна прогресса.
    """

    def __init__(self, x, room_vars, room_ids, snapshot, write_progress: bool, label: str, num_workers: int,
                 watchdog: Dict[str, Any] = None, improve_window_sec: float = None) -> None:
        cp_model.CpSolverSolutionCallback.__init__(self)
        self._x = x or {}
        self._room_vars = room_vars or {}
        self._room_ids = list(room_ids or [])
        self._snapshot = snapshot or {}
        self._write_progress = bool(write_progress)
        self._label = label
        self._num_workers = int(num_workers or 1)
        self._watchdog = watchdog
        self._improve_window = float(improve_window_sec or A11_IMPROVE_WINDOW_SEC)
        self._best_obj = None
        self._best_placed = 0
        self._last_progress_wall = 0.0
        self._last_log_wall = 0.0
        self._stopped = False

    def _placements(self):
        pl: List[Dict[str, int]] = []
        for (lid, d, s), var in self._x.items():
            try:
                if bool(self.Value(var)):
                    room_id = None
                    if self._room_vars and self._room_ids:
                        for rid in self._room_ids:
                            rv = self._room_vars.get((lid, d, s, rid))
                            if rv is None:
                                continue
                            try:
                                if bool(self.Value(rv)):
                                    room_id = rid
                                    break
                            except Exception:
                                pass
                    pl.append({"load_id": int(lid), "day": int(d), "slot": int(s), "room_id": room_id})
            except Exception:
                pass
        return pl

    def on_solution_callback(self) -> None:
        try:
            wall = self.wall_time
            obj = self.objective_value
            bound = self.best_objective_bound
            gap = (bound - obj) / max(1.0, abs(obj)) if (bound is not None) else float("nan")
            pl = self._placements()
            placed = len(pl)
            first = self._best_obj is None
            progressed = False
            if first:
                self._best_obj = obj
                self._best_placed = placed
                progressed = True
            else:
                if obj > self._best_obj + A11_IMPROVE_DELTA:
                    self._best_obj = obj
                    progressed = True
                if placed > self._best_placed:
                    self._best_placed = placed
                    progressed = True
            if progressed:
                self._last_progress_wall = wall
                _a11_watchdog_progress(self._watchdog, has_solution=True)
            else:
                _a11_watchdog_progress(self._watchdog, has_solution=True)
            if first or (wall - self._last_log_wall) >= A11_LOG_INTERVAL_SEC:
                self._last_log_wall = wall
                print(f"[solver] {self._label} progress: objective={obj:.0f} best_bound={bound:.0f} "
                      f"gap={gap:.4f} placed={placed} best_placed={self._best_placed} workers={self._num_workers} wall={wall:.1f}s")
            if not self._stopped and (wall - self._last_progress_wall) >= self._improve_window:
                self._stopped = True
                print(f"[solver] {self._label} ранняя остановка: прирост objective<{A11_IMPROVE_DELTA} и размещённых "
                      f"часов нет за {self._improve_window:.0f}c (objective={obj:.0f} placed={placed} gap={gap:.4f}) → stop_search() EARLY_STOP_TRIGGERED")
                try:
                    self.stop_search()
                except Exception as e:
                    print(f"[solver] {self._label} stop_search ошибка: {e}")
            if self._write_progress:
                with _PROGRESS_LOCK:
                    if placed > int(_PROGRESS.get("placed_hours") or 0):
                        _PROGRESS["placed_hours"] = placed
                        _PROGRESS["placements"] = pl
                        _PROGRESS["applicable_hours"] = _applicable_hours(pl, self._snapshot)
                        _PROGRESS["best_updated"] = int(_PROGRESS.get("best_updated") or 0) + 1
        except Exception:
            pass


def _a11_watchdog_start(solver, window_sec: float) -> Dict[str, Any]:
    """А11 (п.3) вочдог: ранняя остановка работает ДАЖЕ когда колбэк молчит.

    Колбэк on_solution_callback срабатывает только на новые incumbent'ы. Когда CP-SAT
    «молчит» (доказывает оптимальность / сидит в LNS без новых решений после хорошей
    сетки), колбэк не вызывается и чисто колбэковая проверка не сработает. Вочдог-поток
    каждые 0.5 c проверяет время с последнего прироста (>=N или размещённых часов) и
    зовёт solver.stop_search(), если окно M истекло. Останавливаем ТОЛЬКО после того, как
    хоть одно решение уже найдено (has_solution), чтобы не оборвать поиск первого решения.
    """
    st: Dict[str, Any] = {"solver": solver, "last": time.perf_counter(), "has_solution": False,
                          "stop": threading.Event(), "window": float(window_sec)}

    def _run() -> None:
        while not st["stop"].wait(0.25):
            if st["has_solution"] and (time.perf_counter() - st["last"]) >= st["window"]:
                print(f"[solver] A11 вочдог: прирост objective<{A11_IMPROVE_DELTA} и размещённых часов нет "
                      f"за {st['window']:.0f}c (колбэк молчит — доказательство/LNS) → stop_search() EARLY_STOP_TRIGGERED")
                try:
                    solver.stop_search()
                except Exception as e:
                    print(f"[solver] A11 вочдог stop_search ошибка: {e}")
                return

    st["thread"] = threading.Thread(target=_run, daemon=True)
    st["thread"].start()
    return st


def _a11_watchdog_progress(st: Dict[str, Any], has_solution: bool = False) -> None:
    if st is not None:
        st["last"] = time.perf_counter()
        st["has_solution"] = st["has_solution"] or bool(has_solution)


def _a11_watchdog_stop(st: Dict[str, Any]) -> None:
    if st is not None:
        st["stop"].set()
        th = st.get("thread")
        if th is not None:
            th.join(timeout=2)


def closed_day_report(snapshot: Dict[str, Any]) -> Dict[str, Any]:
    """О4 «праздник до генерации»: заранее показываемая цена закрытого дня (до решения).

    Возвращает {closed_days: [...], per_parallel: [{parallel, hours_in_basket, loads}]}.
    «Сколько часов уйдёт в корзину и по каким параллелям» — это оценка сверху по содержимому
    корзины до решения; точная цифра «не встало/почему» — в после-решающем отчёте (unplaced).
    """
    try:
        closed_days = sorted(set(int(d) for d in (snapshot.get("operational_closed_days") or []) if int(d) >= 1))
        loads = snapshot.get("loads") or []
        classes = snapshot.get("classes") or []
        parallel_of = {int(c["id"]): int(c.get("parallel") or 0) for c in classes}
        by_parallel: Dict[int, int] = {}
        loads_by_parallel: Dict[int, int] = {}
        for l in loads:
            try:
                h = max(0, int(l.get("hours_basket") or 0))
                cid = int(l.get("class_id") or 0)
                p = parallel_of.get(cid, 0)
                if p:
                    by_parallel[p] = by_parallel.get(p, 0) + h
                    loads_by_parallel[p] = loads_by_parallel.get(p, 0) + 1
            except Exception:
                continue
        per_parallel = [
            {"parallel": p, "hours_in_basket": by_parallel[p], "loads": loads_by_parallel[p]}
            for p in sorted(by_parallel)
        ]
        return {"closed_days": closed_days, "per_parallel": per_parallel,
                "closed_days_count": len(closed_days)}
    except Exception:
        return {"closed_days": [], "per_parallel": [], "closed_days_count": 0}


def _basket_report(status_name: str, placed_hours: int, placements: List[Dict[str, int]],
                   snapshot: Dict[str, Any], basket_by_load: Dict[int, int],
                   n_vars: Any, n_constraints: Any, solve_sec: float,
                   stopped: bool = False,
                   penalty_breakdown: Dict[str, Tuple[int, float]] = None) -> Dict[str, Any]:
    """А3/А7: человекочитаемый итог — единственный источник сообщения для UI.

    Техничка (CP-SAT, версии, статусы решателя) живёт в консоли/логе, сюда не попадает.
    penalty_breakdown — разбор штрафов из решателя; передаётся на ОБОИХ путях (обычное
    завершение и остановка по «Стоп»/лимиту), чтобы разбор штрафов и причины двоек
    печатались и попадали в отчёт в любом случае (А9v4, п.1).
    """
    if penalty_breakdown is None:
        penalty_breakdown = {}
    loads = snapshot.get("loads") or []
    class_names: Dict[int, str] = {}
    for c in (snapshot.get("classes") or []):
        try:
            class_names[int(c["id"])] = str(c.get("name") or "")
        except Exception:
            pass

    placed_by_load: Dict[int, int] = {}
    for p in placements:
        lid = int(p.get("load_id") or 0)
        placed_by_load[lid] = placed_by_load.get(lid, 0) + 1

    remaining_total = 0
    unplaced: List[Dict[str, Any]] = []
    for l in loads:
        lid = int(l["id"])
        b = basket_by_load.get(lid, 0)
        pl = placed_by_load.get(lid, 0)
        rem = max(0, b - pl)
        remaining_total += rem
        if rem > 0:
            unplaced.append({
                "load_id": lid, "class_id": int(l.get("class_id") or 0),
                "class_name": class_names.get(int(l.get("class_id") or 0), ""),
                "subject_name": str(l.get("subject_name") or ""), "hours": rem,
            })

    causes: List[str] = []
    _causes_audit = _audit_placeable(snapshot, placements or [])
    # У11: у каждой невставшей нагрузки — конкретный совет (что мешает + что сделать) из аудита А12.
    try:
        for u in unplaced:
            u.setdefault("advice", _rough_cause_for_load(snapshot, int(u.get("load_id") or 0), audit=_causes_audit))
    except Exception:
        pass
    for u in unplaced:
        cls = u["class_name"] or f"класс {u['class_id']}"
        subj = u["subject_name"] or "урок"
        cause = _rough_cause_for_load(snapshot, u["load_id"], audit=_causes_audit)
        causes.append(f"  • {cls} — {subj} ({u['hours']} ч): {cause}")
    causes_text = "\n".join(causes)

    # А13 (ДОПОЛНЕНИЕ, не замена): причины «почему не встал час» из unsat core решателя —
    # probe-докид остатка корзины через assumption-литералы; при INFEASIBLE снимаем core.
    core_reasons: List[Dict[str, Any]] = []
    if remaining_total > 0:
        try:
            core_reasons = _unsat_core_reasons(snapshot, placements or [], basket_by_load, A13_CORE_PROBE_SEC)
        except Exception:
            core_reasons = []
    if core_reasons:
        for c in core_reasons:
            cls = c.get("class_name") or "класс"
            subj = c.get("subject_name") or "урок"
            hrs = c.get("hours", 0)
            causes.append(f"  • {cls} {subj} ({hrs} ч): {c.get('reason') or A13_CORE_TAG}")
        causes_text = "\n".join(causes)
        try:
            skipped_total = sum(int(c.get("skipped_lits") or 0) for c in core_reasons)
            print(f"[solver] А13 unsat-core: нагрузок в core={len(core_reasons)}, пропущено литералов(presolve#5141)={skipped_total}")
        except Exception:
            pass

    # А9v3 (п.3/п.4): у «любит»-нагрузок, где двойка не сложилась, — конкретная причина
    # («нет соседних свободных слотов у класса» / «педагог занят в соседнем слоте» /
    # «кабинет занят» / «слоты через стык смен») — в консоль и в отчёт А3.
    double_reasons: List[str] = _print_double_reasons(snapshot, placements)
    if penalty_breakdown:
        print("[solver] разбор штрафов (в отчёте): " +
              ", ".join(f"{k}={v}" for k, v in penalty_breakdown.items()))

    basket_total = sum(basket_by_load.values())
    if basket_total <= 0:
        message = "Расставлять нечего — корзина пуста. Сетка не менялась."
    elif stopped and placed_hours > 0:
        lines = [f"Остановлено по кнопке «Стоп» — применено лучшее найденное: {placed_hours} часов."]
        if remaining_total > 0:
            lines.append(f"Осталось в корзине: {remaining_total}.")
            lines.append("Не разместилось по нагрузкам:")
            lines.append(causes_text if causes_text else "  • см. детали в консоли")
        message = "\n".join(lines)
    elif status_name == "UNKNOWN":
        message = ("Не успел расставить за лимит времени — ничего не тронул, сетка не изменилась. "
                   "Попробуйте смягчить правила (снять недоступности педагога/класса, пары «нельзя», "
                   "добавить свободные слоты или кабинеты) либо увеличить лимит времени.")
    elif placed_hours == 0:
        if status_name == "INFEASIBLE":
            head = ("При текущих правилах ничего не влезает (решатель доказал несовместимость). "
                    "Сетка не менялась.")
        else:
            head = "При текущих правилах не влезает: размещено 0 часов. Сетка не менялась."
        message = head
        if causes_text:
            message += "\nНе разместилось по нагрузкам:\n" + causes_text
        else:
            message += ("\nСмягчите правила — снимите недоступности педагога/класса, пары «нельзя», "
                        "добавьте свободные слоты или кабинеты — и запустите снова.")
    else:
        lines = [f"Размещено {placed_hours} часов, осталось в корзине: {remaining_total}."]
        if remaining_total > 0:
            lines.append("Не разместилось по нагрузкам:")
            lines.append(causes_text if causes_text else "  • см. детали в консоли")
            if status_name == "FEASIBLE":
                lines.append("Время вышло — расставлено частично (решатель не доказал оптимальность за лимит).")
            elif status_name == "INFEASIBLE":
                lines.append("Решатель доказал несовместимость оставшейся части — эти часы не влезают при текущих правилах.")
        else:
            lines.append("Корзина пуста — всё влезло.")
            if status_name == "FEASIBLE":
                lines.append("Решатель не доказал оптимальность за лимит, но всё разместилось.")
        message = "\n".join(lines)

    if double_reasons:
        message += "\nНе сложились двойки:\n" + "\n".join(double_reasons)
    ok = bool(placed_hours > 0)
    return {
        "ok": ok, "status": status_name, "placed_hours": placed_hours, "remaining_hours": remaining_total,
        "basket_total": basket_total,
        "applicable_hours": _applicable_hours(placements, snapshot),
        "placements": placements, "unplaced": unplaced, "solve_sec": float(solve_sec), "message": message,
        "n_vars": n_vars, "n_constraints": n_constraints,
        "penalty_breakdown": penalty_breakdown, "double_reasons": double_reasons,
    }


def _collect_basket(author: Any, closed_day_policy: str = "spread", with_rooms: bool = True,
                    room_scope: str = "auto") -> Tuple[bool, str, Dict[str, Any], Dict[str, Any], Dict[int, int]]:
    """Общая обвязка паспорта/проверок/сборки модели для solve_basket и рабочего потока (А10).

    Возвращает (can_continue, message, passport, model_bundle, basket_by_load). Техничка
    (CP-SAT, версии, путь к БД) пишется в консоль/лог — в UI не попадает.
    А15 п.5: with_rooms=False — кабинеты и закрепления в модель НЕ входят (меньше ограничений).
    """
    from backend.autofill import collect_snapshot  # noqa: PLC0415

    path = getattr(author, "current_school_path", None) or ""
    cp_debug_log(f"solve_basket: current_school_path перед открытием БД: {path!r}")
    cp_debug_log("Кнопка нажата, входные данные собраны")
    if not path:
        cp_debug_log("solve_basket: ранний выход — путь к школе пуст (Школа не открыта)")
        return False, "Школа не открыта.", {}, {}, {}
    try:
        passport = collect_snapshot(str(path))
    except Exception as e:
        _traceback.print_exc()
        cp_debug_log("solve_basket: ТРЕЙСБЭК collect_snapshot:\n" + cp_debug_traceback(e))
        return False, f"Не удалось собрать паспорт школы: {e}", {}, {}, {}
    loads = passport.get("loads") or []
    classes = passport.get("classes") or []
    si = passport.get("school_info") or {}
    basket_by_load: Dict[int, int] = {}
    for l in loads:
        try:
            basket_by_load[int(l["id"])] = max(0, int(l.get("hours_basket") or 0))
        except Exception:
            pass
    basket_total = sum(basket_by_load.values())
    # А9v3 (п.1a) + А9v4: постоянный диагностический лог — сколько «любит»-нагрузок решатель
    # РЕАЛЬНО видит в payload (double_mode=2) и у скольких корзина>=2. Печатается и в фоновом
    # потоке А10 (через _collect_basket), чтобы число было видно при реальном прогоне.
    _love_all = sum(1 for l in loads if _load_is_love(l))
    _love_basket = sum(1 for l in loads if _load_is_love(l) and max(0, int(l.get("hours_basket") or 0)) >= 2)
    print(f"[solver] двойки: нагрузок «любит» в payload={_love_all} (корзина>=2: {_love_basket})")
    if not loads or basket_total <= 0:
        msg = "Расставлять нечего — корзина пуста. Сетка не менялась."
        if not classes:
            msg = "В школе нет классов — расставлять нечего. Сетка не менялась."
        elif not loads:
            msg = "В школе нет нагрузок — расставлять нечего. Сетка не менялась."
        print(f"[solver] ранний выход: классов={len(classes)} нагрузок={len(loads)} корзина={basket_total}")
        return False, msg, passport, {}, basket_by_load
    study_days = si.get("study_days") or []
    cp_debug_log(
        f"solve_basket: паспорт: нагрузок={len(loads)}, классов={len(classes)}, "
        f"слотов в модели (из school_info): study_days={list(study_days)} "
        f"(n_days={len(study_days)}), max_lessons_1={si.get('max_lessons_1')}, "
        f"max_lessons_2={si.get('max_lessons_2')}, shift2_start={si.get('shift2_start')}, "
        f"file_path={si.get('file_path')!r}"
    )
    try:
        stats = passport.get("stats") or {}
        cp_debug_log(
            f"solve_basket: stats: n_loads={stats.get('n_loads')}, n_classes={stats.get('n_classes')}, "
            f"n_teachers={stats.get('n_teachers')}, hours_basket={stats.get('hours_basket')}, "
            f"n_lessons={stats.get('n_lessons')}, n_subject_pairs={stats.get('n_subject_pairs')}"
        )
    except Exception:
        pass
    if len(loads) == 0:
        return False, "В школе нет нагрузок — расставлять нечего.", passport, {}, basket_by_load
    try:
        bundle = build_model(passport, with_rooms=with_rooms, room_scope=room_scope,
                             closed_day_policy=closed_day_policy)
    except Exception as e:
        _traceback.print_exc()
        cp_debug_log("solve_basket: ТРЕЙСБЭК build_model:\n" + cp_debug_traceback(e))
        hint = ""
        if isinstance(e, ModuleNotFoundError):
            hint = " Похоже на устаревший байткод: удалите backend/__pycache__/*.pyc и перезапустите приложение."
        return False, f"Ошибка сборки модели: {e}.{hint}", passport, {}, basket_by_load
    cp_debug_log(
        f"solve_basket: модель собрана: n_vars={bundle.get('n_vars')}, "
        f"n_constraints={bundle.get('n_constraints')}, build_sec={bundle.get('build_sec')}"
    )
    return True, "", passport, bundle, basket_by_load


def _solve_basket_worker(author: Any, max_time_in_seconds: int, closed_day_policy: str = "spread",
                         mode: str = "quality", with_rooms: bool = True, room_scope: str = "auto") -> None:
    """А10: обёртка рабочего потока — ГАРАНТИРОВАННО сбрасывает флаг «решатель занят»
    (finally) и печатает полный traceback при любой ошибке, чтобы крах отчёта (вроде
    NameError в _basket_report) больше никогда не блокировал повторный запуск (А9v4, п.2).
    Реальное решение — в _run_basket_solve. А15: mode/with_rooms/room_scope прокидываются в решатель.
    """
    result = None
    try:
        result = _run_basket_solve(author, max_time_in_seconds, closed_day_policy, mode, with_rooms, room_scope)
    except Exception as e:
        _traceback.print_exc()
        try:
            cp_debug_log("solve_basket_worker: ВНЕШНИЙ ТРЕЙСБЭК решателя:\n" + cp_debug_traceback(e))
        except Exception:
            pass
        _progress_set_done({"message": f"Ошибка рабочего потока решателя: {e}. Флаг «решатель занят» сброшен — можно запускать снова.",
                            "status": "UNKNOWN", "error": f"Ошибка рабочего потока решателя: {e}"})
        result = None
    finally:
        # ГАРАНТИЯ: флаг «решатель занят» (_PROGRESS["running"]) сбрасывается всегда —
        # даже при исключении, чтобы повторный запуск решателя не блокировался
        # («Решение уже запущено»). При result=None не затираем уже выставленное сообщение.
        _progress_set_done(result if result is not None else {})


def _run_basket_solve(author: Any, max_time_in_seconds: int, closed_day_policy: str = "spread",
                     mode: str = "quality", with_rooms: bool = True, room_scope: str = "auto") -> Dict[str, Any]:
    """Рабочий поток (А10): решает CP-SAT, пишет промежуточные «лучшие» решения в _PROGRESS.

    Техничка (версии ortools/python, статусы, число переменных) пишется только в консоль/лог.
    UI читает человеческий итог через solve_basket_state / solve_basket_stop.
    А15: mode выбирает пресет (лимит + окно «без улучшения» + gap). with_rooms=False (А15 п.5) —
    кабинеты в модели не участвуют; после генерации проставляем кабинет по закреплению педагога.
    """
    cp_model = _require_cp_model()
    t0 = time.perf_counter()
    result: Dict[str, Any] = {}
    penalty_breakdown: Dict[str, Tuple[int, float]] = {}
    ok, msg, passport, bundle, basket_by_load = _collect_basket(author, closed_day_policy, with_rooms, room_scope)
    if not ok:
        _progress_set_done({"message": msg, "status": "UNKNOWN"})
        return
    snapshot = passport
    x = bundle.get("variables", {}) or {}
    room_vars: Dict[Tuple[int, int, int, int], Any] = bundle.get("room_vars") or {}
    room_ids: List[int] = bundle.get("room_ids") or []
    model = bundle["model"]

    # А15: параметры остановки режима (лимит, окно «без улучшения», gap) — модель НЕ трогаем.
    _eff_max, _eff_win, _eff_gap, _mode_label = _solver_mode_params(mode, max_time_in_seconds)
    solver = cp_model.CpSolver()
    _applied_limit = max(1, int(_eff_max))
    solver.parameters.max_time_in_seconds = float(_eff_max)
    solver.parameters.num_search_workers = _cp_sat_num_workers()  # А11 (п.4): потоки = числу ядер машины (не 1)
    solver.parameters.log_search_progress = True  # А9v2/А11 (п.1): постоянный лог решателя в консоль
    solver.parameters.relative_gap_limit = float(_eff_gap)  # А11 (п.2)/А15: стоп при зазоре; качество — 0.02
    # А9v4 (п.3): печатаем, какой лимит РЕАЛЬНО передаётся CP-SAT (диагностика «лимит не дошёл»).
    print(f"[solver] корзина: режим={mode} лимит решения max_time_in_seconds={_applied_limit} (запрошено={max_time_in_seconds}) "
          f"окно_без_улучшения={_eff_win:.0f}c gap={_eff_gap} кабинеты={'да' if with_rooms else 'нет(проставим по закреплениям)'} — передаётся CP-SAT")
    try:
        import ortools as _ort  # noqa: PLC0415
        cp_debug_log(f"solve_basket: ortools {_ort.__version__}, python {sys.version.splitlines()[0]}")
    except Exception:
        pass

    def _read_best_from_solver() -> List[Dict[str, int]]:
        pl: List[Dict[str, int]] = []
        for (lid, d, s), var in x.items():
            try:
                if bool(solver.value(var)):
                    room_id = None
                    if room_vars and room_ids:
                        for rid in room_ids:
                            rv = room_vars.get((lid, d, s, rid))
                            if rv is None:
                                continue
                            try:
                                if bool(solver.value(rv)):
                                    room_id = rid
                                    break
                            except Exception:
                                pass
                    pl.append({"load_id": int(lid), "day": int(d), "slot": int(s), "room_id": room_id})
            except Exception:
                pass
        return pl

    # А11 (п.5): подводка — повторный запуск стартует от прошлой лучшей сетки, а не с нуля
    _a11_wd = _a11_watchdog_start(solver, float(_eff_win))
    _apply_solution_hint(model, x, room_vars, room_ids)
    _basket_cb = _A11ProgressCb(x, room_vars, room_ids, snapshot, write_progress=True, label="корзина", num_workers=_cp_sat_num_workers(), watchdog=_a11_wd, improve_window_sec=_eff_win)
    with _PROGRESS_LOCK:
        _PROGRESS["solver"] = solver

    try:
        status = solver.Solve(model, _basket_cb)
        penalty_breakdown = _print_penalty_breakdown(bundle, solver)
    except Exception as e:
        _traceback.print_exc()
        cp_debug_log("solve_basket: ТРЕЙСБЭК solve_model:\n" + cp_debug_traceback(e))
        _progress_set_done({"message": f"Ошибка решения CP-SAT: {e}", "status": "UNKNOWN"})
        return
    finally:
        _a11_watchdog_stop(_a11_wd)
    solve_sec = time.perf_counter() - t0
    raw_name = solver.status_name(status)
    STATUS_CANON = {"OPTIMAL": "OPTIMAL", "FEASIBLE": "FEASIBLE", "INFEASIBLE": "INFEASIBLE",
                    "UNKNOWN": "UNKNOWN", "MODEL_INVALID": "UNKNOWN"}
    status_name = STATUS_CANON.get(raw_name, "UNKNOWN")
    with _PROGRESS_LOCK:
        stopped = bool(_PROGRESS.get("cancel"))
        best_in_state = list(_PROGRESS.get("placements") or [])
    _PROGRESS["solver"] = None

    final_placements = _read_best_from_solver() if not stopped else best_in_state
    if not final_placements and best_in_state:
        final_placements = best_in_state
    if not with_rooms:
        # А15 п.5: решатель кабинеты не считал — проставляем по закреплению педагога (только те, у кого есть).
        final_placements, _fr = _fill_teacher_rooms(final_placements, snapshot)
        if best_in_state:
            best_in_state, _ = _fill_teacher_rooms(best_in_state, snapshot)
    placed_hours = len(final_placements)
    _record_placements_for_hint(final_placements)  # А11 (п.5): сетка для подводки следующего запуска

    result = _basket_report(status_name, placed_hours, final_placements, snapshot, basket_by_load,
                            bundle.get("n_vars"), bundle.get("n_constraints"), solve_sec, stopped,
                            penalty_breakdown)
    # А15: отдаём режим/кабинеты в UI (окно прогресса + отчёт) и помечаем отчёт строкой режима.
    result["mode"] = mode
    result["mode_label"] = _mode_label
    result["with_rooms"] = bool(with_rooms)
    if not with_rooms:
        result["placements"], _no_room = _fill_teacher_rooms(result["placements"], snapshot)
        result["lessons_without_room"] = _no_room
        result["message"] = (result.get("message", "")
                             + f"\nРежим: {_mode_label}. Кабинеты решателем НЕ расставлялись (выключено «расставлять кабинеты») — "
                             f"проставлены по закреплениям педагогов; уроков без кабинета: {_no_room}.")
    else:
        result["lessons_without_room"] = 0
        result["message"] = (result.get("message", "") + f"\nРежим: {_mode_label}.")
    try:
        result["closed_day_report"] = closed_day_report(snapshot)
    except Exception:
        result["closed_day_report"] = {"closed_days": [], "per_parallel": [], "closed_days_count": 0}
    print(f"[solver] статус={result['status']} время={solve_sec:.2f}c размещено={result['placed_hours']} "
          f"осталось={result['remaining_hours']} отменено={stopped}")
    _progress_set_done(result)
    return result


class SolverMixin:
    """CP-SAT сборка и решение модели из текущей школы (read-only; БД не трогается)."""

    def build_model_for_school(self) -> Dict[str, Any]:
        from backend.autofill import collect_snapshot  # noqa: PLC0415

        path = getattr(self, "current_school_path", None) or ""
        if not path:
            raise RuntimeError("Файл школы не открыт")
        passport = collect_snapshot(path)
        return build_model(passport)

    def solve_basket(self, max_time_in_seconds: int = 15, with_rooms: bool = True, room_scope: str = "auto",
                    closed_day_policy: str = "spread", mode: str = "quality") -> Dict[str, Any]:
        """А3: собрать и решить модель корзины текущей школы (read-only; сетку НЕ трогает).

        with_rooms=True (А4) — решатель сам распределяет кабинеты (жёстко один кабинет на
        урок в слот, мягко предпочитает закреплённый кабинет педагога) и возвращает
        room_id в placements. with_rooms=False — без кабинетов (замер цены А4).

        Возвращает {ok, status, placed_hours, remaining_hours, placements, unplaced, message}.
        Диагностика (задача «почему кнопка CP-SAT ничего не делает»): весь путь пишется в
        <проект>/cp_sat_debug.log — время запуска, os.getcwd(), sys.executable, ortools.__file__,
        sys.path[:5], версии python/ortools, число нагрузок/классов/слотов из паспорта, значение
        current_school_path непосредственно перед открытием соединения с БД, сообщение
        «Кнопка нажата, входные данные собраны» перед вызовом солвера и полный трейсбэк при
        любом исключении. Логгер — backend/_cp_debug.py (только stdlib, пишет даже при падении
        импорта ortools).
        """
        from backend._cp_debug import cp_debug_traceback

        try:
            cp_debug_write_env()
            from backend.autofill import collect_snapshot  # noqa: PLC0415

            path = getattr(self, "current_school_path", None) or ""
            # Значение переменной пути НЕПОСРЕДСТВЕННО перед открытием соединения с БД
            # (collect_snapshot -> reuse_school_conn -> open_school_conn -> sqlite3.connect).
            cp_debug_log(f"solve_basket: current_school_path перед открытием БД: {path!r}")
            cp_debug_log("Кнопка нажата, входные данные собраны")
            if not path:
                cp_debug_log("solve_basket: ранний выход — путь к школе пуст (Школа не открыта)")
                return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "solve_sec": 0.0, "message": "Школа не открыта."}
            try:
                passport = collect_snapshot(str(path))
            except Exception as e:
                _traceback.print_exc()
                cp_debug_log("solve_basket: ТРЕЙСБЭК collect_snapshot:\n" + cp_debug_traceback(e))
                return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "solve_sec": 0.0, "message": f"Не удалось собрать паспорт школы: {e}"}
            loads = passport.get("loads") or []
            classes = passport.get("classes") or []
            si = passport.get("school_info") or {}
            try:
                _basket_total = sum(max(0, int(l.get("hours_basket") or 0)) for l in loads)
            except Exception:
                _basket_total = 0
            # А7: пустая школа / школа без нагрузок / пустая корзина — без CP-SAT и без падений.
            if not loads or _basket_total <= 0:
                msg = "Расставлять нечего — корзина пуста. Сетка не менялась."
                if not classes:
                    msg = "В школе нет классов — расставлять нечего. Сетка не менялась."
                elif not loads:
                    msg = "В школе нет нагрузок — расставлять нечего. Сетка не менялась."
                print(f"[solver] ранний выход: классов={len(classes)} нагрузок={len(loads)} корзина={_basket_total}")
                return {"ok": False, "status": "OPTIMAL", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "solve_sec": 0.0, "message": msg}
            study_days = si.get("study_days") or []
            cp_debug_log(
                f"solve_basket: паспорт: нагрузок={len(loads)}, классов={len(classes)}, "
                f"слотов в модели (из school_info): study_days={list(study_days)} "
                f"(n_days={len(study_days)}), max_lessons_1={si.get('max_lessons_1')}, "
                f"max_lessons_2={si.get('max_lessons_2')}, shift2_start={si.get('shift2_start')}, "
                f"file_path={si.get('file_path')!r}"
            )
            try:
                stats = passport.get("stats") or {}
                cp_debug_log(
                    f"solve_basket: stats: n_loads={stats.get('n_loads')}, n_classes={stats.get('n_classes')}, "
                    f"n_teachers={stats.get('n_teachers')}, hours_basket={stats.get('hours_basket')}, "
                    f"n_lessons={stats.get('n_lessons')}, n_subject_pairs={stats.get('n_subject_pairs')}"
                )
            except Exception:
                pass
            if len(loads) == 0:
                return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "message": "В школе нет нагрузок — расставлять нечего."}
            try:
                bundle = build_model(passport, with_rooms=with_rooms, room_scope=room_scope,
                                     closed_day_policy=closed_day_policy)
            except Exception as e:
                _traceback.print_exc()
                cp_debug_log("solve_basket: ТРЕЙСБЭК build_model:\n" + cp_debug_traceback(e))
                hint = ""
                if isinstance(e, ModuleNotFoundError):
                    hint = " Похоже на устаревший байткод: удалите backend/__pycache__/*.pyc и перезапустите приложение."
                return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "message": f"Ошибка сборки модели: {e}.{hint}"}
            cp_debug_log(
                f"solve_basket: модель собрана: n_vars={bundle.get('n_vars')}, "
                f"n_constraints={bundle.get('n_constraints')}, build_sec={bundle.get('build_sec')}"
            )
            try:
                # А15: параметры остановки режима (лимит, окно «без улучшения», gap) — модель НЕ трогаем.
                _eff_max, _eff_win, _eff_gap, _mode_label = _solver_mode_params(mode, max_time_in_seconds)
                result = solve_model(bundle, _eff_max, improve_window_sec=_eff_win, relative_gap_limit=_eff_gap,
                                     mode_label=_mode_label)
            except Exception as e:
                _traceback.print_exc()
                cp_debug_log("solve_basket: ТРЕЙСБЭК solve_model:\n" + cp_debug_traceback(e))
                return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                        "placements": [], "unplaced": [], "message": f"Ошибка решения CP-SAT: {e}"}
            out = dict(result)
            out["ok"] = bool(result.get("placed_hours", 0) > 0)
            # А15: режим/кабинеты в отчёт; при ВЫКЛ кабинетов — проставляем по закреплению педагога.
            out["mode"] = mode
            out["mode_label"] = _mode_label
            out["with_rooms"] = bool(with_rooms)
            if not with_rooms:
                out["placements"], _no_room = _fill_teacher_rooms(out.get("placements") or [], passport)
                out["lessons_without_room"] = _no_room
                out["message"] = (out.get("message", "")
                                  + f"\nРежим: {_mode_label}. Кабинеты решателем НЕ расставлялись (выключено «расставлять кабинеты») — "
                                    f"проставлены по закреплениям педагогов; уроков без кабинета: {_no_room}.")
            else:
                out["lessons_without_room"] = 0
                out["message"] = (out.get("message", "") + f"\nРежим: {_mode_label}.")
            # О4: отчёт «цена праздника до генерации» — сколько часов в корзине по параллелям
            # и какие дни закрыты (показывается до/независимо от решения; точная цифра «не встало»
            # — в after-solve отчёте unplaced).
            try:
                out["closed_day_report"] = closed_day_report(passport)
            except Exception:
                out["closed_day_report"] = {"closed_days": [], "per_parallel": [], "closed_days_count": 0}
            try:
                import json as _json

                serialized = _json.dumps(out, ensure_ascii=False, default=str)
                cp_debug_log(
                    f"solve_basket: результат сериализуется, символов={len(serialized)}, "
                    f"ok={out.get('ok')}, status={out.get('status')}, placed_hours={out.get('placed_hours')}"
                )
            except Exception as e:
                cp_debug_log(f"solve_basket: результат НЕ сериализуется: {e!r}")
            return out
        except Exception as e:
            try:
                _traceback.print_exc()
                cp_debug_log("solve_basket: ВНЕШНИЙ ТРЕЙСБЭК (не пойман выше):\n" + cp_debug_traceback(e))
            except Exception:
                pass
            return {"ok": False, "status": "UNKNOWN", "placed_hours": 0, "remaining_hours": 0,
                    "placements": [], "unplaced": [], "message": f"Ошибка запуска CP-SAT: {e}"}

    def solve_basket_start(self, max_time_in_seconds: int = 0, closed_day_policy: str = "spread",
                         mode: str = "quality", with_rooms: bool = True, room_scope: str = "auto") -> Dict[str, Any]:
        """А10: запустить решение корзины в фоне. Возвращает сразу; UI опрашивает состояние.

        max_time_in_seconds из настройки приложения (15/30/60/120), по умолчанию 30.
        closed_day_policy (О4 «праздник до генерации»): "spread" (раскладывать часы закрытого дня
        по оставшимся дням в пределах лимитов класса) | "basket" (не добивать: часы в корзину).
        А15: mode — пресет режима решателя ("fast"/"balance"/"quality"); "quality" использует ручной
        лимит А10 (max_time_in_seconds), пресеты берут свой фиксированный лимит и окно остановки.
        with_rooms (А15 п.5): False — решатель игнорирует кабинеты/закрепления; проставим после генерации.
        Решение идёт в отдельном потоке; промежуточные «лучшие» решения пишутся в /state.
        """
        with _PROGRESS_LOCK:
            if _PROGRESS.get("running"):
                return {"ok": False, "message": "Решение уже запущено — дождитесь окончания или нажмите «Стоп»."}
            _PROGRESS["running"] = True
            _PROGRESS["cancel"] = False
            _PROGRESS["status"] = None
            _PROGRESS["placed_hours"] = 0
            _PROGRESS["applicable_hours"] = 0
            _PROGRESS["placements"] = []
            _PROGRESS["message"] = "Сборка модели…"
            _PROGRESS["solve_sec"] = 0.0
            _PROGRESS["best_updated"] = 0
            _PROGRESS["basket_total"] = 0
            _PROGRESS["remaining_hours"] = 0
            _PROGRESS["solver"] = None
            _PROGRESS["error"] = ""
        # А15 «Качество» использует ручной лимит А10 (из настроек); пресеты берут свой фиксированный лимит.
        _preset_max = A15_PRESETS.get(mode, {}).get("max_time")
        max_time = _clamp_time(max_time_in_seconds) if _preset_max is None else int(_preset_max)
        # О4 «праздник до генерации»: цену (часы в корзине по параллелям + закрытые дни) отдаём сразу при запуске.
        try:
            _cp_report = closed_day_report(collect_snapshot(str(getattr(self, "current_school_path", "") or "")))
        except Exception:
            _cp_report = {"closed_days": [], "per_parallel": [], "closed_days_count": 0}
        # А9v4 (п.3): что реально ушло решателю корзины (запрошено → применено/передано потоку).
        print(f"[solver] solve_basket_start: запрошено mode={mode} max_time_in_seconds={max_time_in_seconds}, применено/передано решателю={max_time} "
              f"with_rooms={with_rooms}")
        thread = threading.Thread(target=_solve_basket_worker, args=(self, max_time, closed_day_policy, mode, with_rooms, room_scope), daemon=True)
        thread.start()
        return {"ok": True, "message": "Решение запущено", "max_time": max_time, "closed_day_report": _cp_report,
                "mode": mode, "with_rooms": bool(with_rooms)}

    def solve_basket_state(self) -> Dict[str, Any]:
        """А10: текущее состояние фонового решения (для окна прогресса)."""
        with _PROGRESS_LOCK:
            return {
                "ok": bool(_PROGRESS.get("ok")),
                "running": bool(_PROGRESS.get("running")),
                "status": _PROGRESS.get("status"),
                "placed_hours": int(_PROGRESS.get("placed_hours") or 0),
                "applicable_hours": int(_PROGRESS.get("applicable_hours") or 0),
                "placements": list(_PROGRESS.get("placements") or []),
                "message": _PROGRESS.get("message") or "",
                "solve_sec": float(_PROGRESS.get("solve_sec") or 0.0),
                "best_updated": int(_PROGRESS.get("best_updated") or 0),
                "mode": _PROGRESS.get("mode"),
                "mode_label": _PROGRESS.get("mode_label"),
                "with_rooms": _PROGRESS.get("with_rooms"),
                "lessons_without_room": _PROGRESS.get("lessons_without_room"),
                "basket_total": int(_PROGRESS.get("basket_total") or 0),
                "remaining_hours": int(_PROGRESS.get("remaining_hours") or 0),
                "unplaced": list(_PROGRESS.get("unplaced") or []),
            }

    def solve_basket_stop(self) -> Dict[str, Any]:
        """А10: «Стоп» — прервать решатель и вернуть лучшее найденное для применения."""
        with _PROGRESS_LOCK:
            _PROGRESS["cancel"] = True
            solver = _PROGRESS.get("solver")
        if solver is not None:
            try:
                stop = getattr(solver, "stop_search", None) or getattr(solver, "StopSearch", None)
                if callable(stop):
                    stop()
            except Exception:
                pass
        return self.solve_basket_state()

    def check_ortools_import(self) -> Dict[str, Any]:
        """Кнопка «Проверить импорт OR-Tools»: отдельно от солвера делает
        `from ortools.sat.python import cp_model` (и print('OK')) и пишет результат в
        cp_sat_debug.log. Работает даже если модульный импорт в backend.solver упал.
        """
        from backend._cp_debug import cp_debug_log, cp_debug_traceback, cp_debug_write_env

        cp_debug_log("--- Проверка импорта OR-Tools: нажата кнопка ---")
        cp_debug_write_env()
        try:
            from ortools.sat.python import cp_model  # noqa: PLC0415

            cp_model.CpModel()  # живая проверка, а не только импорт
            cp_model.CpSolver()
            msg = "OK: from ortools.sat.python import cp_model; print('OK')"
            cp_debug_log("check_ortools_import: " + msg)
            print("OK")
            return {"ok": True, "message": msg}
        except Exception as e:
            cp_debug_log("check_ortools_import: ТРЕЙСБЭК:\n" + cp_debug_traceback(e))
            return {"ok": False, "message": f"Ошибка импорта OR-Tools: {e}"}


def _default_school_path() -> str:
    try:
        cfg_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.json")
        with open(cfg_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        recent = cfg.get("recent") or []
        if recent:
            return recent[0].get("path") or ""
    except Exception:
        pass
    return ""


if __name__ == "__main__":
    import json

    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from backend.autofill import collect_snapshot  # noqa: PLC0415

    path = sys.argv[1] if len(sys.argv) > 1 else _default_school_path()
    if not path:
        print("Укажите путь к файлу школы: python backend/solver.py <path.school>")
        sys.exit(1)
    if not os.path.exists(path):
        print(f"Файл школы не найден: {path}")
        sys.exit(1)
    passport = collect_snapshot(path)
    if passport.get("stats", {}).get("n_loads", -1) < 0:
        sys.exit(1)

    # А4 ЗАМЕР: время решения БЕЗ кабинетов и С кабинетами (все числа в отчёт Владу).
    def _measure(label, with_rooms, room_scope):
        t0 = time.perf_counter()
        b = build_model(passport, with_rooms=with_rooms, room_scope=room_scope)
        s = solve_model(b, 15)
        dt = time.perf_counter() - t0
        nrp = sum(1 for p in s.get("placements", []) if p.get("room_id") is not None)
        print(f"[А4 замер] {label}: статус={s['status']} решение={s['solve_sec']:.2f}c сборка+решение={dt:.2f}c "
              f"размещено={s['placed_hours']}/{passport.get('stats', {}).get('hours_basket')} "
              f"vars={b['n_vars']} cons={b['n_constraints']} with_rooms={b.get('with_rooms')} room_scope={b.get('room_scope')} "
              f"placements_с_room_id={nrp}/{len(s.get('placements', []))}")
        if s["solve_sec"] > 15:
            print(f"[А4 замер]   ВНИМАНИЕ {label}: решение заметно дольше 15с — вариант упрощения: кабинеты в модели только у нагрузок со спецкабинетами (room_scope='auto'), остальным автокабинет (решение примет Влад).")
        return b, s

    bundle_no, solved_no = _measure("БЕЗ кабинетов", with_rooms=False, room_scope="auto")
    bundle_auto, solved_auto = _measure("С кабинетами (auto, спецкабинеты)", with_rooms=True, room_scope="auto")
    bundle_all, solved_all = _measure("С кабинетами (all, все нагрузки)", with_rooms=True, room_scope="all")

    result = bundle_auto
    print(f"Переменных: {result['n_vars']}")
    print(f"Ограничений: {result['n_constraints']}")
    print(f"Время сборки: {result['build_sec']:.3f} c")
    solved = solved_auto
    print(f"Статус: {solved['status']}")
    print(f"Время решения: {solved['solve_sec']:.2f} c")
    print(f"Размещено часов: {solved['placed_hours']}, осталось в корзине: {solved['remaining_hours']}")
    sys.exit(0)




