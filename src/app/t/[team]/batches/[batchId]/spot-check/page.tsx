import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { batchTitle, spotInWords } from "@/ui/batch";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { Draw, ReadOne } from "./read";

export const metadata: Metadata = { title: "Spot check" };

export default async function SpotCheck({ params }: PageProps<"/t/[team]/batches/[batchId]/spot-check">) {
  const { team, batchId } = await params;
  const batch = await read(operations.getBatch, team, { batchId });
  const spot = await read(operations.getSpotChecks, team, { batchId });
  const base = `/t/${team}/batches/${batchId}`;
  return (
    <>
      <PageHead
        title="Spot check"
        below={
          <Link className="link" href={base}>
            {batchTitle(batch)}
          </Link>
        }
      />
      {spot.next ? (
        <ReadOne key={spot.next.id} team={team} check={spot.next} done={spot.read} drawn={spot.drawn} />
      ) : (
        <div className="grid max-w-3xl gap-8">
          {spot.read > 0 ? <p className="text-lg">{spotInWords(spot)}</p> : <p>The check in code is strict, but it reads words and sentence patterns, not meaning. Reading some of the copy it let through shows how much it misses.</p>}
          {spot.left > 0 ? <Draw team={team} batchId={batchId} left={spot.left} again={spot.read > 0} /> : spot.read === 0 && <p>No copy in this batch has passed the check yet.</p>}
          {spot.misses.length > 0 && (
            <section aria-labelledby="missed">
              <h2 id="missed" className="mb-2">
                What the check had missed
              </h2>
              <ul className="divide-y divide-line bg-paper">
                {spot.misses.map((miss) => (
                  <li key={miss.id} className="px-4 py-3">
                    <p>“{miss.sentence}”</p>
                    <p className="text-muted">
                      {miss.reason} Found by {miss.by ?? "a former member"} in{" "}
                      <Link className="link" href={`${base}/items/${miss.itemId}`}>
                        {miss.name}
                      </Link>
                      .
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}
