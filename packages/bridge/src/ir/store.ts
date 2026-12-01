import fs from "node:fs";
import path from "node:path";
import {
  IrCommand,
  IrDevice,
  IrDeviceCreateRequest,
  IrDeviceSchema,
  IrDeviceUpdateRequest
} from "@homer/shared";
import { parseProntoHex } from "./pronto.js";

function slugify(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || `ir_${Date.now()}`;
}

export class IrDeviceStore {
  private readonly filePath: string;
  private devices = new Map<string, IrDevice>();

  constructor(filePath: string) {
    this.filePath = filePath;
    this.load();
  }

  public list(): IrDevice[] {
    return [...this.devices.values()].map((d) => structuredClone(d));
  }

  public get(id: string): IrDevice | undefined {
    const found = this.devices.get(id);
    return found ? structuredClone(found) : undefined;
  }

  public create(input: IrDeviceCreateRequest): IrDevice {
    const baseId = slugify(input.id ?? input.name);
    let id = baseId;
    let suffix = 2;
    while (this.devices.has(id)) {
      id = `${baseId}_${suffix++}`;
    }

    for (const cmd of input.commands) {
      parseProntoHex(cmd.pronto);
    }

    const now = new Date().toISOString();
    const device = IrDeviceSchema.parse({
      ...input,
      id,
      createdAt: now,
      updatedAt: now
    });
    this.devices.set(id, device);
    this.persist();
    return structuredClone(device);
  }

  public update(id: string, patch: IrDeviceUpdateRequest): IrDevice | undefined {
    const existing = this.devices.get(id);
    if (!existing) return undefined;

    if (patch.commands) {
      for (const cmd of patch.commands) {
        parseProntoHex(cmd.pronto);
      }
    }

    const updated = IrDeviceSchema.parse({
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString()
    });
    this.devices.set(id, updated);
    this.persist();
    return structuredClone(updated);
  }

  public upsertCommand(deviceId: string, command: IrCommand): IrDevice | undefined {
    const existing = this.devices.get(deviceId);
    if (!existing) return undefined;
    parseProntoHex(command.pronto);

    const nextCommands = existing.commands.filter(
      (c) => c.name.toLowerCase() !== command.name.toLowerCase()
    );
    nextCommands.push(command);
    return this.update(deviceId, { commands: nextCommands });
  }

  public delete(id: string): boolean {
    if (!this.devices.delete(id)) return false;
    this.persist();
    return true;
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          const parsed = IrDeviceSchema.safeParse(item);
          if (parsed.success) {
            this.devices.set(parsed.data.id, parsed.data);
          }
        }
      }
    } catch {
      // Ignore corrupt file; start empty
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...this.devices.values()], null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }
}
