import { WebSocket } from "ws";
import {
  BridgeDashboardStateMessage,
  BridgeOutboundMessage,
  SatelliteInboundMessageSchema,
  SatelliteInfo,
  SatelliteUiState,
  SttProviderId
} from "@homer/shared";
import { VoicePipeline } from "./voice/pipeline.js";
import { SttSession } from "./voice/types.js";

interface ActiveTurn {
  turnId: string;
  startedAt: number;
  sttProvider: SttProviderId;
  sttSession: SttSession;
}

interface ConnectedSatellite {
  socket: WebSocket;
  info: SatelliteInfo;
  activeTurn: ActiveTurn | null;
  supportsWakeWordOta: boolean;
}

export interface ActiveWakeWordPush {
  id: string;
  name: string;
  sha256: string;
  tflite: Buffer;
  probabilityCutoff: number;
  slidingWindowSize: number;
  tensorArenaSize: number;
  hasOverrides?: boolean;
}

export class SatelliteHub {
  private readonly satellites = new Map<string, ConnectedSatellite>();
  private readonly pipeline: VoicePipeline;
  private readonly getAuthToken: () => string;
  private readonly getActiveWakeWord?: () => ActiveWakeWordPush | null;
  private readonly getDashboardState?: () => BridgeDashboardStateMessage;
  private readonly onTileAction?: (entityId: string) => Promise<void>;
  private readonly onSatellitesChange?: (list: SatelliteInfo[]) => void;

  constructor(opts: {
    pipeline: VoicePipeline;
    getAuthToken: () => string;
    getActiveWakeWord?: () => ActiveWakeWordPush | null;
    getDashboardState?: () => BridgeDashboardStateMessage;
    onTileAction?: (entityId: string) => Promise<void>;
    onSatellitesChange?: (list: SatelliteInfo[]) => void;
  }) {
    this.pipeline = opts.pipeline;
    this.getAuthToken = opts.getAuthToken;
    this.getActiveWakeWord = opts.getActiveWakeWord;
    this.getDashboardState = opts.getDashboardState;
    this.onTileAction = opts.onTileAction;
    this.onSatellitesChange = opts.onSatellitesChange;
  }

  public pushWakeWordToAll(ww: ActiveWakeWordPush): void {
    for (const sat of this.satellites.values()) {
      if (sat.supportsWakeWordOta) {
        this.streamWakeWordToSatellite(sat, ww);
      }
    }
    this.pushDashboardToAll();
    this.emitChange();
  }

  public pushDashboardToAll(): void {
    const state = this.getDashboardState?.();
    if (!state) return;
    for (const sat of this.satellites.values()) {
      if (sat.supportsWakeWordOta) {
        this.sendJson(sat.socket, state);
      }
    }
  }

  public listSatellites(): SatelliteInfo[] {
    return [...this.satellites.values()].map((s) => ({ ...s.info }));
  }

  public handleConnection(socket: WebSocket): void {
    let deviceId: string | null = null;

    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        if (!deviceId) return;
        const sat = this.satellites.get(deviceId);
        if (sat?.activeTurn) {
          const buf = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
          sat.activeTurn.sttSession.pushAudio(buf);
        }
        return;
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(data.toString("utf8"));
      } catch {
        return;
      }

      const parsed = SatelliteInboundMessageSchema.safeParse(rawJson);
      if (!parsed.success) return;
      const msg = parsed.data;

      if (msg.type === "ping") {
        this.sendJson(socket, { type: "pong", ts: msg.ts });
        if (deviceId) {
          const sat = this.satellites.get(deviceId);
          if (sat) sat.info.lastSeenAt = new Date().toISOString();
        }
        return;
      }

      if (msg.type === "hello") {
        const expectedToken = this.getAuthToken().trim();
        if (expectedToken && msg.token !== expectedToken) {
          this.sendJson(socket, {
            type: "ui_state",
            state: "error",
            title: "Auth failed",
            subtitle: "Invalid token",
            chime: "error"
          });
          socket.close(4001, "Invalid satellite token");
          return;
        }

        deviceId = msg.deviceId;
        const now = new Date().toISOString();
        const existing = this.satellites.get(deviceId);
        if (existing && existing.socket !== socket) {
          existing.activeTurn?.sttSession.abort();
          try {
            existing.socket.close();
          } catch {
            // ignore
          }
        }

        const supportsWakeWordOta = Boolean(msg.wakeWordSha256);
        this.satellites.set(deviceId, {
          socket,
          activeTurn: null,
          supportsWakeWordOta,
          info: {
            deviceId: msg.deviceId,
            name: msg.name,
            board: msg.board,
            firmwareVersion: msg.firmwareVersion,
            connected: true,
            muted: false,
            uiState: "idle",
            connectedAt: now,
            lastSeenAt: now,
            wakeWordId: msg.wakeWordId
          }
        });

        this.sendJson(socket, { type: "ui_state", state: "idle" });
        const desiredWw = this.getActiveWakeWord?.();
        const satObj = this.satellites.get(deviceId);
        if (
          desiredWw &&
          satObj &&
          satObj.supportsWakeWordOta &&
          (msg.wakeWordSha256 !== desiredWw.sha256 || desiredWw.hasOverrides)
        ) {
          this.streamWakeWordToSatellite(satObj, desiredWw);
        }
        if (satObj?.supportsWakeWordOta) {
          const dash = this.getDashboardState?.();
          if (dash) this.sendJson(socket, dash);
        }
        this.emitChange();
        return;
      }

      if (!deviceId) return;
      const sat = this.satellites.get(deviceId);
      if (!sat) return;
      sat.info.lastSeenAt = new Date().toISOString();

      if (msg.type === "mute_state") {
        sat.info.muted = msg.muted;
        sat.info.uiState = msg.muted ? "muted" : "idle";
        this.emitChange();
        return;
      }

      if (msg.type === "tile_action") {
        void this.handleTileAction(sat, msg.entityId);
        return;
      }

      if (msg.type === "wake") {
        void this.handleWake(sat, msg.turnId);
        return;
      }

      if (msg.type === "eos") {
        void this.handleEos(sat, msg.turnId);
      }
    });

    socket.on("close", () => {
      if (!deviceId) return;
      const sat = this.satellites.get(deviceId);
      if (sat && sat.socket === socket) {
        sat.activeTurn?.sttSession.abort();
        this.satellites.delete(deviceId);
        this.emitChange();
      }
    });
  }

  private async handleTileAction(sat: ConnectedSatellite, entityId: string): Promise<void> {
    if (!this.onTileAction) return;
    try {
      await this.onTileAction(entityId);
      setTimeout(() => {
        const dash = this.getDashboardState?.();
        if (dash && sat.socket.readyState === WebSocket.OPEN) {
          this.sendJson(sat.socket, dash);
        }
      }, 250);
    } catch {
      this.sendJson(sat.socket, {
        type: "ui_state",
        state: "error",
        title: "Action failed",
        subtitle: entityId.slice(0, 32),
        chime: "error"
      });
    }
  }

  private async handleWake(sat: ConnectedSatellite, turnId: string): Promise<void> {
    if (sat.activeTurn) {
      sat.activeTurn.sttSession.abort();
      sat.activeTurn = null;
    }

    this.setUiState(sat, "listening");
    this.sendJson(sat.socket, {
      type: "ui_state",
      state: "listening",
      turnId,
      chime: "listen"
    });

    try {
      const { providerId, session } = await this.pipeline.startSttSession();
      sat.activeTurn = {
        turnId,
        startedAt: performance.now(),
        sttProvider: providerId,
        sttSession: session
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setUiState(sat, "error");
      this.sendJson(sat.socket, {
        type: "ui_state",
        state: "error",
        turnId,
        title: "STT Error",
        subtitle: msg.slice(0, 40),
        chime: "error"
      });
    }
  }

  private async handleEos(sat: ConnectedSatellite, turnId: string): Promise<void> {
    const turn = sat.activeTurn;
    if (!turn || turn.turnId !== turnId) return;
    sat.activeTurn = null;

    this.setUiState(sat, "processing");
    this.sendJson(sat.socket, {
      type: "ui_state",
      state: "processing",
      turnId
    });

    const sttFinishStart = performance.now();
    let transcript = "";
    try {
      transcript = await turn.sttSession.finish();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setUiState(sat, "error");
      this.sendJson(sat.socket, {
        type: "ui_state",
        state: "error",
        turnId,
        title: "STT Error",
        subtitle: msg.slice(0, 40),
        chime: "error"
      });
      return;
    }

    const sttMs = Math.round(performance.now() - sttFinishStart);
    if (!transcript.trim()) {
      this.setUiState(sat, "idle");
      this.sendJson(sat.socket, { type: "ui_state", state: "idle", turnId });
      return;
    }

    const trace = await this.pipeline.processTextCommand({
      transcript,
      source: "satellite",
      satelliteId: sat.info.deviceId,
      satelliteName: sat.info.name,
      sttMs,
      sttProvider: turn.sttProvider,
      onImmediateFeedback: (fb) => {
        this.setUiState(sat, fb.state);
        sat.info.lastLatencyMs = fb.latencyMs;
        this.sendJson(sat.socket, {
          type: "ui_state",
          state: fb.state,
          turnId,
          title: fb.title,
          subtitle: fb.subtitle,
          latencyMs: fb.latencyMs,
          chime: fb.chime
        });
      },
      onTtsAudio: (pcm16k, spokenText) => {
        this.streamTtsToSatellite(sat.socket, turnId, pcm16k, spokenText);
      }
    });

    sat.info.lastLatencyMs = trace.latency.actionTotalMs;
    this.emitChange();
  }

  private streamTtsToSatellite(
    socket: WebSocket,
    turnId: string,
    pcm16k: Buffer,
    text: string
  ): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    this.sendJson(socket, {
      type: "tts_start",
      turnId,
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      text
    });

    const chunkSize = 1280; // 40ms of 16kHz 16-bit mono PCM
    for (let offset = 0; offset < pcm16k.length; offset += chunkSize) {
      if (socket.readyState !== WebSocket.OPEN) break;
      socket.send(pcm16k.subarray(offset, offset + chunkSize));
    }

    this.sendJson(socket, { type: "tts_end", turnId });
  }

  private streamWakeWordToSatellite(
    sat: ConnectedSatellite,
    ww: ActiveWakeWordPush
  ): void {
    if (sat.socket.readyState !== WebSocket.OPEN) return;
    this.sendJson(sat.socket, {
      type: "wake_word_start",
      id: ww.id,
      name: ww.name,
      sha256: ww.sha256,
      size: ww.tflite.length,
      probabilityCutoff: ww.probabilityCutoff,
      slidingWindowSize: ww.slidingWindowSize,
      tensorArenaSize: ww.tensorArenaSize
    });

    const chunkSize = 2048;
    for (let offset = 0; offset < ww.tflite.length; offset += chunkSize) {
      if (sat.socket.readyState !== WebSocket.OPEN) break;
      sat.socket.send(ww.tflite.subarray(offset, offset + chunkSize));
    }

    this.sendJson(sat.socket, { type: "wake_word_end", id: ww.id });
    sat.info.wakeWordId = ww.id;
  }

  private setUiState(sat: ConnectedSatellite, state: SatelliteUiState): void {
    sat.info.uiState = state;
    this.emitChange();
  }

  private sendJson(socket: WebSocket, payload: BridgeOutboundMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  private emitChange(): void {
    this.onSatellitesChange?.(this.listSatellites());
  }
}
