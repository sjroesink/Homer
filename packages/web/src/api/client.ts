import {
  FirmwareManifest,
  HaAssistPipelinesResponse,
  HaIntegrationStatus,
  HarmonyDeviceProfile,
  HealthResponse,
  IrDevice,
  IrDeviceCreateRequest,
  IrDeviceUpdateRequest,
  PipelineTrace,
  PublicHomerConfig,
  SatelliteInfo,
  TestCommandRequest,
  WakeWordActivateRequest,
  WakeWordListResponse,
  WakeWordModel,
  WakeWordUploadRequest,
  WebEventMessage
} from "@homer/shared";

export interface HarmonyManufacturer {
  name: string;
  slug: string;
  count: number;
}

export interface HarmonyModel {
  model: string;
  file: string;
  id?: number;
}

export interface HaEntityInventoryItem {
  id: string;
  kind: "entity" | "area" | "group";
  domain: string;
  name: string;
  areaName?: string;
  floorName?: string;
  labels?: string[];
  memberCount?: number;
  state?: string;
  haExposed: boolean;
  exposed: boolean;
}

export interface HaEntitiesResponse {
  connected: boolean;
  exposedCount: number;
  maxTargets: number;
  inventory: HaEntityInventoryItem[];
}

export function resolveRelativeUrl(subPath: string): string {
  const clean = subPath.replace(/^\/+/, "");
  const hrefNoQuery = window.location.href.split(/[?#]/)[0] ?? window.location.href;
  const base = hrefNoQuery.endsWith("/") ? hrefNoQuery : `${hrefNoQuery}/`;
  return new URL(clean, base).toString();
}

export function resolveWebSocketUrl(subPath: string): string {
  const httpUrl = new URL(resolveRelativeUrl(subPath));
  httpUrl.protocol = httpUrl.protocol === "https:" ? "wss:" : "ws:";
  return httpUrl.toString();
}

export function defaultSatelliteWsUrl(): string {
  return resolveWebSocketUrl("ws/satellite");
}

async function fetchJson<T>(subPath: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(resolveRelativeUrl(subPath), {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers ?? {})
    }
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

export const homerApi = {
  getHealth: () => fetchJson<HealthResponse>("api/health"),
  getConfig: () => fetchJson<PublicHomerConfig>("api/config"),
  updateConfig: (patch: Record<string, unknown>) =>
    fetchJson<PublicHomerConfig>("api/config", {
      method: "PUT",
      body: JSON.stringify(patch)
    }),
  getEntities: () => fetchJson<HaEntitiesResponse>("api/ha/entities"),
  getHaAssistPipelines: () =>
    fetchJson<HaAssistPipelinesResponse>("api/ha/assist/pipelines"),
  getHaIntegrationStatus: () =>
    fetchJson<HaIntegrationStatus>("api/ha/integration/status"),
  installHaIntegration: () =>
    fetchJson<HaIntegrationStatus>("api/ha/integration/install", {
      method: "POST",
      body: "{}"
    }),
  getSatellites: () => fetchJson<SatelliteInfo[]>("api/satellites"),
  getWakeWords: () => fetchJson<WakeWordListResponse>("api/wakewords"),
  uploadWakeWord: (req: WakeWordUploadRequest) =>
    fetchJson<WakeWordModel>("api/wakewords", {
      method: "POST",
      body: JSON.stringify(req)
    }),
  activateWakeWord: (req: WakeWordActivateRequest) =>
    fetchJson<WakeWordListResponse>("api/wakewords/active", {
      method: "PUT",
      body: JSON.stringify(req)
    }),
  deleteWakeWord: (id: string) =>
    fetchJson<{ deleted: boolean }>(`api/wakewords/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),
  searchHarmonyManufacturers: (q: string) =>
    fetchJson<HarmonyManufacturer[]>(
      `api/ir/harmony/manufacturers?q=${encodeURIComponent(q)}`
    ),
  searchHarmonyModels: (manufacturer: string, q: string) =>
    fetchJson<HarmonyModel[]>(
      `api/ir/harmony/models?manufacturer=${encodeURIComponent(manufacturer)}&q=${encodeURIComponent(q)}`
    ),
  getHarmonyDevice: (manufacturer: string, file: string) =>
    fetchJson<HarmonyDeviceProfile>(
      `api/ir/harmony/device?manufacturer=${encodeURIComponent(manufacturer)}&file=${encodeURIComponent(file)}`
    ),
  getIrDevices: () => fetchJson<IrDevice[]>("api/ir/devices"),
  createIrDevice: (req: IrDeviceCreateRequest) =>
    fetchJson<IrDevice>("api/ir/devices", {
      method: "POST",
      body: JSON.stringify(req)
    }),
  updateIrDevice: (id: string, patch: IrDeviceUpdateRequest) =>
    fetchJson<IrDevice>(`api/ir/devices/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(patch)
    }),
  deleteIrDevice: (id: string) =>
    fetchJson<{ deleted: boolean }>(`api/ir/devices/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),
  sendIrCommand: (deviceId: string, command: string, repeats?: number) =>
    fetchJson<{ ok: boolean; latencyMs: number }>("api/ir/send", {
      method: "POST",
      body: JSON.stringify({ deviceId, command, ...(repeats ? { repeats } : {}) })
    }),
  sendRawIr: (satelliteId: string, pronto: string, repeats = 1) =>
    fetchJson<{ ok: boolean; carrierHz: number; pulses: number; latencyMs: number }>(
      "api/ir/send-raw",
      {
        method: "POST",
        body: JSON.stringify({ satelliteId, pronto, repeats })
      }
    ),
  learnIrCommand: (satelliteId: string, timeoutMs = 10_000) =>
    fetchJson<{ ok: boolean; pronto?: string; carrierHz?: number; pulses?: number; reason?: string }>(
      "api/ir/learn",
      {
        method: "POST",
        body: JSON.stringify({ satelliteId, timeoutMs })
      }
    ),
  getTraces: () => fetchJson<PipelineTrace[]>("api/traces"),
  getFirmwareManifest: () => fetchJson<FirmwareManifest>("api/firmware/manifest"),
  testCommand: (req: TestCommandRequest) =>
    fetchJson<PipelineTrace>("api/test-command", {
      method: "POST",
      body: JSON.stringify(req)
    })
};

export function subscribeHomerEvents(
  onEvent: (event: WebEventMessage) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(resolveWebSocketUrl("ws/events"));
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WebEventMessage;
        onEvent(msg);
      } catch {
        // ignore
      }
    };
    ws.onclose = () => {
      if (!closed) {
        retryTimer = window.setTimeout(connect, 2000);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    ws?.close();
  };
}
