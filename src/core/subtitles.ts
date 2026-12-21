/**
 * Lightweight SRT / WebVTT / ASS subtitle parser for custom Dual Subtitle rendering on Safari & Desktop.
 */

export interface SubtitleCue {
  start: number; // seconds
  end: number;   // seconds
  text: string;
}

function parseTimestamp(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) return m * 60 + s;
  }
  return null;
}

function stripTags(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, '') // ASS overrides
    .replace(/<[^>]+>/g, '')     // HTML/VTT tags
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .trim();
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  if (!raw || !raw.trim()) return [];
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // ASS / SSA format
  if (/\[Events\]/i.test(text) && /^Dialogue:/m.test(text)) {
    const cues: SubtitleCue[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      const fields = line.slice(9).split(',');
      if (fields.length < 10) continue;
      const start = parseTimestamp(fields[1]);
      const end = parseTimestamp(fields[2]);
      const body = stripTags(fields.slice(9).join(','));
      if (start !== null && end !== null && end > start && body) {
        cues.push({ start, end, text: body });
      }
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  // SRT / WebVTT
  const blocks = text.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx < 0) continue;
    const timing = lines[arrowIdx];
    const [left, right] = timing.split('-->');
    if (!left || !right) continue;
    const start = parseTimestamp(left.trim());
    const end = parseTimestamp(right.trim().split(/\s+/)[0]);
    if (start === null || end === null || end <= start) continue;
    const body = lines
      .slice(arrowIdx + 1)
      .map(stripTags)
      .filter(Boolean)
      .join('\n');
    if (body) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function activeCueText(cues: SubtitleCue[], currentTimeSec: number, offsetSec = 0): string {
  const t = currentTimeSec - offsetSec;
  if (!cues.length || t < 0) return '';
  const hits: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (c.start > t) break;
    if (c.end >= t) hits.push(c.text);
  }
  return hits.join('\n');
}
