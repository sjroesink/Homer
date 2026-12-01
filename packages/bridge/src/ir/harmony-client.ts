import fs from "node:fs";
import path from "node:path";
import { HarmonyDeviceProfile } from "@homer/shared";

const DEFAULT_BASE_URL =
  "https://raw.githubusercontent.com/pickysysadmin/logitech-harmony-ir-archive/main";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface HarmonyManufacturerEntry {
  name: string;
  slug: string;
  count: number;
}

export interface HarmonyModelEntry {
  model: string;
  file: string;
  id?: number;
}

interface RawManufacturerIndexItem {
  c?: number;
  n?: string;
  s?: string;
}

interface RawModelIndexItem {
  f?: string;
  id?: number;
  m?: string;
}

interface RawDeviceJson {
  codeset?: string;
  deviceType?: number;
  manufacturer?: string;
  model?: string;
}

interface RawCodesetJson {
  commands?: Array<{
    name?: string;
    pronto?: string;
    protocol?: string;
  }>;
}

export interface HarmonyArchiveClientOptions {
  cacheDir: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class HarmonyArchiveClient {
  private readonly cacheDir: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HarmonyArchiveClientOptions) {
    this.cacheDir = opts.cacheDir;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  public async searchManufacturers(query: string, limit = 30): Promise<HarmonyManufacturerEntry[]> {
    const all = await this.getManufacturersIndex();
    const q = query.trim().toLowerCase();
    const filtered = q
      ? all.filter((m) => m.name.toLowerCase().includes(q) || m.slug.toLowerCase().includes(q))
      : all;

    filtered.sort((a, b) => {
      if (q) {
        const aExact = a.name.toLowerCase() === q ? 0 : a.name.toLowerCase().startsWith(q) ? 1 : 2;
        const bExact = b.name.toLowerCase() === q ? 0 : b.name.toLowerCase().startsWith(q) ? 1 : 2;
        if (aExact !== bExact) return aExact - bExact;
      }
      return b.count - a.count;
    });

    return filtered.slice(0, limit);
  }

  public async searchModels(
    manufacturerSlug: string,
    query: string,
    limit = 40
  ): Promise<HarmonyModelEntry[]> {
    const safeSlug = this.sanitizePathSegment(manufacturerSlug);
    const models = await this.getModelsIndex(safeSlug);
    const q = query.trim().toLowerCase();
    const filtered = q
      ? models.filter((m) => m.model.toLowerCase().includes(q) || m.file.toLowerCase().includes(q))
      : models;

    filtered.sort((a, b) => {
      if (q) {
        const aStart = a.model.toLowerCase().startsWith(q) ? 0 : 1;
        const bStart = b.model.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStart !== bStart) return aStart - bStart;
      }
      return a.model.localeCompare(b.model);
    });

    return filtered.slice(0, limit);
  }

  public async getDeviceProfile(
    manufacturerSlug: string,
    modelFile: string
  ): Promise<HarmonyDeviceProfile> {
    const safeSlug = this.sanitizePathSegment(manufacturerSlug);
    const safeFile = this.sanitizePathSegment(modelFile);

    const deviceUrl = `${this.baseUrl}/devices/${encodeURIComponent(safeSlug)}/${encodeURIComponent(safeFile)}`;
    const deviceRaw = (await this.fetchJson(deviceUrl)) as RawDeviceJson;

    const commands: HarmonyDeviceProfile["commands"] = [];
    if (deviceRaw.codeset && /^codesets\/[0-9a-fA-F]{2}\/[0-9a-fA-F]+\.json$/.test(deviceRaw.codeset)) {
      const codesetUrl = `${this.baseUrl}/${deviceRaw.codeset}`;
      const codesetRaw = (await this.fetchJson(codesetUrl)) as RawCodesetJson;
      const seen = new Set<string>();
      for (const cmd of codesetRaw.commands ?? []) {
        const name = cmd.name?.trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const pronto = cmd.pronto?.trim();
        commands.push({
          name,
          protocol: cmd.protocol?.trim() || undefined,
          pronto: pronto && pronto.startsWith("0000 ") ? pronto : undefined,
          hasPronto: Boolean(pronto && pronto.startsWith("0000 "))
        });
      }
    }

    return {
      manufacturer: deviceRaw.manufacturer?.trim() || safeSlug,
      model: deviceRaw.model?.trim() || safeFile.replace(/\.json$/i, ""),
      deviceType: typeof deviceRaw.deviceType === "number" ? deviceRaw.deviceType : undefined,
      commands
    };
  }

  private async getManufacturersIndex(): Promise<HarmonyManufacturerEntry[]> {
    const cacheFile = path.join(this.cacheDir, "index.json");
    const raw = (await this.fetchJsonWithCache(
      `${this.baseUrl}/index.json`,
      cacheFile
    )) as RawManufacturerIndexItem[];

    return raw
      .filter((item): item is Required<Pick<RawManufacturerIndexItem, "n" | "s">> & RawManufacturerIndexItem =>
        Boolean(item?.n && item?.s)
      )
      .map((item) => ({
        name: item.n.trim(),
        slug: item.s.trim(),
        count: typeof item.c === "number" ? item.c : 0
      }));
  }

  private async getModelsIndex(safeSlug: string): Promise<HarmonyModelEntry[]> {
    const cacheFile = path.join(this.cacheDir, `models_${safeSlug}.json`);
    const raw = (await this.fetchJsonWithCache(
      `${this.baseUrl}/devices/${encodeURIComponent(safeSlug)}/index.json`,
      cacheFile
    )) as RawModelIndexItem[];

    return raw
      .filter((item): item is Required<Pick<RawModelIndexItem, "f" | "m">> & RawModelIndexItem =>
        Boolean(item?.f && item?.m)
      )
      .map((item) => ({
        model: item.m.trim(),
        file: item.f.trim(),
        id: typeof item.id === "number" ? item.id : undefined
      }));
  }

  private async fetchJsonWithCache(url: string, cacheFile: string): Promise<unknown> {
    if (fs.existsSync(cacheFile)) {
      try {
        const stat = fs.statSync(cacheFile);
        if (Date.now() - stat.mtimeMs < CACHE_TTL_MS) {
          return JSON.parse(fs.readFileSync(cacheFile, "utf8"));
        }
      } catch {
        // fall through to network fetch
      }
    }

    try {
      const data = await this.fetchJson(url);
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(data), "utf8");
      return data;
    } catch (err) {
      // Stale cache fallback if offline
      if (fs.existsSync(cacheFile)) {
        return JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      }
      throw err;
    }
  }

  private async fetchJson(url: string): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "Homer-IR-Bridge/1.0" }
    });
    if (!res.ok) {
      throw new Error(`Harmony Archive HTTP ${res.status} for ${url}`);
    }
    return res.json();
  }

  private sanitizePathSegment(seg: string): string {
    const trimmed = seg.trim();
    if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
      throw new Error(`Invalid Harmony archive segment '${seg}'`);
    }
    return trimmed;
  }
}
