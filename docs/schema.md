# Схема базы данных школы (единственный источник правды; DDL — backend/db.py init_db)

Каждая школа — отдельный файл SQLite (.school). DDL создаёт init_db; ниже схема
в терминах приложения. Известные расхождения doc ⇄ DDL зафиксированы в конце —
НЕ править молча: это решение владельца данных (контракт ввода потока классов
— docs/spec-class-input.md).

## settings
key/value: название школы, study_days (список учебных дней, JSON-строка),
max_lessons_1 (1-12), max_lessons_2 (0 = второй смены нет), shift2_start
(nullable: номер урока 1-й смены для стыка со 2-й).

## classes
id, grade (параллель 1-11), letter, shift (1/2), size (small/standard/big,
default standard), homeroom_room_id (nullable, для младших классов).

## rooms
id, name, capacity (small/standard/big), room_type (default standard),
subject_profile (nullable), preferred_teacher (nullable), notes (nullable).

## subjects / teachers
subjects: id, name, short_name, color (для UI, nullable).
teachers: id, name, note.

## teacher_subjects / teacher_off / teacher_rooms
teacher_subjects: teacher, subject (кто что умеет вести).
teacher_off: teacher, day, lesson (недоступность построчно; весь день = все уроки дня).
teacher_rooms: teacher, room (закрепление, допускается несколько).

## groups
id, class_id, name ("Группа 1"). Класс без групп = целый класс.

## plan
grade, subject_id, hours_per_week, has_groups (yes/no): учебный план параллели.

## loads
id, subject_id, teacher_id (nullable), hours, source (plan/extra), note,
pair_mode (ok/never/required).

## load_targets
load, class_id, group_id (nullable). Строк несколько, если урок общий на
несколько классов (объединённая физра).

## subject_rules
subject_a, subject_b, rule (not_adjacent, not_same_day, ok_double). Таблица
пустая, заполнится в неделю 3.

## lessons
id, load_id, day, lesson_no (то же поле в коде/старых схемах зовут slot — одно
и то же), room_id (nullable: если пусто, берётся закреплённый кабинет),
pair_id (nullable, для двойных: два часа = две связанные строки).

## Расхождения doc ⇄ DDL (зафиксированы; менять только по решению владельца)
1. lessons: init_db создаёт lesson_no/pair_id; миграция _ensure_lessons_schema
   (api_schedule.py) ожидает {id, load_id, day, slot, room_id} и при переносе
   старого файла НЕ переносит pair_id (молча теряется). Свежий файл и
   мигрированный расходятся по pair_id.
2. rooms: schema.md исторически описывала specialization/physical_group; DDL
   создаёт room_type/subject_profile/preferred_teacher/notes. physical_group в
   DDL отсутствует.
3. Дефолты расписания — единственная точка правды backend.db DEFAULT_*; зеркало
   window.__gridMeta в ui/core_ui.js (грузится первым). Менять в обоих местах.
