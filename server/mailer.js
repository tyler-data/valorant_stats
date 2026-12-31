"use strict";
const { getSetting } = require("./db");

const DEFAULT_FROM = "onboarding@resend.dev";

/**
 * Mail configuration lives server-side only, in app_settings, written by the
  * owner through the Email setup screen. The API key is never sent to clients.
   * (RESEND_API_KEY env var is an optional fallback for self-hosting.)
    */
function getMailConfig() {
    const apiKey = getSetting("resend_api_key") || process.env.RESEND_API_KEY || "";
    const from = getSetting("mail_from") || DEFAULT_FROM;
    const baseUrl = (getSetting("app_base_url") || "").replace(/\/+$/, "");
    return { apiKey, from, baseUrl, configured: !!apiKey };
}

/**
 * Send one email via the Resend API.
  * Returns { sent: true } or an honest { sent: false, configured, error } —
   * callers must surface the not-configured state instead of faking a send.
    */
async function sendEmail({ to, subject, text }) {
    const cfg = getMailConfig();
    if (!cfg.configured) {
          return { sent: false, configured: false, error: "Email sending is not configured yet." };
    }
    try {
          const res = await fetch("https://api.resend.com/emails", {
                  method: "POST",
                  headers: {
                            Authorization: `Bearer ${cfg.apiKey}`,
                            "Content-Type": "application/json",
                          body: JSON.stringify({ from: cfg.from, to, subject, text }),
                  });
          if (!res.ok) {
                  const body = await res.text().catch(() => "");
                  return { sent: false, configured: true, error: `Resend error (${res.status}): ${body.slice(0, 200)}` };
          }
          return { sent: true, configured: true };
    } catch (e) {
          return { sent: false, configured: true, error: `Could not reach Resend: ${e.message}` };
    }
}

/**
 * Build the body of a verification / reset email.
  * Links are built ONLY from the owner-configured app base URL. When no base
   * URL is set, the email carries a paste-in code instead of a link.
    */
function buildTokenEmail(kind, { token, code }) {
    const cfg = getMailConfig();
    const isVerify = kind === "verify";
    const subject = isVerify
      ? "Verify your Valorant Aim Coach account"
          : "Reset your Valorant Aim Coach password";
    const action = isVerify ? "verify your email" : "reset your password";
    const path = isVerify ? "/verify" : "/reset";

    let text = `Use this to ${action}:\n\n`;
    if (cfg.baseUrl) {
          text += `${cfg.baseUrl}${path}?token=${token}\n\n`;
          text += `Or paste this code into the app: ${code}\n\n`;
    } else {
          text += `Paste this code into the app: ${code}\n\n`;
    }

    text += isVerify
      ? "The link/code expires in 24 hours. If you didn't sign up, ignore this email."
          : "The link/code expires in 1 hour. If you didn't request this, ignore this email.";
    return { subject, text };
}

async function sendTokenEmail(kind, to, tokenPair) {
    const { subject, text } = buildTokenEmail(kind, tokenPair);
    return sendEmail({ to, subject, text });
}

module.exports = { getMailConfig, sendEmail, sendTokenEmail, DEFAULT_FROM };
