# Spec Delta

## Purpose

Defines how Homer enriches Home Assistant entity metadata from device, area, floor, and label registries and synthesizes curated virtual group targets within the 255-target Decision API budget.

## ADDED Requirements

### Requirement: Device-inherited area and label resolution
The system SHALL synchronize Home Assistant entity, device, area, floor, and label registries and resolve each entity's effective area and labels by inheriting from its parent device when not explicitly set on the entity itself.

#### Scenario: Entity inherits area from parent device
- **WHEN** an entity has `area_id: null` in the entity registry and its parent device in the device registry has `area_id: "woonkamer"`
- **THEN** the entity's resolved area is `"Woonkamer"` in both Decision API target descriptions and the Entities inventory

#### Scenario: Entity inherits floor through its resolved area
- **WHEN** an entity's resolved area belongs to a Home Assistant floor (`floor_id: "beneden"`)
- **THEN** the entity is included as a member of that floor's group targets

#### Scenario: Entity inherits labels from parent device
- **WHEN** an entity has no direct labels or partial labels and its parent device has label `"sfeerverlichting"`
- **THEN** the entity's effective labels are the union of its own labels and its parent device's labels

#### Scenario: Older Home Assistant without floor or label registries
- **WHEN** `config/floor_registry/list` or `config/label_registry/list` returns an unsupported error from Home Assistant
- **THEN** the system gracefully continues syncing remaining registries without failing connection

### Requirement: Automatic global domain group targets
The system SHALL synthesize virtual global domain targets (`all:<domain>`) for controllable domains that have at least one exposed entity, with clear NL/EN descriptions and aliases so commands like *"Zet alle verlichting aan"* or *"Sluit alle rolluiken"* match reliably.

#### Scenario: Global lighting group target generated when exposed lights exist
- **WHEN** `includeGlobalGroups` is enabled and at least one `light.*` entity is exposed
- **THEN** the exposed catalog includes target `all:light` with description referencing both Dutch (*"Alle verlichting / alle lampen"*) and English (*"all lights"*)

#### Scenario: Global group omitted when no exposed entities exist for that domain
- **WHEN** zero `cover.*` entities are exposed
- **THEN** `all:cover` is not added to the Decision API target list

### Requirement: Floor and room lighting group targets
The system SHALL synthesize virtual targets for Home Assistant floors (`floor:<floor_id>` and `floor_light:<floor_id>`) and room-scoped lighting (`area_light:<area_id>`) whenever at least one exposed matching entity exists, respecting user exclusions.

#### Scenario: Floor lighting target generated for floor with exposed lights
- **WHEN** `includeFloors` is enabled and floor `"Beneden"` contains exposed `light.*` entities
- **THEN** the catalog includes `floor_light:beneden` (*"Alle verlichting op Beneden / lampen Beneden"*) and `floor:beneden` (*"Alles op Beneden"*)

#### Scenario: Room lighting target separates lights from plugs and media
- **WHEN** `includeAreas` is enabled and area `"Woonkamer"` contains exposed `light.*` entities
- **THEN** the catalog includes `area_light:woonkamer` (*"Verlichting in Woonkamer / lampen Woonkamer"*) in addition to `area:woonkamer`

### Requirement: Home Assistant label group targets
The system SHALL synthesize virtual label targets (`label:<label_id>`) for Home Assistant labels attached to at least one exposed controllable entity when `includeLabels` is enabled.

#### Scenario: Label group target generated for active label
- **WHEN** `includeLabels` is enabled and exposed entities carry label `"Sfeerverlichting"` (`label_id: "sfeerverlichting"`)
- **THEN** the catalog includes `label:sfeerverlichting` in the exposed targets and inventory

### Requirement: Virtual group curation and budget enforcement
The system SHALL list synthesized group targets in the Entities inventory so users can exclude individual groups via `excludedEntityIds`, and SHALL enforce the 255-choice Decision API cap while prioritizing global groups and floors alongside curated entities.

#### Scenario: User excludes a virtual group target
- **WHEN** `excludedEntityIds` contains `"all:switch"` or `"floor:zolder"`
- **THEN** that group target is omitted from the Decision API target list while remaining visible as unchecked in the inventory
