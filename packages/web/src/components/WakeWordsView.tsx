import { useEffect, useState } from "react";
import { CheckCircle2, Mic, Trash2, Upload } from "lucide-react";
import { WakeWordListResponse } from "@homer/shared";
import { homerApi } from "../api/client";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function WakeWordsView() {
  const [data, setData] = useState<WakeWordListResponse | null>(null);
  const [cutoffOverride, setCutoffOverride] = useState<string>("");
  const [windowOverride, setWindowOverride] = useState<string>("");

  const [uploadName, setUploadName] = useState("");
  const [tfliteFile, setTfliteFile] = useState<File | null>(null);
  const [manifestText, setManifestText] = useState("");
  const [uploadCutoff, setUploadCutoff] = useState<string>("");
  const [uploadWindow, setUploadWindow] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = async () => {
    const res = await homerApi.getWakeWords();
    setData(res);
    setCutoffOverride(
      res.probabilityCutoffOverride !== null ? String(res.probabilityCutoffOverride) : ""
    );
    setWindowOverride(
      res.slidingWindowOverride !== null ? String(res.slidingWindowOverride) : ""
    );
  };

  useEffect(() => {
    void load().catch(() => undefined);
  }, []);

  const handleActivate = async (modelId: string, resetOverrides = true) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await homerApi.activateWakeWord({
        modelId,
        probabilityCutoffOverride: resetOverrides
          ? null
          : cutoffOverride.trim()
            ? Number(cutoffOverride)
            : null,
        slidingWindowOverride: resetOverrides
          ? null
          : windowOverride.trim()
            ? Number(windowOverride)
            : null
      });
      setData(res);
      setCutoffOverride(
        res.probabilityCutoffOverride !== null ? String(res.probabilityCutoffOverride) : ""
      );
      setWindowOverride(
        res.slidingWindowOverride !== null ? String(res.slidingWindowOverride) : ""
      );
      setNotice({
        kind: "ok",
        text: `Active wake word set to "${modelId}" and pushed live to connected BOX-3 satellites!`
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusy(false);
    }
  };

  const handleManifestFile = async (file: File | null) => {
    if (!file) {
      setManifestText("");
      return;
    }
    const txt = await file.text();
    setManifestText(txt);
    try {
      const parsed = JSON.parse(txt) as {
        wake_word?: string;
        micro?: { probability_cutoff?: number; sliding_window_size?: number };
      };
      if (parsed.wake_word && !uploadName) setUploadName(parsed.wake_word);
      if (parsed.micro?.probability_cutoff) setUploadCutoff(String(parsed.micro.probability_cutoff));
      if (parsed.micro?.sliding_window_size) setUploadWindow(String(parsed.micro.sliding_window_size));
    } catch {
      // ignore invalid JSON preview
    }
  };

  const handleUpload = async () => {
    if (!tfliteFile) return;
    setBusy(true);
    setNotice(null);
    try {
      const base64 = arrayBufferToBase64(await tfliteFile.arrayBuffer());
      const model = await homerApi.uploadWakeWord({
        name: uploadName.trim() || undefined,
        filename: tfliteFile.name,
        tfliteBase64: base64,
        manifestJson: manifestText.trim() || undefined,
        ...(uploadCutoff.trim() ? { probabilityCutoff: Number(uploadCutoff) } : {}),
        ...(uploadWindow.trim() ? { slidingWindowSize: Number(uploadWindow) } : {}),
        activate: true
      });
      setUploadName("");
      setTfliteFile(null);
      setManifestText("");
      setUploadCutoff("");
      setUploadWindow("");
      await load();
      setNotice({
        kind: "ok",
        text: `Uploaded "${model.name}" (${Math.round(model.sizeBytes / 1024)} KB) and pushed live to BOX-3!`
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await homerApi.deleteWakeWord(id);
      await load();
      setNotice({ kind: "ok", text: `Deleted custom wake word "${id}".` });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusy(false);
    }
  };

  const activeModel = data?.models.find((m) => m.id === data.activeModelId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {notice && (
        <div className={`alert ${notice.kind}`}>
          <CheckCircle2 size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
          {notice.text}
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <h2>
            <Mic size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Available microWakeWord Models
          </h2>
          <p className="muted">
            Switch wake words live over Wi-Fi without reflashing USB. Models (~55 KB) stream
            straight to your ESP32-S3-BOX-3.
          </p>

          <table>
            <thead>
              <tr>
                <th>Wake Word</th>
                <th>Cutoff</th>
                <th>Size</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {(data?.models ?? []).map((m) => {
                const isActive = m.id === data?.activeModelId;
                return (
                  <tr key={m.id}>
                    <td>
                      <strong>{m.name}</strong>{" "}
                      {m.builtin && <span className="badge">built-in</span>}
                      <div className="muted mono">{m.id}</div>
                    </td>
                    <td className="mono">
                      {m.probabilityCutoff} / win {m.slidingWindowSize}
                    </td>
                    <td className="mono">{Math.round(m.sizeBytes / 1024)} KB</td>
                    <td>
                      <div className="row">
                        {isActive ? (
                          <span className="badge ok">Active</span>
                        ) : (
                          <button
                            className="btn primary"
                            style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                            disabled={busy}
                            onClick={() => void handleActivate(m.id, true)}
                          >
                            Activate
                          </button>
                        )}
                        {!m.builtin && (
                          <button
                            className="btn"
                            style={{ padding: "5px 8px" }}
                            disabled={busy}
                            title="Delete model"
                            onClick={() => void handleDelete(m.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {activeModel && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
              <h3>Live Sensitivity Tuning ({activeModel.name})</h3>
              <div className="grid-2">
                <div className="field">
                  <label>
                    Probability Cutoff Override (default {activeModel.probabilityCutoff})
                  </label>
                  <input
                    type="number"
                    step="0.02"
                    min="0.1"
                    max="0.999"
                    placeholder={String(activeModel.probabilityCutoff)}
                    value={cutoffOverride}
                    onChange={(e) => setCutoffOverride(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>
                    Sliding Window Override (default {activeModel.slidingWindowSize})
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="20"
                    placeholder={String(activeModel.slidingWindowSize)}
                    value={windowOverride}
                    onChange={(e) => setWindowOverride(e.target.value)}
                  />
                </div>
              </div>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void handleActivate(activeModel.id, false)}
              >
                Push Tuned Sensitivity to BOX-3
              </button>
            </div>
          )}
        </div>

        <div className="card">
          <h2>
            <Upload size={16} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Upload Custom microWakeWord (.tflite)
          </h2>
          <p className="muted">
            Upload a model trained via Google Colab or the local RTX 5090 trainer (
            <code className="mono">.\trainer\train.ps1</code>).
          </p>

          <div className="field">
            <label htmlFor="ww-tflite">TFLite Model File (.tflite) *</label>
            <input
              id="ww-tflite"
              type="file"
              accept=".tflite"
              onChange={(e) => setTfliteFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div className="field">
            <label htmlFor="ww-json">Manifest JSON (.json, optional)</label>
            <input
              id="ww-json"
              type="file"
              accept=".json"
              onChange={(e) => void handleManifestFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div className="field">
            <label htmlFor="ww-name">Display Name (e.g. Hey Huis)</label>
            <input
              id="ww-name"
              type="text"
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder="Hey Huis"
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Probability Cutoff (default 0.85)</label>
              <input
                type="number"
                step="0.02"
                min="0.1"
                max="0.999"
                value={uploadCutoff}
                onChange={(e) => setUploadCutoff(e.target.value)}
                placeholder="0.85"
              />
            </div>
            <div className="field">
              <label>Sliding Window (default 5)</label>
              <input
                type="number"
                min="1"
                max="20"
                value={uploadWindow}
                onChange={(e) => setUploadWindow(e.target.value)}
                placeholder="5"
              />
            </div>
          </div>

          <button
            className="btn primary"
            disabled={!tfliteFile || busy}
            onClick={() => void handleUpload()}
          >
            <Upload size={15} /> {busy ? "Uploading..." : "Upload & Activate on BOX-3"}
          </button>
        </div>
      </div>
    </div>
  );
}
