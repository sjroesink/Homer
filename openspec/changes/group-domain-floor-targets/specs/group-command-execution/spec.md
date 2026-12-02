# Spec Delta

## Purpose

Defines exposed-only resolution and execution of smart-home control actions and aggregate status queries when the Decision API selects a virtual group target (`all:*`, `floor:*`, `floor_light:*`, `area:*`, `area_light:*`, `label:*`).

## ADDED Requirements

### Requirement: Exposed-only group member resolution
The system SHALL resolve any virtual group target at execution time to the set of currently **exposed** and **available** (`state !== "unavailable"` and `state !== "unknown"`) member entities matching the group's domain, floor, area, or label scope.

#### Scenario: Unchecked screen backlight excluded from "alle verlichting"
- **WHEN** `light.esp32_s3_box_3_cb8d00_screen` is unchecked (`excludedEntityIds`) and `light.woonkamer` and `light.hal` are exposed and available
- **THEN** executing `turn_off` on `all:light` calls `light.turn_off` with `target: { entity_id: ["light.hal", "light.woonkamer"] }` and NEVER turns off `light.esp32_s3_box_3_cb8d00_screen`

#### Scenario: Unavailable lights are skipped during group execution
- **WHEN** `light.wc` has state `"unavailable"` and `light.kantoor` has state `"off"`
- **THEN** executing `turn_on` on `all:light` targets only available exposed lights (`["light.kantoor"]`)

#### Scenario: Floor lighting command targets only lights on that floor
- **WHEN** the user says *"Zet alle verlichting beneden uit"* and Decision API selects `floor_light:beneden` with `turn_off`
- **THEN** the system resolves all exposed available `light.*` entities whose resolved area belongs to floor `beneden` and calls `light.turn_off` with those `entity_id`s (leaving non-light devices and upstairs lights untouched)

### Requirement: Multi-domain group action dispatch
The system SHALL dispatch control actions (`turn_on`, `turn_off`, `toggle`, `set_level`, `set_temperature`, `open`, `close`) across single-domain or mixed-domain group members using the appropriate Home Assistant domain service(s).

#### Scenario: Dimming all lights on a floor
- **WHEN** Decision API returns `targetId: "floor_light:beneden"`, `action: "set_level"`, `level: 3`
- **THEN** the system calls `light.turn_on` with `{ brightness_pct: 30 }` targeting the exposed available lights on floor `beneden`

#### Scenario: Turning off a mixed-domain floor or label group
- **WHEN** Decision API returns `targetId: "floor:beneden"`, `action: "turn_off"` and the floor contains exposed `light.*`, `switch.*`, and `media_player.*` entities
- **THEN** the system calls `homeassistant.turn_off` targeting the resolved exposed available member `entity_id`s

#### Scenario: Empty group fails gracefully
- **WHEN** a virtual group target resolves to zero available exposed member entities
- **THEN** the system reports a clear non-crashing error response without invoking Home Assistant with an empty target

### Requirement: Aggregate group status queries
The system SHALL answer `status_query` intents targeting a virtual group by summarizing the live state of its exposed available member entities in the configured language (`nl` or `en`).

#### Scenario: Asking which lights are currently on (Dutch)
- **WHEN** language is `"nl"` and Decision API returns `intentType: "status_query"`, `targetId: "all:light"` while `Hal` and `Kantoor` are `"on"` and other exposed lights are `"off"`
- **THEN** Homer responds with a concise Dutch summary naming the active lights (e.g., *"Er staan 2 lampen aan: Hal en Kantoor"*)

#### Scenario: Asking when all lights in a group are off
- **WHEN** language is `"nl"` and all exposed available members of `floor_light:beneden` have state `"off"`
- **THEN** Homer responds that everything in that group is off (e.g., *"Alle verlichting op Beneden staat uit"*)
