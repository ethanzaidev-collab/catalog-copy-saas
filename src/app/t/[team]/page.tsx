import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { batchTitle } from "@/ui/batch";
import { PageHead } from "@/ui/shell";
import { read, readOwn } from "@/web/call";

export const metadata: Metadata = { title: "Batches" };

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default async function Batches({ params }: PageProps<"/t/[team]">) {
  const { team } = await params;
  const batches = await read(operations.listBatches, team, {});
  const me = await readOwn(operations.me, {});
  const mayWrite = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  return (
    <>
      <PageHead title="Batches">
        {mayWrite && (
          <Link className="button button-main" href={`/t/${team}/batches/new`}>
            Start a batch
          </Link>
        )}
      </PageHead>
      {batches.length === 0 ? (
        <p className="max-w-xl">
          A batch is copy for many products and one channel: newly written, or the copy your shop has today, put through the check. {mayWrite ? "Import your products, then start the first one." : "There is none to review yet."}
        </p>
      ) : (
        <div className="overflow-x-auto bg-paper">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b-2 border-ink">
                <th className="px-4 py-2 font-semibold">Batch</th>
                <th className="px-4 py-2 font-semibold">Started</th>
                <th className="px-4 py-2 text-right font-semibold">Products</th>
                <th className="px-4 py-2 text-right font-semibold">Need a look</th>
                <th className="px-4 py-2 text-right font-semibold">Passed the check</th>
                <th className="px-4 py-2 text-right font-semibold">Approved</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((batch) => (
                <tr key={batch.id} className="border-b border-line">
                  <td className="px-4 py-2.5">
                    <Link className="link font-semibold" href={`/t/${team}/batches/${batch.id}`}>
                      {batchTitle(batch)}
                    </Link>
                    {batch.status !== "finished" && <span className="hint ml-3">{batch.status === "running" ? "running" : batch.pauseReason === "credits" ? "out of credits" : "paused"}</span>}
                  </td>
                  <td className="px-4 py-2.5 text-muted">{when.format(batch.createdAt)}</td>
                  <td className="px-4 py-2.5 text-right">{batch.total.toLocaleString("en-US")}</td>
                  <td className={`px-4 py-2.5 text-right ${batch.counts.flagged > 0 ? "font-semibold text-missing" : ""}`}>{batch.counts.flagged}</td>
                  <td className="px-4 py-2.5 text-right">{batch.counts.ready}</td>
                  <td className="px-4 py-2.5 text-right">{batch.counts.approved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
