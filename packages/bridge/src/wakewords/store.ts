import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WakeWordModel, WakeWordUploadRequest } from "@homer/shared";

export interface LoadedWakeWordModel {
  meta: WakeWordModel;
  tflite: Buffer;
}

export interface WakeWordStoreOptions {
  builtinDir: string;
  customDir: string;
}

interface RawMicroManifest {
  wake_word?: string;
  name?: string;
  model?: string;
  micro?: {
    probability_cutoff?: number;
    sliding_window_size?: number;
    tensor_arena_size?: number;
    feature_step_size?: number;
  };
  probability_cutoff?: number;
  sliding_window_size?: number;
  tensor_arena_size?: number;
  feature_step_size?: number;
}

function slugifyId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/\.tflite$/i, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return slug || `wakeword_${Date.now()}`;
}

function parseManifest(raw: string | undefined): RawMicroManifest {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as RawMicroManifest) : {};
  } catch {
    return {};
  }
}

export class WakeWordStore {
  private readonly builtinDir: string;
  private readonly customDir: string;

  constructor(opts: WakeWordStoreOptions) {
    this.builtinDir = opts.builtinDir;
    this.customDir = opts.customDir;
  }

  public listModels(): WakeWordModel[] {
    const map = new Map<string, WakeWordModel>();
    for (const m of this.scanDirectory(this.builtinDir, true)) {
      map.set(m.id, m);
    }
    for (const m of this.scanDirectory(this.customDir, false)) {
      map.set(m.id, m);
    }
    return [...map.values()].sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  public getModel(id: string): LoadedWakeWordModel | null {
    const safeId = path.basename(id);
    if (!safeId || safeId !== id) return null;

    const customHit = this.loadFromDir(this.customDir, safeId, false);
    if (customHit) return customHit;

    return this.loadFromDir(this.builtinDir, safeId, true);
  }

  public uploadModel(req: WakeWordUploadRequest): WakeWordModel {
    const tfliteBuf = Buffer.from(req.tfliteBase64, "base64");
    if (tfliteBuf.length < 1024 || tfliteBuf.length > 512 * 1024) {
      throw new Error("TFLite wake word model must be between 1 KB and 512 KB");
    }
    // TFLite FlatBuffer magic bytes "TFL3" at offset 4..7
    const magic = tfliteBuf.subarray(4, 8).toString("ascii");
    if (magic !== "TFL3") {
      throw new Error("Uploaded file is not a valid TFLite FlatBuffer (.tflite) model");
    }

    const manifest = parseManifest(req.manifestJson);
    const displayName =
      req.name?.trim() ||
      manifest.wake_word?.trim() ||
      manifest.name?.trim() ||
      req.filename?.replace(/\.tflite$/i, "").replace(/[_-]+/g, " ").trim() ||
      "Custom Wake Word";

    const id = slugifyId(req.name || manifest.wake_word || req.filename || displayName);
    if (id === "hey_jarvis") {
      throw new Error("Cannot overwrite built-in 'hey_jarvis' model; choose another name");
    }

    const probabilityCutoff =
      req.probabilityCutoff ??
      manifest.micro?.probability_cutoff ??
      manifest.probability_cutoff ??
      0.85;

    const slidingWindowSize =
      req.slidingWindowSize ??
      manifest.micro?.sliding_window_size ??
      manifest.sliding_window_size ??
      5;

    const tensorArenaSize =
      req.tensorArenaSize ??
      manifest.micro?.tensor_arena_size ??
      manifest.tensor_arena_size ??
      32768;

    const featureStepSize =
      manifest.micro?.feature_step_size ?? manifest.feature_step_size ?? 10;

    fs.mkdirSync(this.customDir, { recursive: true });
    const tflitePath = path.join(this.customDir, `${id}.tflite`);
    const jsonPath = path.join(this.customDir, `${id}.json`);

    fs.writeFileSync(tflitePath, tfliteBuf);
    fs.writeFileSync(
      jsonPath,
      JSON.stringify(
        {
          type: "micro",
          wake_word: displayName,
          model: `${id}.tflite`,
          version: 2,
          micro: {
            probability_cutoff: probabilityCutoff,
            feature_step_size: featureStepSize,
            sliding_window_size: slidingWindowSize,
            tensor_arena_size: tensorArenaSize
          },
          uploaded_at: new Date().toISOString()
        },
        null,
        2
      ),
      "utf8"
    );

    const loaded = this.loadFromDir(this.customDir, id, false);
    if (!loaded) {
      throw new Error("Failed to read back uploaded wake word model");
    }
    return loaded.meta;
  }

  public deleteModel(id: string): boolean {
    const safeId = path.basename(id);
    if (!safeId || safeId !== id) return false;
    const tflitePath = path.join(this.customDir, `${safeId}.tflite`);
    const jsonPath = path.join(this.customDir, `${safeId}.json`);
    if (!fs.existsSync(tflitePath)) return false;
    fs.rmSync(tflitePath, { force: true });
    fs.rmSync(jsonPath, { force: true });
    return true;
  }

  private scanDirectory(dir: string, builtin: boolean): WakeWordModel[] {
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir);
    const out: WakeWordModel[] = [];
    for (const file of entries) {
      if (!file.endsWith(".tflite")) continue;
      const id = file.slice(0, -".tflite".length);
      const loaded = this.loadFromDir(dir, id, builtin);
      if (loaded) out.push(loaded.meta);
    }
    return out;
  }

  private loadFromDir(dir: string, id: string, builtin: boolean): LoadedWakeWordModel | null {
    const tflitePath = path.join(dir, `${id}.tflite`);
    if (!fs.existsSync(tflitePath)) return null;

    const tflite = fs.readFileSync(tflitePath);
    const stat = fs.statSync(tflitePath);
    const jsonPath = path.join(dir, `${id}.json`);
    const manifest = fs.existsSync(jsonPath)
      ? parseManifest(fs.readFileSync(jsonPath, "utf8"))
      : {};

    const sha256 = crypto.createHash("sha256").update(tflite).digest("hex");

    const meta: WakeWordModel = {
      id,
      name:
        manifest.wake_word?.trim() ||
        manifest.name?.trim() ||
        id.replace(/[_-]+/g, " "),
      builtin,
      probabilityCutoff:
        manifest.micro?.probability_cutoff ?? manifest.probability_cutoff ?? 0.9,
      slidingWindowSize:
        manifest.micro?.sliding_window_size ?? manifest.sliding_window_size ?? 5,
      tensorArenaSize:
        manifest.micro?.tensor_arena_size ?? manifest.tensor_arena_size ?? 32768,
      featureStepSize:
        manifest.micro?.feature_step_size ?? manifest.feature_step_size ?? 10,
      sizeBytes: tflite.length,
      sha256,
      createdAt: stat.mtime.toISOString()
    };

    return { meta, tflite };
  }
}
