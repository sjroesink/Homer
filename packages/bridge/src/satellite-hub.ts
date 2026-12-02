import crypto from "node:crypto";
import { WebSocket } from "ws";
import {
  BridgeDashboardStateMessage,
  BridgeOutboundMessage,
  SatelliteInboundMessageSchema,
  SatelliteInfo,
  SatelliteUiState,
  SttProviderId
} from "@homer/shared";
import { IrSatelliteTransport } from "./ir/service.js";
import { VoicePipeline } from "./voice/pipeline.js";
import { SttSession } from "./voice/types.js";

interface ActiveTurn {
  turnId: string;
  startedAt: number;
  sttProvider: SttProviderId | null;
  sttSession: SttSession | null;
  pendingChunks: Buffer[];
  pendingEos: boolean;
  aborted: boolean;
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

interface PendingIrLearn {
  satelliteId: string;
  resolve: (res: { ok: boolean; carrierHz: number; timingsUs: number[]; reason?: string }) => void;
  timer: NodeJS.Timeout;
}

export class SatelliteHub implements IrSatelliteTransport {
  private readonly satellites = new Map<string, ConnectedSatellite>();
  private readonly pendingLearns = new Map<string, PendingIrLearn>();
  private readonly pipeline: VoicePipeline;
  private readonly getAuthToken: () => string;
  private readonly getForceIrTx?: (deviceId: string) => boolean;
  private readonly getActiveWakeWord?: () => ActiveWakeWordPush | null;
  private readonly getDashboardState?: () => BridgeDashboardStateMessage;
  private readonly onTileAction?: (entityId: string) => Promise<void>;
  private readonly onSensorTelemetry?: (sat: SatelliteInfo) => void;
  private readonly onSatellitesChange?: (list: SatelliteInfo[]) => void;

  constructor(opts: {
    pipeline: VoicePipeline;
    getAuthToken: () => string;
    getForceIrTx?: (deviceId: string) => boolean;
    getActiveWakeWord?: () => ActiveWakeWordPush | null;
    getDashboardState?: () => BridgeDashboardStateMessage;
    onTileAction?: (entityId: string) => Promise<void>;
    onSensorTelemetry?: (sat: SatelliteInfo) => void;
    onSatellitesChange?: (list: SatelliteInfo[]) => void;
  }) {
    this.pipeline = opts.pipeline;
    this.getAuthToken = opts.getAuthToken;
    this.getForceIrTx = opts.getForceIrTx;
    this.getActiveWakeWord = opts.getActiveWakeWord;
    this.getDashboardState = opts.getDashboardState;
    this.onTileAction = opts.onTileAction;
    this.onSensorTelemetry = opts.onSensorTelemetry;
    this.onSatellitesChange = opts.onSatellitesChange;
  }

  public refreshOverrides(): void {
    for (const sat of this.satellites.values()) {
      sat.info.forceIrTx = this.getForceIrTx?.(sat.info.deviceId) ?? false;
    }
    this.emitChange();
  }

  public sendIr(
    satelliteId: string,
    payload: { carrierHz: number; timingsUs: number[]; repeats: number }
  ): void {
    const sat = this.satellites.get(satelliteId);
    if (!sat || sat.socket.readyState !== WebSocket.OPEN) {
      throw new Error(`Satellite '${satelliteId}' is not connected`);
    }
    if (!sat.info.capabilities.irTx && !sat.info.forceIrTx) {
      throw new Error(
        `Satellite '${sat.info.name}' does not report an IR blaster (attach Sensor Dock or enable Force IR Blaster)`
      );
    }
    this.sendJson(sat.socket, {
      type: "ir_send",
      carrierHz: payload.carrierHz,
      timingsUs: payload.timingsUs,
      repeats: payload.repeats
    });
  }

  public learnIr(
    satelliteId: string,
    timeoutMs = 10_000
  ): Promise<{ ok: boolean; carrierHz: number; timingsUs: number[]; reason?: string }> {
    const sat = this.satellites.get(satelliteId);
    if (!sat || sat.socket.readyState !== WebSocket.OPEN) {
      return Promise.resolve({
        ok: false,
        carrierHz: 38_000,
        timingsUs: [],
        reason: `Satellite '${satelliteId}' is not connected`
      });
    }
    if (!sat.info.capabilities.irRx && !sat.info.forceIrTx) {
      return Promise.resolve({
        ok: false,
        carrierHz: 38_000,
        timingsUs: [],
        reason: `Satellite '${sat.info.name}' does not have an IR receiver (Sensor Dock required)`
      });
    }

    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingLearns.delete(requestId);
        resolve({ ok: false, carrierHz: 38_000, timingsUs: [], reason: "timeout" });
      }, timeoutMs + 2500);

      this.pendingLearns.set(requestId, { satelliteId, resolve, timer });
      this.sendJson(sat.socket, {
        type: "ir_learn_start",
        requestId,
        timeoutMs
      });
    });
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
        if (sat?.activeTurn && !sat.activeTurn.aborted) {
          const buf = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
          if (sat.activeTurn.sttSession) {
            sat.activeTurn.sttSession.pushAudio(buf);
          } else {
            sat.activeTurn.pendingChunks.push(buf);
          }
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
          if (existing.activeTurn) {
            existing.activeTurn.aborted = true;
            existing.activeTurn.sttSession?.abort();
          }
          try {
            existing.socket.close();
          } catch {
            // ignore
          }
        }

        const supportsWakeWordOta = Boolean(msg.wakeWordSha256);
        const dock = msg.dock ?? "unknown";
        const capabilities = {
          irTx: msg.capabilities?.irTx ?? false,
          irRx: msg.capabilities?.irRx ?? false,
          radar: msg.capabilities?.radar ?? false,
          tempHumidity: msg.capabilities?.tempHumidity ?? false
        };
        const forceIrTx = this.getForceIrTx?.(msg.deviceId) ?? false;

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
            wakeWordId: msg.wakeWordId,
            dock,
            capabilities,
            forceIrTx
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

      if (msg.type === "sensor_telemetry") {
        if (typeof msg.temperatureC === "number") sat.info.temperatureC = msg.temperatureC;
        if (typeof msg.humidityPct === "number") sat.info.humidityPct = msg.humidityPct;
        if (typeof msg.presence === "boolean") sat.info.presence = msg.presence;
        this.onSensorTelemetry?.({ ...sat.info });
        this.emitChange();
        return;
      }

      if (msg.type === "ir_learned") {
        const key = msg.requestId
          ? msg.requestId
          : [...this.pendingLearns.entries()].find(([, v]) => v.satelliteId === sat.info.deviceId)?.[0];
        if (key) {
          const pending = this.pendingLearns.get(key);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingLearns.delete(key);
            pending.resolve({
              ok: msg.ok,
              carrierHz: msg.carrierHz,
              timingsUs: msg.timingsUs,
              reason: msg.reason
            });
          }
        }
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
        if (sat.activeTurn) {
          sat.activeTurn.aborted = true;
          sat.activeTurn.sttSession?.abort();
        }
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
      sat.activeTurn.aborted = true;
      sat.activeTurn.sttSession?.abort();
      sat.activeTurn = null;
    }

    const turn: ActiveTurn = {
      turnId,
      startedAt: performance.now(),
      sttProvider: null,
      sttSession: null,
      pendingChunks: [],
      pendingEos: false,
      aborted: false
    };
    sat.activeTurn = turn;

    this.setUiState(sat, "listening");
    // Do NOT echo chime:"listen" back while the satellite is actively capturing audio,
    // otherwise the speaker chime bleeds into the microphone and Whisper hears "MUZIEK".
    this.sendJson(sat.socket, {
      type: "ui_state",
      state: "listening",
      turnId,
      chime: "none"
    });

    try {
      const { providerId, session } = await this.pipeline.startSttSession();
      if (turn.aborted || sat.activeTurn !== turn) {
        session.abort();
        return;
      }
      turn.sttProvider = providerId;
      turn.sttSession = session;
      for (const chunk of turn.pendingChunks) {
        session.pushAudio(chunk);
      }
      turn.pendingChunks = [];
      if (turn.pendingEos) {
        void this.handleEos(sat, turnId);
      }
    } catch (err) {
      if (sat.activeTurn === turn) {
        sat.activeTurn = null;
      }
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
    if (!turn.sttSession || !turn.sttProvider) {
      // STT TCP handshake is still connecting; handleEos will re-run once ready.
      turn.pendingEos = true;
      return;
    }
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
    const heard = transcript.trim();
    if (!heard) {
      this.setUiState(sat, "idle");
      this.sendJson(sat.socket, {
        type: "ui_state",
        state: "error",
        turnId,
        title: "Niets gehoord",
        subtitle: "STT gaf lege tekst terug",
        chime: "error"
      });
      return;
    }

    // Immediately show the heard STT transcript on the BOX-3 screen while routing decision
    const heardPreview = `"${heard.slice(0, 44)}"`;
    this.sendJson(sat.socket, {
      type: "ui_state",
      state: "processing",
      turnId,
      title: heardPreview,
      subtitle: `STT ${sttMs} ms · Verwerken...`
    });

    const trace = await this.pipeline.processTextCommand({
      transcript: heard,
      source: "satellite",
      satelliteId: sat.info.deviceId,
      satelliteName: sat.info.name,
      sttMs,
      sttProvider: turn.sttProvider,
      onImmediateFeedback: (fb) => {
        this.setUiState(sat, fb.state);
        sat.info.lastLatencyMs = fb.latencyMs;
        const subtitleWithHeard =
          fb.state === "success"
            ? heardPreview
            : `${heardPreview} · ${fb.subtitle}`.slice(0, 88);
        this.sendJson(sat.socket, {
          type: "ui_state",
          state: fb.state,
          turnId,
          title: fb.title,
          subtitle: subtitleWithHeard,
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
