import { operations } from "@/server/operations";
import { download, respond } from "@/web/call";

export async function GET(request: Request, { params }: RouteContext<"/t/[team]/products/readiness/export">) {
  const { team } = await params;
  const query = new URL(request.url).searchParams;
  return respond(operations.exportReadiness, team, { rulesetId: query.get("rules"), importId: query.get("import") }, ({ filename, csv }) => download(filename, "text/csv", csv));
}
