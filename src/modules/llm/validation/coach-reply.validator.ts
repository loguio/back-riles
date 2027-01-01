// Les schémas ci-dessous sont décorés au chargement du module : le polyfill
// Reflect (déjà chargé par le runtime Nest) doit être présent dès cet import.
import "reflect-metadata";
import { plainToInstance, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
  validateSync,
  type ValidationError,
} from "class-validator";
import type { SafetyStatus } from "../dto/llm.dto";
import { resolveMaxHeartRate } from "../../../training-science/banister";

/**
 * RILES-011 — Schémas stricts des sorties du modèle.
 *
 * Le modèle renvoyait du JSON désérialisé avec un simple `JSON.parse(...) as T`
 * : tout champ inventé (dateKey arbitraire, type d'action inconnu, règles de
 * vie hors schéma) était ensuite écrit en base via `updateMany` / `create`.
 *
 * Ici, TOUTE sortie de modèle destinée à déclencher une écriture passe par ces
 * schémas :
 *  - champs inconnus => rejet (`forbidNonWhitelisted`) ;
 *  - valeurs hors énumération (type/details/safetyStatus/icône) => rejet ;
 *  - types incorrects (applied: "true", dateKey: "demain") => rejet ;
 *  - bornes de longueur sur toutes les chaînes persistées.
 *
 * `sanitizeWeekWorkoutChanges` ajoute la liste blanche opérationnelle : le
 * `dateKey` doit appartenir à la semaine réellement ciblée de l'athlète, sinon
 * la proposition est écartée (aucune écriture possible sur une ligne choisie
 * par le modèle).
 */

export const SAFETY_STATUSES = [
  "safe",
  "warning_fatigue",
  "medical_stop",
  "unrealistic_goal",
] as const;

export const SUGGESTED_ACTION_TYPES = [
  "adjust_workout",
  "reschedule",
  "reduce_intensity",
  "add_life_rule",
  "recalculate_week",
] as const;

export const SUGGESTED_ACTION_DETAILS = [
  "lighten",
  "easy_run",
  "postpone",
  "injury_care",
  "add_life_rule",
  "increase_volume",
  "decrease_volume",
] as const;

export const LIFE_RULE_ICONS = [
  "calendar-lock",
  "clock-outline",
  "bullseye-arrow",
  "sleep",
] as const;

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const STRICT_OPTIONS = {
  forbidUnknownValues: true,
  forbidNonWhitelisted: true,
  whitelist: true,
  validationError: { target: false },
};

export type SuggestedActionType = (typeof SUGGESTED_ACTION_TYPES)[number];
export type SuggestedActionDetail = (typeof SUGGESTED_ACTION_DETAILS)[number];

export interface ValidatedRuleData {
  title: string;
  description: string;
  icon: string;
}

export interface ValidatedSuggestedAction {
  type: SuggestedActionType;
  label: string;
  applied: boolean;
  workoutId?: string;
  details?: SuggestedActionDetail;
  ruleData?: ValidatedRuleData;
}

export interface ValidatedWeekWorkoutChange {
  dateKey: string;
  isRestDay?: boolean;
  category?: string;
  title: string;
  duration: string;
  distance: string;
  targetPace?: string;
  targetZoneLabel?: string;
  targetZoneBpm?: string;
  aiAdjustmentNote?: string;
  tags?: string[];
}

export interface ValidatedCoachReply {
  replyText: string;
  reformulatedIntent?: string;
  safetyStatus?: SafetyStatus;
  suggestedAction?: ValidatedSuggestedAction;
  recalculatedWeekWorkouts?: ValidatedWeekWorkoutChange[];
}

/**
 * Résultat d'une validation : `ok` + `errors` (toujours présent, vide quand
 * `ok === true`) + `value` (uniquement si `ok`). Le repo compile avec
 * `strictNullChecks: false`, mode où TypeScript n'affine pas les unions
 * discriminées — cette structure simple reste donc lisible partout.
 */
export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

class RuleDataSchema {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  description!: string;

  @IsString()
  @IsIn([...LIFE_RULE_ICONS])
  icon!: string;
}

class SuggestedActionSchema {
  @IsIn([...SUGGESTED_ACTION_TYPES])
  type!: SuggestedActionType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  label!: string;

  @IsBoolean()
  applied!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  workoutId?: string;

  @IsOptional()
  @IsIn([...SUGGESTED_ACTION_DETAILS])
  details?: SuggestedActionDetail;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RuleDataSchema)
  ruleData?: RuleDataSchema;
}

class WeekWorkoutChangeSchema {
  @Matches(DATE_KEY_PATTERN)
  dateKey!: string;

  @IsOptional()
  @IsBoolean()
  isRestDay?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  category?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  duration!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  distance!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  targetPace?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  targetZoneLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  targetZoneBpm?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  aiAdjustmentNote?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  tags?: string[];
}

class CoachReplySchema {
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  replyText!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reformulatedIntent?: string;

  @IsOptional()
  @IsIn([...SAFETY_STATUSES])
  safetyStatus?: SafetyStatus;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SuggestedActionSchema)
  suggestedAction?: SuggestedActionSchema;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WeekWorkoutChangeSchema)
  recalculatedWeekWorkouts?: WeekWorkoutChangeSchema[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation / recalcul physiologique des zones cardiaques (RILES-035)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Les 5 zones d'entraînement en % de FCmax (bornes basses, bornes hautes).
 * Modèle 5-zones standard (Coggan / 80/20 running) :
 *   Z1 Récupération   50–60 %
 *   Z2 Endurance       60–70 %
 *   Z3 Tempo           70–80 %
 *   Z4 Seuil           80–90 %
 *   Z5 VO2max / Sprint 90–100 %
 */
export const HR_ZONE_DEFINITIONS: Array<{
  label: string;
  lowPct: number;
  highPct: number;
}> = [
  { label: "Zone 1", lowPct: 0.50, highPct: 0.60 },
  { label: "Zone 2", lowPct: 0.60, highPct: 0.70 },
  { label: "Zone 3", lowPct: 0.70, highPct: 0.80 },
  { label: "Zone 4", lowPct: 0.80, highPct: 0.90 },
  { label: "Zone 5", lowPct: 0.90, highPct: 1.00 },
];

/** Plage BPM calculée pour une zone (bornes arrondies). */
export interface HrZoneRange {
  label: string;
  low: number;
  high: number;
  /** Chaîne formatée prête à l'affichage, ex. "163–176 bpm". */
  bpmString: string;
}

/**
 * Calcule les 5 zones cardiaques à partir de la FCmax résolue de l'athlète.
 * Utilise `resolveMaxHeartRate` — jamais de constante codée en dur ici.
 */
export function computeHrZones(opts: {
  userHrMax?: number | null;
  observedMaxHr?: number | null;
  age?: number | null;
}): HrZoneRange[] {
  const { value: hrMax } = resolveMaxHeartRate(opts);
  return HR_ZONE_DEFINITIONS.map((z) => {
    const low = Math.round(hrMax * z.lowPct);
    const high = Math.round(hrMax * z.highPct);
    return {
      label: z.label,
      low,
      high,
      bpmString: `${low}–${high} bpm`,
    };
  });
}

/**
 * Vérifie si une plage BPM fournie par le LLM est cohérente avec la zone
 * annoncée pour cet athlète. La cohérence est définie par un chevauchement
 * d'au moins 50 % avec la plage physiologique attendue.
 *
 * @param label   - ex. `"Zone 4"`
 * @param bpmStr  - ex. `"163–176 bpm"` ou `"163-176 bpm"`
 * @param zones   - zones calculées via `computeHrZones`
 * @returns `true` si la plage est cohérente ou non parseable (on ne corrige
 *          que ce qu'on peut vérifier).
 */
export function isZoneBpmCoherent(
  label: string,
  bpmStr: string,
  zones: HrZoneRange[],
): boolean {
  const zone = zones.find(
    (z) => z.label.toLowerCase() === label.trim().toLowerCase(),
  );
  if (!zone) return true; // zone inconnue → on laisse passer sans corriger

  // Parse "163–176 bpm" ou "163-176 bpm" ou "163 bpm"
  const m = bpmStr.match(/(\d{2,3})\s*[–\-]\s*(\d{2,3})/);
  if (!m) return true; // format non reconnu → on laisse passer

  const providedLow = parseInt(m[1], 10);
  const providedHigh = parseInt(m[2], 10);

  // Chevauchement [max(pLow,zLow), min(pHigh,zHigh)] / taille de la zone physiologique
  const overlapLow = Math.max(providedLow, zone.low);
  const overlapHigh = Math.min(providedHigh, zone.high);
  const overlap = Math.max(0, overlapHigh - overlapLow);
  const zoneSize = zone.high - zone.low;
  if (zoneSize <= 0) return true;

  return overlap / zoneSize >= 0.5;
}

/**
 * Résultat de la validation physiologique d'un changement de séance.
 */
export interface ZoneValidationResult {
  targetZoneLabel: string | undefined;
  targetZoneBpm: string | undefined;
  /** `true` si `targetZoneBpm` a été recalculé (la valeur du LLM était
   * incohérente ou absente). `false` si la valeur fournie était correcte. */
  wasCorrected: boolean;
  /** Message de warning à logger quand `wasCorrected === true`. */
  warningMessage?: string;
}

/**
 * Valide et, si nécessaire, recalcule `targetZoneLabel` / `targetZoneBpm`
 * d'un changement de séance proposé par le LLM, à partir du vrai profil
 * physiologique de l'athlète.
 *
 * Règles appliquées (dans l'ordre) :
 * 1. Si `targetZoneLabel` est absent → rien à valider, on retourne tel quel.
 * 2. Si `targetZoneBpm` est absent ou vide → on le calcule depuis le profil.
 * 3. Si `targetZoneBpm` est présent mais incohérent (< 50 % de chevauchement
 *    avec la zone physiologique) → on le remplace par la vraie plage et on
 *    logue un warning discret.
 * 4. Si `targetZoneBpm` est cohérent → on le laisse tel quel.
 *
 * @param label     - valeur `targetZoneLabel` proposée par le LLM
 * @param bpmStr    - valeur `targetZoneBpm` proposée par le LLM (peut être undefined)
 * @param hrProfile - source FC max de l'athlète (transmise depuis le service)
 */
export function validateAndFixZoneBpm(
  label: string | undefined,
  bpmStr: string | undefined,
  hrProfile: { userHrMax?: number | null; observedMaxHr?: number | null; age?: number | null },
): ZoneValidationResult {
  if (!label) {
    return { targetZoneLabel: label, targetZoneBpm: bpmStr, wasCorrected: false };
  }

  const zones = computeHrZones(hrProfile);
  const zone = zones.find(
    (z) => z.label.toLowerCase() === label.trim().toLowerCase(),
  );

  if (!zone) {
    // Label non reconnu (ex: "Zone 3-4", valeur libre du LLM) → on laisse passer
    return { targetZoneLabel: label, targetZoneBpm: bpmStr, wasCorrected: false };
  }

  // Plage absente → calcul depuis le profil
  if (!bpmStr || !bpmStr.trim()) {
    return {
      targetZoneLabel: label,
      targetZoneBpm: zone.bpmString,
      wasCorrected: true,
      warningMessage: `targetZoneBpm absent pour ${label} → calculé depuis hrMax (${zone.bpmString})`,
    };
  }

  // Plage présente mais incohérente → remplacement
  if (!isZoneBpmCoherent(label, bpmStr, zones)) {
    return {
      targetZoneLabel: label,
      targetZoneBpm: zone.bpmString,
      wasCorrected: true,
      warningMessage: `targetZoneBpm incohérent pour ${label} (fourni: "${bpmStr}", profil: "${zone.bpmString}") → corrigé`,
    };
  }

  // Tout est cohérent
  return { targetZoneLabel: label, targetZoneBpm: bpmStr, wasCorrected: false };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenErrors(errors: ValidationError[], parentPath = ""): string[] {
  const messages: string[] = [];
  for (const error of errors) {
    const path = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    for (const message of Object.values(error.constraints ?? {})) {
      messages.push(`${path}: ${message}`);
    }
    if (error.children && error.children.length > 0) {
      messages.push(...flattenErrors(error.children, path));
    }
  }
  return messages;
}

function validateStrict<T extends object>(
  raw: unknown,
  schema: new () => T,
): T | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const instance = plainToInstance(schema, raw);
  const errors = validateSync(instance, STRICT_OPTIONS);
  return errors.length > 0 ? null : instance;
}

function toSuggestedAction(
  source: SuggestedActionSchema,
): ValidatedSuggestedAction {
  const action: ValidatedSuggestedAction = {
    type: source.type,
    label: source.label,
    applied: source.applied,
  };
  if (source.workoutId !== undefined) {
    action.workoutId = source.workoutId;
  }
  if (source.details !== undefined) {
    action.details = source.details;
  }
  if (source.ruleData !== undefined) {
    action.ruleData = {
      title: source.ruleData.title,
      description: source.ruleData.description,
      icon: source.ruleData.icon,
    };
  }
  return action;
}

function toWeekWorkoutChange(
  source: WeekWorkoutChangeSchema,
): ValidatedWeekWorkoutChange {
  const change: ValidatedWeekWorkoutChange = {
    dateKey: source.dateKey,
    title: source.title,
    duration: source.duration,
    distance: source.distance,
  };
  if (source.isRestDay !== undefined) {
    change.isRestDay = source.isRestDay;
  }
  if (source.category !== undefined) {
    change.category = source.category;
  }
  if (source.targetPace !== undefined) {
    change.targetPace = source.targetPace;
  }
  if (source.targetZoneLabel !== undefined) {
    change.targetZoneLabel = source.targetZoneLabel;
  }
  if (source.targetZoneBpm !== undefined) {
    change.targetZoneBpm = source.targetZoneBpm;
  }
  if (source.aiAdjustmentNote !== undefined) {
    change.aiAdjustmentNote = source.aiAdjustmentNote;
  }
  if (source.tags !== undefined) {
    change.tags = [...source.tags];
  }
  return change;
}

/**
 * Valide une sortie de coach déjà désérialisée (objet JSON du modèle).
 * Tout champ inconnu ou valeur hors schéma => rejet.
 */
export function validateCoachReplyOutput(
  raw: unknown,
): ValidationResult<ValidatedCoachReply> {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      errors: [`coachReply: objet JSON attendu mais reçu ${typeof raw}`],
    };
  }

  // RILES-011 fix : le LLM renvoie explicitement `null` pour les champs
  // optionnels absents (comme demandé dans le prompt system).
  // `@IsObject()` de class-validator rejette `null` (ce n'est pas un objet),
  // ce qui faisait échouer la validation et basculait systématiquement sur le
  // moteur hybride déterministe au lieu de retourner la réponse du LLM.
  // On normalise ici : tout champ à `null` dans l'objet brut est supprimé
  // pour qu'il soit traité comme absent (valeur `undefined`) par plainToInstance.
  const sanitized = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      ([, v]) => v !== null,
    ),
  );

  const instance = plainToInstance(CoachReplySchema, sanitized);
  const errors = validateSync(instance, STRICT_OPTIONS);
  if (errors.length > 0) {
    return { ok: false, errors: flattenErrors(errors) };
  }

  if (
    instance.recalculatedWeekWorkouts !== undefined &&
    instance.recalculatedWeekWorkouts.some((item) => !isPlainObject(item))
  ) {
    return {
      ok: false,
      errors: ["recalculatedWeekWorkouts: élément non objet"],
    };
  }

  const value: ValidatedCoachReply = {
    replyText: instance.replyText,
  };
  if (instance.reformulatedIntent !== undefined) {
    value.reformulatedIntent = instance.reformulatedIntent;
  }
  if (instance.safetyStatus !== undefined) {
    value.safetyStatus = instance.safetyStatus;
  }
  if (instance.suggestedAction !== undefined) {
    value.suggestedAction = toSuggestedAction(instance.suggestedAction);
  }
  if (instance.recalculatedWeekWorkouts !== undefined) {
    value.recalculatedWeekWorkouts =
      instance.recalculatedWeekWorkouts.map(toWeekWorkoutChange);
  }
  return { ok: true, value, errors: [] };
}

/**
 * Nettoie les éventuelles fences markdown puis valide la sortie du modèle.
 * JSON malformé => rejet explicite (aucune écriture possible en aval).
 */
export function parseCoachReplyModelJson(
  rawContent: string,
): ValidationResult<ValidatedCoachReply> {
  if (typeof rawContent !== "string" || rawContent.trim().length === 0) {
    return { ok: false, errors: ["coachReply: contenu vide"] };
  }
  const cleaned = rawContent
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`coachReply: JSON malformé (${message})`] };
  }
  return validateCoachReplyOutput(parsed);
}

/**
 * Valide une action suggérée par le modèle. Retourne `null` (aucune écriture,
 * aucune action exposée au client) si elle est absente ou hors schéma.
 */
export function sanitizeSuggestedAction(
  raw: unknown,
): ValidatedSuggestedAction | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const instance = validateStrict(raw, SuggestedActionSchema);
  return instance ? toSuggestedAction(instance) : null;
}

/**
 * Valide puis filtre les modifications de semaine proposées par le modèle.
 *
 * - `schemaErrors` non vide => AU MOINS UN élément est hors schéma : le lot
 *   entier est rejeté (aucune écriture), conformément à l'AC
 *   « out-of-schema model JSON is rejected and nothing is written » ;
 * - `droppedDateKeys` => éléments bien formés dont le `dateKey` n'appartient
 *   pas à la semaine autorisée de l'athlète (liste blanche) : écartés.
 */
export interface WeekChangeSanitization {
  changes: ValidatedWeekWorkoutChange[];
  schemaErrors: string[];
  droppedDateKeys: string[];
}

export function sanitizeWeekWorkoutChanges(
  raw: unknown,
  allowedDateKeys: Iterable<string>,
): WeekChangeSanitization {
  const allowed = new Set<string>(allowedDateKeys);

  if (raw === undefined || raw === null) {
    return { changes: [], schemaErrors: [], droppedDateKeys: [] };
  }
  if (!Array.isArray(raw)) {
    return {
      changes: [],
      schemaErrors: [
        `recalculatedWeekWorkouts: tableau attendu mais reçu ${typeof raw}`,
      ],
      droppedDateKeys: [],
    };
  }
  if (raw.length === 0) {
    return { changes: [], schemaErrors: [], droppedDateKeys: [] };
  }

  const validated: ValidatedWeekWorkoutChange[] = [];
  const schemaErrors: string[] = [];
  raw.forEach((item: unknown, index: number) => {
    const instance = validateStrict(item, WeekWorkoutChangeSchema);
    if (!instance) {
      schemaErrors.push(
        `recalculatedWeekWorkouts[${index}]: structure ou champs hors schéma`,
      );
      return;
    }
    validated.push(toWeekWorkoutChange(instance));
  });

  if (schemaErrors.length > 0) {
    return { changes: [], schemaErrors, droppedDateKeys: [] };
  }

  // Déduplication par dateKey : la dernière proposition écrase les précédentes
  // afin d'appliquer une seule écriture par séance.
  const byDateKey = new Map<string, ValidatedWeekWorkoutChange>();
  for (const change of validated) {
    byDateKey.set(change.dateKey, change);
  }

  const changes: ValidatedWeekWorkoutChange[] = [];
  const droppedDateKeys: string[] = [];
  for (const [dateKey, change] of byDateKey) {
    if (allowed.has(dateKey)) {
      changes.push(change);
    } else {
      droppedDateKeys.push(dateKey);
    }
  }

  return { changes, schemaErrors: [], droppedDateKeys };
}
