const wordTag = /<\/?(whisper|emphasis|soft|fast|slow|stress|forceful)>/gu;
const lineBreak = /\r\n?|\n|\u2028|\u2029/u;

// Split only authored voice-script lines. Keep cue-only rows with the next
// spoken row, and reopen word-level delivery tags across request boundaries.
export function splitGufoTtsLines(value) {
  const text = String(value ?? '');
  if (!lineBreak.test(text)) return [text];
  const active = [];
  let emotion = '';
  const segments = [];
  for (const raw of text.split(/\r\n?|\n|\u2028|\u2029/u)) {
    const line = raw.trim();
    if (!line) continue;
    const cue = /^(?:\[[^\[\]]+\]\s*)+/u.exec(line)?.[0] ?? '';
    if (cue) emotion = cue.trim();
    const opening = active.map(tag => `<${tag}>`).join('');
    for (const match of line.matchAll(wordTag)) {
      if (match[0].startsWith('</')) {
        if (active.at(-1) === match[1]) active.pop();
      } else active.push(match[1]);
    }
    const spoken = line.replace(wordTag, '').replace(/\[[^\[\]]+\]/gu, '').trim();
    if (!spoken) continue;
    segments.push(`${cue ? '' : emotion}${opening}${line}${[...active].reverse().map(tag => `</${tag}>`).join('')}`);
  }
  return segments;
}
