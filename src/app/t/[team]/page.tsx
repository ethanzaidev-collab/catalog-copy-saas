import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { batchTitle } from "@/ui/batch";
import { PageHead } from "@/ui/shell";
import { Strip } from "@/ui/strip";
import { When } from "@/ui/when";
import { read, readOwn } from "@/web/call";
import { FirstSteps } from "./start";

export const metadata: Metadata = { title: "Batches" };
const number = (value: number) => value.toLocaleString("en-US");

export default async function Batches({ params }: PageProps<"/t/[team]">) {
  const { team } = await params;
  const batches = await read(operations.listBatches, team, {});
  const me = await readOwn(operations.me, {});
  const mayWrite = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  const products = mayWrite && batches.length === 0 ? (await read(operations.countProducts, team, { importId: null })).total : 0;
  return (
    <>
      <PageHead title="Batches">
        {mayWrite && batches.length > 0 && (
          <Link className="button button-main" href={`/t/${team}/batches/new`}>
            Start a batch
          </Link>
        )}
      </PageHead>
      {batches.length === 0 ? (
        mayWrite ? (
          <FirstSteps team={team} products={products} />
        ) : (
          <p className="max-w-xl">A batch is copy for many products and one channel. There is none to review yet; you will find it here when an editor has started one.</p>
        )
      ) : (
        <div className="overflow-x-auto bg-paper">
          <table className="w-full border-collapse text-left">
            <thead className="max-md:sr-only">
              <tr className="border-b-2 border-ink">
                <th className="px-4 py-2 font-semibold">Batch</th>
                <th className="px-4 py-2 font-semibold">Started</th>
                <th className="w-[34%] px-4 py-2 font-semibold">Where it stands</th>
                <th className="px-4 py-2 text-right font-semibold">Need a look</th>
                <th className="px-4 py-2 text-right font-semibold">Approved</th>
                <th className="px-4 py-2 text-right font-semibold">Products</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((batch) => (
                // On a phone a batch is a small block, and the numbers say what they count.
                <tr key={batch.id} className="border-b border-line max-md:grid max-md:grid-cols-[1fr_auto] max-md:gap-x-4 max-md:gap-y-1 max-md:px-4 max-md:py-3">
                  <td className="px-4 py-3 max-md:p-0">
                    <Link className="link font-semibold" href={`/t/${team}/batches/${batch.id}`}>
                      {batchTitle(batch)}
                    </Link>
                    {batch.status !== "finished" && <span className="hint ml-3">{batch.status === "running" ? "running" : batch.pauseReason === "credits" ? "out of credits" : "paused"}</span>}
                  </td>
                  <td className="px-4 py-3 text-muted max-md:p-0">
                    <When at={batch.createdAt} as="minute" />
                  </td>
                  <td className="px-4 py-3 max-md:col-span-2 max-md:p-0">
                    <Strip counts={batch.counts} total={batch.total} />
                  </td>
                  <td className={`px-4 py-3 text-right max-md:p-0 max-md:text-left ${batch.counts.flagged > 0 ? "font-semibold text-missing" : ""}`}>
                    {number(batch.counts.flagged)}
                    <span className="md:hidden"> need a look</span>
                  </td>
                  <td className="px-4 py-3 text-right max-md:p-0">
                    {number(batch.counts.approved)}
                    <span className="md:hidden"> of {number(batch.total)} approved</span>
                  </td>
                  <td className="px-4 py-3 text-right max-md:hidden">{number(batch.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
