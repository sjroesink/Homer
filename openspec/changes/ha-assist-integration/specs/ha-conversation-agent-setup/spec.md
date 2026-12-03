# Spec Delta

## Purpose

Enables Home Assistant App users to inspect, install, and update the bundled `custom_components/homer` Home Assistant Conversation Agent integration directly from the Homer UI so Homer appears in Home Assistant's Voice Assistants dropdown.

## ADDED Requirements

### Requirement: Detect companion integration installation status
The bridge SHALL inspect the mounted Home Assistant configuration directory (`/config/custom_components/homer`) against the bundled `custom_components/homer` package and report whether the integration is `not_installed`, `outdated`, `up_to_date`, or `unavailable` (when `/config` is not mounted or in standalone mode).

#### Scenario: Integration not yet installed in Home Assistant App mode
- **WHEN** Homer runs in `ha-addon` mode with `/config` writable and `/config/custom_components/homer/manifest.json` does not exist
- **THEN** the status endpoint SHALL return `status: "not_installed"`, `canInstall: true`, and the bundled version

#### Scenario: Integration already installed with older version
- **WHEN** `/config/custom_components/homer/manifest.json` reports a lower version than the bundled integration
- **THEN** the status endpoint SHALL return `status: "outdated"`, `canInstall: true`, `installedVersion`, and `bundledVersion`

#### Scenario: Standalone mode without Home Assistant config mount
- **WHEN** Homer runs in `standalone` mode or `/config` is not accessible
- **THEN** the status endpoint SHALL return `status: "unavailable"` and `canInstall: false`

### Requirement: One-click install and update of Homer Conversation Agent
The bridge SHALL provide an action to copy the bundled `custom_components/homer` files atomically into `/config/custom_components/homer` when running in Home Assistant App mode with `/config` mapped read-write, without modifying any other Home Assistant files.

#### Scenario: Installing Homer Conversation Agent from Web UI
- **WHEN** the user triggers the one-click install button in the Home Assistant Assist card
- **THEN** the bridge SHALL copy all files from the bundled `custom_components/homer` directory into `/config/custom_components/homer`, report `status: "up_to_date"`, and indicate that a Home Assistant restart is required before adding the Homer integration

#### Scenario: Rejecting install when config mount is unavailable
- **WHEN** the install endpoint is called without a writable `/config` mount
- **THEN** the bridge SHALL return a clear error response and MUST NOT write files to arbitrary paths

### Requirement: Add-on configuration packaging for Assist-first operation
The Home Assistant App manifest SHALL map `homeassistant_config:rw`, bundle `custom_components/homer` in the runtime image, and remove mandatory standalone Wyoming STT/TTS add-on options so Assist-driven deployments require zero manual STT/TTS configuration.

#### Scenario: Fresh Home Assistant App startup
- **WHEN** Homer starts as a Home Assistant App without Wyoming options configured
- **THEN** Homer SHALL start cleanly, connect via `SUPERVISOR_TOKEN`, and default to Home Assistant Assist for STT and TTS
