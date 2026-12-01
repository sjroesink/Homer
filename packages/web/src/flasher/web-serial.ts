import { ESPLoader, Transport } from "esptool-js";
import {
  FirmwareManifest,
  SerialProvisionPayload,
  SerialProvisionPayloadSchema,
  SerialProvisionResponse,
  SerialProvisionResponseSchema
} from "@homer/shared";
import { resolveRelativeUrl } from "../api/client";

export interface WebSerialCapability {
  supported: boolean;
  reason?: "insecure_context" | "unsupported_browser";
  guidance?: string;
}

export function checkWebSerialSupport(env?: {
  isSecureContext: boolean;
  hasSerial: boolean;
  origin: string;
}): WebSerialCapability {
  const isSecureContext = env ? env.isSecureContext : window.isSecureContext;
  const hasSerial = env ? env.hasSerial : "serial" in navigator;
  const origin = env ? env.origin : window.location.origin;

  if (!isSecureContext) {
    return {
      supported: false,
      reason: "insecure_context",
      guidance: `Web Serial is blocked on insecure origin (${origin}). Open Homer over HTTPS or http://localhost (e.g. via standalone Docker on your laptop, pointing the Bridge URL to your Home Assistant NUC) to flash via USB.`
    };
  }

  if (!hasSerial) {
    return {
      supported: false,
      reason: "unsupported_browser",
      guidance:
        "This browser does not support Web Serial. Use a desktop Chromium browser (Chrome, Edge, or Brave) to flash the ESP32-S3-BOX-3 over USB."
    };
  }

  return { supported: true };
}

export function encodeSerialProvisionLine(payload: SerialProvisionPayload): string {
  const validated = SerialProvisionPayloadSchema.parse(payload);
  return `${JSON.stringify(validated)}\n`;
}

export function parseSerialProvisionLine(line: string): SerialProvisionResponse | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const res = SerialProvisionResponseSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

function uint8ToBinaryString(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let result = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    result += String.fromCharCode(...slice);
  }
  return result;
}

export interface WebSerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

export async function requestSerialPort(): Promise<WebSerialPortLike> {
  const nav = navigator as Navigator & {
    serial: { requestPort(options?: unknown): Promise<WebSerialPortLike> };
  };
  return nav.serial.requestPort({
    filters: [
      { usbVendorId: 0x303a }, // Espressif USB JTAG / Serial
      { usbVendorId: 0x10c4 }, // Silicon Labs CP210x
      { usbVendorId: 0x1a86 } // WCH CH34x
    ]
  });
}

export async function flashEsp32Box3(params: {
  port: WebSerialPortLike;
  manifest: FirmwareManifest;
  eraseAll?: boolean;
  onProgress: (percent: number, label: string) => void;
  onLog: (line: string) => void;
}): Promise<void> {
  const { port, manifest, eraseAll, onProgress, onLog } = params;
  if (!manifest.available || manifest.parts.length === 0) {
    throw new Error("No precompiled firmware binaries are available on this Homer server.");
  }

  onProgress(2, "Downloading firmware images...");
  const fileArray: Array<{ data: string; address: number }> = [];
  for (const part of manifest.parts) {
    const url = resolveRelativeUrl(`api/firmware/${part.path}`);
    onLog(`Fetching ${part.path} (offset 0x${part.offset.toString(16)})...`);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to download ${part.path}: HTTP ${res.status}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    fileArray.push({
      data: uint8ToBinaryString(bytes),
      address: part.offset
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const transport = new Transport(port as any, true);
  const loader = new ESPLoader({
    transport,
    baudrate: 460800,
    romBaudrate: 115200,
    terminal: {
      clean: () => {},
      writeLine: (data: string) => onLog(data),
      write: (data: string) => onLog(data)
    }
  });

  try {
    onProgress(10, "Connecting to ESP32-S3 bootloader...");
    const chip = await loader.main();
    onLog(`Connected to chip: ${chip}`);

    if (eraseAll) {
      onProgress(15, "Erasing flash...");
      await loader.eraseFlash();
    }

    onProgress(20, "Writing firmware to flash...");
    await loader.writeFlash({
      fileArray,
      flashSize: "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex, written, total) => {
        const fileFraction = total > 0 ? written / total : 1;
        const overall = 20 + Math.round(((fileIndex + fileFraction) / fileArray.length) * 75);
        onProgress(overall, `Flashing image ${fileIndex + 1}/${fileArray.length} (${Math.round(fileFraction * 100)}%)`);
      }
    });

    onProgress(98, "Rebooting ESP32-S3-BOX-3...");
    await loader.after("hard_reset");
    onProgress(100, "Flash complete!");
    onLog("ESP32-S3-BOX-3 flashed and rebooted.");
  } finally {
    try {
      await transport.disconnect();
    } catch {
      // ignore disconnect cleanup errors
    }
  }
}

export async function readSerialLogs(params: {
  port: WebSerialPortLike;
  onLog: (line: string) => void;
  durationMs?: number;
}): Promise<void> {
  const { port, onLog, durationMs = 5000 } = params;
  await port.open({ baudRate: 115200 });
  if (port.setSignals) {
    try {
      await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    } catch {
      // ignore
    }
  }
  const decoder = new TextDecoder();
  const reader = port.readable?.getReader();
  if (!reader) {
    await port.close();
    return;
  }

  let buffer = "";
  const deadline = Date.now() + durationMs;
  try {
    onLog(`Reading USB serial logs for ${Math.round(durationMs / 1000)}s (press Reset on BOX-3 to see boot output)...`);
    while (Date.now() < deadline) {
      const remaining = Math.max(50, deadline - Date.now());
      const res = await Promise.race([
        reader.read(),
        new Promise<{ value: undefined; done: true }>((resolve) =>
          setTimeout(() => resolve({ value: undefined, done: true }), remaining)
        )
      ]);
      if (res.done || !res.value) break;
      buffer += decoder.decode(res.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const l of lines) {
        if (l.trim()) onLog(`[BOX-3] ${l.trim()}`);
      }
    }
    if (buffer.trim()) onLog(`[BOX-3] ${buffer.trim()}`);
  } finally {
    try {
      await reader.cancel();
      reader.releaseLock();
    } catch {
      // ignore
    }
    try {
      await port.close();
    } catch {
      // ignore
    }
  }
}

export async function provisionOverSerial(params: {
  port: WebSerialPortLike;
  payload: SerialProvisionPayload;
  onLog: (line: string) => void;
  timeoutMs?: number;
}): Promise<SerialProvisionResponse> {
  const { port, payload, onLog, timeoutMs = 12000 } = params;
  const line = encodeSerialProvisionLine(payload);

  await port.open({ baudRate: 115200 });
  if (port.setSignals) {
    try {
      await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    } catch {
      // Some serial bridges do not support setSignals
    }
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const writer = port.writable?.getWriter();
  const reader = port.readable?.getReader();
  if (!writer || !reader) {
    await port.close();
    throw new Error("Serial port streams are unavailable");
  }

  let buffer = "";
  const deadline = Date.now() + timeoutMs;

  try {
    onLog("Sending provisioning payload over USB serial...");
    await writer.write(encoder.encode(line));

    while (Date.now() < deadline) {
      const remaining = Math.max(100, deadline - Date.now());
      const readResult = await Promise.race([
        reader.read(),
        new Promise<{ value: undefined; done: true }>((resolve) =>
          setTimeout(() => resolve({ value: undefined, done: true }), remaining)
        )
      ]);
      if (readResult.done || !readResult.value) break;

      buffer += decoder.decode(readResult.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        if (rawLine.trim()) onLog(`[BOX-3] ${rawLine.trim()}`);
        const parsed = parseSerialProvisionLine(rawLine);
        if (parsed) {
          if (parsed.status === "error") {
            throw new Error(parsed.message ?? "BOX-3 rejected provisioning payload");
          }
          if (parsed.status === "ok" || parsed.status === "wifi_connected" || parsed.status === "bridge_connected") {
            return parsed;
          }
        }
      }
    }

    throw new Error("Timed out waiting for provisioning acknowledgement from BOX-3");
  } finally {
    try {
      writer.releaseLock();
    } catch {
      // ignore
    }
    try {
      await reader.cancel();
      reader.releaseLock();
    } catch {
      // ignore
    }
    try {
      await port.close();
    } catch {
      // ignore
    }
  }
}
