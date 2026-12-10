# Инвентарь функционала референса

Источник: **REA** (CDP-наблюдение живой страницы `brusnika.oknosoft.ru:2210`,
сборка `v2.1.269`) + MDM-справочники + список классов из `window.$p`.
Код продукта не копировался и не декомпилировался — фиксировались только
**функциональные единицы**: сущности данных, модули, экраны, печатные формы.

## Как получено

| Что | Метод | Результат |
|---|---|---|
| Заголовок и форма входа | DOM | «Вход в систему»: Абонент, Год, Отдел, Провайдер, логин, пароль |
| Модули приложения | `script[src]` + сеть | 9 бандлов (оболочка, доменное ядро, редактор, печать, QR, таблицы) |
| Сущности данных | `Object.keys(window.$p)` | **91** модель верхнего уровня |
| Справочники | `GET /couchdb/mdm/10/common` | 27 классов, 647 объектов |
| Настроки хоста | `_dynamic_patch_` | зона, хост, ключи, `idle_timeout` |

> Примечание о метаданных: `metadata()` у классов референса доступен только
> после инициализации `$p.meta` (происходит при входе). До входа读取 даёт пустой
> список, поэтому синонимы взяты из MDM-потока и из списка строк.

---

## 1. Вход и администрирование

| Функция | Сущности | Статус у нас |
|---|---|---|
| Вход в систему (Абонент / Год / Отдел / Провайдер + логин/пароль) | `CatAbonents`, `CatBranches` | вход есть; выбор абонента/года/отдела — нет |
| Пользователи | `CatUsers`, `CatUsersAcl_objsRow`, `CatUsersSubscribersRow` | частично (логин, роль) |
| Подразделения, роли, права | `CatDivisions`, `CatUsers.acl_objs` | нет ACL |
| Подписки/уведомления | `CatUsers.subscribers` | нет |
| Проекты (группировка заказов) | `CatProjects`, `CatProject_stages`, `CatProject_categories` | нет |

## 2. Справочники номенклатуры

| Функция | Сущности | Статус у нас |
|---|---|---|
| Номенклатура (профили, фурнитура, услуги) | `CatNom`, `CatNom_kinds`, `CatNom_groups`, `CatNom_units` | ✅ есть |
| Единицы измерения и коэффициенты | `CatUnits`, `cat.units` | частично |
| Цены номенклатуры (история) | `CatNom._price[]`, `CatNom_prices_types`, `DocNom_prices_setup` | нет |
| Характеристики изделий | `CatCharacteristics` (+ 8 табулярных: constructions, glasses, cnn_elmnts, specification, …) | частично |
| Спецификации | `CatSpecifications` | нет |
| Изделия/продукты (шаблоны конструкций) | `CatProducts`, `CatProduct_fragments` | нет |
| Параметры производства | `CatProduction_params` (+ colors, templates, furn_params, product_params) | нет |
| Фрагменты и вставки | `CatInsert_bind`, `CatInserts` (+ 4 ТЧ) | частично |

## 3. Расчётная база

| Функция | Сущности | Статус у нас |
|---|---|---|
| Профильные системы/конструкции | `CatProduction_kinds` (+ stages) | частично (`profile_system`) |
| Соединения и примыкания | `CatCnns` (+ cnn_elmnts, sizes, coordinates, priorities) | нет |
| Фурнитура с настройками и ограничениями | `CatFurns` (+ open_tunes, specification, restrictions, attrs_option) | частично |
| Заполнения (стеклопакеты) | `CatInserts`, `cat.glasses` | ✅ есть |
| Цвета и RAL | `CatClrs`, `CatColor_price_groups` | нет |
| Формулы расчёта | `CatFormulas` (+ params) | ✅ интерпретатор есть, правила не заполнены |
| Коэффициенты наценок | `CatMargin_coefficients`, `IregMargin_coefficients` | нет |
| Группы цен | `CatPrice_groups` | частично |
| Скидки и наценки | `CatCharges_discounts` (+ periods, keys, price_groups) | частично |
| Визуализация элементов чертежа | `CatElm_visualization` | нет |
| Схемы отрисовки | `CatScheme_settings`, `DpScheme_settings` | нет |
| Параметры и ключи | `CatParameters_keys`, `CatParams_links`, `CatValues_options` | нет |
| Свойства | `CchProperties`, `CchPredefined_elmnts`, `CatProperty_values` | нет |

## 4. Заказ (главный документ)

| Функция | Сущности | Статус у нас |
|---|---|---|
| Заказ-расчёт: шапка | `DocCalc_order` (27 полей) | ✅ есть (частично) |
| Позиции заказа | `DocCalc_order.production[]` | ✅ есть |
| План производства | `.planning[]` | нет |
| Подзаказы/связанные документы | `.orders[]`, `.links[]` | нет |
| Состав | `.composition[]` | нет |
| Контакты | `.contact_information[]` | нет |
| Доп. свойства | `.extra_fields[]` | нет |
| Статусы доставки | `obj_delivery_state` | нет |
| План-график событий | `DocPlanning_event` | нет |

## 5. Производство и цех

| Функция | Сущности | Статус у нас |
|---|---|---|
| Задания цехам | `DocWork_centers_task` (+ planning, demand, cuts, cutting, set) | нет |
| Рабочие центры | `CatWork_centers` (+ kinds, time_standard) | нет |
| Смены | `CatWork_shifts` (+ work_shift_periodes) | нет |
| Выработка | `DocWork_centers_performance` | нет |
| Раскрой: инвентаризация | `DocInventory_cuts` (+ materials) | нет |
| Сканирование (маркировка) | `DocScaning` | нет |
| Ключи планирования | `CatPlanning_keys` | нет |

## 6. Деньги и расчёты

| Функция | Сущности | Статус у нас |
|---|---|---|
| Расходные кассовые ордера | `DocDebit_cash_order` (+ payment_details) | нет |
| Приходные кассовые ордера | `DocCredit_cash_order` | нет |
| Банковские ордера (дебет/кредит) | `DocDebit_bank_order`, `DocCredit_bank_order` | нет |
| Оплата картой | `DocCredit_card_order` | нет |
| Реализация товаров/услуг | `DocSelling` (+ goods, services) | нет |
| Заявки покупателей | `DpBuyers_order` (+ production, glass_specification, specification, charges, sys_furn, sys_profile) | нет |
| Заказы поставщикам | `DocPurchase`, `DocPurchase_order` | нет |
| Кассы, кассовые статьи | `CatCashboxes`, `CatCash_flow_articles` | нет |
| Валюты и курсы | `CatCurrencies`, `IregCurrency_courses` | нет |
| Контрагенты, договоры, банки | `CatPartners`, `CatContracts`, `CatBanks_qualifier` | нет |
| НДС / режимы налогообложения | поля `vat_consider`, `vat_included` | ✅ расчёт НДС есть, режимы нет |

## 7. Логистика и склад

| Функция | Сущности | Статус у нас |
|---|---|---|
| Склады | `CatStores` | нет |
| Зоны доставки (полигоны) | `CatDelivery_areas` (+ coordinates) | нет |
| Направления доставки | `CatDelivery_directions` (+ composition, coordinates) | нет |
| Инвентаризация товаров | `DocInventory_goods` | нет |

## 8. Клиенты и CRM

| Функция | Сущности | Статус у нас |
|---|---|---|
| Партнёры (юр./физ., контакты) | `CatPartners`, `CatIndividuals`, `CatOrganizations` | нет |
| Источники лидов | `CatLead_src`, `CatLeads` | нет |
| Контактная информация | `CatContact_information_kinds` | нет |
| Настройки выбора по параметрам | `CatChoice_params` | нет |
| Шаблоны | `CatTemplates` | нет |

## 9. Инструменты построителя (мастерские)

| Функция | Сущности | Статус у нас |
|---|---|---|
| Построение размеров | `DpBuilder_size` | частично (геометрия) |
| Раскладка импостов | `DpBuilder_lay_impost` | нет |
| Координаты чертежа | `DpBuilder_coordinates` | нет |
| Цены построителя | `DpBuilder_price` (+ rounding) | нет |
| Перо/текст/линии чертежа | `DpBuilder_pen`, `DpBuilder_text` | нет |
| Схемы настроек | `DpScheme_settings`, `CatScheme_settings` | нет |

## 10. Печать и обмен

| Функция | Модуль | Статус у нас |
|---|---|---|
| Печать заказа (счёт) | `print/CalcOrder/*` | ✅ КП есть |
| Печать спецификации | `print/index.js` | нет |
| Печать стеклопакетов | `print/CalcOrder` | нет |
| QR-код на формах | `qrcodejs` | нет |
| Табличный редактор в печати | `dhtmlx` (SpreadsheetDocument, HandsontableDocument) | нет |
| HTTP-API интеграции | `CatHttp_apis` (+ nom, params) | нет |
| Журнал изменений | `IregLog`, `IregLog_view` | нет |

---

## Сводка по покрытию

| Область | Всего сущностей | Закрыто у нас | Покрытие |
|---|---|---|---|
| Номенклатура и справочники | 16 | 3 | ~19% |
| Расчётная база | 14 | 3 | ~21% |
| Заказ | 8 | 2 | ~25% |
| Производство и цех | 8 | 0 | 0% |
| Деньги и расчёты | 12 | 1 | ~8% |
| Логистика и склад | 4 | 0 | 0% |
| Клиенты и CRM | 5 | 0 | 0% |
| Инструменты построителя | 7 | 1 | ~14% |
| Вход и администрирование | 6 | 1 | ~17% |
| Печать и обмен | 7 | 1 | ~14% |

**Итог: 91 сущность, из них закрыто ~12 (≈13%).**

## Самокритика

Наш продукт — это ядро расчёта (геометрия → спецификация → цена), а вокруг него
у референса полноценная ERP: производство, деньги, логистика, CRM, обмен.
Функционально мы закрыли «калькулятор окон», а не «систему заказа».

Приоритет на догон, с учётом того, что без второго блока первый не проверить:

1. **Печать** (счёт, спецификация, стёкла, QR) — видимый результат заказа.
2. **Дополнения заказа** (план, контакты, статусы, доп. свойства).
3. **Производство** (задания цехам, рабочие центры).
4. **Деньги** (ордера, реализация, покупательские заявки).
5. **Клиенты** (партнёры, организации, физлица).
6. **Логистика** (склады, зоны доставки).
7. **Инструменты построителя** (импост-раскладка, координаты, цвета).
