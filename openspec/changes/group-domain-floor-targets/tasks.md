# Tasks

## 1. Shared Schemas & Config (`@homer/shared`)

- [x] 1.1 Extend `ExposedTargetSchema` (`kind` supports `"group"` in addition to `"entity"` and `"area"`) and `HomerConfigSchema["entities"]` (`includeGlobalGroups`, `includeFloors`, `includeLabels` defaulting to `true`) in `packages/shared/src/decision.ts` and `packages/shared/src/config.ts`, update `packages/shared/src/schemas.test.ts`, and verify `pnpm --filter @homer/shared build && pnpm --filter @homer/shared test` passes.

## 2. Home Assistant Registry Sync & Group Catalog (`@homer/bridge`)

- [x] 2.1 Extend `packages/bridge/src/ha/catalog.ts` with `HaDeviceRegistryEntry`, `HaFloorRegistryEntry`, and `HaLabelRegistryEntry` support: resolve device-inherited `area_id` and `labels`, map areas to `floor_id`, synthesize `all:<domain>`, `floor:<id>`, `floor_light:<id>`, `area_light:<id>`, and `label:<id>` targets (with NL/EN descriptions and member counts) strictly from exposed entities while honoring `excludedEntityIds` and the 255-target cap, and verify via unit tests in `packages/bridge/src/ha/catalog.test.ts`.
- [x] 2.2 Extend `HomeAssistantClient.syncInitialCache()` in `packages/bridge/src/ha/client.ts` to fetch `config/device_registry/list`, `config/floor_registry/list`, and `config/label_registry/list` (with graceful non-fatal fallback on unsupported HA versions), pass them into `buildExposedCatalog()`, and verify in `packages/bridge/src/ha/client.test.ts`.

## 3. Exposed-Only Group Execution & Status Queries (`@homer/bridge`)

- [x] 3.1 Implement exposed-only member resolution (`resolveGroupEntityIds` / `getGroupMemberStates`) in `HomeAssistantClient` and update `executeDecision()` so `all:*`, `floor:*`, `floor_light:*`, `area:*`, `area_light:*`, and `label:*` dispatch HA service calls using only exposed available `entity_id`s (single-domain or `homeassistant.*` for mixed domains, with action-appropriate domain filtering and graceful empty-group error), verified by tests in `packages/bridge/src/ha/client.test.ts`.
- [x] 3.2 Add `formatGroupStatusResponse()` in `packages/bridge/src/voice/templates.ts`, wire group `status_query` handling in `packages/bridge/src/voice/pipeline.ts` and group wording in `packages/bridge/src/decision/types.ts`, and verify with unit tests in `packages/bridge/src/voice/pipeline.test.ts`.

## 4. Entities Web UI & Integration Verification (`@homer/web` & Monorepo)

- [x] 4.1 Update `packages/web/src/api/client.ts` and `packages/web/src/components/EntitiesView.tsx` to display device-resolved areas, filter/toggle virtual group targets (`group` / `area`) alongside individual entities, and expose `includeGlobalGroups` / `includeFloors` / `includeLabels` toggles; verify `pnpm --filter @homer/web typecheck && pnpm --filter @homer/web test && pnpm --filter @homer/web build` succeeds.
- [x] 4.2 Run full monorepo verification (`pnpm --filter @homer/shared build && pnpm -r typecheck && pnpm -r test && pnpm -r build`), bump HA App version in `addon/config.yaml` + `addon/CHANGELOG.md` + `packages/shared/src/index.ts`, push to `main`, and verify the CI Docker publish succeeds cleanly.
