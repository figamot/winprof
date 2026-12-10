# Функции референса — структура «матрёшкой»

Источники: **REA** (CDP-наблюдение живой страницы, `window.$p`: 91 класс верхнего уровня,
плюс табличные части `*Row`), инструмент чтения `brusnika` (поля 64 классов в зоне 10,
1990 объектов). Код продукта не копировался.

Обозначения: ✅ есть у нас · ◐ частично · ✗ нет.
Уровни вложенности: **1 область → 2 объект → 3 часть → 4 поля/подчасти**.

---

## 1. Вход и администрирование
- **1.1 Вход в систему** — форма: Абонент · Год · Отдел · Провайдер · логин · пароль ◐
  - 1.1.1 Абоненты (`cat.abonents`, 3 шт.): id, name, servers ✗
  - 1.1.2 Филиалы (`cat.branches`, 3 шт.): owner, suffix, lang, direct, mode, organizations, partners, divisions, price_types, keys, servers ✗
- **1.2 Пользователи** (`cat.users`, 21): name, roles, branch, department, acl_objs, subscribers, ids, contact_information ◐
  - 1.2.1 Права доступа (`acl_objs`) ✗
  - 1.2.2 Подписки (`subscribers`) ✗
- **1.3 Подразделения** (`cat.divisions`, 7): parent, keys, extra_fields ✗
- **1.4 Проекты** (`cat.projects`, 36): stages, responsible, finished, acl_objs ✗
  - 1.4.1 Стадии (`cat.project_stages`) ✗
  - 1.4.2 Категории (`cat.project_categories`) ✗

## 2. Номенклатура (что продаём и производим)
- **2.1 Номенклатура** (`cat.nom`, 466): ~50 полей ◐
  - 2.1.1 Группы, виды, единицы: `nom_groups` (1), `nom_kinds` (8), `units` (11), `nom_units` ◐
  - 2.1.2 Параметры раскроя: `saw_width`, `overmeasure`, `cutting_optimization_type`, `double_cut`, `wsnip_min/max`, `rounding_quantity` ✗
  - 2.1.3 Признаки: `is_procedure`, `is_accessory`, `is_service`, `is_pieces` ✗
  - 2.1.4 Цены: `_price` (история по типам цен) ✗
    - 2.1.4.1 Типы цен (`cat.nom_prices_types`, 2): discount_percent, vat_price_included, price_currency ✗
    - 2.1.4.2 Документ установки цен (`doc.nom_prices_setup`) ✗
  - 2.1.5 Единицы хранения и пересчёт: `base_unit`, `storage_unit`, `units` ◐
  - 2.1.6 Визуализация и редактор: `visualization`, `editor` ✗
- **2.2 Цвета и RAL** (`cat.clrs`, 117): ral, clr_str, area_src, composition ✗
  - 2.2.1 Ценовые группы цвета (`cat.color_price_groups`, 5): price_groups, clr_conformity, exclude ✗
  - 2.2.2 Группы цен (`cat.price_groups`, 6) ✗

## 3. Конструкции и изделие (ядро построителя)
- **3.1 Характеристика изделия** (`cat.characteristics`, 280) — главный объект расчёта ◐
  - 3.1.1 Геометрия: x, y, z, s, weight, leading_elm ✓ (частично)
  - 3.1.2 Конструкции (`constructions`) ✗
  - 3.1.3 Координаты контуров (`coordinates`) ✗
  - 3.1.4 Заполнения (`inserts`, `glasses`) ◐
  - 3.1.5 Соединения (`cnn_elmnts`) ✗
  - 3.1.6 Спецификация (`specification`) ✗
  - 3.1.7 Спецификация стёкол (`glass_specification`) ✗
  - 3.1.8 Потребность (`demand`) ✗
  - 3.1.9 Структура (`struct`) ✗
  - 3.1.10 Параметры (`params`) ✗
  - 3.1.11 Дополнительные свойства (`extra_fields`) ✗
- **3.2 Схемы построителя** (`cat.scheme_settings`, 139): fields, sorting, dimensions, resources, selection, conditional_appearance ✗
  - 3.2.1 Настройки схемы (`dp.scheme_settings`) ✗
- **3.3 Производственные параметры** (`cat.production_params`, 6): template, e, c, g, f, flap_pos_by_impost, glass_thickness, furn_level, colors, templates, furn_params, product_params ✗
  - 3.3.1 Вид производства (`cat.production_kinds`, 2): stages ✗
  - 3.3.2 Ключи параметров (`cat.parameters_keys`, 27) ✗

## 4. Соединения, вставки, фурнитура
- **4.1 Соединения** (`cat.cnns`, 56): amin/amax, sd1/sd2, cnn_type, priority, sizes, priorities, coordinates ◐
  - 4.1.1 Область применения (`region`), вариант слоёв (`var_layers`) ✗
- **4.2 Вставки / заполнения** (`cat.inserts`, 112): insert_type, lmin/lmax, hmin/hmax, smin/smax, can_rotate, slave, flipped ◐
  - 4.2.1 Привязка вставок (`cat.insert_bind`, 0) ✗
- **4.3 Фурнитура** (`cat.furns`, 110): flap_weight_max, left_right, is_sliding, side_count, handle_side, open_type ◐
  - 4.3.1 Настройки открывания (`open_tunes`) ✗
  - 4.3.2 Ограничения спецификации (`specification_restrictions`) ✗
  - 4.3.3 Опции атрибутов (`attrs_option`) ✗
- **4.4 Связи параметров** (`cat.params_links`, 6): master, slave, leadings, values, forcibly ✗
- **4.5 Свойства и значения** (`cch.properties`, 78; `cch.predefined_elmnts`, 79; `cat.property_values`, 104): type, mandatory, calculated, use, hide ✗

## 5. Формулы и расчёт
- **5.1 Формулы** (`cat.formulas`, 106): formula (JS), condition_formula, async, jsx, params, template ◐ — интерпретатор есть, правила не перенесены
- **5.2 Визуализация элементов** (`cat.elm_visualization`, 43): svg_path, rotate, offset, side, sketch_view ✗
- **5.3 Наценки и скидки**
  - 5.3.1 Коэффициенты наценки (`ireg.margin_coefficients`, 1): marginality, discount, extra_charge_external ✗
  - 5.3.2 Скидки/наценки (`cat.charges_discounts`, 1): periods, keys, price_groups, application_mode ✗
- **5.4 Валюты** (`cat.currencies`, 3) и курсы (`ireg.currency_courses`, 2): course, multiplicity, period ✗

## 6. Заказ (документ `doc.calc_order`, 3 в зоне 10) — сердце системы
- **6.1 Шапка**: number_doc, date, manager, organization, note, posted, approval, difficult ◐
  - 6.1.1 Суммы: doc_amount, amount_operation, amount_internal, weight ◐
  - 6.1.2 НДС: vat_consider, vat_included ◐
  - 6.1.3 Взаиморасчёты: settlements_course, settlements_multiplicity, extra_charge_external ✗
  - 6.1.4 Доставка: obj_delivery_state ✓ (6 состояний, проверка допустимых значений)
- **6.2 Табличные части**
  - 6.2.1 `production` — позиции изделий ✓
  - 6.2.2 `planning` — план производства ✓ (дата, позиция, мощность)
  - 6.2.3 `orders` — связанные заказы ✓ (номер + примечание)
  - 6.2.4 `composition` — состав ✓ (позиция, количество > 0, примечание)
  - 6.2.5 `links` — связи документов ✓ (номера связанных заказов)
  - 6.2.6 `contact_information` — контакты ✓ (вид + значение)
  - 6.2.7 `extra_fields` — доп. свойства ✓ (имя + значение)
- **6.3 Выпуск**: `doc.work_centers_task` (задания цехам) — см. 8

## 7. Клиенты и контрагенты
- **7.1 Партнёры** (`cat.partners`, 6): is_buyer, is_supplier, inn, kpp, contracts, main_bank_account, primary_contact ✗
  - 7.1.1 Договоры (`cat.contracts`) ✗
  - 7.1.2 Банковские счета (`cat.partner_bank_accounts`) ✗
  - 7.1.3 Контактная информация (`cat.contact_information_kinds`, 31) ✗
- **7.2 Организации** (`cat.organizations`, 2): inn, kpp, accounts, main_bank_account ✗
- **7.3 Физлица** (`cat.individuals`, 1): birth_date, sex, contact_information ✗
- **7.4 Банки** (`cat.banks_qualifier`, 4): swift, correspondent_account, inn ✗
- **7.5 Лиды** (`cat.leads`, 0; `cat.lead_src`, 0) ✗

## 8. Производство и цех
- **8.1 Рабочие центры** (`cat.work_centers`, 1): department, plan_multiplicity, time_standard ✗
  - 8.1.1 Виды центров (`cat.work_center_kinds`, 16) ✗
- **8.2 Смены** (`cat.work_shifts`, 2): work_shift_periodes ✗
- **8.3 Задания цехам** (`doc.work_centers_task`): planning, demand, cuts, cutting, set ✗
- **8.4 Выработка** (`doc.work_centers_performance`): planning ✗
- **8.5 Раскрой-инвентаризация** (`doc.inventory_cuts`): materials ✗
- **8.6 Сканирование маркировки** (`doc.scaning`) ✗
- **8.7 Ключи планирования** (`cat.planning_keys`) ✗
- **8.8 Планирование событий** (`doc.planning_event`): executors, set ✗

## 9. Деньги и расчёты
- **9.1 Кассы** (`cat.cashboxes`, 1): funds_currency ✗
  - 9.1.1 Кассовые статьи (`cat.cash_flow_articles`, 31) ✗
  - 9.1.2 Приходные кассовые ордера (`doc.credit_cash_order`) ✗
  - 9.1.3 Расходные кассовые ордера (`doc.debit_cash_order`) ✗
- **9.2 Банковские ордера**
  - 9.2.1 Дебет (`doc.debit_bank_order`) ✗
  - 9.2.2 Кредит (`doc.credit_bank_order`) ✗
  - 9.2.3 Оплата картой (`doc.credit_card_order`) ✗
  - 9.2.4 Строки платёжных реквизитов (`*PaymentDetailsRow`) ✗
- **9.3 Реализация** (`doc.selling`): goods, services ✗
- **9.4 Закупки** (`doc.purchase`, `doc.purchase_order`): goods, services ✗
- **9.5 Заявки покупателей** (`dp.buyers_order`): production, specification, glass_specification, charges_discounts, sys_furn, sys_profile ✗

## 10. Склад и логистика
- **10.1 Склады** (`cat.stores`, 3): assembly_days, latitude, longitude ✗
- **10.2 Зоны доставки** (`cat.delivery_areas`, 0): coordinates ✗
- **10.3 Направления доставки** (`cat.delivery_directions`, 0): composition, coordinates ✗
- **10.4 Инвентаризация товаров** (`doc.inventory_goods`): goods ✗

## 11. Инструменты построителя (`dp.*`)
- **11.1 Размеры** (`dp.builder_size`) ✗
- **11.2 Раскладка импостов** (`dp.builder_lay_impost`): sizes ✗
- **11.3 Координаты** (`dp.builder_coordinates`): coordinates ✗
- **11.4 Перо и текст чертежа** (`dp.builder_pen`, `dp.builder_text`) ✗
- **11.5 Ценообразование построителя** (`dp.builder_price`): goods, rounding_quantity ✗

## 12. Отчёты, печать, обмен
- **12.1 Печать** ◐ — КП, спецификация, стеклопакеты, QR ✓; отдельной формы «счёт» нет
  - 12.1.1 Спецификация ✓ (все материалы и фурнитура по позициям, итог по строкам)
  - 12.1.2 Стеклопакеты ✓ (площадь, размер створки, стоимость по м²)
  - 12.1.3 QR на формах ✓ (ISO 18004, структура проверяется; уровень коррекции M)
- **12.2 Табличные отчёты** ◐ (CSV для Excel: BOM, «;», десятичная запятая; XLSX — нет)
- **12.3 HTTP-интеграции** (`cat.http_apis`, 0): ✗ не реализовано — нужны внешние адреса и контракты, без них проверить нельзя
- **12.4 Журнал изменений** ✓ (вход, неудачный вход, заказ, разделы, импорт, пользователи; только для администратора)

## Блок 13: Построитель и визуализация

- **13.1 Раскладка импостов** ✓ (splitEvenly, splitBySizes, layImposts, layImpostsRecursive, buildConstruction)
- **13.2 Визуализация элементов** ✓ (SVG-пути из cat.elm_visualization, рендер ручек/петель/маркеров)
- **13.3 Интеграция в geometry.js** ✓ (impostTree параметр, обратная совместимость)
- **13.4 Интеграция в svg.js** ✓ (отрисовка ручек через visElements)
- **13.5 Координаты чертежа** ✗ (cat.characteristics.coordinates не загружены)
- **13.6 Схемы настроек** ✗ (cat.scheme_settings не загружены)

---

## Итоги

| Уровень | Количество |
|---|---|
| Областей верхнего уровня | 12 |
| Классов верхнего уровня (`$p`) | 91 |
| Классов с данными в зоне 10 | 64 (1990 объектов) |
| Пустых классов в зоне 10 | 27 |
| Полей у крупнейших документов | `cat.nom` ~50, `doc.calc_order` ~28, `cat.characteristics` ~24 |

**Наше покрытие: 12 из 91 верхнеуровневой сущности (~13%).** По полям — ещё ниже:
у нас есть часть `calc_order` и часть `characteristics`; табличные части почти все отсутствуют.

## Поправки к предыдущему инвентарю

В прошлом отчёте проценты покрытия по областям были **грубыми оценками**, а не измерением.
Ниже фактические поправки:
- Перечень из `$p` включал табличные части (`*Row`) и пустые классы; в матрёшке они разнесены по владельцам.
- Классы `cat.leads`, `cat.delivery_*`, `cat.http_apis`, `cat.products`, `cat.specifications` существуют, но пусты в зоне 10 — их функции описаны по имени и полям, без данных.
- Синонимы по-русски для большинства классов не получены: метаданные (`metadata()`) инициализируются только после входа. Названия в матрёшке — наши, по смыслу полей.

## Что дальше

Предлагаю идти по уровням матрёшки сверху вниз, начиная с **6 (заказ)** — он замыкает всё остальное:
сначала табличные части заказа (`planning`, `composition`, `links`, `contact_information`),
затем печать (блок 12.1), потом клиенты (7).

Сказать «го» — начинаю с блока 6.
