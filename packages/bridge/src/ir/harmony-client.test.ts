import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HarmonyArchiveClient } from "./harmony-client.js";

describe("HarmonyArchiveClient", () => {
  it("fetches manufacturers, models, and device codesets on demand with caching", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-harmony-"));
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/index.json") && !url.includes("/devices/")) {
        return new Response(
          JSON.stringify([
            { c: 1200, n: "Samsung", s: "Samsung" },
            { c: 400, n: "LG", s: "LG" }
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith("/devices/Samsung/index.json")) {
        return new Response(
          JSON.stringify([
            { f: "QE55QN85A.json", id: 501256, m: " QE55QN85A" },
            { f: "1000P.json", id: 217377, m: "1000P" }
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith("/devices/Samsung/QE55QN85A.json")) {
        return new Response(
          JSON.stringify({
            manufacturer: "Samsung",
            model: "QE55QN85A",
            deviceType: 1,
            codeset: "codesets/55/55601b0a7acebbf5.json"
          }),
          { status: 200 }
        );
      }
      if (url.endsWith("/codesets/55/55601b0a7acebbf5.json")) {
        return new Response(
          JSON.stringify({
            commands: [
              {
                name: "PowerToggle",
                protocol: "Samsung",
                pronto: "0000 006D 0002 0000 00AB 00AA 0013 0038"
              },
              {
                name: "NetflixApp",
                protocol: "IP"
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = new HarmonyArchiveClient({ cacheDir: tmpDir, fetchImpl: fetchMock });

    const mfrs = await client.searchManufacturers("sam");
    expect(mfrs).toHaveLength(1);
    expect(mfrs[0]!.slug).toBe("Samsung");

    // Second call uses disk cache
    await client.searchManufacturers("lg");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const models = await client.searchModels("Samsung", "QE55");
    expect(models).toHaveLength(1);
    expect(models[0]!.file).toBe("QE55QN85A.json");

    const profile = await client.getDeviceProfile("Samsung", "QE55QN85A.json");
    expect(profile.manufacturer).toBe("Samsung");
    expect(profile.commands).toHaveLength(2);
    expect(profile.commands[0]!.hasPronto).toBe(true);
    expect(profile.commands[1]!.hasPronto).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
