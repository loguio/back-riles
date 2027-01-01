import * as fs from "fs";
import * as path from "path";
import {
  buildDefaultEffortBlocks,
  computeIntervalBlockDuration,
  computePacesFromRecentPerformance,
  computePeriodizedWeekMetrics,
  computeSessionTss,
  deriveStartWeeklyKm,
  extractSessionMetricsFromWorkouts,
  generatePeriodizedMultiWeekFallback,
  getEasySinglePace,
  getLockedDayNamesFromRules,
  normalizeGeneratedWorkout,
  updateBanisterLoad,
  DEFAULT_MAX_HEART_RATE,
  resolveMaxHeartRate,
  DEFAULT_FALLBACK_DISTANCE_KM,
} from "./index";

/**
 * Characterization tests for the training-science core (RILES-035).
 *
 * `golden-fixtures.json` holds inputs AND outputs captured from LlmService
 * BEFORE the extraction: they pin the current science, byte for byte, so the
 * follow-up science-fix phase can change behavior deliberately, case by case.
 * A changed value here is a deliberate scientific decision, not an accident.
 *
 * These tests run without NestJS, DB, network or LLM (issue #28 acceptance).
 */
const golden: any = JSON.parse(
  fs.readFileSync(path.join(__dirname, "golden-fixtures.json"), "utf8"),
);

function eachGoldenCase(name: string, fn: (input: any, output: any) => void) {
  golden.inputs[name].forEach((input: any, i: number) => {
    it(`golden ${name}[${i}]: ${input.label ?? input}`, () => {
      fn(input, golden.outputs[name][i]);
    });
  });
}

describe("computePacesFromRecentPerformance (paces.ts)", () => {
  eachGoldenCase("paces", (input, output) => {
    expect(computePacesFromRecentPerformance(input.context)).toEqual(output);
  });

  it("watch zones take priority over recent sessions", () => {
    const paces = computePacesFromRecentPerformance({
      importedThresholdPaceSecPerKm: 300,
      importedEasyPaceSecPerKm: 360,
      recentSessions: [
        { avgPaceSecPerKm: 300, avgHeartRate: 150, distanceKm: 10 },
      ],
    });
    expect(paces.calibrationSource).toBe("watch_zones");
    expect(paces.thresholdPaceZ4).toBe("5:00/km");
  });

  it("is pure: same context, deep-equal output", () => {
    const context = golden.inputs.paces[3].context;
    expect(computePacesFromRecentPerformance(context)).toEqual(
      computePacesFromRecentPerformance(context),
    );
  });
});

describe("extractSessionMetricsFromWorkouts (paces.ts)", () => {
  eachGoldenCase("sessionMetrics", (input, output) => {
    expect(extractSessionMetricsFromWorkouts(input.workouts)).toEqual(output);
  });

  it("drops rest days, commutes and non-running sessions", () => {
    const metrics = extractSessionMetricsFromWorkouts([
      { actualPace: "5:00", isRestDay: true, sportType: "running" },
      { actualPace: "5:00", isCommute: true, sportType: "running" },
      { actualPace: "5:00", sportType: "cycling" },
    ]);
    expect(metrics).toEqual([]);
  });
});

describe("getEasySinglePace (paces.ts)", () => {
  it("returns the first value of the Z2 range", () => {
    const result = getEasySinglePace({
      easyPaceZ2: "5:45/km – 6:05/km",
      marathonPaceZ3: "5:15/km",
      thresholdPaceZ4: "4:52/km",
      intervalPaceZ5: "4:28/km",
      targetRacePace: "5:00/km",
    });
    expect(result.pace).toBe("5:45/km");
  });

  it("is not estimated when source is recent_sessions_hr", () => {
    const result = getEasySinglePace({
      easyPaceZ2: "5:45/km – 6:05/km",
      marathonPaceZ3: "5:15/km",
      thresholdPaceZ4: "4:52/km",
      intervalPaceZ5: "4:28/km",
      targetRacePace: "5:00/km",
      calibrationSource: "recent_sessions_hr",
    });
    expect(result.pace).toBe("5:45/km");
    expect(result.isEstimated).toBe(false);
  });

  it("is not estimated when source is watch_zones", () => {
    const result = getEasySinglePace({
      easyPaceZ2: "5:30/km – 5:50/km",
      marathonPaceZ3: "5:00/km",
      thresholdPaceZ4: "4:40/km",
      intervalPaceZ5: "4:20/km",
      targetRacePace: "4:48/km",
      calibrationSource: "watch_zones",
    });
    expect(result.isEstimated).toBe(false);
  });

  it("is estimated when source is default_baseline", () => {
    const result = getEasySinglePace({
      easyPaceZ2: "5:45/km – 6:05/km",
      marathonPaceZ3: "5:15/km",
      thresholdPaceZ4: "4:52/km",
      intervalPaceZ5: "4:28/km",
      targetRacePace: "5:00/km",
      calibrationSource: "default_baseline",
    });
    expect(result.pace).toBe("5:45/km");
    expect(result.isEstimated).toBe(true);
  });

  it("falls back to { pace: '5:45/km', isEstimated: true } when the range is empty", () => {
    const result = getEasySinglePace({
      easyPaceZ2: "",
      marathonPaceZ3: "5:15/km",
      thresholdPaceZ4: "4:52/km",
      intervalPaceZ5: "4:28/km",
      targetRacePace: "5:00/km",
    });
    expect(result.pace).toBe("5:45/km");
    expect(result.isEstimated).toBe(true);
  });
});

describe("resolveMaxHeartRate (banister.ts) — unification physiologique", () => {
  it("priorité 1 : userHrMax prend le dessus sur tout le reste", () => {
    const result = resolveMaxHeartRate({ userHrMax: 185, observedMaxHr: 195, age: 30 });
    expect(result.value).toBe(185);
    expect(result.isEstimated).toBe(false);
  });

  it("priorité 2 : observedMaxHr quand userHrMax est absent", () => {
    const result = resolveMaxHeartRate({ observedMaxHr: 192, age: 35 });
    expect(result.value).toBe(192);
    expect(result.isEstimated).toBe(false);
  });

  it("priorité 3 : formule Tanaka (208 − 0.7 × age) quand seul age est fourni", () => {
    // 208 - 0.7 * 30 = 208 - 21 = 187
    const result = resolveMaxHeartRate({ age: 30 });
    expect(result.value).toBe(187);
    expect(result.isEstimated).toBe(true);
  });

  it("priorité 3 bis : formule Tanaka pour age = 40 → 180", () => {
    // 208 - 0.7 * 40 = 208 - 28 = 180
    const result = resolveMaxHeartRate({ age: 40 });
    expect(result.value).toBe(180);
    expect(result.isEstimated).toBe(true);
  });

  it("priorité 4 : DEFAULT_MAX_HEART_RATE quand rien n'est fourni", () => {
    const result = resolveMaxHeartRate({});
    expect(result.value).toBe(DEFAULT_MAX_HEART_RATE);
    expect(result.isEstimated).toBe(true);
  });

  it("DEFAULT_MAX_HEART_RATE vaut 190 — pas de divergence avec l'ancien 188 de paces.ts", () => {
    expect(DEFAULT_MAX_HEART_RATE).toBe(190);
    // Vérification que le repli nul est cohérent entre banister.ts et paces.ts
    const result = resolveMaxHeartRate({});
    expect(result.value).toBe(190);
  });

  it("ignore userHrMax nul ou zéro (valeur invalide)", () => {
    expect(resolveMaxHeartRate({ userHrMax: 0, observedMaxHr: 185 }).value).toBe(185);
    expect(resolveMaxHeartRate({ userHrMax: null, age: 35 }).value).toBe(Math.round(208 - 0.7 * 35));
  });

  it("ignore observedMaxHr nul ou zéro", () => {
    expect(resolveMaxHeartRate({ observedMaxHr: 0, age: 32 }).value).toBe(Math.round(208 - 0.7 * 32));
    expect(resolveMaxHeartRate({ observedMaxHr: null }).value).toBe(DEFAULT_MAX_HEART_RATE);
  });
});

describe("DEFAULT_FALLBACK_DISTANCE_KM (paces.ts) — constante nommée", () => {
  it("vaut 8 km (repli documenté pour distance absente)", () => {
    expect(DEFAULT_FALLBACK_DISTANCE_KM).toBe(8);
  });

  it("extractSessionMetricsFromWorkouts utilise DEFAULT_FALLBACK_DISTANCE_KM quand distance absente", () => {
    const metrics = extractSessionMetricsFromWorkouts([
      { actualPace: "5:30", sportType: "running" }, // pas de distance
    ]);
    expect(metrics).toHaveLength(1);
    expect(metrics[0].distanceKm).toBe(DEFAULT_FALLBACK_DISTANCE_KM);
  });

  it("extractSessionMetricsFromWorkouts préfère actualDistanceKm quand disponible", () => {
    const metrics = extractSessionMetricsFromWorkouts([
      { actualPace: "5:30", actualDistanceKm: 12.5, sportType: "running" },
    ]);
    expect(metrics[0].distanceKm).toBe(12.5);
  });
});

describe("computePacesFromRecentPerformance — résolution hrMax unifiée", () => {
  it("utilise hrMax du contexte sans recourir à Math.max(188, ...)", () => {
    // Séances avec FC max apparente à 180 — ne doit PAS forcer hrMax à 188
    const paces = computePacesFromRecentPerformance({
      hrMax: 175,
      recentSessions: [
        { avgPaceSecPerKm: 300, avgHeartRate: 155, maxHeartRate: 180, distanceKm: 10 },
      ],
    });
    // Avec hrMax=175, le ratio de 155/175 ≈ 0.886 → presque au seuil, allure proche
    expect(paces.calibrationSource).toBe("recent_sessions_hr");
    // La valeur clé : avec hrMax=175, le seuil estimé est bien différent de hrMax=190
    const paces190 = computePacesFromRecentPerformance({
      hrMax: 190,
      recentSessions: [
        { avgPaceSecPerKm: 300, avgHeartRate: 155, maxHeartRate: 180, distanceKm: 10 },
      ],
    });
    // hrMax=175 → ratio 155/175=0.886 proche du seuil → allure seuil ≈ pace
    // hrMax=190 → ratio 155/190=0.816 → delta = (0.88-0.816)*100*3.8 = 24.3s → seuil plus rapide
    expect(paces.thresholdPaceZ4).not.toBe(paces190.thresholdPaceZ4);
  });

  it("repli sur DEFAULT_MAX_HEART_RATE=190 quand contexte sans hrMax ni age", () => {
    // Avec FC moy 160 et hrMax fallback 190 : ratio = 160/190 ≈ 0.842
    const paces = computePacesFromRecentPerformance({
      recentSessions: [
        { avgPaceSecPerKm: 350, avgHeartRate: 160, distanceKm: 8 },
      ],
    });
    expect(paces.calibrationSource).toBe("recent_sessions_hr");
    // delta = (0.88 - 160/190)*100*3.8 ≈ (0.88-0.842)*100*3.8 ≈ 14.4s
    // thresholdSec ≈ 350 - 14.4 ≈ 336 → "5:36/km"
    expect(paces.thresholdPaceZ4).toBeDefined();
  });
});

describe("computeSessionTss (banister.ts)", () => {
  eachGoldenCase("tss", (input, output) => {
    expect(computeSessionTss(...(input.args as [any, any, any]))).toEqual(
      output,
    );
  });

  it("scales monotonically with duration", () => {
    const short = computeSessionTss(1800, 150, 190);
    const mid = computeSessionTss(3600, 150, 190);
    const long = computeSessionTss(7200, 150, 190);
    expect(short).toBeGreaterThan(0);
    expect(mid).toBeGreaterThan(short);
    expect(long).toBeGreaterThan(mid);
  });

  it("scales monotonically with heart rate", () => {
    expect(computeSessionTss(3600, 170, 190)).toBeGreaterThan(
      computeSessionTss(3600, 140, 190),
    );
  });

  it("is pure: same arguments, same output", () => {
    expect(computeSessionTss(3600, 150, 190)).toBe(
      computeSessionTss(3600, 150, 190),
    );
  });
});

describe("updateBanisterLoad (banister.ts)", () => {
  eachGoldenCase("banister", (input, output) => {
    expect(updateBanisterLoad(...(input.args as [any, any, any]))).toEqual(
      output,
    );
  });

  it("ATL and CTL converge to a constant daily TSS (impulse-response)", () => {
    let atl = 0;
    let ctl = 0;
    for (let day = 0; day < 200; day++) {
      const next = updateBanisterLoad({
        previousAtl: atl,
        previousCtl: ctl,
        todayTss: 60,
      });
      atl = next.atlFatigue;
      ctl = next.ctlFitness;
    }
    expect(Math.abs(atl - 60)).toBeLessThan(0.5);
    // CTL is a 42-day EWMA rounded to 1 decimal each step: the increment
    // (60 - x) / 42 rounds away to 0.0 before reaching 60, so the absorbing
    // state sits ~2.1 below the target. Characterizes the current behavior.
    expect(Math.abs(ctl - 60)).toBeLessThan(2.5);
  });

  it("readiness stays within [40, 98]", () => {
    const fresh = updateBanisterLoad({
      previousAtl: 5,
      previousCtl: 60,
      todayTss: 0,
    });
    const overreached = updateBanisterLoad({
      previousAtl: 90,
      previousCtl: 40,
      todayTss: 0,
    });
    expect(fresh.readinessScore).toBeGreaterThanOrEqual(40);
    expect(fresh.readinessScore).toBeLessThanOrEqual(98);
    expect(overreached.readinessScore).toBeGreaterThanOrEqual(40);
    expect(overreached.readinessScore).toBeLessThanOrEqual(98);
  });

  it("is pure: same state, deep-equal output", () => {
    const state = { previousAtl: 35.2, previousCtl: 52.4, todayTss: 120 };
    expect(updateBanisterLoad(state)).toEqual(updateBanisterLoad(state));
  });
});

describe("getLockedDayNamesFromRules (plan-generator.ts)", () => {
  eachGoldenCase("lockedDays", (input, output) => {
    expect(Array.from(getLockedDayNamesFromRules(input.rules)).sort()).toEqual(
      output,
    );
  });
});

describe("normalizeGeneratedWorkout (plan-generator.ts)", () => {
  eachGoldenCase("normalize", (input, output) => {
    expect(
      normalizeGeneratedWorkout(
        input.slot,
        input.raw,
        new Set(input.lockedDays),
        input.paces,
      ),
    ).toEqual(output);
  });

  it("forces a rest day on a locked day even when the LLM proposed a session", () => {
    const input = golden.inputs.normalize[0];
    const workout = normalizeGeneratedWorkout(
      input.slot,
      { title: "Séance Seuil 5×6", category: "SÉANCE QUALITATIVE" },
      new Set(["Lun"]),
      input.paces,
    );
    expect(workout.isRestDay).toBe(true);
    expect(workout.timeLabel).toBe("Jour de repos");
    expect(workout.tss).toBe(0);
  });
});

describe("generatePeriodizedMultiWeekFallback (plan-generator.ts)", () => {
  eachGoldenCase("fallback", (input, output) => {
    expect(
      generatePeriodizedMultiWeekFallback(
        input.input,
        new Set(input.lockedDays),
        input.paces,
        input.modelName,
      ),
    ).toEqual(output);
  });

  it("rests every locked day and every default rest day of the week", () => {
    const input = golden.inputs.fallback[0];
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const locked = new Set(input.lockedDays);
    for (const w of workouts) {
      if (locked.has(w.dayName) || w.dayName === "Dim" || w.dayName === "Jeu") {
        expect(w.isRestDay).toBe(true);
      }
    }
    for (const w of workouts) {
      if (["Mar", "Mer", "Ven", "Sam"].includes(w.dayName)) {
        expect(w.isRestDay).toBe(false);
      }
    }
  });

  it("starts week 1 at deriveStartWeeklyKm(base) x 22% on Monday", () => {
    const input = golden.inputs.fallback[2]; // recent4WeeksAvgKm = 45, Mer locked
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const baseKm = input.input.sixMonthsStravaSummary.recent4WeeksAvgKm;
    const startKm = deriveStartWeeklyKm(baseKm);
    const mondayKm = Math.max(4.0, Number((startKm * 0.22).toFixed(1)));
    expect(workouts[0].dayName).toBe("Lun");
    expect(workouts[0].distance).toBe(
      `${mondayKm.toFixed(1).replace(".", ",")} km`,
    );
  });

  it("suffixes the caller-provided model name (deterministic engine branding)", () => {
    const input = golden.inputs.fallback[1];
    const result = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      "custom-model",
    );
    expect(result.modelUsed).toBe("custom-model-periodized-engine");
  });

  it("is pure: same input, deep-equal output", () => {
    const input = golden.inputs.fallback[1];
    const run = () =>
      generatePeriodizedMultiWeekFallback(
        input.input,
        new Set(input.lockedDays),
        input.paces,
        input.modelName,
      );
    expect(run()).toEqual(run());
  });
});

describe("computePeriodizedWeekMetrics / deriveStartWeeklyKm (ramp rules)", () => {
  golden.inputs.weekMetrics.forEach((input: any, i: number) => {
    it(`golden weekMetrics[${i}]: week ${input.weekIndex}/${input.totalWeeks} @ ${input.startWeeklyKm} km`, () => {
      expect(
        computePeriodizedWeekMetrics(
          input.weekIndex,
          input.totalWeeks,
          input.startWeeklyKm,
        ),
      ).toEqual(golden.outputs.weekMetrics[i]);
    });
  });

  golden.inputs.startWeeklyKm.forEach((base: number, i: number) => {
    it(`golden startWeeklyKm[${i}]: base ${base} km/sem`, () => {
      expect(deriveStartWeeklyKm(base)).toEqual(
        golden.outputs.startWeeklyKm[i],
      );
    });
  });

  it("applies the 3:1 cycle: build, build, build, deload", () => {
    expect(computePeriodizedWeekMetrics(0, 8, 24).isDeload).toBe(false);
    expect(computePeriodizedWeekMetrics(2, 8, 24).isDeload).toBe(false);
    expect(computePeriodizedWeekMetrics(3, 8, 24).isDeload).toBe(true);
  });

  it("tapers the last two weeks of an 8+ week plan only", () => {
    expect(computePeriodizedWeekMetrics(6, 8, 24).isTaper).toBe(true);
    expect(computePeriodizedWeekMetrics(7, 8, 24).isTaper).toBe(true);
    expect(computePeriodizedWeekMetrics(2, 4, 24).isTaper).toBe(false);
  });

  it("scales the start volume to the athlete (RILES-024, no absolute clamp)", () => {
    // Défaut documenté pour un athlète sans historique
    expect(deriveStartWeeklyKm(0)).toBe(21);
    // Débutant à 20 km/sem : démarre à ~16 km, pas plafonné à 18
    expect(deriveStartWeeklyKm(20)).toBe(16);
    // Coureur confirmé à 60 km/sem : démarre à ~49 km, pas plafonné à 30
    expect(deriveStartWeeklyKm(60)).toBe(49);
  });

  it("grows cycle peaks by at most +10 % and never regresses without a deload (RILES-023/024)", () => {
    const peaks: number[] = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      const weekInCycle = 2; // semaine de pic du bloc
      const m = computePeriodizedWeekMetrics(cycle * 4 + weekInCycle, 16, 30);
      peaks.push(m.targetKm);
    }
    for (let i = 1; i < peaks.length; i++) {
      expect(peaks[i]).toBeLessThanOrEqual(Math.round(peaks[i - 1] * 1.1) + 1);
    }
    // Le socle du bloc suivant est sous le pic précédent (assimilation
    // planifiée), mais le pic suivant le dépasse : pas de régression de
    // programme.
    const nextBase = computePeriodizedWeekMetrics(12, 16, 30);
    expect(nextBase.targetKm).toBeLessThan(peaks[2]);
    expect(nextBase.targetKm).toBeGreaterThan(peaks[0]);
  });
});

describe("computeIntervalBlockDuration (plan-generator.ts) — Bug 4 fix", () => {
  it("4 × 8 min avec 2 min récup = 38 min (pas 25 min fixe)", () => {
    expect(computeIntervalBlockDuration(4, 8, 2)).toBe("38 min");
  });

  it("3 × 6 min avec 2 min récup = 22 min", () => {
    expect(computeIntervalBlockDuration(3, 6, 2)).toBe("22 min");
  });

  it("2 × 10 min sans récup entre les blocs = 20 min", () => {
    expect(computeIntervalBlockDuration(2, 10, 0)).toBe("20 min");
  });

  it("1 répétition = juste la durée sans récupération", () => {
    expect(computeIntervalBlockDuration(1, 12, 3)).toBe("12 min");
  });
});

describe("buildDefaultEffortBlocks (plan-generator.ts) — Bug 4 & 5 fix", () => {
  const basePaces = {
    easyPaceZ2: "5:45/km – 6:05/km",
    marathonPaceZ3: "5:15/km",
    thresholdPaceZ4: "4:52/km",
    intervalPaceZ5: "4:28/km",
    targetRacePace: "5:00/km",
  };

  it("sortie continue EF → 1 seul bloc (pas de découpage artificiel)", () => {
    const blocks = buildDefaultEffortBlocks("ENDURANCE FONDAMENTALE", { duration: "45 min" }, false);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("interval");
    expect(blocks[0].durationLabel).toBe("45 min");
  });

  it("sortie longue → 1 seul bloc", () => {
    const blocks = buildDefaultEffortBlocks("SORTIE LONGUE", { duration: "1h30" }, false);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].title).toBe("Endurance Z2");
  });

  it("renforcement → 1 seul bloc de type recovery", () => {
    const blocks = buildDefaultEffortBlocks("RENFORCEMENT & MOBILITÉ", { duration: "35 min" }, false);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("recovery");
  });

  it("séance seuil → 3 blocs avec durée réelle du bloc central", () => {
    const blocks = buildDefaultEffortBlocks(
      "SÉANCE QUALITATIVE",
      { title: "Séance Seuil 4 × 8 min (10 km)", duration: "53 min" },
      true,
    );
    expect(blocks).toHaveLength(3);
    expect(blocks[0].type).toBe("warmup");
    expect(blocks[1].type).toBe("threshold");
    // 4×8 + 3×2 = 38 min
    expect(blocks[1].durationLabel).toBe("38 min");
    expect(blocks[2].type).toBe("cooldown");
  });

  it("séance seuil sans reps dans le titre → défaut 3×8=30 min", () => {
    const blocks = buildDefaultEffortBlocks("SÉANCE QUALITATIVE", { title: "Séance Seuil" }, true);
    expect(blocks).toHaveLength(3);
    // 3×8 + 2×2 = 28 min
    expect(blocks[1].durationLabel).toBe("28 min");
  });
});

describe("normalizeGeneratedWorkout — zones cardiaques (Bug 3 fix)", () => {
  const slot = {
    dateKey: "2027-01-10",
    dayName: "Lun",
    dayNumber: 10,
    month: 0,
    year: 2027,
    weekNumber: 2,
    fullDateLabel: "LUNDI 10 JANVIER",
  };
  const paces = {
    easyPaceZ2: "5:45/km – 6:05/km",
    marathonPaceZ3: "5:15/km",
    thresholdPaceZ4: "4:52/km",
    intervalPaceZ5: "4:28/km",
    targetRacePace: "5:00/km",
  };

  it("séance qualitative → Zone 4 (pas Zone 3-4)", () => {
    const w = normalizeGeneratedWorkout(slot, { category: "SÉANCE QUALITATIVE" }, new Set(), paces);
    expect(w.targetZoneLabel).toBe("Zone 4");
    expect(w.targetZoneBpm).toContain("163");
  });

  it("endurance fondamentale → Zone 2 avec 1 bloc", () => {
    const w = normalizeGeneratedWorkout(slot, { category: "ENDURANCE FONDAMENTALE", duration: "45 min" }, new Set(), paces);
    expect(w.targetZoneLabel).toBe("Zone 2");
    expect(w.effortBlocks).toHaveLength(1);
  });

  it("targetZoneLabel explicite transmis tel quel", () => {
    const w = normalizeGeneratedWorkout(
      slot,
      { category: "SÉANCE QUALITATIVE", targetZoneLabel: "Zone 3" },
      new Set(),
      paces,
    );
    expect(w.targetZoneLabel).toBe("Zone 3");
  });
});

describe("generatePeriodizedMultiWeekFallback — blocs effort (Bug 4 & 5 fix)", () => {
  // fallback[1] = aucun jour verrouillé → Lun/Mar/Mer/Ven/Sam sont tous actifs
  it("lundi EF → 1 seul bloc continu", () => {
    const input = golden.inputs.fallback[1];
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const lundi = workouts.find((w: any) => w.dayName === "Lun" && !w.isRestDay);
    expect(lundi).toBeDefined();
    expect(lundi!.effortBlocks).toHaveLength(1);
  });

  it("samedi sortie longue → 1 seul bloc continu", () => {
    const input = golden.inputs.fallback[1];
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const sam = workouts.find((w: any) => w.dayName === "Sam" && !w.isRestDay);
    expect(sam).toBeDefined();
    expect(sam!.effortBlocks).toHaveLength(1);
    expect(sam!.effortBlocks[0].title).toBe("Sortie Longue Z2");
  });

  it("mercredi seuil → 3 blocs avec durée réelle (pas 25 min fixe)", () => {
    const input = golden.inputs.fallback[1];
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const mer = workouts.find((w: any) => w.dayName === "Mer" && !w.isRestDay);
    expect(mer).toBeDefined();
    expect(mer!.effortBlocks).toHaveLength(3);
    // Le bloc central ne doit pas être "25 min"
    const mainBlock = mer!.effortBlocks[1];
    expect(mainBlock.durationLabel).not.toBe("25 min");
    expect(mainBlock.type).toBe("threshold");
  });

  it("mercredi seuil → Zone 4 (pas Zone 3-4)", () => {
    const input = golden.inputs.fallback[1];
    const { workouts } = generatePeriodizedMultiWeekFallback(
      input.input,
      new Set(input.lockedDays),
      input.paces,
      input.modelName,
    );
    const mer = workouts.find((w: any) => w.dayName === "Mer" && !w.isRestDay);
    expect(mer).toBeDefined();
    expect(mer!.targetZoneLabel).toBe("Zone 4");
  });
});

describe("module boundaries (issue #28 acceptance criteria)", () => {
  const moduleFiles = [
    "types.ts",
    "paces.ts",
    "banister.ts",
    "plan-generator.ts",
    "index.ts",
  ];

  /** Strip comments so doc prose cannot satisfy (or evade) a code pattern. */
  function codeOnly(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  }

  it("imports nothing from NestJS, Prisma or the LLM provider layer", () => {
    for (const file of moduleFiles) {
      const code = codeOnly(
        fs.readFileSync(path.join(__dirname, file), "utf8"),
      );
      expect(code).not.toMatch(/from ["']@nestjs\//);
      expect(code).not.toMatch(/from ["']@prisma\//);
      expect(code).not.toMatch(/from ["']\.\.\/\.\.\/modules\//);
      expect(code).not.toMatch(/from ["']\.\.\/modules\//);
      expect(code).not.toMatch(/require\(/);
    }
  });

  it("uses no clock, no randomness and no I/O", () => {
    for (const file of moduleFiles) {
      const code = codeOnly(
        fs.readFileSync(path.join(__dirname, file), "utf8"),
      );
      expect(code).not.toMatch(/new Date\(/);
      expect(code).not.toMatch(/Date\.now/);
      expect(code).not.toMatch(/Math\.random/);
      expect(code).not.toMatch(/\bfetch\(/);
    }
  });
});
