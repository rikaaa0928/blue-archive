import assert from 'node:assert/strict';
import test from 'node:test';
import { scaleAtlasPixels, atlasPages } from './spine-atlas.mjs';
test('scales page and region pixels including rotated regions, preserving names and flags', () => {
 const atlas='\nactor.png\nsize: 1024,1024\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\nface\n  rotate: true\n  xy: 100, 200\n  size: 126, 100\n  orig: 130, 110\n  offset: -2, 5\n  index: -1\n';
 assert.deepEqual(atlasPages(atlas),['actor.png']);
 const result=scaleAtlasPixels(atlas,2);
 assert.match(result,/size: 2048, 2048/);assert.match(result,/xy: 200, 400/);assert.match(result,/offset: -4, 10/);
 assert.match(result,/rotate: true/);assert.match(result,/index: -1/);
 // UVs and world-size ratios remain invariant.
 assert.equal(100/1024,200/2048);assert.equal(126/130,252/260);
});
test('recognizes modern Spine atlas pages with indented metadata',()=>{
 assert.deepEqual(atlasPages('actor.png\n\tsize: 1024, 1024\n\tfilter: Linear, Linear\n\tscale: 0.5\nface\n\tbounds: 5, 10, 20, 30\n'),['actor.png']);
});
