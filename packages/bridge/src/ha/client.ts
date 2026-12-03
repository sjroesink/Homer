import WebSocket from "ws";
import {
  DecisionResult,
  ExposedTarget,
  HaAssistPipelineInfo,
  HaAssistPipelinesResponse,
  HomerConfig
} from "@homer/shared";
import { EffectiveHaConnection } from "../config/store.js";
import {
  CatalogBuildResult,
  EntityInventoryItem,
  HaAreaRegistryEntry,
  HaDeviceRegistryEntry,
  HaEntityRegistryEntry,
  HaEntityState,
  HaFloorRegistryEntry,
  HaLabelRegistryEntry,
  buildExposedCatalog,
  getEntityDomain,
  isGroupTargetId
} from "./catalog.js";

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveSubscription {
  onEvent: (event: Record<string, unknown>) => void;
  onError: (err: Error) => void;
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
  private subscriptions = new Map<number, ActiveSubscription>();
  private connected = false;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;

  private states = new Map<string, HaEntityState>();
  private entityRegistry = new Map<string, HaEntityRegistryEntry>();
  private deviceRegistry = new Map<string, HaDeviceRegistryEntry>();
  private areaRegistry = new Map<string, HaAreaRegistryEntry>();
  private floorRegistry = new Map<string, HaFloorRegistryEntry>();
  private labelRegistry = new Map<string, HaLabelRegistryEntry>();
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

  private buildCatalog(): CatalogBuildResult {
    return buildExposedCatalog({
      states: this.states,
      entityRegistry: this.entityRegistry,
      deviceRegistry: this.deviceRegistry,
      areaRegistry: this.areaRegistry,
      floorRegistry: this.floorRegistry,
      labelRegistry: this.labelRegistry,
      haExposedIds: this.haExposedIds,
      config: this.opts.getEntityConfig()
    });
  }

  public getExposedTargets(): ExposedTarget[] {
    return this.buildCatalog().exposed;
  }

  public getInventory(): { exposed: ExposedTarget[]; inventory: EntityInventoryItem[] } {
    const { exposed, inventory } = this.buildCatalog();
    return { exposed, inventory };
  }

  public getGroupMemberStates(
    targetId: string
  ): Array<{ id: string; name: string; domain: string; state: string }> {
    const catalog = this.buildCatalog();
    const memberIds = catalog.groupMembers.get(targetId) ?? [];
    const results: Array<{ id: string; name: string; domain: string; state: string }> = [];
    for (const id of memberIds) {
      const st = this.states.get(id);
      if (!st || st.state === "unavailable" || st.state === "unknown") continue;
      const reg = this.entityRegistry.get(id);
      const name =
        reg?.name ||
        (typeof st.attributes.friendly_name === "string" ? st.attributes.friendly_name : "") ||
        reg?.original_name ||
        id;
      results.push({
        id,
        name,
        domain: getEntityDomain(id),
        state: st.state
      });
    }
    return results;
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

    if (isGroupTargetId(decision.targetId)) {
      const members = this.getGroupMemberStates(decision.targetId);
      let filtered = members;
      if (decision.action === "set_temperature") {
        filtered = members.filter((m) => m.domain === "climate");
      } else if (decision.action === "open" || decision.action === "close") {
        const coversOrLocks = members.filter((m) => m.domain === "cover" || m.domain === "lock");
        if (coversOrLocks.length > 0) filtered = coversOrLocks;
      } else if (decision.action === "set_level") {
        const lights = members.filter((m) => m.domain === "light");
        if (lights.length > 0) {
          filtered = lights;
        } else {
          const levelDomains = members.filter(
            (m) => m.domain === "cover" || m.domain === "fan" || m.domain === "media_player"
          );
          if (levelDomains.length > 0) filtered = levelDomains;
        }
      }

      if (filtered.length === 0) {
        throw new Error(`No available exposed devices in ${decision.targetId}`);
      }

      const uniqueDomains = new Set(filtered.map((m) => m.domain));
      const serviceDomain = uniqueDomains.size === 1 ? [...uniqueDomains][0]! : "homeassistant";
      const entityIds = filtered.map((m) => m.id);
      const { domain, service, serviceData } = mapActionToService(
        serviceDomain,
        decision.action,
        decision.level
      );
      return this.callService(domain, service, serviceData, { entity_id: entityIds });
    }

    const target: Record<string, unknown> = { entity_id: decision.targetId };
    const entityDomain = getEntityDomain(decision.targetId);
    const { domain, service, serviceData } = mapActionToService(
      entityDomain,
      decision.action,
      decision.level
    );

    return this.callService(domain, service, serviceData, target);
  }

  public async listAssistPipelines(): Promise<HaAssistPipelinesResponse> {
    if (!this.connected) {
      return { connected: false, preferredPipelineId: null, pipelines: [] };
    }
    try {
      const res = (await this.sendCommand({
        type: "assist_pipeline/pipeline/list"
      })) as {
        pipelines?: Array<Record<string, unknown>>;
        preferred_pipeline?: string | null;
      } | null;

      const pipelines: HaAssistPipelineInfo[] = Array.isArray(res?.pipelines)
        ? res.pipelines
            .filter((p) => p && typeof p.id === "string")
            .map((p) => ({
              id: String(p.id),
              name: typeof p.name === "string" && p.name.trim() ? p.name : String(p.id),
              language: typeof p.language === "string" ? p.language : "en",
              conversationEngine:
                typeof p.conversation_engine === "string" ? p.conversation_engine : "",
              conversationLanguage:
                typeof p.conversation_language === "string" ? p.conversation_language : null,
              sttEngine: typeof p.stt_engine === "string" ? p.stt_engine : null,
              sttLanguage: typeof p.stt_language === "string" ? p.stt_language : null,
              ttsEngine: typeof p.tts_engine === "string" ? p.tts_engine : null,
              ttsLanguage: typeof p.tts_language === "string" ? p.tts_language : null,
              ttsVoice: typeof p.tts_voice === "string" ? p.tts_voice : null
            }))
        : [];

      return {
        connected: true,
        preferredPipelineId:
          typeof res?.preferred_pipeline === "string" ? res.preferred_pipeline : null,
        pipelines
      };
    } catch {
      return { connected: this.connected, preferredPipelineId: null, pipelines: [] };
    }
  }

  public async runSubscription(
    payload: Record<string, unknown>,
    onEvent: (event: Record<string, unknown>) => void,
    onError?: (err: Error) => void
  ): Promise<() => void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Home Assistant is not connected");
    }
    const id = this.nextId++;
    this.subscriptions.set(id, {
      onEvent,
      onError: onError ?? (() => undefined)
    });

    try {
      await this.sendCommandWithId(id, payload);
    } catch (err) {
      this.subscriptions.delete(id);
      throw err;
    }

    return () => {
      this.subscriptions.delete(id);
    };
  }

  public sendBinary(data: Buffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Home Assistant is not connected");
    }
    this.ws.send(data);
  }

  public async fetchCoreUrl(
    relativeOrAbsoluteUrl: string
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const conn = this.opts.getConnection();
    const base = conn.httpUrl.replace(/\/+$/, "");
    const targetUrl = /^https?:\/\//i.test(relativeOrAbsoluteUrl)
      ? relativeOrAbsoluteUrl
      : `${base}${relativeOrAbsoluteUrl.startsWith("/") ? "" : "/"}${relativeOrAbsoluteUrl}`;

    const headers: Record<string, string> = {};
    if (conn.token.trim()) {
      headers.Authorization = `Bearer ${conn.token.trim()}`;
    }

    const res = await fetch(targetUrl, { headers });
    if (!res.ok) {
      throw new Error(`Failed to fetch HA media (${res.status}): ${(await res.text()).slice(0, 160)}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get("content-type") ?? "";
    return { buffer, contentType };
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
      if (typeof msg.id === "number") {
        const sub = this.subscriptions.get(msg.id);
        if (sub) {
          sub.onEvent((msg.event ?? {}) as Record<string, unknown>);
          return;
        }
      }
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
      event.event_type === "device_registry_updated" ||
      event.event_type === "area_registry_updated" ||
      event.event_type === "floor_registry_updated" ||
      event.event_type === "label_registry_updated"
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
          event_type: "device_registry_updated"
        }).catch(() => undefined),
        this.sendCommand({
          type: "subscribe_events",
          event_type: "area_registry_updated"
        }).catch(() => undefined),
        this.sendCommand({
          type: "subscribe_events",
          event_type: "floor_registry_updated"
        }).catch(() => undefined),
        this.sendCommand({
          type: "subscribe_events",
          event_type: "label_registry_updated"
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
    const [entitiesRes, devicesRes, areasRes, floorsRes, labelsRes, exposedRes] = await Promise.all([
      this.sendCommand({ type: "config/entity_registry/list" }).catch(() => []),
      this.sendCommand({ type: "config/device_registry/list" }).catch(() => []),
      this.sendCommand({ type: "config/area_registry/list" }).catch(() => []),
      this.sendCommand({ type: "config/floor_registry/list" }).catch(() => []),
      this.sendCommand({ type: "config/label_registry/list" }).catch(() => []),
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

    if (Array.isArray(devicesRes)) {
      this.deviceRegistry.clear();
      for (const device of devicesRes as HaDeviceRegistryEntry[]) {
        if (device?.id) {
          this.deviceRegistry.set(device.id, device);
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

    if (Array.isArray(floorsRes)) {
      this.floorRegistry.clear();
      for (const floor of floorsRes as HaFloorRegistryEntry[]) {
        if (floor?.floor_id) {
          this.floorRegistry.set(floor.floor_id, floor);
        }
      }
    }

    if (Array.isArray(labelsRes)) {
      this.labelRegistry.clear();
      for (const label of labelsRes as HaLabelRegistryEntry[]) {
        if (label?.label_id) {
          this.labelRegistry.set(label.label_id, label);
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
    const id = this.nextId++;
    return this.sendCommandWithId(id, payload);
  }

  private sendCommandWithId(id: number, payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Home Assistant is not connected"));
        return;
      }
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
    for (const [, sub] of this.subscriptions) {
      sub.onError(err);
    }
    this.subscriptions.clear();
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
