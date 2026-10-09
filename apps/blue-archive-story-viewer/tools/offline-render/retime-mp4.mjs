import fs from 'node:fs';

function boxes(buffer) {
  const result=[];
  for(let offset=0;offset<buffer.length;) {
    const size=buffer.readUInt32BE(offset),type=buffer.toString('ascii',offset+4,offset+8);
    if(size<8||offset+size>buffer.length)throw new Error('Unsupported MP4 box size');
    result.push({offset,size,type,body:buffer.subarray(offset+8,offset+size)});offset+=size;
  }
  return result;
}
function box(type,body){const header=Buffer.alloc(8);header.writeUInt32BE(body.length+8);header.write(type,4);return Buffer.concat([header,body]);}

// Experimental: retime an unreordered, single-video MP4. Keep mdat bytes intact;
// put moov at the end so extending stts does not shift compressed sample data.
export function retimeMp4(file, spans, fps) {
  const input=fs.openSync(file,'r'),top=[],fileSize=fs.fstatSync(input).size;
  try {
    for(let offset=0;offset<fileSize;) {
      const header=Buffer.alloc(16);fs.readSync(input,header,0,Math.min(16,fileSize-offset),offset);
      let size=header.readUInt32BE(0);const type=header.toString('ascii',4,8);
      const headerSize=size===1?16:8;
      if(size===1)size=Number(header.readBigUInt64BE(8));
      if(size===0)size=fileSize-offset;
      if(size<headerSize||offset+size>fileSize)throw new Error('Unsupported MP4 layout');
      let body;
      if(type==='moov'){body=Buffer.alloc(size-headerSize);fs.readSync(input,body,0,body.length,offset+headerSize);}
      top.push({offset,size,type,body});offset+=size;
    }
  } catch(error) {fs.closeSync(input);throw error;}
  const moov=top.find(b=>b.type==='moov');
  if(!moov||top.filter(b=>b.type==='mdat').length!==1)throw new Error('Unsupported MP4 layout');
  const tracks=boxes(moov.body).filter(b=>b.type==='trak');
  if(tracks.length!==1)throw new Error('VFR prototype requires one video track');
  const movie=boxes(moov.body).find(b=>b.type==='mvhd');
  if(movie.body[0]!==0)throw new Error('Unsupported mvhd version');
  const movieScale=movie.body.readUInt32BE(12),total=spans.reduce((a,b)=>a+b,0);
  let mediaScale,seenStts=false;
  function rewrite(type,body) {
    if(['moov','trak','mdia','minf','stbl'].includes(type)) {
      return box(type,Buffer.concat(boxes(body).filter(b=>b.type!=='edts').map(b=>rewrite(b.type,b.body))));
    }
    body=Buffer.from(body);
    if(['mvhd','tkhd','mdhd'].includes(type)) {
      if(body[0]!==0)throw new Error(`Unsupported ${type} version`);
      if(type==='mdhd')mediaScale=body.readUInt32BE(12);
      const scale=type==='mdhd'?mediaScale:movieScale;
      body.writeUInt32BE(Math.round(total/fps*scale),type==='tkhd'?20:16);
    }
    if(type==='ctts')throw new Error('Reordered frames are unsupported');
    if(type==='stts') {
      let count=0;for(let i=0;i<body.readUInt32BE(4);i++)count+=body.readUInt32BE(8+i*8);
      if(count!==spans.length)throw new Error('Encoded sample count does not match spans');
      const entries=[];let ticks=0,cumulative=0;
      for(const span of spans){cumulative+=span;const next=Math.round(cumulative/fps*mediaScale),delta=next-ticks;ticks=next;const last=entries.at(-1);if(last?.delta===delta)last.count++;else entries.push({count:1,delta});}
      body=Buffer.alloc(8+entries.length*8);body.writeUInt32BE(entries.length,4);
      entries.forEach((entry,i)=>{body.writeUInt32BE(entry.count,8+i*8);body.writeUInt32BE(entry.delta,12+i*8);});seenStts=true;
    }
    if(type==='stco')for(let i=0;i<body.readUInt32BE(4);i++){
      const at=8+i*4,offset=body.readUInt32BE(at);if(offset<=moov.offset)throw new Error('Unexpected sample offset');body.writeUInt32BE(offset-moov.size,at);
    }
    if(type==='co64')throw new Error('Large MP4 offsets unsupported by prototype');
    return box(type,body);
  }
  const updated=rewrite('moov',moov.body);if(!seenStts)throw new Error('Missing sample timing table');
  const temporary=`${file}.retime`,out=fs.openSync(temporary,'w'),buffer=Buffer.alloc(8*1024*1024);
  try {
    for(const entry of top.filter(b=>b!==moov)) {
      for(let at=0;at<entry.size;) {
        const length=fs.readSync(input,buffer,0,Math.min(buffer.length,entry.size-at),entry.offset+at);
        if(!length)throw new Error('Unexpected EOF while retiming video');
        fs.writeSync(out,buffer,0,length);at+=length;
      }
    }
    fs.writeSync(out,updated);
  } finally {fs.closeSync(out);fs.closeSync(input);}
  fs.renameSync(temporary,file);
}
