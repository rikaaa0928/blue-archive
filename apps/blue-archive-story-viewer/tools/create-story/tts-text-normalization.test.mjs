import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNoAmbiguousUnannotatedRuby,
  collectRubyMappings,
  replaceRubySurfaceTextWithReading,
  replaceRubySurfaceTextWithReadings,
  replaceRubyWithReading,
  scanRubyMappings,
} from "./tts-text-normalization.mjs";

test("replaces ruby surface text with its reading before TTS enrichment", () => {
  assert.equal(
    replaceRubyWithReading(
      "ついに見つけた！もう逃げられませんよ、[ruby=きょうやま]杏山[/ruby]カズサ！！！",
    ),
    "ついに見つけた！もう逃げられませんよ、きょうやまカズサ！！！",
  );
});

test("replaces every ruby annotation and preserves surrounding text", () => {
  assert.equal(
    replaceRubyWithReading(
      "[ruby=うざわ]宇沢[/ruby]レイサと[ruby=きょうやま]杏山[/ruby]カズサ",
    ),
    "うざわレイサときょうやまカズサ",
  );
});

test("preserves text without ruby annotations", () => {
  assert.equal(
    replaceRubyWithReading("今日はいい天気ですね。"),
    "今日はいい天気ですね。",
  );
});

test("201050 emphasis dots preserve the title and do not create a spoken reading", () => {
  const title = "連邦生徒会長";
  const marked = `[ruby=・   ・   ・   ・   ・   ・]${title}[/ruby]`;
  assert.deepEqual(collectRubyMappings([marked]), []);
  assert.equal(replaceRubyWithReading(`それで……何の用かしら、${marked}？`),
    `それで……何の用かしら、${title}？`);
  const mappings = collectRubyMappings([marked, `[ruby=天才]${title}[/ruby]`]);
  assert.equal(replaceRubySurfaceTextWithReadings(`${marked}と${title}`, mappings), `${title}と天才`);
});

test("preserves malformed ruby annotations instead of dropping text", () => {
  assert.equal(
    replaceRubyWithReading("[ruby=きょうやま]杏山カズサ"),
    "[ruby=きょうやま]杏山カズサ",
  );
});

test("uses source ruby mappings when the voice text contains bare kanji", () => {
  assert.equal(
    replaceRubySurfaceTextWithReading(
      "[excited]ついに見つけた！杏山カズサ！",
      "ついに見つけた！[ruby=きょうやま]杏山[/ruby]カズサ！",
    ),
    "[excited]ついに見つけた！きょうやまカズサ！",
  );
});

test("leaves an already normalized voice line unchanged", () => {
  assert.equal(
    replaceRubySurfaceTextWithReading(
      "きょうやまカズサです。",
      "[ruby=きょうやま]杏山[/ruby]カズサです。",
    ),
    "きょうやまカズサです。",
  );
});

test("applies ruby mappings collected from other lines in the same story", () => {
  const mappings = collectRubyMappings([
    "悪党、[ruby=きょうやま]杏山[/ruby]カズサに捕まっていた方ですね？",
    "どうも、杏山カズサさんに関して、少し誤解があるようで……",
  ]);
  assert.deepEqual(mappings, [
    { surfaceText: "杏山", reading: "きょうやま" },
  ]);
  assert.equal(
    replaceRubySurfaceTextWithReadings(
      "[hesitant]どうも、杏山カズサさんに関して、少し誤解があるようで……",
      mappings,
    ),
    "[hesitant]どうも、きょうやまカズサさんに関して、少し誤解があるようで……",
  );
});

test("allows conflicting readings when every occurrence is explicitly tagged", () => {
  assert.deepEqual(
    scanRubyMappings([
      "[ruby=こうざん]杏山[/ruby]",
      "[ruby=きょうやま]杏山[/ruby]",
    ]),
    {
      annotationCount: 2,
      mappings: [],
      conflicts: [
        {
          surfaceText: "杏山",
          readings: ["きょうやま", "こうざん"],
          unannotatedIndices: [],
        },
      ],
    },
  );
});

test("strict opt-in diagnostic reports bare occurrences with conflicting readings", () => {
  const scan = scanRubyMappings([
    "[ruby=りくわかく]六和閣[/ruby]",
    "[ruby=ここ]六和閣[/ruby]",
    "六和閣へようこそ",
  ]);
  assert.deepEqual(scan.conflicts, [
    {
      surfaceText: "六和閣",
      readings: ["ここ", "りくわかく"],
      unannotatedIndices: [2],
    },
  ]);
  assert.throws(
    () => assertNoAmbiguousUnannotatedRuby(scan, "event/10014/example.json"),
    /manual resolution required:[\s\S]*六和閣[\s\S]*content indices 2/,
  );
});

test('201010 keeps local 天才 and 超人 readings without changing bare 連邦生徒会長', () => {
  const source = [
    'おおかた、[ruby=超人]連邦生徒会長[/ruby]のようにならなければ。',
    '……連邦生徒会長ならこうしていたはずです。',
    '私は、連邦生徒会長から権限を委任された代行。',
    '私は凡人です。[ruby=天才]連邦生徒会長[/ruby]との溝を埋めるには。',
  ];
  const mappings = collectRubyMappings(source);
  assert.deepEqual(mappings, []);
  assert.deepEqual(source.map(text => replaceRubySurfaceTextWithReadings(text, mappings)), [
    'おおかた、超人のようにならなければ。',
    '……連邦生徒会長ならこうしていたはずです。',
    '私は、連邦生徒会長から権限を委任された代行。',
    '私は凡人です。天才との溝を埋めるには。',
  ]);
  assert.equal(replaceRubySurfaceTextWithReading(source.join(' '), source.join(' ')),
    'おおかた、超人のようにならなければ。 ……連邦生徒会長ならこうしていたはずです。 私は、連邦生徒会長から権限を委任された代行。 私は凡人です。天才との溝を埋めるには。');
});
