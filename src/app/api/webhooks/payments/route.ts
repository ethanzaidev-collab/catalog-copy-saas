import { receiveNotice } from "@/server/billing";
import { limitedText } from "@/web/body";

/** For the payment provider, not for people: the signature over the raw body takes the place of a session. */
export async function POST(request: Request) {
  const body = await limitedText(request, 100_000);
  if (body === undefined) return new Response("too large", { status: 413 });
  const { status, message } = await receiveNotice(body, request.headers.get("stripe-signature"));
  return new Response(message, { status });
}
