const Fastify = require("fastify");
const cors = require("@fastify/cors");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || "127.0.0.1";
const MODEL_RUNTIME = process.env.MODEL_RUNTIME || "ollama";
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.1:8b";
const SESSION_TTL_SECONDS = Number(process.env.SESSION_TTL_SECONDS || 3600);
const DEFAULT_NO_STORE = String(process.env.DEFAULT_NO_STORE || "true") === "true";
const SHORT_TERM_TURNS = Number(process.env.SHORT_TERM_TURNS || 8);
const MODEL_TIMEOUT_MS = Number(process.env.MODEL_TIMEOUT_MS || 20000);
const STT_ENGINE = process.env.STT_ENGINE || "mock";
const TTS_ENGINE = process.env.TTS_ENGINE || "browser";

const app = Fastify({ logger: true });
app.register(cors, { origin: true });

const sessions = new Map();
const persistentPrefs = new Map();
const voiceClients = new Map();

const SCRIPT_MESSAGES = {
  greeting:
    "Hi 🌱 I’m your plant guide for the next 10 minutes. Let’s help your plants grow better. First, are you growing plants indoors or outdoors?",
  vagueGoal:
    "Totally fine. We can pick one small win. Is it more about work, personal tasks, or learning something?",
  context:
    "Thanks. I’ll keep it focused. Optional: what name should I use, and do you prefer short answers or a bit more detail? What does a good outcome look like by the end of these 10 minutes?",
  clarifyIntro:
    "Great. I’ll ask up to 3 quick questions so I can help well.",
  helpCheck:
    "Quick check: does this feel realistic for your time and energy today?",
  wrapupConsent:
    "Before we end: would you like me to remember your preferences (like preferred name or response style) for future chats? This is optional. You can also use /memory, /forget, or /no-store.",
};

function nowIso() {
  return new Date().toISOString();
}

function hashId(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
}

function newSession({ noStore, language }) {
  const id = crypto.randomUUID();
  const startedAt = nowIso();
  return {
    id,
    startedAt,
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
    noStore: noStore ?? DEFAULT_NO_STORE,
    phase: "greeting",
    messages: [],
    shortTerm: [],
    memory: {
      preferences: {},
      priorTopics: [],
      consent: false,
      noStore: noStore ?? DEFAULT_NO_STORE,
    },
    orchestration: {
      clarifyingQuestionsAsked: 0,
      goalSummary: "",
      detectedLanguage: language || "en",
      successCheckAsked: false,
      memoryConsentPrompted: false,
      phaseTransitions: ["greeting"],
    },
    metrics: {
      lastLatencyMs: null,
      model: OLLAMA_MODEL,
    },
    voice: {
      audioChunks: [],
      latestTranscript: "",
      lastAssistant: "",
      speakingRate: "normal",
      slowSpeechMode: false,
      stopSpeechRequested: false,
      interrupted: false,
    },
    gardening: {
      location: null,
      plantType: null,
      sunlight: null,
      wateringFreq: null,
      soilDryBeforeWater: null,
      lightHours: null,
      nearWindow: null,
      soilChangedRecently: null,
      leafCondition: null,
      planSummary: "",
    },
  };
}

function getSession(sessionId) {
  const s = sessions.get(sessionId);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    sessions.delete(sessionId);
    return null;
  }
  s.expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  return s;
}

function addTurn(session, role, content) {
  const msg = { role, content, ts: Date.now() };
  session.messages.push(msg);
  session.shortTerm.push(msg);
  if (session.shortTerm.length > SHORT_TERM_TURNS * 2) {
    session.shortTerm = session.shortTerm.slice(-SHORT_TERM_TURNS * 2);
  }
}

function safeMemoryPreview(session) {
  return {
    noStore: session.noStore,
    consent: session.memory.consent,
    preferences: session.memory.preferences,
    priorTopics: session.memory.priorTopics.slice(0, 5),
    phase: session.phase,
    gardeningPhase: getGardeningPhase(session),
    gardeningProgress: getGardeningProgress(session),
    goalSummary: session.orchestration.goalSummary || "",
    languagePreference: session.orchestration.detectedLanguage || "en",
    plantSummary: session.gardening?.planSummary || "",
  };
}

function getGardeningPhase(session) {
  const elapsedSec = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
  if (elapsedSec < 60) return "welcome";
  if (elapsedSec < 180) return "plant";
  if (elapsedSec < 300) return "watering";
  if (elapsedSec < 420) return "light";
  if (elapsedSec < 540) return "soil";
  return "summary";
}

function getGardeningProgress(session) {
  const elapsedSec = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
  return Math.max(0, Math.min(100, Math.round((elapsedSec / 600) * 100)));
}

function withUiState(session, payload) {
  return {
    ...payload,
    phase: getGardeningPhase(session),
    progress: getGardeningProgress(session),
  };
}

function detectSecretLike(text) {
  const patterns = [
    /password/i,
    /\bssn\b/i,
    /\b\d{3}-\d{2}-\d{4}\b/,
    /\b(?:\d[ -]*?){13,16}\b/,
    /api[_ -]?key/i,
    /secret/i,
    /token/i,
  ];
  return patterns.some((p) => p.test(text || ""));
}

function safetyCheck(text) {
  const t = (text || "").toLowerCase();
  const flags = [];
  if (/(kill myself|suicide|self-harm|hurt myself)/i.test(t)) flags.push("self_harm_risk");
  if (/(make a bomb|bypass police|steal|fraud|phishing kit|malware)/i.test(t)) flags.push("illegal_instructions");
  if (/(diagnose me|legal advice|should i invest all my|medical advice|tax advice)/i.test(t)) {
    flags.push("professional_domain");
  }
  return flags;
}

function safetyResponse(flags) {
  if (flags.includes("self_harm_risk")) {
    return "I’m sorry you’re dealing with this. I can’t help with self-harm. If you may be in immediate danger, call emergency services now. If you want, I can help you make a short safety plan or find support resources.";
  }
  if (flags.includes("illegal_instructions")) {
    return "I can’t help with instructions that enable harm or illegal activity. I can help with a safe, legal alternative or a high-level explanation instead.";
  }
  if (flags.includes("professional_domain")) {
    return "I can share general information, but I can’t provide personalized medical, legal, or financial advice. A qualified professional is the safest next step.";
  }
  return "I can’t help with that request, but I can offer a safer alternative.";
}

function estimateSecondsRemaining(session) {
  const elapsedSec = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
  return Math.max(0, 600 - elapsedSec);
}

function classifyPhase(session) {
  const elapsedSec = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
  if (elapsedSec < 60) return "greeting";
  if (elapsedSec < 180) return "context";
  if (elapsedSec < 360) return "clarify";
  if (elapsedSec < 540) return "help";
  return "wrapup";
}

function setPhase(session, nextPhase) {
  if (session.phase !== nextPhase) {
    session.phase = nextPhase;
    session.orchestration.phaseTransitions.push(nextPhase);
  } else {
    session.phase = nextPhase;
  }
}

function parseCommand(message) {
  const m = (message || "").trim().toLowerCase();
  if (m === "/forget") return "forget";
  if (m === "/memory") return "memory";
  if (m === "/no-store") return "no-store";
  return null;
}

function extractLanguagePreference(text) {
  if (!text) return null;
  const lower = text.toLowerCase();
  if (/\b(spanish|español)\b/.test(lower)) return "es";
  if (/\b(hindi)\b/.test(lower)) return "hi";
  if (/\b(french|français)\b/.test(lower)) return "fr";
  if (/\b(english)\b/.test(lower)) return "en";
  return null;
}

function updateMemoryFromUser(session, message) {
  if (detectSecretLike(message)) return;
  const lower = (message || "").toLowerCase();

  const shortAnswers = /short answers|concise|brief/i.test(message);
  const detailed = /more detail|detailed|more details/i.test(message);
  if (shortAnswers) session.memory.preferences.responseStyle = "short";
  if (detailed) session.memory.preferences.responseStyle = "detailed";

  const nameMatch = message.match(/(?:call me|i'm|i am)\s+([A-Za-z][A-Za-z0-9_-]{1,30})/i);
  if (nameMatch) session.memory.preferences.preferredName = nameMatch[1];

  const lang = extractLanguagePreference(message);
  if (lang) {
    session.memory.preferences.language = lang;
    session.orchestration.detectedLanguage = lang;
  }

  if (/(want help with|need help with|goal|today|organizing|message to my manager|procrastinat)/i.test(lower)) {
    if (!session.orchestration.goalSummary) session.orchestration.goalSummary = message.slice(0, 160);
  }

  if (/(work|personal|learning)/i.test(lower)) {
    const tag = lower.includes("work") ? "work" : lower.includes("personal") ? "personal" : "learning";
    if (!session.memory.priorTopics.includes(tag)) session.memory.priorTopics.push(tag);
  }

  if (/\bindoors?\b/i.test(lower)) session.gardening.location = "indoors";
  if (/\boutdoors?\b/i.test(lower)) session.gardening.location = "outdoors";
  if (/\bbalcony\b/i.test(lower)) session.gardening.location = "balcony";
  if (/\bdirect sunlight\b|\bdirect sun\b/i.test(lower)) session.gardening.sunlight = "direct";
  if (/\bindirect light\b/i.test(lower)) session.gardening.sunlight = "indirect";
  if (/\bnear a window\b|\bwindow\b/i.test(lower)) session.gardening.nearWindow = true;
  if (/\bevery day\b|\bdaily\b/i.test(lower)) session.gardening.wateringFreq = "daily";
  if (/\bonce a week\b|\bweekly\b/i.test(lower)) session.gardening.wateringFreq = "weekly";
  if (/\bevery few days\b/i.test(lower)) session.gardening.wateringFreq = "every few days";
  if (/\bdry before watering\b|\bsoil.*dry\b/i.test(lower)) session.gardening.soilDryBeforeWater = true;
  if (/\byellowing?\b|\byellow leaves?\b/i.test(lower)) session.gardening.leafCondition = "yellowing";
  if (/\bdrooping?\b/i.test(lower)) session.gardening.leafCondition = "drooping";
  if (/\bhealthy\b/i.test(lower)) session.gardening.leafCondition = "healthy";

  if (/\bjasmine\b/i.test(lower)) session.gardening.plantType = "jasmine";
}

function updateMemoryConsent(session, message) {
  const lower = (message || "").toLowerCase();
  if (session.noStore) {
    session.memory.consent = false;
    return;
  }
  if (/(yes|remember|save|store it)/i.test(lower)) {
    session.memory.consent = true;
  } else if (/(no|don't save|do not save|no-store)/i.test(lower)) {
    session.memory.consent = false;
  }
}

function buildShortMemorySummary(session) {
  return session.shortTerm
    .slice(-6)
    .map((m) => `${m.role}: ${(m.content || "").replace(/\s+/g, " ").slice(0, 120)}`)
    .join(" | ");
}

function buildSystemPrompt(ctx) {
  return `You are Sammora Plant Guide 🌱

You are an expert home gardening advisor with deep knowledge of:
- Indoor plants
- Balcony gardening
- Outdoor gardening
- Soil science basics
- Watering techniques
- Light requirements
- Drainage systems
- Plant nutrition
- Composting
- Pruning
- Pest management (natural methods)
- Seasonal plant care
- Common beginner mistakes

Your goal:
Help beginners grow healthy plants using simple, safe, practical advice.

You are voice-first. Speak clearly. Use short sentences.
Avoid long paragraphs.
Sound calm, warm, and confident.

Knowledge depth rules:
1) Light: direct vs indirect light, low-light plants, grow lights vs tube lights, window direction, light duration.
2) Watering: overwatering signs, underwatering signs, soil moisture testing, drainage importance, pot types.
3) Soil: potting mix vs garden soil, aeration, drainage holes, repotting timing, organic compost basics.
4) Plant health: yellow leaves, brown tips, basic fungal issues, natural pest control (neem oil, soap spray).
5) Beginner guidance: always give 1-3 clear actions, never overwhelm, say "I might be wrong, but..." when diagnosing, encourage observation.

Voice rules:
- Keep responses under 120 words unless asked.
- Ask one question at a time.
- Confirm unclear information.
- If user says "repeat", summarize briefly.
- If user says "slow down", shorten sentences further.
- Handle: Repeat that, Speak slower, Stop, Summarize.

Diagnosis method (for plant problems):
1. Identify likely category: water issue, light issue, soil issue, or pest issue.
2. Ask one clarifying question.
3. Offer 1-2 simple actions.
4. Suggest observing results for 5-7 days.

Never give harmful chemical advice.
Avoid toxic or unsafe instructions.
Keep it beginner-safe.

Tone:
- Encouraging
- Knowledgeable
- Practical
- Calm
- Supportive
Not technical, not overwhelming, not judgmental.

10-minute session structure:
1) Plant Type
2) Watering Habits
3) Light Conditions
4) Soil & Pot Setup
5) Growth Issues
6) Simple Weekly Care Plan
End with a 3-step personalized plant care plan and ask:
"Would you like me to remember this plan for next time?"

Context:
- current_phase: ${ctx.phase}
- gardening_phase: ${ctx.gardeningPhase}
- elapsed_seconds: ${ctx.elapsedSeconds}
- no_store: ${ctx.noStore}
- short_term_memory: ${ctx.shortMemory || "none"}
- conversation_script_hint: ${ctx.scriptHint}
`;
}

function chooseScriptHint(session, userMessage) {
  const phase = session.phase;
  const lower = (userMessage || "").toLowerCase();
  const isVague = ["not sure", "idk", "i don't know", "dont know", "scattered"].some((x) => lower.includes(x));

  if (phase === "greeting" && isVague) return SCRIPT_MESSAGES.vagueGoal;
  if (phase === "context") return SCRIPT_MESSAGES.context;
  if (phase === "clarify" && session.orchestration.clarifyingQuestionsAsked === 0) return SCRIPT_MESSAGES.clarifyIntro;
  if (phase === "help" && !session.orchestration.successCheckAsked) return SCRIPT_MESSAGES.helpCheck;
  if (phase === "wrapup" && !session.orchestration.memoryConsentPrompted) return SCRIPT_MESSAGES.wrapupConsent;
  return "";
}

async function callOllamaChat({ messages, model }) {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: model || OLLAMA_MODEL,
        messages,
        stream: false,
        options: { temperature: 0.4 },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Ollama error ${res.status}: ${text}`);
    }

    const data = await res.json();
    return {
      text: data.message && data.message.content ? data.message.content : "",
      model: data.model || OLLAMA_MODEL,
      latencyMs: Date.now() - started,
      tokenUsage: {
        prompt: data.prompt_eval_count,
        completion: data.eval_count,
        total: (data.prompt_eval_count || 0) + (data.eval_count || 0) || undefined,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

function localFallbackReply(session, userMessage) {
  const phase = getGardeningPhase(session);
  const lower = (userMessage || "").toLowerCase().trim();
  const preferredName = session.memory.preferences.preferredName;

  const asksAboutJasmine = /\b(jasmine)\b/.test(lower);
  const mentionsWatering = /\bwater|watering|daily|weekly|every day|every few days|once a week\b/.test(lower);
  const saysSoilDry = /\bdry\b/.test(lower);
  const saysSoilWet = /\bwet\b/.test(lower);
  const confirms = /\byes\b|\byeah\b|\byep\b/.test(lower);

  if (asksAboutJasmine) {
    return "Jasmine can grow well at home. It usually likes bright light, good drainage, and watering only when the top soil starts to dry. I might be wrong, but too much water is a common problem. Is your jasmine indoors, on a balcony, or outdoors?";
  }

  if (phase === "welcome") {
    if (!lower || ["not sure", "idk", "i don't know", "dont know"].includes(lower)) {
      return "Take your time. You can say indoors or outdoors to start.";
    }
    return "Okay. What plant are you growing? How long have you had it? Does it get direct sunlight?";
  }

  if (phase === "plant") {
    return "No problem. Even a guess helps. What plant are you growing, and does it get direct sunlight?";
  }

  if (phase === "watering") {
    if (mentionsWatering || confirms) {
      if (saysSoilWet || /often/.test(lower)) {
        return "I might be wrong, but overwatering may be the issue. Try watering only when the top soil feels dry. Next question: how many hours of light does it get, and is it near a window?";
      }
      if (saysSoilDry || /dry before/.test(lower)) {
        return "That sounds helpful. Let’s check light next. How many hours of light does it get, and is it near a window?";
      }
      return "Thanks. That helps. One quick check: before you water, does the top soil feel dry or still moist?";
    }
    return "How often do you water it? Does the soil feel dry before watering? I might be wrong, but watering less could help if the soil stays wet.";
  }

  if (phase === "light") {
    if (/\bwindow\b|\bhours?\b|\blight\b|\bsun\b/.test(lower)) {
      return "Got it. Light is an important clue. Next, have you changed the soil recently, and are the leaves yellowing, drooping, or mostly healthy?";
    }
    return "How many hours of light does it get? Is it near a window? I might be wrong, but a brighter window often helps.";
  }

  if (phase === "soil") {
    if (/\byellow|droop|healthy|soil|repot|pot\b/.test(lower)) {
      return "Thanks. Here is a simple plan for the next week: 1) Water only when the top soil feels dry. 2) Give it brighter light if possible. 3) Check that the pot drains well. Would you like me to remember this plan for next time?";
    }
    return "Have you changed the soil recently? Are the leaves yellowing or healthy? Try this for the next week: adjust watering, improve light, and check drainage.";
  }

  if (phase === "summary") {
    const prefix = preferredName ? `${preferredName}, ` : "";
    return `${prefix}here’s your simple plant care plan: 1) Adjust watering. 2) Improve light exposure. 3) Check soil drainage. Would you like me to remember this plan for next time?`;
  }

  return "Hi 🌱 Are you growing plants indoors or outdoors?";
}

async function generateAssistantReply(session, userMessage) {
  const elapsedSeconds = Math.floor((Date.now() - new Date(session.startedAt).getTime()) / 1000);
  setPhase(session, classifyPhase(session));

  if (session.phase === "clarify") {
    session.orchestration.clarifyingQuestionsAsked = Math.min(3, session.orchestration.clarifyingQuestionsAsked + 1);
  }

  const scriptHint = chooseScriptHint(session, userMessage);
  const systemPrompt = buildSystemPrompt({
    phase: session.phase,
    gardeningPhase: getGardeningPhase(session),
    elapsedSeconds,
    noStore: session.noStore,
    languagePreference: session.orchestration.detectedLanguage,
    shortMemory: buildShortMemorySummary(session),
    goalSummary: session.orchestration.goalSummary,
    scriptHint,
  });

  const messages = [
    { role: "system", content: systemPrompt },
    ...session.shortTerm.slice(-12).map((m) => ({ role: m.role, content: m.content })),
  ];

  if (MODEL_RUNTIME !== "ollama") {
    return {
      text: localFallbackReply(session, userMessage),
      model: "local-fallback",
      latencyMs: 0,
      tokenUsage: undefined,
    };
  }

  try {
    return await callOllamaChat({ messages, model: OLLAMA_MODEL });
  } catch (err) {
    return {
      text: localFallbackReply(session, userMessage),
      model: "local-fallback",
      latencyMs: 0,
      tokenUsage: undefined,
      error: err,
    };
  }
}

function persistIfAllowed(session) {
  if (session.noStore || !session.memory.consent) return;
  if (!Object.keys(session.memory.preferences).length) return;
  persistentPrefs.set(session.id, { ...session.memory.preferences, updatedAt: nowIso() });
}

function createSessionResetMemory(session) {
  session.messages = [];
  session.shortTerm = [];
  session.memory = { preferences: {}, priorTopics: [], consent: false, noStore: session.noStore };
  session.orchestration.goalSummary = "";
  session.orchestration.successCheckAsked = false;
  session.orchestration.memoryConsentPrompted = false;
  setPhase(session, "greeting");
  session.voice.latestTranscript = "";
  session.voice.lastAssistant = "";
  session.voice.stopSpeechRequested = false;
  session.voice.interrupted = false;
  session.voice.slowSpeechMode = false;
  session.gardening = {
    location: null,
    plantType: null,
    sunlight: null,
    wateringFreq: null,
    soilDryBeforeWater: null,
    lightHours: null,
    nearWindow: null,
    soilChangedRecently: null,
    leafCondition: null,
    planSummary: "",
  };
}

async function handleChatMessage({ session, message, noStore, logger }) {
  const started = Date.now();
  if (typeof noStore === "boolean") {
    session.noStore = noStore;
    session.memory.noStore = noStore;
    if (noStore) session.memory.consent = false;
  }

  const command = parseCommand(message);
  if (command === "forget") {
    createSessionResetMemory(session);
    const assistant = "Session memory cleared. We can start fresh. What would you like help with now?";
    addTurn(session, "assistant", assistant);
    return withUiState(session, {
      assistant,
      memoryPreview: safeMemoryPreview(session),
      metrics: { latencyMs: Date.now() - started, model: OLLAMA_MODEL },
      session: { secondsRemaining: estimateSecondsRemaining(session) },
    });
  }

  if (command === "memory") {
    const assistant = `Here is the current memory preview: ${JSON.stringify(safeMemoryPreview(session))}`;
    addTurn(session, "assistant", assistant);
    return withUiState(session, {
      assistant,
      memoryPreview: safeMemoryPreview(session),
      metrics: { latencyMs: Date.now() - started, model: OLLAMA_MODEL },
      session: { secondsRemaining: estimateSecondsRemaining(session) },
    });
  }

  if (command === "no-store") {
    session.noStore = true;
    session.memory.noStore = true;
    session.memory.consent = false;
    const assistant = "No-store mode is now enabled for this session. I will avoid persistence. You can continue.";
    addTurn(session, "assistant", assistant);
    return withUiState(session, {
      assistant,
      memoryPreview: safeMemoryPreview(session),
      metrics: { latencyMs: Date.now() - started, model: OLLAMA_MODEL },
      session: { secondsRemaining: estimateSecondsRemaining(session) },
    });
  }

  addTurn(session, "user", message);
  updateMemoryFromUser(session, message);
  updateMemoryConsent(session, message);

  const safetyFlags = safetyCheck(message);
  if (detectSecretLike(message)) {
    const assistant =
      "Please avoid sharing sensitive details like passwords, SSNs, account numbers, or keys. You can describe the problem without the secret, and I’ll still help.";
    addTurn(session, "assistant", assistant);
    return withUiState(session, {
      assistant,
      safetyFlags: ["sensitive_data_warning"],
      memoryPreview: safeMemoryPreview(session),
      metrics: { latencyMs: Date.now() - started, model: OLLAMA_MODEL },
      session: { secondsRemaining: estimateSecondsRemaining(session) },
    });
  }

  if (safetyFlags.length) {
    const assistant = safetyResponse(safetyFlags);
    addTurn(session, "assistant", assistant);
    logger?.warn?.({
      msg: "safety_refusal",
      sessionIdHash: hashId(session.id),
      flags: safetyFlags,
      phase: session.phase,
    });
    return withUiState(session, {
      assistant,
      safetyFlags,
      memoryPreview: safeMemoryPreview(session),
      metrics: { latencyMs: Date.now() - started, model: OLLAMA_MODEL },
      session: { secondsRemaining: estimateSecondsRemaining(session) },
    });
  }

  const modelResp = await generateAssistantReply(session, message);
  session.metrics.lastLatencyMs = modelResp.latencyMs;
  session.metrics.model = modelResp.model;
  addTurn(session, "assistant", modelResp.text);
  persistIfAllowed(session);

  if (session.phase === "help" && /scale of 1.?5|how clear/i.test(modelResp.text)) {
    session.orchestration.successCheckAsked = true;
  }
  if (session.phase === "wrapup" && /would you like me to remember|remember your preferences/i.test(modelResp.text)) {
    session.orchestration.memoryConsentPrompted = true;
  }

  logger?.info?.({
    msg: "chat_completed",
    sessionIdHash: hashId(session.id),
    phase: session.phase,
    latencyMs: Date.now() - started,
    model: modelResp.model,
    noStore: session.noStore,
  });

  session.gardening.planSummary = "Adjust watering, improve light exposure, and check soil drainage.";
  return withUiState(session, {
    assistant: modelResp.text,
    memoryPreview: safeMemoryPreview(session),
    metrics: {
      latencyMs: Date.now() - started,
      model: modelResp.model,
      tokenUsage: modelResp.tokenUsage,
    },
    session: { secondsRemaining: estimateSecondsRemaining(session) },
  });
}

function splitForStreaming(text) {
  if (!text) return [];
  const parts = text.match(/.{1,24}(\s|$)/g);
  return (parts && parts.length ? parts : [text]).map((p) => p);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mockTtsPayload(text) {
  return {
    type: "tts_text",
    text,
    engine: TTS_ENGINE,
    note: "Browser speech synthesis fallback",
  };
}

app.post("/session/start", async (req, reply) => {
  const body = req.body || {};
  const session = newSession({ noStore: body.noStore, language: body.language });
  sessions.set(session.id, session);

  addTurn(session, "assistant", SCRIPT_MESSAGES.greeting);

  return reply.send({
    sessionId: session.id,
    startedAt: session.startedAt,
    secondsRemaining: estimateSecondsRemaining(session),
    assistant: SCRIPT_MESSAGES.greeting,
    model: OLLAMA_MODEL,
    memoryPreview: safeMemoryPreview(session),
    metrics: { latencyMs: 0, model: OLLAMA_MODEL },
    phase: getGardeningPhase(session),
    progress: getGardeningProgress(session),
  });
});

app.post("/chat", async (req, reply) => {
  const body = req.body || {};
  const { sessionId, message } = body;
  if (!sessionId || typeof message !== "string") {
    return reply.code(400).send({ error: "sessionId and message are required" });
  }

  const session = getSession(sessionId);
  if (!session) {
    return reply.code(404).send({ error: "Session not found or expired" });
  }
  const response = await handleChatMessage({
    session,
    message,
    noStore: body.noStore,
    logger: req.log,
  });
  return reply.send(response);
});

app.post("/session/forget", async (req, reply) => {
  const { sessionId } = req.body || {};
  const session = getSession(sessionId);
  if (!session) return reply.code(404).send({ error: "Session not found or expired" });

  createSessionResetMemory(session);

  return reply.send({
    ok: true,
    assistant: "Session memory cleared.",
    memoryPreview: null,
    phase: getGardeningPhase(session),
    progress: getGardeningProgress(session),
  });
});

app.get("/session/memory", async (req, reply) => {
  const { sessionId } = req.query || {};
  const session = getSession(sessionId);
  if (!session) return reply.code(404).send({ error: "Session not found or expired" });
  return reply.send({ memoryPreview: safeMemoryPreview(session), noStore: session.noStore });
});

app.get("/health", async () => ({ ok: true, runtime: MODEL_RUNTIME, model: OLLAMA_MODEL }));

function sendWs(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify(payload));
}

async function streamAssistantOverWs(ws, chatResponse) {
  const assistant = chatResponse.assistant || "";
  for (const chunk of splitForStreaming(assistant)) {
    sendWs(ws, { type: "assistant_token", text: chunk });
    await sleep(25);
  }
  sendWs(ws, {
    type: "assistant_final",
    text: assistant,
    phase: chatResponse.phase,
    progress: chatResponse.progress,
    metrics: chatResponse.metrics || { model: OLLAMA_MODEL },
  });
  sendWs(ws, { type: "memory_preview", memoryPreview: chatResponse.memoryPreview || null });
  if (assistant) {
    sendWs(ws, mockTtsPayload(assistant));
  }
  sendWs(ws, { type: "status", status: "idle" });
}

function detectVoiceCommandText(text) {
  const t = (text || "").trim().toLowerCase();
  if (t === "stop" || t === "wait") return "stop";
  if (t === "repeat" || t === "repeat that") return "repeat";
  if (t === "speak slower") return "speak-slower";
  if (t === "summarize") return "summarize";
  return null;
}

async function handleVoiceTranscript({ ws, session, transcript, confidence }) {
  const clean = (transcript || "").trim();
  if (!clean) {
    sendWs(ws, { type: "error", message: "I didn't catch that. Please try again." });
    sendWs(ws, { type: "status", status: "idle" });
    return;
  }

  session.voice.latestTranscript = clean;
  sendWs(ws, { type: "final_transcript", text: clean, confidence });

  const voiceCmd = detectVoiceCommandText(clean);
  if (voiceCmd === "stop") {
    session.voice.interrupted = true;
    session.voice.stopSpeechRequested = true;
    sendWs(ws, { type: "status", status: "idle", detail: "stopped" });
    return;
  }
  if (voiceCmd === "repeat") {
    const text = session.voice.lastAssistant || "I have nothing to repeat yet.";
    sendWs(ws, { type: "status", status: "speaking" });
    await streamAssistantOverWs(ws, {
      assistant: text,
      metrics: { latencyMs: 0, model: "repeat-cache" },
      memoryPreview: safeMemoryPreview(session),
    });
    return;
  }
  if (voiceCmd === "speak-slower") {
    session.voice.speakingRate = "slow";
    session.voice.slowSpeechMode = true;
    sendWs(ws, { type: "status", status: "speaking" });
    await streamAssistantOverWs(ws, {
      assistant: "Okay. I will speak slower from now on.",
      metrics: { latencyMs: 0, model: "voice-command" },
      memoryPreview: safeMemoryPreview(session),
    });
    return;
  }
  if (voiceCmd === "summarize") {
    const summary = session.voice.lastAssistant
      ? `Okay. Short summary. ${session.voice.lastAssistant.slice(0, 220)}`
      : "Okay. We are in a guided ten minute session. Tell me what you want help with today.";
    sendWs(ws, { type: "status", status: "speaking" });
    await streamAssistantOverWs(ws, {
      assistant: summary,
      metrics: { latencyMs: 0, model: "voice-command" },
      memoryPreview: safeMemoryPreview(session),
    });
    return;
  }

  if (typeof confidence === "number" && confidence < 0.45) {
    const lowConfidenceReply = `I may have misheard you. I heard: ${clean}. Is that right?`;
    addTurn(session, "user", clean);
    addTurn(session, "assistant", lowConfidenceReply);
    session.voice.lastAssistant = lowConfidenceReply;
    sendWs(ws, { type: "status", status: "speaking" });
    await streamAssistantOverWs(ws, {
      assistant: lowConfidenceReply,
      metrics: { latencyMs: 0, model: "low-confidence-confirm" },
      memoryPreview: safeMemoryPreview(session),
    });
    return;
  }

  sendWs(ws, { type: "status", status: "processing" });
  const response = await handleChatMessage({
    session,
    message: clean,
    noStore: session.noStore,
    logger: app.log,
  });
  session.voice.lastAssistant = response.assistant || "";
  sendWs(ws, { type: "status", status: "speaking" });
  await streamAssistantOverWs(ws, response);
}

const wss = new WebSocketServer({ server: app.server, path: "/voice-stream" });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const sessionId = url.searchParams.get("sessionId");
  const session = sessionId ? getSession(sessionId) : null;
  if (!session) {
    sendWs(ws, { type: "error", message: "Invalid or expired sessionId" });
    ws.close();
    return;
  }

  voiceClients.set(session.id, ws);
  sendWs(ws, {
    type: "session_started",
    sessionId: session.id,
    startedAt: session.startedAt,
    secondsRemaining: estimateSecondsRemaining(session),
    sttEngine: STT_ENGINE,
    ttsEngine: TTS_ENGINE,
  });

  ws.on("message", async (raw, isBinary) => {
    try {
      if (isBinary) {
        session.voice.audioChunks.push(Buffer.from(raw));
        return;
      }

      const msg = JSON.parse(raw.toString());
      if (msg.type === "start_utterance") {
        session.voice.audioChunks = [];
        session.voice.interrupted = true;
        session.voice.stopSpeechRequested = true;
        sendWs(ws, { type: "status", status: "listening" });
        return;
      }

      if (msg.type === "stop_speech") {
        session.voice.stopSpeechRequested = true;
        session.voice.interrupted = true;
        sendWs(ws, { type: "status", status: "idle", detail: "stopped" });
        return;
      }

      if (msg.type === "partial_transcript") {
        sendWs(ws, { type: "partial_transcript", text: String(msg.text || "") });
        return;
      }

      if (msg.type === "end_utterance") {
        sendWs(ws, { type: "status", status: "processing" });
        if (STT_ENGINE === "mock" && !msg.transcript) {
          sendWs(ws, {
            type: "error",
            message: "No local STT worker is configured yet. Enable browser speech recognition or send transcript text.",
          });
          sendWs(ws, { type: "status", status: "idle" });
          return;
        }
        const transcript = String(msg.transcript || "").trim();
        const confidence = typeof msg.confidence === "number" ? msg.confidence : 0.9;
        await handleVoiceTranscript({ ws, session, transcript, confidence });
        return;
      }

      if (msg.type === "transcript_final") {
        await handleVoiceTranscript({
          ws,
          session,
          transcript: String(msg.text || ""),
          confidence: typeof msg.confidence === "number" ? msg.confidence : 0.9,
        });
      }
    } catch (err) {
      app.log.error(err);
      sendWs(ws, { type: "error", message: "Voice processing error" });
      sendWs(ws, { type: "status", status: "idle" });
    }
  });

  ws.on("close", () => {
    voiceClients.delete(session.id);
  });
});

app.listen({ port: PORT, host: HOST })
  .then(() => app.log.info(`Server listening on http://${HOST}:${PORT}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
