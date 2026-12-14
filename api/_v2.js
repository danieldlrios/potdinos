'use strict';
// (v30) Answers as cards, in Discord's newer message layout (Components V2): one box per answer with a colored edge
// (red for carnivores, green for herbivores, as on the site's cards; amber for everything else), the in-game icon
// beside the name, the site's picture under it and the buttons inside the box. _bot.js writes every answer as an
// embed; toV2 turns one into a card. An answer Discord wouldn't take as a card (more than 4,000 characters of text or
// more than 40 parts) stays an embed, so nothing is ever cut short. DINODEX_CLASSIC=1 in Vercel turns cards off.
const V2 = 1 << 15;
const T = { SECTION: 9, TEXT: 10, THUMB: 11, GALLERY: 12, SEP: 14, CONTAINER: 17 };
const MAX_PARTS = 40, MAX_TEXT = 4000;
// a plain title or footer (embeds show those as plain text), written as one line of markdown that shows it exactly:
// no formatting, links, mentions, headings or line breaks from the names in it
const md = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().replace(/[\\*_~`|>[\]<]/g, '\\$&').replace(/^([#-])/, '\\$1');
// an embed's fields as text: short side-by-side fields three to a line ("**Health:** 600 · **Armor:** 1 · …"),
// the rest as a bold name over its value
function fieldsText(fields) {
  const out = [];
  let line = [];
  const flush = () => { if (line.length) { out.push(line.join(' · ')); line = []; } };
  for (const f of fields || []) {
    const name = String((f && f.name) || '').trim(), value = String((f && f.value) || '').trim();
    if (!value) continue;
    if (f.inline && !value.includes('\n') && (name.length + value.length) < 56) {
      line.push(`**${name}:** ${value}`);
      if (line.length === 3) flush();
    } else {
      flush();
      out.push(name ? `**${name}**\n${value}` : value);
    }
  }
  flush();
  return out.join('\n\n');
}
// every part counts toward Discord's limit of 40, nested ones too
function parts(node) {
  let n = 1;
  for (const c of (node && node.components) || []) n += parts(c);
  if (node && node.accessory) n += parts(node.accessory);
  return n;
}
function textLength(node) {
  let n = node && node.type === T.TEXT ? String(node.content || '').length : 0;
  for (const c of (node && node.components) || []) n += textLength(c);
  return n;
}
function toV2(data) {
  if (!data || data.poll || data.content || !Array.isArray(data.embeds) || data.embeds.length !== 1) return null;
  const e = data.embeds[0] || {};
  const kids = [];
  const title = e.title ? `### ${e.url ? `[${md(e.title)}](${e.url})` : md(e.title)}` : '';
  const head = [title, String(e.description || '').trim()].filter(Boolean).join('\n');
  if (head) {
    const text = { type: T.TEXT, content: head };
    kids.push(e.thumbnail && e.thumbnail.url
      ? { type: T.SECTION, components: [text], accessory: { type: T.THUMB, media: { url: e.thumbnail.url }, description: String(e.title || 'Picture').slice(0, 1000) } }
      : text);
  }
  const f = fieldsText(e.fields);
  if (f) {
    if (kids.length) kids.push({ type: T.SEP, divider: true, spacing: 1 });
    kids.push({ type: T.TEXT, content: f });
  }
  if (e.image && e.image.url) kids.push({ type: T.GALLERY, items: [{ media: { url: e.image.url }, description: String(e.title || 'Picture').slice(0, 1000) }] });
  if (e.footer && e.footer.text) kids.push({ type: T.TEXT, content: '-# ' + md(e.footer.text) });
  for (const row of data.components || []) if (row && row.type === 1 && Array.isArray(row.components) && row.components.length) kids.push(row);
  if (!kids.length) return null;
  const card = { type: T.CONTAINER, components: kids };
  if (Number.isInteger(e.color)) card.accent_color = e.color;
  if (parts(card) > MAX_PARTS || textLength(card) > MAX_TEXT) return null;
  const out = Object.assign({}, data, { components: [card], flags: (data.flags || 0) | V2 });
  delete out.embeds;
  delete out.content;
  return out;
}
module.exports = { toV2, V2, parts, textLength, fieldsText, MAX_PARTS, MAX_TEXT };
