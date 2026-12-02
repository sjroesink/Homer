# Proposal

## Why

Voice commands targeting groups of devices—such as *"Zet alle verlichting aan"*, *"Zet alle verlichting beneden uit"*, *"Dim de lampen in de woonkamer"*, or *"Staan er nog lampen aan?"*—currently fail with `target: none` because Homer only exposes individual entities and raw Home Assistant areas to the Decision API. In addition, `catalog.ts` does not resolve `device_registry` area assignments (leaving most entity areas blank) and raw `area:*` calls toggle every controllable domain in a room rather than respecting Homer's curated exposed entity list.

## What Changes

- **Home Assistant Registry Enrichment**: Sync `device_registry`, `floor_registry`, and `label_registry` alongside `entity_registry` and `area_registry` over the Home Assistant WebSocket connection so entities inherit `area_id` and `labels` from their parent device and areas map to their parent `floor_id`.
- **Automatic Group Target Synthesis**: Generate virtual group targets within the 255-target Decision API budget whenever matching exposed entities exist:
  - **Global domain groups** (`all:light`, `all:cover`, `all:climate`, `all:media_player`, `all:fan`, `all:switch`) with rich bilingual NL/EN descriptions (e.g. *"Alle verlichting / alle lampen / all lights"*).
  - **Floor groups** (`floor:<floor_id>` and `floor_light:<floor_id>`) so floor-level voice commands (*"alle verlichting beneden"*, *"alles boven uit"*) resolve accurately.
  - **Area light groups** (`area_light:<area_id>`) alongside `area:<area_id>` so room lighting commands do not turn off TVs or smart plugs in the same room.
  - **Label groups** (`label:<label_id>`) for Home Assistant labels attached to exposed entities (e.g. *"alle sfeerverlichting"*).
- **Exposed-Only Group Execution & Status Queries**: Resolve group targets at execution time to the exact list of **exposed and available** Home Assistant `entity_id`s (never toggling unchecked entities such as `light.esp32_s3_box_3_*_screen` or `unavailable` devices), supporting `turn_on`, `turn_off`, `toggle`, `set_level`, `set_temperature`, `open`, `close`, and `query_state` (e.g., *"Er staan 3 lampen aan: Hal, Kantoor en Slaapkamer"*).
- **Entities UI & Configuration**: Display resolved device-inherited areas in the Entities inventory, allow toggling virtual group targets individually (via `excludedEntityIds`), and expose config toggles (`includeGlobalGroups`, `includeFloors`, `includeLabels`) in `HomerConfig["entities"]`.

## Capabilities

### New Capabilities

- `group-target-catalog`: Automatic synthesis and curation of global domain, floor, area-lighting, and label targets derived from Home Assistant entity, device, area, floor, and label registries.
- `group-command-execution`: Exposed-only resolution and execution of control actions and aggregate status queries across virtual group targets.

### Modified Capabilities

<!-- None: no archived main specs exist under openspec/specs/ yet -->

## Impact

- **`@homer/shared`**: Extend `ExposedTarget` (`kind` includes `"group"` / `"floor"` / `"label"` or unified `"group"`), `EntityInventoryItem`, and `HomerConfigSchema["entities"]` (`includeGlobalGroups`, `includeFloors`, `includeLabels`).
- **`@homer/bridge`**: Update `HomeAssistantClient` (`syncInitialCache`, `executeDecision`, `getGroupMemberStates`), `catalog.ts` (`buildExposedCatalog`), `voice/templates.ts` (`formatGroupStatusResponse`), `voice/pipeline.ts` (group `status_query` handling), and `decision/types.ts` (group target prompt wording).
- **`@homer/web`**: Update `EntitiesView.tsx` to display resolved areas and filter/toggle virtual group targets cleanly alongside individual entities.
