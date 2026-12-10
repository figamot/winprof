-- Полная схема БД «ОкнаПрофи» — функциональный двойник референса
-- 64 класса, 605 полей, адаптация под SQLite
-- Миграция 006: полная схема

-- ============================================================================
-- СПРАВОЧНИКИ (cat.*)
-- ============================================================================

-- Абоненты (мультитенантность)
CREATE TABLE IF NOT EXISTS cat_abonents (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    no_mdm INTEGER DEFAULT 0,
    servers TEXT -- JSON
);

-- Отделы/филиалы
CREATE TABLE IF NOT EXISTS cat_branches (
    ref TEXT PRIMARY KEY,
    owner TEXT REFERENCES cat_abonents(ref),
    parent TEXT REFERENCES cat_branches(ref),
    name TEXT NOT NULL,
    suffix TEXT,
    lang TEXT DEFAULT 'ru',
    direct INTEGER DEFAULT 0,
    use_mode INTEGER DEFAULT 1,
    mode TEXT,
    no_mdm INTEGER DEFAULT 0,
    no_partners INTEGER DEFAULT 0,
    no_divisions INTEGER DEFAULT 0,
    organizations TEXT, -- JSON array of refs
    partners TEXT, -- JSON array of refs
    divisions TEXT, -- JSON array of refs
    price_types TEXT, -- JSON
    keys TEXT, -- JSON
    extra_fields TEXT, -- JSON
    servers TEXT -- JSON
);

-- Пользователи
CREATE TABLE IF NOT EXISTS cat_users (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    invalid INTEGER DEFAULT 0,
    ancillary INTEGER DEFAULT 0,
    user_ib_uid TEXT,
    extra_fields TEXT, -- JSON
    contact_information TEXT, -- JSON
    acl_objs TEXT, -- JSON
    ids TEXT, -- JSON
    subscribers TEXT, -- JSON
    prefix TEXT,
    push_only INTEGER DEFAULT 0,
    roles TEXT, -- JSON array
    latin TEXT,
    direct INTEGER DEFAULT 0,
    branch TEXT REFERENCES cat_branches(ref),
    suffix TEXT,
    department TEXT REFERENCES cat_divisions(ref)
);

-- Подразделения
CREATE TABLE IF NOT EXISTS cat_divisions (
    ref TEXT PRIMARY KEY,
    parent TEXT REFERENCES cat_divisions(ref),
    name TEXT NOT NULL,
    id TEXT UNIQUE,
    sorting_field REAL DEFAULT 0,
    extra_fields TEXT, -- JSON
    keys TEXT -- JSON
);

-- Проекты
CREATE TABLE IF NOT EXISTS cat_projects (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    parent TEXT REFERENCES cat_projects(ref),
    is_folder INTEGER DEFAULT 0,
    stages TEXT, -- JSON
    acl_objs TEXT, -- JSON
    extra_fields TEXT, -- JSON
    finished INTEGER DEFAULT 0,
    responsible TEXT REFERENCES cat_users(ref)
);

-- Категории проектов
CREATE TABLE IF NOT EXISTS cat_project_categories (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT
);

-- Этапы проектов
CREATE TABLE IF NOT EXISTS cat_project_stages (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT
);

-- Номенклатура
CREATE TABLE IF NOT EXISTS cat_nom (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    name_full TEXT,
    article TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_nom(ref),
    base_unit TEXT REFERENCES cat_units(ref),
    storage_unit TEXT REFERENCES cat_units(ref),
    nom_kind TEXT REFERENCES cat_nom_kinds(ref),
    vat_rate REAL DEFAULT 0,
    captured INTEGER DEFAULT 0,
    extra_fields TEXT, -- JSON
    demand TEXT, -- JSON
    elm_type TEXT,
    len REAL,
    width REAL,
    thickness REAL,
    sizefurn REAL,
    sizefaltz REAL,
    arc_elongation REAL,
    alp1 REAL,
    complete_list_sorting REAL,
    density REAL,
    volume REAL,
    loss_factor REAL,
    saw_width REAL,
    overmeasure REAL,
    cutting_optimization_type TEXT,
    double_cut INTEGER DEFAULT 0,
    wsnip_min REAL,
    wsnip_max REAL,
    is_procedure INTEGER DEFAULT 0,
    is_accessory INTEGER DEFAULT 0,
    is_service INTEGER DEFAULT 0,
    rounding_quantity REAL,
    is_pieces INTEGER DEFAULT 0,
    sizeb REAL,
    packing TEXT,
    szc TEXT,
    clr TEXT REFERENCES cat_clrs(ref),
    _price TEXT, -- JSON array of prices
    units TEXT -- JSON
);

-- Виды номенклатуры
CREATE TABLE IF NOT EXISTS cat_nom_kinds (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_nom_kinds(ref),
    nom_type TEXT,
    dnom TEXT,
    dcharacteristic TEXT,
    captured INTEGER DEFAULT 0
);

-- Группы номенклатуры
CREATE TABLE IF NOT EXISTS cat_nom_groups (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_nom_groups(ref),
    vat_rate REAL DEFAULT 0,
    captured INTEGER DEFAULT 0
);

-- Единицы измерения
CREATE TABLE IF NOT EXISTS cat_units (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    name_full TEXT,
    international_short TEXT
);

-- Типы цен номенклатуры
CREATE TABLE IF NOT EXISTS cat_nom_prices_types (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    price_currency TEXT REFERENCES cat_currencies(ref),
    discount_percent REAL DEFAULT 0,
    vat_price_included INTEGER DEFAULT 0,
    rounding_in_a_big_way INTEGER DEFAULT 0
);

-- Группы цен
CREATE TABLE IF NOT EXISTS cat_price_groups (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    captured INTEGER DEFAULT 0
);

-- Цвета
CREATE TABLE IF NOT EXISTS cat_clrs (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_clrs(ref),
    ral TEXT,
    clr_str TEXT,
    area_src TEXT,
    composition TEXT -- JSON
);

-- Группы цен цветов
CREATE TABLE IF NOT EXISTS cat_color_price_groups (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    color_price_group_destination TEXT,
    mode TEXT,
    hide_composite INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    price_groups TEXT, -- JSON
    clr_conformity TEXT, -- JSON
    exclude TEXT -- JSON
);

-- Вставки (заполнения)
CREATE TABLE IF NOT EXISTS cat_inserts (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_inserts(ref),
    insert_type TEXT,
    clr TEXT REFERENCES cat_clrs(ref),
    lmin REAL, lmax REAL,
    hmin REAL, hmax REAL,
    smin REAL, smax REAL,
    for_direct_profile_only INTEGER DEFAULT 0,
    ahmin REAL, ahmax REAL,
    priority REAL DEFAULT 0,
    mmin REAL, mmax REAL,
    can_rotate INTEGER DEFAULT 0,
    sizeb REAL,
    clr_group TEXT REFERENCES cat_color_price_groups(ref),
    is_order_row INTEGER DEFAULT 0,
    available INTEGER DEFAULT 1,
    slave INTEGER DEFAULT 0,
    region INTEGER,
    lay_split_types TEXT,
    flipped INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    specification TEXT, -- JSON
    selection_params TEXT, -- JSON
    product_params TEXT, -- JSON
    inserts TEXT, -- JSON
    split_type TEXT,
    links TEXT -- JSON
);

-- Привязка вставок
CREATE TABLE IF NOT EXISTS cat_insert_bind (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Фурнитура
CREATE TABLE IF NOT EXISTS cat_furns (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_furns(ref),
    flap_weight_max REAL,
    left_right TEXT,
    is_set INTEGER DEFAULT 0,
    is_sliding INTEGER DEFAULT 0,
    side_count INTEGER,
    handle_side TEXT,
    open_type TEXT,
    applying TEXT, -- JSON
    direction TEXT,
    captured INTEGER DEFAULT 0,
    open_tunes TEXT, -- JSON
    specification TEXT, -- JSON
    selection_params TEXT, -- JSON
    specification_restrictions TEXT, -- JSON
    attrs_option TEXT, -- JSON
    furn_set TEXT REFERENCES cat_furns(ref),
    clr_group TEXT REFERENCES cat_color_price_groups(ref),
    formula TEXT REFERENCES cat_formulas(ref),
    note TEXT
);

-- Соединения
CREATE TABLE IF NOT EXISTS cat_cnns (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    priority REAL DEFAULT 0,
    amin REAL, amax REAL,
    sd1 REAL, sd2 REAL,
    sz REAL, szz REAL,
    cnn_type TEXT,
    ahmin REAL, ahmax REAL,
    lmin REAL, lmax REAL,
    tmin REAL, tmax REAL,
    var_layers INTEGER DEFAULT 0,
    for_direct_profile_only INTEGER DEFAULT 0,
    art1vert TEXT,
    art1glass TEXT,
    art2glass TEXT,
    applying TEXT, -- JSON
    region INTEGER,
    captured INTEGER DEFAULT 0,
    specification TEXT, -- JSON
    cnn_elmnts TEXT, -- JSON
    selection_params TEXT, -- JSON
    sizes TEXT, -- JSON
    priorities TEXT, -- JSON
    coordinates TEXT, -- JSON
    note TEXT
);

-- Характеристики изделий
CREATE TABLE IF NOT EXISTS cat_characteristics (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    clr TEXT REFERENCES cat_clrs(ref),
    _deleted INTEGER DEFAULT 0,
    owner TEXT REFERENCES cat_nom(ref),
    x REAL DEFAULT 0, y REAL DEFAULT 0, z REAL DEFAULT 0,
    s REAL DEFAULT 0,
    weight REAL DEFAULT 0,
    product INTEGER DEFAULT 0,
    leading_elm INTEGER DEFAULT 0,
    obj_delivery_state TEXT,
    -- Тяжёлые табулярные части (JSON)
    constructions TEXT,
    coordinates TEXT,
    inserts TEXT,
    params TEXT,
    cnn_elmnts TEXT,
    glass_specification TEXT,
    glasses TEXT,
    specification TEXT,
    demand TEXT,
    struct TEXT,
    extra_fields TEXT
);

-- Параметры производства
CREATE TABLE IF NOT EXISTS cat_production_params (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_production_params(ref),
    default_clr TEXT REFERENCES cat_clrs(ref),
    clr_group TEXT REFERENCES cat_color_price_groups(ref),
    template INTEGER DEFAULT 0,
    flap_pos_by_impost INTEGER DEFAULT 0,
    flap_weight_max INTEGER DEFAULT 0,
    jx REAL DEFAULT 0, e REAL DEFAULT 0, c REAL DEFAULT 0,
    g REAL DEFAULT 0, f REAL DEFAULT 0,
    check_static INTEGER DEFAULT 0,
    show_flipped INTEGER DEFAULT 0,
    show_ii INTEGER DEFAULT 0,
    show_long_short INTEGER DEFAULT 0,
    glass_thickness REAL DEFAULT 0,
    furn_level INTEGER DEFAULT 0,
    lock_flap_order INTEGER DEFAULT 0,
    sketch_view TEXT,
    note TEXT,
    sticking_l REAL DEFAULT 0,
    captured INTEGER DEFAULT 0,
    elmnts TEXT, -- JSON
    production TEXT, -- JSON
    product_params TEXT, -- JSON
    furn_params TEXT, -- JSON
    params TEXT, -- JSON
    colors TEXT, -- JSON
    extra_fields TEXT, -- JSON
    templates TEXT, -- JSON
    color_price_groups TEXT, -- JSON
    clr_conformity TEXT, -- JSON
    production_kind TEXT REFERENCES cat_production_kinds(ref)
);

-- Виды производства
CREATE TABLE IF NOT EXISTS cat_production_kinds (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stages TEXT -- JSON
);

-- Формулы расчёта
CREATE TABLE IF NOT EXISTS cat_formulas (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_formulas(ref),
    formula TEXT,
    condition_formula TEXT,
    template INTEGER DEFAULT 0,
    sorting_field REAL DEFAULT 0,
    async INTEGER DEFAULT 0,
    disabled INTEGER DEFAULT 0,
    context INTEGER DEFAULT 0,
    jsx INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    params TEXT, -- JSON
    predefined_name TEXT,
    leading_formula TEXT REFERENCES cat_formulas(ref)
);

-- Настройки схем
CREATE TABLE IF NOT EXISTS cat_scheme_settings (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    obj TEXT, -- привязка к объекту метаданных
    date_from TEXT,
    date_till TEXT,
    user TEXT,
    order_num REAL DEFAULT 0,
    fields TEXT, -- JSON
    sorting TEXT, -- JSON
    dimensions TEXT, -- JSON
    resources TEXT, -- JSON
    selection TEXT, -- JSON
    composition TEXT, -- JSON
    conditional_appearance TEXT, -- JSON
    params TEXT -- JSON
);

-- Визуализация элементов
CREATE TABLE IF NOT EXISTS cat_elm_visualization (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    predefined_name TEXT,
    svg_path TEXT,
    rotate REAL DEFAULT 0,
    offset REAL DEFAULT 0,
    side TEXT,
    elm_side INTEGER DEFAULT 0,
    cx REAL DEFAULT 0,
    cy REAL DEFAULT 0,
    angle_hor REAL DEFAULT 0,
    priority REAL DEFAULT 0,
    mode INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    sketch_view TEXT, -- JSON
    params TEXT -- JSON
);

-- Назначения
CREATE TABLE IF NOT EXISTS cat_destinations (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_destinations(ref),
    extra_fields TEXT, -- JSON
    extra_properties TEXT, -- JSON
    predefined_name TEXT
);

-- Свойства характеристик
CREATE TABLE IF NOT EXISTS cch_properties (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT,
    caption TEXT,
    shown INTEGER DEFAULT 1,
    available INTEGER DEFAULT 1,
    mandatory INTEGER DEFAULT 0,
    include_to_name INTEGER DEFAULT 0,
    include_to_description INTEGER DEFAULT 0,
    is_extra_property INTEGER DEFAULT 0,
    calculated TEXT REFERENCES cat_formulas(ref),
    showcalc INTEGER DEFAULT 0,
    inheritance INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    applying TEXT, -- JSON
    use_mode TEXT, -- JSON
    hide TEXT, -- JSON
    type TEXT, -- JSON {types:[], digits:, fraction:, is_ref:}
    list INTEGER DEFAULT 0,
    sorting_field REAL DEFAULT 0,
    deposit TEXT,
    editor TEXT,
    tooltip TEXT,
    conserve INTEGER DEFAULT 0,
    note TEXT
);

-- Предопределённые элементы
CREATE TABLE IF NOT EXISTS cch_predefined_elmnts (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT,
    synonym TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cch_predefined_elmnts(ref),
    type TEXT,
    value TEXT,
    elmnts TEXT, -- JSON
    list TEXT,
    captured INTEGER DEFAULT 0
);

-- Значения свойств
CREATE TABLE IF NOT EXISTS cat_property_values (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT REFERENCES cch_properties(ref),
    parent TEXT REFERENCES cat_property_values(ref),
    is_folder INTEGER DEFAULT 0,
    heft REAL DEFAULT 0,
    css TEXT,
    captured INTEGER DEFAULT 0,
    sorting_field REAL DEFAULT 0
);

-- Иерархия значений свойств
CREATE TABLE IF NOT EXISTS cat_property_values_hierarchy (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT REFERENCES cch_properties(ref),
    parent TEXT REFERENCES cat_property_values_hierarchy(ref),
    heft REAL DEFAULT 0,
    sorting_field REAL DEFAULT 0
);

-- Ключи параметров
CREATE TABLE IF NOT EXISTS cat_parameters_keys (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_parameters_keys(ref),
    priority REAL DEFAULT 0,
    sorting_field REAL DEFAULT 0,
    captured INTEGER DEFAULT 0,
    applying TEXT,
    params TEXT -- JSON
);

-- Связи параметров
CREATE TABLE IF NOT EXISTS cat_params_links (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_params_links(ref),
    master TEXT REFERENCES cch_properties(ref),
    slave TEXT REFERENCES cch_properties(ref),
    hide INTEGER DEFAULT 0,
    use_master INTEGER DEFAULT 0,
    captured INTEGER DEFAULT 0,
    leadings TEXT, -- JSON
    "values" TEXT, -- JSON
    forcibly INTEGER DEFAULT 0
);

-- Опции значений
CREATE TABLE IF NOT EXISTS cat_values_options (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Шаблоны
CREATE TABLE IF NOT EXISTS cat_templates (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Параметры выбора
CREATE TABLE IF NOT EXISTS cat_choice_params (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Продукты (шаблоны конструкций)
CREATE TABLE IF NOT EXISTS cat_products (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Фрагменты продуктов
CREATE TABLE IF NOT EXISTS cat_product_fragments (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Спецификации
CREATE TABLE IF NOT EXISTS cat_specifications (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Ограничения поставщиков
CREATE TABLE IF NOT EXISTS cat_supplier_restrictions (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Коэффициенты наценок (справочник)
CREATE TABLE IF NOT EXISTS cat_margin_coefficients (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- ID метаданных
CREATE TABLE IF NOT EXISTS cat_meta_ids (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent TEXT REFERENCES cat_meta_ids(ref),
    full_moniker TEXT
);

-- Страны
CREATE TABLE IF NOT EXISTS cat_countries (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    name_full TEXT,
    predefined_name TEXT,
    alpha2 TEXT,
    alpha3 TEXT
);

-- Валюты
CREATE TABLE IF NOT EXISTS cat_currencies (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    name_full TEXT,
    extra_charge REAL DEFAULT 0,
    parameters_russian_recipe TEXT
);

-- Кассы
CREATE TABLE IF NOT EXISTS cat_cashboxes (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    owner TEXT REFERENCES cat_divisions(ref),
    funds_currency TEXT REFERENCES cat_currencies(ref)
);

-- Статьи движения денег
CREATE TABLE IF NOT EXISTS cat_cash_flow_articles (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_cash_flow_articles(ref),
    sorting_field REAL DEFAULT 0,
    predefined_name TEXT
);

-- Скидки/наценки
CREATE TABLE IF NOT EXISTS cat_charges_discounts (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_charges_discounts(ref),
    price_type TEXT REFERENCES cat_nom_prices_types(ref),
    sorting_field REAL DEFAULT 0,
    application_mode TEXT,
    periods TEXT, -- JSON
    keys TEXT, -- JSON
    price_groups TEXT -- JSON
);

-- Виды контактной информации
CREATE TABLE IF NOT EXISTS cat_contact_information_kinds (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    predefined_name TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_contact_information_kinds(ref),
    mandatory_fields TEXT, -- JSON
    type TEXT
);

-- Партнёры
CREATE TABLE IF NOT EXISTS cat_partners (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    name_full TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_partners(ref),
    individual_legal TEXT,
    main_contract TEXT,
    identification_document TEXT,
    is_buyer INTEGER DEFAULT 0,
    is_supplier INTEGER DEFAULT 0,
    contact_information TEXT, -- JSON
    extra_fields TEXT, -- JSON
    contracts TEXT, -- JSON
    inn TEXT,
    kpp TEXT,
    main_bank_account TEXT,
    buyer_main_manager TEXT REFERENCES cat_users(ref),
    primary_contact TEXT,
    invalid INTEGER DEFAULT 0
);

-- Организации
CREATE TABLE IF NOT EXISTS cat_organizations (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_organizations(ref),
    prefix TEXT,
    individual_legal TEXT,
    inn TEXT,
    kpp TEXT,
    certificate_date_issue TEXT,
    captured INTEGER DEFAULT 0,
    contact_information TEXT, -- JSON
    extra_fields TEXT, -- JSON
    main_bank_account TEXT,
    accounts TEXT -- JSON
);

-- Физлица
CREATE TABLE IF NOT EXISTS cat_individuals (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    predefined_name TEXT,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_individuals(ref),
    birth_date TEXT,
    sex TEXT,
    captured INTEGER DEFAULT 0,
    contact_information TEXT -- JSON
);

-- Лиды
CREATE TABLE IF NOT EXISTS cat_leads (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Источники лидов
CREATE TABLE IF NOT EXISTS cat_lead_src (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Банки
CREATE TABLE IF NOT EXISTS cat_banks_qualifier (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_banks_qualifier(ref),
    activity_ceased INTEGER DEFAULT 0,
    correspondent_account TEXT,
    city TEXT,
    swift TEXT,
    inn TEXT
);

-- Рабочие центры
CREATE TABLE IF NOT EXISTS cat_work_centers (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_work_centers(ref),
    department TEXT REFERENCES cat_divisions(ref),
    plan_multiplicity REAL DEFAULT 1,
    work_center_kinds TEXT, -- JSON
    extra_fields TEXT, -- JSON
    time_standard TEXT -- JSON
);

-- Виды рабочих центров
CREATE TABLE IF NOT EXISTS cat_work_center_kinds (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    applying TEXT, -- JSON
    available INTEGER DEFAULT 1
);

-- Смены
CREATE TABLE IF NOT EXISTS cat_work_shifts (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    predefined_name TEXT,
    work_shift_periodes TEXT -- JSON
);

-- Склады
CREATE TABLE IF NOT EXISTS cat_stores (
    ref TEXT PRIMARY KEY,
    id TEXT UNIQUE,
    name TEXT NOT NULL,
    is_folder INTEGER DEFAULT 0,
    parent TEXT REFERENCES cat_stores(ref),
    assembly_days INTEGER DEFAULT 0,
    extra_fields TEXT, -- JSON
    latitude REAL,
    longitude REAL
);

-- Зоны доставки
CREATE TABLE IF NOT EXISTS cat_delivery_areas (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- Направления доставки
CREATE TABLE IF NOT EXISTS cat_delivery_directions (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- HTTP API интеграции
CREATE TABLE IF NOT EXISTS cat_http_apis (
    ref TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

-- ============================================================================
-- ДОКУМЕНТЫ (doc.*)
-- ============================================================================

-- Заказ-расчёт (уже существует в migration 001, расширяем)
-- Добавляем недостающие поля через ALTER TABLE в отдельной миграции

-- ============================================================================
-- РЕГИСТРЫ (ireg.*)
-- ============================================================================

-- Курсы валют
CREATE TABLE IF NOT EXISTS ireg_currency_courses (
    ref TEXT PRIMARY KEY,
    currency TEXT REFERENCES cat_currencies(ref),
    course REAL DEFAULT 1,
    multiplicity REAL DEFAULT 1,
    period TEXT
);

-- Коэффициенты наценок (регистр)
CREATE TABLE IF NOT EXISTS ireg_margin_coefficients (
    ref TEXT PRIMARY KEY,
    marginality REAL DEFAULT 0,
    marginality_min REAL DEFAULT 0,
    marginality_internal REAL DEFAULT 0,
    price_type_first_cost TEXT REFERENCES cat_nom_prices_types(ref),
    extra_charge_external REAL DEFAULT 0,
    discount_external REAL DEFAULT 0,
    discount REAL DEFAULT 0
);

-- ============================================================================
-- СЫРЫЕ ДАННЫЕ (raw.*)
-- ============================================================================

-- Сертификаты PPK
CREATE TABLE IF NOT EXISTS raw_cat_cert_ppk (
    ref TEXT PRIMARY KEY,
    data TEXT
);
