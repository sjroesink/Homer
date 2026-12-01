import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { MqttClientLike, MqttDiscoveryBridge } from "./bridge.js";

class FakeMqttClient extends EventEmitter implements MqttClientLike {
  public connected = false;
  public subscribed: string[] = [];
  public published: Array<{ topic: string; message: string; retain?: boolean }> = [];
  public ended = false;

  public subscribe(topic: string): void {
    this.subscribed.push(topic);
  }

  public publish(topic: string, message: string, opts?: { retain?: boolean }): void {
    this.published.push({ topic, message, retain: opts?.retain });
  }

  public end(): void {
    this.ended = true;
    this.connected = false;
  }
}

describe("MqttDiscoveryBridge", () => {
  it("publishes HA Discovery configs for IR buttons and Sensor Dock sensors and routes commands", () => {
    const fake = new FakeMqttClient();
    const onIrCommand = vi.fn();

    const bridge = new MqttDiscoveryBridge({
      getConfig: () => ({
        enabled: true,
        url: "mqtt://10.0.0.133:1883",
        username: "ha",
        password: "secret",
        discoveryPrefix: "homeassistant"
      }),
      listIrDevices: () => [
        {
          id: "woonkamer_tv",
          name: "Woonkamer TV",
          area: "Woonkamer",
          category: "tv",
          manufacturer: "Samsung",
          model: "QE55QN85A",
          satelliteId: "box3-1",
          exposeToVoice: true,
          volumeStepRepeats: 3,
          commands: [
            {
              name: "PowerToggle",
              pronto: "0000 006D 0002 0000 00AB 00AA 0013 0038",
              source: "harmony",
              exposeToVoice: false,
              exposeToMqtt: true
            }
          ],
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z"
        }
      ],
      listSatellites: () => [
        {
          deviceId: "box3-1",
          name: "Woonkamer BOX-3",
          board: "esp32-s3-box-3",
          firmwareVersion: "0.3.0",
          connected: true,
          muted: false,
          uiState: "idle",
          connectedAt: "2026-12-01T00:00:00Z",
          lastSeenAt: "2026-12-01T00:00:00Z",
          dock: "sensor",
          capabilities: { irTx: true, irRx: true, radar: true, tempHumidity: true },
          forceIrTx: false,
          temperatureC: 21.3,
          humidityPct: 47.5,
          presence: true
        }
      ],
      onIrCommand,
      connectFn: () => fake
    });

    bridge.syncConnection();
    fake.connected = true;
    fake.emit("connect");

    expect(bridge.isConnected()).toBe(true);
    expect(fake.subscribed).toContain("homer/ir/+/+/set");

    const topics = fake.published.map((p) => p.topic);
    expect(topics).toContain("homeassistant/button/homer_ir_woonkamer_tv_powertoggle/config");
    expect(topics).toContain("homeassistant/sensor/homer_box3_1_temp/config");
    expect(topics).toContain("homeassistant/sensor/homer_box3_1_humidity/config");
    expect(topics).toContain("homeassistant/binary_sensor/homer_box3_1_radar/config");
    expect(topics).toContain("homer/satellite/box3_1/temperature");
    expect(topics).toContain("homer/satellite/box3_1/presence");

    // Simulate HA pressing the button
    fake.emit("message", "homer/ir/woonkamer_tv/PowerToggle/set", Buffer.from("PRESS"));
    expect(onIrCommand).toHaveBeenCalledWith("woonkamer_tv", "PowerToggle");

    bridge.stop();
    expect(fake.ended).toBe(true);
  });
});
