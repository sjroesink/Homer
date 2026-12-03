import fs from "node:fs";
import path from "node:path";
import { HaIntegrationStatus, RuntimeMode } from "@homer/shared";

export interface HaIntegrationInstallerOptions {
  runtimeMode: RuntimeMode;
  bundledDir?: string;
  haConfigDir?: string;
}

function readManifestVersion(dir: string): string | null {
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

function isWritableDirectory(dir: string): boolean {
  try {
    if (!fs.existsSync(dir)) return false;
    if (!fs.statSync(dir).isDirectory()) return false;
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

function copyDirRecursive(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name.endsWith(".pyc")) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export class HaIntegrationInstaller {
  private readonly runtimeMode: RuntimeMode;
  private readonly bundledDir: string;
  private readonly explicitHaConfigDir?: string;
  private installedThisSession = false;

  constructor(opts: HaIntegrationInstallerOptions) {
    this.runtimeMode = opts.runtimeMode;
    this.bundledDir =
      opts.bundledDir ??
      process.env.HOMER_INTEGRATION_DIR ??
      path.resolve(process.cwd(), "custom_components/homer");
    this.explicitHaConfigDir = opts.haConfigDir ?? process.env.HOMER_HA_CONFIG_DIR;
  }

  private resolveHaConfigDir(): string | null {
    if (this.explicitHaConfigDir?.trim()) {
      return this.explicitHaConfigDir.trim();
    }
    if (this.runtimeMode !== "ha-addon") {
      return null;
    }
    // Modern HA Supervisor maps `homeassistant_config:rw` to /homeassistant; legacy maps to /config.
    for (const candidate of ["/homeassistant", "/config"]) {
      if (isWritableDirectory(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  public getStatus(): HaIntegrationStatus {
    const bundledVersion = readManifestVersion(this.bundledDir);
    const haConfigDir = this.resolveHaConfigDir();

    if (!bundledVersion) {
      return {
        status: "unavailable",
        canInstall: false,
        bundledVersion: null,
        installedVersion: null,
        targetPath: null,
        restartRequired: false,
        message: "Bundled custom_components/homer package not found in container."
      };
    }

    if (!haConfigDir || !isWritableDirectory(haConfigDir)) {
      return {
        status: "unavailable",
        canInstall: false,
        bundledVersion,
        installedVersion: null,
        targetPath: null,
        restartRequired: false,
        message:
          this.runtimeMode === "ha-addon"
            ? "Home Assistant config directory is not mounted read-write. Install via HACS or enable config mapping."
            : "One-click install is only available in Home Assistant App mode. Install custom_components/homer via HACS."
      };
    }

    const targetDir = path.join(haConfigDir, "custom_components", "homer");
    const installedVersion = readManifestVersion(targetDir);

    if (!installedVersion) {
      return {
        status: "not_installed",
        canInstall: true,
        bundledVersion,
        installedVersion: null,
        targetPath: targetDir,
        restartRequired: false
      };
    }

    if (compareVersions(installedVersion, bundledVersion) < 0) {
      return {
        status: "outdated",
        canInstall: true,
        bundledVersion,
        installedVersion,
        targetPath: targetDir,
        restartRequired: this.installedThisSession
      };
    }

    return {
      status: "up_to_date",
      canInstall: true,
      bundledVersion,
      installedVersion,
      targetPath: targetDir,
      restartRequired: this.installedThisSession
    };
  }

  public install(): HaIntegrationStatus {
    const current = this.getStatus();
    if (!current.canInstall || !current.targetPath) {
      throw new Error(current.message ?? "Cannot install Homer integration in this environment");
    }

    copyDirRecursive(this.bundledDir, current.targetPath);
    this.installedThisSession = true;

    return {
      ...this.getStatus(),
      restartRequired: true,
      message:
        "Installed custom_components/homer. Restart Home Assistant, then go to Settings -> Devices & Services -> Add Integration -> Homer."
    };
  }
}
