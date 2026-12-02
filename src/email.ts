import { marked } from "marked";
import {
  IMAGE_EXT,
  MAX_TOTAL_IMAGE_BYTES,
  MediaResolver,
  prepareImage,
  VIDEO_EXT,
  type InlineImage,
} from "./media";
import type { DateParts, Note } from "./vault";

type DatedNote = Note & { date: DateParts };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Build the link a note card points at.
 *
 * Without `redirectBase` it's a raw `obsidian://` deep link — clickable in
 * clients that keep custom-protocol links (e.g. Apple Mail). Many webmail
 * clients (Proton Mail, Gmail) strip those, so when `redirectBase` is set we
 * point at an https redirect page that reconstructs and forwards to the
 * obsidian:// URI — https survives every client.
 */
function noteLink(vaultName: string, relPath: string, redirectBase?: string): string {
  const file = relPath.replace(/\.md$/, "");
  if (!redirectBase) {
    return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}`;
  }
  const sep = redirectBase.includes("?") ? "&" : "?";
  return `${redirectBase}${sep}vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}`;
}

const IMAGE_EMBED = /!\[([^\]]*)\]\(([^)]+)\)|!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;

function placeholder(text: string): string {
  return `<div class="media-note">${text}<span> — open in Obsidian to view</span></div>`;
}

/** Shared state while rendering one email: the images attached so far. */
interface RenderContext {
  resolver: MediaResolver;
  images: InlineImage[];
  bytes: number;
}

/**
 * Turn a note's markdown into email HTML: the full text, with each photo shown
 * inline where it sits in the note. Videos can't play in email, so they become
 * a short "open in Obsidian" line in place.
 */
async function renderBody(note: DatedNote, ctx: RenderContext): Promise<string> {
  let body = note.body;

  // The first H1 is already the card's title.
  body = body.replace(/^#\s+(.+)\n?/m, (line, text: string) => (text.trim() === note.title ? "" : line));

  // Replace each image/video embed with HTML, resolving files as we go.
  const parts: string[] = [];
  let last = 0;
  for (const m of body.matchAll(IMAGE_EMBED)) {
    parts.push(body.slice(last, m.index));
    last = m.index! + m[0].length;
    const target = (m[2] ?? m[3]).trim().replace(/\s+"[^"]*"$/, ""); // drop any "title"
    const path = target.split(/[?#]/)[0];

    if (VIDEO_EXT.test(path)) {
      parts.push(`\n\n${placeholder("🎥 Video")}\n\n`);
      continue;
    }
    if (!IMAGE_EXT.test(path)) {
      parts.push(m[0]);
      continue;
    }

    const abs = await ctx.resolver.resolve(note.absPath, target);
    if (!abs || ctx.bytes >= MAX_TOTAL_IMAGE_BYTES) {
      if (!abs) console.warn(`[image] not found: ${target} (in ${note.relPath})`);
      parts.push(`\n\n${placeholder("📷 Photo")}\n\n`);
      continue;
    }
    try {
      const content = await prepareImage(abs);
      const contentId = `img${ctx.images.length + 1}`;
      ctx.images.push({ contentId, filename: `${contentId}.jpg`, content });
      ctx.bytes += content.length;
      const alt = escapeHtml(m[1] ?? "");
      parts.push(`\n\n<img src="cid:${contentId}" alt="${alt}" width="520" class="photo">\n\n`);
    } catch (err) {
      console.warn(`[image] could not process ${abs}: ${err instanceof Error ? err.message : err}`);
      parts.push(`\n\n${placeholder("📷 Photo")}\n\n`);
    }
  }
  parts.push(body.slice(last));
  body = parts.join("");

  // Obsidian wikilinks → their display text (no vault to link to from email).
  body = body.replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, a: string, b?: string) => b || a);

  return marked.parse(body, { gfm: true, breaks: true, async: false });
}

export interface RenderedEmail {
  html: string;
  images: InlineImage[];
}

export async function renderEmail(
  notes: DatedNote[],
  opts: { vaultName: string; vaultDir: string; dayLabel: string; redirectBase?: string },
): Promise<RenderedEmail> {
  const ctx: RenderContext = { resolver: new MediaResolver(opts.vaultDir), images: [], bytes: 0 };

  const cards: string[] = [];
  for (const n of notes) {
    const uri = noteLink(opts.vaultName, n.relPath, opts.redirectBase);
    const body = await renderBody(n, ctx);
    cards.push(`
      <tr><td style="padding:0 0 16px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #ececec;border-radius:12px;">
          <tr><td style="padding:18px 20px;">
            <div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#9a9a9a;font-weight:600;">${n.date.year}</div>
            <a href="${uri}" style="display:inline-block;margin:4px 0 6px;font-size:17px;line-height:1.3;color:#1a1a1a;text-decoration:none;font-weight:600;">${escapeHtml(n.title)}</a>
            <div class="note" style="font-size:14px;line-height:1.55;color:#444444;">${body}</div>
            <div style="margin-top:14px;">
              <a href="${uri}" style="display:inline-block;padding:9px 16px;background:#6c4cf0;color:#ffffff;font-size:13px;font-weight:600;text-decoration:none;border-radius:8px;">Open in Obsidian&nbsp;↗</a>
            </div>
          </td></tr>
        </table>
      </td></tr>`);
  }

  const html = `<!doctype html><html><head><meta charset="utf-8">
  <style>
    .note p { margin: 0 0 10px; }
    .note ul, .note ol { margin: 0 0 10px; padding-left: 22px; }
    .note li { margin: 0 0 4px; }
    .note li > ul, .note li > ol { margin: 4px 0 0; }
    .note h1, .note h2, .note h3, .note h4, .note h5, .note h6 { margin: 14px 0 6px; font-size: 15px; line-height: 1.35; color: #1a1a1a; }
    .note blockquote { margin: 0 0 10px; padding-left: 12px; border-left: 3px solid #e2e2e2; color: #666666; }
    .note a { color: #6c4cf0; }
    .note img.photo { display: block; width: 100%; max-width: 100%; height: auto; margin: 6px 0 12px; border-radius: 8px; }
    .note .media-note { margin: 6px 0 12px; font-size: 13px; color: #8a8a8a; font-weight: 600; }
    .note .media-note span { font-weight: 400; color: #b0b0b0; }
  </style></head><body style="margin:0;padding:0;background:#f6f6f4;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f6f4;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <tr><td style="padding:0 4px 18px;border-bottom:1px solid #ececec;">
          <div style="font-size:18px;font-weight:700;color:#1a1a1a;">${escapeHtml(opts.vaultName)}</div>
        </td></tr>
        <tr><td style="padding:20px 4px;">
          <div style="font-size:13px;letter-spacing:.05em;text-transform:uppercase;color:#9a9a9a;font-weight:600;">On this day</div>
          <div style="font-size:26px;font-weight:700;color:#1a1a1a;margin-top:2px;">${opts.dayLabel}</div>
        </td></tr>
        ${cards.join("")}
        <tr><td style="padding:8px 4px 0;font-size:12px;color:#b0b0b0;">From your Obsidian vault</td></tr>
      </table>
    </td></tr>
  </table></body></html>`;

  return { html, images: ctx.images };
}

export async function sendEmail(opts: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  images?: InlineImage[];
}): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: opts.from,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      // Inline images: the HTML refers to each by `cid:<content_id>`.
      attachments: (opts.images ?? []).map((img) => ({
        filename: img.filename,
        content: img.content.toString("base64"),
        content_id: img.contentId,
        content_type: "image/jpeg",
      })),
    }),
  });

  if (!res.ok) {
    throw new Error(`Resend ${res.status}: ${await res.text()}`);
  }
}
