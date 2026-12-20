/**
 * Outbound email transport for account security (password reset links, email verification).
 *
 * The buildathon deployment has no mail provider configured, so this module is an adapter
 * with an honest "not configured" outcome instead of a silent success:
 *
 *   - RESEND_API_KEY set  → POST https://api.resend.com/emails (from EMAIL_FROM, default
 *     "SpaceCoord <onboarding@resend.dev>"). Resend's shared sender only delivers to the
 *     account owner's own address until a domain is verified, so arbitrary recipients need
 *     a verified EMAIL_FROM domain.
 *   - no key              → { delivered: false, provider: "none" }; the caller still creates
 *     the single-use token, and tells the user plainly that delivery is not configured on
 *     this deployment (password reset stays possible with a one-time recovery code).
 *
 * Nothing in this module logs the recipient address or the message body.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export type EmailDelivery =
  | { delivered: true; provider: "resend"; id: string | null }
  | { delivered: false; provider: "none" }
  | { delivered: false; provider: "resend"; error: string };

export type EmailSender = (
  message: EmailMessage,
  env: Record<string, string | undefined>,
) => Promise<EmailDelivery>;

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export function emailDeliveryConfigured(env: Record<string, string | undefined>): boolean {
  return (env["RESEND_API_KEY"] ?? "").trim() !== "";
}

export const sendEmail: EmailSender = async (message, env) => {
  const apiKey = (env["RESEND_API_KEY"] ?? "").trim();
  if (apiKey === "") {
    return { delivered: false, provider: "none" };
  }
  const from = (env["EMAIL_FROM"] ?? "").trim() || "SpaceCoord <onboarding@resend.dev>";
  let response: Response;
  try {
    response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text }),
      cache: "no-store",
    });
  } catch (error) {
    return {
      delivered: false,
      provider: "resend",
      error: error instanceof Error ? error.message : "network error",
    };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      (payload as { message?: unknown; error?: { message?: unknown } } | null)?.message ??
      (payload as { error?: { message?: unknown } } | null)?.error?.message;
    return {
      delivered: false,
      provider: "resend",
      error: typeof detail === "string" ? detail : `provider status ${response.status}`,
    };
  }
  const id = (payload as { id?: unknown } | null)?.id;
  return { delivered: true, provider: "resend", id: typeof id === "string" ? id : null };
};
