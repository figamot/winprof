-- ============================================================================
--  Удаление справочников MDM.
--
--  Все нужные данные перенесены в базу номенклатуры материалов
--  (mat_items / mat_values, миграция 009), конструктор читает их оттуда.
--  Справочники референса (cat.*, cch.*, ireg.*, raw.*) больше не нужны.
--
--  DROP IF EXISTS — чтобы миграция проходила и на базе, где таблицы уже
--  удалены вручную, и на чистой базе, где их создала миграция 006.
-- ============================================================================

-- Справочники (cat.*)
DROP TABLE IF EXISTS cat_abonents;
DROP TABLE IF EXISTS cat_banks_qualifier;
DROP TABLE IF EXISTS cat_branches;
DROP TABLE IF EXISTS cat_cash_flow_articles;
DROP TABLE IF EXISTS cat_cashboxes;
DROP TABLE IF EXISTS cat_charges_discounts;
DROP TABLE IF EXISTS cat_characteristics;
DROP TABLE IF EXISTS cat_choice_params;
DROP TABLE IF EXISTS cat_clrs;
DROP TABLE IF EXISTS cat_cnns;
DROP TABLE IF EXISTS cat_color_price_groups;
DROP TABLE IF EXISTS cat_contact_information_kinds;
DROP TABLE IF EXISTS cat_countries;
DROP TABLE IF EXISTS cat_currencies;
DROP TABLE IF EXISTS cat_delivery_areas;
DROP TABLE IF EXISTS cat_delivery_directions;
DROP TABLE IF EXISTS cat_destinations;
DROP TABLE IF EXISTS cat_divisions;
DROP TABLE IF EXISTS cat_elm_visualization;
DROP TABLE IF EXISTS cat_formulas;
DROP TABLE IF EXISTS cat_furns;
DROP TABLE IF EXISTS cat_http_apis;
DROP TABLE IF EXISTS cat_individuals;
DROP TABLE IF EXISTS cat_insert_bind;
DROP TABLE IF EXISTS cat_inserts;
DROP TABLE IF EXISTS cat_lead_src;
DROP TABLE IF EXISTS cat_leads;
DROP TABLE IF EXISTS cat_margin_coefficients;
DROP TABLE IF EXISTS cat_meta_ids;
DROP TABLE IF EXISTS cat_nom;
DROP TABLE IF EXISTS cat_nom_groups;
DROP TABLE IF EXISTS cat_nom_kinds;
DROP TABLE IF EXISTS cat_nom_prices_types;
DROP TABLE IF EXISTS cat_organizations;
DROP TABLE IF EXISTS cat_parameters_keys;
DROP TABLE IF EXISTS cat_params_links;
DROP TABLE IF EXISTS cat_partners;
DROP TABLE IF EXISTS cat_price_groups;
DROP TABLE IF EXISTS cat_product_fragments;
DROP TABLE IF EXISTS cat_production_kinds;
DROP TABLE IF EXISTS cat_production_params;
DROP TABLE IF EXISTS cat_products;
DROP TABLE IF EXISTS cat_project_categories;
DROP TABLE IF EXISTS cat_project_stages;
DROP TABLE IF EXISTS cat_projects;
DROP TABLE IF EXISTS cat_property_values;
DROP TABLE IF EXISTS cat_property_values_hierarchy;
DROP TABLE IF EXISTS cat_scheme_settings;
DROP TABLE IF EXISTS cat_specifications;
DROP TABLE IF EXISTS cat_stores;
DROP TABLE IF EXISTS cat_supplier_restrictions;
DROP TABLE IF EXISTS cat_templates;
DROP TABLE IF EXISTS cat_units;
DROP TABLE IF EXISTS cat_users;
DROP TABLE IF EXISTS cat_values_options;
DROP TABLE IF EXISTS cat_work_center_kinds;
DROP TABLE IF EXISTS cat_work_centers;
DROP TABLE IF EXISTS cat_work_shifts;

-- Свойства (cch.*)
DROP TABLE IF EXISTS cch_predefined_elmnts;
DROP TABLE IF EXISTS cch_properties;

-- Регистры (ireg.*)
DROP TABLE IF EXISTS ireg_currency_courses;
DROP TABLE IF EXISTS ireg_margin_coefficients;

-- Сырые данные референса (raw.*)
DROP TABLE IF EXISTS raw_cat_cert_ppk;
