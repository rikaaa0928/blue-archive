const rubyAnnotation = /\[ruby=([^\]\r\n]+)\]([\s\S]*?)\[\/ruby\]/gi;
const isEmphasisRuby = reading => /^[・･●•﹅﹆\s]+$/u.test(reading);

export function replaceRubyWithReading(value) {
  return replaceRubySurfaceTextWithReadings(value, []);
}

export function scanRubyMappings(values) {
  const readingsBySurfaceText = new Map();
  let annotationCount = 0;
  for (const value of values) {
    for (const match of String(value ?? "").matchAll(rubyAnnotation)) {
      const reading = String(match[1]).trim();
      const surfaceText = String(match[2]);
      if (!reading || !surfaceText || isEmphasisRuby(reading)) continue;
      annotationCount++;
      const readings = readingsBySurfaceText.get(surfaceText) || new Set();
      readings.add(reading);
      readingsBySurfaceText.set(surfaceText, readings);
    }
  }
  const mappings = [];
  const conflicts = [];
  for (const [surfaceText, readings] of readingsBySurfaceText) {
    const readingValues = [...readings].sort();
    if (readingValues.length === 1) {
      mappings.push({ surfaceText, reading: readingValues[0] });
    } else {
      const unannotatedIndices = [];
      for (let index = 0; index < values.length; index++) {
        // Multiple annotations can be deliberate local wordplay. Keep them
        // local and leave bare occurrences unchanged rather than choosing one
        // of these readings for the entire story.
        const bareText = String(values[index] ?? "").replace(
          /\[ruby=[^\]\r\n]+\][\s\S]*?\[\/ruby\]/gi,
          "",
        );
        if (bareText.includes(surfaceText)) unannotatedIndices.push(index);
      }
      conflicts.push({
        surfaceText,
        readings: readingValues,
        unannotatedIndices,
      });
    }
  }
  mappings.sort((a, b) => b.surfaceText.length - a.surfaceText.length);
  conflicts.sort((a, b) => a.surfaceText.localeCompare(b.surfaceText));
  return { annotationCount, mappings, conflicts };
}

export function assertNoAmbiguousUnannotatedRuby(scan, context = "story") {
  const ambiguous = scan.conflicts.filter(
    conflict => conflict.unannotatedIndices.length > 0,
  );
  if (ambiguous.length === 0) return;
  const details = ambiguous.map(conflict =>
    `${JSON.stringify(conflict.surfaceText)} has readings ${conflict.readings.join(
      ", ",
    )} and bare occurrences at content indices ${conflict.unannotatedIndices.join(
      ", ",
    )}`,
  );
  throw new Error(
    `Ambiguous unannotated ruby in ${context}; manual resolution required:\n${details.join(
      "\n",
    )}`,
  );
}

export function collectRubyMappings(values) {
  const scan = scanRubyMappings(values);
  return scan.mappings;
}

export function replaceRubySurfaceTextWithReadings(voiceText, mappings) {
  const text = String(voiceText ?? "");
  const mapBareText = value => {
    for (const { reading, surfaceText } of mappings) {
      value = value.replaceAll(surfaceText, reading);
    }
    return value;
  };
  let normalized = "";
  let offset = 0;
  for (const match of text.matchAll(rubyAnnotation)) {
    normalized += mapBareText(text.slice(offset, match.index));
    const reading = match[1].trim();
    normalized += reading && !isEmphasisRuby(reading) ? reading : match[2];
    offset = match.index + match[0].length;
  }
  return normalized + mapBareText(text.slice(offset));
}

export function replaceRubySurfaceTextWithReading(voiceText, sourceText) {
  return replaceRubySurfaceTextWithReadings(
    voiceText,
    collectRubyMappings([sourceText]),
  );
}
