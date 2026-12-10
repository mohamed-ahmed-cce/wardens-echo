import fs from "fs";
import path from "path";
import {
  DmDecisionSource,
  DmRequestContext,
  DmRequestContextSchema,
  DmResponseSchema,
  LEGAL_EVENT_IDS,
  LegalEventDefinition,
  LegalEventEffect,
  LegalEventId,
  LegalEventSelectionSchema,
  LegalEventsFileSchema,
  PartySummary,
} from "../../shared/dm-schemas";

export type {
  DmDecisionSource,
  DmRequestContext,
  LegalEventDefinition,
  LegalEventEffect,
  LegalEventId,
  PartySummary,
};

export type DmState = {
  room: 1 | 2 | 3 | "boss";
  observedSummary: PartySummary;
  eventId: LegalEventId;
  eventDescription: string;
  narration: string;
  source: DmDecisionSource;
  fallbackReason: string | null;
};

type AiConfig = {
  enabled: boolean;
  apiKey: string;
  apiUrl: string;
  model: string;
  timeoutMs: number;
};

const DEFAULT_TIMEOUT_MS = 10000;
const LOCALHOST_URL_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i;

function loadLegalEvents(): Record<LegalEventId, LegalEventDefinition> {
  const filePath = path.resolve(__dirname, "../../content/legal-events.json");
  const rawJson = fs.readFileSync(filePath, "utf8");
  const parsed = LegalEventsFileSchema.parse(JSON.parse(rawJson));

  const map = {} as Record<LegalEventId, LegalEventDefinition>;
  for (const event of parsed.events) {
    map[event.id] = event;
  }

  for (const requiredId of LEGAL_EVENT_IDS) {
    if (!map[requiredId]) {
      throw new Error(`Missing legal event definition: ${requiredId}`);
    }
  }

  return map;
}

export const LEGAL_EVENTS_MAP: Record<LegalEventId, LegalEventDefinition> =
  loadLegalEvents();

export function getLegalEventEffect(eventId: LegalEventId): LegalEventEffect {
  return LEGAL_EVENTS_MAP[eventId].effect;
}

function getAiConfig(): AiConfig {
  const enabled = process.env.DM_AI_ENABLED === "true";
  const apiKey =
    process.env.DM_AI_API_KEY ??
    process.env.GEMINI_API_KEY ??
    process.env.OPENAI_API_KEY ??
    "";

  const apiUrl =
    process.env.DM_AI_API_URL ??
    (process.env.GEMINI_API_KEY
      ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
      : process.env.OPENAI_API_KEY
        ? "https://api.openai.com/v1/chat/completions"
        : "");

  const model =
    process.env.DM_AI_MODEL ??
    (process.env.GEMINI_API_KEY ? "gemini-2.5-flash" : "gpt-4o-mini");

  const rawTimeout = Number.parseInt(process.env.DM_AI_TIMEOUT_MS ?? "", 10);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 100
      ? rawTimeout
      : DEFAULT_TIMEOUT_MS;

  return { enabled, apiKey, apiUrl, model, timeoutMs };
}

export function selectFallbackEvent(context: DmRequestContext): LegalEventId {
  let chosen: LegalEventId = "standard-descent";

  if (
    context.partySummary.deaths >= 1 ||
    context.partySummary.damageTaken >= 60
  ) {
    chosen = "sharpen-echoes";
  } else if (
    context.partySummary.meleeHits >= 18 &&
    context.partySummary.deaths === 0
  ) {
    chosen = "reinforce-guardians";
  } else if (
    context.partySummary.supportKills >= 2 &&
    context.partySummary.damageTaken < 60
  ) {
    chosen = "silence-menders";
  }

  const validated = LegalEventSelectionSchema.parse({ eventId: chosen });
  return context.allowedEventIds.includes(validated.eventId)
    ? validated.eventId
    : "standard-descent";
}

export function createInitialDmState(
  room: 1 | 2 | 3 | "boss",
  observedSummary: PartySummary
): DmState {
  const def = LEGAL_EVENTS_MAP["standard-descent"];
  const config = getAiConfig();

  return {
    room,
    observedSummary,
    eventId: def.id,
    eventDescription: def.description,
    narration: def.narrationTemplate,
    source: "fallback",
    fallbackReason: config.enabled ? "Initial chamber" : "AI disabled",
  };
}

export function createFallbackDmState(
  rawContext: DmRequestContext,
  reason: string
): DmState {
  const context = DmRequestContextSchema.parse(rawContext);
  return buildFallbackState(context, reason);
}

function buildFallbackState(
  context: DmRequestContext,
  reason: string
): DmState {
  const eventId = selectFallbackEvent(context);
  const def = LEGAL_EVENTS_MAP[eventId];

  return {
    room: context.nextRoom,
    observedSummary: context.partySummary,
    eventId,
    eventDescription: def.description,
    narration: def.narrationTemplate,
    source: "fallback",
    fallbackReason: reason,
  };
}

function extractCandidateResponse(data: unknown): unknown {
  if (
    typeof data === "object" &&
    data !== null &&
    "eventId" in data &&
    "narration" in data
  ) {
    return data;
  }

  if (
    typeof data === "object" &&
    data !== null &&
    "choices" in data &&
    Array.isArray((data as { choices: unknown[] }).choices)
  ) {
    const first = (data as { choices: Array<{ message?: { content?: unknown } }> })
      .choices[0];
    const content = first?.message?.content;

    if (typeof content === "string") {
      const stripped = content
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      return JSON.parse(stripped);
    }
  }

  return data;
}

function buildPromptMessages(context: DmRequestContext) {
  const allowedDescriptions = context.allowedEventIds
    .map((id) => `- "${id}": ${LEGAL_EVENTS_MAP[id].description}`)
    .join("\n");

  const roomsCompleted = context.fromRoom === "boss" ? 4 : context.fromRoom;

  const systemPrompt = [
    "You are the Warden, a calm, weary, watchful dungeon guardian.",
    "Choose the single allowed eventId that best answers the party's observed play style for the next chamber.",
    "Write 1 to 3 short narration sentences in the Warden's calm, weary voice that refer to at least one concrete number or observed habit from the party's context (such as meleeHits, deaths, damageTaken, supportKills, roomsCompleted, or previousRunAdaptation).",
    "Never invent mechanics, enemies, rooms, stats, or rules. Keep narration under 320 characters total and at most 140 characters per sentence.",
    "Never use the words 'Ashen', 'Echo Vault', or 'Emberhollow'.",
    `Allowed eventId values:\n${allowedDescriptions}`,
    'Respond ONLY with valid JSON: {"eventId":"<allowedEventId>","narration":"<1-3 short sentences>"}',
  ].join("\n\n");

  const userPrompt = JSON.stringify({
    fromRoom: context.fromRoom,
    nextRoom: context.nextRoom,
    roomsCompleted,
    previousRunAdaptation: context.activeAdaptation ?? "none",
    partyStats: {
      playerCount: context.partySummary.playerCount,
      livingPlayers: context.partySummary.livingPlayers,
      averageHpPercent: context.partySummary.averageHpPercent,
      meleeHits: context.partySummary.meleeHits,
      deaths: context.partySummary.deaths,
      damageTaken: context.partySummary.damageTaken,
      supportKills: context.partySummary.supportKills,
    },
    allowedEventIds: context.allowedEventIds,
  });

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];
}

export async function requestDungeonMasterDecision(
  rawContext: DmRequestContext
): Promise<DmState> {
  const context = DmRequestContextSchema.parse(rawContext);
  const config = getAiConfig();

  if (!config.enabled) {
    return buildFallbackState(context, "AI disabled");
  }

  if (!config.apiUrl) {
    console.warn("[DM] AI enabled but DM_AI_API_URL is missing; using fallback.");
    return buildFallbackState(context, "Missing DM_AI_API_URL");
  }

  if (!config.apiKey && !LOCALHOST_URL_RE.test(config.apiUrl)) {
    console.warn("[DM] AI enabled but API key is missing; using fallback.");
    return buildFallbackState(context, "Missing AI API key");
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, config.timeoutMs);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const requestBody: Record<string, unknown> = {
      model: config.model,
      messages: buildPromptMessages(context),
      temperature: 0.4,
      max_tokens: 512,
      response_format: { type: "json_object" },
    };

    if (/generativelanguage\.googleapis\.com|api\.openai\.com/i.test(config.apiUrl)) {
      requestBody.reasoning_effort = "low";
    }

    const response = await fetch(config.apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!response.ok) {
      console.warn(`[DM] AI HTTP ${response.status}; using fallback.`);
      return buildFallbackState(context, `AI HTTP ${response.status}`);
    }

    const rawBody = (await response.json()) as unknown;
    const candidate = extractCandidateResponse(rawBody);
    const parsed = DmResponseSchema.safeParse(candidate);

    if (!parsed.success || !context.allowedEventIds.includes(parsed.data.eventId)) {
      console.warn("[DM] AI response failed Zod validation; using fallback.");
      return buildFallbackState(context, "Invalid AI response");
    }

    const def = LEGAL_EVENTS_MAP[parsed.data.eventId];

    return {
      room: context.nextRoom,
      observedSummary: context.partySummary,
      eventId: parsed.data.eventId,
      eventDescription: def.description,
      narration: parsed.data.narration,
      source: "ai",
      fallbackReason: null,
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      console.warn(`[DM] AI request timed out after ${config.timeoutMs}ms; using fallback.`);
      return buildFallbackState(context, "AI request timed out");
    }

    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[DM] AI request error (${message}); using fallback.`);
    return buildFallbackState(context, "AI unavailable");
  } finally {
    clearTimeout(timeoutHandle);
  }
}
