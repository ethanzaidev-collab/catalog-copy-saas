/**
 * A mail server for this machine only. It accepts every message, keeps the last 200 in memory and shows them
 * on a web page. Nothing is ever passed on, so no demo or test can reach a real inbox.
 *
 *   SMTP   127.0.0.1:8252   (MAILBOX_SMTP_PORT)
 *   web    127.0.0.1:8253   (MAILBOX_HTTP_PORT), JSON at /messages.json?to=address
 */
import { createServer } from "node:http";
import PostalMime from "postal-mime";
import { SMTPServer } from "smtp-server";

interface Message {
  id: number;
  to: string[];
  from: string;
  subject: string;
  text: string;
  at: string;
}

/** Inside a container only: there the port is published to this machine and nowhere else (deploy/compose.yaml). */
const HOST = process.env.STANDIN_BIND ?? "127.0.0.1";
const smtpPort = Number(process.env.MAILBOX_SMTP_PORT ?? 8252);
const httpPort = Number(process.env.MAILBOX_HTTP_PORT ?? 8253);
const messages: Message[] = [];
let lastId = 0;

const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS", "AUTH"],
  size: 1_000_000,
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (part: Buffer) => parts.push(part));
    stream.on("error", done);
    stream.on("end", () => {
      PostalMime.parse(Buffer.concat(parts)).then((mail) => {
        messages.unshift({
          id: ++lastId,
          to: session.envelope.rcptTo.map((recipient) => recipient.address),
          from: mail.from?.address ?? "",
          subject: mail.subject ?? "(no subject)",
          text: mail.text ?? "",
          at: new Date().toISOString(),
        });
        messages.length = Math.min(messages.length, 200);
        done();
      }, done);
    });
  },
});

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);
/** Only links to this machine become clickable. */
const withLinks = (text: string) =>
  escapeHtml(text).replace(/http:\/\/(?:localhost|127\.0\.0\.1):\d+\/[^\s<]*/g, (url) => `<a href="${url}">${url}</a>`);

const page = () => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Local mailbox</title><style>
body{margin:0;background:#e7ebf1;color:#172338;font:16px/1.5 "Helvetica Neue",Arial,sans-serif}
main{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem}h1{font-size:1.5rem;margin:0}header p{color:#55637a;margin:.25rem 0 1.5rem}
article{background:#fff;padding:1rem 1.25rem;margin-bottom:1rem}h2{font-size:1.0625rem;margin:0}small{color:#55637a;font-size:.875rem}
pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:.75rem 0 0}a{color:#3049a8;font-weight:600}
</style><main><header><h1>Local mailbox</h1><p>Mail sent by the demo on this machine. None of it leaves.</p></header>
${messages.map((mail) => `<article><h2>${escapeHtml(mail.subject)}</h2><small>To ${escapeHtml(mail.to.join(", "))}</small><pre>${withLinks(mail.text)}</pre></article>`).join("") || "<p>No mail yet. Reload this page after you ask for a sign-in link.</p>"}
</main></html>`;

const web = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://mailbox");
  if (url.pathname === "/messages.json") {
    const to = url.searchParams.get("to")?.toLowerCase();
    const found = messages.filter((mail) => !to || mail.to.some((address) => address.toLowerCase() === to));
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(found));
  } else if (url.pathname === "/") {
    response
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" })
      .end(page());
  } else response.writeHead(404).end();
});

smtp.on("error", (error) => console.error("mailbox:", error.message));
smtp.listen(smtpPort, HOST, () => console.log(`mailbox takes mail on ${HOST}:${smtpPort}`));
web.listen(httpPort, HOST, () => console.log(`mailbox shows it at http://localhost:${httpPort}`));

const stop = () => {
  web.close();
  smtp.close(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
