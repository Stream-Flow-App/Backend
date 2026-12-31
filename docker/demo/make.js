// Writes the demo songs, covers and artist pictures: node make.js <folder>. Needs ffmpeg.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const { artists } = require('./catalogue');

const RATE = 44100;
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const out = path.resolve(process.argv[2]);
for (const kind of ['audio', 'profiles']) fs.mkdirSync(path.join(out, kind), { recursive: true });

/** Random numbers that are the same on every run. */
const dice = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hertz = (note) => 440 * 2 ** ((note - 69) / 12);

// Each voice is a few sine waves above the note: [multiple, loudness]
const VOICES = {
  soft: { parts: [[1, 1], [2, 0.18], [3, 0.05]], attack: 0.09, fall: 1.6 },
  keys: { parts: [[1, 1], [2, 0.4], [3, 0.12], [5, 0.04]], attack: 0.006, fall: 3.2 },
  lead: { parts: [[1, 1], [2, 0.45], [3, 0.3], [4, 0.14], [5, 0.1]], attack: 0.012, fall: 2.2 },
};

function song({ bpm, root, scale, chords, voice, drums, seconds, seed }) {
  const left = new Float32Array(seconds * RATE);
  const right = new Float32Array(seconds * RATE);
  const random = dice(seed);
  const beat = 60 / bpm;
  const step = (n) => root + SCALES[scale][((n % 7) + 7) % 7] + 12 * Math.floor(n / 7);

  const put = (at, length, loud, side, wave) => {
    const from = Math.round(at * RATE);
    for (let i = 0; i < length * RATE && from + i < left.length; i++) {
      const value = loud * wave(i / RATE);
      left[from + i] += value * (1 - Math.max(0, side));
      right[from + i] += value * (1 + Math.min(0, side));
    }
  };
  const note = (at, length, pitch, loud, side, { parts, attack, fall }) => {
    const f = 2 * Math.PI * hertz(pitch);
    put(at, length, loud, side, (t) => parts.reduce((sum, [n, k]) => sum + k * Math.sin(f * n * t), 0)
      * Math.min(1, t / attack) * Math.exp((-fall * t) / length) * Math.min(1, (length - t) / 0.03));
  };
  const kick = (at) => put(at, 0.25, 0.5, 0, (t) => Math.sin(2 * Math.PI * (48 * t + 5 * (1 - Math.exp(-28 * t)))) * Math.exp(-14 * t));
  const noise = (at, length, loud, side) => { let last = 0; put(at, length, loud, side, (t) => { const now = random() * 2 - 1; const high = now - last; last = now; return high * Math.exp((-6 * t) / length); }); };

  const bar = beat * 4;
  const bars = Math.ceil(seconds / bar);
  // One melody of two bars, played again with small changes, is easier to remember than new notes all the time
  const motif = Array.from({ length: 16 }, () => ({ on: random() < 0.62, move: [0, 2, 4, 5, 7, 9][Math.floor(random() * 6)] }));
  for (let b = 0; b < bars; b++) {
    const at = b * bar;
    const chord = chords[b % chords.length];
    const full = b >= 2 && b < bars - 2;
    for (const [i, third] of [0, 2, 4].entries()) note(at, bar + 0.4, step(chord + third), 0.075, (i - 1) * 0.5, { parts: [[1, 1], [1.004, 0.7], [2, 0.12]], attack: 0.5, fall: 0.7 });
    for (const [when, length] of drums === 2 ? [[0, 0.9], [1.5, 0.5], [2, 0.9], [3.5, 0.5]] : [[0, 1.8], [2.5, 1.2]]) note(at + when * beat, length * beat, step(chord) - 24, 0.2, 0, { parts: [[1, 1], [2, 0.35], [3, 0.1]], attack: 0.01, fall: 1.4 });
    if (full) {
      for (let i = 0; i < 8; i++) {
        const { on, move } = motif[(b % 2) * 8 + i];
        if (!on || (b % 4 === 3 && i > 5)) continue;
        const pitch = step(chord + move) + (voice === 'lead' ? 0 : 12);
        const when = at + (i + (drums === 1 && i % 2 ? 0.14 : 0)) * beat / 2;
        note(when, beat * 0.95, pitch, 0.13, i % 2 ? 0.25 : -0.25, VOICES[voice]);
        note(when + beat * 0.75, beat * 0.9, pitch, 0.04, i % 2 ? -0.6 : 0.6, VOICES[voice]); // the echo
      }
    }
    if (drums && b >= 1 && b < bars - 1) {
      for (const when of drums === 2 ? [0, 1, 2, 3] : [0, 2.5]) kick(at + when * beat);
      for (const when of [1, 3]) noise(at + when * beat, 0.16, 0.13, 0);
      for (let i = 0; i < 8; i++) noise(at + i * beat / 2, 0.04, i % 2 ? 0.05 : 0.03, 0.3);
    }
  }

  let top = 0;
  for (let i = 0; i < left.length; i++) top = Math.max(top, Math.abs(left[i]), Math.abs(right[i]));
  const sound = Buffer.alloc(left.length * 4);
  for (let i = 0; i < left.length; i++) {
    const fade = Math.min(1, i / RATE, (left.length - i) / RATE / 3) * (0.8 / top) * 32767;
    sound.writeInt16LE(Math.round(left[i] * fade), i * 4);
    sound.writeInt16LE(Math.round(right[i] * fade), i * 4 + 2);
  }
  return sound;
}

/** Circles and waves in the colours of the artist, another arrangement for every seed. */
function picture([dark, main, light], seed) {
  const random = dice(seed);
  const between = (a, b) => Math.round(a + random() * (b - a));
  const x = between(180, 420);
  const y = between(170, 330);
  const waves = Array.from({ length: 5 }, (_, i) => {
    const top = 330 + i * 52;
    const swing = between(20, 60) * (i % 2 ? 1 : -1);
    return `<path d="M0 ${top}C150 ${top + swing} 300 ${top - swing} 450 ${top}S600 ${top + swing} 600 ${top}V600H0Z" fill="${dark}" fill-opacity="${0.25 + i * 0.12}"/>`;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="${random().toFixed(2)}" y2="1"><stop offset="0" stop-color="${dark}"/><stop offset="1" stop-color="${main}"/></linearGradient></defs>
    <rect width="600" height="600" fill="url(#g)"/><circle cx="${x}" cy="${y}" r="${between(80, 130)}" fill="${light}"/><circle cx="${x}" cy="${y}" r="${between(150, 210)}" fill="none" stroke="${light}" stroke-opacity=".35" stroke-width="3"/><circle cx="${between(40, 560)}" cy="${between(60, 260)}" r="${between(14, 34)}" fill="${light}" fill-opacity=".6"/>${waves}</svg>`);
}

(async () => {
  for (const { username, colours, songs } of artists) {
    await sharp(picture(colours, username.length * 101)).resize(400).webp({ quality: 82 }).toFile(path.join(out, 'profiles', `demo-${username}.webp`));
    for (const one of songs) {
      const done = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', RATE, '-ac', '2', '-i', 'pipe:0', '-b:a', '128k', path.join(out, 'audio', `demo-${one.file}.mp3`)].map(String), { input: song(one), stdio: ['pipe', 'inherit', 'inherit'] });
      if (done.status) throw new Error(`ffmpeg could not write ${one.file}`);
      await sharp(picture(colours, one.seed)).webp({ quality: 82 }).toFile(path.join(out, 'audio', `demo-${one.file}.webp`));
    }
  }
})();
