import assert from "node:assert/strict";
import test from "node:test";

import {
  findMainStoryEpisode,
  mainStorySeriesKey,
  parseMainStoryEpisodes,
} from "./main-story-modes.mjs";

const payload = [
  { Bytes: {
    ModeId: 11020, ModeType: "Main", VolumeId: 1, ChapterId: 1, EpisodeId: 2,
    Open: true, Hide: false, FrontScenarioGroupId: [11020], BackScenarioGroupId: [11025],
  } },
  { Bytes: {
    ModeId: 10000, ModeType: "Prologue", VolumeId: 1, ChapterId: 1, EpisodeId: 1,
    Open: true, Hide: false, FrontScenarioGroupId: [11000, 11001], BackScenarioGroupId: [],
  } },
  { Bytes: {
    ModeId: 11000, ModeType: "Main", VolumeId: 0, ChapterId: 1, EpisodeId: 1,
    Open: true, Hide: true, FrontScenarioGroupId: [11000], BackScenarioGroupId: [11001],
  } },
  { Bytes: {
    ModeId: 99999, ModeType: "Event", VolumeId: 0, ChapterId: 0, EpisodeId: 1,
    Open: true, Hide: false, FrontScenarioGroupId: [99999], BackScenarioGroupId: [],
  } },
];

test("maps main and prologue modes to canonical player stories", () => {
  const episodes = parseMainStoryEpisodes(payload);
  assert.deepEqual(episodes.map(item => item.storyId), ["11000", "11020"]);
  assert.deepEqual(episodes[0].groupIds, ["11000", "11001"]);
  assert.deepEqual(episodes[0].frontGroupIds, ["11000"]);
  assert.deepEqual(episodes[0].backGroupIds, ["11001"]);
  assert.deepEqual(episodes[1].groupIds, ["11020", "11025"]);
  assert.deepEqual(episodes[1].frontGroupIds, ["11020"]);
  assert.deepEqual(episodes[1].backGroupIds, ["11025"]);
  assert.equal(mainStorySeriesKey(episodes[0]), "prologue");
  assert.equal(mainStorySeriesKey(episodes[1]), "1:1");
});

test("rejects importing a battle-tail group as its own main story", () => {
  const episodes = parseMainStoryEpisodes(payload);
  assert.throws(() => findMainStoryEpisode(episodes, "11025"), /import 11020 instead/u);
  assert.equal(findMainStoryEpisode(episodes, "11020")?.storyId, "11020");
  assert.equal(findMainStoryEpisode(episodes, "77777"), null);
});

test('keeps Part 2 and special operations in distinct series with display volume metadata', () => {
  const row = (id, mode, subType, volume) => ({ ModeId: id, ModeType: mode, SubType: subType, VolumeId: volume, DisplayVolumeId: 0, ChapterId: 1, EpisodeId: 1, Open: true, FrontScenarioGroupId: [id] });
  const episodes = parseMainStoryEpisodes([
    row(4, 'SpecialOperation', 'Series2', 1), row(3, 'Main', 'Series2', 1),
    row(2, 'SpecialOperation', 'Series1', 1), row(1, 'Main', 'Series1', 1),
  ]);
  assert.deepEqual(episodes.map(e => e.storyId), ['1', '2', '3', '4']);
  assert.deepEqual(episodes.map(mainStorySeriesKey), ['1:1', '900:1', '201:1', '901:1']);
  assert.equal(episodes[2].displayVolumeId, '0');
});
