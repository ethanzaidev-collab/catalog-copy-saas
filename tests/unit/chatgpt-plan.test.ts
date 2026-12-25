/**
 * The sign-in with ChatGPT and the requests on a plan, against a server on this machine that keeps to OpenAI's
 * published contract and turns away whatever does not. Nothing here has been sent to OpenAI.
 */
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { DEFAULT_VOICE } from "@/core/types";
import { modelsFromAsk } from "@/core/writer/ask";
import { WriterStopped } from "@/core/writer/types";
import { OPEN_CHANNEL, product } from "../support/facts";
import { askOnPlan, NotSignedIn, PlanError, Session, type Services } from "../../tools/chatgpt-plan/plan";

const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const seg = (text: string, ...sources: string[]) => ({ text, sources });
const COPY = { title: seg("Cork mug", "f1"), bullets: [seg("Made of cork.", "f3")], description: [seg("Holds 300 ml.", "f4")] };
const REQUEST = { facts: product("Cork mug", "Drinkware", { Material: "Cork", Capacity: "300 ml" }), channel: OPEN_CHANNEL, voice: DEFAULT_VOICE };

let keys: { publicKey: CryptoKey; privateKey: CryptoKey };
let wrongKey: CryptoKey;
let services: Services;
/** What OpenAI's side knows, and how it is told to misbehave. */
let grants: Map<string, { challenge: string; redirect: string; nonce: string; client: string }>;
let refreshable: Set<string>;
let good: Set<string>;
let world: { duringRenewal?: () => void; hold?: Promise<"go on" | "drop">; named?: string; scope: string; subject: string; identity: Record<string, unknown>; forged: boolean; lives: number; refresh?: { status: number; body: unknown }; events: (() => { status?: number; body?: unknown; events?: object[] })[] };
let seen: { path: string; fields: URLSearchParams; body: Record<string, unknown> }[];

const issue = () => {
  const [access, refresh] = [`access-${randomUUID()}`, `refresh-${randomUUID()}`];
  good.add(access);
  refreshable.add(refresh);
  return { access_token: access, refresh_token: refresh, expires_in: world.lives, scope: world.scope };
};
const completed = { type: "response.completed", response: { output: [], usage: { input_tokens: 120, output_tokens: 45 } } };
const delta = (text: string) => ({ type: "response.output_text.delta", delta: text });
const says = (value: unknown) => () => ({ events: [delta(JSON.stringify(value).slice(0, 20)), delta(JSON.stringify(value).slice(20)), completed] });

const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString();
  const json = request.headers["content-type"]?.startsWith("application/json");
  const fields = new URLSearchParams(json ? "" : raw);
  const body = json ? (JSON.parse(raw) as Record<string, unknown>) : {};
  seen.push({ path: request.url!, fields, body });
  const reply = (status: number, value: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (request.url === "/.well-known/openid-configuration") return reply(200, { issuer: world.named ?? services.issuer, jwks_uri: `${services.issuer}/keys`, revocation_endpoint: `${services.issuer}/revoke` });
  if (request.url === "/keys") return reply(200, { keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k", alg: "RS256" }] });
  if (request.url === "/revoke") return refreshable.delete(fields.get("token")!) ? reply(200, {}) : reply(400, {});
  if (request.url === "/token") {
    if (fields.get("resource") !== services.api) return reply(400, { error: "invalid_target" });
    if (fields.get("grant_type") === "refresh_token") {
      world.duringRenewal?.();
      const { hold } = world;
      world.hold = undefined;
      if ((await hold) === "drop") return reply(503, {});
      if (world.refresh) return reply(world.refresh.status, world.refresh.body);
      // Good once: the second use of the same token is refused.
      return refreshable.delete(fields.get("refresh_token")!) ? reply(200, issue()) : reply(400, { error: { code: "refresh_token_reused" } });
    }
    const grant = grants.get(fields.get("code")!);
    grants.delete(fields.get("code")!);
    const proven = createHash("sha256").update(fields.get("code_verifier")!).digest("base64url") === grant?.challenge;
    if (!grant || !proven || fields.get("client_id") !== grant.client || fields.get("redirect_uri") !== grant.redirect) return reply(400, { error: "invalid_grant" });
    const id = await new SignJWT({ nonce: grant.nonce, email: "someone@people.example", name: "Some One", ...world.identity })
      .setProtectedHeader({ alg: "RS256", kid: "k" })
      .setIssuer((world.identity.iss as string) ?? services.issuer)
      .setAudience((world.identity.aud as string) ?? grant.client)
      .setSubject(world.subject)
      .setIssuedAt()
      .setExpirationTime((world.identity.exp as number) ?? "1h")
      .sign(world.forged ? wrongKey : keys.privateKey);
    return reply(200, { ...issue(), id_token: id });
  }
  if (!good.has(request.headers.authorization?.replace("Bearer ", "") ?? "")) return reply(401, { error: { code: "invalid_api_key", message: `bad token ${request.headers.authorization}` } });
  if (request.url === "/v1/models") {
    return reply(200, { models: ["gpt-9-flagship", "gpt-9-terra", "gpt-9-sol", "gpt-8-sol", "gpt-hidden-sol"].map((slug) => ({ slug, visibility: slug.includes("hidden") ? "hide" : "list" })) });
  }
  // The narrow request this route takes. Anything more is refused.
  const extra = Object.keys(body).filter((name) => !["model", "instructions", "input", "text", "store", "stream"].includes(name));
  if (request.url !== "/v1/responses" || extra.length > 0 || body.store !== false || body.stream !== true) return reply(400, { error: { code: "subscription_sharing_unsupported_capability", param: extra[0] } });
  const answer = (world.events.length > 1 ? world.events.shift()! : world.events[0]!)();
  if (answer.status) return reply(answer.status, answer.body);
  response.writeHead(200, { "content-type": "text/event-stream" });
  // `bare`: without the line that names the event, which the library needs to see an error for itself.
  for (const { bare, ...event } of answer.events! as { type: string; bare?: boolean }[]) response.write(`${bare ? "" : `event: ${event.type}\n`}data: ${JSON.stringify(event)}\n\n`);
  response.end();
});

let folder: string;
let file: string;
beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  wrongKey = (await generateKeyPair("RS256")).privateKey;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  services = { issuer: base, authorize: `${base}/authorize`, token: `${base}/token`, api: `${base}/v1` };
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  mkdirSync(".data", { recursive: true });
  folder = mkdtempSync(".data/plan-test-");
  file = path.join(folder, "plan.json");
  grants = new Map();
  refreshable = new Set();
  good = new Set();
  seen = [];
  world = { scope: SCOPE, subject: "person-1", identity: {}, forged: false, lives: 3600, events: [says(COPY)] };
  return () => rmSync(folder, { recursive: true, force: true });
});

let asked: URLSearchParams;
/** The person and their browser: looks at the address, approves, and is sent back to the listener. */
const approves = (change: (back: URL) => void = () => undefined, go: (back: URL) => void = (back) => void fetch(back)) => (address: string) => {
  asked = new URL(address).searchParams;
  const client = asked.get("client_id") === "dynamic_agent_client" ? "oaiapp_1" : asked.get("client_id")!;
  const code = randomUUID();
  grants.set(code, { challenge: asked.get("code_challenge")!, redirect: asked.get("redirect_uri")!, nonce: asked.get("nonce")!, client });
  const back = new URL(asked.get("redirect_uri")!);
  back.search = new URLSearchParams({ code, state: asked.get("state")!, client_id: client }).toString();
  change(back);
  go(back);
};
const said: string[] = [];
const login = (session: Session, open = approves(), more: { lines?: AsyncIterable<string>; patience?: number } = {}) => session.login({ open, say: (text) => said.push(text), patience: 3_000, ...more });
const signedIn = async () => {
  const session = new Session(file, services);
  await login(session);
  seen.length = 0;
  return session;
};
const stored = () => JSON.parse(readFileSync(file, "utf8")) as { clientId: string; hostId: string; tokens?: { access: string; refresh: string; expiresAt: number } };
const problem = (work: Promise<unknown>) => work.then(() => undefined, (error: unknown) => error as Error);

test("the first sign-in registers this copy, and what is kept is for the owner of the file only", async () => {
  await signedIn();
  expect(Object.fromEntries(asked)).toMatchObject({ client_id: "dynamic_agent_client", agent_name_hint: "Factseam", scope: SCOPE, resource: services.api, response_type: "code", code_challenge_method: "S256" });
  expect(asked.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:14(5[5-9]|60)\/auth\/callback$/);
  expect(asked.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
  expect(stored()).toMatchObject({ clientId: "oaiapp_1", subject: "person-1", hostId: asked.get("ext_agent_host_id") });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // Their name and address came along and are not kept.
  expect(readFileSync(file, "utf8")).not.toMatch(/people\.example|Some One/);
});

test("later sign-ins reuse the registration, and another account is not taken for the same one", async () => {
  const session = await signedIn();
  const { hostId } = stored();
  await login(session);
  expect(asked.get("client_id")).toBe("oaiapp_1");
  expect(asked.has("agent_name_hint")).toBe(false);
  expect(asked.get("ext_agent_host_id")).toBe(hostId);
  const before = readFileSync(file, "utf8");
  world.subject = "person-2";
  expect((await problem(login(session)))?.message).toMatch(/another ChatGPT account/);
  expect((await problem(login(session, approves((back) => back.searchParams.set("client_id", "oaiapp_2")))))?.message).toMatch(/another registration/);
  expect(readFileSync(file, "utf8")).toBe(before);
});

test("an answer that is not for this attempt is turned away, and the real one still counts", async () => {
  const session = new Session(file, services);
  const answers: unknown[] = [];
  const knock = async (back: URL, change: (url: URL) => void) => {
    const url = new URL(back);
    url.searchParams.set("error", "access_denied");
    change(url);
    answers.push(await fetch(url).then((response) => response.status, () => "no answer"));
  };
  await login(
    session,
    approves(undefined, async (back) => {
      await knock(back, (url) => url.searchParams.set("state", "guess"));
      await knock(back, (url) => url.searchParams.delete("state"));
      await knock(back, (url) => (url.pathname = "/callback"));
      // It listens on 127.0.0.1 only, not even on another address of this machine.
      await knock(back, (url) => (url.hostname = "127.0.0.2"));
      await fetch(back);
    }),
  );
  expect(answers).toEqual([404, 404, 404, "no answer"]);
  expect(stored().tokens).toBeDefined();
});

test("a browser on another computer: the address of its last page can be pasted", async () => {
  let address!: (value: string) => void;
  const pasted = new Promise<string>((resolve) => (address = resolve));
  const lines = (async function* () {
    yield "http://127.0.0.1:1455/auth/callback?code=x&state=y";
    yield "";
    yield ` ${await pasted} `;
  })();
  said.length = 0;
  await login(new Session(file, services), approves(undefined, (back) => address(back.href)), { lines });
  expect(stored().tokens).toBeDefined();
  expect(said.filter((text) => text.startsWith("That address"))).toHaveLength(1);
});

test("nothing is saved when the person says no, never answers, or no registration comes back", async () => {
  const session = new Session(file, services);
  const cases: [Parameters<typeof login>[1], RegExp][] = [
    [approves((back) => back.searchParams.set("error", "access_denied")), /declined/],
    [approves((back) => back.searchParams.set("error", "<script>")), /^The sign-in failed\. Run the login again\.$/],
    [() => undefined, /in time/],
    [approves((back) => back.searchParams.set("client_id", "dynamic_agent_client")), /another registration/],
    [approves((back) => back.searchParams.delete("client_id")), /another registration/],
    [approves((back) => back.searchParams.set("code", "made-up")), /could not be completed \(HTTP 400\)/],
  ];
  for (const [open, message] of cases) {
    const error = await problem(login(session, open, { patience: 500 }));
    expect(error).toBeInstanceOf(PlanError);
    expect(error!.message).toMatch(message);
    expect(await session.read()).toBeUndefined();
  }
});

test.each<[string, Partial<typeof world>]>([
  ["another signature", { forged: true }],
  ["another nonce", { identity: { nonce: "other" } }],
  ["another issuer", { identity: { iss: "https://evil.example" } }],
  ["another audience", { identity: { aud: "oaiapp_9" } }],
  ["a time that has passed", { identity: { exp: 1_000_000 } }],
  ["keys from a configuration that names another issuer", { named: "https://evil.example" }],
])("an identity with %s is refused", async (_, change) => {
  Object.assign(world, change);
  const session = new Session(file, services);
  expect((await problem(login(session)))?.message).toMatch(/could not be verified/);
  expect(await session.read()).toBeUndefined();
});

test("signed in without leave to use the plan: the registration stays, no token does", async () => {
  world.scope = SCOPE.replace(" chatgpt.tokens.use.direct", "");
  const session = new Session(file, services);
  expect((await problem(login(session)))?.message).toMatch(/not allowed/);
  expect(stored()).toMatchObject({ clientId: "oaiapp_1" });
  expect(stored().tokens).toBeUndefined();
  expect((await problem(session.token()))?.message).toMatch(/Not signed in/);
});

test("a token about to run out is renewed once, however many ask for it", async () => {
  world.lives = 60;
  const session = await signedIn();
  const first = stored().tokens!;
  world.lives = 3600;
  const tokens = await Promise.all(Array.from({ length: 8 }, () => session.token()));
  expect(new Set(tokens).size).toBe(1);
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
  expect(stored().tokens!.refresh).not.toBe(first.refresh);
  expect(refreshable).toContain(stored().tokens!.refresh);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // The new one is good for a while.
  expect(await session.token()).toBe(tokens[0]);
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
});

test("two processes do not both use the same refresh token", async () => {
  world.lives = 60;
  await signedIn();
  world.lives = 3600;
  // Each has its own memory and only the file in common, as the worker and a command in the terminal have.
  const tokens = await Promise.all([new Session(file, services), new Session(file, services), new Session(file, services)].map((session) => session.token()));
  expect(new Set(tokens).size).toBe(1);
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
  expect(stored().tokens!.access).toBe(tokens[0]);
});

const gone = () => spawnSync(process.execPath, ["-e", ""]).pid!;
const run = promisify(execFile);

/** Processes of their own, which all ask for a token at the same moment. */
async function together(count: number, lock = "") {
  const at = String(Date.now() + 1_500);
  const each = Array.from({ length: count }, () => run(process.execPath, ["--import", "tsx", "tests/support/plan-process.ts", file, JSON.stringify(services), at, lock]));
  return (await Promise.all(each)).map(({ stdout }) => stdout.trim());
}

// The kernel's lock exists on Linux and Windows. Elsewhere this would test the lock file with more than it promises.
test.runIf(new Session().lock === "kernel")("six processes at the same moment: one of them renews, all get the new token", async () => {
  world.lives = 60;
  await signedIn();
  world.lives = 3600;
  const tokens = await together(6);
  expect(new Set(tokens)).toEqual(new Set([stored().tokens!.access]));
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
  expect(readdirSync(folder)).toEqual(["plan.json"]);
});

test("with a lock file, two processes at the same moment and a dead one's lock in the way", async () => {
  world.lives = 60;
  await signedIn();
  world.lives = 3600;
  writeFileSync(`${file}.lock`, `${gone()} left-behind`);
  const tokens = await together(2, "file");
  expect(new Set(tokens)).toEqual(new Set([stored().tokens!.access]));
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
  expect(readdirSync(folder)).toEqual(["plan.json"]);
});

const inside = async () => {
  while (!seen.some(({ path }) => path === "/token")) await new Promise((resolve) => setTimeout(resolve, 20));
};

test.runIf(new Session().lock === "kernel")("the kernel's lock: others wait while a renewal is on its way, and a killed process leaves nothing in the way", async () => {
  world.lives = 60;
  const session = new Session(file, services, 300);
  await login(session);
  world.lives = 3600;
  seen.length = 0;
  let answer!: (how: "go on" | "drop") => void;
  world.hold = new Promise((resolve) => (answer = resolve));
  const first = new Session(file, services).token();
  await inside();
  expect((await problem(session.token()))?.message).toMatch(/Another process is busy/);
  answer("go on");
  expect(await session.token()).toBe(await first);
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);

  // A sign-in kept in another file has a lock of its own.
  world.lives = 60;
  const elsewhere = new Session(path.join(folder, "other.json"), services, 300);
  await login(elsewhere);
  await login(session);
  world.lives = 3600;
  seen.length = 0;
  world.hold = new Promise((resolve) => (answer = resolve));
  const busy = session.token();
  await inside();
  expect(await elsewhere.token()).not.toBe(stored().tokens!.access);
  answer("go on");
  await busy;
  rmSync(elsewhere.file);

  // Now the one in the middle of it is another process, and it is killed there. Its request is never answered.
  world.lives = 60;
  await login(session);
  world.lives = 3600;
  seen.length = 0;
  world.hold = new Promise((resolve) => (answer = resolve));
  const killed = run(process.execPath, ["--import", "tsx", "tests/support/plan-process.ts", file, JSON.stringify(services), "0"]);
  // That it ends badly is the point.
  killed.catch(() => undefined);
  const { child } = killed;
  await inside();
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await ended;
  answer("drop");
  expect(await session.token()).toBe(stored().tokens!.access);
  expect(readdirSync(folder)).toEqual(["plan.json"]);
});

test("the lock of a process that is gone is taken at once; an old one of unknown origin too", async () => {
  for (const [content, minutesAgo] of [[`${gone()} x`, 0], ["", 10], [`${process.pid} hangs`, 10]] as const) {
    world.lives = 60;
    const session = new Session(file, services, 300, "file");
    await login(session);
    world.lives = 3600;
    writeFileSync(`${file}.lock`, content);
    const then = new Date(Date.now() - minutesAgo * 60_000);
    utimesSync(`${file}.lock`, then, then);
    expect(await session.token()).toBe(stored().tokens!.access);
    expect(existsSync(`${file}.lock`)).toBe(false);
  }
});

test("whoever was taken for gone does not remove the lock of who came after", async () => {
  world.lives = 60;
  const session = new Session(file, services, 300, "file");
  await login(session);
  world.duringRenewal = () => writeFileSync(`${file}.lock`, "1 the-next-one");
  await session.token();
  expect(readFileSync(`${file}.lock`, "utf8")).toBe("1 the-next-one");
});

test("the lock of a process that is alive is waited for, and never taken", async () => {
  world.lives = 60;
  const session = new Session(file, services, 400, "file");
  await login(session);
  seen.length = 0;
  // The second one does not say whose it is. It is new, so somebody is at work.
  let theirs = "";
  for (theirs of ["no number in here", `${process.pid} somebody-else`]) {
    writeFileSync(`${file}.lock`, theirs);
    expect((await problem(session.token()))?.message).toMatch(/Another process is busy/);
    expect(readFileSync(`${file}.lock`, "utf8")).toBe(theirs);
    expect(seen).toHaveLength(0);
  }
  // Once they are done, it goes on.
  setTimeout(() => rmSync(`${file}.lock`), 150);
  expect(await session.token()).toBe(stored().tokens!.access);
  expect(seen.filter(({ path }) => path === "/token")).toHaveLength(1);
  expect(readdirSync(folder)).toEqual(["plan.json"]);
});

test("a sign-in that has ended is forgotten; one that could not be renewed just now is kept", async () => {
  world.lives = 60;
  const session = await signedIn();
  const before = readFileSync(file, "utf8");
  world.refresh = { status: 503, body: {} };
  expect((await problem(session.token()))?.message).toMatch(/just now \(HTTP 503\)/);
  expect(readFileSync(file, "utf8")).toBe(before);
  for (const body of [{ error: "invalid_grant" }, { error: { code: "refresh_token_reused" } }]) {
    await login(session);
    world.refresh = { status: 400, body };
    const error = await problem(session.token());
    expect(error).toBeInstanceOf(NotSignedIn);
    expect(error?.message).toMatch(/no longer valid.*npm run plan login/);
    expect(stored()).toMatchObject({ clientId: "oaiapp_1" });
    expect(stored().tokens).toBeUndefined();
  }
});

test("signing out ends the sign-in at OpenAI, and says so when that was not confirmed", async () => {
  const session = await signedIn();
  const { refresh } = stored().tokens!;
  expect(await session.logout()).toBe(true);
  expect(refreshable).not.toContain(refresh);
  expect(stored().tokens).toBeUndefined();
  await login(session);
  refreshable.clear();
  expect(await session.logout()).toBe(false);
  expect(stored().tokens).toBeUndefined();
});

test("the middle tier writes unless somebody chose otherwise, and the choice is kept", async () => {
  const session = await signedIn();
  expect(await session.models()).toEqual(["gpt-9-flagship", "gpt-9-terra", "gpt-9-sol", "gpt-8-sol"]);
  seen.length = 0;
  expect(await session.model()).toBe("gpt-9-sol");
  expect(await session.model()).toBe("gpt-9-sol");
  expect(seen).toHaveLength(1);
  await login(session);
  expect(await session.model()).toBe("gpt-9-sol");
});

const writer = (session: Session, rest = 60_000) => modelsFromAsk(askOnPlan(session, { pauses: [10, 20], rest }), { provider: "openai", model: "gpt-9-sol", readerModel: undefined }).writer;
const limit = { error: { code: "subscription_sharing_usage_limit_exceeded", message: "Cork mug" } };

test("asks the public API in the shape the plan takes, and puts the answer together", async () => {
  const session = await signedIn();
  expect(await writer(session).write(REQUEST)).toEqual({ copy: COPY, tokens: { input: 120, output: 45 } });
  const [{ path, body }] = seen as [(typeof seen)[0]];
  expect(path).toBe("/v1/responses");
  expect(body.model).toBe("gpt-9-sol");
  expect(JSON.stringify(body.text)).toContain('"json_schema"');
  // Product data goes in as data. The instructions are the app's own.
  expect(body.instructions).not.toMatch(/Cork mug/);
  expect(JSON.stringify(body.input)).toMatch(/Cork mug/);
});

test("only an answer that is complete counts", async () => {
  const session = await signedIn();
  const whole = delta(JSON.stringify(COPY));
  const cases: [object[], RegExp, boolean][] = [
    [[whole], /broke off/, false],
    [[], /broke off/, false],
    [[whole, { type: "response.failed", response: { error: { code: "server_error", message: "prompt was: Cork mug" } } }], /^the model failed: server_error$/, false],
    // A code is a short name. Anything else in its place could be what was sent, and is left out.
    [[whole, { type: "response.failed", response: { error: { code: "the prompt was: Cork mug" } } }], /^the model failed$/, false],
    [[whole, { type: "response.failed", response: {} }], /^the model failed$/, false],
    [[whole, { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }], /stopped early: max_output_tokens/, false],
    [[whole, { type: "response.incomplete", response: { incomplete_details: { reason: "content_filter" } } }], /declined/, true],
    [[{ type: "response.refusal.done", refusal: "No." }, completed], /declined/, true],
    [[whole, { type: "response.refusal.delta", delta: "No" }, completed], /declined/, true],
    [[delta("Here is your copy!"), completed], /not JSON/, false],
    [[delta("{}"), completed], /expected shape/, false],
  ];
  for (const [events, message, stops] of cases) {
    world.events = [() => ({ events })];
    const error = await problem(writer(session).write(REQUEST));
    expect(error?.message).toMatch(message);
    expect(error instanceof WriterStopped).toBe(stops);
  }
});

test("when the limit is reached, the rest of the batch leaves the service alone for a while", async () => {
  const session = await signedIn();
  // The limit can come as an answer, or as an event in a stream that had already begun.
  const ways = [
    () => ({ status: 429, body: limit }),
    () => ({ events: [delta("{"), { type: "response.failed", response: { error: limit.error } }] }),
    () => ({ events: [delta("{"), { type: "error", ...limit.error }] }),
    () => ({ events: [delta("{"), { type: "error", ...limit.error, bare: true }] }),
  ];
  for (const way of ways) {
    seen.length = 0;
    world.events = [way];
    const { write } = writer(session, 150);
    for (let i = 0; i < 3; i++) {
      const error = await problem(write(REQUEST));
      expect(error).toBeInstanceOf(WriterStopped);
      expect(error!.message).toMatch(/limit.*chatgpt\.com\/settings\/usage/);
      expect(error!.message).not.toMatch(/Cork/);
    }
    expect(seen).toHaveLength(1);
    // Nobody says when a limit ends, so after a while it is simply tried again.
    await new Promise((resolve) => setTimeout(resolve, 160));
    world.events = [says(COPY)];
    expect((await write(REQUEST)).copy).toEqual(COPY);
  }
});

test("a token turned down before its time is replaced once, and only then is the person asked to sign in again", async () => {
  const session = await signedIn();
  const first = stored().tokens!.access;
  good.delete(first);
  expect((await writer(session).write(REQUEST)).copy).toEqual(COPY);
  expect(seen.map(({ path }) => path)).toEqual(["/v1/responses", "/token", "/v1/responses"]);
  expect(stored().tokens!.access).not.toBe(first);

  seen.length = 0;
  world.events = [() => ({ status: 401, body: { error: { code: "subscription_sharing_invalid_user", message: "Cork mug" } } })];
  const error = await problem(writer(session).write(REQUEST));
  expect(error).toBeInstanceOf(WriterStopped);
  expect(error!.message).toMatch(/sign in again/);
  expect(seen.map(({ path }) => path)).toEqual(["/v1/responses", "/token", "/v1/responses"]);
});

test("without a sign-in the product stops; a renewal that fails for the moment goes back to the queue", async () => {
  world.lives = 60;
  const session = await signedIn();
  world.refresh = { status: 503, body: {} };
  const later = await problem(writer(session).write(REQUEST));
  expect(later).not.toBeInstanceOf(WriterStopped);
  expect(later!.message).toMatch(/just now/);
  world.refresh = undefined;
  await session.logout();
  const never = await problem(writer(session).write(REQUEST));
  expect(never).toBeInstanceOf(WriterStopped);
  expect(never!.message).toMatch(/Not signed in.*npm run plan login/);
  expect(seen.filter(({ path }) => path === "/v1/responses")).toHaveLength(0);
});

test("what another attempt cannot help stops at once, and a busy service is asked again a few times", async () => {
  const session = await signedIn();
  for (const [status, code] of [[400, "subscription_sharing_unsupported_capability"], [403, "subscription_sharing_user_not_eligible"], [403, "something_new"]] as const) {
    seen.length = 0;
    world.events = [() => ({ status, body: { error: { code, message: "Cork mug" } } })];
    const error = await problem(writer(session).write(REQUEST));
    expect(error).toBeInstanceOf(WriterStopped);
    expect(error!.message).not.toMatch(/Cork/);
    expect(seen).toHaveLength(1);
  }
  for (const busy of [() => ({ status: 503, body: {} }), () => ({ status: 500, body: { error: { code: "subscription_sharing_user_unavailable" } } })]) {
    seen.length = 0;
    world.events = [busy, says(COPY)];
    expect((await writer(session).write(REQUEST)).copy).toEqual(COPY);
    seen.length = 0;
    world.events = [busy];
    const error = await problem(writer(session).write(REQUEST));
    expect(error).not.toBeInstanceOf(WriterStopped);
    expect(error!.message).toMatch(/^the ChatGPT plan answered 50\d$/);
    expect(seen).toHaveLength(3);
  }
  // Anything else goes back to the queue after one try, with nothing in the message but the status.
  seen.length = 0;
  world.events = [() => ({ status: 429, body: { error: { code: "rate_limit_exceeded", message: "Cork mug" } } })];
  expect((await problem(writer(session).write(REQUEST)))!.message).toBe("the ChatGPT plan answered 429");
  expect(seen).toHaveLength(1);
});

test("a service that cannot be reached is an error for the queue", async () => {
  await signedIn();
  const error = await problem(writer(new Session(file, { ...services, api: "http://127.0.0.1:9/v1" })).write(REQUEST));
  expect(error).not.toBeInstanceOf(WriterStopped);
  expect(error!.message).toBe("the ChatGPT plan could not be reached");
});

test("no token gets into a message", async () => {
  world.lives = 600;
  const session = await signedIn();
  const first = stored().tokens!;
  world.events = [() => ({ status: 401, body: { error: { code: "subscription_sharing_invalid_user", message: `no ${first.access}` } } })];
  const errors = [await problem(writer(session).write(REQUEST))];
  const second = stored().tokens!;
  expect(second.access).not.toBe(first.access);
  good.clear();
  errors.push(await problem(session.models()));
  world.lives = 60;
  await login(session);
  const third = stored().tokens!;
  world.refresh = { status: 400, body: { error: `no ${third.refresh}` } };
  errors.push(await problem(session.token()));
  const messages = [...errors.map((error) => String(error?.stack)), ...said].join("\n");
  expect(errors.map((error) => error?.message)).toEqual([expect.stringMatching(/did not accept/), expect.stringMatching(/HTTP 401/), expect.stringMatching(/HTTP 400/)]);
  for (const token of [first, second, third].flatMap(({ access, refresh }) => [access, refresh])) expect(messages).not.toContain(token);
});
