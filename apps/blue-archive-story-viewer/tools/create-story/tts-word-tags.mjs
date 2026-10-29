export const drama3WordTags = ["whisper", "emphasis", "soft", "fast", "slow", "stress", "forceful"];
const tags = /<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/gu;

export function stripDrama3WordTags(value) {
  return String(value ?? "").replace(tags, "");
}

export function validateWordDeliveryTags(value, allowWordTags) {
  const text = String(value ?? "");
  const stack = [];
  for (const match of text.matchAll(/<[^>]*>/gu)) {
    const token = match[0];
    const parsed = /^<(\/?)([a-z]+)>$/u.exec(token);
    if (!allowWordTags || !parsed || !drama3WordTags.includes(parsed[2])) {
      throw new Error(`Unsupported voice markup: ${token}`);
    }
    if (!parsed[1]) stack.push({ tag: parsed[2], start: match.index + token.length });
    else {
      const opening = stack.pop();
      if (!opening || opening.tag !== parsed[2]) throw new Error(`Unbalanced voice markup: ${token}`);
      if (!stripDrama3WordTags(text.slice(opening.start, match.index)).trim()) throw new Error(`Empty voice markup: ${token}`);
    }
  }
  if (stack.length) throw new Error(`Unclosed voice markup: ${stack.at(-1).tag}`);
}
