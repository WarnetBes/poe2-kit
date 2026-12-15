# PINNED — воспроизводимость headless-оракула (Фаза 4)

Любое отклонение от этой таблицы = осознанный апдейт с записью в журнал
куба LOG. Селфтест: `node oracle/headless-selftest.mjs <pob2>/src` (Windows:
подхватит `oracle/bin/luajit.exe`; Linux/CI-Docker: `luajit` из PATH).

## Пины

| Компонент | Значение | Где проверяется |
|---|---|---|
| PathOfBuilding-PoE2 (движок) | тег **v0.25.0** (`codeload .../zip/refs/tags/v0.25.0`) | CI pob-oracle + pob-headless скачивают один и тот же URL |
| Zip SHA256 (v0.25.0, 15.12.2026) | pending — сверка глазная в CI (`sha256sum` в логе pob-headless); codeload-архивы НЕ гарантируют побайтовую стабильность | CI печатает `sha256sum` |
| luajit.exe (Windows-рантайм кита) | `4db147c54315f84bd05bd484112d27fd2f2eb22fd7e285eb95731dde7474e402` — **собран из LuaJIT-исходника пин `2460b3f`** (VS 2022, 15.12.2026), т.к. v0.25.0 требует compound-assignment `+=` (LuaJIT v2.1 бэкпорт a2ce811) | `oracle/setup-headless.mjs` — жёсткий гейт (exit 1) |
| lua51.dll (Windows-рантайм кита) | `23d809582647cb073facd59e3c6b938f796152ea387467fffae1a7e3a45f50d4` — из той же сборки 2460b3f | там же — жёсткий гейт |
| LuaJIT исходник | github.com/LuaJIT/LuaJIT, пин **`2460b3f`** (= пин CI-образа PoB2, гарантированно совместим с v0.25.0); прежний luajit 2.1.0-beta3 не парсит `+=` → E7-блокер закрыт пересборкой | сборка: VS 2022 Build Tools, `src\msvcbuild.bat`; бэкап прежней пары — `%TEMP%\opencode\oracle-bin-bak-v0231` |
| Контракт хоста | **4** (см. `oracle/headless/pob_host.lua`, `HEADLESS_RUNTIME_CONTRACT`) | selftest ассертит startup-фрейм |

## Контракт 4 — что в нём

1. `set_config` отдаёт `before` (снимок) + `remove` (список ключей к удалению).
   Причина: dkjson при decode ПРОПУСКАЕТ `"ключ":null` (проба №460-х: 0 entries),
   «удалить ключ» через JSON round-trip значением не выражается до контракта 4.
2. `restore_config` принимает `before` и/или `remove`.
3. `whatif` — матрица сценариев (≤12) в одном движке, CAS-изоляция.

## Конвейер дрейфа TreeData/0_5→1.0 (закрытие пункта Фазы 4)

✅ Состояние на 15.12.2026: **дрейф ПРОИЗОШЁЛ и ОБРАБОТАН.** Оракул переведён
на PoB2 **v0.25.0** (PoE2 1.0 Full Release — 11.12.2026), дерево **1_0**
(`latestTreeVersion = 1_0`). Golden-эталон пересогласован: 5 сценариев (default/
resists/pool/reduced/big_life) дают **идентичные цифры** на 0_5 (v0.23.1) и
1_0 (v0.25.0) — математика ядра НЕ регрессировала. Процедура при будущем красном ране:
1. Сверить `sha256sum pob2.zip` в логе CI c таблицей выше и с
   https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases —
   красный ран почти всегда = новый тег (дрейф данных), а не баг кита.
2. Осознанно перебазировать пин: новый тег → обновить URL+SHA в ЭТОМ файле, в
   `.sourcecraft/ci.yaml` (Workflows pob-oracle И pob-headless — URL дублируется).
3. Перегенерировать golden `oracle/oracle-output.jsonl` локально
   (`sh oracle/run-oracle.sh <pob2>/src` на свежем клоне) и прочитать диф глазами:
   изменение цифр ≠ изменение семантики; скачки на порядок = смотреть changes
   апстрима, не коммитить вслепую.
4. Прогнать `oracle/headless-selftest.mjs` на новом клоне (контракт 4, CAS).
5. `treeVersion` 1.0: эталонные билды кита (decoder, estimate) PoB2 сам
   конвертирует между версиями (`PassiveSpec:Init(convert)`); live-цифры вех
   могли поплыть → сверять по golden-диффам.
6. ⚠️ **LuaJIT-пин**: если апстрим PoB2 перейдёт на ещё новее синтаксис —
   пересобрать LuaJIT из git на пине, который совпадает с его CI-образом
   (сейчас `2460b3f`), и снова замерить SHA бинарей в setup-headless.mjs.
7. Kit-датасеты (base_items 5921 RePoE, uniques 477, skill_gems 1853) обновлены
   под 1.0.0 (14-15.12.2026, сессии E1–E7) — отдельная работа, НЕ часть конвейера.

## История

- 11.10.2026: замер пинов, контракт 4 (Фаза 4 эпики headless-оракула).
- 11.10.2026 (№462): CI-workflow `pob-headless` (push `oracle/**` + cron 05:57 UTC Пн)
  ждёт первого рана — этот коммит его провоцирует. Первая шапка `sha256sum` в логе
  сверяется с таблицей выше; заметное расхождение = пересмотреть пин.
