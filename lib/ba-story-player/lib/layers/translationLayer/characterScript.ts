import type { Character } from "../../types/common";

// Position and name are sufficient for an entrance; face and dialogue are optional.
// Keep capture groups shared with the dialogue detection in translate().
export const characterScriptPattern =
  /^(?!#)([1-5]);([^;\n]+)(?:;([^;\n]*)(?:;([^;\n]+))?)?/;

export const DEFAULT_CHARACTER_FACE = "01";

export function setCharacterAtPosition(characters: Character[], character: Character) {
  const index = characters.findIndex(item => item.position === character.position);
  if (index === -1) {
    characters.push(character);
    return;
  }
  // Effects can precede the entrance and temporarily inherit the previous actor.
  // The explicit entrance owns this position, including effects already collected.
  characters[index] = {
    ...character,
    effects: [...characters[index].effects, ...character.effects],
  };
}
