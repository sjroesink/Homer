# Spec Delta

## Purpose

Automatically detect attached `ESP32-S3-BOX-3-SENSOR` dock hardware on boot, expose per-satellite hardware capabilities to Homer Bridge, wake the display via microwave presence radar, and publish local room temperature and humidity telemetry.

## ADDED Requirements

### Requirement: Automatic Sensor Dock detection and capability reporting
The satellite firmware SHALL probe the secondary dock I2C bus (`GPIO 41` SDA, `GPIO 40` SCL) at boot for the AHT30 (`0x38`) and AT581X (`0x28`) peripherals, classify the attached dock as `sensor` when at least one peripheral acknowledges or `standard` otherwise, and include the detected dock type and hardware capabilities (`irTx`, `irRx`, `radar`, `tempHumidity`) in its WebSocket `hello` message.

#### Scenario: Booting on ESP32-S3-BOX-3-SENSOR dock
- **WHEN** the satellite boots while seated on an `ESP32-S3-BOX-3-SENSOR` dock where `0x38` and/or `0x28` responds on the dock I2C bus
- **THEN** the satellite reports `dock: "sensor"` with `capabilities.irTx = true`, `capabilities.irRx = true`, `capabilities.tempHumidity` matching `0x38` presence, and `capabilities.radar` matching `0x28` presence in its `hello` message

#### Scenario: Booting on a standard dock or without a dock
- **WHEN** the satellite boots without Sensor Dock I2C peripherals present
- **THEN** the satellite does not crash or stall, reports `dock: "standard"` with all Sensor Dock capabilities set to `false`, and continues operating normally for voice and touchscreen control

#### Scenario: Manual Pmod IR override for standard docks
- **WHEN** a user enables the manual "Force IR Blaster" override for a standard-dock satellite in the Homer Web UI
- **THEN** Homer Bridge treats that satellite as IR-transmit capable and allows assigning IR devices to it

### Requirement: Presence radar automatic screen wake
When an `AT581X` radar sensor is detected on the Sensor Dock, the satellite SHALL monitor its presence output pin (`GPIO 21`), wake the display backlight from ambient dim mode immediately upon presence detection, and report presence state transitions to Homer Bridge.

#### Scenario: Person approaches a dimmed BOX-3
- **WHEN** the BOX-3 display is in ambient dim mode and the radar presence pin transitions to active
- **THEN** the display immediately restores active brightness and resets the auto-dim inactivity timer

#### Scenario: Presence state change reported to Bridge
- **WHEN** the radar presence state changes between occupied and clear (debounced)
- **THEN** the satellite sends a `sensor_telemetry` message containing `presence: true | false` to Homer Bridge

### Requirement: Local AHT30 temperature and humidity sensing
When an `AHT30` sensor (`0x38`) is detected on the Sensor Dock, the satellite SHALL sample temperature (Celsius) and relative humidity (%) periodically, display local room temperature as a fallback when no Home Assistant temperature sensor is configured, and report readings to Homer Bridge via `sensor_telemetry`.

#### Scenario: Periodic climate reading reported
- **WHEN** the AHT30 sensor completes a valid measurement cycle (every 30 seconds)
- **THEN** the satellite sends `sensor_telemetry` with `temperatureC` and `humidityPct` to Homer Bridge and updates the Satellite status view
