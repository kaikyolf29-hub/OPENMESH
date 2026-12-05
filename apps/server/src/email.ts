import { detectLocale, type Locale, t } from "@openmesh/i18n";

/**
 * Password-reset email through Resend's REST API (checked 2026-12-05):
 * https://resend.com/docs/api-reference/emails/send-email
 *
 * The API key reaches the Worker sealed: the deploy keeps an RSA private key only in Cloudflare
 * (SEAL_PRIVATE_KEY, public half at /v1/seal-key), and wrangler.jsonc carries the key encrypted to
 * it (RESEND_KEY_SEALED). So the repository and its public logs never hold the plain key.
 */
export async function unseal(sealedBase64: string, privatePem: string): Promise<string> {
  const der = decodeBase64(privatePem.replace(/-----[^-]+-----|\s/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSA-OAEP", hash: "SHA-256" }, false, [
    "decrypt",
  ]);
  const plain = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, key, decodeBase64(sealedBase64));
  return new TextDecoder().decode(plain);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The language of the person who asked for the reset, from the request that asked for it. */
export const localeOf = (request: Request | undefined): Locale =>
  detectLocale(request?.headers.get("accept-language"));

export function resetEmail(input: { name: string; url: string; locale: Locale }) {
  const { locale } = input;
  const text = (key: Parameters<typeof t>[0], params?: Record<string, string>) => t(key, params, locale);
  const subject = text("server.resetEmail.subject");
  const greeting = text("server.resetEmail.greeting", { name: input.name });
  const body = text("server.resetEmail.body");
  const button = text("server.resetEmail.button");
  const ignore = text("server.resetEmail.ignore");
  const url = escapeHtml(input.url);
  // Inline styles only: mail clients drop <style> blocks.
  const html = `<!doctype html><html><body style="margin:0;background:#f7f7f8;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e8;border-radius:12px">
<tr><td style="padding:32px">
<p style="margin:0 0 24px;font-size:16px;font-weight:650">OpenMesh</p>
<p style="margin:0 0 12px;font-size:15px">${escapeHtml(greeting)}</p>
<p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#3f3f46">${escapeHtml(body)}</p>
<a href="${url}" style="display:inline-block;padding:12px 20px;background:#18181b;color:#ffffff;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">${escapeHtml(button)}</a>
<p style="margin:24px 0 0;font-size:13px;line-height:1.55;color:#6a6b74">${escapeHtml(ignore)}</p>
<p style="margin:16px 0 0;font-size:12px;color:#9a9ba3;word-break:break-all">${url}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, html, text: `${greeting}\n\n${body}\n\n${input.url}\n\n${ignore}` };
}

export async function sendEmail(input: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  fetch?: typeof fetch;
}) {
  const response = await (input.fetch ?? fetch)("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: input.from,
      to: [input.to],
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
  });
  if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`);
}
