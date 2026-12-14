"""Utilities for parsing batch class input (grades and letters) and building class pairs."""

from __future__ import annotations

import re
from typing import Any


ALPHABET = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"
_ALPHABET_INDEX = {ch: idx for idx, ch in enumerate(ALPHABET)}


def _err(fragment: str, reason: str) -> dict[str, str]:
    return {"fragment": fragment.strip(), "reason": reason}


def _strip_leading_only(text: str) -> str:
    """Remove leading 'только' word if present."""
    return re.sub(r"^\s*только(?=\s|,|$)", "", text, flags=re.IGNORECASE).strip()


def _split_tokens(text: str, range_pattern: re.Pattern[str]) -> list[str]:
    """Split text by commas and whitespace while preserving matched range expressions."""
    cleaned = _strip_leading_only(text)
    if not cleaned:
        return []

    tokens: list[str] = []
    for chunk in cleaned.split(","):
        piece = chunk.strip()
        if not piece:
            continue

        pos = 0
        for match in range_pattern.finditer(piece):
            before = piece[pos : match.start()].strip()
            if before:
                tokens.extend(before.split())
            tokens.append(match.group(0).strip())
            pos = match.end()

        after = piece[pos:].strip()
        if after:
            tokens.extend(after.split())

    return tokens


def _parse_int_strict(raw: str) -> int | None:
    """Parse strictly an integer >= 1 without signs/floats/extra chars."""
    s = raw.strip()
    if not re.fullmatch(r"\d+", s):
        return None
    val = int(s)
    return val if val >= 1 else None


def parse_grades(text: str) -> dict[str, Any]:
    """Parse grade numbers and ranges (e.g. '5-9', 'с 5 по 11', '10,11', 'только 10-11')."""
    grades_set: set[int] = set()
    errors: list[dict[str, str]] = []

    if not text or not text.strip():
        return {"grades": [], "errors": errors}

    range_re = re.compile(
        r"(?:с\s+\S+\s+по\s+\S+)|(?:\S+\s*-\s*\S+)",
        flags=re.IGNORECASE,
    )
    tokens = _split_tokens(text, range_re)

    for tok in tokens:
        # Format: "с A по B"
        m_word_range = re.fullmatch(r"с\s+(\S+)\s+по\s+(\S+)", tok, flags=re.IGNORECASE)
        if m_word_range:
            start_val = _parse_int_strict(m_word_range.group(1))
            end_val = _parse_int_strict(m_word_range.group(2))
            if start_val is None or end_val is None:
                errors.append(_err(tok, "Ожидались целые числа >= 1 в диапазоне"))
                continue
            if start_val > end_val:
                errors.append(_err(tok, "Начало диапазона больше конца"))
                continue
            grades_set.update(range(start_val, end_val + 1))
            continue

        # Format: "A-B"
        if "-" in tok:
            parts = tok.split("-")
            if len(parts) != 2:
                errors.append(_err(tok, "Некорректный формат диапазона"))
                continue
            start_val = _parse_int_strict(parts[0])
            end_val = _parse_int_strict(parts[1])
            if start_val is None or end_val is None:
                errors.append(_err(tok, "Ожидались целые числа >= 1 в диапазоне"))
                continue
            if start_val > end_val:
                errors.append(_err(tok, "Начало диапазона больше конца"))
                continue
            grades_set.update(range(start_val, end_val + 1))
            continue

        # Single integer >= 1
        val = _parse_int_strict(tok)
        if val is None:
            errors.append(_err(tok, "Ожидалось целое число >= 1"))
            continue
        grades_set.add(val)

    return {
        "grades": sorted(grades_set),
        "errors": errors,
    }


def _normalize_letter_char(ch: str, case_insensitive: bool) -> tuple[str | None, str | None]:
    """Validate and normalize a single Russian alphabet character without conflating Ё and Е."""
    if len(ch) != 1:
        return None, "Ожидалась одна русская буква"

    if case_insensitive:
        candidate = ch.upper()
    else:
        if ch.islower():
            return None, "Строчные буквы запрещены при отключённом регистронезависимом режиме"
        candidate = ch

    if candidate not in _ALPHABET_INDEX:
        return None, "Символ не входит в русский алфавит"

    return candidate, None


def _parse_ignored_letters(ignore_text: str, case_insensitive: bool) -> set[str]:
    """Parse comma/space/dash separated ignored letters strictly as themselves."""
    if not ignore_text or not ignore_text.strip():
        return set()

    ignored: set[str] = set()
    for part in re.split(r"[,\s]+", ignore_text.strip()):
        if not part:
            continue
        if "-" in part:
            bounds = part.split("-")
            if len(bounds) == 2:
                a, err_a = _normalize_letter_char(bounds[0], case_insensitive=case_insensitive)
                b, err_b = _normalize_letter_char(bounds[1], case_insensitive=case_insensitive)
                if not err_a and not err_b and a is not None and b is not None:
                    i1, i2 = _ALPHABET_INDEX[a], _ALPHABET_INDEX[b]
                    if i1 <= i2:
                        for idx in range(i1, i2 + 1):
                            ignored.add(ALPHABET[idx])
                        continue
        norm, err = _normalize_letter_char(part, case_insensitive=case_insensitive)
        if err is None and norm is not None:
            ignored.add(norm)
    return ignored


def parse_letters(
    text: str,
    ignore_text: str = "",
    replace_yo: bool = False,
    case_insensitive: bool = True,
) -> dict[str, Any]:
    """Parse Russian class letters and ranges without merging Ё and Е."""
    letters_set: set[str] = set()
    errors: list[dict[str, str]] = []

    if not text or not text.strip():
        return {"letters": [], "errors": errors}

    ignored = _parse_ignored_letters(ignore_text, case_insensitive=case_insensitive)
    range_re = re.compile(r"[^\s,]+-[^\s,]+")
    tokens = _split_tokens(text, range_re)

    for tok in tokens:
        if "-" in tok:
            parts = tok.split("-")
            if len(parts) != 2:
                errors.append(_err(tok, "Некорректный диапазон букв"))
                continue

            start_ch, err_a = _normalize_letter_char(parts[0], case_insensitive=case_insensitive)
            end_ch, err_b = _normalize_letter_char(parts[1], case_insensitive=case_insensitive)

            if err_a or start_ch is None:
                errors.append(_err(tok, err_a or "Некорректная начальная буква диапазона"))
                continue
            if err_b or end_ch is None:
                errors.append(_err(tok, err_b or "Некорректная конечная буква диапазона"))
                continue

            idx_start = _ALPHABET_INDEX[start_ch]
            idx_end = _ALPHABET_INDEX[end_ch]
            if idx_start > idx_end:
                errors.append(_err(tok, "Начало диапазона букв стоит позже конца в алфавите"))
                continue

            for idx in range(idx_start, idx_end + 1):
                ch = ALPHABET[idx]
                if ch not in ignored:
                    letters_set.add(ch)
            continue

        ch_norm, err = _normalize_letter_char(tok, case_insensitive=case_insensitive)
        if err or ch_norm is None:
            errors.append(_err(tok, err or "Ожидалась одна русская буква"))
            continue

        if ch_norm not in ignored:
            letters_set.add(ch_norm)

    sorted_letters = sorted(letters_set, key=lambda c: _ALPHABET_INDEX.get(c, 999))
    return {
        "letters": sorted_letters,
        "errors": errors,
    }


def build_classes(
    grades: list[int],
    letters: list[str],
    existing: list[tuple[int, str]] | set[tuple[int, str]] | None = None,
) -> dict[str, Any]:
    """Build class combinations from grades and letters, filtering existing and duplicates."""
    grades = grades or []
    letters = letters or []
    existing_set: set[tuple[int, str]] = set()
    if existing:
        for item in existing:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                existing_set.add((int(item[0]), str(item[1]).strip().upper()))

    seen_pairs: set[tuple[int, str]] = set()
    valid: list[dict[str, Any]] = []
    skipped_existing: list[dict[str, Any]] = []
    duplicates_in_input: list[dict[str, Any]] = []

    for g in grades:
        try:
            grade_int = int(g)
        except (TypeError, ValueError):
            continue
        for l in letters:
            letter_str = str(l).strip().upper()
            pair = (grade_int, letter_str)
            entry = {"grade": grade_int, "letter": letter_str}

            if pair in seen_pairs:
                duplicates_in_input.append(entry)
                continue
            seen_pairs.add(pair)

            if pair in existing_set:
                skipped_existing.append(entry)
                continue

            valid.append(entry)

    sort_key = lambda item: (item["grade"], _ALPHABET_INDEX.get(item["letter"], 999), item["letter"])
    valid.sort(key=sort_key)
    skipped_existing.sort(key=sort_key)
    duplicates_in_input.sort(key=sort_key)

    return {
        "valid": valid,
        "skipped_existing": skipped_existing,
        "duplicates_in_input": duplicates_in_input,
        "errors": [],
        "summary": f"{len(valid)} новых, {len(skipped_existing)} уже есть, {len(duplicates_in_input)} дублей в вводе",
    }

def parse_room_names(text: str) -> dict[str, Any]:
    """Разобрать потоковый ввод кабинетов в имена.

    Диапазоны чисел: «201-208», «с 201 по 208» (границы включены). Списки через
    запятую/пробел. Одиночный токен — любое непустое название (например «Спортзал»).
    Возвращает {"names": [...], "errors": [...]}. Дубликаты внутри ввода не схлопываются
    (это делает верхний уровень с учётом уже существующих в БД).
    """
    names: list[str] = []
    errors: list[dict[str, str]] = []

    if not text or not text.strip():
        return {"names": [], "errors": errors}

    range_re = re.compile(
        r"(?:с\s+\S+\s+по\s+\S+)|(?:\S+\s*-\s*\S+)",
        flags=re.IGNORECASE,
    )
    tokens = _split_tokens(text, range_re)

    for tok in tokens:
        # Формат: "с A по B"
        m_word_range = re.fullmatch(r"с\s+(\S+)\s+по\s+(\S+)", tok, flags=re.IGNORECASE)
        if m_word_range:
            start_val = _parse_int_strict(m_word_range.group(1))
            end_val = _parse_int_strict(m_word_range.group(2))
            if start_val is None or end_val is None:
                errors.append(_err(tok, "Ожидались целые числа >= 1 в диапазоне"))
                continue
            if start_val > end_val:
                errors.append(_err(tok, "Начало диапазона больше конца"))
                continue
            names.extend(str(i) for i in range(start_val, end_val + 1))
            continue

        # Формат: "A-B"
        if "-" in tok:
            parts = tok.split("-")
            if len(parts) != 2:
                errors.append(_err(tok, "Некорректный формат диапазона"))
                continue
            start_val = _parse_int_strict(parts[0])
            end_val = _parse_int_strict(parts[1])
            if start_val is None or end_val is None:
                errors.append(_err(tok, "Ожидались целые числа >= 1 в диапазоне"))
                continue
            if start_val > end_val:
                errors.append(_err(tok, "Начало диапазона больше конца"))
                continue
            names.extend(str(i) for i in range(start_val, end_val + 1))
            continue

        name = tok.strip()
        if not name:
            continue
        names.append(name)

    return {"names": names, "errors": errors}