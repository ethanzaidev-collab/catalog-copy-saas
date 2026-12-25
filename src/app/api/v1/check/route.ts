import { operations } from "@/server/operations";
import { respondToKey } from "@/web/call";

export async function POST(request: Request) {
  return respondToKey(operations.checkText, request);
}
