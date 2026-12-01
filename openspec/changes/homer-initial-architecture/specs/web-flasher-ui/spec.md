# Spec Delta

## Purpose

Defines the browser-based Web UI behavior for flashing and provisioning an ESP32-S3-BOX-3 over USB, configuring Decision API, STT, and TTS providers live, curating Home Assistant entities, and inspecting per-stage latency telemetry.

## ADDED Requirements

### Requirement: Browser-based USB firmware flashing
The Web UI SHALL allow users in a Web Serial-capable browser to connect an ESP32-S3-BOX-3 over USB, flash the precompiled satellite firmware image directly from the browser, and monitor flashing progress and completion status.

#### Scenario: Successful USB flash in secure context
- **WHEN** the user opens the flasher in a Web Serial-supported browser over HTTPS or localhost, selects the connected ESP32-S3-BOX-3 serial port, and starts flashing
- **THEN** the Web UI downloads the precompiled firmware manifest and binary from the bridge, flashes the device with visible progress updates, and confirms completion

#### Scenario: Browser lacks Web Serial or secure context
- **WHEN** the user opens the flasher over an insecure HTTP origin other than localhost or in an unsupported browser
- **THEN** the Web UI disables the flash action and displays clear remediation guidance explaining the HTTPS/localhost and browser requirements

### Requirement: Guided device provisioning after flashing
The Web UI SHALL allow users to configure Wi-Fi credentials and the bridge endpoint on a connected ESP32-S3-BOX-3 over USB serial immediately after flashing or on an already flashed device.

#### Scenario: Provisioning Wi-Fi and bridge URL
- **WHEN** the user enters Wi-Fi SSID, password, and bridge WebSocket URL (pre-filled with the current bridge address) and submits provisioning
- **THEN** the Web UI sends the configuration over USB serial, displays connection confirmation from the device, and shows the newly connected satellite in the device list

### Requirement: Live provider configuration without reflashing
The Web UI SHALL allow users to select, configure, and switch the active Decision API provider, STT provider, TTS provider, and assistant language at runtime, persisting changes immediately without requiring firmware reflashing.

#### Scenario: Switching Decision API provider live
- **WHEN** the user switches the active Decision API provider (for example from Jev to OpenAI Decisions API or Microsoft-Decision-1), supplies valid credentials/endpoint configuration, and saves
- **THEN** the bridge immediately routes subsequent voice and test commands through the newly selected provider and confirms the active provider in the UI

#### Scenario: Protecting stored API secrets
- **WHEN** the user reloads the configuration screen after saving API keys
- **THEN** the Web UI indicates that credentials are configured without exposing raw secret values in plaintext API responses

### Requirement: Home Assistant entity exposure curation
The Web UI SHALL display cached Home Assistant entities and areas, allow the user to review or filter which entities are exposed to the Decision API, and indicate the remaining capacity against the active provider's option limit.

#### Scenario: Reviewing and filtering exposed entities
- **WHEN** the user views the Home Assistant entity list in the Web UI and toggles entity exposure or domain filters
- **THEN** the Web UI updates the exposed entity count against the 255-choice limit and persists the filter so subsequent Decision API calls use the updated entity set

### Requirement: Interactive command test console and latency diagnostics
The Web UI SHALL provide a test console to submit text commands through the live Decision API + Home Assistant pipeline and display recent voice/test interactions with per-stage latency breakdowns (STT, Decision API, Home Assistant execution, TTS, and total duration).

#### Scenario: Testing a command from the Web UI
- **WHEN** the user enters a spoken-style command such as "Zet de woonkamer lamp aan" in the test console and runs it (in dry-run or live mode)
- **THEN** the Web UI displays the selected Decision API provider, chosen intent, target entity, action, confidence score, response text, and millisecond timing for each pipeline stage
