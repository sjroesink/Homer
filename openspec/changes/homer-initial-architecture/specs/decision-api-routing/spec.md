# Spec Delta

## Purpose

Defines the pluggable Decision API routing contract that converts transcribed user speech and cached Home Assistant context into typed, confidence-scored device control actions or status queries in a single low-latency round trip.

## ADDED Requirements

### Requirement: Pluggable Decision API provider registry
The system SHALL support selecting among multiple Decision API providers through a uniform internal decision contract, including Jev (TypeSafe AI), OpenAI Decisions API, Microsoft-Decision-1, and an optional OpenAI-compatible/Ollama structured-decision fallback adapter.

#### Scenario: Routing a command through Jev
- **WHEN** Jev is configured as the active Decision API provider and a command is evaluated
- **THEN** the router sends a single typed decision request containing the transcript and exposed Home Assistant target options to the Jev endpoint and normalizes the returned `noul`, `choice`, and `score` answers into the canonical decision result

#### Scenario: Routing a command through OpenAI Decisions API or Microsoft-Decision-1
- **WHEN** OpenAI Decisions API or Microsoft-Decision-1 is configured as the active provider and a command is evaluated
- **THEN** the router translates the same canonical decision questions into that provider's request format and normalizes the response into the identical canonical decision result structure

### Requirement: Single-round-trip structured command evaluation
The Decision API router SHALL evaluate command validity, intent type (`control`, `status_query`, or `none`), target entity or area, action, and optional level/intensity in a single API round trip to minimize latency.

#### Scenario: Device control command with dimming level
- **WHEN** the transcript is "Dim de staande lamp in de woonkamer een beetje" and the exposed entities include `light.woonkamer_staande_lamp`
- **THEN** the router returns a single normalized decision with `intentType: "control"`, `target: "light.woonkamer_staande_lamp"`, `action: "set_level"`, a normalized brightness level derived from the returned score, and confidence scores

#### Scenario: Status query command
- **WHEN** the transcript is "Staat de achterdeur open?" and the exposed entities include `binary_sensor.achterdeur`
- **THEN** the router returns `intentType: "status_query"`, `target: "binary_sensor.achterdeur"`, and `action: "query_state"` without invoking a generative chat completion

### Requirement: Confidence thresholding and non-command rejection
The Decision API router SHALL enforce configurable minimum confidence thresholds on command validity and target selection to prevent unintended Home Assistant actions from background speech or ambiguous commands.

#### Scenario: Background noise rejected as non-command
- **WHEN** the provider returns a command-validity probability below the configured threshold
- **THEN** the router classifies the result as `none` and instructs the pipeline not to invoke any Home Assistant service

#### Scenario: Ambiguous target below confidence threshold
- **WHEN** the provider's winning target choice has confidence below the configured execution threshold
- **THEN** the router marks the decision as low-confidence so the pipeline withholds Home Assistant execution and notifies the user

### Requirement: Provider timeout and error resilience
The Decision API router SHALL enforce a strict configurable request timeout and return structured diagnostic errors on authentication failure, rate limiting, network failure, or invalid provider responses.

#### Scenario: Decision provider times out
- **WHEN** the configured Decision API fails to respond within the configured timeout window
- **THEN** the router aborts the request, records the timeout in latency telemetry, and returns a structured error result so the satellite immediately informs the user
