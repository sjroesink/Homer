import mqtt, { IClientOptions, MqttClient } from "mqtt";
import { IrDevice, MqttConfig, SatelliteInfo } from "@homer/shared";

export interface MqttClientLike {
  connected: boolean;
  on(event: "connect", cb: () => void): this;
  on(event: "close" | "offline", cb: () => void): this;
  on(event: "error", cb: (err: Error) => void): this;
  on(event: "message", cb: (topic: string, payload: Buffer) => void): this;
  subscribe(topic: string): unknown;
  publish(topic: string, message: string, opts?: { retain?: boolean; qos?: 0 | 1 }): unknown;
  end(force?: boolean): unknown;
}

export interface MqttDiscoveryBridgeOptions {
  getConfig: () => MqttConfig;
  listIrDevices: () => IrDevice[];
  listSatellites: () => SatelliteInfo[];
  onIrCommand: (deviceId: string, commandName: string) => void;
  onStatusChange?: (connected: boolean) => void;
  onWarn?: (msg: string) => void;
  connectFn?: (url: string, opts: IClientOptions) => MqttClientLike;
}

function sanitizeId(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "item";
}

export class MqttDiscoveryBridge {
  private readonly opts: MqttDiscoveryBridgeOptions;
  private client: MqttClientLike | null = null;
  private connected = false;
  private activeUrl = "";
  private activeUser = "";
  private activePass = "";
  private activePrefix = "homeassistant";

  constructor(opts: MqttDiscoveryBridgeOptions) {
    this.opts = opts;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public syncConnection(): void {
    const cfg = this.opts.getConfig();
    if (!cfg.enabled || !cfg.url.trim()) {
      this.stop();
      return;
    }

    const prefix = cfg.discoveryPrefix.trim().replace(/\/+$/, "") || "homeassistant";
    if (
      this.client &&
      this.activeUrl === cfg.url.trim() &&
      this.activeUser === cfg.username &&
      this.activePass === cfg.password &&
      this.activePrefix === prefix
    ) {
      if (this.connected) {
        this.publishAllDiscovery();
      }
      return;
    }

    this.stop();
    this.activeUrl = cfg.url.trim();
    this.activeUser = cfg.username;
    this.activePass = cfg.password;
    this.activePrefix = prefix;

    const connectImpl =
      this.opts.connectFn ??
      ((url: string, options: IClientOptions) => mqtt.connect(url, options) as unknown as MqttClient);

    try {
      const client = connectImpl(this.activeUrl, {
        username: cfg.username || undefined,
        password: cfg.password || undefined,
        reconnectPeriod: 5000,
        connectTimeout: 5000,
        clientId: `homer_bridge_${Math.random().toString(16).slice(2, 8)}`
      });

      this.client = client;

      client.on("connect", () => {
        this.setConnected(true);
        client.subscribe("homer/ir/+/+/set");
        this.publishAllDiscovery();
      });

      client.on("close", () => {
        this.setConnected(false);
      });

      client.on("offline", () => {
        this.setConnected(false);
      });

      client.on("error", (err) => {
        this.opts.onWarn?.(`MQTT error: ${err.message}`);
      });

      client.on("message", (topic) => {
        const match = /^homer\/ir\/([^/]+)\/([^/]+)\/set$/.exec(topic);
        if (!match) return;
        const deviceId = decodeURIComponent(match[1]!);
        const commandName = decodeURIComponent(match[2]!);
        try {
          this.opts.onIrCommand(deviceId, commandName);
        } catch (err) {
          this.opts.onWarn?.(
            `MQTT IR command failed (${deviceId}/${commandName}): ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });
    } catch (err) {
      this.opts.onWarn?.(
        `Failed to initialize MQTT client: ${err instanceof Error ? err.message : String(err)}`
      );
      this.setConnected(false);
    }
  }

  public publishAllDiscovery(): void {
    if (!this.client || !this.connected) return;
    this.publishIrDiscovery();
    for (const sat of this.opts.listSatellites()) {
      this.publishSatelliteSensorDiscovery(sat);
      this.publishSatelliteTelemetry(sat);
    }
  }

  public publishIrDiscovery(): void {
    if (!this.client || !this.connected) return;
    for (const dev of this.opts.listIrDevices()) {
      const devSlug = sanitizeId(dev.id);
      for (const cmd of dev.commands) {
        if (!cmd.exposeToMqtt) continue;
        const cmdSlug = sanitizeId(cmd.name);
        const uniqueId = `homer_ir_${devSlug}_${cmdSlug}`;
        const discoveryTopic = `${this.activePrefix}/button/${uniqueId}/config`;
        const commandTopic = `homer/ir/${encodeURIComponent(dev.id)}/${encodeURIComponent(cmd.name)}/set`;
        const payload = {
          name: cmd.label || cmd.name,
          unique_id: uniqueId,
          command_topic: commandTopic,
          payload_press: "PRESS",
          device: {
            identifiers: [`homer_ir_${devSlug}`],
            name: dev.name,
            manufacturer: dev.manufacturer || "Homer IR",
            model: dev.model || dev.category,
            suggested_area: dev.area || undefined
          }
        };
        this.client.publish(discoveryTopic, JSON.stringify(payload), { retain: true, qos: 0 });
      }
    }
  }

  public publishSatelliteSensorDiscovery(sat: SatelliteInfo): void {
    if (!this.client || !this.connected) return;
    const satSlug = sanitizeId(sat.deviceId);
    const deviceBlock = {
      identifiers: [`homer_sat_${satSlug}`],
      name: sat.name,
      manufacturer: "Espressif / Homer",
      model: sat.dock === "sensor" ? "ESP32-S3-BOX-3 (Sensor Dock)" : "ESP32-S3-BOX-3",
      sw_version: sat.firmwareVersion
    };

    if (sat.capabilities.tempHumidity) {
      this.client.publish(
        `${this.activePrefix}/sensor/homer_${satSlug}_temp/config`,
        JSON.stringify({
          name: "Temperature",
          unique_id: `homer_${satSlug}_temp`,
          state_topic: `homer/satellite/${satSlug}/temperature`,
          unit_of_measurement: "°C",
          device_class: "temperature",
          state_class: "measurement",
          device: deviceBlock
        }),
        { retain: true, qos: 0 }
      );

      this.client.publish(
        `${this.activePrefix}/sensor/homer_${satSlug}_humidity/config`,
        JSON.stringify({
          name: "Humidity",
          unique_id: `homer_${satSlug}_humidity`,
          state_topic: `homer/satellite/${satSlug}/humidity`,
          unit_of_measurement: "%",
          device_class: "humidity",
          state_class: "measurement",
          device: deviceBlock
        }),
        { retain: true, qos: 0 }
      );
    }

    if (sat.capabilities.radar) {
      this.client.publish(
        `${this.activePrefix}/binary_sensor/homer_${satSlug}_radar/config`,
        JSON.stringify({
          name: "Presence",
          unique_id: `homer_${satSlug}_radar`,
          state_topic: `homer/satellite/${satSlug}/presence`,
          payload_on: "ON",
          payload_off: "OFF",
          device_class: "occupancy",
          device: deviceBlock
        }),
        { retain: true, qos: 0 }
      );
    }
  }

  public publishSatelliteTelemetry(sat: SatelliteInfo): void {
    if (!this.client || !this.connected) return;
    const satSlug = sanitizeId(sat.deviceId);
    if (typeof sat.temperatureC === "number") {
      this.client.publish(
        `homer/satellite/${satSlug}/temperature`,
        sat.temperatureC.toFixed(1),
        { retain: true, qos: 0 }
      );
    }
    if (typeof sat.humidityPct === "number") {
      this.client.publish(
        `homer/satellite/${satSlug}/humidity`,
        sat.humidityPct.toFixed(1),
        { retain: true, qos: 0 }
      );
    }
    if (typeof sat.presence === "boolean") {
      this.client.publish(
        `homer/satellite/${satSlug}/presence`,
        sat.presence ? "ON" : "OFF",
        { retain: true, qos: 0 }
      );
    }
  }

  public stop(): void {
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.setConnected(false);
  }

  private setConnected(next: boolean): void {
    if (this.connected !== next) {
      this.connected = next;
      this.opts.onStatusChange?.(next);
    }
  }
}
