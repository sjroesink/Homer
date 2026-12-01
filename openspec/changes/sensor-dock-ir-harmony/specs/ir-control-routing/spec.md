# Spec Delta

## Purpose

Expose configured IR devices and Sensor Dock telemetry seamlessly across all three control surfaces: Homer's low-latency System One Decision API (voice), BOX-3 touchscreen Quick Tiles, and Home Assistant (via both REST API and optional MQTT Auto-Discovery).

## ADDED Requirements

### Requirement: Voice control of IR devices via Decision API
Homer Bridge SHALL extend `DecisionAction` with `volume_up`, `volume_down`, and `mute`, inject configured IR devices as virtual targets (`ir.<deviceId>`) and optional user-selected command shortcuts (`ir_cmd.<deviceId>.<command>`) into the Decision API target catalog (respecting the 255-target cap), and route matching decisions directly to the assigned BOX-3 satellite.

#### Scenario: Turning a TV on or off by voice
- **WHEN** a user says *"Zet de TV aan"* or *"Zet de TV uit"*
- **THEN** the Decision API selects target `ir.<tvId>` with `turn_on` or `turn_off`, Homer maps it to `PowerOn`/`PowerOff` (falling back to `PowerToggle`), transmits the IR pulse via the assigned BOX-3, and responds with immediate confirmation

#### Scenario: Adjusting volume or muting a TV by voice
- **WHEN** a user says *"TV harder"*, *"TV zachter"*, or *"TV op mute"*
- **THEN** the Decision API selects `volume_up`, `volume_down`, or `mute`, Homer sends `VolumeUp` / `VolumeDown` (using the device's configured volume step repeat count, default 3) or `Mute` to the BOX-3, and logs the trace with per-stage latency

#### Scenario: Activating a custom IR command shortcut by voice
- **WHEN** a user marks a specific IR command (e.g., `InputHdmi2`) as voice-exposed and says *"Zet de TV op HDMI 2"*
- **THEN** the Decision API selects `ir_cmd.<tvId>.InputHdmi2` with `activate` and Homer fires that exact IR command

### Requirement: IR commands on BOX-3 touchscreen Quick Tiles
Homer SHALL allow each of the 4 BOX-3 Quick Tiles to bind either to a Home Assistant entity or to an IR device command (`ir:<deviceId>:<commandName>`), executing the IR blast directly when tapped on Page 2 of the BOX-3 touchscreen.

#### Scenario: Tapping an IR Quick Tile on BOX-3
- **WHEN** a user taps a Quick Tile bound to `ir:woonkamer_tv:PowerToggle` on the BOX-3
- **THEN** the BOX-3 sends `tile_action` to Homer Bridge, which executes the IR command on the assigned satellite and provides tactile feedback without throwing a Home Assistant error

### Requirement: Home Assistant integration via REST API and optional MQTT Auto-Discovery
Homer Bridge SHALL always expose a REST endpoint (`POST /api/ir/send`) for triggering any saved IR device command, and SHALL additionally support an optional MQTT broker configuration that publishes Home Assistant MQTT Discovery payloads for:
- every saved IR device command as a Home Assistant `button` entity, and
- every Sensor Dock satellite's AHT30 temperature (`sensor`), humidity (`sensor`), and AT581X radar occupancy (`binary_sensor`).

#### Scenario: Triggering IR from Home Assistant via REST API
- **WHEN** Home Assistant calls `POST /api/ir/send` with `{ "deviceId": "woonkamer_tv", "command": "PowerToggle" }`
- **THEN** Homer Bridge transmits the IR command via the assigned satellite and returns `{ "ok": true, "latencyMs": ... }`

#### Scenario: Automatic HA entity creation via MQTT Auto-Discovery
- **WHEN** MQTT is enabled and connected in Homer settings
- **THEN** Homer Bridge publishes retained discovery configs under `<discoveryPrefix>/button/homer_ir_<device>_<cmd>/config`, subscribes to their command topics, fires the corresponding IR blast when pressed in Home Assistant, and publishes live Sensor Dock temperature, humidity, and radar presence updates to their respective HA MQTT state topics

#### Scenario: MQTT disabled or unavailable
- **WHEN** MQTT is not configured or the broker is temporarily unreachable
- **THEN** Homer continues operating normally for voice, Quick Tiles, and REST IR control, reconnecting cleanly in the background when the broker returns
