
const { createFFmpeg, fetchFile } = FFmpeg;  // FFmpeg is now defined globally
const ffmpeg = FFmpeg.createFFmpeg({ log: true });
const audioCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100 * 10, 44100);

const fileInput = document.getElementById('fileInput');
const dropZone = document.getElementById('dropZone');
const processBtn = document.getElementById('processBtn');
const downloadBtn = document.getElementById('downloadBtn');
const procVideo = document.getElementById('procVideo');
const progressEl = document.getElementById('progressbar1');
const status = document.getElementById('status');

let selectedFile = null;

// ------------------ File Selection ------------------
fileInput.addEventListener('change', e => handleFile(e.target.files?.[0]));
dropZone.addEventListener('dragover', e => e.preventDefault());
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  handleFile(e.dataTransfer.files?.[0]);
});

function handleFile(file) {
  if (!file) return;
  selectedFile = file;
  procVideo.src = URL.createObjectURL(file);
  processBtn.disabled = false;
  downloadBtn.classList.add('disabled');
  status.textContent = `Ready: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`;
  progressEl.value = 0;
}

// ------------------ Processing ------------------
processBtn.addEventListener('click', async () => {
  if (!selectedFile) return;
  processBtn.disabled = true;
  await processVideo(selectedFile);
});

async function processVideo(file) {
  if (!ffmpeg.isLoaded()) {
    status.textContent = 'Loading FFmpeg...';
    await ffmpeg.load();
  }

  progressEl.value = 5;
  ffmpeg.FS('writeFile', 'input.mp4', await fetchFile(file));

  // Extract audio
  status.textContent = 'Extracting audio...';
  progressEl.value = 12;
  await ffmpeg.run('-i', 'input.mp4', '-vn', '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '1', 'audio.wav');
  const wavData = ffmpeg.FS('readFile', 'audio.wav').buffer;

  // Decode audio
  status.textContent = 'Decoding audio...';
  progressEl.value = 22;
  const audioBuffer = await audioCtx.decodeAudioData(wavData.slice(0));

  // Noise reduction
  status.textContent = 'Reducing noise...';
  progressEl.value = 30;
  const cleaned = await reduceNoiseTimeDomain(audioBuffer, 0.6, p => {
    progressEl.value = 30 + Math.min(60, Math.floor(p * 60));
  });

  // Encode cleaned WAV
  status.textContent = 'Encoding cleaned audio...';
  progressEl.value = 92;
  const cleanedWav = encodeWAV(cleaned, audioBuffer.sampleRate);

  ffmpeg.FS('writeFile', 'clean.wav', await fetchFile(cleanedWav));

  // Mux back to video
  status.textContent = 'Muxing cleaned audio...';
  await ffmpeg.run('-i', 'input.mp4', '-i', 'clean.wav', '-c:v', 'copy', '-map', '0:v:0', '-map', '1:a:0', '-y', 'output.mp4');
  progressEl.value = 98;

  const outData = ffmpeg.FS('readFile', 'output.mp4');
  const blob = new Blob([outData.buffer], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);

  procVideo.src = url;
  downloadBtn.href = url;
  downloadBtn.classList.remove('disabled');
  status.textContent = 'Done — preview below and download when ready.';
  progressEl.value = 100;
  processBtn.disabled = false;
}

// ------------------ Time-Domain Noise Gate ------------------
async function reduceNoiseTimeDomain(audioBuffer, strength = 0.6, onProgress = () => {}) {
  const sampleRate = audioBuffer.sampleRate;
  const input = audioBuffer.getChannelData(0);
  const N = 2048;
  const hop = 512;
  const frames = Math.floor((input.length - N) / hop) + 1;
  const window = hann(N);

  // Compute RMS
  const rms = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const off = i * hop;
    let energy = 0;
    for (let j = 0; j < N; j++) {
      const v = input[off + j] * window[j];
      energy += v * v;
    }
    rms[i] = Math.sqrt(energy / N);
  }

  // Noise floor
  const rmsCopy = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = rmsCopy[Math.floor(rmsCopy.length * 0.2)] || 1e-6;
  const threshold = noiseFloor * (1 + strength * 4);
  const minGain = 1 - 0.9 * strength;

  const out = new Float32Array(input.length + N);

  for (let i = 0; i < frames; i++) {
    const off = i * hop;
    const frameRms = rms[i];
    let gain = 1.0;
    if (frameRms < threshold) {
      gain = minGain + (frameRms / threshold) * (1 - minGain);
    }
    for (let j = 0; j < N; j++) {
      out[off + j] += (input[off + j] || 0) * window[j] * gain;
    }
    if (i % 50 === 0) onProgress(i / frames);
  }

  onProgress(1.0);

  // Wrap into AudioBuffer
  const ctx = new OfflineAudioContext(1, out.length, sampleRate);
  const buffer = ctx.createBuffer(1, out.length, sampleRate);
  buffer.copyToChannel(out, 0);
  return buffer;
}

// ------------------ Helper Functions ------------------
function hann(N) {
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
  return w;
}

// Simple WAV encoder (16-bit PCM)
function encodeWAV(audioBuffer, sampleRate) {
  const chan = audioBuffer.getChannelData(0);
  const buffer = new ArrayBuffer(44 + chan.length * 2);
  const view = new DataView(buffer);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + chan.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, chan.length * 2, true);

  let offset = 44;
  for (let i = 0; i < chan.length; i++) {
    const s = Math.max(-1, Math.min(1, chan[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([view], { type: 'audio/wav' });
}
