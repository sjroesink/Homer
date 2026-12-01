import { DecisionResult, ExposedTarget, IrCommand, IrDevice } from "@homer/shared";
import { encodeProntoHex, parseProntoHex } from "./pronto.js";
import { IrDeviceStore } from "./store.js";

export interface IrSatelliteTransport {
  sendIr(
    satelliteId: string,
    payload: { carrierHz: number; timingsUs: number[]; repeats: number }
  ): void;
  learnIr(
    satelliteId: string,
    timeoutMs: number
  ): Promise<{ ok: boolean; carrierHz: number; timingsUs: number[]; reason?: string }>;
}

export interface IrSendOutcome {
  ok: boolean;
  deviceId: string;
  command: string;
  satelliteId: string;
  carrierHz: number;
  pulses: number;
  repeats: number;
  latencyMs: number;
}

export class IrExecutionService {
  private readonly store: IrDeviceStore;
  private readonly transport: IrSatelliteTransport;

  constructor(store: IrDeviceStore, transport: IrSatelliteTransport) {
    this.store = store;
    this.transport = transport;
  }

  public buildExposedTargets(): ExposedTarget[] {
    const targets: ExposedTarget[] = [];
    for (const dev of this.store.list()) {
      if (dev.exposeToVoice) {
        const areaText = dev.area ? `${dev.area}, ` : "";
        const caps: string[] = [];
        if (this.findCommandByAliases(dev, ["PowerOn", "PowerOff", "PowerToggle", "Power"])) {
          caps.push("power");
        }
        if (this.findCommandByAliases(dev, ["VolumeUp", "VolumeDown"])) {
          caps.push("volume");
        }
        if (this.findCommandByAliases(dev, ["Mute", "AudioMute"])) {
          caps.push("mute");
        }
        targets.push({
          id: `ir.${dev.id}`,
          kind: "entity",
          domain: "ir_device",
          name: dev.name,
          areaName: dev.area || undefined,
          aliases: [dev.model, dev.manufacturer].filter(Boolean),
          description: `${dev.name} (${areaText}IR ${dev.category}: ${caps.join("/") || "remote"})`
        });
      }

      for (const cmd of dev.commands) {
        if (!cmd.exposeToVoice) continue;
        const cmdLabel = cmd.label || cmd.name;
        const areaText = dev.area ? `${dev.area}, ` : "";
        targets.push({
          id: `ir_cmd.${dev.id}.${cmd.name}`,
          kind: "entity",
          domain: "ir_command",
          name: `${dev.name} ${cmdLabel}`,
          areaName: dev.area || undefined,
          aliases: [cmdLabel],
          description: `${dev.name} ${cmdLabel} (${areaText}IR command shortcut)`
        });
      }
    }
    return targets;
  }

  public sendDeviceCommand(
    deviceId: string,
    commandName: string,
    repeatsOverride?: number
  ): IrSendOutcome {
    const started = performance.now();
    const dev = this.store.get(deviceId);
    if (!dev) {
      throw new Error(`IR device '${deviceId}' not found`);
    }

    const cmd = dev.commands.find(
      (c) => c.name.toLowerCase() === commandName.trim().toLowerCase()
    );
    if (!cmd) {
      throw new Error(`Command '${commandName}' not found on IR device '${dev.name}'`);
    }

    const parsed = parseProntoHex(cmd.pronto);
    const repeats = repeatsOverride ?? 1;
    this.transport.sendIr(dev.satelliteId, {
      carrierHz: parsed.carrierHz,
      timingsUs: parsed.timingsUs,
      repeats
    });

    return {
      ok: true,
      deviceId: dev.id,
      command: cmd.name,
      satelliteId: dev.satelliteId,
      carrierHz: parsed.carrierHz,
      pulses: parsed.timingsUs.length,
      repeats,
      latencyMs: Math.round(performance.now() - started)
    };
  }

  public sendRawPronto(
    satelliteId: string,
    pronto: string,
    repeats = 1
  ): { ok: true; carrierHz: number; pulses: number; latencyMs: number } {
    const started = performance.now();
    const parsed = parseProntoHex(pronto);
    this.transport.sendIr(satelliteId, {
      carrierHz: parsed.carrierHz,
      timingsUs: parsed.timingsUs,
      repeats
    });
    return {
      ok: true,
      carrierHz: parsed.carrierHz,
      pulses: parsed.timingsUs.length,
      latencyMs: Math.round(performance.now() - started)
    };
  }

  public async learnCommand(
    satelliteId: string,
    timeoutMs = 10_000
  ): Promise<{ ok: boolean; pronto?: string; carrierHz?: number; pulses?: number; reason?: string }> {
    const res = await this.transport.learnIr(satelliteId, timeoutMs);
    if (!res.ok || res.timingsUs.length < 2) {
      return { ok: false, reason: res.reason ?? "No IR signal captured" };
    }
    const pronto = encodeProntoHex(res.timingsUs, res.carrierHz);
    return {
      ok: true,
      pronto,
      carrierHz: res.carrierHz,
      pulses: res.timingsUs.length
    };
  }

  public executeDecision(decision: DecisionResult): { executed: boolean; latencyMs: number } {
    const targetId = decision.targetId ?? "";
    if (targetId.startsWith("ir_cmd.")) {
      const rest = targetId.slice("ir_cmd.".length);
      const dot = rest.indexOf(".");
      if (dot <= 0) {
        throw new Error(`Invalid IR command target '${targetId}'`);
      }
      const deviceId = rest.slice(0, dot);
      const commandName = rest.slice(dot + 1);
      const out = this.sendDeviceCommand(deviceId, commandName, 1);
      return { executed: out.ok, latencyMs: out.latencyMs };
    }

    if (targetId.startsWith("ir.")) {
      const deviceId = targetId.slice("ir.".length);
      const dev = this.store.get(deviceId);
      if (!dev) {
        throw new Error(`IR device '${deviceId}' not found`);
      }

      let cmd: IrCommand | undefined;
      let repeats = 1;
      switch (decision.action) {
        case "turn_on":
          cmd = this.findCommandByAliases(dev, ["PowerOn", "PowerToggle", "Power"]);
          break;
        case "turn_off":
          cmd = this.findCommandByAliases(dev, ["PowerOff", "PowerToggle", "Power"]);
          break;
        case "toggle":
          cmd = this.findCommandByAliases(dev, ["PowerToggle", "Power", "PowerOn"]);
          break;
        case "volume_up":
          cmd = this.findCommandByAliases(dev, ["VolumeUp", "VolUp", "Vol+"]);
          repeats = dev.volumeStepRepeats;
          break;
        case "volume_down":
          cmd = this.findCommandByAliases(dev, ["VolumeDown", "VolDown", "Vol-"]);
          repeats = dev.volumeStepRepeats;
          break;
        case "mute":
          cmd = this.findCommandByAliases(dev, ["Mute", "AudioMute", "VolumeMute"]);
          break;
        default:
          throw new Error(`Action '${decision.action}' is not supported for IR device '${dev.name}'`);
      }

      if (!cmd) {
        throw new Error(`No matching IR command for '${decision.action}' on '${dev.name}'`);
      }

      const out = this.sendDeviceCommand(dev.id, cmd.name, repeats);
      return { executed: out.ok, latencyMs: out.latencyMs };
    }

    throw new Error(`Not an IR target: '${targetId}'`);
  }

  private findCommandByAliases(dev: IrDevice, aliases: string[]): IrCommand | undefined {
    for (const alias of aliases) {
      const found = dev.commands.find((c) => c.name.toLowerCase() === alias.toLowerCase());
      if (found) return found;
    }
    return undefined;
  }
}
