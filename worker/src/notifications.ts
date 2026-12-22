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
  const raw = (env.SITE_URL || 'https://sangeraf.github.io/utiranyonline/').trim();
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

function wrapEmailHtml(title: string, bodyHtml: string, ctaLabel: string, ctaUrl: string): string {
  return `
    <div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1f2421;background:#faf8f4;border-radius:12px;border:1px solid #e7e1d6;">
      <div style="font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#2f6f5e;margin-bottom:8px;">Útirány Online</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#1f2421;">${escapeHtml(title)}</h2>
      <div style="font-size:15px;line-height:1.6;color:#333935;">${bodyHtml}</div>
      <div style="margin-top:20px;">
        <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:10px 18px;background:#2f6f5e;color:#ffffff;text-decoration:none;border-radius:999px;font-weight:600;font-size:14px;">${escapeHtml(ctaLabel)}</a>
      </div>
      <p style="margin-top:22px;font-size:12px;color:#6c736e;">Az e-mail értesítéseket bármikor módosíthatod az oldalon a Fiókom menüpontban.</p>
    </div>
  `.trim();
}

export function buildNewPostEmail(opts: {
  to: string;
  tripTitle: string;
  dayTitle: string;
  dayDate: string | null;
  url: string;
}): EmailMessage {
  const subject = `Új bejegyzés: ${opts.dayTitle} — Útirány Online`;
  const dateLine = opts.dayDate ? ` (${opts.dayDate})` : '';
  const text = `Új bejegyzés jelent meg az Útirány Online naplóban!\n\nUtazás: ${opts.tripTitle}\nBejegyzés: ${opts.dayTitle}${dateLine}\n\nMegtekintés: ${opts.url}`;
  const html = wrapEmailHtml(
    opts.dayTitle,
    `<p style="margin:0 0 8px;">Új bejegyzés jelent meg a(z) <strong>${escapeHtml(opts.tripTitle)}</strong> utazásban${opts.dayDate ? ` (${escapeHtml(opts.dayDate)})` : ''}.</p>`,
    'Bejegyzés megtekintése',
    opts.url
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
}): EmailMessage {
  const subject = `${opts.authorName} válaszolt a hozzászólásodra — Útirány Online`;
  const loc = opts.tripTitle ? `${opts.tripTitle} — ${opts.dayTitle}` : opts.dayTitle;
  const text = `${opts.authorName} válaszolt a hozzászólásodra (${loc}):\n\nEredeti hozzászólásod: "${opts.originalBody}"\nVálasz: "${opts.replyBody}"\n\nMegtekintés: ${opts.url}`;
  const html = wrapEmailHtml(
    `${opts.authorName} válaszolt a hozzászólásodra`,
    `<p style="margin:0 0 10px;color:#5a625d;">${escapeHtml(loc)}</p>
     <blockquote style="margin:0 0 12px;padding:8px 12px;border-left:3px solid #c9c1b4;color:#5a625d;background:#f2eee6;border-radius:6px;">${escapeHtml(opts.originalBody)}</blockquote>
     <p style="margin:0;white-space:pre-wrap;">${escapeHtml(opts.replyBody)}</p>`,
    'Válasz megtekintése',
    opts.url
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
}): EmailMessage {
  const subject = `Új hozzászólás: ${opts.dayTitle} — Útirány Online`;
  const loc = opts.tripTitle ? `${opts.tripTitle} — ${opts.dayTitle}` : opts.dayTitle;
  const text = `${opts.authorName} hozzászólt ehhez a bejegyzéshez (${loc}):\n\n"${opts.commentBody}"\n\nMegtekintés: ${opts.url}`;
  const html = wrapEmailHtml(
    `Új hozzászólás: ${opts.authorName}`,
    `<p style="margin:0 0 10px;color:#5a625d;">${escapeHtml(loc)}</p>
     <p style="margin:0;white-space:pre-wrap;padding:10px 12px;background:#ffffff;border:1px solid #e7e1d6;border-radius:8px;">${escapeHtml(opts.commentBody)}</p>`,
    'Hozzászólás megtekintése',
    opts.url
  );
  return { to: opts.to, subject, text, html };
}
