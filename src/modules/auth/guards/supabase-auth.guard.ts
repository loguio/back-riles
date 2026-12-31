import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { SupabaseClient } from "@supabase/supabase-js";
import * as jwt from "jsonwebtoken";
import { createPublicKey } from "crypto";
import { PrismaService } from "../../../prisma/prisma.service";
import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { REQUIRE_TOKEN_KEY } from "../../../common/decorators/require-token.decorator";
import { AuthProvider, PlanType, User } from "@prisma/client";
import { SupabaseJwtPayload } from "../supabase-auth.types";
import { createSupabaseAdmin } from "../supabase-admin";
import { requireJwtSecret } from "../jwt-secret";

export type { SupabaseJwtPayload };

/**
 * Jeton de développement local accepté UNIQUEMENT quand
 * NODE_ENV=development (le front Expo l'injecte en mode dev local sans
 * Supabase). Il est rejeté comme n'importe quel jeton malformé en
 * production et en test. Ne jamais l'utiliser en production : il court-
 * circuite la validation cryptographique du JWT.
 */
export const DEV_BEARER_TOKEN = "riles-dev-token";

/** Identité du profil dev provisionné automatiquement en développement. */
export const DEV_USER: SupabaseJwtPayload = {
  sub: "dev-user",
  email: "dev-user@riles.local",
  role: "authenticated",
  aud: "authenticated",
  user_metadata: { full_name: "Dev Athlete" },
  app_metadata: { provider: "email" },
};

@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseAuthGuard.name);
  private readonly supabaseAdmin: SupabaseClient | null;
  private readonly jwtSecret: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    // Fail closed: no fallback secret, ever.
    this.jwtSecret = requireJwtSecret((key) =>
      this.configService.get<string>(key),
    );

    this.supabaseAdmin = createSupabaseAdmin(this.configService);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // 1. Vérification si la route est marquée comme @Public()
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    // 1.bis Routes marquées @RequireToken() : le jeton est obligatoire AVANT
    // toute logique de démonstration / invité (sinon un endpoint sensible
    // resterait lisible sans authentification en dev et en test).
    const requireToken = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_TOKEN_KEY,
      [context.getHandler(), context.getClass()],
    );

    const request = context.switchToHttp().getRequest();
    const authHeader =
      request.headers["authorization"] || request.headers["Authorization"];

    // 2. Extraction du token Bearer
    let token: string | null = null;
    if (authHeader && typeof authHeader === "string") {
      const parts = authHeader.split(" ");
      if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
        token = parts[1];
      }
    }

    // 3. Aucun jeton Bearer : refusé dans tous les environnements.
    //    Il n'existe plus aucune branche démo/dev ni d'impersonation via
    //    un en-tête X-User-Id (RILES-003).
    if (requireToken && !token) {
      throw new UnauthorizedException(
        "Authentification requise : jeton Bearer manquant.",
      );
    }
    if (!token) {
      throw new UnauthorizedException(
        "Jeton d'authentification Bearer manquant ou invalide.",
      );
    }

    // 3.bis Jeton de développement local : accepté uniquement en
    // développement (NODE_ENV=development), jamais en production ni en
    // test. Voir DEV_BEARER_TOKEN ci-dessus.
    const isDevelopment =
      (this.configService.get<string>("NODE_ENV") || "development") ===
      "development";
    if (isDevelopment && token === DEV_BEARER_TOKEN) {
      this.logger.warn(
        "RILES DEV AUTH: jeton de développement accepté (NODE_ENV=development). " +
          "Ce mode ne doit JAMAIS être utilisé hors développement local.",
      );
      const payload: SupabaseJwtPayload = { ...DEV_USER };
      const prismaUser = await this.findOrCreatePrismaUser(payload);
      request.user = prismaUser;
      request.supabaseUser = payload;
      return true;
    }

    // 4. Validation cryptographique du JWT
    // Les projets Supabase récents signent en ES256 (JWKS), les anciens en
    // HS256 (secret partagé). On essaie les deux, puis l'API Supabase Auth.
    let payload: SupabaseJwtPayload | null = null;

    try {
      // Méthode A (HS256) : secret JWT partagé (anciens projets Supabase)
      payload = jwt.verify(token, this.jwtSecret, {
        algorithms: ["HS256"],
      }) as SupabaseJwtPayload;
    } catch (localJwtErr: any) {
      this.logger.debug(
        `Vérification HS256 (${localJwtErr.message}), tentative JWKS ES256...`,
      );

      // Méthode A2 (ES256) : clé publique JWKS du projet Supabase
      try {
        const jwks = await this.fetchJwks();
        const decoded = jwt.decode(token, { complete: true });
        const kid = decoded?.header?.kid;
        const jwk = jwks?.keys?.find((k: any) => k.kid === kid) || jwks?.keys?.[0];
        if (jwk) {
          const publicKey = createPublicKey({ key: jwk, format: "jwk" });
          payload = jwt.verify(token, publicKey, {
            algorithms: ["ES256"],
          }) as SupabaseJwtPayload;
        }
      } catch (jwksErr: any) {
        this.logger.debug(`Validation JWKS échouée : ${jwksErr.message}`);
      }

      // Méthode B : Validation en ligne via l'API Supabase Auth
      if (!payload && this.supabaseAdmin) {
        try {
          const { data, error } = await this.supabaseAdmin.auth.getUser(token);
          if (!error && data?.user) {
            payload = {
              sub: data.user.id,
              email: data.user.email,
              role: data.user.role,
              aud: data.user.aud,
              user_metadata: data.user.user_metadata,
              app_metadata: data.user.app_metadata,
            };
          }
        } catch (adminErr: any) {
          this.logger.debug(
            `Supabase Admin validation error: ${adminErr.message}`,
          );
        }
      }

      // Aucun décodage sans vérification de signature n'est toléré : un jeton
      // inconnu ou falsifié donne un 401, y compris hors production.
      if (!payload) {
        throw new UnauthorizedException(
          `Validation du jeton impossible : ${localJwtErr.message}`,
        );
      }
    }

    if (!payload || !payload.sub) {
      throw new UnauthorizedException(
        "Jeton Supabase malformé : identifiant 'sub' introuvable.",
      );
    }

    // 5. Synchronisation & Auto-Provisioning Prisma PostgreSQL
    const prismaUser = await this.findOrCreatePrismaUser(payload);

    // 6. Injection dans l'objet request pour @CurrentUserId() et @CurrentUser()
    request.user = prismaUser;
    request.supabaseUser = payload;

    return true;
  }

  /** Récupère (avec cache mémoire 10 min) les clés publiques JWKS du projet. */
  private jwksCache: { keys: any[]; expiresAt: number } | null = null;
  private async fetchJwks(): Promise<{ keys: any[] } | null> {
    if (this.jwksCache && Date.now() < this.jwksCache.expiresAt) {
      return { keys: this.jwksCache.keys };
    }
    const projectRef =
      this.configService.get<string>("SUPABASE_PROJECT_REF") ||
      this.configService.get<string>("SUPABASE_URL")?.match(
        /https:\/\/([^.]+)\.supabase\.co/,
      )?.[1];
    const supabaseUrl =
      this.configService.get<string>("SUPABASE_URL") ||
      (projectRef ? `https://${projectRef}.supabase.co` : null);
    if (!supabaseUrl) return null;
    try {
      const res = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`);
      if (!res.ok) return null;
      const data = (await res.json()) as { keys: any[] };
      this.jwksCache = { keys: data.keys, expiresAt: Date.now() + 10 * 60_000 };
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Associe ou crée l'utilisateur dans PostgreSQL via Prisma avec un profil vierge (aucune donnée en dur)
   */
  private async findOrCreatePrismaUser(
    payload: SupabaseJwtPayload,
  ): Promise<User> {
    const supabaseId = payload.sub;
    const email = payload.email || `${supabaseId}@riles.app`;

    // Recherche de l'utilisateur par ID Supabase ou Email
    let user = await this.prisma.user.findFirst({
      where: {
        OR: [{ id: supabaseId }, { email }],
      },
      include: {
        rules: true,
        syncTokens: true,
      },
    });

    if (user) {
      return user;
    }

    // Extraction du nom et des initiales à partir des métadonnées d'authentification
    const rawName =
      payload.user_metadata?.full_name ||
      payload.user_metadata?.name ||
      (payload.email ? payload.email.split("@")[0] : "Athlète");

    const initials =
      rawName
        .split(" ")
        .map((part: string) => part[0])
        .join("")
        .toUpperCase()
        .slice(0, 2) || "AT";

    // Détermination du provider
    const providerStr = (
      payload.app_metadata?.provider ||
      payload.app_metadata?.providers?.[0] ||
      ""
    ).toLowerCase();

    let authProvider: AuthProvider = AuthProvider.EMAIL;
    if (providerStr.includes("apple")) {
      authProvider = AuthProvider.APPLE;
    } else if (providerStr.includes("google")) {
      authProvider = AuthProvider.GOOGLE;
    }

    this.logger.log(
      `🆕 Nouvel utilisateur Supabase détecté (${supabaseId} - ${email}). Création d'un profil vierge dans Prisma...`,
    );

    // Création du profil vierge en base PostgreSQL (aucun objectif, règle ou
    // appareil en dur — RILES-014 : statistiques à zéro, pas de LifeRules ni
    // de SyncToken créés à l'inscription).
    // Upsert (et non create) pour absorber la race condition lors de requêtes
    // parallèles à la première connexion : « Unique constraint failed on (id) ».
    user = await this.prisma.user.upsert({
      where: { id: supabaseId },
      update: {},
      create: {
        id: supabaseId,
        email,
        name: rawName,
        initials,
        planType: PlanType.PRO,
        authProvider,
        readinessScore: 0,
        isOnboardingCompleted: false,
        activeGoalTitle: "",
        activeGoalTarget: "",
        activeGoalRaceDate: "",
        activeGoalWeeksRemaining: 0,
        activeGoalProgressPercentage: 0,
        activeWeeks: 0,
        totalKm: 0,
        completedRaces: 0,
        mainGoal: null,
        selectedSports: [],
      },
      include: {
        rules: true,
        syncTokens: true,
      },
    });

    return user;
  }
}
