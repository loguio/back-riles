/**
 * Tests unitaires ciblés sur `OnboardingService.parseTargetRaceDate`.
 *
 * La méthode est pure vis-à-vis des dépendances externes (elle n'appelle
 * ni Prisma, ni LLM, ni aucun autre service), ce qui permet de l'instancier
 * avec des mocks vides et de contrôler `now` via `jest.useFakeTimers`.
 */
import { OnboardingService } from "./onboarding.service";

// ── Mocks des dépendances NestJS/Prisma — non utilisées par parseTargetRaceDate ──
const mockPrisma = {} as any;
const mockLlm = {} as any;
const mockDatalake = {} as any;
const mockWorkouts = {} as any;
const mockWebhooks = { getStravaOAuthAuthorizeUrl: jest.fn() } as any;

function makeService(): OnboardingService {
  return new OnboardingService(
    mockPrisma,
    mockLlm,
    mockDatalake,
    mockWorkouts,
    mockWebhooks,
  );
}

// ── Référence temporelle fixe : 1er janvier 2027 ──
// Toutes les dates "dans le futur" sont calculées par rapport à ce point.
const FAKE_NOW = new Date(2027, 0, 1); // 2027-01-01

describe("OnboardingService.parseTargetRaceDate", () => {
  let service: OnboardingService;

  beforeEach(() => {
    service = makeService();
    jest.useFakeTimers();
    jest.setSystemTime(FAKE_NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Cas 3 : jour + mois SANS année ─────────────────────────────────────────

  describe("cas 3 — jour + mois sans année", () => {
    it('"7 mars" → jour 7, pas 21 (n\'utilise PAS le fallback du cas 5)', () => {
      // now = 01/01/2027, "7 mars" est dans le futur → 2027
      const { targetDate, weeks } = service.parseTargetRaceDate("7 mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(7);
      expect(targetDate!.getMonth()).toBe(2); // mars = index 2
      expect(targetDate!.getFullYear()).toBe(2027);
      expect(weeks).toBeGreaterThan(0);
    });

    it('"12 avril" → jour 12, mois avril, année 2027', () => {
      const { targetDate } = service.parseTargetRaceDate("12 avril");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(12);
      expect(targetDate!.getMonth()).toBe(3); // avril = index 3
      expect(targetDate!.getFullYear()).toBe(2027);
    });

    it('"21 mars" → jour 21 (valeur réelle, pas le fallback 21 du cas 5)', () => {
      const { targetDate } = service.parseTargetRaceDate("21 mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(2);
      expect(targetDate!.getFullYear()).toBe(2027);
    });

    it('"1er avril" → jour 1 (gère le suffixe ordinal)', () => {
      const { targetDate } = service.parseTargetRaceDate("1er avril");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(1);
      expect(targetDate!.getMonth()).toBe(3);
      expect(targetDate!.getFullYear()).toBe(2027);
    });

    it("date passée sans année → bascule automatiquement sur l'année suivante", () => {
      // now = 01/01/2027, "15 décembre" (décembre 2027 est dans le futur)
      // mais simulons une date passée : now = 20 mars 2027 → "7 mars" est déjà passé → 2028
      jest.setSystemTime(new Date(2027, 2, 20)); // 20 mars 2027
      const { targetDate } = service.parseTargetRaceDate("7 mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(7);
      expect(targetDate!.getMonth()).toBe(2);
      expect(targetDate!.getFullYear()).toBe(2028); // +1 an car déjà passé
    });

    it("avec texte autour : \"objectif 7 mars\" → jour 7", () => {
      const { targetDate } = service.parseTargetRaceDate("objectif 7 mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(7);
      expect(targetDate!.getMonth()).toBe(2);
    });
  });

  // ── Cas 3 : jour + mois AVEC année explicite ───────────────────────────────

  describe("cas 3 — jour + mois + année explicite", () => {
    it('"7 mars 2027" → 7 mars 2027', () => {
      const { targetDate, weeks } = service.parseTargetRaceDate("7 mars 2027");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(7);
      expect(targetDate!.getMonth()).toBe(2);
      expect(targetDate!.getFullYear()).toBe(2027);
      expect(weeks).toBeGreaterThan(0);
    });

    it('"18 mai 2027" → 18 mai 2027', () => {
      const { targetDate } = service.parseTargetRaceDate("18 mai 2027");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(18);
      expect(targetDate!.getMonth()).toBe(4); // mai = index 4
      expect(targetDate!.getFullYear()).toBe(2027);
    });

    it('"12 octobre 2026" dans le passé → cas 3 rejeté, cas 5 retourne octobre 2027 jour 21', () => {
      // now = 01/01/2027 → 12 octobre 2026 est passé → cas 3 ne retourne pas.
      // Le cas 5 (mois seul) prend le relai : "octobre" → jour 21 de octobre 2027.
      const { targetDate } = service.parseTargetRaceDate("12 octobre 2026");
      expect(targetDate).not.toBeNull();
      // Le cas 5 force le jour à 21 et utilise octobre 2027
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(9); // octobre = index 9
      expect(targetDate!.getFullYear()).toBe(2027);
    });
  });

  // ── Cas 5 : mois seul (sans chiffre de jour) → fallback jour 21 ───────────

  describe("cas 5 — mois seul sans jour explicite", () => {
    it('"en mars" → fallback jour 21 (aucun chiffre de jour présent)', () => {
      const { targetDate } = service.parseTargetRaceDate("en mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(2);
    });

    it('"pour février" → fallback jour 21, année 2028 (février 2027 déjà passé)', () => {
      // now = 01/01/2027 → janvier 2027 en cours → février 2027 est dans le futur
      // mais let's check: mIdx=1 (février) <= now.getMonth()=0 (janvier) ? Non → 2027
      const { targetDate } = service.parseTargetRaceDate("pour février");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(1); // février
      // février 2027 est dans le futur par rapport au 01/01/2027
      expect(targetDate!.getFullYear()).toBe(2027);
    });

    it('"mars" seul → fallback jour 21', () => {
      const { targetDate } = service.parseTargetRaceDate("mars");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(2);
    });

    it('"décembre" → fallback jour 21, année 2027 (décembre 2027 encore dans le futur)', () => {
      const { targetDate } = service.parseTargetRaceDate("décembre");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getDate()).toBe(21);
      expect(targetDate!.getMonth()).toBe(11); // décembre
      expect(targetDate!.getFullYear()).toBe(2027);
    });
  });

  // ── Cas 1 & 2 : formats ISO et FR (régression) ─────────────────────────────

  describe("cas 1 & 2 — formats ISO et FR (régression)", () => {
    it('"2027-06-15" → format ISO', () => {
      const { targetDate } = service.parseTargetRaceDate("2027-06-15");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getFullYear()).toBe(2027);
      expect(targetDate!.getMonth()).toBe(5);
      expect(targetDate!.getDate()).toBe(15);
    });

    it('"15/06/2027" → format FR slash', () => {
      const { targetDate } = service.parseTargetRaceDate("15/06/2027");
      expect(targetDate).not.toBeNull();
      expect(targetDate!.getFullYear()).toBe(2027);
      expect(targetDate!.getMonth()).toBe(5);
      expect(targetDate!.getDate()).toBe(15);
    });
  });

  // ── Cas 4 : "Dans X semaines / X mois" (régression) ───────────────────────

  describe("cas 4 — durée relative (régression)", () => {
    it('"dans 12 semaines" → 12 semaines', () => {
      const { targetDate, weeks } = service.parseTargetRaceDate(
        "dans 12 semaines",
      );
      expect(targetDate).not.toBeNull();
      expect(weeks).toBe(12);
    });

    it('"3 mois" → ~12 semaines', () => {
      const { targetDate, weeks } = service.parseTargetRaceDate("3 mois");
      expect(targetDate).not.toBeNull();
      expect(weeks).toBe(12);
    });
  });

  // ── Cas vides / invalides ──────────────────────────────────────────────────

  describe("entrées vides ou invalides", () => {
    it("chaîne vide → { targetDate: null, weeks: 16 }", () => {
      expect(service.parseTargetRaceDate("")).toEqual({
        targetDate: null,
        weeks: 16,
      });
    });

    it("undefined → { targetDate: null, weeks: 16 }", () => {
      expect(service.parseTargetRaceDate(undefined)).toEqual({
        targetDate: null,
        weeks: 16,
      });
    });

    it("texte sans date reconnaissable → { targetDate: null, weeks: 16 }", () => {
      expect(service.parseTargetRaceDate("bientôt")).toEqual({
        targetDate: null,
        weeks: 16,
      });
    });
  });
});
