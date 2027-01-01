/**
 * Training-science core — pure domain functions (RILES-035 / issue #28).
 *
 * Boundaries: this module imports NOTHING from NestJS, Prisma, or the LLM
 * provider layer. No I/O, no `Date.now()`, no randomness — same inputs always
 * produce the same outputs, which is what makes the science falsifiable.
 */
import { getEasySinglePace } from "./paces";
import {
  GeneratedPlanWorkout,
  LifeRule,
  MultiWeekPlanResult,
  PeriodizationPlanInput,
  PeriodizedWeekMetrics,
  PlanCalendarSlot,
  TargetPaces,
} from "./types";

/**
 * Détecte les jours de la semaine verrouillés dans les LifeRules de l'utilisateur
 */
export function getLockedDayNamesFromRules(lifeRules: LifeRule[]): Set<string> {
  const lockedShortDays = new Set<string>();

  const mapDayToShort: Record<string, string> = {
    lundi: "Lun",
    mardi: "Mar",
    mercredi: "Mer",
    jeudi: "Jeu",
    vendredi: "Ven",
    samedi: "Sam",
    dimanche: "Dim",
  };

  for (const rule of lifeRules) {
    const text = `${rule.title || ""} ${rule.description || ""}`.toLowerCase();
    // Ignore les règles qui décrivent la date de la course ou un objectif positif (ex: "Course prévue le troisième samedi de février", "Sortie longue le dimanche")
    if (
      text.includes("échéance") ||
      text.includes("course prévue") ||
      text.includes("compétition") ||
      text.includes("sortie longue le")
    ) {
      continue;
    }

    const isBlockingConstraint =
      text.includes("bloqu") ||
      text.includes("indisponible") ||
      text.includes("aucune séance") ||
      text.includes("pas courir") ||
      text.includes("pas dispo") ||
      text.includes("jamais") ||
      text.includes("repos") ||
      text.includes("impossible") ||
      text.includes("sanctuaris") ||
      text.includes("occupé");

    if (!isBlockingConstraint) continue;

    for (const [fullDay, shortDay] of Object.entries(mapDayToShort)) {
      if (text.includes(fullDay)) {
        lockedShortDays.add(shortDay);
      }
    }
  }
  return lockedShortDays;
}

/**
 * Volume par défaut (km/sem) pour un athlète sans historique synchronisé —
 * documentation : moyenne des coureurs amateurs de l'app, aucun kilométrage
 * fabriqué (RILES-014 / RILES-024).
 */
export const DEFAULT_RECENT_WEEKLY_KM = 25;

/**
 * Démarrage adapté et progressif : ~82 % du volume récent de l'athlète
 * (moyenne des 4 dernières semaines) pour commencer en douceur.
 *
 * RILES-024 : plus de clamp absolu 18–30 km/sem — le démarrage est
 * **proportionné à l'athlète** (un débutant à 20 km/sem démarre à ~16 km,
 * un coureur à 60 km/sem démarre à ~49 km, pas à 30). Sans historique, on
 * retombe sur `DEFAULT_RECENT_WEEKLY_KM` (documenté, pas un chiffre fabriqué
 * au hasard).
 */
export function deriveStartWeeklyKm(baseRecentKm: number): number {
  const base =
    baseRecentKm && baseRecentKm > 0 ? baseRecentKm : DEFAULT_RECENT_WEEKLY_KM;
  return Math.max(5, Math.round(base * 0.82));
}

/**
 * Modèle physiologique de périodisation 3:1 (RILES-024).
 *
 * - `peakVolume(cycle) = start × 1.21 × 1.10^cycle` : la progression de pic à
 *   pic est bornée à +10 % par cycle de 4 semaines (règle des 10 %,
 *   RILES-023) — l'ancien facteur 1.15 par cycle sautait la garde-fou.
 * - Le socle du cycle suivant (×0.94 du pic précédent) est une **régression
 *   planifiée d'assimilation** (le deload de fin de bloc), pas une régression
 *   de programme : le pic est régulièrement dépassé dès la semaine 2 du cycle.
 * - Dans un cycle : +0 %, +10 %, +21 % puis deload −22 % (3:1).
 */
export function computePeriodizedWeekMetrics(
  weekIndex: number,
  totalWeeks: number,
  startWeeklyKm: number,
): PeriodizedWeekMetrics {
  const isTapering = weekIndex >= totalWeeks - 2 && totalWeeks >= 8;
  if (isTapering) {
    const peakCycleIdx = Math.floor((totalWeeks - 3) / 4);
    const peakVolume = Math.round(
      startWeeklyKm * 1.21 * Math.pow(1.1, peakCycleIdx),
    );
    const taperRatio = weekIndex === totalWeeks - 1 ? 0.55 : 0.75;
    return {
      targetKm: Math.round(peakVolume * taperRatio),
      isDeload: false,
      isTaper: true,
      phaseLabel: "Affûtage",
    };
  }

  const cycleIndex = Math.floor(weekIndex / 4);
  const posInCycle = weekIndex % 4; // 0, 1, 2 = montée ; 3 = deload

  const cycleBase = startWeeklyKm * Math.pow(1.1, cycleIndex);

  if (posInCycle === 0) {
    return {
      targetKm: Math.round(cycleBase),
      isDeload: false,
      isTaper: false,
      phaseLabel: cycleIndex === 0 ? "Socle Aérobie" : "Développement Seuil",
    };
  } else if (posInCycle === 1) {
    return {
      targetKm: Math.round(cycleBase * 1.1), // +10%
      isDeload: false,
      isTaper: false,
      phaseLabel: "Montée de Charge (+10 %)",
    };
  } else if (posInCycle === 2) {
    return {
      targetKm: Math.round(cycleBase * 1.21), // +10% supplémentaire
      isDeload: false,
      isTaper: false,
      phaseLabel: "Pic de Bloc (+10 %)",
    };
  } else {
    return {
      targetKm: Math.round(cycleBase * 1.21 * 0.78), // Deload -22%
      isDeload: true,
      isTaper: false,
      phaseLabel: "Assimilation (Deload -22 %)",
    };
  }
}

export function buildDistinctWeekIndex(
  slots: PlanCalendarSlot[],
): Map<string, number> {
  const distinctWeekMap = new Map<string, number>();
  slots.forEach((s) => {
    const key = `${s.year}-${s.weekNumber}`;
    if (!distinctWeekMap.has(key)) {
      distinctWeekMap.set(key, distinctWeekMap.size);
    }
  });
  return distinctWeekMap;
}

/**
 * Calcule la durée réelle d'un bloc d'intervalles (reps × repMins + récup).
 * Ex : 4 × 8 min avec 2 min de récup = 4×8 + 3×2 = 38 min.
 * Retourne la chaîne formatée "XX min".
 */
export function computeIntervalBlockDuration(
  reps: number,
  repMins: number,
  recoveryMins = 2,
): string {
  const totalMin = reps * repMins + Math.max(0, reps - 1) * recoveryMins;
  return `${totalMin} min`;
}

/**
 * Construit les blocs d'effort par défaut selon la catégorie de séance.
 *
 * - Sortie continue (EF, Sortie Longue) → 1 bloc unique cohérent.
 * - Renforcement / Mobilité → 1 bloc unique.
 * - Séance qualitative (Seuil, Spécifique, VMA) → 3 blocs (chauf + bloc + retour).
 *   La durée du bloc central est calculée depuis reps × repMins, pas un 25 min fixe.
 */
export function buildDefaultEffortBlocks(
  category: string,
  raw: any,
  isQuality: boolean,
): Array<{
  title: string;
  durationLabel: string;
  type: "warmup" | "threshold" | "cooldown" | "interval" | "recovery";
  flexRatio: number;
}> {
  const isStrengthOrMobility =
    category.includes("RENFORCEMENT") || category.includes("MOBILITÉ");

  // Sortie continue (Endurance Fondamentale, Sortie Longue) : un seul bloc
  if (!isQuality && !isStrengthOrMobility) {
    const dur = raw?.duration || "45 min";
    return [
      {
        title: "Endurance Z2",
        durationLabel: dur,
        type: "interval",
        flexRatio: 1,
      },
    ];
  }

  // Renforcement / Mobilité : un seul bloc
  if (isStrengthOrMobility) {
    const dur = raw?.duration || "35 min";
    return [
      {
        title: "Travail ciblé",
        durationLabel: dur,
        type: "recovery",
        flexRatio: 1,
      },
    ];
  }

  // Séances qualitatives : 3 blocs avec durée réelle du bloc central
  // Extrait reps & repMins du titre si présents (ex: "4 × 8 min")
  const title = raw?.title || "";
  const repMatch = title.match(/(\d+)\s*[×x]\s*(\d+)\s*min/i);
  const reps = repMatch ? parseInt(repMatch[1], 10) : 3;
  const repMins = repMatch ? parseInt(repMatch[2], 10) : 8;
  const blockDuration = computeIntervalBlockDuration(reps, repMins, 2);

  const isSeuil = category.includes("SEUIL") || category.includes("QUALITATIVE");
  const isVma = category.includes("VMA") || category.includes("INTERVAL");

  return [
    {
      title: "Échauffement",
      durationLabel: "15 min",
      type: "warmup",
      flexRatio: 1,
    },
    {
      title: isSeuil ? "Bloc Seuil" : isVma ? "Bloc VMA" : "Bloc Spécifique",
      durationLabel: blockDuration,
      type: "threshold",
      flexRatio: Math.max(1.5, (reps * repMins) / 10),
    },
    {
      title: "Retour au calme",
      durationLabel: "10 min",
      type: "cooldown",
      flexRatio: 0.7,
    },
  ];
}

export function normalizeGeneratedWorkout(
  slot: PlanCalendarSlot,
  raw: any,
  lockedDays: Set<string>,
  paces: TargetPaces,
): GeneratedPlanWorkout {
  const isLockedByRule = lockedDays.has(slot.dayName);
  const isRest = isLockedByRule || Boolean(raw?.isRestDay);

  if (isRest) {
    return {
      ...slot,
      timeLabel: "Jour de repos",
      isRestDay: true,
      category: "RÉCUPÉRATION & ASSIMILATION",
      title: isLockedByRule
        ? `Jour de repos (${slot.dayName})`
        : raw?.title || "Jour de repos",
      duration: "—",
      distance: "0 km",
      targetPace: "—",
      targetZoneLabel: "Zone 1",
      targetZoneBpm: "< 110 bpm",
      targetZoneSegments: [{ color: "#93C5FD", flex: 1 }],
      pinPositionPercent: 10,
      effortBlocks: [
        {
          title: "Repos",
          durationLabel: "Journée complète",
          type: "recovery",
          flexRatio: 1,
        },
      ],
      tags: isLockedByRule
        ? ["Contrainte respectée", "Repos"]
        : ["Récupération", "Hydratation"],
      aiAdjustmentNote: isLockedByRule
        ? `Contrainte appliquée : aucune séance programmée le ${slot.dayName.toLowerCase()}.`
        : raw?.aiAdjustmentNote ||
          "Journée d'assimilation physiologique pour consolider tes progrès.",
      tss: 0,
    };
  }

  const { pace: easySinglePace } = getEasySinglePace(paces);
  const category = raw?.category || "ENDURANCE FONDAMENTALE";
  const isQuality =
    category.includes("QUALITATIVE") ||
    category.includes("SEUIL") ||
    category.includes("SPÉCIFIQUE");

  const allowedSports = new Set(["running", "cycling", "swimming"]);
  const rawSport =
    typeof raw?.sportType === "string" ? raw.sportType.toLowerCase() : "";
  const explicitSport = allowedSports.has(rawSport) ? rawSport : undefined;

  return {
    ...slot,
    timeLabel: raw?.timeLabel || "18:30",
    isRestDay: false,
    ...(explicitSport ? { sportType: explicitSport } : {}),
    category,
    title: raw?.title || "Footing Endurance Fondamentale",
    duration: raw?.duration || "45 min",
    distance: raw?.distance || "8,0 km",
    targetPace:
      raw?.targetPace || (isQuality ? paces.thresholdPaceZ4 : easySinglePace),
    targetZoneLabel:
      raw?.targetZoneLabel || (isQuality ? "Zone 4" : "Zone 2"),
    targetZoneBpm:
      raw?.targetZoneBpm || (isQuality ? "163–173 bpm" : "135–148 bpm"),
    targetZoneSegments: isQuality
      ? [
          { color: "#93C5FD", flex: 0.8 },   // Z1-Z2 (échauffement)
          { color: "#FBBF24", flex: 1.5 },   // Z3
          { color: "#FC4C02", flex: 2.5 },   // Z4 (seuil — dominant)
        ]
      : [
          { color: "#93C5FD", flex: 2 },
          { color: "#34D399", flex: 4 },
          { color: "#FBBF24", flex: 1 },
        ],
    pinPositionPercent: raw?.pinPositionPercent ?? (isQuality ? 72 : 38),
    effortBlocks:
      Array.isArray(raw?.effortBlocks) && raw.effortBlocks.length > 0
        ? raw.effortBlocks
        : buildDefaultEffortBlocks(category, raw, isQuality),
    tags:
      Array.isArray(raw?.tags) && raw.tags.length > 0
        ? raw.tags
        : [
            raw?.distance || "8,0 km",
            `Allure : ${raw?.targetPace || easySinglePace}`,
            raw?.targetZoneLabel || "Zone 2",
          ],
    aiAdjustmentNote:
      raw?.aiAdjustmentNote ||
      `Séance calibrée sur tes vraies allures récentes (${isQuality ? paces.thresholdPaceZ4 : easySinglePace}).`,
    tss: raw?.tss ?? (isQuality ? 68 : 42),
  };
}

export function generatePeriodizedMultiWeekFallback(
  input: PeriodizationPlanInput,
  lockedDays: Set<string>,
  paces: TargetPaces,
  modelName: string,
): MultiWeekPlanResult {
  const { pace: easySinglePace } = getEasySinglePace(paces);
  const slots: any[] = input.calendarSlots || [];

  // Indexation chronologique des semaines uniques (gère l'enjambement d'années)
  const distinctWeekMap = buildDistinctWeekIndex(slots);
  const totalWeeks = Math.max(1, distinctWeekMap.size);

  const baseRecentKm =
    input.sixMonthsStravaSummary?.recent4WeeksAvgKm ||
    input.physiologicalState?.recentWeeklyKm ||
    DEFAULT_RECENT_WEEKLY_KM;
  // Démarrage adapté et progressif : ~80-85% du volume habituel pour commencer en douceur
  // Si habitué à 25-30 km, on démarre à ~22-24 km (pas à 40 km d'entrée de jeu, ni à un niveau ridicule)
  const startWeeklyKm = deriveStartWeeklyKm(baseRecentKm);

  const workouts = slots.map((slot) => {
    const key = `${slot.year}-${slot.weekNumber}`;
    const weekIndex = distinctWeekMap.get(key) || 0;
    const { targetKm, isDeload, isTaper } = computePeriodizedWeekMetrics(
      weekIndex,
      totalWeeks,
      startWeeklyKm,
    );

    if (lockedDays.has(slot.dayName)) {
      return normalizeGeneratedWorkout(
        slot,
        { isRestDay: true },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Lun") {
      // Footing Z2 : ~22% du volume hebdo — sortie continue, 1 seul bloc
      const distNum = Math.max(4.0, Number((targetKm * 0.22).toFixed(1)));
      const dist = distNum.toFixed(1).replace(".", ",");
      const dur = Math.round(distNum * 5.8);
      return normalizeGeneratedWorkout(
        slot,
        {
          timeLabel: "18:00",
          isRestDay: false,
          category: "ENDURANCE FONDAMENTALE",
          title: isDeload
            ? `Footing Régénération Z2 (${dist} km)`
            : `Footing Fondamental Z2 (${dist} km)`,
          duration: `${dur} min`,
          distance: `${dist} km`,
          targetPace: easySinglePace,
          targetZoneLabel: "Zone 2",
          targetZoneBpm: "134–146 bpm",
          pinPositionPercent: 35,
          effortBlocks: [
            {
              title: "Endurance Z2",
              durationLabel: `${dur} min`,
              type: "interval" as const,
              flexRatio: 1,
            },
          ],
          tags: [`${dist} km`, `Allure : ${easySinglePace}`, "Zone 2"],
          aiAdjustmentNote: isDeload
            ? "Semaine d'assimilation : footing léger pour régénérer les fibres musculaires."
            : `Séance aérobie calibrée sur ton socle (volume hebdo visé : ${targetKm} km).`,
          tss: Math.round(distNum * 5.2),
        },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Mar") {
      return normalizeGeneratedWorkout(
        slot,
        {
          timeLabel: "18:30",
          isRestDay: false,
          category: "RENFORCEMENT & MOBILITÉ",
          title: "Gainage, Proprioception & Prévention Mollets",
          duration: "35 min",
          distance: "0 km",
          targetPace: "—",
          targetZoneLabel: "Zone 1–2",
          targetZoneBpm: "110–132 bpm",
          pinPositionPercent: 25,
          tags: ["35 min", "Prévention blessure", "Zone 1"],
          aiAdjustmentNote:
            "Renforcement ciblé pour absorber la montée de charge sans fatigue tendineuse.",
          tss: 22,
        },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Mer") {
      // Seuil Z4 : ~26% du volume hebdo
      const distNum = Math.max(5.0, Number((targetKm * 0.26).toFixed(1)));
      const dist = distNum.toFixed(1).replace(".", ",");
      const reps = isDeload ? 2 : Math.min(4, 2 + Math.floor(weekIndex / 3));
      const repMins = isDeload ? 6 : 8;
      // Durée totale = échauffement 15 min + bloc (reps×repMins + récup) + retour 10 min
      const blockDur = reps * repMins + Math.max(0, reps - 1) * 2;
      const totalDurMin = 15 + blockDur + 10;
      return normalizeGeneratedWorkout(
        slot,
        {
          timeLabel: "18:30",
          isRestDay: false,
          category: "SÉANCE QUALITATIVE",
          title: isDeload
            ? `Rappel Seuil Allégé ${reps} × ${repMins} min (${dist} km)`
            : `Séance Seuil ${reps} × ${repMins} min (${dist} km)`,
          duration: `${totalDurMin} min`,
          distance: `${dist} km`,
          targetPace: paces.thresholdPaceZ4,
          targetZoneLabel: "Zone 4",
          targetZoneBpm: "163–173 bpm",
          pinPositionPercent: 72,
          tags: [`${dist} km`, `Seuil : ${paces.thresholdPaceZ4}`, "Zone 4"],
          effortBlocks: [
            {
              title: "Échauffement",
              durationLabel: "15 min",
              type: "warmup" as const,
              flexRatio: 1,
            },
            {
              title: `Bloc Seuil ${reps} × ${repMins} min`,
              durationLabel: `${blockDur} min`,
              type: "threshold" as const,
              flexRatio: Math.max(1.5, blockDur / 10),
            },
            {
              title: "Retour au calme",
              durationLabel: "10 min",
              type: "cooldown" as const,
              flexRatio: 0.7,
            },
          ],
          aiAdjustmentNote: isDeload
            ? "Volume et fractions allégés pour assimiler sans accumuler de fatigue."
            : `Séance clé au seuil (${paces.thresholdPaceZ4}) pour repousser l'acidose lactique.`,
          tss: Math.round(distNum * 6.5),
        },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Jeu") {
      return normalizeGeneratedWorkout(
        slot,
        { isRestDay: true },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Ven") {
      // Allure Spécifique Marathon Z3 : ~18% du volume hebdo
      const distNum = Math.max(4.0, Number((targetKm * 0.18).toFixed(1)));
      const dist = distNum.toFixed(1).replace(".", ",");
      return normalizeGeneratedWorkout(
        slot,
        {
          timeLabel: "12:30",
          isRestDay: false,
          category: "ALLURE SPÉCIFIQUE",
          title: isTaper
            ? `Footing d'Affûtage & Lignes Droites (${dist} km)`
            : `Footing Progressif & Allure Cible (${dist} km)`,
          duration: `${Math.round(distNum * 5.7)} min`,
          distance: `${dist} km`,
          targetPace: paces.marathonPaceZ3,
          targetZoneLabel: "Zone 3",
          targetZoneBpm: "150–162 bpm",
          pinPositionPercent: 56,
          tags: [`${dist} km`, `Allure : ${paces.marathonPaceZ3}`, "Zone 3"],
          aiAdjustmentNote: isTaper
            ? "Maintien du tonus neuro-musculaire sans entamer les réserves."
            : "Travail d'économie de course à allure cible avant la sortie longue.",
          tss: Math.round(distNum * 5.5),
        },
        lockedDays,
        paces,
      );
    }

    if (slot.dayName === "Sam") {
      // Sortie Longue Z2 : ~34% du volume hebdo — sortie continue, 1 seul bloc
      const distNum = Math.max(7.0, Number((targetKm * 0.34).toFixed(1)));
      const dist = distNum.toFixed(1).replace(".", ",");
      const mins = Math.round(distNum * 5.9);
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      const durLabel = h > 0 ? `${h}h${String(m).padStart(2, "0")}` : `${mins} min`;
      return normalizeGeneratedWorkout(
        slot,
        {
          timeLabel: "09:00",
          isRestDay: false,
          category: "SORTIE LONGUE",
          title: isDeload
            ? `Sortie Longue d'Assimilation (${dist} km)`
            : `Sortie Longue Progressive (${dist} km)`,
          duration: durLabel,
          distance: `${dist} km`,
          targetPace: easySinglePace,
          targetZoneLabel: "Zone 2",
          targetZoneBpm: "136–150 bpm",
          pinPositionPercent: 45,
          effortBlocks: [
            {
              title: "Sortie Longue Z2",
              durationLabel: durLabel,
              type: "interval" as const,
              flexRatio: 1,
            },
          ],
          tags: [`${dist} km`, `Endurance : ${easySinglePace}`, "Zone 2"],
          aiAdjustmentNote: isDeload
            ? "Volume réduit de ~22 % : assimilation physiologique et surcompensation."
            : `Sortie pilier du week-end (+10 % hebdo respecté, volume cible : ${targetKm} km).`,
          tss: Math.round(distNum * 5.8),
        },
        lockedDays,
        paces,
      );
    }

    return normalizeGeneratedWorkout(
      slot,
      {
        isRestDay: true,
        title: "Repos complet & Bilan de Semaine",
      },
      lockedDays,
      paces,
    );
  });

  const lockedInfo =
    lockedDays.size > 0
      ? `Tes jours réservés (${Array.from(lockedDays).join(", ")}) sont programmés en repos selon tes contraintes.`
      : "Tes règles de vie sont intégrées sur chaque semaine.";

  const strava6m = input.sixMonthsStravaSummary;
  const stravaContextNote = strava6m
    ? `Basé sur tes 6 derniers mois Strava (${strava6m.totalActivities} séances • ${strava6m.totalDistanceKm} km cumulés • ${strava6m.recent4WeeksAvgKm} km/sem sur le dernier mois • sortie longue max ${strava6m.longestRunKm} km). `
    : "";

  return {
    planSummary: `Plan multi-semaines (${distinctWeekMap.size} semaines) généré pour « ${input.userProfile.activeGoalTitle} (${input.userProfile.activeGoalTarget}) ». ${stravaContextNote}Allures calibrées sur tes vraies séances & FC (Z2 : ${paces.easyPaceZ2}, Seuil : ${paces.thresholdPaceZ4}). ${lockedInfo}`,
    modelUsed: `${modelName}-periodized-engine`,
    workouts,
  };
}
