#!/usr/bin/env python3
"""
Собрать файл импорта базы материалов «ОкнаПрофи» из выгрузки Foton.

На вход — ZIP (или распакованная папка) «Номенклатура_Foton_с_фото.zip»:
XLSX с листом «Foton», список фото и папка «Фото». На выходе — JSON
формата `oknaprofi-materials` со всеми материалами листа «Foton»,
их характеристиками, фотографиями и привязкой к системе.

Что и куда переносится:

  Артикул            → mat_items.code
  Наименование       → mat_items.name
  Тип материала      → группа: Профиль → «Профили», Заполнение →
                       «Заполнения», Уплотнитель → «Уплотнители»,
                       Комплектующие → «Комплектующие» (новая группа)
  Цена за ед., руб.  → price_cents (в копейках), price_unit по единице
  Ед. изм.           → шт → pcs, м → m, м² → m2
  Ширина, мм         → характеристика «Ширина» (мм)
  Масса, кг          → у заполнений «Вес заполнения» (кг/м², по нему
                       считается вес створки), у остальных — новая
                       характеристика «Масса» (кг)
  Роль               → notes материала (в карточке), вместе с пометкой Foton
  Файл фото          → mat_item_photos (главное фото материала)

Все материалы привязываются к системе «Безрамное остекление»
(system_items). Импорт идемпотентен по коду материала: повторный запуск
импортёра обновит те же записи, а не создаст дубли.

Запуск:
  python scripts/foton-xlsx-to-bundle.py --zip "путь/Номенклатура_Foton_с_фото.zip" \\
      --out data/foton-materials-bundle.json
  node scripts/import-foton.mjs

Нужны openpyxl и Pillow (только для этой подготовки данных; само
приложение работает без сторонних зависимостей).
"""

import argparse
import base64
import io
import json
import os
import re
import sys
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

try:
    import openpyxl
    from PIL import Image
except ImportError as e:  # pragma: no cover - подсказка для человека
    sys.exit(f"нужны openpyxl и Pillow: {e}")

# ─── Постоянные идентификаторы справочников «ОкнаПрофи» ────────────────
NAMESPACE = uuid.UUID("6ba7b811-9dad-11d1-80b4-00c04fd430c8")
SHIRINA_ATTR = "faa710f2-6240-4b90-8884-5318fce33e46"   # «Ширина», мм
VES_ATTR = "7c1f4a52-9b3e-4d18-8a6c-2e5f0b9d4c71"        # «Вес заполнения», кг/м²
MASSA_ATTR = str(uuid.uuid5(NAMESPACE, "oknaprofi:attr:massa"))

GROUP_BY_TYPE = {
    "Профиль": "mg-profiles",
    "Заполнение": "mg-glazing",
    "Уплотнитель": "mg-seals",
    "Комплектующие": "mg-komplektuyushchie",
}
KOMPLEKT_GROUP = {
    "id": "mg-komplektuyushchie",
    "code": "komplektuyushchie",
    "name": "Комплектующие",
    "sorting": 500,
    "note": "Из номенклатуры Foton",
}
MASSA_ATTR_ROW = {
    "id": MASSA_ATTR,
    "code": "massa",
    "name": "Масса",
    "name_norm": "масса",
    "group_id": "grp-material",
    "value_type": "number",
    "unit": "kg",
    "min_value": None,
    "max_value": None,
    "precision": 3,
    "options": None,
    "is_required": 0,
    "is_key": 0,
    "note": "Масса единицы материала из номенклатуры Foton, кг.",
}

UNIT_TO_CODE = {"шт": "pcs", "м": "m", "м²": "m2"}
PHOTO_MIME = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}

# Заголовки листа «Foton» → поля строки.
HEADERS = {
    "Артикул": "art",
    "Наименование": "name",
    "Тип материала": "type",
    "Роль": "role",
    "Цена за ед., руб.": "price",
    "Ед. изм.": "unit",
    "Ширина, мм": "width",
    "Высота, мм": "height",
    "Масса, кг": "mass",
    "Файл фото": "photo",
}


def norm_header(v):
    return re.sub(r"\s+", " ", str(v or "").replace("\u00a0", " ")).strip()


def clean(v):
    if v is None:
        return None
    s = str(v).strip()
    return s if s else None


def num(v):
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    n = float(v)
    return n


def cents(v):
    """Рубли → целые копейки, половина вверх (как toCents в приложении)."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    d = Decimal(str(v)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return int(d * 100)


def item_id(code):
    return str(uuid.uuid5(NAMESPACE, f"oknaprofi:foton:item:{code}"))


def photo_id(item, code):
    return str(uuid.uuid5(NAMESPACE, f"oknaprofi:foton:photo:{item}:{code}"))


def find_photo(photo_dir, filename):
    """Имя из XLSX может отличаться регистром/пробелами — ищем по папке."""
    direct = os.path.join(photo_dir, filename)
    if os.path.exists(direct):
        return direct
    target = filename.casefold()
    for name in os.listdir(photo_dir):
        if name.casefold() == target:
            return os.path.join(photo_dir, name)
    return None


def find_source(src_dir):
    """Вернуть (xlsx, photo_dir) из распакованной папки."""
    xlsx = None
    photo_dir = None
    for name in os.listdir(src_dir):
        p = os.path.join(src_dir, name)
        if name.lower().endswith(".xlsx") and os.path.isfile(p):
            xlsx = p
        elif os.path.isdir(p) and name.casefold() == "фото":
            photo_dir = p
    if not xlsx:
        raise SystemExit(f"в папке нет XLSX: {src_dir}")
    if not photo_dir:
        raise SystemExit(f"в папке нет каталога «Фото»: {src_dir}")
    return xlsx, photo_dir


def read_rows(xlsx, sheet_name):
    wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=True)
    if sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        rows = list(ws.iter_rows(values_only=True))
        header = [norm_header(v) for v in rows[0]]
        cols = {}
        for h, name in HEADERS.items():
            if h not in header:
                raise SystemExit(f"в листе «{sheet_name}» нет колонки «{h}»")
            cols[name] = header.index(h)
        out = []
        for raw in rows[1:]:
            if not any(v not in (None, "") for v in raw):
                continue
            out.append({name: raw[idx] if idx < len(raw) else None
                        for name, idx in cols.items()})
        return out
    raise SystemExit(f"в книге нет листа «{sheet_name}»; есть: {wb.sheetnames}")


def build(src_dir, system_id, created_by):
    xlsx, photo_dir = find_source(src_dir)
    raw_rows = read_rows(xlsx, "Foton")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

    items, values, photos, links = [], [], [], []
    seen_codes = set()
    counts = {"rows": 0, "items": 0, "photos": 0, "values": 0, "with_price": 0,
              "with_width": 0, "with_mass": 0, "with_role": 0}

    for r in raw_rows:
        counts["rows"] += 1
        code = clean(r.get("art"))
        name = clean(r.get("name"))
        type_name = clean(r.get("type"))
        role = clean(r.get("role"))
        if not code or not name or not type_name:
            raise SystemExit(f"строка {counts['rows'] + 1}: нет артикула/наименования/типа")
        if code in seen_codes:
            raise SystemExit(f"артикул повторяется в листе Foton: {code}")
        seen_codes.add(code)
        if type_name not in GROUP_BY_TYPE:
            raise SystemExit(f"неизвестный тип материала «{type_name}» у «{code}»")
        unit_raw = clean(r.get("unit"))
        unit = UNIT_TO_CODE.get(unit_raw)
        if not unit:
            raise SystemExit(f"неизвестная единица «{unit_raw}» у «{code}»")

        iid = item_id(code)
        price_cents = cents(r.get("price"))
        width = num(r.get("width"))
        mass = num(r.get("mass"))
        note = "Foton" + (f"; роль: {role}" if role else "")

        items.append({
            "id": iid,
            "code": code,
            "name": name,
            "group_id": GROUP_BY_TYPE[type_name],
            "unit": unit,
            "price_cents": price_cents,
            "price_unit": unit,
            "note": note,
            "is_active": 1,
            "legacy_ref": None,
            "legacy_class": None,
            "created_at": now,
            "updated_at": now,
        })
        links.append({"system_id": system_id, "item_id": iid})

        if price_cents is not None:
            counts["with_price"] += 1
        if width is not None:
            counts["with_width"] += 1
            values.append({"item_id": iid, "attr_id": SHIRINA_ATTR,
                           "value_num": width, "value_text": None, "value_bool": None})
        if mass is not None:
            counts["with_mass"] += 1
            # У заполнений масса — на квадратный метр; по «Весу заполнения»
            # конструктор считает вес створки и подбирает фурнитуру.
            attr = VES_ATTR if type_name == "Заполнение" else MASSA_ATTR
            values.append({"item_id": iid, "attr_id": attr,
                           "value_num": mass, "value_text": None, "value_bool": None})
        if role:
            counts["with_role"] += 1

        photo_name = clean(r.get("photo"))
        if not photo_name:
            continue
        path = find_photo(photo_dir, photo_name)
        if not path:
            raise SystemExit(f"нет файла фото «{photo_name}» у «{code}»")
        with open(path, "rb") as f:
            blob = f.read()
        with Image.open(io.BytesIO(blob)) as im:
            fmt = (im.format or "").upper()
            w, h = im.size
            im.verify()
        mime = PHOTO_MIME.get(fmt)
        if not mime:
            raise SystemExit(f"фото «{photo_name}» не JPEG/PNG/WebP: {fmt}")
        photos.append({
            "id": photo_id(iid, code),
            "item_id": iid,
            "mime": mime,
            "name": photo_name,
            "width": w,
            "height": h,
            "size_bytes": len(blob),
            "data": base64.b64encode(blob).decode("ascii"),
            "sorting": 10,
            "created_at": now,
            "created_by": created_by,
        })
        counts["photos"] += 1

    counts["items"] = len(items)
    counts["values"] = len(values)
    counts["system_items"] = len(links)
    counts["mass_attr"] = MASSA_ATTR
    return {
        "format": "oknaprofi-materials",
        "version": 1,
        "exportedAt": now,
        "app": "ОкнаПрофи",
        "source": "Номенклатура_Foton_с_фото.zip (лист «Foton»)",
        "counts": counts,
        "data": {
            "systems": [],
            "mat_groups": [KOMPLEKT_GROUP],
            "mat_units": [],
            "mat_attr_groups": [],
            "mat_attrs": [{**MASSA_ATTR_ROW, "created_at": now, "updated_at": now}],
            "mat_attr_aliases": [],
            "mat_items": items,
            "mat_values": values,
            "system_items": links,
            "mat_item_photos": photos,
        },
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--zip", help="ZIP с номенклатурой Foton")
    ap.add_argument("--src", help="распакованная папка (вместо --zip)")
    ap.add_argument("--out", default="data/foton-materials-bundle.json")
    ap.add_argument("--system", default="bezramnoe-osteklenie",
                    help="id системы в базе «ОкнаПрофи»")
    ap.add_argument("--created-by", default="admin")
    args = ap.parse_args()
    if not args.zip and not args.src:
        ap.error("нужен --zip или --src")

    with tempfile.TemporaryDirectory(prefix="foton-") as tmp:
        if args.zip:
            with zipfile.ZipFile(args.zip) as z:
                z.extractall(tmp)
            src_dir = tmp
        else:
            src_dir = args.src
        bundle = build(src_dir, args.system, args.created_by)

    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="") as f:
        json.dump(bundle, f, ensure_ascii=False, indent=1)
    c = bundle["counts"]
    print(f"файл: {out}")
    print(f"строк: {c['rows']}, материалов: {c['items']}, фото: {c['photos']}, "
          f"характеристик: {c['values']}, привязок: {c['system_items']}")
    print(f"с ценой: {c['with_price']}, с шириной: {c['with_width']}, "
          f"с массой: {c['with_mass']}, с ролью: {c['with_role']}")
    print(f"система: {args.system}; новая характеристика «Масса» (кг): {c['mass_attr']}")


if __name__ == "__main__":
    main()
