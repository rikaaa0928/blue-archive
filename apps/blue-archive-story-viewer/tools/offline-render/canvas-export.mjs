import { createEncoderBackpressure } from './encoder-backpressure.mjs';
import titlePattern from '../../../../lib/ba-story-player/lib/layers/uiLayer/assets/UITex_BGPoliLight_1.svg?url';
import border0 from '../../../../lib/ba-story-player/lib/layers/textLayer/assets/title_border__upper_left.svg?url';
import border1 from '../../../../lib/ba-story-player/lib/layers/textLayer/assets/title_border__upper_right.svg?url';
import border2 from '../../../../lib/ba-story-player/lib/layers/textLayer/assets/title_border__lower_right.svg?url';
import border3 from '../../../../lib/ba-story-player/lib/layers/textLayer/assets/title_border__lower_left.svg?url';
// Compose player graphics and DOM overlay layout directly into Canvas2D.
// DOM provides layout/state only; no screenshots, SVG foreignObject or HTML rasterizer.
export async function createCanvasExport(player, width, height, fps, adaptive = false, { encoderBackend = 'webcodecs', queueDepth = 12 } = {}) {
  const app = player.app;
  if (!app?.renderer || !app.ticker) throw new Error('Pixi application unavailable');
  // Keep ticker-driven animation updates; export renders each changed scene itself.
  app.ticker.remove(app.render, app);
  const output = document.createElement('canvas');
  output.width = width; output.height = height;
  const ctx = output.getContext('2d', { alpha: false });
  const images = new Map();
  let previousSceneKey; const spans=[];
  let classificationSeconds=0, reusedFrames=0; const dynamicReasons={};
  async function loadImage(url) {
    if (!images.has(url)) {
      const image = new Image(); image.crossOrigin = 'anonymous'; image.src = url;
      await image.decode(); images.set(url, image);
    }
    return images.get(url);
  }
  // Vite's asset graph owns these assets; collect the URLs from the actual stylesheet.
  const urls = new Set();
  for (const sheet of document.styleSheets) {
    let rules; try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      for (const match of rule.cssText.matchAll(/url\(["']?([^"')]+)["']?\)/g)) urls.add(new URL(match[1], sheet.href || location.href).href);
    }
  }
  for (const url of urls) if (/image\/|\.(svg|png|webp|jpg)(?:[?]|$)/.test(url)) await loadImage(url);
  const patternImage = await loadImage(titlePattern);
  const borderImages = await Promise.all([border0,border1,border2,border3].map(loadImage));
  const style = (element, pseudo) => getComputedStyle(element, pseudo);
  function staticFrameKey() {
    const snapshot = player.staticSceneStatus?.();
    const scene = snapshot?.key;
    if(snapshot?.reason)dynamicReasons[snapshot.reason]=(dynamicReasons[snapshot.reason]||0)+1;
    if (scene === null || scene === undefined || document.getAnimations().length) return null;
    if (document.querySelector('.image-video-container video')) return null;
    const nodes = [...document.querySelectorAll('#player__background,#player__main,.dialog,.place-container,.title-container,.image-video-container,.st-container,.st-tooltip-container,.ba-selector-container,.to-be-continued-container,.next-episode-cover,#player__battle-transition')];
    const layout=[];
    for(const root of nodes) {
      layout.push(root.outerHTML);
      for(const element of [root,...root.querySelectorAll('*')]) {
        const css=style(element),r=bounds(element);
        if(element.matches('img') && !element.complete)return null;
        layout.push(css.display,css.visibility,css.opacity,css.transform,css.scale,
          css.backgroundColor,css.color,css.font, r.x,r.y,r.width,r.height);
      }
    }
    return JSON.stringify([scene,layout]);
  }

  function opacity(element) {
    let value = 1;
    for (let node = element; node && node.id !== 'player'; node = node.parentElement) {
      const s = style(node); if (s.display === 'none' || s.visibility === 'hidden') return 0;
      value *= Number(s.opacity);
    }
    return value;
  }
  const bounds = element => element.getBoundingClientRect();
  function paintText(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement, alpha = opacity(parent);
      if (!alpha || !node.textContent.trim()) continue;
      const s = style(parent), font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      ctx.save(); ctx.globalAlpha = alpha; ctx.font = font;
      ctx.fillStyle = s.color; ctx.textBaseline = 'alphabetic';
      // The existing dialog uses a small dark glow for legibility.
      if (root.matches('.dialog')) { ctx.shadowColor = 'rgba(42,55,78,1)'; ctx.shadowBlur = 3; }
      let index = 0;
      for (const char of node.textContent) {
        const range = document.createRange(); range.setStart(node, index); index += char.length; range.setEnd(node, index);
        const rect = range.getBoundingClientRect(); if (!rect.width || !rect.height || char === '\n') continue;
        const metrics = ctx.measureText(char);
        const baseline=rect.top+(metrics.fontBoundingBoxAscent ?? parseFloat(s.fontSize)*.9);
        if (root.matches('.st-container,.st-tooltip-container,.to-be-continued') && s.textShadow!=='none') {ctx.strokeStyle='black';ctx.lineWidth=2;ctx.strokeText(char,rect.left,baseline);}
        ctx.fillText(char, rect.left, baseline);
      }
      ctx.restore();
    }
  }
  function rounded(rect, radius, color, alpha) {
    ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = color;
    ctx.beginPath(); ctx.roundRect(rect.x, rect.y, rect.width, rect.height, radius); ctx.fill(); ctx.restore();
  }
  function paintDialog(element) {
    const r = bounds(element), alpha = opacity(element); if (!alpha) return;
    const gradient = ctx.createLinearGradient(0, r.top, 0, r.bottom);
    gradient.addColorStop(0, 'rgba(19,32,45,0)'); gradient.addColorStop(.3, 'rgba(19,32,45,.9)'); gradient.addColorStop(1, 'rgba(19,32,45,.9)');
    ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = gradient; ctx.fillRect(r.x, r.y, r.width, r.height);
    const hr = element.querySelector('hr'); if (hr) { const line = bounds(hr); ctx.fillStyle = 'rgba(255,255,255,.666)'; ctx.fillRect(line.x,line.y,line.width,Math.max(.2,line.height)); }
    const arrow = element.querySelector('.next-image-btn'); if (arrow) {
      const ar = bounds(arrow), url = style(arrow).backgroundImage.match(/url\(["']?([^"')]+)/)?.[1], image = images.get(url);
      if (image) ctx.drawImage(image, ar.x, ar.y, ar.width, ar.height);
    }
    ctx.restore(); paintText(element);
  }
  function paintTitle(element) {
    const alpha = opacity(element); if (!alpha) return;
    const border = element.querySelector('.title-border'), r = bounds(border), s = style(border);
    ctx.save(); ctx.globalAlpha = alpha * .5; ctx.strokeStyle = '#fff'; ctx.lineWidth = parseFloat(s.borderTopWidth); ctx.beginPath(); ctx.roundRect(r.x,r.y,r.width,r.height,8); ctx.stroke();
    const size = 32;
    const positions = [[r.x,r.y],[r.right-size,r.y],[r.right-size,r.bottom-size],[r.x,r.bottom-size]];
    borderImages.forEach((image,i) => ctx.drawImage(image,...positions[i],size,size));
    ctx.beginPath();ctx.moveTo(r.x+31,r.y+12);ctx.lineTo(r.right-31,r.y+12);ctx.moveTo(r.x+31,r.bottom-12);ctx.lineTo(r.right-31,r.bottom-12);ctx.moveTo(r.x+11,r.y+32);ctx.lineTo(r.x+11,r.bottom-33);ctx.moveTo(r.right-12,r.y+32);ctx.lineTo(r.right-12,r.bottom-33);ctx.lineWidth=.5;ctx.stroke();
    ctx.restore();
    const panel = element.querySelector('.title-contain'), p = bounds(panel);
    ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = 'rgb(164,216,237)'; ctx.fillRect(p.x,p.y,p.width,p.height);
    const texture = patternImage;
    if (texture) {
      const scaledHeight=texture.naturalHeight*p.width/texture.naturalWidth;
      ctx.save();ctx.beginPath();ctx.rect(p.x,p.y,p.width,p.height);ctx.clip();
      ctx.drawImage(texture,p.x,p.y+(p.height-scaledHeight)*.3,p.width,scaledHeight);ctx.restore();
    }
    const gradient=ctx.createLinearGradient(p.x,p.bottom,p.right,p.y);gradient.addColorStop(0,'rgba(240,240,240,.1)');gradient.addColorStop(.38,'rgba(240,240,240,1)');gradient.addColorStop(1,'rgba(240,240,240,.1)');ctx.fillStyle=gradient;ctx.fillRect(p.x,p.y,p.width,p.height);
    const sub=element.querySelector('.sub-title-inner'); if(sub){const sr=bounds(sub);ctx.fillStyle='#f6ed7e';ctx.fillRect(sr.x,sr.bottom-parseFloat(style(sub).fontSize)*.25,sr.width,parseFloat(style(sub).fontSize)*.13);}
    ctx.restore();paintText(element);
    const translator = panel.dataset.translator; if (translator) {
      const size = Math.min(parseFloat(style(panel).fontSize),16);
      ctx.save();ctx.globalAlpha=alpha;ctx.font=`400 ${size}px ${style(panel).fontFamily}`;ctx.fillStyle='white';ctx.textAlign='center';ctx.fillText(translator,p.x+p.width/2,p.bottom+8+size);ctx.restore();
    }
  }
  function paintPlace(element) {
    const panel=element.querySelector('.round-place'); if(!panel)return;
    const r=bounds(panel), pseudo=style(panel,'::after'), alpha=opacity(panel);
    ctx.save();ctx.globalAlpha=alpha;ctx.fillStyle=pseudo.backgroundColor;
    const skew=Math.tan(-20*Math.PI/180);ctx.translate(r.x-20-skew*r.height/2,r.y);ctx.transform(1,0,skew,1,0,0);
    ctx.beginPath();ctx.roundRect(0,0,r.width,r.height,[0,10,10,0]);ctx.fill();ctx.restore();
    const text=panel.querySelector('.place-content');if(text){
      const ps=style(text,'::after'), tr=bounds(text);ctx.save();ctx.globalAlpha=alpha;ctx.fillStyle=ps.backgroundColor;
      ctx.fillRect(tr.x+parseFloat(style(text).paddingLeft),r.y+parseFloat(ps.top),parseFloat(ps.width),parseFloat(ps.height));ctx.restore();
    }
    paintText(element);
  }
  function paintSelection(root) {
    for (const item of root.querySelectorAll('.ba-selector-item')) {
      const r=bounds(item), alpha=opacity(item), css=style(item); if(!alpha)continue;
      const scale=Number.parseFloat(css.scale)||1;
      const w=item.offsetWidth*scale,h=item.offsetHeight*scale;
      ctx.save();ctx.globalAlpha=alpha;ctx.translate(r.x+r.width/2,r.y+r.height/2);ctx.transform(1,0,Math.tan(-10*Math.PI/180),1,0,0);
      ctx.beginPath();ctx.roundRect(-w/2,-h/2,w,h,parseFloat(css.borderRadius));ctx.clip();
      ctx.fillStyle='rgb(164,216,237)';ctx.fillRect(-w/2,-h/2,w,h);const textureHeight=w*patternImage.naturalHeight/patternImage.naturalWidth;ctx.drawImage(patternImage,-w/2,-textureHeight/2,w,textureHeight);
      const g=ctx.createLinearGradient(-w/2,h/2,w/2,-h/2);g.addColorStop(0,'rgba(240,240,240,.1)');g.addColorStop(.38,'rgba(240,240,240,1)');g.addColorStop(1,'rgba(240,240,240,.1)');ctx.fillStyle=g;ctx.fillRect(-w/2,-h/2,w,h);
      ctx.strokeStyle=css.borderTopColor;ctx.lineWidth=parseFloat(css.borderTopWidth);ctx.stroke();ctx.restore();paintText(item);
    }
  }
  function paintEnding() {
    for(const element of document.querySelectorAll('.to-be-continued-bg0,.to-be-continued-bg1')) {
      const r=bounds(element),alpha=opacity(element);if(!alpha)continue;
      let color=style(element).backgroundColor;
      if(element.matches('.to-be-continued-bg1')){color=ctx.createRadialGradient(r.x+r.width/2,r.y+r.height/2,0,r.x+r.width/2,r.y+r.height/2,Math.hypot(r.width,r.height)/2);color.addColorStop(0,'#808080');color.addColorStop(.3,'#808080');color.addColorStop(.65,'#545454');color.addColorStop(1,'#545454');}
      rounded(r,0,color,alpha);
    }
    const continued=document.querySelector('.to-be-continued');if(continued)paintText(continued);
    for(const cover of document.querySelectorAll('.next-episode-cover'))rounded(bounds(cover),0,style(cover).backgroundColor,opacity(cover));
  }
  const diagnostics={popupImageFrames:0,optionFrames:0,activatedFrames:0,selectedFrames:0,nextIndicatorFrames:0,selectionTransitions:[]};
  let lastSelectionState='';
  const timings = { renderSeconds: 0, overlaySeconds: 0, videoFrameSeconds: 0, encoderWaitSeconds: 0, encodeSubmitSeconds: 0, flushSeconds: 0, outputBytes: 0, chunks: 0, rawCopySeconds: 0, rawTransferSeconds: 0 };
  const config = { width, height, framerate: fps, bitrate: 35000000, latencyMode: 'realtime',
    codec: 'av01.0.13M.08', hardwareAcceleration: 'no-preference' };
  const raw = encoderBackend === 'svt-av1';
  const support = raw ? { supported: true, config: { encoder: 'libsvtav1', preset: 9, crf: 23, width, height, framerate: fps } } : await VideoEncoder.isConfigSupported(config);
  if (!support.supported) throw new Error(`AV1 ${width}×${height} / ${fps}fps WebCodecs configuration unsupported`);
  let failure, backpressure, lastTimestamp = -1;
  const pending = new Set();
  const encoder = raw ? null : new VideoEncoder({
    error(error) { failure = error; backpressure?.notifyFailure(); },
    output(chunk) {
      if (chunk.timestamp <= lastTimestamp) { failure = new Error('Unexpected reordered video frames'); return; } lastTimestamp=chunk.timestamp;
      const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
      timings.outputBytes += bytes.length; timings.chunks++;
      let string='';for(let i=0;i<bytes.length;i+=8192)string+=String.fromCharCode(...bytes.subarray(i,i+8192));
      const work=window.__OFFLINE_VIDEO_CHUNK__(btoa(string), chunk.timestamp); pending.add(work); work.finally(()=>pending.delete(work)).catch(error=>{failure=error;});
    },
  });
  encoder?.configure(config);
  backpressure = encoder && createEncoderBackpressure(encoder, pending, () => failure, queueDepth);
  const rawBuffer = raw ? new Uint8Array(width * height * 4 + 4) : null;
  let rawSocket, acknowledge;
  if (raw) {
    rawSocket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/raw-frames`);
    await new Promise((resolve, reject) => {
      rawSocket.onopen = resolve;
      rawSocket.onerror = () => reject(new Error('SVT frame transport failed to connect'));
    });
    const transportFailed = () => { failure = new Error('SVT frame transport closed'); acknowledge?.reject(failure); };
    rawSocket.onerror = transportFailed;
    rawSocket.onclose = transportFailed;
    rawSocket.onmessage = event => {
      const result = JSON.parse(event.data);
      if (result.error) acknowledge?.reject(new Error(result.error));
      else if (result.index !== timings.chunks) acknowledge?.reject(new Error('Unexpected raw frame acknowledgement'));
      else acknowledge?.resolve();
      acknowledge = undefined;
    };
  }
  async function waitForEncoder() {
    const start = window.__OFFLINE_WALL_NOW__();
    await backpressure?.wait();
    timings.encoderWaitSeconds += (window.__OFFLINE_WALL_NOW__() - start) / 1000;
  }
  async function paintPopup() {
    const root = document.querySelector('.image-video-container');
    if (!root || !opacity(root)) return;
    if (root.querySelector('video')) throw new Error('Canvas 录制暂不支持嵌入视频');
    const image = root.querySelector('img.image');
    if (!image || !opacity(image)) return;
    if (!image.complete || !image.naturalWidth) await image.decode();
    const decoded = await loadImage(image.currentSrc || image.src);
    const r = bounds(image);
    // Respect the player's DOM layout, translateY and object-fit: contain.
    const scale = Math.min(r.width / image.naturalWidth, r.height / image.naturalHeight);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    ctx.save(); ctx.globalAlpha = opacity(image);
    ctx.drawImage(decoded, r.x + (r.width - w) / 2, r.y + (r.height - h) / 2, w, h);
    ctx.restore(); diagnostics.popupImageFrames++;
  }
  async function render() {
    const app = player.app; if (!app?.renderer) throw new Error('Pixi application unavailable');
    let start=window.__OFFLINE_WALL_NOW__();app.render();
    ctx.globalAlpha=1;ctx.fillStyle=style(document.querySelector('#player__background')).backgroundColor;ctx.fillRect(0,0,width,height);
    const mainAlpha=Number(style(document.querySelector('#player__main')).opacity);
    ctx.save();ctx.globalAlpha=mainAlpha;ctx.fillStyle=style(document.querySelector('#player__main')).backgroundColor;ctx.fillRect(0,0,width,height);ctx.globalAlpha=opacity(app.view);ctx.drawImage(app.view,0,0,width,height);ctx.restore();
    timings.renderSeconds+=(window.__OFFLINE_WALL_NOW__()-start)/1000;start=window.__OFFLINE_WALL_NOW__();
    const title=document.querySelector('.title-container');
    if(title && opacity(title)) {
      const filter=style(title).backdropFilter;
      if(filter && filter!=='none') {ctx.save();const r=bounds(title);ctx.beginPath();ctx.rect(r.x,r.y,r.width,r.height);ctx.clip();ctx.globalAlpha=opacity(title);ctx.filter=filter;ctx.drawImage(app.view,0,0,width,height);ctx.restore();}
    }
    for(const element of document.querySelectorAll('.dialog,.place-container,.title-container')) {
      if(element.matches('.dialog'))paintDialog(element);
      else if(element.matches('.title-container'))paintTitle(element);
      else paintPlace(element);
    }
    await paintPopup();
    for(const st of document.querySelectorAll('.st-container,.st-tooltip-container'))paintText(st);
    const choices=document.querySelector('.ba-selector-container');if(choices)paintSelection(choices);
    paintEnding();
    const cover=document.getElementById('player__battle-transition');if(cover)rounded(bounds(cover),0,'black',opacity(cover));
    timings.overlaySeconds+=(window.__OFFLINE_WALL_NOW__()-start)/1000;
  }
  return {
    canvas: output, config: support.config,
    async frame(index) {
      if(failure)throw failure;
      let start;
      if(!adaptive)await waitForEncoder();
      let unchanged=false;
      if(adaptive) {
        const classifyStart=window.__OFFLINE_WALL_NOW__(),key=staticFrameKey();
        unchanged=key!==null && key===previousSceneKey;
        previousSceneKey=key;
        classificationSeconds+=(window.__OFFLINE_WALL_NOW__()-classifyStart)/1000;
        if(unchanged){spans[spans.length-1]++;reusedFrames++;}else spans.push(1);
      }
      if(!unchanged)await render();
      const options=[...document.querySelectorAll('.ba-selector-list')];
      const selectionState=options.map(element=>element.className).join('|');
      const selectionChanged=selectionState!==lastSelectionState;
      if(selectionChanged){diagnostics.selectionTransitions.push({frame:index,state:selectionState});lastSelectionState=selectionState;}
      if(options.length)diagnostics.optionFrames++;
      if(options.some(element=>element.classList.contains('activated')))diagnostics.activatedFrames++;
      if(options.some(element=>element.classList.contains('selected')))diagnostics.selectedFrames++;
      if(document.querySelector('.next-image-btn'))diagnostics.nextIndicatorFrames++;
      if (!unchanged) {
      await waitForEncoder();
      start=window.__OFFLINE_WALL_NOW__();
      const frame=new VideoFrame(output,{timestamp:Math.round((adaptive ? spans.length-1 : index)*1e6/fps),duration:Math.round((index+1)*1e6/fps)-Math.round(index*1e6/fps)});
      timings.videoFrameSeconds+=(window.__OFFLINE_WALL_NOW__()-start)/1000;start=window.__OFFLINE_WALL_NOW__();
      if (raw) {
        try {
          await frame.copyTo(rawBuffer.subarray(4), { format: 'RGBA' });
          timings.rawCopySeconds += (window.__OFFLINE_WALL_NOW__()-start)/1000;
          start=window.__OFFLINE_WALL_NOW__();
          new DataView(rawBuffer.buffer).setUint32(0, timings.chunks, true);
          await new Promise((resolve, reject) => { acknowledge = { resolve, reject }; rawSocket.send(rawBuffer); });
          timings.rawTransferSeconds += (window.__OFFLINE_WALL_NOW__()-start)/1000;
          timings.chunks++;
        } finally { frame.close(); }
      } else {
        try { encoder.encode(frame,{keyFrame:index%(fps*2)===0}); }
        finally { frame.close(); }
        timings.encodeSubmitSeconds+=(window.__OFFLINE_WALL_NOW__()-start)/1000;
      }
      }
    },
    async finish() {const start=window.__OFFLINE_WALL_NOW__();await encoder?.flush();await Promise.all([...pending]);timings.flushSeconds=(window.__OFFLINE_WALL_NOW__()-start)/1000;if(failure)throw failure;encoder?.close();if(rawSocket){rawSocket.onclose=null;rawSocket.close();}return {timings,diagnostics,config:support.config,adaptive:adaptive?{spans,classificationSeconds,reusedFrames,dynamicReasons,encodedFrames:spans.length}:undefined};},
  };
}
