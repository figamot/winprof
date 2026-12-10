# Функции построителя референса и план реализации в ОкнаПрофи

## Архитектура построителя референса

Построитель в референсе — это набор JavaScript-функций (`$p.brusnika.*`), которые:
1. Читают данные из `cat.characteristics` (координаты, конструкции, спецификация)
2. Генерируют SVG-эскизы, HTML-шаблоны для печати
3. Рассчитывают содержимое продукции (профили, стёкла, фурнитура)

### Ключевые функции (из cat.formulas)

| Функция | Назначение | Статус в ОкнаПрофи |
|---------|------------|-------------------|
| `doc_sketch` | Генерация эскиза изделия (SVG + HTML) | ◐ SVG есть, HTML нет |
| `doc_production_content` | Содержимое продукции (профили, стёкла, армирование) | ✗ |
| `doc_product_content` | Информация по одной продукции | ✗ |
| `doc_furn_products` | Фурнитура по изделиям | ✗ |
| `doc_glasses_info` | Стеклопакеты по продукции | ✗ |
| `doc_folds_info` | Створки по продукции | ✗ |
| `doc_seals_info` | Уплотнители по продукции | ✗ |
| `doc_mortgages_info` | Закладные по продукции | ✗ |
| `doc_fixing_elements_info` | Крепёжные элементы | ✗ |
| `doc_lkm_elements_info` | ЛКМ (лакокрасочные материалы) | ✗ |
| `doc_equipment` | Комплектация | ✗ |
| `doc_cutting_pvh_product` | Резка ПВХ профиля | ✗ |
| `furn_dictionary` | Словарь фурнитуры по характеристике | ✗ |
| `doc_glasses_grouping` | Группировка стеклопакетов | ✗ |
| `scale_svg` | Масштабирование SVG | ✗ |

### Вспомогательные функции

| Функция | Назначение |
|---------|------------|
| `doc_createElement` | Создание DOM-элемента из HTML |
| `doc_copyElement` | Копирование DOM-элемента |
| `doc_getElementById` | Поиск элемента по ID |
| `doc_templates` | Загрузка HTML-шаблона |
| `doc_templates_text` | Загрузка текстового шаблона |
| `doc_put_templates` | Вставка шаблонов в документ |
| `doc_apply_print_data` | Применение данных к шаблону |
| `product_description` | Описание продукции |

## План реализации в ОкнаПрофи

### Этап 1: Парсинг характеристик (приоритет)

Создать модуль `src/core/characteristicParser.js`:

```javascript
// Вход: characteristic из БД (с coordinates, constructions, specification, glasses)
// Выход: структурированные данные для построителя

export function parseCharacteristic(char) {
  return {
    profiles: extractProfiles(char),      // профили рамы, створки, импосты
    glasses: extractGlasses(char),         // стеклопакеты
    hardware: extractHardware(char),       // фурнитура
    shtapiks: extractShtapiks(char),       // штапики
    arms: extractArms(char),              // армирование
    seals: extractSeals(char),            // уплотнители
    fixings: extractFixings(char),        // крепёж
    dimensions: extractDimensions(char),  // размеры
  };
}
```

### Этап 2: Генерация эскиза

Расширить `src/render/svg.js`:
- Использовать готовый SVG из `characteristic.svg` если доступен
- Иначе генерировать через `computeDrawingCoordinates` + `coordinatesToSvg`
- Добавить масштабирование SVG

### Этап 3: Спецификация по характеристике

Расширить `src/core/specification.js`:
- Добавить функцию `buildSpecificationFromCharacteristic(char, catalog)`
- Читать элементы из `char.specification[]` вместо расчёта из геометрии
- Группировать по типам (профиль, стекло, фурнитура, штапик)

### Этап 4: Печатные формы

Расширить `src/print/documents.js`:
- Добавить HTML-шаблоны (или использовать PDF напрямую)
- Генерация эскиза с размерами
- Таблица профилей, стёкол, фурнитуры

## Данные, необходимые для работы

Для полноценной работы построителя нужны вложенные массивы `cat.characteristics`:
- `constructions[]` — конструкции (рама, створка, импост)
- `coordinates[]` — координаты элементов чертежа
- `specification[]` — спецификация материалов
- `glasses[]` — стеклопакеты
- `cnn_elmnts[]` — соединения элементов

Эти данные загружаются через `get_object` по ref характеристики.
