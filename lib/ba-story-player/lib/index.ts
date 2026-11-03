import * as utils from "@/utils";
import eventBus from "@/eventBus";
import { initPrivateState, usePlayerStore } from "@/stores";
import { wait, getOtherSoundUrls } from "@/utils";
import { EventData, Spine } from "@esotericsoftware/spine-pixi-v7";
import {
  Application,
  Assets,
  BaseTexture,
  utils as pixiUtils,
  extensions,
} from "pixi.js";
import { Howler } from "howler";
import { version } from "../package.json";
import { L2DInit } from "./layers/l2dLayer/L2D";
import { bgInit } from "@/layers/bgLayer";
import { characterInit } from "@/layers/characterLayer";
import { effectInit } from "@/layers/effectLayer";
import { preloadAudioUrls, soundInit } from "@/layers/soundLayer";
import { translate } from "@/layers/translationLayer";
import { buildStoryIndexStackRecord } from "@/layers/translationLayer/utils";
import { disposeUiState, useUiState } from "@/stores/state";
import { Character, PlayerConfigs, StoryUnit } from "@/types/common";
import { watch } from "vue";
import { excelApi } from "@/api";
import { retry } from "radash";
// 注册全局 PIXI
import * as PIXI from "pixi.js";
// 注册全局 gsap pixi 插件
import gsap from "gsap";
import { PixiPlugin } from "gsap/PixiPlugin";
// Howler 中间件
import { HowlerLoader } from "@/middlewares/howlerPixiLoader";
import { findSelectionTargetIndex } from "@/selectionTarget";

extensions.add(HowlerLoader);

// 注册 gsap-pixi 插件
PixiPlugin.registerPIXI(PIXI);
gsap.registerPlugin(PixiPlugin);

Howler.autoSuspend = false;
globalThis.Howler = Howler;

let playerStore = usePlayerStore();
let privateState = initPrivateState();

/**
 * 多余的不能识别出l2d音频的事件名
 */
const unexistL2dSoundEvent = ["sound/Nonomi_MemorialLobby_3_3"];

export async function checkloadAssetAlias(
  alias: string,
  url: string,
  reportFailure = true
) {
  if (!resourcesLoader.loadedList.includes(alias)) {
    resourcesLoader.loadedList.push(alias);
    // Generic backgrounds, emotions and effects must participate in the same
    // readiness barrier as Spine and audio, including request-time upscaling.
    const task = loadAssetAlias(alias, url, reportFailure);
    resourcesLoader.loadTaskList.push(task);
    return await task;
  }
  return Promise.resolve();
}

/**
 * 继续播放
 */
export function continuePlay() {
  eventBus.emit("continue");
}

/**
 * 回收播放器资源, 让播放器回到初始状态
 */
export function dispose() {
  eventBus.emit("removeEffect");
  eventBus.emit("dispose");
  initPrivateState().app?.destroy();
  initPrivateState().app = null;
  eventBus.all.clear();
  usePlayerStore().logText.value = [];
  pixiUtils.clearTextureCache();
  storyHandler.isEnd = true;
  usePlayerStore().dispose();
  disposeUiState();
}

/**
 * 事件发送控制对象
 */
export const eventEmitter = {
  /** 当前是否处于l2d播放中, 并不特指l2d某个动画 */
  l2dPlaying: false,
  characterDone: true,
  effectDone: true,
  titleDone: true,
  textDone: true,
  stDone: true,
  // 当前的历史消息 log 是否显示
  isStoryLogShow: false,
  toBeContinueDone: true,
  nextEpisodeDone: true,
  /** 当前l2d动画是否播放完成 */
  l2dAnimationDone: true,
  VoiceJpDone: true,

  get unitDone(): boolean {
    let result = true;
    for (const key of Object.keys(eventEmitter) as Array<
      keyof typeof eventEmitter
    >) {
      if (key.endsWith("Done") && key !== "unitDone") {
        result = result && (eventEmitter[key] as boolean);
      }
    }
    return result;
  },

  /**
   * 注册事件
   */
  init(deferPlayback = false) {
    //初始化值
    for (const key of Object.keys(eventEmitter) as Array<
      keyof typeof eventEmitter
    >) {
      if (key.endsWith("Done") && key !== "unitDone") {
        Reflect.set(eventEmitter, key, true);
      }
    }
    this.l2dPlaying = false;
    eventBus.on("next", () => {
      storyHandler.next();
      if (!this.unitDone) {
        this.textDone = true;
        this.VoiceJpDone = true;
      }
    });
    eventBus.on("select", e => {
      // 选择完直接下一步, 避免卡在 l2dplaying 前
      if (storyHandler.isSkip) {
        storyHandler.select(e);
        this.emitEvents();
        return;
      }
      if (this.unitDone) {
        storyHandler.select(e);
        storyHandler.storyPlay();
      }
    });
    eventBus.on("isStoryLogShow", e => (eventEmitter.isStoryLogShow = e));
    eventBus.on("effectDone", () => (eventEmitter.effectDone = true));
    eventBus.on("characterDone", () => (eventEmitter.characterDone = true));
    eventBus.on("titleDone", () => (this.titleDone = true));
    eventBus.on("stDone", () => (this.stDone = true));
    eventBus.on("l2dAnimationDone", e => {
      if (e.done) {
        eventEmitter.l2dAnimationDone = e.done;
      }
    });
    eventBus.on("textDone", async () => {
      //等待一段时间在textDone, 提升auto的体验
      if (storyHandler.auto) {
        await wait(2000);
      }
      this.textDone = true;
    });
    const { autoMode } = useUiState();
    watch(
      () => autoMode.value,
      cur => {
        if (cur) {
          // 等待一会再开始 auto，避免跳句带来的体验下降
          setTimeout(() => {
            storyHandler.startAuto();
          }, 1500);
        } else {
          storyHandler.stopAuto();
        }
      },
      { immediate: true }
    );
    eventBus.on("skip", () => storyHandler.end());
    eventBus.on("playVoiceJPDone", async () => {
      if (storyHandler.auto) {
        await wait(1200);
      }
      this.VoiceJpDone = true;
    });
    eventBus.on("playVoiceJPError", ({ url, error }) => {
      this.VoiceJpDone = true;
      storyHandler.stopAuto();
      const detail = error instanceof Error
        ? error.message
        : String(error || "Unknown audio error");
      storyHandler.errorCallback(
        new Error(`Voice playback failed (${url}): ${detail}`)
      );
    });
    eventBus.on("nextEpisodeDone", () => (this.nextEpisodeDone = true));
    eventBus.on("toBeContinueDone", () => (this.toBeContinueDone = true));

    storyHandler.currentStoryIndex = 0;
    if (import.meta.env.DEV) {
      storyHandler.currentStoryIndex = Number(
        localStorage.getItem("storyIndex") || 0
      );
    }
    storyHandler.unitPlaying = false;
    storyHandler.isEnd = false;
    if (!deferPlayback) {
      storyHandler.storyPlay().then();
    }
  },

  /**
   * 根据当前剧情发送事件
   */
  async emitEvents() {
    // TODO: 上线注释, 也可以不注释
    console.log(
      "剧情进度: " + storyHandler.currentStoryIndex,
      storyHandler.currentStoryUnit
    );
    await this.transitionIn();
    this.hide();
    await this.showBg();
    this.showPopup();
    this.playEffect();
    this.playL2d();
    this.clearSt();
    await this.transitionOut();
    this.playAudio();
    this.showCharacter();
    this.show();

    this.actionByUnitType();

    await waitForStoryUnitPlayComplete(storyHandler.currentStoryIndex);
  },

  actionByUnitType(currentStoryUnit?: StoryUnit) {
    currentStoryUnit = currentStoryUnit ?? storyHandler.currentStoryUnit;
    switch (currentStoryUnit.type) {
      case "title":
        this.titleDone = false;
        if (currentStoryUnit.textAbout.titleInfo) {
          eventBus.emit("showTitle", currentStoryUnit.textAbout.titleInfo);
        } else {
          throw new Error("没有标题信息提供");
        }
        break;
      case "place":
        if (currentStoryUnit.textAbout.titleInfo) {
          eventBus.emit(
            "showPlace",
            currentStoryUnit.textAbout.titleInfo.subtitle || ""
          );
          // 如有有译者信息 顺便发送
          if (currentStoryUnit.textAbout.titleInfo.translator) {
            eventBus.emit(
              "showPlaceTranslator",
              currentStoryUnit.textAbout.titleInfo.translator
            );
          }
        }
        break;
      case "text":
        this.textDone = false;
        eventBus.emit("showText", {
          ...currentStoryUnit.textAbout.showText,
          index: storyHandler.currentStoryIndex,
        });
        eventBus.emit("showmenu");
        if (usePlayerStore().translator) {
          eventBus.emit("showPlaceTranslator", usePlayerStore().translator);
          usePlayerStore().setTranslator("");
        }
        break;
      case "option":
        if (currentStoryUnit.textAbout.options) {
          eventBus.emit(
            "option",
            currentStoryUnit.textAbout.options.map(i => {
              return { ...i, index: storyHandler.currentStoryIndex };
            })
          );
        }
        break;
      case "st":
        this.stDone = false;
        if (currentStoryUnit.textAbout.st) {
          if (currentStoryUnit.textAbout.st.stArgs) {
            const middle = !!currentStoryUnit.textAbout.st.middle;
            eventBus.emit("st", {
              text: currentStoryUnit.textAbout.showText.text,
              stArgs: currentStoryUnit.textAbout.st.stArgs,
              middle,
            });
          }
        }
        break;
      case "effectOnly":
        break;
      case "continue":
        this.toBeContinueDone = false;
        eventBus.emit("toBeContinue");
        break;
      case "nextEpisode":
        this.nextEpisodeDone = false;
        if (currentStoryUnit.textAbout.titleInfo) {
          eventBus.emit("nextEpisode", currentStoryUnit.textAbout.titleInfo);
        } else {
          throw new Error("没有标题信息提供");
        }
        break;
      default:
        console.log(`本体中尚未处理${currentStoryUnit.type}类型故事节点`);
    }
  },

  clearSt() {
    if (storyHandler.currentStoryUnit.textAbout.st) {
      if (storyHandler.currentStoryUnit.textAbout.st.clearSt) {
        eventBus.emit("clearSt");
      }
    }
  },

  /**
   * 显示背景
   */
  async showBg(currentStoryUnit?: StoryUnit) {
    currentStoryUnit = currentStoryUnit || storyHandler.currentStoryUnit;
    if (currentStoryUnit.bg) {
      const bgOverLap = currentStoryUnit.bg.overlap;
      eventBus.emit("showBg", {
        url: currentStoryUnit.bg?.url,
        overlap: bgOverLap,
      });
      if (this.l2dPlaying) {
        eventBus.emit("endL2D");
        this.l2dPlaying = false;
      }
      if (bgOverLap) {
        await new Promise<void>(resolve => {
          const fn = () => {
            eventBus.off("bgOverLapDone", fn);
            resolve();
          };
          eventBus.on("bgOverLapDone", fn);
        });
      }
    }
  },

  /**
   * 显示角色
   */
  showCharacter(currentStoryUnit?: StoryUnit) {
    currentStoryUnit = currentStoryUnit || storyHandler.currentStoryUnit;
    if (currentStoryUnit.characters.length !== 0) {
      this.characterDone = false;
      eventBus.emit("showCharacter", {
        characters: storyHandler.currentStoryUnit.characters,
      });
    } else {
      setTimeout(() => {
        eventBus.emit("characterDone");
      });
    }
  },

  /**
   * 播放声音
   */
  playAudio(currentStoryUnit?: StoryUnit) {
    currentStoryUnit = currentStoryUnit || storyHandler.currentStoryUnit;
    if (
      currentStoryUnit.audio &&
      !Object.values(currentStoryUnit.audio).every(el =>
        [undefined, null].includes(el)
      )
    ) {
      eventBus.emit("playAudio", currentStoryUnit.audio);
      if (currentStoryUnit.audio.voiceJPUrl) {
        this.VoiceJpDone = false;
      }
    }
  },

  playL2d() {
    if (storyHandler.currentStoryUnit.l2d) {
      if (storyHandler.currentStoryUnit.l2d.animationName === "Idle_01") {
        eventBus.emit("playL2D");
        this.l2dPlaying = true;
      } else {
        eventBus.emit(
          "changeAnimation",
          storyHandler.currentStoryUnit.l2d.animationName
        );
      }
    }
  },

  /**
   * 控制隐藏事件的发送
   */
  hide() {
    if (storyHandler.currentStoryUnit.hide) {
      //当下一节点仍是text时只隐藏character
      if (storyHandler.currentStoryUnit.hide === "all") {
        // if (storyHandler.nextStoryUnit.type === 'text' && !storyHandler.currentStoryUnit.transition) {
        //   eventBus.emit('hideCharacter')
        // }
        // else {
        //   eventBus.emit('hide')
        // }
        eventBus.emit("hideCharacter");
      } else {
        eventBus.emit("hidemenu");
      }
    }
    //在有变换时隐藏所有对象
    if (
      storyHandler.currentStoryUnit.bg?.overlap ||
      storyHandler.currentStoryUnit.transition ||
      storyHandler.currentStoryUnit.type === "continue"
    ) {
      eventBus.emit("hide");
    }
  },

  show() {
    if (storyHandler.currentStoryUnit.show) {
      if (storyHandler.currentStoryUnit.show === "menu") {
        eventBus.emit("showmenu");
      }
    }
  },

  /**
   * 播放特效
   */
  playEffect() {
    if (
      storyHandler.currentStoryUnit.effect.BGEffect ||
      storyHandler.currentStoryUnit.effect.otherEffect.length !== 0
    ) {
      this.effectDone = false;
      eventBus.emit("playEffect", storyHandler.currentStoryUnit.effect);
    } else {
      eventBus.emit("removeEffect");
    }
  },

  async transitionIn() {
    if (storyHandler.currentStoryUnit.transition) {
      await new Promise<void>(resolve => {
        function complete() {
          eventBus.off("transitionInDone", complete);
          resolve();
        }
        eventBus.on("transitionInDone", complete);
        eventBus.emit(
          "transitionIn",
          storyHandler.currentStoryUnit.transition!
        );
      });
    }
  },

  async transitionOut() {
    if (storyHandler.currentStoryUnit.transition) {
      if (storyHandler.currentStoryUnit.transition) {
        await new Promise<void>(resolve => {
          const resolveFun = () => {
            eventBus.off("transitionOutDone", resolveFun);
            resolve();
          };
          eventBus.on("transitionOutDone", resolveFun);
          eventBus.emit(
            "transitionOut",
            storyHandler.currentStoryUnit.transition!
          );
        });
      }
    }
  },

  showPopup() {
    if (storyHandler.currentStoryUnit.PopupFileName) {
      eventBus.emit("popupImage", storyHandler.currentStoryUnit.PopupFileName);
    } else if (storyHandler.currentStoryUnit.video) {
      eventBus.emit(
        "popupVideo",
        storyHandler.currentStoryUnit.video.videoPath
      );
      eventBus.emit("playAudio", {
        soundUrl: storyHandler.currentStoryUnit.video.soundPath,
      });
    } else {
      eventBus.emit("hidePopup");
    }
  },
};

/**
 * 调用各层的初始化函数
 */
export async function init(
  elementID: string,
  props: PlayerConfigs,
  endCallback: () => void,
  errorCallback: (error?: unknown) => void,
  deferPlayback = false,
  deferredPlaybackReady?: () => void
) {
  //缓解图片缩放失真
  BaseTexture.defaultOptions.mipmap = 2;
  console.log(
    `%c ba-bug-player %c ${version} %c`,
    "background:#35495e ; padding: 1px; border-radius: 3px 0 0 3px;  color: #fff",
    "background:#41b883 ; padding: 1px; border-radius: 0 3px 3px 0;  color: #fff",
    "background:transparent"
  );

  if (
    !props.story ||
    !props.story.content ||
    props.story.content.length === 0
  ) {
    eventBus.emit("startLoading", {
      url: `${props.dataUrl}/loading/404.webp`,
      restrict: true,
    });
    eventBus.emit("oneResourceLoaded", {
      type: "fail",
      resourceName: `剧情对象中的 "content" 不能为 ${props.story.content}`,
    });
    errorCallback(new Error(
      `Story content is empty or invalid: ${String(props.story?.content)}`
    ));
    return;
  }

  const { useMp3, useSuperSampling } = props;
  useMp3 && utils.setOggAudioType("mp3");
  useSuperSampling && utils.setSuperSampling(useSuperSampling);
  storyHandler.endCallback = endCallback;
  storyHandler.errorCallback = errorCallback;
  /* 用于 dispose 后的重新加载 */
  playerStore = usePlayerStore();
  privateState = initPrivateState();
  /*  */
  utils.setDataUrl(props.dataUrl);
  utils.setLocalResourceUrl(props.localResourceUrl);
  privateState.dataUrl = props.dataUrl;
  privateState.language = props.language;
  privateState.userName = props.userName || "エロマンガ";
  privateState.storySummary = props.storySummary;
  //加入判断防止vite热更新重新创建app导致加载资源错误
  if (!privateState.app) {
    privateState.app = new Application({
      height: props.height,
      width: props.width,
      resolution: props.renderResolution ?? 1,
      autoDensity: Boolean(props.renderResolution),
      preserveDrawingBuffer: Boolean(props.preserveDrawingBuffer),
    });
  }
  // TODO debug用 线上环境删掉 而且会导致HMR出问题 慎用
  // https://chrome.google.com/webstore/detail/pixijs-devtools/aamddddknhcagpehecnhphigffljadon/related?hl=en
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  globalThis.__PIXI_APP__ = privateState.app;
  const app = playerStore.app;
  document
    .querySelector(`#${elementID}`)
    ?.appendChild(app.view as HTMLCanvasElement);
  // 记录加载开始时间，用于优化加载过快黑屏一闪而过的体验
  const startLoadTime = Date.now();
  eventBus.emit("startLoading", { url: props.dataUrl });
  //加载初始化资源以便翻译层进行翻译
  await resourcesLoader.init();
  privateState.allStoryUnit = translate(props.story);
  privateState.stackStoryUnit = buildStoryIndexStackRecord(
    privateState.allStoryUnit
  );
  bgInit();
  characterInit();
  soundInit();
  effectInit();
  L2DInit();
  //加载剩余资源
  resourcesLoader.addLoadResources();
  resourcesLoader.load(async () => {
    // 加载时间少于1秒, 延迟一下再开始
    const loadedTime = Date.now() - startLoadTime;
    new Promise<void>(resolve => {
      if (loadedTime < 1000) {
        setTimeout(() => {
          resolve();
        }, 1000 - loadedTime);
      } else {
        resolve();
      }
    }).then(() => {
      if (deferPlayback) {
        // Recording pages keep the loading layer visible while the recorder
        // connects to the fully initialized player/audio graph.
        eventEmitter.init(true);
        deferredPlaybackReady?.();
        return;
      }
      eventBus.emit("loaded");
      eventBus.emit("hidemenu");
      //开始发送事件
      eventEmitter.init();
    });
  }, errorCallback);
}

/**
 * 资源加载处理对象
 */
export const resourcesLoader = {
  loadTaskList: [] as Promise<unknown>[],
  audioLoadTaskList: [] as Promise<void>[],
  loadedList: [] as string[],
  audioUrls: new Set<string>(),
  bgImageResolutionTasks: new Map<string, Promise<string>>(),
  popupImageResolutionTasks: new Map<string, Promise<string>>(),
  characterSpineResolutionTasks: new Map<string, Promise<string>>(),
  l2dSpineResolutionTasks: new Map<string, Promise<string>>(),
  /**
   * 初始化, 预先加载表资源供翻译层使用
   */
  async init() {
    await this.loadExcels();
  },
  /**
   * 添加所有资源, 有些pixi loader不能处理的资源则会调用资源处理函数, 故会返回promise
   */
  addLoadResources() {
    // this.loader.add('https://yuuka.cdn.diyigemt.com/image/ba-all-data/UIs/03_Scenario/01_Background/BG_CS_PR_16.jpg',
    //   'https://yuuka.cdn.diyigemt.com/image/ba-all-data/UIs/03_Scenario/01_Background/BG_CS_PR_16.jpg'
    // )
    this.audioUrls.clear();
    this.addEmotionResources();
    this.addFXResources();
    this.addOtherSounds();
    this.addBGEffectImgs();
    if (playerStore.curL2dConfig) {
      for (const que of playerStore.curL2dConfig.playQue) {
        for (const sound of que.sounds || []) {
          this.audioUrls.add(utils.getResourcesUrl("sound", sound.fileName));
        }
      }
    }
    for (const unit of playerStore.allStoryUnit) {
      //添加人物spine
      if (unit.characters.length !== 0) {
        for (const character of unit.characters) {
          this.checkAndAddCharacterSpine(character);
        }
      }
      if (unit.audio) {
        //添加bgm资源
        if (unit.audio.bgm?.url) {
          this.audioUrls.add(unit.audio.bgm.url);
        }
        if (unit.audio.soundUrl) {
          this.audioUrls.add(unit.audio.soundUrl);
        }
        if (unit.audio.voiceJPUrl) {
          this.audioUrls.add(unit.audio.voiceJPUrl);
        }
      }
      //添加背景图片
      this.checkAndAddBgImage(unit);
      //添加popupImage
      this.checkAndAddPopupImage(unit);

      //添加l2d spine资源
      if (unit.l2d) {
        this.checkAndAddL2dSpine(unit);
        playerStore.curL2dConfig?.otherSpine?.forEach(i =>
          this.checkAndAdd(utils.getResourcesUrl("otherL2dSpine", i))
        );
        playerStore.setL2DSpineUrl(unit.l2d.spineUrl);
      }
    }
    this.audioLoadTaskList.push(preloadAudioUrls([...this.audioUrls]));
  },

  /**
   * 加载资源并在加载完成后执行callback
   * @param callback
   */
  load(callback: () => void, errorCallback: (error: Error) => void) {
    let hasLoad = false;
    const settleQueuedTasks = async () => {
      // Spine parsing can discover L2D voices while the first batch is loading.
      // Drain again until no newly discovered resource tasks remain.
      while (
        this.loadTaskList.length > 0 ||
        this.audioLoadTaskList.length > 0
      ) {
        const tasks = this.loadTaskList.splice(0, this.loadTaskList.length);
        const audioTasks = this.audioLoadTaskList.splice(
          0,
          this.audioLoadTaskList.length
        );
        await Promise.all([
          Promise.allSettled(tasks),
          Promise.all(audioTasks),
        ]);
      }
    };
    settleQueuedTasks().then(() => {
      //当chrome webgl inspector打开时可能导致callback被执行两次
      if (!hasLoad) {
        this.loadedList.splice(0, this.loadedList.length);
        this.audioUrls.clear();
        this.bgImageResolutionTasks.clear();
        this.popupImageResolutionTasks.clear();
        this.characterSpineResolutionTasks.clear();
        this.l2dSpineResolutionTasks.clear();
        hasLoad = true;
        callback();
      }
    }).catch(error => {
      this.loadTaskList.splice(0, this.loadTaskList.length);
      this.audioLoadTaskList.splice(0, this.audioLoadTaskList.length);
      this.loadedList.splice(0, this.loadedList.length);
      this.audioUrls.clear();
      this.bgImageResolutionTasks.clear();
      this.popupImageResolutionTasks.clear();
      this.characterSpineResolutionTasks.clear();
      this.l2dSpineResolutionTasks.clear();
      errorCallback(
        error instanceof Error ? error : new Error(String(error))
      );
    });
  },

  /**
   * 检查资源是否存在或已加载, 没有则添加
   * @param resources 检查是否存在的资源, url可为对象属性或本身
   * @param key 当resoureces为对象时指定的url属性
   */
  checkAndAdd(resources: object | string | undefined, key?: string) {
    let url = "";
    if (resources) {
      if (typeof resources === "string") {
        url = resources;
      } else {
        url = key ? Reflect.get(resources, key) : "";
      }
      checkloadAssetAlias(url, url);
    }
  },

  checkAndAddBgImage(unit: StoryUnit) {
    const primaryUrl = unit.bg?.url;
    if (!primaryUrl) {
      return;
    }

    let resolutionTask = this.bgImageResolutionTasks.get(primaryUrl);
    if (!resolutionTask) {
      resolutionTask = (async () => {
        let primaryFailure: unknown;
        try {
          await checkloadAssetAlias(primaryUrl, primaryUrl, false);
          return primaryUrl;
        } catch (error) {
          primaryFailure = error;
        }

        const fallbackUrl = utils.getR2AssetFallbackUrl(primaryUrl);
        if (!fallbackUrl) {
          console.error(
            `[bg fallback] no fallback candidate for ${primaryUrl}`,
            primaryFailure
          );
          throw primaryFailure;
        }

        console.warn(
          `[bg fallback] ${primaryUrl} failed; trying ${fallbackUrl}`
        );
        try {
          await checkloadAssetAlias(fallbackUrl, fallbackUrl, false);
        } catch (fallbackFailure) {
          console.error(
            `[bg fallback] both candidates failed: ${primaryUrl} -> ${fallbackUrl}`,
            primaryFailure,
            fallbackFailure
          );
          eventBus.emit("oneResourceLoaded", {
            type: "fail",
            resourceName: fallbackUrl.substring(fallbackUrl.lastIndexOf("/") + 1),
          });
          throw fallbackFailure;
        }
        console.info(`[bg fallback] resolved ${fallbackUrl}`);
        return fallbackUrl;
      })();
      this.bgImageResolutionTasks.set(primaryUrl, resolutionTask);
    }

    this.loadTaskList.push(
      resolutionTask.then(resolvedUrl => {
        if (unit.bg) {
          unit.bg.url = resolvedUrl;
        }
      })
    );
  },

  /**
   * Load a character Spine from its routed store, falling back to the other
   * known store and R2 fallback pool on HTTP, atlas, or skeleton parsing failures.
   */
  checkAndAddCharacterSpine(character: Character) {
    const primaryUrl = character.spineUrl;
    let resolutionTask = this.characterSpineResolutionTasks.get(primaryUrl);
    if (!resolutionTask) {
      resolutionTask = (async () => {
        let lastFailure: unknown;
        try {
          await loadAssetAlias(
            String(character.CharacterName),
            primaryUrl,
            false
          );
          return primaryUrl;
        } catch (error) {
          lastFailure = error;
        }

        const fallbackUrls = utils.getCharacterSpineFallbackUrls(primaryUrl);
        if (fallbackUrls.length === 0) {
          console.error(
            `[character Spine fallback] no fallback candidate for ${primaryUrl}`,
            lastFailure
          );
          throw lastFailure;
        }

        for (const fallbackUrl of fallbackUrls) {
          console.warn(
            `[character Spine fallback] ${primaryUrl} failed; trying ${fallbackUrl}`
          );
          try {
            await loadAssetAlias(fallbackUrl, fallbackUrl, false);
            console.info(`[character Spine fallback] resolved ${fallbackUrl}`);
            return fallbackUrl;
          } catch (fallbackFailure) {
            lastFailure = fallbackFailure;
          }
        }

        const lastFallback = fallbackUrls[fallbackUrls.length - 1];
        console.error(
          `[character Spine fallback] all candidates failed for ${primaryUrl}`,
          lastFailure
        );
        eventBus.emit("oneResourceLoaded", {
          type: "fail",
          resourceName: lastFallback.substring(
            lastFallback.lastIndexOf("/") + 1
          ),
        });
        throw lastFailure;
      })();
      this.characterSpineResolutionTasks.set(primaryUrl, resolutionTask);
    }

    this.loadTaskList.push(
      resolutionTask.then(resolvedUrl => {
        character.spineUrl = resolvedUrl;
      })
    );
  },

  /**
   * Keep the shared game-resource CDN as the primary L2D source. If a known
   * story background is missing there, retry with the R2 fallback pool or
   * Viewer-owned copy.
   */
  checkAndAddL2dSpine(unit: StoryUnit) {
    if (!unit.l2d) {
      return;
    }

    const primaryUrl = unit.l2d.spineUrl;
    const fallbackUrl = unit.l2d.fallbackSpineUrl;
    let resolutionTask = this.l2dSpineResolutionTasks.get(primaryUrl);
    if (!resolutionTask) {
      resolutionTask = (async () => {
        let primaryFailure: unknown;
        try {
          await loadAssetAlias(primaryUrl, primaryUrl, false);
          return primaryUrl;
        } catch (error) {
          primaryFailure = error;
        }

        const sharedFallbackUrls = utils.getCharacterSpineFallbackUrls(primaryUrl);
        for (const sharedFallbackUrl of sharedFallbackUrls) {
          console.warn(
            `[L2D Spine fallback] ${primaryUrl} failed; trying shared fallback ${sharedFallbackUrl}`
          );
          try {
            await loadAssetAlias(sharedFallbackUrl, sharedFallbackUrl, false);
            console.info(`[L2D Spine fallback] resolved ${sharedFallbackUrl}`);
            return sharedFallbackUrl;
          } catch (error) {
            primaryFailure = error;
          }
        }

        if (!fallbackUrl) {
          console.error(
            `[L2D Spine fallback] no local fallback for ${primaryUrl}`,
            primaryFailure
          );
          throw primaryFailure;
        }

        console.warn(
          `[L2D Spine fallback] shared sources failed; trying local ${fallbackUrl}`
        );
        try {
          await loadAssetAlias(fallbackUrl, fallbackUrl, false);
        } catch (fallbackFailure) {
          console.error(
            `[L2D Spine fallback] all candidates failed; local fallback was ${fallbackUrl}`,
            primaryFailure,
            fallbackFailure
          );
          eventBus.emit("oneResourceLoaded", {
            type: "fail",
            resourceName: fallbackUrl.substring(fallbackUrl.lastIndexOf("/") + 1),
          });
          throw fallbackFailure;
        }
        console.info(`[L2D Spine fallback] resolved ${fallbackUrl}`);
        return fallbackUrl;
      })();
      this.l2dSpineResolutionTasks.set(primaryUrl, resolutionTask);
    }

    this.loadTaskList.push(
      resolutionTask.then(resolvedUrl => {
        if (unit.l2d) {
          unit.l2d.spineUrl = resolvedUrl;
        }
        if (playerStore.l2dSpineUrl === primaryUrl) {
          playerStore.setL2DSpineUrl(resolvedUrl);
        }
      })
    );
  },

  /**
   * Resolve popup filenames before playback, falling back to uppercase `Popup`
   * and R2 fallback pool URLs.
   */
  checkAndAddPopupImage(unit: StoryUnit) {
    const primaryUrl = unit.PopupFileName;
    if (!primaryUrl) {
      return;
    }

    let resolutionTask = this.popupImageResolutionTasks.get(primaryUrl);
    if (!resolutionTask) {
      resolutionTask = (async () => {
        let lastFailure: unknown;
        try {
          await checkloadAssetAlias(primaryUrl, primaryUrl, false);
          return primaryUrl;
        } catch (error) {
          lastFailure = error;
        }

        const fallbackUrls = utils.getPopupImageFallbackUrls(primaryUrl);
        if (fallbackUrls.length === 0) {
          console.error(
            `[popup fallback] no fallback candidate for ${primaryUrl}`,
            lastFailure
          );
          throw lastFailure;
        }

        for (const fallbackUrl of fallbackUrls) {
          console.warn(
            `[popup fallback] ${primaryUrl} failed; trying ${fallbackUrl}`
          );
          try {
            await checkloadAssetAlias(fallbackUrl, fallbackUrl, false);
            console.info(`[popup fallback] resolved ${fallbackUrl}`);
            return fallbackUrl;
          } catch (fallbackFailure) {
            lastFailure = fallbackFailure;
          }
        }

        const lastFallback = fallbackUrls[fallbackUrls.length - 1];
        console.error(
          `[popup fallback] all candidates failed for ${primaryUrl}`,
          lastFailure
        );
        eventBus.emit("oneResourceLoaded", {
          type: "fail",
          resourceName: lastFallback.substring(lastFallback.lastIndexOf("/") + 1),
        });
        throw lastFailure;
      })();
      this.popupImageResolutionTasks.set(primaryUrl, resolutionTask);
    }

    this.loadTaskList.push(
      resolutionTask.then(resolvedUrl => {
        unit.PopupFileName = resolvedUrl;
      })
    );
  },

  /**
   * 添加人物情绪相关资源(图片和声音)
   */
  async addEmotionResources() {
    // 添加情绪图片资源
    for (const emotionResources of playerStore.emotionResourcesTable.values()) {
      for (const emotionResource of emotionResources) {
        checkloadAssetAlias(
          emotionResource,
          utils.getResourcesUrl("emotionImg", emotionResource)
        );
      }
    }
    // 添加情绪声音资源
    for (const emotionName of playerStore.emotionResourcesTable.keys()) {
      const emotionSoundName = `SFX_Emoticon_Motion_${emotionName}`;
      this.audioUrls.add(
        utils.getResourcesUrl("emotionSound", emotionSoundName)
      );
    }
  },

  /**
   * 添加FX相关资源
   */
  async addFXResources() {
    for (const fxImages of playerStore.fxImageTable.values()) {
      for (const url of fxImages) {
        checkloadAssetAlias(url, utils.getResourcesUrl("fx", url));
      }
    }
  },

  /**
   * 添加l2d语音
   */
  loadL2dVoice(audioEvents: EventData[]) {
    const audios = audioEvents
      .filter(it => {
        return (
          it.name.includes("MemorialLobby") &&
          !unexistL2dSoundEvent.includes(it.name)
        );
      })
      .map(it => utils.getResourcesUrl("l2dVoice", it.name));
    // 预载 L2D 语音资源
    if (audios.length) {
      this.audioLoadTaskList.push(preloadAudioUrls(audios));
    }
  },

  /**
   * 添加其他特效音
   */
  addOtherSounds() {
    const otherSoundUrls = getOtherSoundUrls();
    for (const url of otherSoundUrls) {
      this.audioUrls.add(url);
    }
  },

  /**
   * 添加bgEffect相关图像资源
   */
  addBGEffectImgs() {
    for (const imgs of playerStore.bgEffectImgMap.values()) {
      for (const img of imgs) {
        checkloadAssetAlias(img, utils.getResourcesUrl("bgEffectImgs", img));
      }
    }
  },

  /**
   * 加载原始数据资源
   */
  async loadExcels() {
    const excelLoaders = [
      {
        name: "ScenarioBGNameExcelTable",
        loader: excelApi.getBGNameExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.BGNameExcelTable.set(i["Name"], i);
          }
        },
      },
      {
        name: "ScenarioCharacterNameExcelTable",
        loader: excelApi.getCharacterNameExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.CharacterNameExcelTable.set(i["CharacterName"], i);
          }
        },
      },
      {
        name: "BGMExcelTable",
        loader: excelApi.getBGMExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.BGMExcelTable.set(i["Id"], i);
          }
        },
      },
      {
        name: "ScenarioTransitionExcelTable",
        loader: excelApi.getTransitionExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.TransitionExcelTable.set(i["Name"], i);
          }
        },
      },
      {
        name: "ScenarioBGEffectExcelTable",
        loader: excelApi.getBGEffectExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.BGEffectExcelTable.set(i["Name"], i);
          }
        },
      },
      {
        name: "ScenarioCharacterEmotionExcelTable",
        loader: excelApi.getEmotionExcel,
        setter: (data: any) => {
          for (const i of data) {
            privateState.EmotionExcelTable.set(i["Name"], i["EmoticonName"]);
          }
        },
      },
    ];

    function notifyExcelResult(name: string, success: boolean, error?: any) {
      eventBus.emit("oneResourceLoaded", {
        type: success ? "success" : "fail",
        resourceName: name,
      });

      if (!success) {
        console.error(`Failed to load resource map: ${name}`, error);
      }
    }

    const excelPromiseArray = excelLoaders.map(({ name, loader, setter }) =>
      loader()
        .then(data => {
          setter(data);
          notifyExcelResult(name, true);
        })
        .catch(error => {
          notifyExcelResult(name, false, error);
        })
    );

    const results = await Promise.allSettled(excelPromiseArray);
    const reasons = results
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected"
      )
      .map(result => result.reason);

    if (reasons.length > 0) {
      throw new Error(reasons.toString());
    }
  },
};

/**
 * 暂停播放
 */
export function stop() {
  eventBus.emit("stop");
}

function waitForStoryUnitPlayComplete(currentIndex: number) {
  let startTime = Date.now();
  let leftTime = 50000;
  let interval = 0;

  return new Promise<void>((resolve, reject) => {
    const { tabActivated } = useUiState();
    // FIXME: 是不是这里导致的开局播放卡死？
    const watchSideEffect = watch(
      () => tabActivated.value,
      cur => {
        if (cur) {
          restart();
        } else {
          resetTime();
        }
      }
    );
    function resetTime() {
      clearInterval(interval);
      const now = Date.now();
      leftTime = leftTime - (now - startTime);
    }
    function restart() {
      clearInterval(interval);
      startTime = Date.now();
      start();
    }
    function end() {
      clearInterval(interval);
      watchSideEffect();
    }
    function start() {
      interval = window.setInterval(() => {
        if (storyHandler.isEnd) {
          end();
          resolve();
        }
        if (
          eventEmitter.unitDone ||
          storyHandler.currentStoryIndex !== currentIndex
        ) {
          end();
          resolve();
        } else if (Date.now() - startTime >= leftTime) {
          end();
          // eslint-disable-next-line max-len
          const waitingKeys = Object.keys(eventEmitter)
            .filter(it => it.endsWith("Done") && it !== "unitDone")
            .filter(it => !eventEmitter[it as keyof typeof eventEmitter]);
          console.warn(
            `故事节点 index: ${storyHandler.currentStoryIndex}长时间未完成`,
            storyHandler.currentStoryUnit,
            waitingKeys
          );

          if (waitingKeys.includes("VoiceJpDone")) {
            const voiceUrl = storyHandler.currentStoryUnit.audio?.voiceJPUrl;
            reject(
              new Error(
                `Voice playback timed out at story index ${currentIndex}: ${
                  voiceUrl || "unknown voice URL"
                }`
              )
            );
            return;
          }

          // FIXME: 重写逻辑解决莫名其妙的播放卡死?
          // reject();
          // waitingKeys.forEach((key) => {
          //   Reflect.set(eventEmitter, key, true);
          // });
          resolve();
        }
      });
    }
    restart();
  });
}

/**
 * 处理故事进度对象
 */
export const storyHandler = {
  currentStoryIndex: 0,
  endCallback: () => {},
  errorCallback: ((error?: unknown) => void error) as (
    error?: unknown
  ) => void,
  unitPlaying: false,
  auto: false,
  autoStartGeneration: 0,
  isEnd: false,
  isSkip: false,

  get currentStoryUnit(): StoryUnit {
    if (
      playerStore &&
      playerStore.allStoryUnit.length > this.currentStoryIndex
    ) {
      return playerStore.allStoryUnit[this.currentStoryIndex];
    }

    //默认值
    return {
      type: "text",
      GroupId: 0,
      SelectionGroup: 0,
      PopupFileName: "",
      audio: {},
      effect: { otherEffect: [] },
      characters: [],
      textAbout: {
        showText: {
          text: [],
        },
      },
    };
  },

  get nextStoryUnit(): StoryUnit {
    if (
      playerStore &&
      playerStore.allStoryUnit.length > this.currentStoryIndex + 1
    ) {
      return playerStore.allStoryUnit[this.currentStoryIndex + 1];
    }

    //默认值
    return {
      type: "text",
      GroupId: 0,
      SelectionGroup: 0,
      PopupFileName: "",
      audio: {},
      effect: { otherEffect: [] },
      characters: [],
      textAbout: {
        showText: {
          text: [],
        },
      },
    };
  },

  /**
   * 通过下标递增更新当前故事节点
   */
  storyIndexIncrement() {
    if (this.checkEnd()) {
      return;
    }
    const currentSelectionGroup = this.currentStoryUnit.SelectionGroup;
    this.currentStoryIndex++;
    while (
      !this.checkEnd() &&
      ![0, currentSelectionGroup].includes(this.currentStoryUnit.SelectionGroup)
    ) {
      this.currentStoryIndex++;
    }

    return true;
  },

  next() {
    if (this.isSkip && !eventEmitter.l2dPlaying) {
      storyHandler.storyIndexIncrement();
      // 快进用 storyPlay 需要考虑 unitPlaying, 同时会有一个while循环在里边导致控制不符合预期
      eventEmitter.emitEvents().then(() => {
        // 注意这个函数是 异步的, 需要等待执行完再继续 l2d, 此时后续的skip会被拦住
        if (this.currentStoryUnit.l2d) {
          this.next();
        }
      });
      return;
    }
    if (eventEmitter.unitDone && !this.unitPlaying && !this.auto) {
      storyHandler.storyIndexIncrement();
      storyHandler.storyPlay();
    }
  },

  /**
   * 根据选项控制故事节点
   * @param option
   * @returns
   */
  select(option: number) {
    if (option === 0) {
      this.storyIndexIncrement();
      return;
    }
    const index = findSelectionTargetIndex(
      playerStore.allStoryUnit,
      this.currentStoryIndex,
      option
    );
    if (index === -1) {
      return false;
    }
    this.currentStoryIndex = index;
    return true;
  },
  /**
   * 播放故事直到对话框或选项出现, auto模式下只在选项时停下
   */
  async storyPlay() {
    if (!this.unitPlaying) {
      this.unitPlaying = true;
      //当auto开启时只在选项停下
      const playCondition = () => {
        if (this.auto) {
          return ["option"];
        } else {
          return ["text", "option"];
        }
      };
      try {
        while (
          !playCondition().includes(storyHandler.currentStoryUnit.type) &&
          !this.isEnd
        ) {
          await eventEmitter.emitEvents();
          storyHandler.storyIndexIncrement();
        }
        if (!this.isEnd) {
          await eventEmitter.emitEvents();
        }
        this.unitPlaying = false;
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : String(error || "Unknown error");
        const playbackError = new Error(
          `Story playback failed at index ${this.currentStoryIndex}: ${message}`
        );
        console.error(playbackError, error);
        this.unitPlaying = false;
        this.errorCallback(playbackError);
      }
    }
  },

  /**
   * 检查故事是否已经结束, 结束则调用结束函数结束播放
   */
  checkEnd() {
    if (playerStore.allStoryUnit.length <= this.currentStoryIndex) {
      this.end();
      return true;
    }

    return false;
  },

  /**
   * 结束播放
   */
  end() {
    console.log("播放结束");
    this.auto = false;
    this.isEnd = true;
    this.endCallback();
  },

  /**
   * 开启auto模式
   */
  startAuto() {
    this.auto = true;
    const generation = ++this.autoStartGeneration;
    const continueWhenReady = () => {
      if (!this.auto || this.isEnd || generation !== this.autoStartGeneration) {
        return;
      }
      if (this.unitPlaying) {
        setTimeout(continueWhenReady, 100);
        return;
      }
      if (this.currentStoryUnit.type !== "option") {
        this.storyIndexIncrement();
        this.storyPlay();
      }
    };
    continueWhenReady();
  },

  /**
   * 停止auto模式
   */
  stopAuto() {
    this.auto = false;
    this.autoStartGeneration++;
  },
};

async function loadAssetAlias(
  alias: string,
  src: string,
  reportFailure = true
) {
  return await loadAsset(
    {
      src: src,
      alias: alias,
    },
    reportFailure
  );
}

type IAddOptions = { src: string; alias: string };

async function loadAsset(param: IAddOptions, reportFailure = true) {
  // param: {
  //   "src": "xxx/Emoticon_Balloon_N.png",
  //   "alias": "Emoticon_Balloon_N.png"
  // }
  function getResourceName(): string {
    return lastName(param.alias ?? param.src ?? "");
  }
  function lastName(source: string) {
    return source.substring(source.lastIndexOf("/") + 1);
  }

  return retry(
    {
      times: 3,
      delay: 1000,
    },
    async () => {
      if (/\.(ogg|mp3|wav|mpeg)$/i.test(param.src)) {
        return Assets.backgroundLoad(param.src); // 后台加载声音资源，不要阻塞真正重要的视觉资源加载
      } else if (/\.skel$/.test(param.src)) {
        // 是 spine 资源，显式猜测 atlas 路径并创建 bundle
        const atlasUrl = param.src.replace(/\.skel$/, ".atlas");
        // A CORS-readable 404 HTML page can leave the atlas parser pending.
        // Reject it before parsing so the existing resource fallback can run.
        const atlasResponse = await fetch(atlasUrl, { method: "HEAD" });
        if (!atlasResponse.ok) {
          throw new Error(`Spine atlas HTTP ${atlasResponse.status}: ${atlasUrl}`);
        }
        // Skeleton parsing resolves mesh regions through the atlas. Waiting for
        // the atlas first avoids an intermittent `findRegion` race when the
        // skeleton response completes faster than its atlas response.
        await Assets.load({ src: atlasUrl, alias: atlasUrl });
        await Assets.load(param); // 需要 await 完成后才能加载出东西

        // 创建 Spine 实例，从实例中读取出 L2D 音频资源进行预载
        const spine = Spine.from({ skeleton: param.src, atlas: atlasUrl }); // 会报 warning，无伤大雅
        const eventsList = spine.state.data.skeletonData.events;
        if (eventsList && Array.isArray(eventsList)) {
          resourcesLoader.loadL2dVoice(eventsList);
        }
      }
      // 其他资源
      return Assets.load(param);
    }
  )
    .then(res => {
      eventBus.emit("oneResourceLoaded", {
        type: "success",
        resourceName: getResourceName(),
      });
      return res;
    })
    .catch(err => {
      if (!reportFailure) {
        throw err;
      }
      if (err.message?.includes("ERR_HTTP2_PROTOCOL_ERROR")) {
        console.error(`网络连接错误(${param.alias})：${err.message}`);
      }
      if (err.message?.includes("404")) {
        // 资源不存在，可以直接返回了
        console.error(`资源不存在: ${param.alias}`);
        return null;
      }

      eventBus.emit("oneResourceLoaded", {
        type: "fail",
        resourceName: getResourceName(),
      });
      console.error(err);
      throw err;
    });
}
