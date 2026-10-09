import { spawn, execFileSync } from 'node:child_process';

// One full decode checks corruption and counts decoded frames at the same time.
export async function validateVideo(file, duration) {
  let frames = 0, buffered = '';
  const process = spawn('ffmpeg', ['-v','error','-xerror','-i',file,'-map','0:v:0','-map','0:a:0?','-progress','pipe:1','-stats_period','5','-fps_mode','passthrough','-f','null','-'], {stdio:['ignore','pipe','inherit']});
  process.stdout.setEncoding('utf8');
  process.stdout.on('data', chunk => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0,end).trim(); buffered = buffered.slice(end+1);
      if (line.startsWith('frame=')) frames = Number(line.slice(6));
      if (line.startsWith('out_time_us=')) {
        const seconds = Number(line.slice(12)) / 1e6;
        console.log(`Video validation: ${seconds.toFixed(1)} / ${duration.toFixed(1)}s (${Math.min(100,seconds/duration*100).toFixed(1)}%)`);
      }
    }
  });
  await new Promise((resolve,reject) => {
    process.on('error',reject);
    process.on('close',code => code === 0 ? resolve() : reject(new Error(`Video validation failed with exit code ${code}`)));
  });
  // Header metadata only: do not decode the video a second time with -count_frames.
  const probe = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,codec_type,width,height,r_frame_rate:format=duration,size','-of','json',file], {encoding:'utf8'}));
  const video = probe.streams.find(stream => stream.codec_type === 'video');
  if (!video || !(frames > 0)) throw new Error('Video validation decoded no frames');
  video.nb_read_frames = String(frames);
  return probe;
}

// Reads MP4 headers/sample tables only; never decodes or counts decoded frames.
export function probeVideo(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames:format=duration,size','-of','json',file], {encoding:'utf8'}));
}
