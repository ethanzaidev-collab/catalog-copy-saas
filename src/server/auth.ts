/**
 * Sign-in by e-mail link. The library keeps users, sessions and one-time tokens; teams and roles are ours.
 *
 * Its HTTP endpoints (more than thirty, password sign-up among them) are not mounted at all. The three
 * calls the app needs are made from Server Actions, and tests/e2e checks that /api/auth answers 404.
 */
import "server-only";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins";
import pg from "pg";
import { env } from "./env";
import { sendMail } from "./mail";

export const LINK_MINUTES = 10;

export function buildAuth(settings: { databaseUrl: string; appUrl: string; secret: string }) {
  const pool = new pg.Pool({
    connectionString: settings.databaseUrl,
    max: 5,
    application_name: "factseam-auth",
    options: "-c search_path=auth",
  });
  pool.on("error", (error) => console.error("sign-in database connection lost:", error.message));
  return betterAuth({
    appName: "Factseam",
    baseURL: settings.appUrl,
    secret: settings.secret,
    database: pool,
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    advanced: { ipAddress: { disableIpTracking: true } },
    telemetry: { enabled: false },
    plugins: [
      magicLink({
        expiresIn: LINK_MINUTES * 60,
        // The default is to store the token as it is. Hashed, a copy of the table signs nobody in.
        storeToken: "hashed",
        sendMagicLink: async ({ email, token }) => {
          // Not the library's own link: that one signs in on GET, and mail scanners open links before people do.
          const url = `${settings.appUrl}/sign-in/confirm?token=${encodeURIComponent(token)}`;
          await sendMail({
            to: email,
            subject: "Your sign-in link for Factseam",
            lines: [
              "Use this link to sign in to Factseam.",
              `It works once and expires in ${LINK_MINUTES} minutes. If you did not ask for it, you can ignore this message.`,
            ],
            button: { label: "Sign in", url },
          });
        },
      }),
      nextCookies(), // has to be the last one
    ],
  });
}

const holder = globalThis as unknown as { factseamAuth?: ReturnType<typeof buildAuth> };

export function auth() {
  holder.factseamAuth ??= buildAuth({ databaseUrl: env().authDatabaseUrl, appUrl: env().appUrl, secret: env().authSecret });
  return holder.factseamAuth;
}
