# Design

## Context

See `proposal.md` (Why) for user motivation. Today:
- `HomeAssistantClient.syncInitialCache()` (`packages/bridge/src/ha/client.ts`) fetches `get_states`, `config/entity_registry/list`, `config/area_registry/list`, and `homeassistant/expose_entity/list`. It does **not** fetch `config/device_registry/list`, `config/floor_registry/list`, or `config/label_registry/list`.
- `buildExposedCatalog()` (`packages/bridge/src/ha/catalog.ts`) emits `area:<id>` targets and individual `entity` targets up to 255 choices (254 + `none`).
- `HomeAssistantClient.executeDecision()` only recognizes `area:` vs single `entity_id`, passing `{ area_id }` to `homeassistant.turn_on`/`turn_off`, which ignores Homer's per-entity exposure curation.
- `VoicePipeline.processTextCommand()` (`packages/bridge/src/voice/pipeline.ts`) handles `status_query` via `ha.getEntityState(targetObj.id)`, which returns `undefined` for non-entity targets.

## Goals / Non-Goals

**Goals:**
- Resolve true entity -> device -> area -> floor and entity/device -> label relationships automatically from Home Assistant registries.
- Synthesize compact, high-signal virtual group targets (`all:<domain>`, `floor:<id>`, `floor_light:<id>`, `area_light:<id>`, `label:<id>`) that fit comfortably alongside individual entities inside the 255-target Decision API limit.
- Guarantee **exposed-only** execution (3A): any entity unchecked in Homer's Entities view (or `unavailable`/`unknown`) is never affected by a group command.
- Support both control actions and natural aggregate `status_query` responses in Dutch and English.

**Non-Goals:**
- Creating or mutating Home Assistant Group Helpers back inside Home Assistant.
- Multi-target selection in a single Decision API call (e.g., *"Zet de hal en de veranda aan"* remains out of scope for single-choice classification).
- Floor-scoped non-lighting combinations for every domain (`floor_cover:*`, `floor_fan:*`, etc.) — `floor:<id>` + `floor_light:<id>` + `all:<domain>` cover 99% of real commands without bloating the 255-choice budget.

## Decisions

### 1. Virtual Target ID Prefix Convention
Use explicit, collision-free prefixes that never overlap with Home Assistant `domain.object_id` strings:
- `all:<domain>` (e.g., `all:light`, `all:cover`, `all:climate`, `all:media_player`, `all:fan`, `all:switch`)
- `floor:<floor_id>` (all exposed controllable entities on that floor)
- `floor_light:<floor_id>` (exposed `light.*` entities on that floor)
- `area:<area_id>` (existing — upgraded to resolve exposed controllable entities in that area instead of blind `{ area_id }`)
- `area_light:<area_id>` (exposed `light.*` entities in that area)
- `label:<label_id>` (exposed controllable entities carrying that HA label)

*Rationale*: Prefix-based routing keeps `ExposedTarget.id` self-describing, works seamlessly with `excludedEntityIds` persistence, and requires zero schema migrations for existing configs.
*Alternative considered*: Storing custom group tables in `/data/groups.json`. Rejected because HA already owns areas, floors, and labels as the source of truth.

### 2. Device Registry Inheritance + Graceful Fallback
Fetch `config/device_registry/list`, `config/floor_registry/list`, and `config/label_registry/list` in `syncInitialCache()` wrapped in individual `try/catch` blocks (same pattern as `homeassistant/expose_entity/list`).
- Effective `area_id` = `entityReg.area_id || deviceReg.area_id || null`
- Effective `floor_id` = `areaReg.floor_id || null`
- Effective `labels` = deduplicated union of `entityReg.labels` and `deviceReg.labels`

*Rationale*: In Home Assistant, areas are almost always assigned to the device (e.g. Hue bulb, Zigbee dimmer) rather than each entity. Inheriting from `device_registry` immediately fixes the blank `AREA` column in Homer's UI and unlocks accurate area/floor grouping.

### 3. Exposed-Only Member Resolution (`resolveGroupEntityIds`)
Compute membership directly from the already-curated `exposed` individual entities (`kind === "entity"`):
- Filter out states `"unavailable"` and `"unknown"` for control dispatch.
- For `all:<domain>`, `floor_light:*`, `area_light:*`: filter to `entity.domain === targetDomain`.
- For `floor:*`, `area:*`, `label:*`: filter to controllable domains (`CONTROLLABLE_SET`). If the action is domain-specific (e.g., `set_level` with `light` vs `cover`, `open`/`close` -> `cover`/`lock`, `set_temperature` -> `climate`), narrow members to the matching domain(s) so `light.turn_on` with `brightness_pct` never fails on a `switch.*` or `media_player.*`!
- Dispatch single-domain sets via `<domain>.<service>` (`{ entity_id: ids }`) and mixed-domain `turn_on`/`turn_off`/`toggle` via `homeassistant.<service>` (`{ entity_id: ids }`).

*Rationale*: Passing explicit `entity_id: string[]` instead of `entity_id: "all"` or `{ area_id }` guarantees that unchecked entities (such as `light.esp32_s3_box_3_cb8d00_screen`) are never inadvertently toggled, while staying a single fast HA WebSocket `call_service` call.

### 4. Choice Budget Ordering within 255 Cap
Within `buildExposedCatalog()`:
1. Global domain groups (`all:*`) — highest priority (typically 3–6 slots).
2. Floor groups (`floor_light:*`, `floor:*`) — typically 2–6 slots.
3. Label groups (`label:*`) — only labels attached to ≥1 exposed controllable entity.
4. Area groups (`area_light:*`, `area:*`) — only areas with ≥1 exposed entity (or all areas if `area_light` only emitted when ≥1 exposed light exists).
5. Individual entities sorted by priority (`explicitlyIncluded` -> `haExposed & controllable` -> `controllable` -> `haExposed`).

*Note*: To guarantee group targets are synthesized strictly from exposed entities, first select eligible individual entities (reserving slots for active group targets or capping total at `maxTargets = 254`), then synthesize groups whose member count ≥ 1, and enforce the final 254 cap.

### 5. Bilingual Target Descriptions for High Decision API Recall
Decision APIs (Jev, OpenAI Decisions, Microsoft-Decision-1) classify purely from `targetCriteria[id]`. Include both Dutch and English synonyms in synthesized descriptions, e.g.:
- `all:light`: `"Alle verlichting / alle lampen / all lights [group]"`
- `floor_light:beneden`: `"Alle verlichting Beneden / lampen Beneden / lights on Beneden [group]"`
- `area_light:woonkamer`: `"Verlichting Woonkamer / lampen Woonkamer / lights in Woonkamer [group]"`
- `label:sfeerverlichting`: `"Sfeerverlichting / alle Sfeerverlichting [label group]"`

### 6. Aggregate Status Queries
Extend `HaAdapterForPipeline` with `getGroupMemberStates?(targetId: string): Array<{ id: string; name: string; domain: string; state: string }>`. When `decision.intentType === "status_query"` and `targetObj.kind === "group"` or `"area"`, `formatGroupStatusResponse()` summarizes how many members are active (`on` / `open` / `playing`) and lists up to 3 names cleanly (e.g., *"Er staan 2 lampen aan: Hal en Kantoor"* or *"Alle verlichting staat uit"*).

## Risks / Trade-offs

- **[Risk] 255-target budget pressure on large homes** → Mitigation: Only synthesize `all:<domain>`, `floor*`, `area_light*`, and `label:*` when ≥1 exposed matching entity exists, allow disabling each category in config (`includeGlobalGroups`, `includeFloors`, `includeLabels`), and allow excluding individual virtual targets in EntitiesView.
- **[Risk] `area:*` vs `area_light:*` ambiguity for single-light rooms** → Mitigation: Emit `area_light:<id>` for areas that have ≥1 exposed light AND either ≥2 exposed lights or non-light controllable entities in the same area (so a single-light room without plugs doesn't create duplicate near-identical choices).
- **[Risk] HA WebSocket registry schema variations across HA versions** → Mitigation: Parse optional fields defensively (`labels ?? []`, `floor_id ?? null`) and wrap `floor_registry`/`label_registry`/`device_registry` fetches in non-fatal `try/catch` blocks.
