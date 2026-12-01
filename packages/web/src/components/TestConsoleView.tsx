import { useState } from "react";
import { Play } from "lucide-react";
import { DecisionProviderId, PipelineTrace } from "@homer/shared";
import { homerApi } from "../api/client";

interface TestConsoleViewProps {
  traces: PipelineTrace[];
  onNewTrace: (trace: PipelineTrace) => void;
}

const SAMPLE_COMMANDS = [
  "Zet de woonkamer lamp aan",
  "Dim de staande lamp een beetje",
  "Staat de achterdeur open?",
  "Doe alles in de woonkamer uit"
];

export function TestConsoleView({ traces, onNewTrace }: TestConsoleViewProps) {
  const [transcript, setTranscript] = useState("Zet de woonkamer lamp aan");
  const [dryRun, setDryRun] = useState(true);
  const [providerOverride, setProviderOverride] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runTest = async (cmd?: string) => {
    const text = (cmd ?? transcript).trim();
    if (!text) return;
    setRunning(true);
    setError(null);
    try {
      const trace = await homerApi.testCommand({
        transcript: text,
        dryRun,
        ...(providerOverride
          ? { providerOverride: providerOverride as DecisionProviderId }
          : {})
      });
      onNewTrace(trace);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card">
        <h2>Interactive Command Test Console</h2>
        <p className="muted">
          Benchmark Decision API providers side-by-side and inspect exact per-stage latency without
          speaking to hardware.
        </p>

        {error && (
          <div className="alert err" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <div className="grid-3">
          <div className="field" style={{ gridColumn: "span 2" }}>
            <label htmlFor="test-transcript">Spoken Command Transcript</label>
            <input
              id="test-transcript"
              type="text"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runTest();
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="provider-override">Decision API Override</label>
            <select
              id="provider-override"
              value={providerOverride}
              onChange={(e) => setProviderOverride(e.target.value)}
            >
              <option value="">Use active default</option>
              <option value="jev">Jev (TypeSafe AI)</option>
              <option value="openai-decisions">OpenAI Decisions API</option>
              <option value="microsoft-decision-1">Microsoft-Decision-1</option>
              <option value="openai-compatible">OpenAI-Compatible / Ollama</option>
            </select>
          </div>
        </div>

        <div className="row" style={{ marginBottom: 12 }}>
          <button className="btn primary" disabled={running} onClick={() => void runTest()}>
            <Play size={14} /> {running ? "Evaluating..." : dryRun ? "Run Dry-Run" : "Execute Live"}
          </button>
          <label className="row" style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
            />
            Dry-run (do not call Home Assistant services)
          </label>
        </div>

        <div className="row">
          {SAMPLE_COMMANDS.map((sample) => (
            <button
              key={sample}
              className="btn"
              style={{ fontSize: "0.78rem", padding: "5px 10px" }}
              onClick={() => {
                setTranscript(sample);
                void runTest(sample);
              }}
            >
              {sample}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Recent Voice & Test Latency Traces</h3>
        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Provider</th>
              <th>Decision</th>
              <th>Reply</th>
              <th>STT / Dec / HA / TTS</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {traces.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No traces recorded yet. Run a test command above or speak to your BOX-3.
                </td>
              </tr>
            ) : (
              traces.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div>{t.transcript}</div>
                    <span className="muted mono">
                      {t.source}
                      {t.dryRun ? " · dry-run" : ""}
                    </span>
                  </td>
                  <td className="mono">{t.decisionProvider}</td>
                  <td>
                    <span
                      className={`badge ${
                        t.decisionStatus === "ok"
                          ? "ok"
                          : t.decisionStatus === "error"
                            ? "err"
                            : "warn"
                      }`}
                    >
                      {t.intentType} · {t.action}
                    </span>
                    <div className="muted mono">
                      {t.targetId ?? "none"} ({Math.round(t.confidence * 100)}%)
                    </div>
                  </td>
                  <td>
                    <div>{t.responseText}</div>
                    {t.errorMessage && (
                      <div className="mono" style={{ color: "#fca5a5", fontSize: "0.75rem" }}>
                        {t.errorMessage}
                      </div>
                    )}
                  </td>
                  <td className="mono">
                    {t.latency.sttMs} / {t.latency.decisionMs} / {t.latency.haMs} /{" "}
                    {t.latency.ttsMs} ms
                  </td>
                  <td>
                    <strong className="mono">{t.latency.actionTotalMs} ms</strong>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
