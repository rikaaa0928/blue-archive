import { OtherSoundsUrls, ResourcesTypes } from "@/types/resources";
import { BGEffectExcelTableItem } from "./types/excels";
import { Spine } from "@esotericsoftware/spine-pixi-v7";
// import structuredClone from "@ungap/structured-clone";

// if (!("structuredClone" in globalThis)) {
//   /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
//   globalThis.structuredClone = structuredClone as any;
// }

let dataUrl = "";
let localResourceUrl = "";
let otherSoundMap: OtherSoundsUrls;
export const r2AssetFallbackBaseUrl =
  "https://r2.rikaaa0928.moe/ba-story-viewer/assets";
/**
 * ogg类型的音频是否用其他音频类型代替
 */
let oggAudioType = "ogg";
let superSampling = "";

/**
 * 字面意思, 深拷贝json
 */
export function deepCopyObject<T>(object: T): T {
  if (typeof object !== "object") {
    return object;
  }
  // DataCloneError: Failed to execute 'structuredClone' on 'Window': [object Array] could not be cloned.
  // return structuredClone(object); 
  return JSON.parse(JSON.stringify(object));
}

/**
 * 获取其他特效音资源, 用于本体资源加载
 * @returns
 */
export function getOtherSoundUrls(): string[] {
  return Object.values(otherSoundMap);
}

/**
 * 获取 spine v4.2 资源地址
 * @param url
 * @returns
 */
function getSpine42Url(url: string) {
  return url.replaceAll("ba-all-data", "ba-all-data-spine42");
}

/**
 * 重写路径，把所有大写转小写
 * @param path
 * @returns
 */
function rewritePath(path: string) {
  const rewritten = path.toLocaleLowerCase();
  if (rewritten !== path) {
    console.log("redirected:\n" + path + " -> " + rewritten);
  }
  return rewritten;
}

export function isCustomResourceUrl(arg: string): boolean {
  const value = String(arg ?? "").trim();
  return (
    /^(?:https?:)?\/\//i.test(value) ||
    value.startsWith("/") ||
    value.startsWith("data:") ||
    value.startsWith("blob:")
  );
}

/**
 * 根据资源类型和参数获取资源地址, 可根据服务器实际情况修改
 * @param type
 * @param arg
 * @returns
 */
export function getResourcesUrl(type: ResourcesTypes, arg: string): string {
  const trimmed = String(arg ?? "").trim();
  switch (type) {
    case "emotionImg":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/emotions/${arg}`;
    case "emotionSound":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/Audio/Sound/${arg}.wav`;
    case "fx":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/effectTexture/${arg}`;
    case "l2dVoice":
      //arg "sound/CH0184_MemorialLobby_1_1"
       
      const voiceDirectory = arg.replace(
        /(?:.*\/)?([A-Z0-9]*)_MemorialLobby.*/i,
        "JP_$1"
      );
       
      const voiceFilename = arg.split("/").pop();
      return `${dataUrl}/Audio/VoiceJp/Character_voice/${voiceDirectory}/${voiceFilename}.${oggAudioType}`;
    case "l2dSpine":
      return getSpine42Url(`${dataUrl}/spine/${arg}/${arg}.skel`);
    case "otherL2dSpine":
      return getSpine42Url(`${dataUrl}/spine/${arg}.skel`);
    case "excel":
      // return `${dataUrl}/data/${arg}`; // FIXME: 临时禁用缓存
      return `${dataUrl}/data/${arg}?t=${Math.floor(Date.now() / 3600000)}`;
    case "bgm":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/${arg}.${oggAudioType}`;
    case "sound":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/Audio/Sound/${arg}.wav`;
    case "voiceJp":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/Audio/VoiceJp/${arg}.${oggAudioType}`;
    case "characterSpine":
      //arg UIs/03_Scenario/02_Character/CharacterSpine_hasumi
       
      const temp = String(arg).split("/");
       
      let id = temp.pop();
      id = id?.replace("CharacterSpine_", "");
      if (id?.endsWith("ND")) {
        id = id.slice(0, id.length - 2);
      }
       
      const filename = `${id}_spr`; //hasumi_spr
       
      const skelPath = superSampling
        ? `${dataUrl}/spine/${filename}/${filename}${superSampling}/${filename}.skel`
        : `${dataUrl}/spine/${filename}/${filename}.skel`;
      // ch*/np* and generic Sukeban sprites exist on
      // ba-all-data-spine42 (Spine 4.2). The swimsuit Sukeban NPCs use
      // schoolGirl* prefab names but live in the same Spine 4.2 repository.
      // Most named character sprites live on ba-all-data; spine42 has stale
      // 3.8 copies for those named characters.
      // FIXME: CI intervention needed
      if (/^(?:(?:ch|np)\d+|sukeban_|schoolgirl\d+_sukebanswim_)/i.test(id ?? "")) {
        return getSpine42Url(rewritePath(skelPath));
      }
      return rewritePath(skelPath);
    case "bg":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      // UIs/03_Scenario/01_Background/BG_WinterRoad.jpg
      if (superSampling && /01_Background/.test(arg)) {
        const pathArr = arg.split("/");
        const lastFileName = pathArr.pop();
        const dir = pathArr.join("/");
        return `${dataUrl}/${dir}/01_Background${superSampling}/${lastFileName}.png`;
      }
      return `${dataUrl}/${arg}.jpg`;
    case "otherSound":
      return Reflect.get(otherSoundMap, arg) || "";
    case "bgEffectImgs":
      return `${dataUrl}/effectTexture/${arg}`;
    case "bgEffectSounds":
      return `${dataUrl}/Audio/Sound/UI_FX_${arg}.wav`;
    case "avatar":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      //arg: UIs/01_Common/01_Character/Student_Portrait_Hasumi
      return `${dataUrl}/${arg}.png`;
    case "popupImage":
      if (isCustomResourceUrl(trimmed)) return trimmed;
      return `${dataUrl}/UIs/03_Scenario/04_ScenarioImage/${arg}.png`;
    default:
      return "";
  }
}

/**
 * Some popup files use an uppercase `Popup` prefix even though story data uses
 * lowercase `popup`. Keep the story spelling as the primary URL and expose one
 * case-only fallback for the resource preloader.
 */
export function getPopupImageFallbackUrl(url: string): string | undefined {
  const match = url.match(/^(.*\/)(popup)([^/?]*\.png(?:[?#].*)?)$/);
  if (!match) {
    return undefined;
  }
  return `${match[1]}Popup${match[3]}`;
}

/**
 * Character Spine files are split between the legacy and Spine 4.2 stores.
 * Keep the routed URL as the primary candidate and try the other store only
 * when loading or parsing it fails.
 */
export function getCharacterSpineFallbackUrl(url: string): string | undefined {
  const spine42Marker = "/ba-all-data-spine42/";
  const legacyMarker = "/ba-all-data/";
  if (url.includes(spine42Marker)) {
    return rewritePath(url.replace(spine42Marker, legacyMarker));
  }
  if (url.includes(legacyMarker)) {
    return url.replace(legacyMarker, spine42Marker);
  }
  return undefined;
}

/**
 * Map a primary CDN asset URL (`ba-all-data` or `ba-all-data-spine42`) to its
 * corresponding object URL in the R2 fallback asset pool.
 */
export function getR2AssetFallbackUrl(url: string): string | undefined {
  if (
    !url ||
    url.startsWith(r2AssetFallbackBaseUrl) ||
    url.startsWith("/") ||
    url.startsWith("data:") ||
    url.startsWith("blob:") ||
    url.includes("/custom-assets/") ||
    /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url)
  ) {
    return undefined;
  }
  const spine42Marker = "/ba-all-data-spine42/";
  const legacyMarker = "/ba-all-data/";
  const spine42Idx = url.indexOf(spine42Marker);
  if (spine42Idx !== -1) {
    const rel = url.slice(spine42Idx + spine42Marker.length);
    return `${r2AssetFallbackBaseUrl}/spine42/${rel}`;
  }
  const legacyIdx = url.indexOf(legacyMarker);
  if (legacyIdx !== -1) {
    const rel = url.slice(legacyIdx + legacyMarker.length);
    return `${r2AssetFallbackBaseUrl}/${rel}`;
  }
  if (dataUrl && url.startsWith(`${dataUrl}/`)) {
    const rel = url.slice(dataUrl.length + 1);
    return `${r2AssetFallbackBaseUrl}/${rel}`;
  }
  return undefined;
}

export function getPopupImageFallbackUrls(url: string): string[] {
  if (
    url &&
    !url.includes("/ba-all-data/") &&
    !url.startsWith(r2AssetFallbackBaseUrl) &&
    isCustomResourceUrl(url)
  ) {
    return [];
  }
  const candidates: string[] = [];
  const add = (candidate?: string) => {
    if (candidate && candidate !== url && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };
  const upperPrimary = getPopupImageFallbackUrl(url);
  add(upperPrimary);
  const r2Primary = getR2AssetFallbackUrl(url);
  add(r2Primary);
  if (r2Primary) {
    add(getPopupImageFallbackUrl(r2Primary));
  }
  return candidates;
}

function uppercaseSpineIdInUrl(url: string): string | undefined {
  const replaced = url.replace(
    /\/spine\/((?:ch|np)\d+_spr)\/\1\.(skel|atlas|png)/iu,
    (_match, id: string, ext: string) => {
      const upper = id.replace(/^(ch|np)/iu, prefix => prefix.toUpperCase());
      return `/spine/${upper}/${upper}.${ext}`;
    }
  );
  return replaced !== url ? replaced : undefined;
}

export function getCharacterSpineFallbackUrls(url: string): string[] {
  const candidates: string[] = [];
  const add = (candidate?: string) => {
    if (candidate && candidate !== url && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };
  const upperUrl = uppercaseSpineIdInUrl(url);
  add(upperUrl);
  if (upperUrl) {
    add(getR2AssetFallbackUrl(upperUrl));
  }
  add(getR2AssetFallbackUrl(url));
  const alternateStoreUrl = getCharacterSpineFallbackUrl(url);
  add(alternateStoreUrl);
  if (alternateStoreUrl) {
    add(getR2AssetFallbackUrl(alternateStoreUrl));
  }
  return candidates;
}

/**
 * 设置数据站点
 * @param url
 */
export function setDataUrl(url: string): void {
  dataUrl = url;
  otherSoundMap = {
    select: `${dataUrl}/Audio/Sound/UI_Button_Touch.wav`,
    bg_underfire: `${dataUrl}/Audio/Sound/UI_FX_BG_UnderFire.wav`,
    back: `${dataUrl}/Audio/Sound/UI_Button_Back.wav`,
  };
}

/**
 * Set the application-owned static resource root. These resources are shipped
 * with the Viewer instead of fetched from the external game-resource CDN.
 */
export function setLocalResourceUrl(url = ""): void {
  localResourceUrl = url.replace(/\/$/, "");
}

export function getLocalResourceUrl(path: string): string {
  if (!localResourceUrl) {
    return "";
  }
  return `${localResourceUrl}/${path.replace(/^\//, "")}`;
}

/**
 * 设置ogg类型音频的替代音频类型
 */
export function setOggAudioType(audioType: "mp3") {
  oggAudioType = audioType;
}

export function setSuperSampling(type: "2" | "4" | "" | boolean) {
  if (type === true) {
    superSampling = "-2x";
  } else {
    superSampling = `-${type}x`;
  }
}

/*
 * wait in promise
 */
export function wait(milliseconds: number) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

export function getEffectArray(effect: BGEffectExcelTableItem): string[] {
  const effectArray: string[] = [];
  for (const key of Object.keys(effect) as Array<
    keyof BGEffectExcelTableItem
  >) {
    const value = effect[key];
    if (key.startsWith("Effect") && typeof value === "string") {
      effectArray.push(effect[key] as string);
    }
  }

  return effectArray;
}

export function hasAnimation(instance: Spine, animationName: string) {
  return instance.skeleton.data.animations.some(
    animation => animation.name === animationName
  );
}
