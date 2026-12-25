/** One more process that wants a token, for the tests of what happens when several want one at the same moment. */
import { Session, type Services } from "../../tools/chatgpt-plan/plan";

const [file, services, at, lock] = process.argv.slice(2);
// All of them start within the same millisecond, as far as a clock can arrange that.
await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(at) - Date.now())));
const session = new Session(file, JSON.parse(services!) as Services, 20_000, lock === "file" ? "file" : undefined);
console.log(await session.token().catch((error: Error) => `failed: ${error.message}`));
