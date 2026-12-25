import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { batchTitle, spotInWords } from "@/ui/batch";
import { Status, STATUS_NAMES } from "@/ui/status";
import { Strip } from "@/ui/strip";
import { read, readOwn } from "@/web/call";
import { ApproveReady } from "./approve";
import { Deliver, Failed, Pause, Paused } from "./controls";
import { BatchProgress } from "./progress";

export const metadata: Metadata = { title: "Batch" };

const FILTERS = ["flagged", "ready", "approved", "rejected", "failed", "queued"] as const;
type Filter = (typeof FILTERS)[number] | "all";

/** The words that need a look, each with the broken thread it has in the copy itself. */
function Findings({ list: all }: { list: string[] }) {
  // Limits come as whole sentences. One about a word that is marked anyway would only say it twice.
  const isSentence = (text: string) => text.endsWith(".");
  const list = all.filter((text) => !isSentence(text) || !all.some((words) => !isSentence(words) && text.toLowerCase().startsWith(`“${words.toLowerCase()}”`)));
  const shown = list.slice(0, 2);
  return (
    <>
      {shown.map((text, index) => (
        <span key={index}>
          {index > 0 && " "}
          {isSentence(text) ? text : <span className="stitch stitch-broken mr-2">{text}</span>}
        </span>
      ))}
      {list.length > shown.length && <span className="text-muted"> and {list.length - shown.length} more</span>}
    </>
  );
}

export default async function BatchPage({ params, searchParams }: PageProps<"/t/[team]/batches/[batchId]">) {
  const { team, batchId } = await params;
  const { show } = await searchParams;
  const batch = await read(operations.getBatch, team, { batchId });
  const filter: Filter = FILTERS.find((item) => item === show) ?? "all";
  const rows = await read(operations.listItems, team, { batchId, status: filter });
  const me = await readOwn(operations.me, {});
  const mayExport = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  const spot = await read(operations.getSpotChecks, team, { batchId });
  const base = `/t/${team}/batches/${batchId}`;
  const { counts } = batch;
  const tabs = [
    { filter: "all" as const, name: "All", value: batch.total },
    ...FILTERS.map((item) => ({ filter: item, name: STATUS_NAMES[item], value: counts[item] })).filter((tab) => tab.value > 0 || tab.filter === filter),
  ];
  return (
    <>
      <PageHead
        title={batchTitle(batch)}
        below={`${batch.total === 1 ? "1 product" : `${batch.total.toLocaleString("en-US")} products`}, rules “${batch.rules.name}” version ${batch.rules.version}`}
      >
        {mayExport && batch.status === "running" && <Pause team={team} batchId={batchId} />}
        {batch.approveTogether && <ApproveReady team={team} batchId={batchId} ready={batch.status === "running" ? 0 : counts.ready} />}
        {mayExport && counts.approved > 0 && (
          <>
            <a className="button" href={`${base}/export`} download>
              Export {counts.approved.toLocaleString("en-US")} approved as CSV
            </a>
            <a className="button" href={`${base}/export?format=google`} download title="Titles and descriptions for Google Merchant Center, with AI-written text labelled as such">
              Google product file
            </a>
          </>
        )}
      </PageHead>
      <BatchProgress key={batch.status} url={`${base}/progress`} initial={{ status: batch.status, total: batch.total, counts }} kind={batch.kind} />
      {batch.status !== "running" && <Strip counts={counts} total={batch.total} className="mb-6" />}
      {batch.pauseReason && (
        <Paused team={team} batchId={batchId} reason={batch.pauseReason} waiting={counts.queued} creditsLeft={batch.creditsLeft} mayWrite={mayExport} />
      )}
      {mayExport && counts.failed > 0 && batch.status !== "running" && <Failed team={team} batchId={batchId} failed={counts.failed} />}
      <div className="mb-8 grid gap-px bg-line empty:hidden lg:grid-flow-col lg:auto-cols-fr">
        {mayExport && counts.approved > 0 && <Deliver team={team} batchId={batchId} approved={counts.approved} delivered={batch.delivered} />}
        {batch.status !== "running" && (spot.drawn > 0 || spot.left > 0) && (
          <section aria-label="Spot check" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 bg-paper px-4 py-3.5">
            <p className="min-w-0 flex-1 basis-64">
              {spot.read > 0 ? (
              <>
                <strong>Spot check:</strong> {spotInWords(spot)}
              </>
            ) : (
              <>
                <strong>What does the check miss?</strong> Read a random sample of the copy that passed, and you will know.
              </>
            )}
            </p>
            <Link className="button" href={`${base}/spot-check`}>
              {spot.next ? "Go on reading" : spot.read > 0 ? "See the spot check" : "Read a sample"}
            </Link>
          </section>
        )}
      </div>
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
          <thead className="max-sm:sr-only">
            <tr className="border-b-2 border-ink">
              <th className="w-16 px-4 py-2 text-right font-semibold">No.</th>
              <th className="px-4 py-2 font-semibold">Product</th>
              <th className="px-4 py-2 font-semibold">SKU</th>
              <th className="px-4 py-2 font-semibold">Title, or what needs a look</th>
              <th className="px-4 py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              // On a phone each product is a small block: name and status on one line, the copy under it.
              <tr key={row.id} className="border-b border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:gap-x-4 max-sm:gap-y-1 max-sm:px-4 max-sm:py-3">
                <td className="px-4 py-2 text-right text-muted max-sm:hidden">{row.position}</td>
                <td className="px-4 py-2 max-sm:p-0">
                  <Link className="link" href={`${base}/items/${row.id}`}>
                    {row.name}
                  </Link>
                </td>
                <td className="px-4 py-2 whitespace-nowrap text-muted max-sm:hidden">{row.sku}</td>
                <td className="px-4 py-2 max-sm:order-last max-sm:col-span-2 max-sm:p-0">
                  {row.status === "flagged" && row.findings.length > 0 ? <Findings list={row.findings} /> : <span className="text-muted">{row.title}</span>}
                </td>
                <td className="px-4 py-2 max-sm:p-0">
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
