import { Container, Sprite, type DisplayObject } from "pixi.js";
import { gsap } from "gsap";

const sourceIds = new WeakMap<object, number>();
let nextSourceId = 0;

/** Unknown objects and potentially animated resources always require a new frame. */
export function staticSceneKey(root: Container, onDynamic: (reason: string) => void = () => {}): string | null {
  if (gsap.globalTimeline.getChildren(true, true, false).some(tween => tween.isActive())) { onDynamic("active tween"); return null; }
  const values: unknown[] = [];
  function visit(node: DisplayObject): boolean {
    if (!node.visible || !node.renderable || node.alpha === 0) return true;
    if (node.filters?.length || node.mask) { onDynamic("filter or mask"); return false; }
    // Constructor equality deliberately excludes Spine, AnimatedSprite, meshes,
    // particle containers, Graphics and custom subclasses.
    if (!(node instanceof Container) || (node.constructor !== Container && node.constructor !== Sprite)) { onDynamic(`unknown object: ${node.constructor.name}`); return false; }
    values.push(node.x, node.y, node.scale.x, node.scale.y, node.pivot.x, node.pivot.y,
      node.skew.x, node.skew.y, node.rotation, node.alpha, node.zIndex);
    if (node.constructor === Sprite) {
      const sprite = node as Sprite;
      const texture = sprite.texture;
      const source = (texture.baseTexture.resource as unknown as { source?: HTMLImageElement })?.source;
      const bitmap = typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap;
      if (!source || (!bitmap && (source.tagName !== "IMG" || !source.complete))) {
        onDynamic(`dynamic or unknown texture: ${source?.constructor?.name}`); return false;
      }
      if (!sourceIds.has(source)) sourceIds.set(source, ++nextSourceId);
      values.push(sourceIds.get(source), source.src, texture.frame.x, texture.frame.y, texture.frame.width,
        texture.frame.height, texture.orig, texture.trim, texture.rotate, sprite.tint,
        sprite.blendMode, sprite.anchor.x, sprite.anchor.y);
    }
    values.push(node.children.length);
    return node.children.every(visit);
  }
  return visit(root) ? JSON.stringify(values) : null;
}
