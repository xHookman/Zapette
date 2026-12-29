/*
 * Old-TV channel change: snow, the channel number in green, and a soft hiss
 * (ZapEffect.kt and ZapHiss.kt on Android).
 */
const zapEffect = (() => {
  const SIZE = 256;
  const MIN_MS = 380;
  let tile = null;
  let timer = null;
  let ending = null;
  let since = 0;
  let audio = null;
  let gain = null;

  function makeTile() {
    const c = document.createElement('canvas');
    c.width = c.height = SIZE;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) {
      const scan = y % 2 ? 0.78 : 1;
      const r = Math.random() * 40;
      const streak = r < 1 ? 1.3 : r < 2 ? 0.65 : 1;
      let previous = 128;
      for (let x = 0; x < SIZE; x++) {
        previous = Math.random() * 255 * 0.8 + previous * 0.2;   // slight horizontal smear
        const g = ((previous - 128) * 1.25 + 128) * scan * streak;
        const i = (y * SIZE + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = g;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function draw() {
    const c = $('#snow-canvas');
    const w = c.width = Math.max(1, Math.round(c.clientWidth / 1.4));
    const h = c.height = Math.max(1, Math.round(c.clientHeight / 1.4));
    const ctx = c.getContext('2d');
    const ox = -Math.floor(Math.random() * SIZE);
    const oy = -Math.floor(Math.random() * SIZE);
    for (let y = oy; y < h; y += SIZE) for (let x = ox; x < w; x += SIZE) ctx.drawImage(tile, x, y);
  }

  /** Noise with the colour of a TV loudspeaker (250 Hz – 6 kHz), well under the programme's level. */
  function hiss(on) {
    if (!audio) {
      if (!on) return;
      audio = new AudioContext();
      const buffer = audio.createBuffer(1, audio.sampleRate * 5, audio.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
      const noise = new AudioBufferSourceNode(audio, { buffer, loop: true });
      const low = new BiquadFilterNode(audio, { type: 'lowpass', frequency: 6000 });
      const high = new BiquadFilterNode(audio, { type: 'highpass', frequency: 250 });
      gain = new GainNode(audio, { gain: 0 });
      noise.connect(low).connect(high).connect(gain).connect(audio.destination);
      noise.start();
    }
    if (on) audio.resume();
    const v = $('#video');
    const level = on && !v.muted ? 0.1 * v.volume : 0;
    gain.gain.setTargetAtTime(level, audio.currentTime, 0.003);
    clearTimeout(hiss.sleep);
    if (!on) hiss.sleep = setTimeout(() => audio.suspend(), 500);
  }

  function start(channel) {
    if (!prefs.get('zapEffect')) return;
    clearTimeout(ending);
    since = Date.now();
    $('#snow-number').textContent = two(channel.number || 0);
    $('#snow-name').textContent = channel.label.toUpperCase();
    if (timer) return;
    tile = tile || makeTile();
    $('#snow').hidden = false;
    draw();
    timer = setInterval(draw, 40);
    if (prefs.get('zapSound')) hiss(true);
  }

  function endNow() {
    clearTimeout(ending);
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    $('#snow').hidden = true;
    hiss(false);
  }

  /** With the first picture, but the snow stays at least a short moment. */
  function end() {
    if (!timer) return;
    clearTimeout(ending);
    ending = setTimeout(endNow, Math.max(0, MIN_MS - (Date.now() - since)));
  }

  return { start, end, endNow, active: () => !!timer };
})();
