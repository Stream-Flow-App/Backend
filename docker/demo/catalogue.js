// Invented artists and songs. make.js writes the music itself, note by note, so nobody else has rights to it.
// chords: steps of the scale. seed: the same number always gives the same melody.
const artists = [
  {
    name: 'Luna Vale', username: 'lunavale', colours: ['#1e1b4b', '#7c3aed', '#f0abfc'],
    album: { name: 'Night Windows', description: 'Slow songs for late hours.' },
    songs: [
      { file: 'paper-moons', title: 'Paper Moons', genre: 'Ambient', bpm: 72, root: 57, scale: 'minor', chords: [0, 5, 2, 6], voice: 'soft', drums: 0, seconds: 54, seed: 11 },
      { file: 'last-tram-home', title: 'Last Tram Home', genre: 'Lo-Fi', bpm: 78, root: 60, scale: 'minor', chords: [0, 3, 5, 4], voice: 'keys', drums: 1, seconds: 50, seed: 23 },
      { file: 'glass-harbour', title: 'Glass Harbour', genre: 'Ambient, Lo-Fi', bpm: 68, root: 55, scale: 'major', chords: [0, 4, 5, 3], voice: 'soft', drums: 0, seconds: 57, seed: 37 },
    ],
  },
  {
    name: 'Neon Orchard', username: 'neonorchard', colours: ['#052e16', '#0d9488', '#fde047'],
    album: { name: 'Bright Machines', description: 'Dance music with a melody you can hum.' },
    songs: [
      { file: 'copper-sun', title: 'Copper Sun', genre: 'Electronic', bpm: 122, root: 57, scale: 'minor', chords: [0, 5, 2, 6], voice: 'lead', drums: 2, seconds: 48, seed: 41 },
      { file: 'orchard-lights', title: 'Orchard Lights', genre: 'Electronic, Pop', bpm: 116, root: 60, scale: 'major', chords: [0, 4, 5, 3], voice: 'keys', drums: 2, seconds: 50, seed: 53 },
      { file: 'two-left-shoes', title: 'Two Left Shoes', genre: 'Pop', singer: 'Neon Orchard, Luna Vale', bpm: 108, root: 62, scale: 'major', chords: [5, 3, 0, 4], voice: 'lead', drums: 2, seconds: 45, seed: 67 },
    ],
  },
  {
    name: 'Desert Radio', username: 'desertradio', colours: ['#431407', '#ea580c', '#fef3c7'],
    album: { name: 'Long Road South', description: 'Songs made for driving.' },
    songs: [
      { file: 'dust-and-honey', title: 'Dust and Honey', genre: 'Rock', bpm: 96, root: 52, scale: 'minor', chords: [0, 6, 5, 6], voice: 'lead', drums: 1, seconds: 50, seed: 71 },
      { file: 'kilometre-nine', title: 'Kilometre Nine', genre: 'Rock, Lo-Fi', bpm: 88, root: 57, scale: 'minor', chords: [0, 2, 6, 3], voice: 'keys', drums: 1, seconds: 55, seed: 83 },
      { file: 'morning-static', title: 'Morning Static', genre: 'Hip-Hop', bpm: 90, root: 55, scale: 'minor', chords: [0, 3, 0, 4], voice: 'keys', drums: 2, seconds: 48, seed: 97 },
    ],
  },
];

module.exports = { artists };
