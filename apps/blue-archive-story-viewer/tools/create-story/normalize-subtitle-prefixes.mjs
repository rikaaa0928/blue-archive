// Scene instructions belong to ScriptKr. Some localized sources repeat the
// character header in display text; remove only this known line-start shape.
export function normalizeSubtitleText(value) {
  return String(value ?? "").replace(
    /(^|\n)([\t ]*)[1-5];[^;\r\n]+;\d{2};/gu,
    "$1$2",
  );
}

export function normalizeStorySubtitlePrefixes(
  content,
  { fields = ["TextTw", "TextCn"] } = {},
) {
  const changes = [];
  content.forEach((unit, index) => {
    for (const field of fields) {
      if (typeof unit?.[field] !== "string") continue;
      const before = unit[field];
      const after = normalizeSubtitleText(before);
      if (before === after) continue;
      unit[field] = after;
      changes.push({ index, field, before, after });
    }
  });
  return { changedRows: new Set(changes.map(change => change.index)).size, changes };
}
