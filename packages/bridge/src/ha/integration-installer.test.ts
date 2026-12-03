import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HaIntegrationInstaller } from "./integration-installer.js";

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-inst-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("HaIntegrationInstaller", () => {
  it("reports unavailable in standalone mode without explicit config dir", () => {
    const root = mkTmp();
    const bundled = path.join(root, "bundled");
    fs.mkdirSync(bundled, { recursive: true });
    fs.writeFileSync(path.join(bundled, "manifest.json"), JSON.stringify({ version: "0.3.6" }));

    const installer = new HaIntegrationInstaller({
      runtimeMode: "standalone",
      bundledDir: bundled
    });

    const status = installer.getStatus();
    expect(status.status).toBe("unavailable");
    expect(status.canInstall).toBe(false);
    expect(() => installer.install()).toThrow(/Only available|only available|Cannot install/i);
  });

  it("detects not_installed, installs cleanly, and detects outdated versions", () => {
    const root = mkTmp();
    const bundled = path.join(root, "bundled");
    const haConfig = path.join(root, "homeassistant");
    fs.mkdirSync(path.join(bundled, "translations"), { recursive: true });
    fs.mkdirSync(haConfig, { recursive: true });
    fs.writeFileSync(path.join(bundled, "manifest.json"), JSON.stringify({ version: "0.3.6" }));
    fs.writeFileSync(path.join(bundled, "conversation.py"), "# homer conversation agent");
    fs.writeFileSync(path.join(bundled, "translations", "nl.json"), '{"title":"Homer"}');

    const installer = new HaIntegrationInstaller({
      runtimeMode: "ha-addon",
      bundledDir: bundled,
      haConfigDir: haConfig
    });

    // Initially not installed
    expect(installer.getStatus()).toMatchObject({
      status: "not_installed",
      canInstall: true,
      bundledVersion: "0.3.6",
      installedVersion: null
    });

    // Install -> up_to_date + restartRequired
    const installed = installer.install();
    expect(installed.status).toBe("up_to_date");
    expect(installed.restartRequired).toBe(true);
    expect(
      fs.existsSync(path.join(haConfig, "custom_components", "homer", "translations", "nl.json"))
    ).toBe(true);

    // Simulate older version installed
    fs.writeFileSync(
      path.join(haConfig, "custom_components", "homer", "manifest.json"),
      JSON.stringify({ version: "0.3.4" })
    );
    expect(installer.getStatus()).toMatchObject({
      status: "outdated",
      installedVersion: "0.3.4",
      bundledVersion: "0.3.6"
    });
  });
});
