import "server-only";
import nodemailer from "nodemailer";
import { env } from "./env";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (mark) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[mark]!);

interface Mail {
  to: string;
  subject: string;
  lines: string[];
  button: { label: string; url: string };
}

/** env() has already made sure that the server is on this machine, unless that was changed on purpose. */
export async function sendMail({ to, subject, lines, button }: Mail): Promise<void> {
  const { host, port, from } = env().smtp;
  const transport = nodemailer.createTransport({ host, port, secure: false, connectionTimeout: 5_000, greetingTimeout: 5_000 });
  await transport.sendMail({
    from,
    to: { name: "", address: to },
    subject,
    text: `${lines.join("\n\n")}\n\n${button.label}: ${button.url}\n`,
    html:
      `<div style="font:16px/1.5 sans-serif;color:#1f2328;max-width:480px">` +
      lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") +
      `<p><a href="${escapeHtml(button.url)}" style="color:#0b5c4a;font-weight:600">${escapeHtml(button.label)}</a></p></div>`,
  });
}
