# Spec Delta

## Purpose

Defines dual-mode Home Assistant connectivity (standalone container and Home Assistant Add-on from a single Docker image) along with the warm WebSocket entity, area, and state cache that enables sub-second device control and status lookups.

## ADDED Requirements

### Requirement: Dual-mode Home Assistant connection
The bridge SHALL connect to Home Assistant over its WebSocket API in either standalone mode (using a configured Home Assistant URL and Long-Lived Access Token) or Home Assistant Add-on mode (automatically detecting and authenticating with the Supervisor API token and internal URL) from the same container image.

#### Scenario: Starting in Home Assistant Add-on mode
- **WHEN** the container starts with a Supervisor token present in the runtime environment
- **THEN** the bridge automatically connects to Home Assistant via the Supervisor WebSocket endpoint without requiring manual URL or token entry

#### Scenario: Starting in standalone Docker mode
- **WHEN** the container starts outside Home Assistant Supervisor with a configured Home Assistant URL and Long-Lived Access Token (via environment or persisted Web UI settings)
- **THEN** the bridge authenticates to the configured Home Assistant WebSocket endpoint and reports connection health in the Web UI

### Requirement: Warm live entity, area, and state cache
The bridge SHALL load Home Assistant entities, entity registry metadata, area registry metadata, and current states on startup, subscribe to `state_changed` events over WebSocket, and keep the in-memory cache continuously synchronized with automatic reconnect on network interruptions.

#### Scenario: Live state update reflects immediately in cache
- **WHEN** a Home Assistant entity changes state (for example a door sensor opens or a light turns on)
- **THEN** the bridge updates its in-memory state cache upon receiving the `state_changed` event so subsequent status queries reflect the new state with zero extra Home Assistant round trips

#### Scenario: Home Assistant restarts
- **WHEN** the Home Assistant WebSocket connection drops due to a Home Assistant restart
- **THEN** the bridge reconnects automatically with exponential backoff and refreshes its entity, area, and state cache upon reconnection

### Requirement: Curated entity exposure within Decision API limits
The bridge SHALL build a compact exposed-target catalog combining Home Assistant controllable entities, areas, and user-selected status sensors, respecting user exposure filters and enforcing a configurable maximum target count (defaulting to <= 255 to satisfy Decision API choice limits).

#### Scenario: Filtering a large Home Assistant instance
- **WHEN** Home Assistant contains more than 255 total entities including diagnostic and utility sensors
- **THEN** the bridge filters the exposed Decision API catalog to controllable domains (`light`, `switch`, `cover`, `climate`, `fan`, `media_player`, `scene`, `script`, `lock`), areas, and explicitly exposed status sensors within the configured maximum limit

### Requirement: Fast Home Assistant service execution
The bridge SHALL translate normalized control decisions (entity or area targets with action and optional numeric parameters such as brightness percentage or target temperature) into Home Assistant `call_service` WebSocket commands over the persistent connection.

#### Scenario: Controlling an area target
- **WHEN** the Decision API selects an area target such as `area:woonkamer` with action `turn_off`
- **THEN** the bridge invokes the corresponding Home Assistant service call targeting `area_id: "woonkamer"` over the active WebSocket connection and returns execution status and latency

#### Scenario: Controlling a dimmable light with level
- **WHEN** the Decision API selects a `light` entity with action `set_level` and brightness `30%`
- **THEN** the bridge invokes `light.turn_on` with `brightness_pct: 30` over the active WebSocket connection
