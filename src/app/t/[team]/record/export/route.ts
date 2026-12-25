import { operations } from "@/server/operations";
import { download, respond } from "@/web/call";

export async function GET(_: Request, { params }: RouteContext<"/t/[team]/record/export">) {
  const { team } = await params;
  return respond(operations.exportRecord, team, {}, ({ filename, csv }) => download(filename, "text/csv", csv));
}
