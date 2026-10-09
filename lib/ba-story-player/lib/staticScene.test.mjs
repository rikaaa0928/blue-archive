import test from 'node:test';
import assert from 'node:assert/strict';
import {Container,Sprite} from 'pixi.js';
import {gsap} from 'gsap';
import {staticSceneKey} from './staticScene.ts';

test('plain static containers have repeatable keys and layout changes invalidate them',()=>{
  const root=new Container(),child=new Container();root.addChild(child);
  const before=staticSceneKey(root);assert.equal(typeof before,'string');assert.equal(staticSceneKey(root),before);
  child.x=10;assert.notEqual(staticSceneKey(root),before);
});

test('unknown subclasses, non-image textures and effects are always dynamic',()=>{
  class PotentiallyAnimated extends Container {}
  const root=new Container();const dynamic=new PotentiallyAnimated();root.addChild(dynamic);
  assert.equal(staticSceneKey(root),null);
  dynamic.visible=false;assert.equal(typeof staticSceneKey(root),'string');
  root.addChild(new Sprite());assert.equal(staticSceneKey(root),null);
});

test('a tween of a static object is treated as dynamic until it finishes',()=>{
  const root=new Container();const tween=gsap.to(root,{x:100,duration:1});
  try {tween.totalTime(.5);assert.equal(staticSceneKey(root),null);}
  finally {tween.kill();}
  assert.equal(typeof staticSceneKey(root),'string');
});
