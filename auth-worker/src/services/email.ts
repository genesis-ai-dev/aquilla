// Outbound email via Cloudflare Email Service (the `send_email` binding,
// public beta 2026-04). The sending domain (EMAIL_FROM) must be onboarded
// under Compute > Email Service > Email Sending or sends fail with
// E_SENDER_NOT_VERIFIED. HTML templates are unchanged from the Resend era
// so reset/invite emails look the same as before the provider swap.

import { feedbackAnswerSections, formatAnswersText, type FeedbackAnswers } from "./feedback-answers"
import { feedbackPageLink } from "./feedback-link"

/**
 * Minimal surface of the Cloudflare Email Service `send_email` binding
 * (public beta 2026-04). The pinned @cloudflare/workers-types predates
 * Email Service — its legacy `SendEmail` type only accepts an
 * `EmailMessage` — so just the object-form `send()` we call is typed here.
 */
export interface EmailService {
  send(message: {
    from: string
    to: string[]
    subject: string
    html?: string
    text?: string
    /** Where replies go. Our `from` is an unmonitored `noreply@`, so set this
     *  to a routed inbox (support@…) or a reply lands nowhere. Workers-binding
     *  field is camelCase `replyTo` (REST is `reply_to`). */
    replyTo?: string
    /** Files sent with the message. The whole message may not pass 5 MiB. */
    attachments?: {
      content: string | ArrayBuffer | ArrayBufferView
      filename: string
      type: string
      disposition: "attachment" | "inline"
    }[]
  }): Promise<{ messageId: string }>
}

/** Narrow env slice needed by outbound email senders — keeps pure/e2e callers
 *  free of Cloudflare Workers ambient types in auth-worker/src/types.ts. */
export interface EmailEnv {
  EMAIL?: EmailService
  EMAIL_FROM?: string
  EMAIL_REPLY_TO?: string
  BASE_URL?: string
  CONTACT_EMAIL?: string
  DISCORD_INVITE_URL?: string
}

// Replies to our transactional mail must reach a human. EMAIL_FROM is an
// unmonitored `noreply@`, so every send sets Reply-To to this (routed) inbox
// unless a deploy overrides it via EMAIL_REPLY_TO. NOTE: this address must be
// wired up in Cloudflare Email Routing for a reply to actually land anywhere.
const DEFAULT_REPLY_TO = "support@aquilla.app"

function buildPasswordResetHtml(resetUrl: string): string {
  return `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Password Reset Request</h2>
          <p>We received a request to reset your password. If you didn't make this request, you can safely ignore this email.</p>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${resetUrl}"
               style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px;">
              Reset Password
            </a>
          </p>
          <p>Or copy and paste this link into your browser:</p>
          <p style="background-color: #f3f4f6; padding: 10px; word-break: break-all;">
            ${resetUrl}
          </p>
          <p>This link will expire in 24 hours.</p>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            If you didn't request this password reset, please ignore this email or contact support if you have concerns.
          </p>
        </div>
      </body>
    </html>
  `.trim()
}

/**
 * AQU-471: invite context surfaced in the email. `org_invites` / `project_invites`
 * already store `created_by` (the inviter), but the invite emails never named the
 * inviter or the org — the pilot's #1 ask was "mention the org and who invited me".
 * Callers pass this so the copy reads "{Inviter} invited you to {project} in {org}".
 * Every field is optional; a missing inviter falls back to the generic phrasing.
 */
export interface InviteEmailContext {
  /** Display name of the person who created the invite (from `created_by`). */
  invitedBy?: string | null
  /** Organization the (project) invite belongs to. Omitted for org invites. */
  orgName?: string | null
}

/** Escape user-controlled strings (inviter/org/project names) before interpolating
 *  them into invite-email HTML — an inviter's username is attacker-influenced. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/**
 * Subjects interpolate user-controlled names (username, project/org name,
 * public form fields). Collapse CR/LF and other control chars so a name can
 * never inject headers (Bcc:, etc.) regardless of the mail transport's own
 * validation. Mirrors sync-worker/src/notification-email.ts.
 */
export function oneLine(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim()
}

/**
 * Build the project-invite email (subject + HTML + text). Pure and exported so
 * the invite-context copy can be unit-tested without an EMAIL binding.
 */
export function buildProjectInviteEmail(
  joinUrl: string,
  projectName: string,
  context?: InviteEmailContext,
): { subject: string; html: string; text: string } {
  const inviter = context?.invitedBy?.trim() || null
  const org = context?.orgName?.trim() || null
  const scope = `${projectName}${org ? ` in ${org}` : ""}`

  const subject = inviter
    ? `${inviter} invited you to ${scope}`
    : `You've been invited to ${scope}`

  const pName = escapeHtml(projectName)
  const orgHtml = org ? ` in <strong>${escapeHtml(org)}</strong>` : ""
  const lead = inviter
    ? `<strong>${escapeHtml(inviter)}</strong> invited you to collaborate on <strong>${pName}</strong>${orgHtml} on Aquilla.`
    : `You've been invited to collaborate on <strong>${pName}</strong>${orgHtml} on Aquilla.`

  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">You've been invited to ${pName}</h2>
          <p>${lead}</p>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${joinUrl}"
               style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px;">
              Accept invitation
            </a>
          </p>
          <p>Or copy and paste this link into your browser:</p>
          <p style="background-color: #f3f4f6; padding: 10px; word-break: break-all;">
            ${joinUrl}
          </p>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            If you weren't expecting this invitation, you can safely ignore this email.
          </p>
        </div>
      </body>
    </html>
  `.trim()

  const text = inviter
    ? `${inviter} invited you to ${scope}. Accept: ${joinUrl}`
    : `You've been invited to ${scope}. Accept: ${joinUrl}`

  return { subject: oneLine(subject), html, text }
}

function buildWelcomeHtml(
  username: string,
  appUrl: string,
  discordUrl?: string,
  verifyUrl?: string,
): string {
  const verifyBlock = verifyUrl
    ? `
          <p style="margin: 16px 0;">
            One quick thing — confirm your email so you don't lose access to your
            account:
          </p>
          <p style="margin: 16px 0; text-align: center;">
            <a href="${verifyUrl}"
               style="display: inline-block; padding: 10px 20px; background-color: #16a34a; color: white; text-decoration: none; border-radius: 6px;">
              Verify my email
            </a>
          </p>`
    : ""
  const communityBlock = discordUrl
    ? `
          <p style="margin: 16px 0;">
            Translation is a team effort — and so is building Aquilla. Come say
            hello, ask questions, and meet other teams in our community:
          </p>
          <p style="margin: 16px 0; text-align: center;">
            <a href="${discordUrl}"
               style="display: inline-block; padding: 10px 20px; background-color: #5865f2; color: white; text-decoration: none; border-radius: 6px;">
              Join the community
            </a>
          </p>`
    : ""
  // Support line. This email is sent from an unmonitored noreply@ address, so
  // point people at the live Discord (a real person answers there today) and
  // offer replies as a secondary path — the Reply-To routes them to support@.
  const supportLine = discordUrl
    ? `Got a question or stuck on something? Come find us in our
            <a href="${discordUrl}" style="color: #2563eb;">Discord community</a> —
            a real person answers. You can also just reply to this email.`
    : `Got a question or stuck on something? Just reply to this email — we
            read every message.`
  return `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Welcome to Aquilla, ${escapeHtml(username)} 👋</h2>
          <p>You're all set. Aquilla is where translation teams draft, review, and
             keep quality visible — together, without losing trust as you scale.</p>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${appUrl}"
               style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px;">
              Open Aquilla
            </a>
          </p>
          <p>A good first step: create a project and import a source text, or invite
             your team if you're starting a project together.</p>
          ${verifyBlock}
          ${communityBlock}
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            ${supportLine}
          </p>
        </div>
      </body>
    </html>
  `.trim()
}

/**
 * Send a welcome email after successful registration. Purely best-effort:
 * no-op without the EMAIL binding (local/e2e), and it swallows its own errors
 * so a flaky mail send can never affect the registration response. Callers
 * still fire-and-forget (waitUntil) so a slow send doesn't delay the response.
 */
export async function sendWelcomeEmail(
  env: EmailEnv,
  toEmail: string,
  username: string,
  verifyUrl?: string,
): Promise<void> {
  if (!env.EMAIL) return
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const appUrl = env.BASE_URL || "https://aquilla.app"
  const discordUrl = env.DISCORD_INVITE_URL
  const html = buildWelcomeHtml(username, appUrl, discordUrl, verifyUrl)
  const text =
    `Welcome to Aquilla, ${username}! Open the app: ${appUrl}` +
    (verifyUrl ? `\nVerify your email: ${verifyUrl}` : "") +
    (discordUrl ? `\nJoin our community on Discord: ${discordUrl}` : "") +
    (discordUrl
      ? `\n\nQuestions or stuck? Ask in our Discord community (link above) — a real person answers. You can also just reply to this email.`
      : `\n\nQuestions or stuck? Just reply to this email — we read every message.`)
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      to: [toEmail],
      subject: "Welcome to Aquilla",
      html,
      text,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[welcome] welcome email failed:", message)
  }
}

/**
 * Deliver a share-link invitation. Best-effort — callers fire-and-forget via
 * waitUntil; a missing EMAIL binding (local/e2e profiles) makes this a no-op
 * so dev/test don't require email config.
 */
export async function sendProjectInviteEmail(
  env: EmailEnv,
  toEmail: string,
  joinUrl: string,
  projectName: string,
  context?: InviteEmailContext,
): Promise<void> {
  if (!env.EMAIL) return
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const { subject, html, text } = buildProjectInviteEmail(joinUrl, projectName, context)
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      to: [toEmail],
      subject,
      html,
      text,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to send invite email: ${message}`)
  }
}

/**
 * Build the org-invite email (subject + HTML + text). Pure and exported so the
 * invite-context copy can be unit-tested without an EMAIL binding.
 */
export function buildOrgInviteEmail(
  joinUrl: string,
  orgName: string,
  context?: InviteEmailContext,
): { subject: string; html: string; text: string } {
  const inviter = context?.invitedBy?.trim() || null

  const subject = inviter
    ? `${inviter} invited you to join ${orgName}`
    : `You've been invited to join ${orgName}`

  const oName = escapeHtml(orgName)
  const lead = inviter
    ? `<strong>${escapeHtml(inviter)}</strong> invited you to join the <strong>${oName}</strong> organization on Aquilla, where translation teams work together.`
    : `You've been invited to join the <strong>${oName}</strong> organization on Aquilla, where translation teams work together.`

  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">You've been invited to join ${oName}</h2>
          <p>${lead}</p>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${joinUrl}"
               style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px;">
              Join ${oName}
            </a>
          </p>
          <p>Or copy and paste this link into your browser:</p>
          <p style="background-color: #f3f4f6; padding: 10px; word-break: break-all;">
            ${joinUrl}
          </p>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            If you weren't expecting this invitation, you can safely ignore this email.
          </p>
        </div>
      </body>
    </html>
  `.trim()

  const text = inviter
    ? `${inviter} invited you to join ${orgName} on Aquilla. Join: ${joinUrl}`
    : `You've been invited to join ${orgName} on Aquilla. Join: ${joinUrl}`

  return { subject: oneLine(subject), html, text }
}

/**
 * Deliver an organization invitation. Best-effort — callers fire-and-forget via
 * waitUntil; a missing EMAIL binding (local/e2e profiles) makes this a no-op so
 * dev/test don't require email config.
 */
export async function sendOrgInviteEmail(
  env: EmailEnv,
  toEmail: string,
  joinUrl: string,
  orgName: string,
  context?: InviteEmailContext,
): Promise<void> {
  if (!env.EMAIL) return
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const { subject, html, text } = buildOrgInviteEmail(joinUrl, orgName, context)
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      to: [toEmail],
      subject,
      html,
      text,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to send org invite email: ${message}`)
  }
}

/** A marketing-site "book a call" form submission (routes/contact.ts). */
export interface BookCallSubmission {
  name: string
  email: string
  organization?: string
  message?: string
}

/**
 * Build the internal notification email for a "book a call" form submission.
 * Pure and exported so the copy can be unit-tested without an EMAIL binding.
 * Every field is visitor-controlled — escape all of them.
 */
export function buildBookCallEmail(
  submission: BookCallSubmission,
): { subject: string; html: string; text: string } {
  const name = submission.name.trim()
  const email = submission.email.trim()
  const organization = submission.organization?.trim() || null
  const message = submission.message?.trim() || null

  const subject = `Book-a-call request from ${name}`

  const rows = [
    ["Name", name],
    ["Email", email],
    ...(organization ? [["Organization", organization]] : []),
  ]
    .map(
      ([label, value]) =>
        `<tr>
          <td style="padding: 6px 12px 6px 0; color: #6b7280; white-space: nowrap; vertical-align: top;">${label}</td>
          <td style="padding: 6px 0;">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join("")

  const messageBlock = message
    ? `<p style="margin-top: 20px; color: #6b7280;">Message:</p>
       <p style="background-color: #f3f4f6; padding: 12px; border-radius: 6px; white-space: pre-wrap;">${escapeHtml(message)}</p>`
    : ""

  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">New book-a-call request</h2>
          <p>Someone asked to book a call via the Aquilla homepage.</p>
          <table style="border-collapse: collapse; margin: 16px 0;">${rows}</table>
          ${messageBlock}
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            Reply to this email to respond directly — Reply-To is set to the visitor's address.
          </p>
        </div>
      </body>
    </html>
  `.trim()

  const text =
    `New book-a-call request from the Aquilla homepage.\n\n` +
    `Name: ${name}\nEmail: ${email}\n` +
    (organization ? `Organization: ${organization}\n` : "") +
    (message ? `\nMessage:\n${message}\n` : "") +
    `\nReply to this email to respond directly.`

  return { subject: oneLine(subject), html, text }
}

/**
 * Forward a "book a call" form submission to the team inbox (CONTACT_EMAIL,
 * default joel@frontierrnd.com — must be a routed destination in Cloudflare
 * Email Routing). Returns `{ delivered: false }` without error when the EMAIL
 * binding is absent (local/e2e profiles) so the public form still succeeds in
 * dev; throws when a configured send actually fails so the route can surface
 * a delivery error to the visitor.
 */
export async function sendBookCallEmail(
  env: EmailEnv,
  submission: BookCallSubmission,
): Promise<{ delivered: boolean }> {
  if (!env.EMAIL) return { delivered: false }
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const to = env.CONTACT_EMAIL || "joel@frontierrnd.com"
  const { subject, html, text } = buildBookCallEmail(submission)
  try {
    await env.EMAIL.send({
      from,
      // Reply-To is the visitor so a plain reply starts the conversation.
      replyTo: submission.email.trim(),
      to: [to],
      subject,
      html,
      text,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to send book-a-call email: ${message}`)
  }
  return { delivered: true }
}

/** A marketing-site partner-newsletter request (routes/contact.ts).
 * Organization is required — the list is curated per
 * docs/partner-newsletter/PLAYBOOK.md. */
export interface NewsletterRequestSubmission {
  name: string
  email: string
  organization: string
  message?: string
}

/**
 * Build the internal notification email for a partner-newsletter request.
 * Pure and exported so the copy can be unit-tested without an EMAIL binding.
 * Every field is visitor-controlled — escape all of them.
 */
export function buildNewsletterRequestEmail(
  submission: NewsletterRequestSubmission,
): { subject: string; html: string; text: string } {
  const name = submission.name.trim()
  const email = submission.email.trim()
  const organization = submission.organization.trim()
  const message = submission.message?.trim() || null

  const subject = `Partner newsletter request — ${name} (${organization})`

  const rows = [
    ["Name", name],
    ["Email", email],
    ["Organization", organization],
  ]
    .map(
      ([label, value]) =>
        `<tr>
          <td style="padding: 6px 12px 6px 0; color: #6b7280; white-space: nowrap; vertical-align: top;">${label}</td>
          <td style="padding: 6px 0;">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join("")

  const messageBlock = message
    ? `<p style="margin-top: 20px; color: #6b7280;">How they work with Aquilla:</p>
       <p style="background-color: #f3f4f6; padding: 12px; border-radius: 6px; white-space: pre-wrap;">${escapeHtml(message)}</p>`
    : ""

  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Partner newsletter request</h2>
          <p>Someone asked to join the monthly Frontier R&D partner newsletter via the Aquilla homepage. The list is curated — nothing happens until you approve.</p>
          <table style="border-collapse: collapse; margin: 16px 0;">${rows}</table>
          ${messageBlock}
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            To approve: add them as a contact to the "Frontier R&D Newsletter"
            audience in Resend, then send a one-line welcome (Reply-To is set to
            their address). To decline: reply politely or simply archive this email.
          </p>
        </div>
      </body>
    </html>
  `.trim()

  const text =
    `Partner newsletter request from the Aquilla homepage.\n\n` +
    `Name: ${name}\nEmail: ${email}\nOrganization: ${organization}\n` +
    (message ? `\nHow they work with Aquilla:\n${message}\n` : "") +
    `\nThe list is curated — nothing happens until you approve. To approve: add\n` +
    `them as a contact to the "Frontier R&D Newsletter" audience in Resend and\n` +
    `send a one-line welcome (Reply-To is their address). To decline: reply\n` +
    `politely or archive.`

  return { subject: oneLine(subject), html, text }
}

/**
 * Forward a partner-newsletter request to the team inbox (CONTACT_EMAIL,
 * default joel@frontierrnd.com). Same delivery semantics as
 * sendBookCallEmail: `{ delivered: false }` without error when the EMAIL
 * binding is absent (local/e2e), throws when a configured send fails.
 */
export async function sendNewsletterRequestEmail(
  env: EmailEnv,
  submission: NewsletterRequestSubmission,
): Promise<{ delivered: boolean }> {
  if (!env.EMAIL) return { delivered: false }
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const to = env.CONTACT_EMAIL || "joel@frontierrnd.com"
  const { subject, html, text } = buildNewsletterRequestEmail(submission)
  try {
    await env.EMAIL.send({
      from,
      // Reply-To is the requester so a plain reply approves or declines.
      replyTo: submission.email.trim(),
      to: [to],
      subject,
      html,
      text,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to send newsletter request email: ${message}`)
  }
  return { delivered: true }
}

function buildAdminElevationHtml(code: string, ttlMinutes: number): string {
  return `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Admin console access code</h2>
          <p>Use this code to unlock the Aquilla admin console. If you didn't request it, you can ignore this email and your account stays locked.</p>
          <p style="margin: 24px 0; text-align: center;">
            <span style="display: inline-block; padding: 12px 24px; background-color: #f3f4f6; border-radius: 6px; font-size: 28px; letter-spacing: 8px; font-weight: bold;">
              ${code}
            </span>
          </p>
          <p>This code expires in ${ttlMinutes} minutes and can be used once.</p>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">
            This is a privileged-access step-up code. Never share it with anyone.
          </p>
        </div>
      </body>
    </html>
  `.trim()
}

/**
 * Email a step-up admin elevation code. Best-effort: returns false (does NOT
 * throw) when the EMAIL binding is absent (local/e2e), so the caller can fall
 * back to returning the code in the dev response. Returns true once handed to
 * the mail provider.
 */
export async function sendAdminElevationCodeEmail(
  env: EmailEnv,
  toEmail: string,
  code: string,
  ttlMinutes: number,
): Promise<boolean> {
  if (!env.EMAIL) return false
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const html = buildAdminElevationHtml(code, ttlMinutes)
  const text = `Your Aquilla admin console access code is ${code}. It expires in ${ttlMinutes} minutes.`
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      to: [toEmail],
      subject: "Your Aquilla admin access code",
      html,
      text,
    })
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[admin-elevation] code email failed:", message)
    return false
  }
}

/**
 * AQU-2636: standalone "confirm your email" mail, for the Send verification
 * link button in account settings. Distinct from the welcome mail, which
 * carries the same link but only exists at sign-up — an account whose 7-day
 * sign-up link lapsed had no way to get another one, and since AQU-2634 an
 * unverified address no longer resolves in Add members or email-bound invites.
 *
 * Returns whether the provider accepted it, so the route can tell the caller
 * the link is on its way rather than claiming it unconditionally. Like every
 * sender here it swallows the provider error (logged, never reflected).
 */
function buildVerificationHtml(verifyUrl: string): string {
  return `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Confirm your email address</h2>
          <p>Confirm this address so teammates can add you to their projects by
             email, and so you don't lose access to your Aquilla account.</p>
          <p style="margin: 24px 0; text-align: center;">
            <a href="${verifyUrl}"
               style="display: inline-block; padding: 12px 24px; background-color: #16a34a; color: white; text-decoration: none; border-radius: 6px;">
              Verify my email
            </a>
          </p>
          <p style="color: #6b7280; font-size: 0.875rem;">
            This link works once and expires in 7 days. If you asked for a newer
            link, use that one instead — it replaces this one.
          </p>
          <p style="color: #6b7280; font-size: 0.875rem;">
            If you didn't ask for this, you can ignore it. Nothing changes until
            the link is opened.
          </p>
        </div>
      </body>
    </html>
  `.trim()
}

export async function sendVerificationEmail(
  env: EmailEnv,
  toEmail: string,
  verifyUrl: string,
): Promise<boolean> {
  if (!env.EMAIL) return false
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      // Only ever the one address the account already stores. Never a list.
      to: [toEmail],
      subject: "Confirm your Aquilla email address",
      html: buildVerificationHtml(verifyUrl),
      text: `Confirm your Aquilla email address: ${verifyUrl}\n\nThis link works once and expires in 7 days.`,
    })
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[verify] verification email failed:", message)
    return false
  }
}

/**
 * The mail an organization-created account gets: the first one ("setup", sent
 * when a Maintainer or Owner creates the account) and the one a rescue sends
 * ("rescue", when that organization mints a new set-password link for it).
 * Both name who acted and for which organization, and carry the username,
 * because the reader did not choose it. Pure and exported so the copy can be
 * unit-tested without an EMAIL binding.
 */
export function buildAccountLinkEmail(
  kind: "setup" | "rescue",
  link: string,
  details: { orgName: string; actor: string; username: string },
): { subject: string; html: string; text: string } {
  const org = escapeHtml(details.orgName)
  const actor = escapeHtml(details.actor)
  const username = escapeHtml(details.username)
  const setup = kind === "setup"
  const subject = setup
    ? `${details.actor} created an Aquilla account for you in ${details.orgName}`
    : `${details.actor} sent you a link to set a new Aquilla password`
  const heading = setup ? `Your account in ${org} is ready` : "Set a new password"
  const lead = setup
    ? `<strong>${actor}</strong> created an Aquilla account for you and added you to the <strong>${org}</strong> organization. Choose a password to start using it.`
    : `<strong>${actor}</strong> from the <strong>${org}</strong> organization created a link for you to set a new password on your Aquilla account. Your current password keeps working until you use the link.`
  const button = setup ? "Set my password" : "Set a new password"
  const footer = setup
    ? "If you weren't expecting this account, you can ignore this email. Nobody can sign in to the account until a password is set from this link."
    : "If you didn't ask for this, you can ignore this email. Nothing changes unless the link is used."
  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">${heading}</h2>
          <p>${lead}</p>
          <p>Your username is <strong>${username}</strong>.</p>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${link}"
               style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px;">
              ${button}
            </a>
          </p>
          <p>Or copy and paste this link into your browser:</p>
          <p style="background-color: #f3f4f6; padding: 10px; word-break: break-all;">
            ${link}
          </p>
          <p>This link works once and expires in ${setup ? "7 days" : "24 hours"}.</p>
          <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
          <p style="color: #6b7280; font-size: 0.875rem;">${footer}</p>
        </div>
      </body>
    </html>
  `.trim()
  const text = setup
    ? `${details.actor} created an Aquilla account for you in ${details.orgName}. Your username is ${details.username}. Set your password: ${link}\n\nThis link works once and expires in 7 days.`
    : `${details.actor} from ${details.orgName} created a link for you to set a new Aquilla password. Your username is ${details.username}. Set a new password: ${link}\n\nThis link works once and expires in 24 hours. Your current password keeps working until you use it.`
  return { subject: oneLine(subject), html, text }
}

/**
 * Deliver an account setup or rescue link. Returns whether the provider
 * accepted it, so the route can tell the caller the truth: with no EMAIL
 * binding (local/e2e) or a failed send, nothing is on its way.
 */
export async function sendAccountLinkEmail(
  env: EmailEnv,
  kind: "setup" | "rescue",
  toEmail: string,
  link: string,
  details: { orgName: string; actor: string; username: string },
): Promise<boolean> {
  if (!env.EMAIL) return false
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const { subject, html, text } = buildAccountLinkEmail(kind, link, details)
  try {
    const receipt = await env.EMAIL.send({ from, replyTo, to: [toEmail], subject, html, text })
    return Boolean(receipt.messageId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[org-accounts] account link email failed:", message)
    return false
  }
}

// A user opening mail may be signed out, especially after a password reset.
// Login forwards active sessions directly to settings and keeps this
// destination through sign-in without putting account or token data in mail URLs.
function tokenSettingsLink(env: EmailEnv): string {
  const link = new URL("/login", env.BASE_URL || "https://aquilla.app")
  link.searchParams.set("next", "/preferences/api-tokens")
  return link.href
}

export async function sendPasswordResetConfirmation(env: EmailEnv, email: string): Promise<void> {
  if (!env.EMAIL || !isReplyableEmail(email)) return
  const text = [
    "Your Aquilla password was reset. We revoked all your API tokens.",
    "Reconnect any agents you use. To replace a personal token, open Preferences → API tokens and create a new token.",
    tokenSettingsLink(env),
    "If you didn’t reset your password, contact Aquilla support immediately.",
  ].join("\n\n")
  try {
    await env.EMAIL.send({
      from: env.EMAIL_FROM || "noreply@support.aquilla.app",
      replyTo: env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO,
      to: [email],
      subject: "Your Aquilla password was reset",
      text,
    })
  } catch {
    console.warn("[password-reset] Could not send reset confirmation")
  }
}

export async function sendPasswordResetEmail(
  env: EmailEnv,
  toEmail: string,
  resetUrl: string,
): Promise<void> {
  if (!env.EMAIL) {
    throw new Error("EMAIL binding is not configured")
  }
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const html = buildPasswordResetHtml(resetUrl)
  const text = `Reset your password: ${resetUrl}`
  try {
    const receipt = await env.EMAIL.send({
      from,
      replyTo,
      to: [toEmail],
      subject: "Password Reset Request",
      html,
      text,
    })
    if (!receipt.messageId) throw new Error("Delivery unconfirmed")
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to send email: ${message}`)
  }
}

/**
 * Send the retention recap (weekly/monthly cron, or on demand from the admin
 * console) to platform operators. Best-effort like the other senders: false
 * when EMAIL is unbound or the provider rejects it.
 */
export async function sendRetentionReportEmail(
  env: EmailEnv,
  to: string[],
  report: { subject: string; text: string; html: string },
): Promise<boolean> {
  if (!env.EMAIL || to.length === 0) return false
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  try {
    await env.EMAIL.send({ from, replyTo, to, subject: oneLine(report.subject), html: report.html, text: report.text })
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[retention-report] email failed:", message)
    return false
  }
}

/** The whole message, attachments included, may not pass 5 MiB. Base64 adds a
 *  third, so a screenshot over 3 MiB goes out as its R2 key instead. */
export const FEEDBACK_EMAIL_MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024

/** A report sent to the inboxes of the feedback routes that match it. */
export interface FeedbackRouteEmail {
  /** The three answers, each shown under its own heading (AQU-2467). */
  answers: FeedbackAnswers
  username: string
  displayName?: string | null
  /** The reporter's account email, "" when none is on file. */
  userEmail: string
  /** Optional reply email typed on the form (preferred over userEmail for follow-up). */
  contactEmail?: string | null
  orgName?: string | null
  projectName?: string | null
  route: string
  fileId?: string | null
  /** Display name of the file, looked up by the server (AQU-2466). */
  fileName?: string | null
  sessionReplayUrl?: string | null
  screenshotKey?: string | null
  /** True when the user attached a screenshot but it was not kept. */
  screenshotDropped?: boolean
  /** True when the screenshot was too large to attach to the mail. */
  screenshotTooLarge?: boolean
  /** ISO time of the report. */
  sentAt: string
}

const NO_USER_EMAIL = "No email on file. Contact this user through their project manager."

/** Accounts made without a real address can carry a stand-in. Only a plausible
 *  address on a real-looking domain is used as Reply-To. */
export function isReplyableEmail(value: string | null | undefined): boolean {
  const email = (value ?? "").trim().toLowerCase()
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/.test(email)) return false
  const domain = email.slice(email.lastIndexOf("@") + 1)
  if (/\.(invalid|local|localhost|test|example)$/.test(domain)) return false
  return !/^(no-?email|noreply|no-reply)@/.test(email)
}

/**
 * Build the support email for one report (subject, HTML, text). Pure and
 * exported so the copy can be unit-tested without an EMAIL binding.
 */
export function buildFeedbackRouteEmail(r: FeedbackRouteEmail): {
  subject: string
  html: string
  text: string
} {
  const org = r.orgName?.trim() || "No org"
  const project = r.projectName?.trim() || null
  const firstLine = oneLine(r.answers.whatHappened.split(/\r?\n/).find((l) => l.trim()) ?? "")
  const snippet = firstLine.length > 60 ? `${firstLine.slice(0, 59).trimEnd()}…` : firstLine
  const subject = oneLine(
    `[Aquilla support] ${org}${project ? ` / ${project}` : ""}: ${snippet}`,
  )

  const contactEmail = r.contactEmail?.trim() || null
  const email = r.userEmail.trim() || (contactEmail ? "(none on file)" : NO_USER_EMAIL)
  // A row's third element, when present, is the URL its value links to.
  const rows: [string, string, string?][] = [
    ["User", r.username.trim()],
  ]
  if (r.displayName?.trim()) rows.push(["Name", r.displayName.trim()])
  if (contactEmail) rows.push(["Reply email", contactEmail])
  rows.push(["Email", email], ["Org", org])
  if (project) rows.push(["Project", project])
  const page = feedbackPageLink(r.route, project)
  if (page) rows.push(["Page", page.text, page.url])
  else rows.push(["Page", r.route.trim() || "(unknown)"])
  // The name when the server found one; the id the client sent otherwise.
  const file = r.fileName?.trim() || r.fileId?.trim()
  if (file) rows.push(["File", file])
  rows.push(["Sent", r.sentAt])
  if (r.sessionReplayUrl?.trim()) rows.push(["Session replay", r.sessionReplayUrl.trim()])
  if (r.screenshotKey) {
    rows.push([
      "Screenshot",
      r.screenshotTooLarge
        ? `Too large to attach. Stored in R2 at ${r.screenshotKey}`
        : `Attached. Also stored in R2 at ${r.screenshotKey}`,
    ])
  } else if (r.screenshotDropped) {
    rows.push(["Screenshot", "The user attached one, but it could not be saved."])
  }

  const sections = feedbackAnswerSections(r.answers)
  const html = `
    <html>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
        <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
          <h2 style="color: #2563eb; margin-bottom: 16px;">Report from ${escapeHtml(r.username.trim())}</h2>
          ${sections
            .map(
              (s) =>
                `<h3 style="margin: 16px 0 4px; font-size: 1rem;">${escapeHtml(s.heading)}</h3>
          <p style="white-space: pre-wrap; background-color: #f3f4f6; padding: 12px; border-radius: 6px; margin-top: 0;">${escapeHtml(s.body)}</p>`,
            )
            .join("\n          ")}
          <table style="border-collapse: collapse; width: 100%; font-size: 0.9rem;">
            ${rows
              .map(
                ([k, v, href]) =>
                  `<tr><td style="padding: 4px 12px 4px 0; color: #6b7280; vertical-align: top; white-space: nowrap;">${escapeHtml(k)}</td><td style="padding: 4px 0; word-break: break-word;">${
                    href
                      ? `<a href="${escapeHtml(href)}" style="color: #2563eb;">${escapeHtml(v)}</a>`
                      : escapeHtml(v)
                  }</td></tr>`,
              )
              .join("\n            ")}
          </table>
        </div>
      </body>
    </html>
  `.trim()
  // Plain text cannot hide a URL behind words, so it follows the text.
  const text = `${formatAnswersText(r.answers)}\n\n${rows
    .map(([k, v, href]) => (href ? `${k}: ${v} <${href}>` : `${k}: ${v}`))
    .join("\n")}`
  return { subject, html, text }
}

/** What happened to a route email (AQU-2467). `unbound` (no EMAIL binding:
 *  local/e2e) is not a failure; `failed` (the mail service refused it) is. */
export type FeedbackEmailOutcome = "sent" | "unbound" | "failed"

/**
 * Email one report to the inboxes of its matching feedback routes. Reports
 * `unbound` when EMAIL is absent or there is nobody to send to, `failed` when
 * the provider rejects it. Reply-To prefers the contact email typed on the form
 * (when replyable), then the reporter's account email, so a reply reaches them
 * even when their account uses a burner address.
 */
export async function sendFeedbackRouteEmail(
  env: EmailEnv,
  to: string[],
  report: FeedbackRouteEmail,
  screenshot: { bytes: Uint8Array; ext: string; contentType: string } | null,
): Promise<FeedbackEmailOutcome> {
  if (!env.EMAIL || to.length === 0) return "unbound"
  const from = env.EMAIL_FROM || "noreply@support.aquilla.app"
  const replyTo = isReplyableEmail(report.contactEmail)
    ? report.contactEmail!.trim()
    : isReplyableEmail(report.userEmail)
      ? report.userEmail.trim()
      : env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO
  const attach = screenshot !== null && screenshot.bytes.byteLength <= FEEDBACK_EMAIL_MAX_ATTACHMENT_BYTES
  const { subject, html, text } = buildFeedbackRouteEmail({
    ...report,
    screenshotTooLarge: screenshot !== null && !attach,
  })
  try {
    await env.EMAIL.send({
      from,
      replyTo,
      to,
      subject,
      html,
      text,
      ...(attach && screenshot
        ? {
            attachments: [
              {
                content: screenshot.bytes,
                filename: `screenshot.${screenshot.ext}`,
                type: screenshot.contentType,
                disposition: "attachment" as const,
              },
            ],
          }
        : {}),
    })
    return "sent"
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn("[feedback-routes] email failed:", message)
    return "failed"
  }
}

export interface TokenReminder {
  id: string
  days: number
  prefix: string
  expiresAt: string
  oauth: boolean
}

export async function sendTokenExpiryEmail(env: EmailEnv, email: string, items: TokenReminder[]): Promise<boolean> {
  const lines = items.map(item => {
    const when = item.days === 0 ? "expired" : "expires"
    const kind = item.oauth ? "Agent connection" : "Personal token"
    return `${kind} (${item.prefix}…) ${when} on ${new Date(item.expiresAt).toUTCString()}.`
  })
  const first = items[0]
  const subject = items.length > 1 ? `${items.length} Aquilla API tokens need attention`
    : first.days === 0 ? "Your Aquilla API token expired"
    : `Your Aquilla API token expires within ${first.days} ${first.days === 1 ? "day" : "days"}`
  const actions = []
  if (items.some(item => !item.oauth)) actions.push("Open Preferences → API tokens → New token. Replace personal tokens in the integrations that use them.")
  if (items.some(item => item.oauth)) actions.push("Reconnect your agent from its app to keep using Aquilla.")
  const result = await env.EMAIL!.send({
    from: env.EMAIL_FROM || "noreply@support.aquilla.app",
    replyTo: env.EMAIL_REPLY_TO || DEFAULT_REPLY_TO,
    to: [email],
    subject,
    text: [lines.join("\n"), ...actions, tokenSettingsLink(env), "No action is needed for tokens you no longer use."].join("\n\n"),
  })
  // The suppression wrapper returns an empty ID if it dropped the recipient.
  return Boolean(result.messageId)
}
