// Scale pixel coordinates while leaving the skeleton's geometry untouched.
// Spine region attachments divide texture pixel dimensions by original sizes;
// scaling both preserves world-space size and normalized UVs, including rotation.
export function scaleAtlasPixels(atlas, scale) {
  if (!Number.isInteger(scale) || scale < 1) throw new Error('Invalid atlas scale');
  return atlas.replace(/^(\s*)(size|xy|orig|offset|bounds|offsets|split|pad):\s*(-?\d+(?:\s*,\s*-?\d+)*)\s*$/gm,
    (_line, indent, key, values) => `${indent}${key}: ${values.split(',').map(value => Number(value.trim()) * scale).join(', ')}`);
}
export function atlasPages(atlas) {
  return [...atlas.matchAll(/^([^\s\r\n:][^\r\n:]*\.(?:png|jpg|webp))\r?\n(?=\s*(?:size|format|filter|repeat|pma):)/gm)].map(match => match[1].trim());
}
