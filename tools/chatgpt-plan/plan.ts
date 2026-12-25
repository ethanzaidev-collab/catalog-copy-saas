/**
 * Lets the ChatGPT plan of the person at this machine write the copy, with OpenAI's "Sign in with ChatGPT" for
 * open-source apps. It is here to record the demo and to try the app without an API key.
 *
 * It is kept out of the app and out of the container image on purpose. A plan may serve only the person who signed
 * in (https://openai.com/policies/sign-in-with-chatgpt-terms/), and the app serves many teams: a deployment needs an
 * API key. The evaluation does not use it either.
 *
 * The contract: https://developers.openai.com/siwc/token-sharing-open-source (read 2026-12-25). There is no client
 * secret. The first sign-in registers this copy of the app as an agent the person names and approves in the browser.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRemoteJWKSet, jwtVerify } from "jose";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { DECLINED, parseAnswer, type Ask } from "@/core/writer/ask";
import { WriterStopped } from "@/core/writer/types";

export const OPENAI = {
  issuer: "https://auth.openai.com",
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  /** The address of the API, and what the token is for. */
  api: "https://api.openai.com/v1",
};
export type Services = typeof OPENAI;

const APP_NAME = "Factseam";
const NOT_REGISTERED = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CALLBACK = "/auth/callback";
const PORTS = [1455, 1456, 1457, 1458, 1459, 1460];
const RENEW_BEFORE = 5 * 60_000;
const SIGN_IN = "Run `npm run plan login`.";
export const USAGE = "https://chatgpt.com/settings/usage";
/** These say that the refresh token is of no use any more. Anything else may pass, and then the token is kept. */
const LOST = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

/** Its message can be shown as it is. No token ever gets into one. */
export class PlanError extends Error {}

interface Saved {
  /** An opaque name for this machine. */
  hostId: string;
  clientId?: string;
  /** The account's id, to notice another account. Name and address come with the sign-in and are not kept. */
  subject?: string;
  model?: string;
  tokens?: { access: string; refresh: string; expiresAt: number };
}
interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string | { code?: string };
}

export interface LoginOptions {
  /** Opens the address in the browser of whoever is signing in. */
  open(url: string): void;
  say(text: string): void;
  /** Lines typed or pasted, for a browser on another computer, which cannot reach the listener here. */
  lines?: AsyncIterable<string>;
  patience?: number;
}

const secret = () => randomBytes(32).toString("base64url");

async function send(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new PlanError("OpenAI could not be reached.");
  }
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
const post = (url: string, fields: Record<string, string>) => send(url, { method: "POST", body: new URLSearchParams(fields) });
const codeOf = ({ error }: TokenAnswer) => (typeof error === "string" ? error : (error?.code ?? ""));

async function listen(server: Server): Promise<number> {
  for (const port of PORTS) {
    const free = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (free) return port;
  }
  throw new PlanError(`None of the ports ${PORTS[0]} to ${PORTS.at(-1)} is free for the answer of the browser.`);
}

export class Session {
  #renewing: Promise<string> | undefined;
  constructor(
    readonly file = ".data/chatgpt-plan.json",
    readonly services: Services = OPENAI,
  ) {}

  async read(): Promise<Saved | undefined> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Saved;
    } catch {
      return undefined;
    }
  }

  /** The whole file at once, for its owner only. */
  async #write(saved: Saved): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const draft = `${this.file}.${randomUUID()}`;
    await writeFile(draft, JSON.stringify(saved, null, 1), { mode: 0o600, flag: "wx" });
    await rename(draft, this.file);
  }

  async login({ open, say, lines, patience = 10 * 60_000 }: LoginOptions): Promise<void> {
    const saved: Saved = (await this.read()) ?? { hostId: `urn:uuid:${randomUUID()}` };
    const [state, nonce, verifier] = [secret(), secret(), secret()];

    /** Only an answer that carries this attempt's state counts; anything else that knocks is turned away. */
    let accept!: (answer: URLSearchParams) => void;
    const answered = new Promise<URLSearchParams>((resolve) => (accept = resolve));
    const take = (address: string): boolean => {
      const url = URL.parse(address, "http://127.0.0.1");
      const ours = url?.pathname === CALLBACK && url.searchParams.get("state") === state;
      if (ours) accept(url.searchParams);
      return ours;
    };
    const server = createServer((request, response) => {
      const ours = take(request.url ?? "");
      response.writeHead(ours ? 200 : 404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" });
      response.end(ours ? `${APP_NAME}: you can close this page and go back to the terminal.` : "Nothing here.");
    });
    const redirect = `http://127.0.0.1:${await listen(server)}${CALLBACK}`;
    const { services } = this;
    const query = new URLSearchParams({
      client_id: saved.clientId ?? NOT_REGISTERED,
      ...(saved.clientId ? {} : { agent_name_hint: APP_NAME }),
      ext_agent_host_id: saved.hostId,
      response_type: "code",
      redirect_uri: redirect,
      scope: SCOPES,
      resource: services.api,
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const address = `${services.authorize}?${query}`;
    say(
      `${APP_NAME} asks to send requests on your ChatGPT plan, for copy that you start on this machine and nothing else.\n` +
        `The sign-in also carries your name and e-mail address; they are not kept. What is kept is in ${this.file}, for you only: treat it like a password.\n\n` +
        `Continue with ChatGPT in your browser. If it does not open, go to:\n\n${address}\n`,
    );
    open(address);

    let answer: URLSearchParams | undefined;
    const timer = new AbortController();
    try {
      if (lines) {
        say("Is the browser on another computer? Then its last page will not load. Copy the address of that page, paste it here and press Enter.\n");
        void (async () => {
          for await (const line of lines) if (line.trim() && !take(line.trim())) say("That address does not belong to this sign-in.");
        })();
      }
      answer = await Promise.race([answered, sleep(patience, undefined, { signal: timer.signal })]);
    } finally {
      timer.abort();
      server.close();
    }
    if (!answer) throw new PlanError("No answer came from the browser in time. Run the login again.");
    if (answer.get("error")) throw new PlanError(answer.get("error") === "access_denied" ? "The sign-in was declined in the browser." : "The sign-in failed. Run the login again.");
    const issued = answer.get("client_id");
    const clientId = saved.clientId ?? issued;
    if (!clientId || clientId === NOT_REGISTERED || (issued && issued !== clientId)) throw new PlanError("The sign-in came back for another registration. Nothing was saved.");

    const { status, body } = await post(services.token, {
      grant_type: "authorization_code",
      client_id: clientId,
      code: answer.get("code") ?? "",
      code_verifier: verifier,
      redirect_uri: redirect,
      resource: services.api,
    });
    const tokens = body as TokenAnswer;
    if (status !== 200 || !tokens.access_token || !tokens.id_token) throw new PlanError(`The sign-in could not be completed (HTTP ${status}). Run the login again.`);
    const subject = await this.#whoSignedIn(tokens.id_token, clientId, nonce);
    if (saved.subject && saved.subject !== subject) throw new PlanError(`This is another ChatGPT account than before. To change accounts, delete ${this.file} first.`);

    const allowed = (tokens.scope ?? "").split(" ").includes(PLAN_SCOPE) && tokens.refresh_token;
    const { hostId, model } = saved;
    await this.#write({
      hostId,
      clientId,
      subject,
      ...(model ? { model } : {}),
      ...(allowed ? { tokens: { access: tokens.access_token, refresh: tokens.refresh_token!, expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000 } } : {}),
    });
    if (!allowed) throw new PlanError("You are signed in, but the use of your plan was not allowed. Run the login again and allow it, or set an API key.");
  }

  async #whoSignedIn(idToken: string, audience: string, nonce: string): Promise<string> {
    const { issuer } = this.services;
    const { body } = await send(`${issuer}/.well-known/openid-configuration`, {});
    const { jwks_uri } = body as { jwks_uri?: string };
    try {
      const { payload } = await jwtVerify(idToken, createRemoteJWKSet(new URL(jwks_uri!)), { issuer, audience, algorithms: ["RS256", "PS256", "ES256"], requiredClaims: ["sub", "exp", "iat"] });
      if (payload.nonce === nonce) return payload.sub!;
    } catch {
      // Which check failed is of no use to whoever reads the message; the answer is the same.
    }
    throw new PlanError("The identity that came back could not be verified. Nothing was saved.");
  }

  /** A token that is good for a request now. Renewals are done one at a time, because each one replaces the refresh token. */
  token(): Promise<string> {
    this.#renewing ??= this.#fresh().finally(() => (this.#renewing = undefined));
    return this.#renewing;
  }

  async #fresh(): Promise<string> {
    const saved = await this.read();
    if (!saved?.tokens || !saved.clientId) throw new PlanError(`Not signed in with ChatGPT. ${SIGN_IN}`);
    if (saved.tokens.expiresAt - Date.now() > RENEW_BEFORE) return saved.tokens.access;
    const { status, body } = await post(this.services.token, { grant_type: "refresh_token", client_id: saved.clientId, refresh_token: saved.tokens.refresh, resource: this.services.api });
    const answer = body as TokenAnswer;
    if (status === 200 && answer.access_token) {
      await this.#write({ ...saved, tokens: { access: answer.access_token, refresh: answer.refresh_token ?? saved.tokens.refresh, expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000 } });
      return answer.access_token;
    }
    if (LOST.has(codeOf(answer))) {
      await this.#write({ ...saved, tokens: undefined });
      throw new PlanError(`The sign-in with ChatGPT is no longer valid. ${SIGN_IN}`);
    }
    throw new PlanError(`The sign-in could not be renewed just now (HTTP ${status}).`);
  }

  /** The models this account may use on its plan. */
  async models(): Promise<string[]> {
    const { status, body } = await send(`${this.services.api}/models`, { headers: { authorization: `Bearer ${await this.token()}` } });
    const { models } = body as { models?: { slug?: string; visibility?: string }[] };
    if (status !== 200 || !Array.isArray(models)) throw new PlanError(`The list of models could not be read (HTTP ${status}).`);
    return models.flatMap(({ slug, visibility }) => (slug && visibility === "list" ? [slug] : []));
  }

  /** CHATGPT_MODEL, or the newest of the middle tier. The flagship is listed first and uses up a plan several times faster. */
  async model(): Promise<string> {
    if (process.env.CHATGPT_MODEL) return process.env.CHATGPT_MODEL;
    const saved = await this.read();
    if (saved?.model) return saved.model;
    const available = await this.models();
    const model = available.find((name) => name.endsWith("-sol")) ?? available.find((name) => name.endsWith("-terra")) ?? available[0];
    if (!model) throw new PlanError("This account lists no model that can be used on its plan.");
    await this.#write({ ...(await this.read())!, model });
    return model;
  }

  /** Whether OpenAI confirmed that the sign-in is ended. The registration is kept for the next one. */
  async logout(): Promise<boolean> {
    const saved = await this.read();
    if (!saved?.tokens) return true;
    let ended = false;
    try {
      const { body } = await send(`${this.services.issuer}/.well-known/openid-configuration`, {});
      const { revocation_endpoint } = body as { revocation_endpoint?: string };
      if (revocation_endpoint) ended = (await post(revocation_endpoint, { token: saved.tokens.refresh, token_type_hint: "refresh_token", client_id: saved.clientId! })).status === 200;
    } catch {
      // Forgotten here either way; the caller says that it was not confirmed.
    }
    await this.#write({ ...saved, tokens: undefined });
    return ended;
  }
}

const LIMIT = "subscription_sharing_usage_limit_exceeded";
const STOP: Record<string, string> = {
  [LIMIT]: `The limit of the ChatGPT plan, or of this app on it, is reached. See ${USAGE}`,
  subscription_sharing_user_not_eligible: "This ChatGPT account cannot be used for requests of an app. Set an API key instead.",
  subscription_sharing_unsupported_capability: "The ChatGPT plan does not support this request or this model.",
};

/** The same prompts and shapes as with an API key; only the way there differs. This route is always a stream, and takes no limit on the length. */
export function askOnPlan(session: Session): Ask {
  let over: WriterStopped | undefined;
  const once: Ask = async (prompt, shape, model) => {
    const client = new OpenAI({ apiKey: await session.token(), baseURL: session.services.api, maxRetries: 0, timeout: 120_000 });
    const stream = await client.responses.create({
      model,
      instructions: prompt.system,
      input: [{ role: "user", content: prompt.user }],
      text: { format: zodTextFormat(shape, "answer") },
      store: false,
      stream: true,
    });
    let text = "";
    let declined = false;
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") text += event.delta;
      if (event.type === "response.refusal.delta" || event.type === "response.refusal.done") declined = true;
      if (event.type === "response.failed") throw new Error(`the model failed: ${event.response.error?.code ?? "no reason given"}`);
      if (event.type === "response.incomplete") {
        const reason = event.response.incomplete_details?.reason;
        if (reason === "content_filter") throw new WriterStopped(DECLINED);
        throw new Error(`the model stopped early: ${reason}`);
      }
      // The only event that means the answer is whole.
      if (event.type === "response.completed") {
        if (declined) throw new WriterStopped(DECLINED);
        const { usage } = event.response;
        return { value: parseAnswer(text, shape), tokens: { input: usage?.input_tokens ?? 0, output: usage?.output_tokens ?? 0 } };
      }
    }
    throw new Error("the answer broke off");
  };
  return async (prompt, shape, model) => {
    for (const pause of [1_500, 4_000, 0]) {
      // Once the limit is reached, the rest of a batch does not knock again.
      if (over) throw over;
      try {
        return await once(prompt, shape, model);
      } catch (error) {
        if (error instanceof PlanError) throw new WriterStopped(error.message);
        if (!(error instanceof OpenAI.APIError)) throw error;
        const { status, code } = error as { status?: number; code?: string | null };
        if (status === 503 && pause) {
          await sleep(pause);
          continue;
        }
        const stop = STOP[code ?? ""] ?? (status === 401 || status === 403 ? `ChatGPT did not accept the sign-in or this use of it. Look at ${USAGE}, or sign in again.` : undefined);
        const stopped = stop ? new WriterStopped(stop) : undefined;
        if (code === LIMIT) over = stopped;
        throw stopped ?? new Error(status ? `the ChatGPT plan answered ${status}` : "the ChatGPT plan could not be reached");
      }
    }
    throw new Error("the ChatGPT plan is not answering");
  };
}
