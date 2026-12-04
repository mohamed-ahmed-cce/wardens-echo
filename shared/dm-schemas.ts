import { z } from "../server/node_modules/zod";

export const LEGAL_EVENT_IDS = [
  "standard-descent",
  "reinforce-guardians",
  "sharpen-echoes",
  "silence-menders",
] as const;

export const LegalEventIdSchema = z.enum(LEGAL_EVENT_IDS);

export const LegalEventEffectSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("none"),
  }),
  z.strictObject({
    type: z.literal("reinforce-guardians"),
    chaserHpBonus: z.number().int().min(1).max(30),
    chaserKnockback: z.number().min(5).max(35),
  }),
  z.strictObject({
    type: z.literal("sharpen-echoes"),
    damageBonus: z.number().int().min(1).max(10),
  }),
  z.strictObject({
    type: z.literal("silence-menders"),
    supportHealReduction: z.number().int().min(1).max(10),
  }),
]);

export const LegalEventDefinitionSchema = z.strictObject({
  id: LegalEventIdSchema,
  description: z.string().trim().min(1).max(200),
  effect: LegalEventEffectSchema,
  narrationTemplate: z.string().trim().min(1).max(320),
});

export const LegalEventsFileSchema = z.strictObject({
  events: z.array(LegalEventDefinitionSchema).length(4),
});

export const RoomIdSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal("boss"),
]);

export const AdaptationIdSchema = z.enum([
  "reinforced-guard",
  "merciless-echoes",
  "enduring-menders",
  "watchful-silence",
]);

export const PartySummarySchema = z.strictObject({
  playerCount: z.number().int().min(0),
  livingPlayers: z.number().int().min(0),
  averageHpPercent: z.number().min(0).max(100),
  meleeHits: z.number().int().min(0),
  deaths: z.number().int().min(0),
  damageTaken: z.number().min(0),
  supportKills: z.number().int().min(0),
});

export const DmRequestContextSchema = z.strictObject({
  fromRoom: RoomIdSchema,
  nextRoom: RoomIdSchema,
  activeAdaptation: AdaptationIdSchema.nullable(),
  partySummary: PartySummarySchema,
  allowedEventIds: z.array(LegalEventIdSchema).min(1),
});

export const LegalEventSelectionSchema = z.strictObject({
  eventId: LegalEventIdSchema,
});

function hasValidNarrationSentences(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]{2,}/.test(trimmed)) return false;

  const sentences = trimmed
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length < 1 || sentences.length > 3) return false;
  return sentences.every((s) => s.length <= 140);
}

export const DmResponseSchema = z.strictObject({
  eventId: LegalEventIdSchema,
  narration: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .refine(
      hasValidNarrationSentences,
      "Narration must be 1 to 3 short sentences"
    ),
});

export type LegalEventId = z.infer<typeof LegalEventIdSchema>;
export type LegalEventEffect = z.infer<typeof LegalEventEffectSchema>;
export type LegalEventDefinition = z.infer<typeof LegalEventDefinitionSchema>;
export type PartySummary = z.infer<typeof PartySummarySchema>;
export type DmRequestContext = z.infer<typeof DmRequestContextSchema>;
export type LegalEventSelection = z.infer<typeof LegalEventSelectionSchema>;
export type DmResponse = z.infer<typeof DmResponseSchema>;
export type DmDecisionSource = "ai" | "fallback";
