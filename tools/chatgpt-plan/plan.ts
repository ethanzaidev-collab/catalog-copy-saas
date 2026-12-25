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
import { link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createSocket } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRemoteJWKSet, jwtVerify } from "jose";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { DECLINED, parseAnswer, type Ask } from "@/core/writer/ask";
import type { Prompt } from "@/core/writer/prompt";
import { WriterStopped, type Tokens } from "@/core/writer/types";

export const OPENAI = {
  issuer: "https://auth.openai.com",
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  /** The address of the API, and what the token is for. */
  api: "https://api.openai.com/v1",
};
export type Services = typeof OPENAI;

const APP_NAME = "Factseam";
/** Stands where the app expects an API key, so that its pages know a model writes. It is never sent anywhere. */
export const NO_KEY = "chatgpt-plan";
const NOT_REGISTERED = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CALLBACK = "/auth/callback";
const PORTS = [1455, 1456, 1457, 1458, 1459, 1460];
const RENEW_BEFORE = 5 * 60_000;
const SIGN_IN = "Run `npm run plan login`.";
/** Signing out waits for OpenAI twice, half a minute each at most. Twice that, and the holder is not coming back. */
const LOCK_TOO_OLD = 120_000;

/** Whether a process with this number exists. When that cannot be told, it is taken to exist. */
function runs(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
export const USAGE = "https://chatgpt.com/settings/usage";
/** These say that the refresh token is of no use any more. Anything else may pass, and then the token is kept. */
const LOST = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

/** Its message can be shown as it is. No token ever gets into one. */
export class PlanError extends Error {}
/** Only a new sign-in helps. Everything else may pass by itself. */
export class NotSignedIn extends PlanError {}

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
  /** A token the API turned down although its time was not up. */
  #refused: string | undefined;
  constructor(
    readonly file = ".data/chatgpt-plan.json",
    readonly services: Services = OPENAI,
    /** How long to wait for another process that is busy with the sign-in. */
    readonly patience = 45_000,
    /** How processes keep out of each other's way: see #alone. */
    readonly lock: "kernel" | "file" = process.platform === "linux" || process.platform === "win32" ? "kernel" : "file",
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
    let answer: URLSearchParams | undefined;
    const timer = new AbortController();
    try {
      open(address);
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
    const { jwks_uri, issuer: named } = body as { jwks_uri?: string; issuer?: string };
    try {
      if (named !== issuer) throw new Error("the configuration is somebody else's");
      const { payload } = await jwtVerify(idToken, createRemoteJWKSet(new URL(jwks_uri!)), { issuer, audience, algorithms: ["RS256", "PS256", "ES256"], requiredClaims: ["sub", "exp", "iat"] });
      if (payload.nonce === nonce) return payload.sub!;
    } catch {
      // Which check failed is of no use to whoever reads the message; the answer is the same.
    }
    throw new PlanError("The identity that came back could not be verified. Nothing was saved.");
  }

  /**
   * One process at a time. A renewal replaces the refresh token, and using the old one a second time ends the sign-in.
   *
   * On Linux and Windows the lock is a name the kernel holds for a process and gives back the moment that process
   * ends, however it ends. Nothing is left behind, so nothing ever has to be cleared away, and that is the whole
   * point: with six processes starting at once, a lock file with clearing away let two of them in, 7 times in 15.
   * Elsewhere (macOS has no such name without a file) the lock file is all there is: see #withLockFile.
   */
  async #alone<Result>(work: () => Promise<Result>): Promise<Result> {
    if (this.lock === "file") return this.#withLockFile(work);
    const id = createHash("sha256").update(path.resolve(this.file)).digest("hex").slice(0, 24);
    // An abstract socket on Linux, a named pipe on Windows. Neither is a file, and neither is a port.
    const name = process.platform === "win32" ? `\\\\.\\pipe\\factseam-plan-${id}` : `\0factseam-plan-${id}`;
    for (const until = Date.now() + this.patience; ; ) {
      const gate = createSocket();
      const held = await new Promise<boolean>((resolve) => {
        gate.once("error", () => resolve(false));
        gate.listen(name, () => resolve(true));
      });
      if (held) {
        try {
          return await work();
        } finally {
          await new Promise((resolve) => gate.close(resolve));
        }
      }
      if (Date.now() > until) throw new PlanError("Another process is busy with the sign-in. Try again in a moment.");
      await sleep(50);
    }
  }

  /**
   * The lock as a file that says who holds it. It appears with its content in one step (a link), so nobody reads half
   * of one. A lock whose process is gone, or that is older than anything done here can take, is moved away before it
   * is removed: moving happens to one of those who try and to none of the others. Whoever moved a lock that turns out
   * to be a new one, made between the look and the grab, puts it back.
   * This keeps two processes apart. Three at the very same moment can still get two of them in.
   */
  async #withLockFile<Result>(work: () => Promise<Result>): Promise<Result> {
    const lock = `${this.file}.lock`;
    const mine = `${process.pid} ${randomUUID()}`;
    await mkdir(path.dirname(this.file), { recursive: true });
    for (const until = Date.now() + this.patience; ; ) {
      const draft = `${lock}.${randomUUID()}`;
      await writeFile(draft, mine, { mode: 0o600, flag: "wx" });
      const held = await link(draft, lock).then(() => true, () => false);
      await rm(draft, { force: true });
      if (held) break;
      if (await this.#clearedAway(lock)) continue;
      if (Date.now() > until) throw new PlanError("Another process is busy with the sign-in. Try again in a moment.");
      await sleep(50);
    }
    try {
      return await work();
    } finally {
      // Not if somebody took it for abandoned: then it is theirs now.
      if ((await readFile(lock, "utf8").catch(() => "")) === mine) await rm(lock, { force: true });
    }
  }

  /** True when the lock is gone, by this hand or another, so that it is worth trying again at once. */
  async #clearedAway(lock: string): Promise<boolean> {
    const seen = await readFile(lock, "utf8").catch(() => undefined);
    if (seen === undefined) return true;
    const age = await stat(lock).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
    if (runs(Number.parseInt(seen, 10)) && age < LOCK_TOO_OLD) return false;
    const aside = `${lock}.${randomUUID()}`;
    if (!(await rename(lock, aside).then(() => true, () => false))) return true;
    if ((await readFile(aside, "utf8").catch(() => seen)) !== seen) await link(aside, lock).catch(() => undefined);
    await rm(aside, { force: true });
    return true;
  }

  /**
   * A token that is good for a request now. `refused` is one the API has just turned down: then a newer one is fetched,
   * whatever the clock says. In one process there is one renewal at a time, however many ask.
   */
  async token(refused?: string): Promise<string> {
    if (refused) this.#refused = refused;
    const next = () => (this.#renewing ??= this.#fresh().finally(() => (this.#renewing = undefined)));
    const token = await next();
    // A renewal that was on its way before the refusal may still hand out the old one.
    return token === refused ? next() : token;
  }

  async #fresh(): Promise<string> {
    const good = (saved: Saved | undefined) => {
      const { access, expiresAt } = saved?.tokens ?? { access: undefined, expiresAt: 0 };
      return access && access !== this.#refused && expiresAt - Date.now() > RENEW_BEFORE ? access : undefined;
    };
    return (
      good(await this.read()) ??
      this.#alone(async () => {
        const saved = await this.read();
        if (!saved?.tokens || !saved.clientId) throw new NotSignedIn(`Not signed in with ChatGPT. ${SIGN_IN}`);
        // Another process may have renewed it while this one waited.
        const meanwhile = good(saved);
        if (meanwhile) return meanwhile;
        const { status, body } = await post(this.services.token, { grant_type: "refresh_token", client_id: saved.clientId, refresh_token: saved.tokens.refresh, resource: this.services.api });
        const answer = body as TokenAnswer;
        if (status === 200 && answer.access_token) {
          await this.#write({ ...saved, tokens: { access: answer.access_token, refresh: answer.refresh_token ?? saved.tokens.refresh, expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000 } });
          return answer.access_token;
        }
        if (LOST.has(codeOf(answer))) {
          await this.#write({ ...saved, tokens: undefined });
          throw new NotSignedIn(`The sign-in with ChatGPT is no longer valid. ${SIGN_IN}`);
        }
        throw new PlanError(`The sign-in could not be renewed just now (HTTP ${status}).`);
      })
    );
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
  logout(): Promise<boolean> {
    return this.#alone(async () => {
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
    });
  }
}

const LIMIT = "subscription_sharing_usage_limit_exceeded";
const STOP: Record<string, string> = {
  [LIMIT]: `The limit of the ChatGPT plan, or of this app on it, is reached. See ${USAGE}`,
  subscription_sharing_user_not_eligible: "This ChatGPT account cannot be used for requests of an app. Set an API key instead.",
  subscription_sharing_unsupported_capability: "The ChatGPT plan does not support this request or this model.",
};

const BUSY = new Set(["subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"]);

/** What the service answered in the place of copy. Only status and code are kept: its message may repeat what was sent. */
class Turned extends Error {
  readonly code: string;
  constructor(readonly status: number | undefined, from: unknown) {
    super("the ChatGPT plan turned the request down");
    const { code } = (from ?? {}) as { code?: unknown };
    this.code = typeof code === "string" && /^[\w.-]{1,60}$/.test(code) ? code : "";
  }
}

/** One request, as a stream: this route gives nothing else, and takes no limit on the length. */
async function once<Shape extends z.ZodType>(session: Session, token: string, prompt: Prompt, shape: Shape, model: string): Promise<{ value: z.output<Shape>; tokens: Tokens }> {
  const client = new OpenAI({ apiKey: token, baseURL: session.services.api, maxRetries: 0, timeout: 120_000 });
  try {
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
      if (event.type === "response.failed") throw new Turned(undefined, event.response.error);
      if (event.type === "error") throw new Turned(undefined, event);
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
  } catch (error) {
    if (error instanceof OpenAI.APIConnectionError) throw new Error("the ChatGPT plan could not be reached");
    // Also for an error in the middle of a stream: the library throws those without a status.
    if (error instanceof OpenAI.APIError) throw new Turned(error.status as number | undefined, error);
    throw error;
  }
  throw new Error("the answer broke off");
}

/**
 * The same prompts and shapes as with an API key; only the way there differs. What cannot get better stops the
 * product for good (WriterStopped); everything else is thrown as it is and goes back to the queue.
 * `pauses`: how long to wait before asking a busy service again. `rest`: how long to leave it alone once a limit is reached.
 */
export function askOnPlan(session: Session, { pauses = [1_500, 4_000], rest = 5 * 60_000 } = {}): Ask {
  let fullUntil = 0;
  return async (prompt, shape, model) => {
    let refused: string | undefined;
    for (let attempt = 0; ; ) {
      // Once the limit is reached, the rest of a batch does not knock again for a while.
      if (Date.now() < fullUntil) throw new WriterStopped(STOP[LIMIT]!);
      const token = await session.token(refused).catch((error: unknown) => {
        throw error instanceof NotSignedIn ? new WriterStopped(error.message) : error;
      });
      try {
        return await once(session, token, prompt, shape, model);
      } catch (error) {
        if (!(error instanceof Turned)) throw error;
        const { status, code } = error;
        // A token can be turned down before its time is up. Only when a new one fares no better does the person have to sign in again.
        if (status === 401 && !refused) {
          refused = token;
          continue;
        }
        const pause = pauses[attempt++];
        if ((status === 503 || BUSY.has(code)) && pause !== undefined) {
          await sleep(pause);
          continue;
        }
        if (code === LIMIT) fullUntil = Date.now() + rest;
        const stop = STOP[code] ?? (status === 401 || status === 403 ? `ChatGPT did not accept the sign-in or this use of it. Look at ${USAGE}, or sign in again.` : undefined);
        if (stop) throw new WriterStopped(stop);
        throw new Error(status ? `the ChatGPT plan answered ${status}` : `the model failed${code ? `: ${code}` : ""}`);
      }
    }
  };
}
