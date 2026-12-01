import {
  FirmwareManifest,
  HealthResponse,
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

export interface HaEntityInventoryItem {
  id: string;
  kind: "entity" | "area";
  domain: string;
  name: string;
  areaName?: string;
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
  return new URL(clean, window.location.href).toString();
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
  const res = await fetch(resolveRelativeUrl(subPath), {
    ...init,
    headers: {
      "Content-Type": "application/json",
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
