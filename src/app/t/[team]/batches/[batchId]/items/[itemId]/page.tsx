import type { Metadata } from "next";
import { operations } from "@/server/operations";
import { read } from "@/web/call";
import { Review } from "./review";

export const metadata: Metadata = { title: "Review" };

export default async function ItemPage({ params }: PageProps<"/t/[team]/batches/[batchId]/items/[itemId]">) {
  const { team, itemId } = await params;
  const item = await read(operations.getItem, team, { itemId });
  // The key throws away an unfinished edit when the page moves to another product or version.
  return <Review key={`${item.id}-${item.draft?.version ?? 0}-${item.status}`} team={team} item={item} />;
}
