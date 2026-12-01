import { describe, expect, it } from "vitest";
import {
  checkWebSerialSupport,
  encodeSerialProvisionLine,
  parseSerialProvisionLine
} from "./web-serial";

describe("Web Serial capability checks and provisioning framing", () => {
  it("reports insecure context with HTTPS/localhost remediation guidance", () => {
    const cap = checkWebSerialSupport({
      isSecureContext: false,
      hasSerial: false,
      origin: "http://homeassistant.local:8123"
    });
    expect(cap.supported).toBe(false);
    expect(cap.reason).toBe("insecure_context");
    expect(cap.guidance).toContain("HTTPS");
    expect(cap.guidance).toContain("localhost");
  });

  it("reports unsupported browser when secure context lacks navigator.serial", () => {
    const cap = checkWebSerialSupport({
      isSecureContext: true,
      hasSerial: false,
      origin: "https://homer.local"
    });
    expect(cap.supported).toBe(false);
    expect(cap.reason).toBe("unsupported_browser");
  });

  it("passes when secure context and Web Serial are available", () => {
    const cap = checkWebSerialSupport({
      isSecureContext: true,
      hasSerial: true,
      origin: "http://localhost:3000"
    });
    expect(cap.supported).toBe(true);
  });

  it("encodes newline-delimited provisioning JSON and parses BOX-3 replies while ignoring log lines", () => {
    const line = encodeSerialProvisionLine({
      cmd: "provision",
      wifi_ssid: "HomeNet",
      wifi_pass: "pw123",
      bridge_url: "ws://192.168.1.20:3000/ws/satellite",
      device_name: "Woonkamer",
      device_token: ""
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toMatchObject({
      cmd: "provision",
      wifi_ssid: "HomeNet",
      bridge_url: "ws://192.168.1.20:3000/ws/satellite"
    });

    expect(parseSerialProvisionLine("I (1234) homer: booting...")).toBeNull();
    expect(
      parseSerialProvisionLine('{"status":"wifi_connected","ip":"192.168.1.44"}')
    ).toEqual({
      status: "wifi_connected",
      ip: "192.168.1.44"
    });
  });
});
