/**
 * Построитель запросов к официальному trade API PoE2 (trade2).
 *
 * Функциональный порт TradeQueryBuilder из _research/pob2-mcp/src/services/
 * tradeQueryBuilder.ts в удобные для нас чистые функции (копирование разрешено
 * автором исследования). Сокеты/линки выброшены — в PoE2 их нет.
 *
 * Две главные точки входа:
 *  - buildTradeQuery(filterы) → JSON-запрос для POST /api/trade2/search/{league}
 *  - modsToStatFilters(modTexts) → stat-фильтры из модов предмета
 *    (маппинг текст→stat id через псевдо-статы trade и явные известные id).
 */

import { parseItemText } from './parse.js';
import { httpJson } from './http.js';
import { resolveLeague } from './trade.js';
import { matchModsToStatFilters } from './trade.js';
import { ruToEnBase, ruToEnName, translateRuModLine } from './ruLocale.js';

// ─── Типы запроса trade2 ────────────────────────────────────────────────────

export interface StatFilter {
  id: string;
  disabled?: boolean;
  value?: { min?: number; max?: number };
}

export interface StatFilterGroup {
  type: 'and' | 'or' | 'count' | 'weight';
  /** Для type='count'/'weight'. */
  value?: number;
  filters: StatFilter[];
}

export interface TradeQueryFilters {
  type_filters?: { filters?: Record<string, { option?: string; min?: number; max?: number }> };
  trade_filters?: { filters?: Record<string, { option?: string; min?: number; max?: number }> };
  /** Группа обороны/урона trade2: ar, ev, es, dps, pdps, edps (живой /api/trade2/data/filters). */
  equipment_filters?: { filters?: Record<string, { min?: number; max?: number }> };
}

export interface TradeQueryPayload {
  query: {
    status: { option: 'available' | 'online' | 'onlineleague' | 'any' };
    name?: string;
    type?: string;
    term?: string;
    filters?: TradeQueryFilters;
    stats?: StatFilterGroup[];
  };
  sort?: Record<string, 'asc' | 'desc'>;
  /**
   * Служебное поле (НЕ отправляется в trade2 — вырезается в searchTradeQuery):
   * true — RU-база успешно канонизирована в EN; false — RU-база осталась сырой
   * (словарь промахнулся); отсутствует — RU не было / baseType не задан.
   */
  baseTypeResolved?: boolean;
  /**
   * Метаданные каталочного RU-матчера (B-01): сколько реальных стат-модов
   * замапилось в query.stats (mapped) и сколько было распознано (attempted).
   * НЕ отправляется в trade2 — вырезается в searchTradeQuery.
   */
  _match?: { mode: 'catalog' | 'manual'; mapped: number; attempted: number; unmatched?: string[]; degraded?: boolean };
}

/** Высокоуровневые фильтры для сборки запроса. */
export interface TradeQueryInput {
  name?: string;
  /** Базовый тип или категория ('ring', 'boots', 'staff', ...). */
  type?: string;
  term?: string;
  online?: 'available' | 'online' | 'onlineleague' | 'any';
  rarity?: 'normal' | 'magic' | 'rare' | 'unique';
  itemLevelMin?: number;
  priceMin?: number;
  priceMax?: number;
  /** Оборонные фильтры (equipment_filters). */
  armourMin?: number;
  armourMax?: number;
  evasionMin?: number;
  evasionMax?: number;
  esMin?: number;
  esMax?: number;
  /** DPS-фильтры (equipment_filters). */
  dpsMin?: number;
  dpsMax?: number;
  pdpsMin?: number;
  pdpsMax?: number;
  edpsMin?: number;
  edpsMax?: number;
  /** Готовые stat-фильтры (id+min/max) — добавляются группой 'and'. */
  stats?: Array<{ id: string; min?: number; max?: number }>;
  sort?: 'price_asc' | 'price_desc';
}

/** Маппинг коротких категорий → опции trade2 type_filters.category. */
export const TRADE_CATEGORY_MAP: Record<string, string> = {
  boots: 'armour.boots',
  gloves: 'armour.gloves',
  helmet: 'armour.helmet',
  helmetes: 'armour.helmet',
  'body armour': 'armour.chest',
  'body armours': 'armour.chest',
  chest: 'armour.chest',
  shield: 'armour.shield',
  quiver: 'armour.quiver',
  ring: 'accessory.ring',
  rings: 'accessory.ring',
  amulet: 'accessory.amulet',
  amulets: 'accessory.amulet',
  belt: 'accessory.belt',
  belts: 'accessory.belt',
  jewel: 'jewel',
  flask: 'flask',
  flasks: 'flask',
  // W4-4: добавлены по живому /api/trade2/data/filters (30.10.2026).
  charm: 'flask.charm',
  charms: 'flask.charm',
  life_flask: 'flask.life',
  mana_flask: 'flask.mana',
  spear: 'weapon.spear',
  flail: 'weapon.flail',
  focus: 'armour.focus',
  buckler: 'armour.buckler',
  bow: 'weapon.bow',
  crossbow: 'weapon.crossbow',
  claw: 'weapon.claw',
  dagger: 'weapon.dagger',
  wand: 'weapon.wand',
  staff: 'weapon.staff',
  'warstaff': 'weapon.warstaff',
  sceptre: 'weapon.sceptre',
  mace: 'weapon.mace',
  'one hand sword': 'weapon.onesword',
  'two hand sword': 'weapon.twosword',
  'one hand axe': 'weapon.oneaxe',
  'two hand axe': 'weapon.twoaxe',
  'one hand mace': 'weapon.onemace',
  'two hand mace': 'weapon.twomace',
  'one hand club': 'weapon.oneclub',
  'two hand club': 'weapon.twoclub',
  quarterstaff: 'weapon.warstaff',
  talisman: 'weapon.talisman',
  rod: 'weapon.rod',
};

/**
 * Собрать готовый JSON-запрос trade2 из высокоуровневых фильтров.
 */
export function buildTradeQuery(input: TradeQueryInput): TradeQueryPayload {
  const query: TradeQueryPayload['query'] = {
    status: { option: input.online ?? 'available' },
    filters: {},
  };

  if (input.name) query.name = input.name;
  if (input.term) query.term = input.term;
  if (input.type) {
    const category = TRADE_CATEGORY_MAP[input.type.toLowerCase()];
    if (category) {
      query.filters!.type_filters = {
        filters: { category: { option: category } },
      };
    } else {
      query.type = input.type;
    }
  }

  const tf: Record<string, { option?: string; min?: number; max?: number }> = {};
  if (input.rarity) tf.rarity = { option: input.rarity };
  if (input.itemLevelMin != null) tf.ilvl = { min: input.itemLevelMin };
  const trf: Record<string, { option?: string; min?: number; max?: number }> = {};
  if (input.priceMin != null || input.priceMax != null) {
    trf.price = { min: input.priceMin, max: input.priceMax };
  }
  if (Object.keys(trf).length) query.filters!.trade_filters = { filters: trf };

  // ВАЖНО (trade2 PoE2, проверено живым GET /api/trade2/data/filters 24.10.2026):
  // групп weapon_filters и armour_filters НЕ СУЩЕСТВУЕТ → 400 "Unknown filter
  // group". ВСЕ числовые фильтры предмета живут в equipment_filters:
  // damage, aps, crit, dps, pdps, edps, ar, ev, es, ward, block, spirit, ...
  // В type_filters остаются только category, rarity, ilvl, quality.
  const ef: Record<string, { min?: number; max?: number }> = {};
  if (input.armourMin != null || input.armourMax != null) ef.ar = { min: input.armourMin, max: input.armourMax };
  if (input.evasionMin != null || input.evasionMax != null) ef.ev = { min: input.evasionMin, max: input.evasionMax };
  if (input.esMin != null || input.esMax != null) ef.es = { min: input.esMin, max: input.esMax };
  if (input.dpsMin != null || input.dpsMax != null) ef.dps = { min: input.dpsMin, max: input.dpsMax };
  if (input.pdpsMin != null || input.pdpsMax != null) ef.pdps = { min: input.pdpsMin, max: input.pdpsMax };
  if (input.edpsMin != null || input.edpsMax != null) ef.edps = { min: input.edpsMin, max: input.edpsMax };
  if (Object.keys(ef).length) query.filters!.equipment_filters = { filters: ef };

  if (Object.keys(tf).length) query.filters!.type_filters = { filters: { ...tf, ...(query.filters!.type_filters?.filters ?? {}) } };

  if (input.stats?.length) {
    query.stats = [
      {
        type: 'and',
        filters: input.stats.map((s) => ({ id: s.id, value: { min: s.min, max: s.max } })),
      },
    ];
  }

  const payload: TradeQueryPayload = { query };
  if (input.sort === 'price_desc') payload.sort = { price: 'desc' };
  else payload.sort = { price: 'asc' };
  return payload;
}

// ─── Маппинг «текст мода → stat id trade2» ──────────────────────────────────

/**
 * Известные stat-id официального trade API PoE2 (pseudo-статы для итоговых
 * значений + явные хэши популярных модов). Пополнение по мере сбора.
 * Строки-паттерны: '#' — число.
 *
 * Все explicit-id ниже проверены живыми запросами trade2 (патч 0.5,
 * лига Forbidden Rites) через /api/trade2/data/stats и POST /search.
 * Для weapon-модов (локальные "increased Physical Damage", "Attack Speed (Local)",
 * flat phys) id зависит от домена — выбор через opts.weapon.
 */
export const MOD_TEXT_TO_STAT: Array<{
  pattern: RegExp;
  id: string | ((ctx: { weapon: boolean; armourSlot: boolean }) => string);
  label: string;
}> = [
  // Плоские значения → pseudo-итоги (порядок важен: сначала flat, потом процентные).
  // W4-4: RU-формулировки добавлены (фикстуры parse/gearscore-тестов: «к максимуму
  // жизни/здоровья», «к сопротивлению огню/холоду/молнии/хаосу», «к броне», «к духу», …).
  // Живые запросы 30.10.2026 (Forbidden Rites) показали: pseudo_total_armour/
  // evasion_rating/spirit НЕ существуют в /api/trade2/data/stats → HTTP 400.
  // Замены: evasion/armour flat → явные explicit-id, local-вариант на армор-слотах
  // (база уже включает локал; на jewelry — глобальный id); Spirit → stat_3981240776
  // (10000 листингов body+amulet; stat_2704225257 = 0 живых — мёртвый дубль-текст).
  { pattern: /\d+ to maximum Life|\d+ к максимуму (?:жизни|здоровья)/, id: 'pseudo.pseudo_total_life', label: 'Life (flat)' },
  { pattern: /\d+ to (?:maximum )?Energy Shield|\d+ к максимуму энергетического щита/, id: 'pseudo.pseudo_total_energy_shield', label: 'Energy Shield (flat)' },
  { pattern: /to (?:Armour|Armour Rating)|к броне/, id: (c) => (c.armourSlot ? 'explicit.stat_3484657501' : 'explicit.stat_809229260'), label: 'Armour' },
  { pattern: /to (?:Evasion Rating|Evasion)|к (?:рейтингу )?уклонени(?:я|ю)/, id: (c) => (c.armourSlot ? 'explicit.stat_53045048' : 'explicit.stat_2144192055'), label: 'Evasion' },
  { pattern: /to Fire Resistance|к сопротивлению огню/, id: 'pseudo.pseudo_total_fire_resistance', label: 'Fire Res' },
  { pattern: /to Cold Resistance|к сопротивлению холоду/, id: 'pseudo.pseudo_total_cold_resistance', label: 'Cold Res' },
  { pattern: /to Lightning Resistance|к сопротивлению молнии/, id: 'pseudo.pseudo_total_lightning_resistance', label: 'Lightning Res' },
  { pattern: /to Chaos Resistance|к сопротивлению хаосу/, id: 'pseudo.pseudo_total_chaos_resistance', label: 'Chaos Res' },
  { pattern: /to all Elemental Resistances|ко всем (?:стихийным )?сопротивлениям/, id: 'pseudo.pseudo_total_elemental_resistance', label: 'All Ele Res' },
  { pattern: /\+?\d+ (?:to Spirit|к духу)/, id: 'explicit.stat_3981240776', label: 'Spirit' },
  { pattern: /to Strength|к силе/, id: 'pseudo.pseudo_total_strength', label: 'Strength' },
  { pattern: /to Dexterity|к ловкости/, id: 'pseudo.pseudo_total_dexterity', label: 'Dexterity' },
  { pattern: /to Intelligence|к интеллекту/, id: 'pseudo.pseudo_total_intelligence', label: 'Intelligence' },
  // Проценты/урон/скорость — явные explicit-id (проверены живыми запросами).
  { pattern: /% increased (?:maximum )?Energy Shield|% (?:увеличение|повышение) (?:максимального )?энергетического щита/, id: 'explicit.stat_2482852589', label: 'Energy Shield %' },
  // W4-4 «движение»: MS-мод отсутствовал → фильтра нет. stat_2250533757 живой
  // (ботинки Forbidden Rites = 10000 листингов, проверено 30.10.2026).
  { pattern: /% increased Movement Speed|% (?:повышение|увеличение) скорости передвижения/, id: 'explicit.stat_2250533757', label: 'Movement Speed' },
  { pattern: /Adds [\d.]+ to [\d.]+ Physical Damage to Attacks/, id: 'explicit.stat_3032590688', label: 'Flat Phys (Attacks)' },
  { pattern: /Adds [\d.]+ to [\d.]+ Physical Damage/, id: (c) => (c.weapon ? 'explicit.stat_1940865751' : 'explicit.stat_3032590688'), label: 'Flat Phys' },
  { pattern: /% increased Attack Speed|% повышение скорости атаки/, id: (c) => (c.weapon ? 'explicit.stat_210067635' : 'explicit.stat_681332047'), label: 'Attack Speed' },
  { pattern: /% increased Physical Damage/, id: (c) => (c.weapon ? 'explicit.stat_1509134228' : ''), label: 'Physical Damage %' },
  { pattern: /% increased Critical Damage Bonus|% увеличение бонуса к критическому урону(?! от чар)/, id: 'explicit.stat_3556824919', label: 'Critical Damage Bonus %' },
  // №763 (live-тест 26.11): spell-дамаг и крит-бонус от чар — id из офлайн-каталога
  // core (matchStatsBulk, source=offline). Live-проверка 26.11 Forbidden Rites:
  // каждый id даёт 10000 листингов по сапфирам; AND всех 4 модов «Колючий
  // блеск» → total=52, min 300 divine. Без них query.stats=0 → 10000 мусора = 1 exalt.
  { pattern: /% increased Critical Spell Damage Bonus|% увеличение бонуса к критическому урону от чар/, id: 'explicit.stat_274716455', label: 'Critical Spell Damage Bonus %' },
  { pattern: /% increased Spell Damage(?! from|%)/, id: 'explicit.stat_2974417149', label: 'Spell Damage %' },
  { pattern: /% increased Critical Hit Chance|% повышение шанса критического удара/, id: 'explicit.stat_587431675', label: 'Critical Hit Chance %' },
  // W4-4 №763: RU-клиент в query.stats попадает только после перевода строки
  // мода в EN — матчинг по RU-тексту не доводится до translate (см.
  // buildTradeQueryFromItem: translateRuModLine ДО MOD_TEXT_TO_STAT).
  { pattern: /% increased Cold Damage|% увеличение холодового урона/, id: 'explicit.stat_3291658075', label: 'Cold Damage %' },
  { pattern: /% increased Skill Speed/, id: 'explicit.stat_970213192', label: 'Skill Speed %' },
  { pattern: /Gain additional Stun Threshold equal to [\d.]+% of maximum Energy Shield/, id: 'explicit.stat_416040624', label: 'Stun Threshold from ES' },
  // №696 P2-8: rarity — RU-канон mods_ru.json «повышение редкости найденных
  // предметов» / «увеличение редкости находимых (на карте) предметов».
  { pattern: /% increased Rarity of Items found|% (?:повышение|увеличение) редкости (?:найденных|находимых)(?: на карте)? предметов/, id: 'explicit.stat_3917489142', label: 'Rarity' },
];

/**
 * Собрать stat-фильтры из модов предмета: каждой распознанной группе —
 * минимальное значение, взятое из этого предмета (минус допуск).
 */
export function modsToStatFilters(
  modTexts: string[],
  opts: { tolerance?: number; weapon?: boolean; armourSlot?: boolean } = {},
): Array<{ id: string; min?: number; max?: number; label?: string; value?: number }> {
  const tol = opts.tolerance ?? 0; // 0..: насколько ниже значения предмета искать
  const ctx = { weapon: opts.weapon ?? false, armourSlot: opts.armourSlot ?? false };
  const out = new Map<string, { id: string; min: number; label: string; value: number }>();
  for (const text of modTexts) {
    const num = /([+-]?\d+(?:\.\d+)?)/.exec(text);
    if (!num) continue;
    const value = parseFloat(num[1]);
    if (Number.isNaN(value)) continue;
    for (const entry of MOD_TEXT_TO_STAT) {
      if (entry.pattern.test(text)) {
        const id = typeof entry.id === 'function' ? entry.id(ctx) : entry.id;
        if (id && value > 0) {
          const prev = out.get(id);
          const min = Math.max(0, Math.round(value - tol));
          if (!prev || min > prev.min) out.set(id, { id, min, label: entry.label, value });
        }
        break;
      }
    }
  }
  return [...out.values()].map((e) => ({ id: e.id, min: e.min, label: e.label, value: e.value }));
}

// ─── AutoSelect-lite: опции автозаполнения из клир-текста ─────────────────────

/** Явное переопределение одного стата по имени (паттерн Sidekick AutoSelectPreferences). */
export interface ItemStatOverride {
  /**
   * Имя стата. Матчинг по нормализованному тексту (lowercase, без
   * не-буквенно-цифровых символов) против:
   *  - ключей numeric-фильтров и их алиасов: ar/armour, ev/evasion,
   *    es/energy shield, dps/total dps, pdps/physical dps, edps/elemental dps;
   *  - label-ов таблицы MOD_TEXT_TO_STAT ('Fire Res', 'Life (flat)', 'Spirit', ...);
   *  - готовых stat-id ('pseudo.pseudo_total_life', 'explicit.stat_...').
   */
  name: string;
  /** Явный минимум — имеет ПРИОРИТЕТ над tolerance-нормализацией. */
  min?: number;
  /** Явный максимум (для stat-модов; для ar/ev/es/dps — max numeric-фильтра). */
  max?: number;
  /** true — убрать фильтр из запроса совсем. */
  disabled?: boolean;
}

export interface BuildTradeQueryFromItemOptions {
  /**
   * Легаси-допуск: абсолютный вычет из значения каждого распознанного мода
   * (min = value − tolerance). Оставлен для совместимости; при заданном
   * tolerance процентная нормализация модов НЕ применяется.
   */
  tolerance?: number;
  priceMax?: number;
  /**
   * Процентный допуск вниз (AutoSelect-lite,Sidekick normalizeBy): автозаполненные
   * минимумы считаются как floor(value × (100 − tolerancePct)/100).
   * Диапазон 0..50, по умолчанию 20 → фактор 0.8 (прежний хардкод для ar/ev/es;
   * dps/pdps/edps сохраняют исторически больший допуск: фактор − 0.1, т.е. 0.7
   * по умолчанию). Применяется к ar/ev/es/dps всегда; к stat-модам — когда
   * задан явно (иначе моды остаются с точным значением, как раньше).
   */
  tolerancePct?: number;
  /**
   * Явные min/max по имени стата — второй режим AutoSelect-lite (Sidekick
   * issue #1005 исправлен заранее: оба режима совместимы — сначала применяется
   * override, поверх — автозаполнение всего остального).
   */
  statOverrides?: ItemStatOverride[];
}

/** Нормализация имени для матчинга: lowercase, только [a-z0-9]. */
function normStatName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Алиасы numeric-фильтров → ключ equipment_filters. */
const NUMERIC_FILTER_KEYS: Record<string, 'ar' | 'ev' | 'es' | 'dps' | 'pdps' | 'edps'> = {
  ar: 'ar', armour: 'ar', armor: 'ar', armourrating: 'ar',
  ev: 'ev', evasion: 'ev', evasionrating: 'ev',
  es: 'es', energyshield: 'es', maximumenergyshield: 'es',
  dps: 'dps', totaldps: 'dps',
  pdps: 'pdps', physicaldps: 'pdps',
  edps: 'edps', elementaldps: 'edps',
};

/**
 * Собрать trade-запрос из клир-текста предмета: базовый тип/категория,
 * рейтинги защиты/урона как числовые фильтры (equipment_filters), моды как
 * stat-фильтры. Режимы AutoSelect-lite:
 *  1) нормализация: min = floor(value × (100 − tolerancePct)/100);
 *  2) явные statOverrides по имени (приоритет над нормализацией).
 */
export function buildTradeQueryFromItem(itemText: string, opts: BuildTradeQueryFromItemOptions = {}): TradeQueryPayload {
  const parsed = parseItemText(itemText);
  const input: TradeQueryInput = {};

  // №620: RU-клиент Ctrl+C отдаёт кириллические name/baseType, trade2 принимает
  // только EN («Unknown item base type»). Канонизируем офлайн-словарём руЛокали
  // ДО query.type; EN-входы не содержат кириллицу и проходят без изменений.
  // Промах словаря — прежнее поведение (сырая база), флаг baseTypeResolved=false.
  const isRu = (s: string) => /[\u0400-\u04FF]/.test(s);

  if (parsed.name && parsed.rarity === 'Unique') {
    input.name = isRu(parsed.name) ? (ruToEnName(parsed.name) || parsed.name) : parsed.name;
  }
  let ruBaseKeptRaw = false;
  if (parsed.baseType) {
    if (isRu(parsed.baseType)) {
      const en = ruToEnBase(parsed.baseType);
      if (en) input.type = en;
      else { input.type = parsed.baseType; ruBaseKeptRaw = true; }
    } else {
      input.type = parsed.baseType;
    }
  }

  // Автозаполнение numeric-фильтров: процентная нормализация вместо хардкода.
  const tolPct = Math.min(Math.max(opts.tolerancePct ?? 20, 0), 50);
  const defFactor = (100 - tolPct) / 100;
  // dps-фильтры исторически имели допуск 0.7 против 0.8 у защитных — сохраняем пропорцию.
  const dpsFactor = Math.max(0, defFactor - 0.1);

  interface NumVal { auto: number; min?: number; max?: number; disabled?: boolean }
  const num: Partial<Record<'ar' | 'ev' | 'es' | 'dps' | 'pdps' | 'edps', NumVal>> = {};
  if (parsed.defences.armour?.value) num.ar = { auto: Math.floor(parsed.defences.armour.value * defFactor) };
  if (parsed.defences.evasion?.value) num.ev = { auto: Math.floor(parsed.defences.evasion.value * defFactor) };
  if (parsed.defences.energyShield?.value) num.es = { auto: Math.floor(parsed.defences.energyShield.value * defFactor) };

  if (parsed.offense.attacksPerSecond?.value && (parsed.offense.physicalDamage || parsed.offense.elementalDamage.length)) {
    const aps = parsed.offense.attacksPerSecond.value;
    const pdps = parsed.offense.physicalDamage ? ((parsed.offense.physicalDamage.min + parsed.offense.physicalDamage.max) / 2) * aps : 0;
    const edps = parsed.offense.elementalDamage.reduce((a, e) => a + ((e.min + e.max) / 2) * aps, 0);
    if (pdps + edps > 0) {
      num.dps = { auto: Math.floor((pdps + edps) * dpsFactor) };
      if (pdps > 0) num.pdps = { auto: Math.floor(pdps * dpsFactor) };
      if (edps > 0) num.edps = { auto: Math.floor(edps * dpsFactor) };
    }
  }

  // Явные overrides: применяются ПОСЛЕ автозаполнения, ПО ИМЕНИ (режим 2).
  const overrides = opts.statOverrides ?? [];
  for (const o of overrides) {
    const key = NUMERIC_FILTER_KEYS[normStatName(o.name)];
    if (!key) continue; // не numeric — матчится ниже по модам
    if (!num[key]) num[key] = { auto: 0, disabled: true }; // фильтра нет — создать/выключить
    if (o.disabled) num[key]!.disabled = true;
    else {
      if (o.min != null) { num[key]!.min = o.min; num[key]!.disabled = false; }
      if (o.max != null) { num[key]!.max = o.max; num[key]!.disabled = false; }
    }
  }

  if (num.ar && !num.ar.disabled) { input.armourMin = num.ar.min ?? num.ar.auto; if (num.ar.max != null) input.armourMax = num.ar.max; }
  if (num.ev && !num.ev.disabled) { input.evasionMin = num.ev.min ?? num.ev.auto; if (num.ev.max != null) input.evasionMax = num.ev.max; }
  if (num.es && !num.es.disabled) { input.esMin = num.es.min ?? num.es.auto; if (num.es.max != null) input.esMax = num.es.max; }
  if (num.dps && !num.dps.disabled) { input.dpsMin = num.dps.min ?? num.dps.auto; if (num.dps.max != null) input.dpsMax = num.dps.max; }
  if (num.pdps && !num.pdps.disabled) { input.pdpsMin = num.pdps.min ?? num.pdps.auto; if (num.pdps.max != null) input.pdpsMax = num.pdps.max; }
  if (num.edps && !num.edps.disabled) { input.edpsMin = num.edps.min ?? num.edps.auto; if (num.edps.max != null) input.edpsMax = num.edps.max; }

  if (parsed.rarity === 'Rare' || parsed.rarity === 'Magic') input.rarity = parsed.rarity.toLowerCase() as 'rare' | 'magic';
  if (opts.priceMax != null) input.priceMax = opts.priceMax;

  // Предмет с уроном/APS — оружие: его моды "increased Physical Damage"/"Attack Speed"
  // локальные, выбор explicit-id зависит от этого флага.
  const isWeapon = !!(num.dps || num.pdps || num.edps);
  // W4-4: армор-слот = предмет с колонками защиты (armour/evasion/ES): там
  // flat-моды обороны локальные (база их уже включает) → local-id фильтры.
  const isArmourSlot = !isWeapon && !!(num.ar || num.ev || num.es);
  // RU-клиент: строки модов в клир-тексте на русском, MOD_TEXT_TO_STAT матчит
  // EN-формулировки (+ частичные RU-паттерны). Перед матчингом переводим каждую
  // строку RU→EN через mods_ru.json (translateRuModLine); EN-входы возвращают
  // null и проходят без изменений (translateRuModLine null-safe по HAS_CYRILLIC).
  // №763 live-тест 26.11: без этого RU-сапфиры уходили в trade2 с query.stats=0
  // → 10000 мусорных листингов и цена 1 exalt вместо 300+ divine.
  const modTexts = parsed.mods.map((m) => translateRuModLine(m.text) ?? m.text);
  const statFilters = modsToStatFilters(modTexts, {
    tolerance: opts.tolerance,
    weapon: isWeapon,
    armourSlot: isArmourSlot,
  });
  // Процентная нормализация модов: только когда tolerancePct задан явно
  // (легаси-вызовы без опций получают точные значения, как раньше).
  if (opts.tolerancePct != null && opts.tolerance == null) {
    for (const f of statFilters) f.min = Math.max(0, Math.floor((f.value ?? f.min ?? 0) * defFactor));
  }
  // Overrides по модам: по stat-id или label из MOD_TEXT_TO_STAT.
  const overrideApplies = (o: ItemStatOverride, id: string, label: string): boolean => {
    if (o.name === id) return true;
    const n = normStatName(o.name);
    const l = normStatName(label);
    return !!n && (l === n || l.startsWith(n));
  };
  const patched = statFilters
    .map((f) => {
      const o = overrides.find((o) => overrideApplies(o, f.id, f.label ?? ''));
      if (!o) return { id: f.id, min: f.min };
      if (o.disabled) return null; // убран из запроса совсем
      const pf: { id: string; min?: number; max?: number } = { id: f.id };
      pf.min = o.min ?? f.min; // явный min бьёт автозаполнение; без min — прежний автозаполненный
      if (o.max != null) pf.max = o.max;
      return pf;
    })
    .filter((p): p is { id: string; min?: number; max?: number } => p != null);
  if (patched.length) input.stats = patched;

  const payload = buildTradeQuery(input);
  if (ruBaseKeptRaw) payload.baseTypeResolved = false;
  else if (parsed.baseType && input.type && input.type !== parsed.baseType) payload.baseTypeResolved = true;
  return payload;
}

// ─── Каталогочный матчер: RU→EN→валидный stat-id через полный каталог (B-01/B-04) ─

/**
 * Признак «не-мода»: мод-теги `{ Префикс "…" (Уровень: N) — … }`, флаги
 * («Расколотый предмет», «Осквернено»), flavor-текст, granted skill
 * («Дарует умение: …»), руны/энчанты с «— Неизменяемое значение»,
 * «-N допустимых свойств …». Такие строки не должны становиться stat-фильтром:
 * GGG trade2 по ним не индексирует. Реальные значения этих статов живут в
 * строках-значениях (следующая строка) или вообще вне индекса.
 */
export function isNonModTradeLine(line: string): boolean {
  const t = String(line ?? '').trim();
  if (!t) return true;
  // мод-тег-заголовок: открывающая строка смаплена с последующей строкой-значением.
  if (/^\{[\s\S]*\}$/.test(t)) return true;
  // fixed-value: руна/энчант/уник-locked (стата-значения нет в индексе trade2).
  if (/Неизменяемое значение$/i.test(t)) return true;
  // allowed-modifiers (implicit-ограничение базы «-N допустимых свойств»).
  if (/^-?\d+ допустимых свойств/.test(t)) return true;
  if (/^-?\d+ (?:Prefix|Suffix|Modifier)s? allowed$/i.test(t)) return true;
  // granted skill / blessing-активация (не стат, а предоставленный скилл).
  if (/^(Дарует умение|Grants )/i.test(t)) return true;
  if (/^(Активирует|Activates) /.test(t)) return true;
  // флаги предмета.
  if (/^(Расколотый предмет|Осквернено|Scourged|Corrupted|Unidentifiable)(?:\s|$)/.test(t)) return true;
  // качество — отдельный filter, не stat. Варианты: «Качество: +20%»,
  // «Качество: +20% (augmented)», «Качество (чародейские свойства): +40% (augmented)».
  // ⚠ \b НЕ работает с кириллицей (нет unicode-флага у regex): «о» и «:» оба
  // словесные → \b не матчит. Явный разделитель вместо \b.
  if (/^(?:Качество|Quality)(?:[\s:(]|$)/i.test(t)) return true;
  // header-line (класс/редкость/требования/гнёзда/ilvl).
  if (/^(Класс предмета|Редкость|Требуется|Гнёзда|Уровень предмета|Энергетический щит|Броня|Item Class|Rarity|Requires|Sockets|Item Level|Energy Shield|Armour|Evasion Rating):/.test(t)) return true;
  // СТРОКИ БЕЗ ЧИСЛА — не реальные стат-моды: имена (name/baseType), flavor-текст.
  // Реальный стат-мод обязан нести числовое значение ('#', '+N', 'N%', '±N').
  // №763д-аудит: имя и flavor попадают в parsed.mods как отдельные строки и
  // тянут метрику покрытия вниз; их исключение честно считает только реальные
  // моды.
  if (!/[+-]?\d/.test(t)) return true;
  return false;
}

/** Определения weapon/armourSlot-домена по parsed-предмету (для выбора explicit-id). */
function resolveModDomains(parsed: ReturnType<typeof parseItemText>): { weapon: boolean; armourSlot: boolean } {
  const d = parsed.defences;
  const hasDefence = !!(d?.armour?.value || d?.evasion?.value || d?.energyShield?.value);
  const hasWeaponDps = !!(parsed.offense?.attacksPerSecond?.value &&
    (parsed.offense?.physicalDamage || (parsed.offense?.elementalDamage?.length ?? 0)));
  return { weapon: hasWeaponDps, armourSlot: !hasWeaponDps && hasDefence };
}

/**
 * Асинхронная версия buildTradeQueryFromItem: вместо ручной 16-паттернной
 * таблицы MOD_TEXT_TO_STAT маппит RU-моды через полный оффлайн-дамп
 * официального trade2-каталога (data/game/trade/trade_stats.json, 8317 энтри:
 * pseudo/explicit/fractured/crafted/enchant/rune/desecrated). Каждый id
 * валиден по каталогу → trade2 не вернёт 400 "Unknown stat".
 *
 * Механизм B-01: RU-клир-текст → parseItemText → не-моды отфильтрованы
 * (isNonModTradeLine) → translateRuModLine RU→EN → matchModsToStatFilters
 * (каталог) → stat-filters. Покрытие реальных RU-модов ≥ 80% (аудит
 * 26.11: matchModsToStatFilters ловит 6–8 из 7–10 реальных модов, промахи —
 * только не-моды).
 *
 * Fallback: каталожный матчер дал 0 фильтров → синхронная ручная таблица.
 * opts.statsMode: 'catalog' (default) | 'manual' (force ручная, без сети/каталога).
 */
export async function buildTradeQueryFromItemAsync(
  itemText: string,
  opts: BuildTradeQueryFromItemOptions & { statsMode?: 'catalog' | 'manual' } = {},
): Promise<TradeQueryPayload> {
  // _match в TradeQueryPayload: сколько реальных модов замапилось (B-01).
  // numeric-фильтры/база/rarity — из синхронной сборки (одинаково для обоих режимов).
  const base = buildTradeQueryFromItem(itemText, opts);
  if (opts.statsMode === 'manual') return base;

  const parsed = parseItemText(itemText);
  const { weapon, armourSlot } = resolveModDomains(parsed);
  // RU-клиент склеивает заголовок-тег `{ Префикс "…" }` и строку-значение в ОДИН
  // parsed.mods-элемент через перевод строки («{…}\nзначение»). Значение (то, что
  // индексирует trade2) — ПОСЛЕДНЯЯ строка; header-тег/флаги — префиксные строки.
  // Берём lastLine как моду, затем не-моды отбраковываем, затем RU→EN перевод.
  // №763е: раньше перевод шёл над всем составным текстом → translateRuModLine не
  // переводил («значение» с префиксным RU-тегом не матчится) → RU-моды не мапились.
  const lastLine = (t: string): string => {
    const ls = String(t ?? '').split(/\r?\n/);
    return (ls[ls.length - 1] ?? '').trim();
  };
  const realMods = parsed.mods.map((m) => lastLine(m.text)).filter((t) => t && !isNonModTradeLine(t));
  if (!realMods.length) {
    return { ...base, _match: { mode: 'manual', mapped: base.query.stats?.[0]?.filters.length ?? 0, attempted: 0, unmatched: [] } };
  }
  const enMods = realMods.map((t) => translateRuModLine(t) ?? t);

  let filters: Array<{ id: string; min?: number }> = [];
  let unmatched: string[] = [];
  let degraded: boolean | undefined;
  try {
    const res = await matchModsToStatFilters(enMods, {});
    filters = res.filters.filter((f) => f.id).map((f) => ({ id: f.id, min: f.min != null ? Math.round(f.min) : undefined }));
    unmatched = res.unmatched ?? [];
    degraded = res.degraded;
  } catch {
    /* каталог/сеть недоступны — fallback ниже */
  }

  if (!filters.length) {
    // Fallback: ручная синхронная таблица (уже в base.query.stats).
    return { ...base, _match: { mode: 'manual', mapped: base.query.stats?.[0]?.filters.length ?? 0, attempted: enMods.length, unmatched: enMods, degraded } };
  }

  // процентная нормализация mod-минимумов (как в синхронной ветке).
  const tolPct = Math.min(Math.max(opts.tolerancePct ?? 20, 0), 50);
  if (opts.tolerancePct != null && opts.tolerance == null) {
    const factor = (100 - tolPct) / 100;
    for (const f of filters) if (f.min != null) f.min = Math.max(0, Math.floor(f.min * factor));
  }

  const out: TradeQueryPayload = { ...base, query: { ...base.query } };
  out.query.stats = [{ type: 'and', filters: filters.map((f) => ({ id: f.id, ...(f.min != null ? { value: { min: f.min } } : {}) })) }];
  return { ...out, _match: { mode: 'catalog', mapped: filters.length, attempted: enMods.length, unmatched, degraded } };
}

// ─── Выполнение запроса ─────────────────────────────────────────────────────

export interface TradeQueryListing {
  item: { name?: string; typeLine?: string } | null;
  price: { amount: number; currency: string } | null;
  whisper?: string;
  accountName?: string;
  indexed?: string;
}

/**
 * Выполнить trade-запрос: POST /api/trade2/search/{league}, затем fetch
 * первых `limit` листингов. Возвращает цены + имена предметов.
 */
export async function searchTradeQuery(
  payload: TradeQueryPayload,
  opts: { league?: string; limit?: number } = {},
): Promise<{ queryId: string | null; total?: number; listings: TradeQueryListing[]; error?: string }> {
  // trade2 принимает ТОЛЬКО отображаемое имя лиги ("Forbidden Rites" с пробелом),
  // слаги poe.ninja/scout ("forbiddenrites") дают 400 "Invalid query".
  // Резолвим любой ввод через список лиг poe2scout.
  let league = opts.league ?? 'Standard';
  try {
    const resolved = await resolveLeague(league);
    if (resolved?.id) league = resolved.id;
  } catch {
    /* оставляем как есть — API сам ответит ошибкой */
  }
  const limit = Math.min(opts.limit ?? 10, 20);
  try {
    // baseTypeResolved/_match — метаданные для вызывающего, trade2 о них не знает.
    const { baseTypeResolved: _meta, _match: _m, ...body } = payload;
    const search = await httpJson<{ id?: string; total?: number; result?: string[]; error?: string }>(
      `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(league)}`,
      { method: 'POST', body: body as unknown as Record<string, unknown> },
    );
    if (!search?.id) {
      return { queryId: null, listings: [], error: search ? (search as { error?: string }).error ?? 'нет результатов' : 'нет ответа' };
    }
    // fetch принимает ХЭШИ результатов (не id поиска), максимум 10 за раз.
    // №197: чанками по 10 — limit > 10 больше не режется молча.
    const hashListAll = (search.result ?? []).slice(0, limit);
    const listings: TradeQueryListing[] = [];
    for (let i = 0; i < hashListAll.length; i += 10) {
      const hashes = hashListAll.slice(i, i + 10).join(',');
      const fetchRes = await httpJson<{
        result?: Array<{
          item?: { name?: string; typeLine?: string };
          listing?: {
            indexed?: string;
            account?: { name?: string };
            whisper?: string;
            price?: { amount?: number; currency?: string; type?: string };
          };
        } | null>;
      }>(`https://www.pathofexile.com/api/trade2/fetch/${hashes}?query=${search.id}`);
      for (const entry of fetchRes?.result ?? []) {
        if (!entry) continue;
        const p = entry.listing?.price;
        listings.push({
          item: entry.item ? { name: entry.item.typeLine ?? entry.item.name, typeLine: entry.item.typeLine } : null,
          price: p && typeof p.amount === 'number' ? { amount: p.amount, currency: p.currency ?? p.type ?? 'chaos' } : null,
          whisper: entry.listing?.whisper,
          accountName: entry.listing?.account?.name,
          indexed: entry.listing?.indexed,
        });
      }
    }
    return { queryId: search.id, total: search.total, listings };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { queryId: null, listings: [], error: msg };
  }
}
