import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead, Wordmark } from "@/ui/shell";
import { readOperator } from "@/web/call";
import { Again } from "./again";

export const metadata: Metadata = { title: "Operator" };

const number = (value: number) => value.toLocaleString("en-US");
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** In the order they are shown. */
const QUEUES: Record<string, string> = {
  "write-copy": "Writing copy",
  "recheck-copy": "Checking again after an import",
  "deliver-copy": "Handing over to shops",
  "send-invitation": "Sending invitations",
  "sync-billing": "Reading subscriptions",
  housekeeping: "Housekeeping",
  "write-copy-dead": "Settling interrupted writing",
  "deliver-copy-dead": "Settling interrupted deliveries",
};
const ORDER = Object.keys(QUEUES);
const head = "px-4 py-2 font-semibold";
const cell = "px-4 py-2";

export default async function Operator() {
  const { queues, failures, unwritten, teams, events, lateEvents } = await readOperator(operations.overview, {});
  return (
    <>
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-7xl items-center gap-8 px-6 py-2.5">
          <Wordmark />
          <span className="font-medium">Operator</span>
          <Link href="/teams" className="link ml-auto">
            Your teams
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-6 py-8">
        <PageHead title="How the service is doing" below="Teams, counts and errors. This page cannot see products, copy or people: its database role has no right to read them." />

        <section aria-labelledby="queues" className="mb-12">
          <h2 id="queues" className="mb-3">
            Jobs
          </h2>
          <div className="overflow-x-auto bg-paper">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b-2 border-ink">
                  <th className={head}>Queue</th>
                  <th className={`${head} text-right`}>Waiting</th>
                  <th className={`${head} text-right`}>Oldest</th>
                  <th className={`${head} text-right`}>Running</th>
                  <th className={`${head} text-right`}>Failed</th>
                </tr>
              </thead>
              <tbody>
                {queues.toSorted((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name)).map((queue) => (
                  <tr key={queue.name} className="border-b border-line">
                    <td className={cell}>{QUEUES[queue.name] ?? queue.name}</td>
                    <td className={`${cell} text-right`}>{number(queue.waiting)}</td>
                    <td className={`${cell} text-right text-muted`}>{queue.waiting > 0 && queue.oldest !== null ? `${number(queue.oldest)} s` : ""}</td>
                    <td className={`${cell} text-right`}>{number(queue.active)}</td>
                    <td className={`${cell} text-right ${queue.failed > 0 ? "font-semibold text-missing" : ""}`}>{number(queue.failed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {(failures.length > 0 || unwritten.length > 0) && (
          <section aria-labelledby="failed" className="mb-12">
            <h2 id="failed" className="mb-3">
              What failed
            </h2>
            <ul className="divide-y divide-line border-l-4 border-missing bg-paper">
              {unwritten.map((batch) => (
                <li key={batch.batchId} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
                  <span className="min-w-0 flex-1 basis-72">
                    <strong>{batch.team}</strong>: {number(batch.products)} {batch.products === 1 ? "product" : "products"} not written
                    <span className="block text-muted">{batch.error}</span>
                  </span>
                  <Again kind="batch" batchId={batch.batchId} label="Write them again" />
                </li>
              ))}
              {failures.map((job) => (
                <li key={job.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
                  <span className="min-w-0 flex-1 basis-72">
                    <strong>{QUEUES[job.queue] ?? job.queue}</strong>
                    {job.team && `, ${job.team}`}
                    <span className="block text-muted">
                      {job.error ?? "No reason was recorded."} {job.attempts} {job.attempts === 1 ? "attempt" : "attempts"}
                      {job.at && `, the last on ${when.format(job.at)}`}.
                    </span>
                  </span>
                  <Again kind="job" queue={job.queue} jobId={job.id} label="Try again" />
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="teams" className="mb-12">
          <h2 id="teams" className="mb-3">
            {number(teams.length)} {teams.length === 1 ? "team" : "teams"}
          </h2>
          <div className="overflow-x-auto bg-paper">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b-2 border-ink">
                  <th className={head}>Team</th>
                  <th className={head}>Plan</th>
                  <th className={`${head} text-right`}>Credits used</th>
                  <th className={`${head} text-right`}>Members</th>
                  <th className={`${head} text-right`}>Batches</th>
                  <th className={`${head} text-right`}>Model tokens in, out</th>
                  <th className={head}>Last copy</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((team) => (
                  <tr key={team.id} className="border-b border-line">
                    <td className={cell}>{team.name}</td>
                    <td className={cell}>
                      {team.plan}
                      {team.status === "past_due" && <span className="ml-2 font-semibold text-missing">payment missing</span>}
                    </td>
                    <td className={`${cell} text-right`}>
                      {number(team.used)} of {number(team.allowance)}
                    </td>
                    <td className={`${cell} text-right`}>{team.members}</td>
                    <td className={`${cell} text-right`}>
                      {team.batches}
                      {team.running > 0 && <span className="text-muted">, {team.running} running</span>}
                      {team.stopped > 0 && <span className="text-missing">, {team.stopped} out of credits</span>}
                    </td>
                    <td className={`${cell} text-right`}>
                      {number(team.tokensIn)}, {number(team.tokensOut)}
                    </td>
                    <td className={`${cell} text-muted`}>{team.lastWritten ? when.format(team.lastWritten) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="events">
          <h2 id="events" className="mb-1">
            Messages from the payment provider
          </h2>
          <p className={`mb-3 ${lateEvents > 0 ? "font-semibold text-missing" : "text-muted"}`}>
            {lateEvents > 0 ? `${number(lateEvents)} have waited for more than five minutes.` : "None is waiting."}
          </p>
          {events.length > 0 && (
            <div className="overflow-x-auto bg-paper">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b-2 border-ink">
                    <th className={head}>Received</th>
                    <th className={head}>Type</th>
                    <th className={head}>What became of it</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id} className="border-b border-line">
                      <td className={`${cell} whitespace-nowrap text-muted`}>{when.format(event.receivedAt)}</td>
                      <td className={cell}>{event.type}</td>
                      <td className={cell}>{event.outcome ?? "waiting"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </>
  );
}
