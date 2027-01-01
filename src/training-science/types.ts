/**
 * Domain types for the training-science core (RILES-035).
 *
 * Structurally compatible with the LLM DTOs (src/modules/llm/dto/llm.dto.ts)
 * but deliberately NOT imported from there: the core must stay free of
 * NestJS / provider-layer dependencies.
 */

/** Pace (sec/km) + heart-rate metrics of one performed running session. */
export interface RecentSessionMetric {
  avgPaceSecPerKm: number;
  avgHeartRate?: number;
  maxHeartRate?: number;
  distanceKm?: number;
}

/** Subset of the athlete training context read by the pace engine. */
export interface AthleteTrainingContext {
  /**
   * FC max renseignée explicitement par l'utilisateur (source prioritaire 1).
   * Correspond à `User.hrMax` en base. Préférer cette valeur à toute autre.
   */
  hrMax?: number;
  /**
   * FC max observée sur un effort maximal récent (source prioritaire 2).
   * Distinct de `hrMax` : peut changer d'une séance à l'autre. N'est pas
   * utilisé pour le TSS (RILES-021) mais peut calibrer les zones cardiaques.
   */
  observedMaxHr?: number;
  /**
   * Âge de l'athlète (années). Utilisé uniquement si `hrMax` et
   * `observedMaxHr` sont absents, via la formule Tanaka (208 − 0.7 × age).
   */
  age?: number;
  importedThresholdPaceSecPerKm?: number;
  importedEasyPaceSecPerKm?: number;
  recentSessions?: RecentSessionMetric[];
}

/** Physiological training paces (strings in /km) used across plan generation. */
export interface TargetPaces {
  easyPaceZ2: string;
  marathonPaceZ3: string;
  thresholdPaceZ4: string;
  intervalPaceZ5: string;
  targetRacePace: string;
  calibrationSource?: "watch_zones" | "recent_sessions_hr" | "default_baseline";
}

/** Prisma workout columns read when converting workouts to session metrics. */
export interface SessionWorkoutSource {
  actualPace?: string | null;
  actualAvgHeartRate?: number | null;
  actualMaxHeartRate?: number | null;
  actualDistanceKm?: number | null;
  targetPace?: string | null;
  targetZoneBpm?: string | null;
  distance?: string | null;
  isRestDay?: boolean;
  isCommute?: boolean;
  sportType?: string | null;
}

/** Object form of computeSessionTss. */
export interface SessionTssInput {
  durationSec: number;
  distanceKm?: number;
  avgHeartRate?: number;
  /** Session-observed max HR. Kept for context only — it is NOT the
   * athlete's physiological HRmax (RILES-021). */
  maxHeartRate?: number;
  /** The athlete's own max heart rate (User.hrMax). When absent, the
   * documented default estimate is used. */
  hrMax?: number;
  /** RPE rating 1–10 of the session (sRPE path, RILES-027). */
  rpe?: number;
  /** Pre-computed session-RPE load (rating × durationMin, RILES-027). */
  srpe?: number;
}

/** Object form of updateBanisterLoad. */
export interface BanisterLoadInput {
  previousAtl: number;
  previousCtl: number;
  todayTss: number;
  sleepScore?: number;
  hrvStatus?: string;
}

/** Banister impulse-response output: ATL / CTL / TSB / readiness. */
export interface BanisterLoadResult {
  atlFatigue: number;
  ctlFitness: number;
  tsbForm: number;
  readinessScore: number;
}

/** Output of a daily Banister replay (RILES-020): how many calendar days
 * were stepped, in addition to the final physiological state. */
export interface BanisterReplayResult extends BanisterLoadResult {
  steps: number;
}

/** One day's total training load (sum of session TSS) for the daily replay. */
export interface DailyTssEntry {
  dateKey: string; // "YYYY-MM-DD"
  tss: number;
}

/** Life rule entry used to lock training days. */
export interface LifeRule {
  title: string;
  description: string;
}

/** One calendar slot of a multi-week plan (mirrors CalendarDaySlotDto). */
export interface PlanCalendarSlot {
  dateKey: string;
  dayName: string;
  dayNumber: number;
  month: number;
  year: number;
  weekNumber: number;
  fullDateLabel: string;
}

/** Normalized workout item produced by plan generation. */
export interface GeneratedPlanWorkout extends PlanCalendarSlot {
  timeLabel: string;
  isRestDay: boolean;
  sportType?: string;
  category: string;
  title: string;
  duration: string;
  distance: string;
  targetPace: string;
  targetZoneLabel: string;
  targetZoneBpm: string;
  targetZoneSegments: Array<{ color: string; flex: number }>;
  pinPositionPercent: number;
  effortBlocks: Array<{
    title: string;
    durationLabel: string;
    type: "warmup" | "threshold" | "cooldown" | "interval" | "recovery";
    flexRatio: number;
  }>;
  tags: string[];
  aiAdjustmentNote: string;
  tss: number;
}

/** Weekly volume metrics produced by the 3:1 periodization model. */
export interface PeriodizedWeekMetrics {
  targetKm: number;
  isDeload: boolean;
  isTaper: boolean;
  phaseLabel: string;
}

/** Input consumed by the deterministic periodized fallback generator. */
export interface PeriodizationPlanInput {
  userProfile: {
    activeGoalTitle: string;
    activeGoalTarget: string;
    [key: string]: any;
  };
  physiologicalState?: { recentWeeklyKm?: number; [key: string]: any };
  sixMonthsStravaSummary?: {
    totalActivities: number;
    totalDistanceKm: number;
    recent4WeeksAvgKm: number;
    longestRunKm: number;
    [key: string]: any;
  };
  calendarSlots: PlanCalendarSlot[];
  [key: string]: any;
}

/** Result of a plan generation (LLM or deterministic fallback). */
export interface MultiWeekPlanResult {
  planSummary: string;
  modelUsed: string;
  workouts: GeneratedPlanWorkout[];
}
