import { useEffect, useState } from "react";
import { CheckCircle2, Download, RefreshCw, Save } from "lucide-react";
import {
  DecisionProviderId,
  HaAssistExecutionMode,
  HaAssistPipelinesResponse,
  HaIntegrationStatus,
  Language,
  PublicHomerConfig,
  SttProviderId,
  TtsProviderId
} from "@homer/shared";
import { homerApi } from "../api/client";

interface ProvidersViewProps {
  config: PublicHomerConfig | null;
  onUpdated: (next: PublicHomerConfig) => void;
}

export function ProvidersView({ config, onUpdated }: ProvidersViewProps) {
  const [language, setLanguage] = useState<Language>("nl");
  const [haUrl, setHaUrl] = useState("");
  const [haToken, setHaToken] = useState("");

  const [haAssistPipelineId, setHaAssistPipelineId] = useState("");
  const [haAssistMode, setHaAssistMode] = useState<HaAssistExecutionMode>("hybrid");
  const [haPipelines, setHaPipelines] = useState<HaAssistPipelinesResponse | null>(null);
  const [integrationStatus, setIntegrationStatus] = useState<HaIntegrationStatus | null>(null);
  const [installingIntegration, setInstallingIntegration] = useState(false);

  const [decisionProvider, setDecisionProvider] = useState<DecisionProviderId>("jev");
  const [timeoutMs, setTimeoutMs] = useState(3000);
  const [minCmdProb, setMinCmdProb] = useState(0.65);
  const [minTargetConf, setMinTargetConf] = useState(0.7);

  const [jevUrl, setJevUrl] = useState("");
  const [jevModel, setJevModel] = useState("");
  const [jevKey, setJevKey] = useState("");

  const [openaiDecUrl, setOpenaiDecUrl] = useState("");
  const [openaiDecModel, setOpenaiDecModel] = useState("");
  const [openaiDecKey, setOpenaiDecKey] = useState("");

  const [msUrl, setMsUrl] = useState("");
  const [msModel, setMsModel] = useState("");
  const [msVersion, setMsVersion] = useState("");
  const [msKey, setMsKey] = useState("");

  const [compatUrl, setCompatUrl] = useState("");
  const [compatModel, setCompatModel] = useState("");
  const [compatKey, setCompatKey] = useState("");

  const [sttProvider, setSttProvider] = useState<SttProviderId>("wyoming");
  const [wyomingSttHost, setWyomingSttHost] = useState("localhost");
  const [wyomingSttPort, setWyomingSttPort] = useState(10300);
  const [deepgramModel, setDeepgramModel] = useState("nova-3");
  const [deepgramKey, setDeepgramKey] = useState("");
  const [groqModel, setGroqModel] = useState("whisper-large-v3-turbo");
  const [groqKey, setGroqKey] = useState("");
  const [openaiWhisperKey, setOpenaiWhisperKey] = useState("");

  const [ttsProvider, setTtsProvider] = useState<TtsProviderId>("wyoming-piper");
  const [piperHost, setPiperHost] = useState("localhost");
  const [piperPort, setPiperPort] = useState(10200);
  const [piperVoice, setPiperVoice] = useState("");
  const [openaiTtsVoice, setOpenaiTtsVoice] = useState("alloy");
  const [openaiTtsKey, setOpenaiTtsKey] = useState("");

  const [mqttEnabled, setMqttEnabled] = useState(false);
  const [mqttUrl, setMqttUrl] = useState("mqtt://127.0.0.1:1883");
  const [mqttUsername, setMqttUsername] = useState("");
  const [mqttPassword, setMqttPassword] = useState("");
  const [mqttPrefix, setMqttPrefix] = useState("homeassistant");

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!config) return;
    setLanguage(config.language);
    setHaUrl(config.homeAssistant.url);
    setHaAssistPipelineId(config.haAssist.pipelineId);
    setHaAssistMode(config.haAssist.executionMode);
    setDecisionProvider(config.decision.activeProvider);
    setTimeoutMs(config.decision.timeoutMs);
    setMinCmdProb(config.decision.minCommandProbability);
    setMinTargetConf(config.decision.minTargetConfidence);

    setJevUrl(config.decision.jev.baseUrl);
    setJevModel(config.decision.jev.model);
    setOpenaiDecUrl(config.decision.openaiDecisions.baseUrl);
    setOpenaiDecModel(config.decision.openaiDecisions.model);
    setMsUrl(config.decision.microsoftDecision.baseUrl);
    setMsModel(config.decision.microsoftDecision.model);
    setMsVersion(config.decision.microsoftDecision.apiVersion);
    setCompatUrl(config.decision.openaiCompatible.baseUrl);
    setCompatModel(config.decision.openaiCompatible.model);

    setSttProvider(config.stt.activeProvider);
    setWyomingSttHost(config.stt.wyoming.host);
    setWyomingSttPort(config.stt.wyoming.port);
    setDeepgramModel(config.stt.deepgram.model);
    setGroqModel(config.stt.groq.model);

    setTtsProvider(config.tts.activeProvider);
    setPiperHost(config.tts.wyomingPiper.host);
    setPiperPort(config.tts.wyomingPiper.port);
    setPiperVoice(config.tts.wyomingPiper.voice);
    setOpenaiTtsVoice(config.tts.openaiTts.voice);
    setMqttEnabled(config.mqtt.enabled);
    setMqttUrl(config.mqtt.url);
    setMqttUsername(config.mqtt.username);
    setMqttPrefix(config.mqtt.discoveryPrefix);
  }, [config]);

  const loadHaAssistMeta = async () => {
    const [pipes, intStatus] = await Promise.all([
      homerApi.getHaAssistPipelines().catch(() => null),
      homerApi.getHaIntegrationStatus().catch(() => null)
    ]);
    if (pipes) setHaPipelines(pipes);
    if (intStatus) setIntegrationStatus(intStatus);
  };

  useEffect(() => {
    if (!config) return;
    if (config.runtimeMode === "ha-addon" || sttProvider === "ha-assist" || ttsProvider === "ha-assist") {
      void loadHaAssistMeta();
    }
  }, [config?.runtimeMode]);

  const handleInstallIntegration = async () => {
    setInstallingIntegration(true);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await homerApi.installHaIntegration();
      setIntegrationStatus(next);
      setSavedNotice(
        next.message ??
          "Homer Conversation Agent installed in Home Assistant. Restart Home Assistant to enable it."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingIntegration(false);
    }
  };

  if (!config) {
    return <div className="card">Loading configuration...</div>;
  }

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(null);
    setError(null);
    try {
      const patch: Record<string, unknown> = {
        language,
        homeAssistant: {
          url: haUrl,
          ...(haToken.trim() ? { token: haToken.trim() } : {})
        },
        haAssist: {
          pipelineId: haAssistPipelineId,
          executionMode: haAssistMode
        },
        mqtt: {
          enabled: mqttEnabled,
          url: mqttUrl.trim(),
          username: mqttUsername.trim(),
          ...(mqttPassword.trim() ? { password: mqttPassword.trim() } : {}),
          discoveryPrefix: mqttPrefix.trim() || "homeassistant"
        },
        decision: {
          activeProvider: decisionProvider,
          timeoutMs: Number(timeoutMs),
          minCommandProbability: Number(minCmdProb),
          minTargetConfidence: Number(minTargetConf),
          jev: {
            baseUrl: jevUrl,
            model: jevModel,
            ...(jevKey.trim() ? { apiKey: jevKey.trim() } : {})
          },
          openaiDecisions: {
            baseUrl: openaiDecUrl,
            model: openaiDecModel,
            ...(openaiDecKey.trim() ? { apiKey: openaiDecKey.trim() } : {})
          },
          microsoftDecision: {
            baseUrl: msUrl,
            model: msModel,
            apiVersion: msVersion,
            ...(msKey.trim() ? { apiKey: msKey.trim() } : {})
          },
          openaiCompatible: {
            baseUrl: compatUrl,
            model: compatModel,
            ...(compatKey.trim() ? { apiKey: compatKey.trim() } : {})
          }
        },
        stt: {
          activeProvider: sttProvider,
          wyoming: { host: wyomingSttHost, port: Number(wyomingSttPort) },
          deepgram: {
            model: deepgramModel,
            ...(deepgramKey.trim() ? { apiKey: deepgramKey.trim() } : {})
          },
          groq: {
            model: groqModel,
            ...(groqKey.trim() ? { apiKey: groqKey.trim() } : {})
          },
          openaiWhisper: {
            ...(openaiWhisperKey.trim() ? { apiKey: openaiWhisperKey.trim() } : {})
          }
        },
        tts: {
          activeProvider: ttsProvider,
          wyomingPiper: {
            host: piperHost,
            port: Number(piperPort),
            voice: piperVoice
          },
          openaiTts: {
            voice: openaiTtsVoice,
            ...(openaiTtsKey.trim() ? { apiKey: openaiTtsKey.trim() } : {})
          }
        }
      };

      const updated = await homerApi.updateConfig(patch);
      onUpdated(updated);
      setHaToken("");
      setJevKey("");
      setOpenaiDecKey("");
      setMsKey("");
      setCompatKey("");
      setDeepgramKey("");
      setGroqKey("");
      setOpenaiWhisperKey("");
      setOpenaiTtsKey("");
      setSavedNotice("Configuration saved and applied live (no BOX-3 reflash needed).");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {savedNotice && (
        <div className="alert ok">
          <CheckCircle2 size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
          {savedNotice}
        </div>
      )}
      {error && <div className="alert err">{error}</div>}

      <div className="card">
        <h2>Decision API Provider</h2>
        <p className="muted">
          Switch live between fast System-One Decision APIs. Leaving an API key blank preserves the
          currently stored key.
        </p>

        <div className="grid-3">
          <div className="field">
            <label htmlFor="decision-provider">Active Decision API</label>
            <select
              id="decision-provider"
              value={decisionProvider}
              onChange={(e) => setDecisionProvider(e.target.value as DecisionProviderId)}
            >
              <option value="jev">Jev (TypeSafe AI)</option>
              <option value="openai-decisions">OpenAI Decisions API (GPT-6 Luna)</option>
              <option value="microsoft-decision-1">Microsoft-Decision-1 (Foundry)</option>
              <option value="openai-compatible">OpenAI-Compatible / Local Ollama</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="assistant-lang">Assistant Language</label>
            <select
              id="assistant-lang"
              value={language}
              onChange={(e) => setLanguage(e.target.value as Language)}
            >
              <option value="nl">Nederlands (nl)</option>
              <option value="en">English (en)</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="decision-timeout">Request Timeout (ms)</label>
            <input
              id="decision-timeout"
              type="number"
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
            />
          </div>
        </div>

        <div className="grid-2">
          <div className="field">
            <label>Min Command Probability (noul: {minCmdProb})</label>
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              value={minCmdProb}
              onChange={(e) => setMinCmdProb(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Min Target Confidence ({minTargetConf})</label>
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              value={minTargetConf}
              onChange={(e) => setMinTargetConf(Number(e.target.value))}
            />
          </div>
        </div>

        {decisionProvider === "jev" && (
          <div className="grid-3">
            <div className="field">
              <label>Jev Endpoint</label>
              <input type="text" value={jevUrl} onChange={(e) => setJevUrl(e.target.value)} />
            </div>
            <div className="field">
              <label>Model</label>
              <input type="text" value={jevModel} onChange={(e) => setJevModel(e.target.value)} />
            </div>
            <div className="field">
              <label>
                API Key{" "}
                {config.decision.jev.apiKey.configured
                  ? `(${config.decision.jev.apiKey.masked})`
                  : "(not set)"}
              </label>
              <input
                type="password"
                value={jevKey}
                onChange={(e) => setJevKey(e.target.value)}
                placeholder="jv_live_..."
              />
            </div>
          </div>
        )}

        {decisionProvider === "openai-decisions" && (
          <div className="grid-3">
            <div className="field">
              <label>OpenAI Decisions Endpoint</label>
              <input
                type="text"
                value={openaiDecUrl}
                onChange={(e) => setOpenaiDecUrl(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Model</label>
              <input
                type="text"
                value={openaiDecModel}
                onChange={(e) => setOpenaiDecModel(e.target.value)}
              />
            </div>
            <div className="field">
              <label>
                API Key{" "}
                {config.decision.openaiDecisions.apiKey.configured
                  ? `(${config.decision.openaiDecisions.apiKey.masked})`
                  : "(not set)"}
              </label>
              <input
                type="password"
                value={openaiDecKey}
                onChange={(e) => setOpenaiDecKey(e.target.value)}
                placeholder="sk-..."
              />
            </div>
          </div>
        )}

        {decisionProvider === "microsoft-decision-1" && (
          <div className="grid-2">
            <div className="field">
              <label>Microsoft Foundry Endpoint URL</label>
              <input
                type="text"
                value={msUrl}
                onChange={(e) => setMsUrl(e.target.value)}
                placeholder="https://<resource>.services.ai.azure.com/models/decisions"
              />
            </div>
            <div className="field">
              <label>
                API Key{" "}
                {config.decision.microsoftDecision.apiKey.configured
                  ? `(${config.decision.microsoftDecision.apiKey.masked})`
                  : "(not set)"}
              </label>
              <input
                type="password"
                value={msKey}
                onChange={(e) => setMsKey(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Model</label>
              <input type="text" value={msModel} onChange={(e) => setMsModel(e.target.value)} />
            </div>
            <div className="field">
              <label>API Version</label>
              <input type="text" value={msVersion} onChange={(e) => setMsVersion(e.target.value)} />
            </div>
          </div>
        )}

        {decisionProvider === "openai-compatible" && (
          <div className="grid-3">
            <div className="field">
              <label>Chat Completions Endpoint</label>
              <input type="text" value={compatUrl} onChange={(e) => setCompatUrl(e.target.value)} />
            </div>
            <div className="field">
              <label>Model</label>
              <input
                type="text"
                value={compatModel}
                onChange={(e) => setCompatModel(e.target.value)}
              />
            </div>
            <div className="field">
              <label>
                API Key (optional){" "}
                {config.decision.openaiCompatible.apiKey.configured
                  ? `(${config.decision.openaiCompatible.apiKey.masked})`
                  : ""}
              </label>
              <input
                type="password"
                value={compatKey}
                onChange={(e) => setCompatKey(e.target.value)}
              />
            </div>
          </div>
        )}
      </div>

      {config.runtimeMode === "ha-addon" ? (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
            <div>
              <h2>Home Assistant Assist (STT &amp; TTS)</h2>
              <p className="muted" style={{ margin: 0 }}>
                In Home Assistant App mode, Speech-to-Text and Text-to-Speech are managed directly
                by your Home Assistant <strong>Voice Assistants</strong> (including Home Assistant
                Cloud voices).
              </p>
            </div>
            <button className="btn" type="button" onClick={() => void loadHaAssistMeta()}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>

          <div className="grid-2" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="ha-assist-pipeline">Home Assistant Voice Assistant</label>
              <select
                id="ha-assist-pipeline"
                value={haAssistPipelineId}
                onChange={(e) => setHaAssistPipelineId(e.target.value)}
              >
                <option value="">
                  Home Assistant preferred assistant
                  {haPipelines?.preferredPipelineId
                    ? (() => {
                        const pref = haPipelines.pipelines.find(
                          (p) => p.id === haPipelines.preferredPipelineId
                        );
                        return pref ? ` (${pref.name})` : "";
                      })()
                    : ""}
                </option>
                {(haPipelines?.pipelines ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.language})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="ha-assist-mode">BOX-3 Execution Mode</label>
              <select
                id="ha-assist-mode"
                value={haAssistMode}
                onChange={(e) => setHaAssistMode(e.target.value as HaAssistExecutionMode)}
              >
                <option value="hybrid">
                  Hybrid — HA Assist STT &amp; TTS + Homer Decision API &amp; IR (Recommended)
                </option>
                <option value="full-assist">
                  Full HA Assist — HA Assist STT, Conversation Agent &amp; TTS
                </option>
              </select>
            </div>
          </div>

          {(() => {
            const activePipeId =
              haAssistPipelineId || haPipelines?.preferredPipelineId || "";
            const activePipe = haPipelines?.pipelines.find((p) => p.id === activePipeId);
            if (!activePipe) return null;
            return (
              <div
                className="row"
                style={{ gap: 8, flexWrap: "wrap", marginTop: 4, marginBottom: 14, fontSize: 12 }}
              >
                <span className="badge mono">
                  STT: {activePipe.sttEngine ?? "none"}
                </span>
                <span className="badge mono">
                  Agent: {activePipe.conversationEngine || "homeassistant"}
                </span>
                <span className="badge mono">
                  TTS: {activePipe.ttsEngine ?? "none"}
                  {activePipe.ttsVoice ? ` · ${activePipe.ttsVoice}` : ""}
                </span>
              </div>
            );
          })()}

          <div
            style={{
              borderTop: "1px solid var(--border, #263044)",
              paddingTop: 12,
              marginTop: 6
            }}
          >
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
              <div>
                <strong>Homer Conversation Agent (HA Integration)</strong>
                <p className="muted" style={{ margin: "2px 0 0 0", fontSize: 13 }}>
                  {integrationStatus?.status === "up_to_date"
                    ? `Installed in Home Assistant (v${integrationStatus.installedVersion}). Select Homer under Settings → Voice Assistants.`
                    : integrationStatus?.status === "outdated"
                      ? `Update available: v${integrationStatus.installedVersion} → v${integrationStatus.bundledVersion}.`
                      : integrationStatus?.status === "not_installed"
                        ? `Not yet installed in /config/custom_components/homer (bundled v${integrationStatus.bundledVersion}).`
                        : integrationStatus?.message ??
                          "Install custom_components/homer via HACS to select Homer as a HA Conversation Agent."}
                </p>
              </div>
              {integrationStatus?.canInstall && (
                <button
                  className={integrationStatus.status === "up_to_date" ? "btn" : "btn primary"}
                  type="button"
                  disabled={installingIntegration}
                  onClick={() => void handleInstallIntegration()}
                >
                  <Download size={14} />
                  {installingIntegration
                    ? "Installing..."
                    : integrationStatus.status === "outdated"
                      ? `Update to v${integrationStatus.bundledVersion}`
                      : integrationStatus.status === "up_to_date"
                        ? "Reinstall"
                        : "Install Homer Conversation Agent in HA"}
                </button>
              )}
            </div>
            {integrationStatus?.restartRequired && (
              <div className="alert ok" style={{ marginTop: 10 }}>
                Restart Home Assistant, then go to{" "}
                <strong>Settings → Devices &amp; Services → Add Integration → Homer</strong>{" "}
                (default URL <code className="mono">http://localhost:3156</code>) and select{" "}
                <strong>Homer</strong> under <strong>Settings → Voice Assistants</strong>.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid-2">
          <div className="card">
            <h2>Speech-to-Text (STT)</h2>
            <div className="field">
              <label htmlFor="stt-provider">Active STT Provider</label>
              <select
                id="stt-provider"
                value={sttProvider}
                onChange={(e) => setSttProvider(e.target.value as SttProviderId)}
              >
                <option value="wyoming">Local Wyoming / Faster-Whisper (NUC)</option>
                <option value="ha-assist">Home Assistant Assist Pipeline</option>
                <option value="deepgram">Deepgram Streaming WebSocket</option>
                <option value="groq">Groq Whisper (fast cloud)</option>
                <option value="openai-whisper">OpenAI Whisper</option>
              </select>
            </div>

            {sttProvider === "wyoming" && (
              <div className="grid-2">
                <div className="field">
                  <label>Wyoming Host</label>
                  <input
                    type="text"
                    value={wyomingSttHost}
                    onChange={(e) => setWyomingSttHost(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Port</label>
                  <input
                    type="number"
                    value={wyomingSttPort}
                    onChange={(e) => setWyomingSttPort(Number(e.target.value))}
                  />
                </div>
              </div>
            )}

            {sttProvider === "deepgram" && (
              <div className="grid-2">
                <div className="field">
                  <label>Model</label>
                  <input
                    type="text"
                    value={deepgramModel}
                    onChange={(e) => setDeepgramModel(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>
                    API Key{" "}
                    {config.stt.deepgram.apiKey.configured
                      ? `(${config.stt.deepgram.apiKey.masked})`
                      : "(not set)"}
                  </label>
                  <input
                    type="password"
                    value={deepgramKey}
                    onChange={(e) => setDeepgramKey(e.target.value)}
                  />
                </div>
              </div>
            )}

            {sttProvider === "groq" && (
              <div className="grid-2">
                <div className="field">
                  <label>Model</label>
                  <input
                    type="text"
                    value={groqModel}
                    onChange={(e) => setGroqModel(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>
                    API Key{" "}
                    {config.stt.groq.apiKey.configured
                      ? `(${config.stt.groq.apiKey.masked})`
                      : "(not set)"}
                  </label>
                  <input
                    type="password"
                    value={groqKey}
                    onChange={(e) => setGroqKey(e.target.value)}
                  />
                </div>
              </div>
            )}

            {sttProvider === "openai-whisper" && (
              <div className="field">
                <label>
                  API Key{" "}
                  {config.stt.openaiWhisper.apiKey.configured
                    ? `(${config.stt.openaiWhisper.apiKey.masked})`
                    : "(not set)"}
                </label>
                <input
                  type="password"
                  value={openaiWhisperKey}
                  onChange={(e) => setOpenaiWhisperKey(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="card">
            <h2>Text-to-Speech (TTS)</h2>
            <div className="field">
              <label htmlFor="tts-provider">Active TTS Provider</label>
              <select
                id="tts-provider"
                value={ttsProvider}
                onChange={(e) => setTtsProvider(e.target.value as TtsProviderId)}
              >
                <option value="wyoming-piper">Local Wyoming / Piper (NUC)</option>
                <option value="ha-assist">Home Assistant Assist Pipeline</option>
                <option value="openai-tts">OpenAI TTS</option>
                <option value="none">None (Chime + Screen only)</option>
              </select>
            </div>

            {ttsProvider === "wyoming-piper" && (
              <div className="grid-3">
                <div className="field">
                  <label>Piper Host</label>
                  <input
                    type="text"
                    value={piperHost}
                    onChange={(e) => setPiperHost(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Port</label>
                  <input
                    type="number"
                    value={piperPort}
                    onChange={(e) => setPiperPort(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label>Voice (optional)</label>
                  <input
                    type="text"
                    value={piperVoice}
                    onChange={(e) => setPiperVoice(e.target.value)}
                    placeholder="nl_NL-mls-medium"
                  />
                </div>
              </div>
            )}

            {ttsProvider === "openai-tts" && (
              <div className="grid-2">
                <div className="field">
                  <label>Voice</label>
                  <input
                    type="text"
                    value={openaiTtsVoice}
                    onChange={(e) => setOpenaiTtsVoice(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>
                    API Key{" "}
                    {config.tts.openaiTts.apiKey.configured
                      ? `(${config.tts.openaiTts.apiKey.masked})`
                      : "(not set)"}
                  </label>
                  <input
                    type="password"
                    value={openaiTtsKey}
                    onChange={(e) => setOpenaiTtsKey(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="card">
        <h2>Home Assistant Connection</h2>
        {config.runtimeMode === "ha-addon" ? (
          <div className="alert ok">
            Running in <strong>Home Assistant Add-on mode</strong>. Connected automatically via the
            Supervisor API.
          </div>
        ) : (
          <div className="grid-2">
            <div className="field">
              <label htmlFor="ha-url">Home Assistant URL</label>
              <input
                id="ha-url"
                type="text"
                value={haUrl}
                onChange={(e) => setHaUrl(e.target.value)}
                placeholder="http://homeassistant.local:8123"
              />
            </div>
            <div className="field">
              <label htmlFor="ha-token">
                Long-Lived Access Token{" "}
                {config.homeAssistant.token.configured
                  ? `(${config.homeAssistant.token.masked})`
                  : "(not set)"}
              </label>
              <input
                id="ha-token"
                type="password"
                value={haToken}
                onChange={(e) => setHaToken(e.target.value)}
                placeholder="eyJhbGciOi..."
              />
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Home Assistant MQTT Auto-Discovery (Optional)</h2>
        <p className="muted">
          Automatically exposes saved IR commands as native HA <code className="mono">button.*</code>{" "}
          entities and Sensor Dock AHT30 temp/humidity + AT581X radar as native HA sensors.
        </p>
        <div className="field">
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={mqttEnabled}
              onChange={(e) => setMqttEnabled(e.target.checked)}
            />
            Enable MQTT Auto-Discovery
          </label>
        </div>
        {mqttEnabled && (
          <div className="grid-2">
            <div className="field">
              <label>Broker URL</label>
              <input
                type="text"
                value={mqttUrl}
                onChange={(e) => setMqttUrl(e.target.value)}
                placeholder="mqtt://10.0.0.133:1883"
              />
            </div>
            <div className="field">
              <label>Discovery Prefix</label>
              <input
                type="text"
                value={mqttPrefix}
                onChange={(e) => setMqttPrefix(e.target.value)}
                placeholder="homeassistant"
              />
            </div>
            <div className="field">
              <label>Username</label>
              <input
                type="text"
                value={mqttUsername}
                onChange={(e) => setMqttUsername(e.target.value)}
              />
            </div>
            <div className="field">
              <label>
                Password{" "}
                {config.mqtt.password.configured
                  ? `(${config.mqtt.password.masked})`
                  : "(not set)"}
              </label>
              <input
                type="password"
                value={mqttPassword}
                onChange={(e) => setMqttPassword(e.target.value)}
                placeholder="Leave blank to keep existing"
              />
            </div>
          </div>
        )}
      </div>

      <div>
        <button className="btn primary" disabled={saving} onClick={handleSave}>
          <Save size={15} />
          {saving ? "Saving..." : "Save Configuration"}
        </button>
      </div>
    </div>
  );
}
