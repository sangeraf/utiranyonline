import type { Env } from './types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getSiteBaseUrl(env: Pick<Env, 'SITE_URL'>): string {
  const raw = (env.SITE_URL || 'https://utiranyonline.hu/').trim();
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export function buildDayPostUrl(
  env: Pick<Env, 'SITE_URL'>,
  tripId: string,
  dayId: string,
  commentId?: number
): string {
  const base = getSiteBaseUrl(env);
  const path = `#/utazas/${encodeURIComponent(tripId)}/nap/${encodeURIComponent(dayId)}`;
  return commentId ? `${base}${path}?comment=${commentId}` : `${base}${path}`;
}

export function buildAccountUrl(env: Pick<Env, 'SITE_URL'>): string {
  return `${getSiteBaseUrl(env)}#/fiokom`;
}

export function buildAdminUsersUrl(env: Pick<Env, 'SITE_URL'>): string {
  return `${getSiteBaseUrl(env)}#/admin/felhasznalok`;
}

export function buildPasswordResetUrl(env: Pick<Env, 'SITE_URL'>, token: string): string {
  return `${getSiteBaseUrl(env)}#/jelszo-visszaallitas?token=${encodeURIComponent(token)}`;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export async function sendEmailViaWebhook(
  env: Pick<Env, 'EMAIL_WEBHOOK_URL' | 'EMAIL_WEBHOOK_SECRET'>,
  msg: EmailMessage
): Promise<boolean> {
  const url = (env.EMAIL_WEBHOOK_URL || '').trim();
  if (!url) return false;

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env.EMAIL_WEBHOOK_SECRET || '',
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      }),
    });
    if (!resp.ok) {
      console.error('Email webhook HTTP error:', resp.status);
      return false;
    }
    const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (data.ok === false) {
      console.error('Email webhook rejected:', data.error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Email webhook fetch failed:', err);
    return false;
  }
}

export async function sendEmailsBatch(
  env: Pick<Env, 'EMAIL_WEBHOOK_URL' | 'EMAIL_WEBHOOK_SECRET'>,
  messages: EmailMessage[]
): Promise<{ sent: number; failed: number }> {
  if (!env.EMAIL_WEBHOOK_URL?.trim() || messages.length === 0) {
    return { sent: 0, failed: 0 };
  }
  const results = await Promise.all(messages.map((m) => sendEmailViaWebhook(env, m)));
  let sent = 0;
  let failed = 0;
  for (const ok of results) {
    if (ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

export async function postToFacebookPage(
  env: Pick<Env, 'FACEBOOK_PAGE_ID' | 'FACEBOOK_PAGE_ACCESS_TOKEN'>,
  message: string,
  link: string
): Promise<{ posted: boolean; skipped: boolean; postId: string | null; error?: string }> {
  const pageId = (env.FACEBOOK_PAGE_ID || '').trim();
  const pageToken = (env.FACEBOOK_PAGE_ACCESS_TOKEN || '').trim();
  if (!pageId || !pageToken) {
    return { posted: false, skipped: true, postId: null };
  }

  try {
    const params = new URLSearchParams({
      message,
      link,
      access_token: pageToken,
    });
    const resp = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      }
    );
    const data = (await resp.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    if (!resp.ok || !data.id) {
      const errMsg = data.error?.message || `Facebook API hiba (${resp.status})`;
      console.error('Facebook Page post failed:', errMsg);
      return { posted: false, skipped: false, postId: null, error: errMsg };
    }
    return { posted: true, skipped: false, postId: data.id };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Ismeretlen Facebook hiba';
    console.error('Facebook Page post error:', errMsg);
    return { posted: false, skipped: false, postId: null, error: errMsg };
  }
}

const DEFAULT_ACCOUNT_URL = 'https://utiranyonline.hu/#/fiokom';

function emailWatermarkText(accountUrl: string): string {
  return `\n\n---\nEz egy automatikus email. Értesítések kezelése: ${accountUrl}`;
}

function wrapEmailHtml(
  contentHtml: string,
  ctaLabel: string,
  ctaUrl: string,
  accountUrl = DEFAULT_ACCOUNT_URL
): string {
  return `
    <div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#f4f1ea;padding:28px 16px;color:#1f2421;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;border:1px solid #e6dfd3;overflow:hidden;box-shadow:0 4px 18px rgba(31,36,33,0.06);">
        <div style="background:#2d5a4c;padding:16px 24px;">
          <div style="font-size:14px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#ffffff;">Útirány Online</div>
        </div>
        <div style="padding:24px;">
          <div style="font-size:15px;line-height:1.6;color:#2c332f;">${contentHtml}</div>
          <div style="margin-top:22px;">
            <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:11px 22px;background:#2d5a4c;color:#ffffff;text-decoration:none;border-radius:999px;font-weight:600;font-size:14px;">${escapeHtml(ctaLabel)}</a>
          </div>
        </div>
        <div style="padding:14px 24px;background:#faf8f4;border-top:1px solid #ede7dc;font-size:12px;color:#6c736e;line-height:1.5;">
          Ez egy automatikus email. Értesítések kezelése: <a href="${escapeHtml(accountUrl)}" style="color:#2d5a4c;text-decoration:underline;">${escapeHtml(accountUrl)}</a>
        </div>
      </div>
    </div>
  `.trim();
}

export function buildNewPostEmail(opts: {
  to: string;
  tripTitle: string;
  dayTitle: string;
  dayDate: string | null;
  url: string;
  accountUrl?: string;
}): EmailMessage {
  const accountUrl = opts.accountUrl || DEFAULT_ACCOUNT_URL;
  const subject = `Új bejegyzés: ${opts.dayTitle} — Útirány Online`;
  const textLines = [
    `Új bejegyzés jelent meg a(z) ${opts.tripTitle} utazásban:`,
    '',
    opts.dayTitle,
    ...(opts.dayDate ? [opts.dayDate] : []),
    '',
    `Megtekintés: ${opts.url}`,
  ];
  const text = textLines.join('\n') + emailWatermarkText(accountUrl);
  const html = wrapEmailHtml(
    `<p style="margin:0 0 12px;color:#5a625d;font-size:14px;">Új bejegyzés jelent meg a(z) <strong style="color:#1f2421;">${escapeHtml(opts.tripTitle)}</strong> utazásban:</p>
     <h2 style="margin:0 0 6px;font-size:22px;line-height:1.3;color:#1f2421;">${escapeHtml(opts.dayTitle)}</h2>
     ${opts.dayDate ? `<p style="margin:0;font-size:14px;color:#6c736e;">${escapeHtml(opts.dayDate)}</p>` : ''}`,
    'Bejegyzés megtekintése',
    opts.url,
    accountUrl
  );
  return { to: opts.to, subject, text, html };
}

export function buildCommentReplyEmail(opts: {
  to: string;
  authorName: string;
  tripTitle: string | null;
  dayTitle: string;
  originalBody: string;
  replyBody: string;
  url: string;
  accountUrl?: string;
}): EmailMessage {
  const accountUrl = opts.accountUrl || DEFAULT_ACCOUNT_URL;
  const subject = `${opts.authorName} válaszolt a hozzászólásodra — Útirány Online`;
  const loc = opts.tripTitle ? `${opts.tripTitle} — ${opts.dayTitle}` : opts.dayTitle;
  const text =
    `${opts.authorName} válaszolt a hozzászólásodra (${loc}):\n\nEredeti hozzászólásod: "${opts.originalBody}"\nVálasz: "${opts.replyBody}"\n\nMegtekintés: ${opts.url}` +
    emailWatermarkText(accountUrl);
  const html = wrapEmailHtml(
    `<h2 style="margin:0 0 6px;font-size:20px;color:#1f2421;">${escapeHtml(opts.authorName)} válaszolt a hozzászólásodra</h2>
     <p style="margin:0 0 14px;font-size:13px;color:#6c736e;">${escapeHtml(loc)}</p>
     <blockquote style="margin:0 0 12px;padding:10px 14px;border-left:3px solid #c9c1b4;color:#5a625d;background:#f7f4ee;border-radius:6px;font-size:14px;">${escapeHtml(opts.originalBody)}</blockquote>
     <p style="margin:0;white-space:pre-wrap;">${escapeHtml(opts.replyBody)}</p>`,
    'Válasz megtekintése',
    opts.url,
    accountUrl
  );
  return { to: opts.to, subject, text, html };
}

export function buildAdminNewCommentEmail(opts: {
  to: string;
  authorName: string;
  tripTitle: string | null;
  dayTitle: string;
  commentBody: string;
  url: string;
  accountUrl?: string;
}): EmailMessage {
  const accountUrl = opts.accountUrl || DEFAULT_ACCOUNT_URL;
  const subject = `Új hozzászólás: ${opts.dayTitle} — Útirány Online`;
  const loc = opts.tripTitle ? `${opts.tripTitle} — ${opts.dayTitle}` : opts.dayTitle;
  const text =
    `${opts.authorName} hozzászólt ehhez a bejegyzéshez (${loc}):\n\n"${opts.commentBody}"\n\nMegtekintés: ${opts.url}` +
    emailWatermarkText(accountUrl);
  const html = wrapEmailHtml(
    `<h2 style="margin:0 0 6px;font-size:20px;color:#1f2421;">Új hozzászólás: ${escapeHtml(opts.authorName)}</h2>
     <p style="margin:0 0 14px;font-size:13px;color:#6c736e;">${escapeHtml(loc)}</p>
     <p style="margin:0;white-space:pre-wrap;padding:12px 14px;background:#faf8f4;border:1px solid #e6dfd3;border-radius:8px;">${escapeHtml(opts.commentBody)}</p>`,
    'Hozzászólás megtekintése',
    opts.url,
    accountUrl
  );
  return { to: opts.to, subject, text, html };
}

export function buildAdminPendingRegistrationEmail(opts: {
  to: string;
  requesterName: string;
  requesterEmail: string;
  adminUrl: string;
  accountUrl?: string;
}): EmailMessage {
  const accountUrl = opts.accountUrl || DEFAULT_ACCOUNT_URL;
  const display = opts.requesterName.trim() || opts.requesterEmail;
  const subject = `Új hozzáférési kérelem: ${display} — Útirány Online`;
  const text =
    `Új hozzáférési kérelem érkezett az Útirány Online oldalra:\n\nNév: ${display}\nE-mail: ${opts.requesterEmail}\n\nFelhasználók kezelése: ${opts.adminUrl}` +
    emailWatermarkText(accountUrl);
  const html = wrapEmailHtml(
    `<p style="margin:0 0 10px;color:#5a625d;font-size:14px;">Új hozzáférési kérelem vár jóváhagyásra:</p>
     <h2 style="margin:0 0 4px;font-size:20px;color:#1f2421;">${escapeHtml(display)}</h2>
     <p style="margin:0;font-size:14px;color:#6c736e;">${escapeHtml(opts.requesterEmail)}</p>`,
    'Felhasználók kezelése',
    opts.adminUrl,
    accountUrl
  );
  return { to: opts.to, subject, text, html };
}

export function buildPasswordResetEmail(opts: {
  to: string;
  userName: string;
  resetUrl: string;
  accountUrl?: string;
}): EmailMessage {
  const accountUrl = opts.accountUrl || DEFAULT_ACCOUNT_URL;
  const subject = 'Jelszó visszaállítása — Útirány Online';
  const text =
    `Szia ${opts.userName}!\n\nJelszó-visszaállítást kértél az Útirány Online fiókodhoz. Az alábbi linken 1 órán belül megadhatsz egy új jelszót:\n\n${opts.resetUrl}\n\nHa nem te kérted ezt, nyugodtan hagyd figyelmen kívül ezt az e-mailt.` +
    emailWatermarkText(accountUrl);
  const html = wrapEmailHtml(
    `<p style="margin:0 0 10px;color:#5a625d;font-size:14px;">Szia <strong style="color:#1f2421;">${escapeHtml(opts.userName)}</strong>!</p>
     <h2 style="margin:0 0 10px;font-size:20px;color:#1f2421;">Jelszó visszaállítása</h2>
     <p style="margin:0;font-size:14px;color:#5a625d;">Az alábbi gombra kattintva <strong>1 órán belül</strong> beállíthatsz egy új jelszót a fiókodhoz. Ha nem te kérted, nyugodtan hagyd figyelmen kívül ezt az üzenetet.</p>`,
    'Új jelszó beállítása',
    opts.resetUrl,
    accountUrl
  );
  return { to: opts.to, subject, text, html };
}
