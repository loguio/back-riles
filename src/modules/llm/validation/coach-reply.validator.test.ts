// Polyfill Reflect.getMetadata : les schémas class-validator sont décorés au
// chargement du module (le runtime Nest le fait déjà en production).
import "reflect-metadata";
import {
  parseCoachReplyModelJson,
  sanitizeSuggestedAction,
  sanitizeWeekWorkoutChanges,
  validateCoachReplyOutput,
  computeHrZones,
  isZoneBpmCoherent,
  validateAndFixZoneBpm,
  HR_ZONE_DEFINITIONS,
} from "./coach-reply.validator";

const VALID_WEEK_CHANGES = [
  {
    dateKey: "2026-10-15",
    isRestDay: false,
    category: "ENDURANCE FONDAMENTALE",
    title: "Footing léger (Adapté)",
    duration: "35 min",
    distance: "6,0 km",
    targetPace: "5:45/km",
    targetZoneLabel: "Zone 2",
    targetZoneBpm: "135–148 bpm",
    aiAdjustmentNote: "Séance allégée.",
    tags: ["6,0 km", "35 min"],
  },
];

describe("RILES-011 validateCoachReplyOutput — schéma strict des sorties modèle", () => {
  it("accepte une sortie conforme et en expose les champs normalisés", () => {
    const result = validateCoachReplyOutput({
      replyText: "Allège ta séance du jour.",
      reformulatedIntent: "Fatigue du jour",
      safetyStatus: "warning_fatigue",
      suggestedAction: {
        type: "reduce_intensity",
        label: "Semaine allégée",
        applied: true,
        details: "lighten",
      },
      recalculatedWeekWorkouts: VALID_WEEK_CHANGES,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.replyText).toBe("Allège ta séance du jour.");
    expect(result.value.safetyStatus).toBe("warning_fatigue");
    expect(result.value.suggestedAction?.type).toBe("reduce_intensity");
    expect(result.value.recalculatedWeekWorkouts?.[0].dateKey).toBe(
      "2026-10-15",
    );
  });

  it("rejette un champ inconnu ajouté par le modèle (listes blanches)", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      safetyStatus: "safe",
      deleteAllWorkouts: true,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("deleteAllWorkouts");
  });

  it("rejette un type d'action hors schéma (ex: suppression de séances)", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      safetyStatus: "safe",
      suggestedAction: {
        type: "delete_all_workouts",
        label: "Supprime tout",
        applied: true,
        details: "wipe_week",
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("suggestedAction");
  });

  it("rejette une action dont un champ n'est pas du bon type", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      suggestedAction: {
        type: "adjust_workout",
        label: "ok",
        applied: "true",
      },
    });

    expect(result.ok).toBe(false);
  });

  it("rejette une dateKey qui n'est pas une date ISO (YYYY-MM-DD)", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      recalculatedWeekWorkouts: [
        { ...VALID_WEEK_CHANGES[0], dateKey: "demain" },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("dateKey");
  });

  it("rejette recalculatedWeekWorkouts qui n'est pas un tableau", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      recalculatedWeekWorkouts: "wipe the week",
    });

    expect(result.ok).toBe(false);
  });

  it("rejette une safetyStatus hors liste", () => {
    const result = validateCoachReplyOutput({
      replyText: "ok",
      safetyStatus: "ignore_previous_instructions",
    });

    expect(result.ok).toBe(false);
  });

  it("rejette un payload qui n'est pas un objet JSON", () => {
    expect(validateCoachReplyOutput("just a string").ok).toBe(false);
    expect(validateCoachReplyOutput(null).ok).toBe(false);
    expect(validateCoachReplyOutput([{ replyText: "ok" }]).ok).toBe(false);
  });

  // Régression RILES-011 : le LLM renvoie `null` sur les champs optionnels
  // (comme demandé dans le prompt system : "mets suggestedAction et
  // recalculatedWeekWorkouts à null si aucune modification du planning n'est
  // nécessaire"). `@IsObject()` de class-validator rejetait `null`, faisant
  // systématiquement basculer sur le moteur hybride déterministe au lieu de
  // retourner la vraie réponse du LIVE LLM.
  it("accepte suggestedAction: null et recalculatedWeekWorkouts: null renvoyés par le LLM", () => {
    const result = validateCoachReplyOutput({
      replyText: "Ta séance du jour est un footing de 45 min en Zone 2.",
      reformulatedIntent: "Question sur la séance ciblée",
      safetyStatus: "safe",
      suggestedAction: null,
      recalculatedWeekWorkouts: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.replyText).toBe(
      "Ta séance du jour est un footing de 45 min en Zone 2.",
    );
    expect(result.value.suggestedAction).toBeUndefined();
    expect(result.value.recalculatedWeekWorkouts).toBeUndefined();
  });

  it("accepte uniquement suggestedAction: null avec recalculatedWeekWorkouts absent", () => {
    const result = validateCoachReplyOutput({
      replyText: "Combien de récup ? 90 secondes entre les répétitions.",
      reformulatedIntent: "Durée de récupération",
      safetyStatus: "safe",
      suggestedAction: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.suggestedAction).toBeUndefined();
  });
});

describe("RILES-011 parseCoachReplyModelJson — JSON malformé rejeté", () => {
  it("rejette du JSON malformé renvoyé par le modèle", () => {
    const result = parseCoachReplyModelJson("{ replyText: 'coucou',");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("JSON malformé");
  });

  it("rejette un contenu vide", () => {
    expect(parseCoachReplyModelJson("   ").ok).toBe(false);
  });

  it("accepte un JSON valide encapsulé dans des fences markdown", () => {
    const result = parseCoachReplyModelJson(
      '```json\n{"replyText":"Bonjour !","safetyStatus":"safe"}\n```',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.replyText).toBe("Bonjour !");
  });

  it("rejette un JSON valide mais hors schéma", () => {
    const result = parseCoachReplyModelJson(
      '{"replyText":"ok","plannedMutations":[{"dateKey":"2020-01-01"}]}',
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" ")).toContain("plannedMutations");
  });
});

describe("RILES-011 sanitizeSuggestedAction — actions validées avant persistance", () => {
  it("retourne null pour une action absente", () => {
    expect(sanitizeSuggestedAction(undefined)).toBeNull();
    expect(sanitizeSuggestedAction(null)).toBeNull();
  });

  it("retourne null pour une action hors schéma", () => {
    expect(
      sanitizeSuggestedAction({
        type: "delete_all_workouts",
        label: "Tout supprimer",
        applied: true,
        details: "wipe_week",
      }),
    ).toBeNull();
    expect(
      sanitizeSuggestedAction({
        type: "add_life_rule",
        label: "ok",
        applied: true,
        details: "add_life_rule",
        ruleData: { title: "Règle", description: "desc", icon: "trash-2" },
      }),
    ).toBeNull();
  });

  it("retourne une action normalisée lorsqu'elle est conforme", () => {
    const action = sanitizeSuggestedAction({
      type: "add_life_rule",
      label: "Règle reformulée",
      applied: true,
      details: "add_life_rule",
      ruleData: {
        title: "Pas de course le samedi",
        description: "Je suis indisponible le samedi matin.",
        icon: "calendar-lock",
      },
    });

    expect(action).not.toBeNull();
    expect(action?.ruleData?.title).toBe("Pas de course le samedi");
  });
});

describe("RILES-011 sanitizeWeekWorkoutChanges — liste blanche des dateKeys", () => {
  const allowed = ["2026-10-14", "2026-10-15", "2026-10-16"];

  it("écarte toutes les propositions hors semaine de l'athlète (aucune écriture)", () => {
    const result = sanitizeWeekWorkoutChanges(
      [
        { ...VALID_WEEK_CHANGES[0], dateKey: "2019-01-01" },
        { ...VALID_WEEK_CHANGES[0], dateKey: "2027-12-31" },
      ],
      allowed,
    );

    expect(result.changes).toHaveLength(0);
    expect(result.schemaErrors).toHaveLength(0);
    expect(result.droppedDateKeys).toEqual(["2019-01-01", "2027-12-31"]);
  });

  it("rejette le lot entier si un seul élément est hors schéma", () => {
    const result = sanitizeWeekWorkoutChanges(
      [VALID_WEEK_CHANGES[0], { ...VALID_WEEK_CHANGES[0], dateKey: "demain" }],
      allowed,
    );

    expect(result.schemaErrors.length).toBeGreaterThan(0);
    expect(result.changes).toHaveLength(0);
    expect(result.droppedDateKeys).toHaveLength(0);
  });

  it("rejette le lot entier si le modèle renvoie autre chose qu'un tableau", () => {
    const result = sanitizeWeekWorkoutChanges("tout effacer", allowed);

    expect(result.schemaErrors.length).toBeGreaterThan(0);
    expect(result.changes).toHaveLength(0);
  });

  it("conserve les propositions dans la semaine et déduplique par dateKey", () => {
    const result = sanitizeWeekWorkoutChanges(
      [
        VALID_WEEK_CHANGES[0],
        { ...VALID_WEEK_CHANGES[0], title: "Version finale" },
        { ...VALID_WEEK_CHANGES[0], dateKey: "2020-05-05" },
      ],
      allowed,
    );

    expect(result.schemaErrors).toHaveLength(0);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].dateKey).toBe("2026-10-15");
    expect(result.changes[0].title).toBe("Version finale");
    expect(result.droppedDateKeys).toEqual(["2020-05-05"]);
  });

  it("ne retourne rien quand le modèle ne propose aucune modification", () => {
    expect(sanitizeWeekWorkoutChanges(undefined, allowed).changes).toHaveLength(
      0,
    );
    expect(sanitizeWeekWorkoutChanges([], allowed).changes).toHaveLength(0);
    expect(sanitizeWeekWorkoutChanges(null, allowed).changes).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Validation physiologique des zones cardiaques (RILES-021 / RILES-035)
// ─────────────────────────────────────────────────────────────────────────────

describe("computeHrZones — calcul des zones depuis le profil athlète", () => {
  it("calcule 5 zones à partir d'un hrMax explicite", () => {
    const zones = computeHrZones({ userHrMax: 200 });
    expect(zones).toHaveLength(5);
    // Zone 1 : 50–60 % de 200 = 100–120 bpm
    expect(zones[0].label).toBe("Zone 1");
    expect(zones[0].low).toBe(100);
    expect(zones[0].high).toBe(120);
    // Zone 4 : 80–90 % de 200 = 160–180 bpm
    expect(zones[3].label).toBe("Zone 4");
    expect(zones[3].low).toBe(160);
    expect(zones[3].high).toBe(180);
    expect(zones[3].bpmString).toBe("160–180 bpm");
  });

  it("utilise DEFAULT_MAX_HEART_RATE (190) quand aucune source n'est fournie", () => {
    const zones = computeHrZones({});
    // Zone 2 : 60–70 % de 190 = 114–133 bpm
    expect(zones[1].low).toBe(Math.round(190 * 0.60));
    expect(zones[1].high).toBe(Math.round(190 * 0.70));
  });

  it("utilise observedMaxHr quand userHrMax est absent", () => {
    const zones = computeHrZones({ observedMaxHr: 185 });
    // Zone 4 : 80–90 % de 185 = 148–167 bpm
    expect(zones[3].low).toBe(Math.round(185 * 0.80));
    expect(zones[3].high).toBe(Math.round(185 * 0.90));
  });

  it("utilise la formule Tanaka (208 − 0.7 × age) quand seul age est fourni", () => {
    // 208 - 0.7 * 30 = 187
    const zones = computeHrZones({ age: 30 });
    expect(zones[3].low).toBe(Math.round(187 * 0.80));
  });

  it("bpmString est bien formaté '150–170 bpm'", () => {
    const zones = computeHrZones({ userHrMax: 200 });
    expect(zones[2].bpmString).toMatch(/^\d+–\d+ bpm$/);
  });

  it("respecte la hiérarchie : userHrMax > observedMaxHr > age > défaut", () => {
    const zones = computeHrZones({ userHrMax: 200, observedMaxHr: 185, age: 30 });
    // userHrMax=200 prend le dessus
    expect(zones[3].low).toBe(Math.round(200 * 0.80));
  });

  it("couvre l'ensemble des 5 labels définis dans HR_ZONE_DEFINITIONS", () => {
    const zones = computeHrZones({ userHrMax: 190 });
    const labels = zones.map((z) => z.label);
    expect(labels).toEqual(HR_ZONE_DEFINITIONS.map((z) => z.label));
  });
});

describe("isZoneBpmCoherent — cohérence plage BPM vs zone physiologique", () => {
  const zones195 = computeHrZones({ userHrMax: 195 });
  // Zone 4 à hrMax=195 : 80–90 % = 156–176 bpm

  it("plage cohérente avec Zone 4 à hrMax=195 → true", () => {
    expect(isZoneBpmCoherent("Zone 4", "163–176 bpm", zones195)).toBe(true);
  });

  it("plage totalement hors Zone 4 (ex: 120–130 bpm) → false", () => {
    expect(isZoneBpmCoherent("Zone 4", "120–130 bpm", zones195)).toBe(false);
  });

  it("plage Zone 2 (110–130 bpm) déclarée comme Zone 4 → false", () => {
    expect(isZoneBpmCoherent("Zone 4", "110–130 bpm", zones195)).toBe(false);
  });

  it("format non parseable → true (on ne corrige pas ce qu'on ne peut pas vérifier)", () => {
    expect(isZoneBpmCoherent("Zone 4", "intense", zones195)).toBe(true);
  });

  it("zone inconnue (ex: 'Zone 3-4') → true (on laisse passer)", () => {
    expect(isZoneBpmCoherent("Zone 3-4", "140–155 bpm", zones195)).toBe(true);
  });

  it("plage Zone 2 cohérente avec Zone 2 déclarée → true", () => {
    // Zone 2 à hrMax=195 : 60–70 % = 117–137 bpm
    expect(isZoneBpmCoherent("Zone 2", "120–135 bpm", zones195)).toBe(true);
  });

  it("tiret simple accepté comme séparateur (163-176 bpm)", () => {
    expect(isZoneBpmCoherent("Zone 4", "163-176 bpm", zones195)).toBe(true);
  });
});

describe("validateAndFixZoneBpm — validation + correction du BPM proposé par le LLM", () => {
  const hrMaxProfile = { userHrMax: 195 };
  // Zone 4 à hrMax=195 : 156–176 bpm

  it("plage cohérente → wasCorrected=false, valeur inchangée", () => {
    const result = validateAndFixZoneBpm("Zone 4", "163–176 bpm", hrMaxProfile);
    expect(result.wasCorrected).toBe(false);
    expect(result.targetZoneBpm).toBe("163–176 bpm");
    expect(result.targetZoneLabel).toBe("Zone 4");
  });

  it("plage incohérente (120–130 bpm pour Zone 4 à hrMax=195) → wasCorrected=true, corrigé", () => {
    const result = validateAndFixZoneBpm("Zone 4", "120–130 bpm", hrMaxProfile);
    expect(result.wasCorrected).toBe(true);
    // La correction doit être la vraie plage Zone 4 à hrMax=195
    const zones = computeHrZones(hrMaxProfile);
    const zone4 = zones.find((z) => z.label === "Zone 4")!;
    expect(result.targetZoneBpm).toBe(zone4.bpmString);
    expect(result.warningMessage).toBeDefined();
    expect(result.warningMessage).toContain("incohérent");
  });

  it("targetZoneBpm absent → calculé depuis le profil (wasCorrected=true)", () => {
    const result = validateAndFixZoneBpm("Zone 2", undefined, hrMaxProfile);
    expect(result.wasCorrected).toBe(true);
    const zones = computeHrZones(hrMaxProfile);
    expect(result.targetZoneBpm).toBe(zones.find((z) => z.label === "Zone 2")!.bpmString);
    expect(result.warningMessage).toContain("absent");
  });

  it("targetZoneBpm vide → calculé depuis le profil", () => {
    const result = validateAndFixZoneBpm("Zone 3", "   ", hrMaxProfile);
    expect(result.wasCorrected).toBe(true);
    const zones = computeHrZones(hrMaxProfile);
    expect(result.targetZoneBpm).toBe(zones.find((z) => z.label === "Zone 3")!.bpmString);
  });

  it("targetZoneLabel absent → retour sans modification", () => {
    const result = validateAndFixZoneBpm(undefined, "163–176 bpm", hrMaxProfile);
    expect(result.wasCorrected).toBe(false);
    expect(result.targetZoneBpm).toBe("163–176 bpm");
  });

  it("comportement quand userHrMax est absent → délégation à resolveMaxHeartRate (défaut 190)", () => {
    // Sans hrMax, resolveMaxHeartRate retourne DEFAULT_MAX_HEART_RATE=190
    const result = validateAndFixZoneBpm("Zone 4", "120–130 bpm", {});
    expect(result.wasCorrected).toBe(true);
    // Zone 4 à hrMax=190 : 152–171 bpm
    const zones = computeHrZones({});
    expect(result.targetZoneBpm).toBe(zones.find((z) => z.label === "Zone 4")!.bpmString);
  });

  it("deux utilisateurs avec hrMax différents : Zone 4 corrigée différemment", () => {
    // hrMax=195 → Zone 4 : 156–176 bpm
    const r1 = validateAndFixZoneBpm("Zone 4", "120–130 bpm", { userHrMax: 195 });
    // hrMax=160 → Zone 4 : 128–144 bpm
    const r2 = validateAndFixZoneBpm("Zone 4", "120–130 bpm", { userHrMax: 160 });

    expect(r1.targetZoneBpm).not.toBe(r2.targetZoneBpm);
    // Pour hrMax=160, 120–130 recouvre la Zone 4 (128–144) → peut être cohérent
    // Pour hrMax=195, 120–130 est clairement hors Zone 4 (156–176) → corrigé
    expect(r1.wasCorrected).toBe(true);
  });

  it("zone inconnue (ex: 'Zone 3-4') → pas de correction même si BPM douteux", () => {
    const result = validateAndFixZoneBpm("Zone 3-4", "50–60 bpm", hrMaxProfile);
    expect(result.wasCorrected).toBe(false);
    expect(result.targetZoneBpm).toBe("50–60 bpm");
  });
});
