import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { batchTitle } from "@/ui/batch";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { Manage, Plans, Refresh } from "./plans";

export const metadata: Metadata = { title: "Usage and plan" };

const number = (value: number) => value.toLocaleString("en-US");
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export default async function UsagePage({ params, searchParams }: PageProps<"/t/[team]/usage">) {
  const { team } = await params;
  const { paid } = await searchParams;
  const usage = await read(operations.getUsage, team, {});
  const { plan, bought, allowance, used, left } = usage;
  return (
    <>
      <PageHead title="Usage and plan" below={`${plan.name} plan, ${day.format(usage.periodStart)} to ${day.format(usage.periodEnd)}`}>
        {usage.mayChange && usage.hasCustomer && <Manage team={team} />}
      </PageHead>

      {paid === "1" && !bought && usage.mayChange && <Refresh team={team} />}
      {usage.paymentMissing && (
        <p role="alert" className="mb-6 max-w-3xl border-l-4 border-missing bg-paper px-4 py-3">
          <strong>The last payment for {bought!.name} did not go through.</strong> Until it does, the team has the credits of the free plan.
          {usage.mayChange ? " Open “Card and invoices” to settle it." : " An owner can settle it."}
        </p>
      )}
      {usage.endsWithPeriod && (
        <p className="mb-6 max-w-3xl border-l-4 border-ink bg-paper px-4 py-3">
          {bought!.name} ends on {day.format(usage.periodEnd)}. After that the team is on the free plan.
        </p>
      )}

      <div className="grid items-start gap-x-14 gap-y-12 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="grid gap-12">
          <section aria-label="Credits">
            <p className="mb-2 text-xl">
              <strong className="tabular-nums">{number(used)}</strong> of {number(allowance)} credits used, {number(left)} left
            </p>
            <progress value={used} max={allowance} aria-label="Credits used" />
            <p className="hint mt-2">
              One credit writes copy for one product and one channel. Checking copy you already have, rewriting a part and copy that could not be written cost nothing.
            </p>
            {usage.stoppedBatches > 0 && (
              <p className="mt-4 border-l-4 border-missing bg-paper px-4 py-3">
                {usage.stoppedBatches === 1 ? "One batch has" : `${usage.stoppedBatches} batches have`} stopped because the credits ran out. {usage.stoppedBatches === 1 ? "It goes" : "They go"} on by{" "}
                {usage.stoppedBatches === 1 ? "itself" : "themselves"} as soon as there are new ones.
              </p>
            )}
          </section>

          <section aria-labelledby="plans">
            <h2 id="plans" className="mb-3">
              Plans
            </h2>
            <Plans team={team} plans={usage.plans} current={bought?.id ?? "free"} ending={usage.endsWithPeriod} mayChange={usage.mayChange} />
            {usage.standIn && <p className="hint mt-3">Test mode: a page on this machine takes the place of the payment provider. No card is asked for and no money moves.</p>}
          </section>

        </div>
        {usage.byBatch.length > 0 && (
          <section aria-labelledby="spent">
            <h2 id="spent" className="mb-3">
              Where the credits went
            </h2>
            <ul className="divide-y divide-line bg-paper">
              {usage.byBatch.map((batch) => (
                <li key={batch.id} className="grid grid-cols-[1fr_auto] gap-x-4 px-4 py-2.5">
                  <Link className="link" href={`/t/${team}/batches/${batch.id}`}>
                    {batchTitle({ kind: batch.kind, rules: { name: batch.name } })}
                  </Link>
                  <span className="hint order-last">{day.format(batch.startedAt)}</span>
                  <span className="text-right tabular-nums">{number(batch.credits)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
