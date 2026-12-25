import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { Status, STATUS_NAMES } from "@/ui/status";
import { read, readOwn } from "@/web/call";
import { ApproveReady } from "./approve";
import { BatchProgress } from "./progress";

export const metadata: Metadata = { title: "Batch" };

const FILTERS = ["flagged", "ready", "approved", "rejected", "failed"] as const;
type Filter = (typeof FILTERS)[number] | "all";

export default async function BatchPage({ params, searchParams }: PageProps<"/t/[team]/batches/[batchId]">) {
  const { team, batchId } = await params;
  const { show } = await searchParams;
  const batch = await read(operations.getBatch, team, { batchId });
  const filter: Filter = FILTERS.find((item) => item === show) ?? "all";
  const rows = await read(operations.listItems, team, { batchId, status: filter });
  const me = await readOwn(operations.me, {});
  const mayExport = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  const base = `/t/${team}/batches/${batchId}`;
  const { counts } = batch;
  const tabs = [
    { filter: "all" as const, name: "All", value: batch.total },
    ...FILTERS.map((item) => ({ filter: item, name: STATUS_NAMES[item], value: counts[item] })).filter((tab) => tab.value > 0 || tab.filter === filter),
  ];
  return (
    <>
      <PageHead title={batch.channel} below={batch.total === 1 ? "1 product" : `${batch.total.toLocaleString("en-US")} products`}>
        <ApproveReady team={team} batchId={batchId} ready={batch.status === "running" ? 0 : counts.ready} />
        {mayExport && counts.approved > 0 && (
          <a className="button" href={`${base}/export`} download>
            Export {counts.approved.toLocaleString("en-US")} approved as CSV
          </a>
        )}
      </PageHead>
      <BatchProgress key={batch.status} url={`${base}/progress`} initial={{ status: batch.status, total: batch.total, counts }} />
      <nav aria-label="Show" className="mb-3 flex flex-wrap gap-x-6 gap-y-1">
        {tabs.map((tab) => (
          <Link
            key={tab.filter}
            href={tab.filter === "all" ? base : `${base}?show=${tab.filter}`}
            aria-current={tab.filter === filter ? "true" : undefined}
            className="border-b-2 border-transparent py-1 no-underline hover:border-line aria-[current=true]:border-ink aria-[current=true]:font-semibold"
          >
            {tab.name} <span className="text-muted tabular-nums">{tab.value.toLocaleString("en-US")}</span>
          </Link>
        ))}
      </nav>
      <div className="overflow-x-auto bg-paper">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b-2 border-ink">
              <th className="w-16 px-4 py-2 text-right font-semibold">No.</th>
              <th className="px-4 py-2 font-semibold">Product</th>
              <th className="px-4 py-2 font-semibold">SKU</th>
              <th className="px-4 py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-line">
                <td className="px-4 py-2 text-right text-muted">{row.position}</td>
                <td className="px-4 py-2">
                  <Link className="link" href={`${base}/items/${row.id}`}>
                    {row.name}
                  </Link>
                </td>
                <td className="px-4 py-2 whitespace-nowrap text-muted">{row.sku}</td>
                <td className="px-4 py-2">
                  <Status status={row.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="px-4 py-6">Nothing here.</p>}
      </div>
    </>
  );
}
