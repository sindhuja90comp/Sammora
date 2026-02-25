// @ts-nocheck
import React, { useEffect, useMemo, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:3001";
const WS_BASE = import.meta.env.VITE_WS_BASE || "ws://localhost:3001";
const TEN_MIN = 600;

const PHASE_LABELS = {
  welcome: "Welcome",
  plant: "Understanding Your Plant",
  watering: "Watering Habits",
  light: "Light & Environment",
  soil: "Soil & Growth",
  summary: "Summary & Action Plan",
};

function formatTime(sec) {
  const s = Math.max(0, sec);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function Header({ secondsRemaining, status, highContrast }) {
  const statusMap = {
    idle: { emoji: "⚪", label: "Idle" },
    listening: { emoji: "🟢", label: "Listening" },
    processing: { emoji: "🟡", label: "Thinking" },
    speaking: { emoji: "🔵", label: "Speaking" },
  };
  const s = statusMap[status] || statusMap.idle;

  return (
    <header style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 34, lineHeight: 1.1 }}>Sammora Plant Guide 🌱</h1>
          <div style={{ marginTop: 6, color: highContrast ? "#d0d0d0" : "#4f6550", fontSize: 14 }}>
            10-minute guided gardening conversation
          </div>
        </div>
        <div
          aria-live="polite"
          style={{
            borderRadius: 16,
            padding: "10px 14px",
            minWidth: 190,
            background: highContrast ? "#111" : "#f4fbf4",
            border: `1px solid ${highContrast ? "#666" : "#d8ebd8"}`,
          }}
        >
          <div style={{ fontSize: 12, opacity: 0.8 }}>Time Remaining</div>
          <div style={{ fontSize: 30, fontWeight: 700 }}>{formatTime(secondsRemaining)}</div>
          <div style={{ fontSize: 13 }}>{s.emoji} {s.label}</div>
        </div>
      </div>
    </header>
  );
}

function ProgressBar({ value }) {
  return (
    <div>
      <div style={{ height: 10, borderRadius: 999, background: "#e8efe8", overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${value}%`, background: "linear-gradient(90deg,#72c37c,#9cde9f)" }} />
      </div>
      <div style={{ marginTop: 6, fontSize: 12, color: "#5d725e" }}>{value}% complete</div>
    </div>
  );
}

function MessageBubble({ msg, isSpeaking }) {
  const isAssistant = msg.role === "assistant";
  return (
    <div style={{ display: "flex", justifyContent: isAssistant ? "flex-start" : "flex-end", marginBottom: 10 }}>
      <div
        style={{
          maxWidth: "82%",
          borderRadius: 18,
          padding: "10px 12px",
          background: isAssistant ? "#eef8ee" : "#eaf2ff",
          border: "1px solid rgba(0,0,0,0.06)",
        }}
      >
        <div style={{ fontSize: 11, color: "#5f735f", marginBottom: 4 }}>
          {isAssistant ? "🌱 Guide" : "🎤 You"} {msg.spoken ? "🔊" : ""}
        </div>
        <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.35 }}>{msg.text}</div>
        {isAssistant && isSpeaking && msg.isLatest && (
          <div style={{ marginTop: 6, fontSize: 12, color: "#4d7f4f" }}>Speaking...</div>
        )}
      </div>
    </div>
  );
}

function ChatWindow({ messages, isSpeaking }) {
  const endRef = useRef(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isSpeaking]);

  return (
    <section style={{ borderRadius: 18, border: "1px solid #e4ece4", background: "#fff", minHeight: 360, maxHeight: 520, overflowY: "auto", padding: 14 }}>
      {messages.length === 0 ? (
        <div style={{ textAlign: "center", color: "#5f735f", padding: "44px 12px" }}>
          <div style={{ fontSize: 56 }}>🪴</div>
          <div style={{ marginTop: 6, fontSize: 16, fontWeight: 600 }}>Ready to help your plants grow</div>
          <div style={{ marginTop: 6, fontSize: 13 }}>Start your 10-minute plant conversation to begin.</div>
        </div>
      ) : (
        messages.map((m, i) => <MessageBubble key={m.id} msg={{ ...m, isLatest: i === messages.length - 1 }} isSpeaking={isSpeaking} />)
      )}
      <div ref={endRef} />
    </section>
  );
}

function Waveform({ active }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, height: 22 }}>
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          style={{
            width: 4,
            height: active ? 8 + ((i % 3) + 1) * 4 : 6,
            borderRadius: 6,
            background: active ? "#57b66a" : "#bfcfbe",
            animation: active ? `pulse 700ms ${i * 120}ms infinite ease-in-out alternate` : "none",
          }}
        />
      ))}
    </div>
  );
}

function MicButton({ isListening, disabled, onClick }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={isListening ? "Stop listening" : "Tap to speak"}
      style={{
        width: 86,
        height: 86,
        borderRadius: "50%",
        border: "none",
        cursor: disabled ? "not-allowed" : "pointer",
        color: "#fff",
        fontSize: 30,
        background: isListening ? "radial-gradient(circle,#7fdd89,#45b45a)" : "radial-gradient(circle,#8fd59a,#60be71)",
        boxShadow: isListening ? "0 0 0 10px rgba(88,186,103,.18)" : "0 8px 20px rgba(74,152,84,.22)",
      }}
    >
      🎤
    </button>
  );
}

function VoiceControls({ isListening, isSpeaking, onMicToggle, onStop, onRepeat, onSlow, onEnd }) {
  return (
    <section style={{ borderRadius: 18, border: "1px solid #e3eee3", background: "#f7fcf7", padding: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <MicButton isListening={isListening} disabled={isSpeaking} onClick={onMicToggle} />
        <div>
          <div style={{ fontWeight: 700 }}>{isListening ? "Listening..." : "Tap to speak"}</div>
          <div style={{ marginTop: 4 }}><Waveform active={isListening} /></div>
          <div style={{ marginTop: 6, fontSize: 12, color: "#617461" }}>Press <kbd>Space</kbd> to talk</div>
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
        {isSpeaking && <button onClick={onStop} aria-label="Stop speaking">Stop</button>}
        <button onClick={onRepeat} aria-label="Repeat last answer">Repeat last answer</button>
        <button onClick={onSlow} aria-label="Speak slower">Slow down</button>
        <button onClick={onEnd} aria-label="End session" style={{ marginLeft: "auto", background: "#fff3f3", borderColor: "#efcfcf" }}>
          End session
        </button>
      </div>
    </section>
  );
}

function GuidancePanel({ phase, progress, tip, memory, advancedOpen, setAdvancedOpen, advanced }) {
  return (
    <aside style={{ borderRadius: 18, border: "1px solid #e4ece4", background: "#fff", padding: 14 }}>
      <div style={{ fontSize: 12, color: "#5d715e" }}>Current Phase</div>
      <div style={{ fontWeight: 700, marginTop: 2, marginBottom: 10 }}>{PHASE_LABELS[phase] || "Plant Session"}</div>
      <ProgressBar value={progress} />

      <div style={{ marginTop: 14, borderRadius: 14, background: "#f2fbf1", border: "1px solid #dcefd9", padding: 10 }}>
        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 4 }}>Gardening Tip of the Day 🌿</div>
        <div style={{ fontSize: 13, lineHeight: 1.35 }}>{tip}</div>
      </div>

      <div style={{ marginTop: 14 }}>
        <div style={{ fontSize: 12, color: "#5d715e", marginBottom: 6 }}>Session Memory Preview</div>
        <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 12, background: "#fafcfa", border: "1px solid #edf1ed", borderRadius: 12, padding: 10, maxHeight: 180, overflow: "auto" }}>
          {memory ? JSON.stringify(memory, null, 2) : "No memory saved yet."}
        </pre>
      </div>

      <div style={{ marginTop: 12 }}>
        <button onClick={() => setAdvancedOpen((v) => !v)} aria-expanded={advancedOpen} style={{ width: "100%", textAlign: "left" }}>
          Advanced {advancedOpen ? "▾" : "▸"}
        </button>
        {advancedOpen && (
          <div style={{ marginTop: 8, fontSize: 12, color: "#566956" }}>
            <div>Status: {advanced.status}</div>
            <div>STT: {advanced.stt}</div>
            <div>TTS: {advanced.tts}</div>
            <div>Model: {advanced.model || "—"}</div>
            <div>Latency: {advanced.latency != null ? `${advanced.latency}ms` : "—"}</div>
          </div>
        )}
      </div>
    </aside>
  );
}

function EmptyState({ onStart }) {
  return (
    <div style={{ border: "1px dashed #cfe4cf", borderRadius: 20, background: "#fbfffb", padding: 28, textAlign: "center" }}>
      <div style={{ fontSize: 64 }}>🌱</div>
      <div style={{ marginTop: 8, fontSize: 18, fontWeight: 700 }}>Welcome to your plant care session</div>
      <div style={{ marginTop: 6, color: "#557055" }}>A calm 10-minute conversation for beginner gardeners.</div>
      <button onClick={onStart} style={{ marginTop: 16, fontSize: 16, padding: "12px 18px", borderRadius: 14 }}>
        Start 10-Minute Plant Conversation 🌱
      </button>
    </div>
  );
}

function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export default function App() {
  const [messages, setMessages] = useState([]);
  const [session, setSession] = useState({ id: null, startedAt: null, noStore: true });
  const [secondsRemaining, setSecondsRemaining] = useState(TEN_MIN);
  const [status, setStatus] = useState("idle");
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [subtitles, setSubtitles] = useState("");
  const [phase, setPhase] = useState("welcome");
  const [progress, setProgress] = useState(0);
  const [sessionMemory, setSessionMemory] = useState(null);
  const [error, setError] = useState(null);
  const [highContrast, setHighContrast] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advanced, setAdvanced] = useState({ status: "idle", stt: "browser", tts: "browser", model: "", latency: null });

  const wsRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const speechRecognitionRef = useRef(null);
  const pendingTranscriptRef = useRef("");

  const canTalk = useMemo(() => !!session.id && secondsRemaining > 0, [session.id, secondsRemaining]);

  const tip = useMemo(() => ({
    welcome: "Indoor vs outdoor care changes watering and light needs.",
    plant: "Even if you don’t know the plant name, leaf color and sunlight help a lot.",
    watering: "Check if the top soil is dry before watering again.",
    light: "A brighter window often helps beginner houseplants.",
    soil: "Good drainage helps prevent root stress.",
    summary: "Make one change at a time and watch the plant for a week.",
  }[phase] || "Start with light and watering basics."), [phase]);

  useEffect(() => {
    if (!session.startedAt) return;
    const t = window.setInterval(() => setSecondsRemaining((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [session.startedAt]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.code === "Space" && !e.repeat) {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
        e.preventDefault();
        if (!isSpeaking) void toggleMic();
      }
      if (e.code === "Escape") {
        stopSpeech();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSpeaking, canTalk, status]);

  useEffect(() => () => {
    try { speechRecognitionRef.current?.abort?.(); } catch {}
    try {
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== "inactive") rec.stop();
    } catch {}
    mediaStreamRef.current?.getTracks?.().forEach((t) => t.stop());
    window.speechSynthesis.cancel();
    wsRef.current?.close();
  }, []);

  function addMessage(role, text, spoken) {
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role, text, spoken }]);
  }

  function applyResponseMeta(data) {
    if (data.phase) setPhase(data.phase);
    if (typeof data.progress === "number") setProgress(data.progress);
    if (data.memoryPreview !== undefined) setSessionMemory(data.memoryPreview ?? null);
    if (data.metrics) {
      setAdvanced((a) => ({
        ...a,
        model: data.metrics.model || a.model,
        latency: typeof data.metrics.latencyMs === "number" ? data.metrics.latencyMs : a.latency,
      }));
    }
    if (data.session?.secondsRemaining != null) setSecondsRemaining(data.session.secondsRemaining);
  }

  function stopSpeech() {
    window.speechSynthesis.cancel();
    setIsSpeaking(false);
    if (!isListening) {
      setStatus("idle");
      setAdvanced((a) => ({ ...a, status: "idle" }));
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "stop_speech" }));
    }
  }

  function speakText(text) {
    if (!text) return;
    window.speechSynthesis.cancel();
    setSubtitles(text);
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.95;
    u.onstart = () => {
      setIsSpeaking(true);
      setStatus("speaking");
      setAdvanced((a) => ({ ...a, status: "speaking" }));
    };
    u.onend = () => {
      setIsSpeaking(false);
      if (!isListening) {
        setStatus("idle");
        setAdvanced((a) => ({ ...a, status: "idle" }));
      }
    };
    u.onerror = () => setError("Could not play voice response. You can still read the message.");
    window.speechSynthesis.speak(u);
  }

  function ensureWs(sessionId) {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return wsRef.current;
    const ws = new WebSocket(`${WS_BASE}/voice-stream?sessionId=${encodeURIComponent(sessionId)}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => setError(null);
    ws.onerror = () => setError("Voice connection problem. Try again.");
    ws.onclose = () => {
      setStatus("idle");
      setIsListening(false);
      setIsSpeaking(false);
      setAdvanced((a) => ({ ...a, status: "idle" }));
    };
    ws.onmessage = (ev) => {
      let data;
      try { data = JSON.parse(String(ev.data)); } catch { return; }
      if (data.type === "session_started") {
        setAdvanced((a) => ({ ...a, stt: data.sttEngine || a.stt, tts: data.ttsEngine || a.tts }));
        return;
      }
      if (data.type === "status") {
        setStatus(data.status);
        setIsListening(data.status === "listening");
        if (data.status !== "speaking") setIsSpeaking(false);
        setAdvanced((a) => ({ ...a, status: data.status }));
        return;
      }
      if (data.type === "partial_transcript") {
        setPartialTranscript(data.text || "");
        return;
      }
      if (data.type === "final_transcript") {
        setPartialTranscript("");
        if (data.text) addMessage("user", data.text, true);
        return;
      }
      if (data.type === "assistant_final") {
        addMessage("assistant", data.text || "", true);
        setSubtitles(data.text || "");
        applyResponseMeta(data);
        return;
      }
      if (data.type === "memory_preview") {
        setSessionMemory(data.memoryPreview || null);
        return;
      }
      if (data.type === "tts_text") {
        speakText(data.text || "");
        return;
      }
      if (data.type === "error") {
        setError(data.message || "Something went wrong.");
        setStatus("idle");
        setAdvanced((a) => ({ ...a, status: "idle" }));
      }
    };
    wsRef.current = ws;
    return ws;
  }

  async function ensureMic() {
    if (mediaStreamRef.current) return mediaStreamRef.current;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaStreamRef.current = stream;
    return stream;
  }

  function startBrowserSTT() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = "en-US";
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => {
      let interim = "";
      let final = "";
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const res = e.results[i];
        const txt = res[0]?.transcript || "";
        if (res.isFinal) final += txt;
        else interim += txt;
      }
      if (interim) setPartialTranscript(interim.trim());
      if (final) pendingTranscriptRef.current = final.trim();
    };
    r.onend = () => { speechRecognitionRef.current = null; };
    speechRecognitionRef.current = r;
    r.start();
  }

  async function toggleMic() {
    if (!canTalk || isSpeaking) return;
    if (isListening) {
      stopListening();
      return;
    }
    const ws = ensureWs(session.id);
    if (ws.readyState !== WebSocket.OPEN) {
      setError("Connecting voice service. Please try again.");
      return;
    }
    setError(null);
    pendingTranscriptRef.current = "";
    const stream = await ensureMic();
    const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    mediaRecorderRef.current = recorder;
    recorder.onstart = () => {
      setStatus("listening");
      setIsListening(true);
      setAdvanced((a) => ({ ...a, status: "listening" }));
      ws.send(JSON.stringify({ type: "start_utterance", noStore: session.noStore }));
      startBrowserSTT();
    };
    recorder.ondataavailable = async (e) => {
      if (!e.data || e.data.size === 0) return;
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(await e.data.arrayBuffer());
    };
    recorder.onstop = () => {
      try { speechRecognitionRef.current?.stop?.(); } catch {}
      setIsListening(false);
      setStatus("processing");
      setAdvanced((a) => ({ ...a, status: "processing" }));
      ws.send(JSON.stringify({
        type: "end_utterance",
        transcript: pendingTranscriptRef.current || undefined,
        confidence: pendingTranscriptRef.current ? 0.9 : 0.2,
      }));
      pendingTranscriptRef.current = "";
    };
    recorder.start(250);
  }

  function stopListening() {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
  }

  async function startSession() {
    try {
      setError(null);
      const res = await fetch(`${API_BASE}/session/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ noStore: session.noStore }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not start session.");
      setMessages([]);
      setSession((s) => ({ ...s, id: data.sessionId, startedAt: data.startedAt }));
      setSecondsRemaining(data.secondsRemaining ?? TEN_MIN);
      applyResponseMeta(data);
      addMessage("assistant", data.assistant, true);
      ensureWs(data.sessionId);
    } catch (e) {
      setError(e.message || "Could not start session.");
    }
  }

  async function sendTextCommand(text) {
    if (!session.id) return;
    try {
      setError(null);
      const res = await fetch(`${API_BASE}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.id, message: text, noStore: session.noStore }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Request failed.");
      if (!text.startsWith("/")) addMessage("user", text, false);
      addMessage("assistant", data.assistant, true);
      applyResponseMeta(data);
      speakText(data.assistant);
    } catch (e) {
      setError(e.message || "Request failed.");
    }
  }

  function endSession() {
    stopListening();
    stopSpeech();
    setSession((s) => ({ ...s, id: null, startedAt: null }));
    setSecondsRemaining(TEN_MIN);
    setStatus("idle");
    setPartialTranscript("");
    setSubtitles("");
  }

  const appBg = highContrast ? "#0f0f0f" : "#f2f7f1";
  const textColor = highContrast ? "#fff" : "#172417";

  return (
    <div style={{ minHeight: "100vh", background: appBg, color: textColor }}>
      <style>{`
        button { border: 1px solid #d8e5d8; background: #fff; border-radius: 12px; padding: 10px 12px; cursor: pointer; }
        button:hover { background: #f7fbf7; }
        button:disabled { opacity: .55; cursor: not-allowed; }
        kbd { background: #f1f1f1; border: 1px solid #ccc; padding: 1px 5px; border-radius: 6px; font-size: 11px; }
        @keyframes pulse { from { transform: scaleY(.8); opacity: .7; } to { transform: scaleY(1.25); opacity: 1; } }
        @media (max-width: 960px) { .layout-grid { grid-template-columns: 1fr !important; } }
      `}</style>

      <div style={{ maxWidth: 1120, margin: "0 auto", padding: 16 }}>
        <Header secondsRemaining={secondsRemaining} status={status} highContrast={highContrast} />

        {!session.id ? (
          <EmptyState onStart={startSession} />
        ) : (
          <div className="layout-grid" style={{ display: "grid", gridTemplateColumns: "1.55fr 0.9fr", gap: 14 }}>
            <div>
              <VoiceControls
                isListening={isListening}
                isSpeaking={isSpeaking}
                onMicToggle={() => void toggleMic()}
                onStop={stopSpeech}
                onRepeat={() => void sendTextCommand("Repeat that")}
                onSlow={() => void sendTextCommand("Speak slower")}
                onEnd={endSession}
              />

              <div aria-live="polite" style={{ marginTop: 12, borderRadius: 14, background: "#f8fbff", border: "1px solid #dfe8f6", padding: 10 }}>
                <div style={{ fontSize: 12, color: "#5c6f7e", marginBottom: 4 }}>Subtitles</div>
                <div style={{ fontSize: 13 }}><strong>You:</strong> {partialTranscript || "—"}</div>
                <div style={{ fontSize: 13, marginTop: 4 }}><strong>Guide:</strong> {subtitles || "—"}</div>
              </div>

              {error && (
                <div role="alert" style={{ marginTop: 10, borderRadius: 12, background: "#fff3f3", border: "1px solid #f0d3d3", padding: 10 }}>
                  {error}
                </div>
              )}

              <div style={{ marginTop: 12 }}>
                <ChatWindow messages={messages} isSpeaking={isSpeaking} />
              </div>

              <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button onClick={() => void sendTextCommand("/forget")} aria-label="Forget session memory">/forget</button>
                <button onClick={() => void sendTextCommand("/no-store")} aria-label="Enable no-store mode">/no-store</button>
                <button onClick={() => void sendTextCommand("/memory")} aria-label="Show session memory">/memory</button>

                <label style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={session.noStore} onChange={(e) => setSession((s) => ({ ...s, noStore: e.target.checked }))} aria-label="No-store mode" />
                  No-store mode
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={highContrast} onChange={(e) => setHighContrast(e.target.checked)} aria-label="High contrast mode" />
                  High contrast
                </label>
              </div>

              <div style={{ marginTop: 8, fontSize: 12, color: highContrast ? "#d8d8d8" : "#607360" }}>
                Microphone access is only used for voice input. Audio is not stored by default.
              </div>
            </div>

            <GuidancePanel
              phase={phase}
              progress={progress}
              tip={tip}
              memory={sessionMemory}
              advancedOpen={advancedOpen}
              setAdvancedOpen={setAdvancedOpen}
              advanced={advanced}
            />
          </div>
        )}
      </div>
    </div>
  );
}

