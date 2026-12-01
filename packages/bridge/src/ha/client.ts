import WebSocket from "ws";
import { DecisionResult, ExposedTarget, HomerConfig } from "@homer/shared";
import { EffectiveHaConnection } from "../config/store.js";
import {
  EntityInventoryItem,
  HaAreaRegistryEntry,
  HaEntityRegistryEntry,
  HaEntityState,
  buildExposedCatalog,
  getEntityDomain
} from "./catalog.js";

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface HaExecutionResult {
  executed: boolean;
  domain: string;
  service: string;
  serviceData: Record<string, unknown>;
  target: Record<string, unknown>;
  latencyMs: number;
}

export interface HomeAssistantClientOptions {
  getConnection: () => EffectiveHaConnection;
  getEntityConfig: () => HomerConfig["entities"];
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  commandTimeoutMs?: number;
  onStatusChange?: (connected: boolean) => void;
  onStateChange?: () => void;
}

export class HomeAssistantClient {
  private readonly opts: HomeAssistantClientOptions;
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCommand>();
  private connected = false;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;

  private states = new Map<string, HaEntityState>();
  private entityRegistry = new Map<string, HaEntityRegistryEntry>();
  private areaRegistry = new Map<string, HaAreaRegistryEntry>();
  private haExposedIds = new Set<string>();

  constructor(opts: HomeAssistantClientOptions) {
    this.opts = opts;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public start(): void {
    this.stopped = false;
    this.connect();
  }

  public reconnect(): void {
    this.clearReconnectTimer();
    this.closeSocket();
    if (!this.stopped) {
      this.reconnectAttempt = 0;
      this.connect();
    }
  }

  public stop(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.closeSocket();
    this.setConnected(false);
  }

  public getEntityState(entityId: string): HaEntityState | undefined {
    return this.states.get(entityId);
  }

  public getAllStates(): HaEntityState[] {
    return [...this.states.values()];
  }

  public getExposedTargets(): ExposedTarget[] {
    return buildExposedCatalog({
      states: this.states,
      entityRegistry: this.entityRegistry,
      areaRegistry: this.areaRegistry,
      haExposedIds: this.haExposedIds,
      config: this.opts.getEntityConfig()
    }).exposed;
  }

  public getInventory(): { exposed: ExposedTarget[]; inventory: EntityInventoryItem[] } {
    return buildExposedCatalog({
      states: this.states,
      entityRegistry: this.entityRegistry,
      areaRegistry: this.areaRegistry,
      haExposedIds: this.haExposedIds,
      config: this.opts.getEntityConfig()
    });
  }

  public async callService(
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    target: Record<string, unknown>
  ): Promise<HaExecutionResult> {
    const started = performance.now();
    await this.sendCommand({
      type: "call_service",
      domain,
      service,
      service_data: serviceData,
      target
    });
    return {
      executed: true,
      domain,
      service,
      serviceData,
      target,
      latencyMs: Math.round(performance.now() - started)
    };
  }

  public async executeDecision(
    decision: DecisionResult
  ): Promise<HaExecutionResult> {
    if (!decision.targetId || decision.intentType !== "control") {
      throw new Error("Decision is not an executable control command");
    }

    const isArea = decision.targetId.startsWith("area:");
    const target: Record<string, unknown> = isArea
      ? { area_id: decision.targetId.slice("area:".length) }
      : { entity_id: decision.targetId };

    const entityDomain = isArea ? "homeassistant" : getEntityDomain(decision.targetId);
    const { domain, service, serviceData } = mapActionToService(
      entityDomain,
      decision.action,
      decision.level
    );

    return this.callService(domain, service, serviceData, target);
  }

  private connect(): void {
    if (this.stopped) return;
    const conn = this.opts.getConnection();
    if (!conn.wsUrl || !conn.token) {
      this.setConnected(false);
      return;
    }

    const ws = new WebSocket(conn.wsUrl);
    this.ws = ws;

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        void this.handleMessage(ws, msg, conn.token);
      } catch {
        // Ignore malformed WS payloads
      }
    });

    ws.on("close", () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      this.rejectAllPending(new Error("Home Assistant WebSocket closed"));
      this.setConnected(false);
      this.scheduleReconnect();
    });

    ws.on("error", () => {
      // Close event handles cleanup and reconnect
    });
  }

  private async handleMessage(
    ws: WebSocket,
    msg: Record<string, unknown>,
    token: string
  ): Promise<void> {
    const type = msg.type;
    if (type === "auth_required") {
      ws.send(JSON.stringify({ type: "auth", access_token: token }));
      return;
    }
    if (type === "auth_invalid") {
      this.setConnected(false);
      ws.close();
      return;
    }
    if (type === "auth_ok") {
      this.reconnectAttempt = 0;
      this.setConnected(true);
      await this.syncInitialCache();
      return;
    }
    if (type === "result" && typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (pending) {
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.success) {
          pending.resolve(msg.result);
        } else {
          const errObj = msg.error as { message?: string } | undefined;
          pending.reject(new Error(errObj?.message ?? "HA command failed"));
        }
      }
      return;
    }
    if (type === "event") {
      this.handleEvent(msg.event as Record<string, unknown> | undefined);
    }
  }

  private handleEvent(event: Record<string, unknown> | undefined): void {
    if (!event) return;
    if (event.event_type === "state_changed") {
      const data = event.data as
        | { entity_id?: string; new_state?: HaEntityState | null }
        | undefined;
      if (!data?.entity_id) return;
      if (data.new_state) {
        this.states.set(data.entity_id, data.new_state);
      } else {
        this.states.delete(data.entity_id);
      }
      this.opts.onStateChange?.();
      return;
    }
    if (
      event.event_type === "entity_registry_updated" ||
      event.event_type === "area_registry_updated"
    ) {
      void this.refreshRegistries();
    }
  }

  private async syncInitialCache(): Promise<void> {
    try {
      const [statesRes] = await Promise.all([
        this.sendCommand({ type: "get_states" }),
        this.refreshRegistries(),
        this.sendCommand({ type: "subscribe_events", event_type: "state_changed" }),
        this.sendCommand({
          type: "subscribe_events",
          event_type: "entity_registry_updated"
        }).catch(() => undefined),
        this.sendCommand({
          type: "subscribe_events",
          event_type: "area_registry_updated"
        }).catch(() => undefined)
      ]);

      if (Array.isArray(statesRes)) {
        this.states.clear();
        for (const item of statesRes as HaEntityState[]) {
          if (item?.entity_id) {
            this.states.set(item.entity_id, item);
          }
        }
        this.opts.onStateChange?.();
      }
    } catch {
      // Non-fatal; reconnect or retry will recover
    }
  }

  private async refreshRegistries(): Promise<void> {
    const [entitiesRes, areasRes, exposedRes] = await Promise.all([
      this.sendCommand({ type: "config/entity_registry/list" }).catch(() => []),
      this.sendCommand({ type: "config/area_registry/list" }).catch(() => []),
      this.sendCommand({ type: "homeassistant/expose_entity/list" }).catch(() => null)
    ]);

    if (Array.isArray(entitiesRes)) {
      this.entityRegistry.clear();
      for (const entry of entitiesRes as HaEntityRegistryEntry[]) {
        if (entry?.entity_id) {
          this.entityRegistry.set(entry.entity_id, entry);
        }
      }
    }

    if (Array.isArray(areasRes)) {
      this.areaRegistry.clear();
      for (const area of areasRes as HaAreaRegistryEntry[]) {
        if (area?.area_id) {
          this.areaRegistry.set(area.area_id, area);
        }
      }
    }

    if (exposedRes && typeof exposedRes === "object" && "exposed_entities" in exposedRes) {
      const map = (
        exposedRes as { exposed_entities?: Record<string, Record<string, boolean>> }
      ).exposed_entities;
      if (map) {
        this.haExposedIds.clear();
        for (const [entityId, assistants] of Object.entries(map)) {
          if (assistants && Object.values(assistants).some(Boolean)) {
            this.haExposedIds.add(entityId);
          }
        }
      }
    }
  }

  private sendCommand(payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Home Assistant is not connected"));
        return;
      }
      const id = this.nextId++;
      const timeoutMs = this.opts.commandTimeoutMs ?? 5000;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`HA command ${String(payload.type)} timed out`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, ...payload }));
    });
  }

  private setConnected(next: boolean): void {
    if (this.connected !== next) {
      this.connected = next;
      this.opts.onStatusChange?.(next);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    const base = this.opts.reconnectBaseMs ?? 1000;
    const max = this.opts.reconnectMaxMs ?? 30000;
    const delay = Math.min(max, base * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.rejectAllPending(new Error("Home Assistant client stopped"));
  }

  private rejectAllPending(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

export function mapActionToService(
  entityDomain: string,
  action: DecisionResult["action"],
  level: number | null
): { domain: string; service: string; serviceData: Record<string, unknown> } {
  const pct = level !== null ? Math.min(100, Math.max(1, Math.round(level * 10))) : 50;

  switch (action) {
    case "turn_on":
      return { domain: entityDomain, service: "turn_on", serviceData: {} };
    case "turn_off":
      return { domain: entityDomain, service: "turn_off", serviceData: {} };
    case "toggle":
      return { domain: entityDomain, service: "toggle", serviceData: {} };
    case "set_level":
      if (entityDomain === "cover") {
        return {
          domain: "cover",
          service: "set_cover_position",
          serviceData: { position: pct }
        };
      }
      if (entityDomain === "fan") {
        return {
          domain: "fan",
          service: "set_percentage",
          serviceData: { percentage: pct }
        };
      }
      if (entityDomain === "media_player") {
        return {
          domain: "media_player",
          service: "volume_set",
          serviceData: { volume_level: Number((pct / 100).toFixed(2)) }
        };
      }
      return {
        domain: entityDomain === "homeassistant" ? "light" : entityDomain,
        service: "turn_on",
        serviceData: { brightness_pct: pct }
      };
    case "set_temperature": {
      const temp = level !== null ? Number((15 + level).toFixed(1)) : 20;
      return {
        domain: "climate",
        service: "set_temperature",
        serviceData: { temperature: temp }
      };
    }
    case "open":
      if (entityDomain === "lock") {
        return { domain: "lock", service: "unlock", serviceData: {} };
      }
      return { domain: "cover", service: "open_cover", serviceData: {} };
    case "close":
      if (entityDomain === "lock") {
        return { domain: "lock", service: "lock", serviceData: {} };
      }
      return { domain: "cover", service: "close_cover", serviceData: {} };
    case "activate":
      if (entityDomain === "script") {
        return { domain: "script", service: "turn_on", serviceData: {} };
      }
      return { domain: "scene", service: "turn_on", serviceData: {} };
    default:
      throw new Error(`Unsupported control action: ${action}`);
  }
}
