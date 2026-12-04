// Aukko – korttipakat luetaan tekstitiedostoista (yksi kortti per rivi).
// Kysymyksissä aukko merkitään ___ (enintään kaksi aukkoa).
// sv-*.fi.txt sisältävät ruotsinkielisten korttien suomennokset samassa järjestyksessä (apupyörät).
const fs = require('fs');
const path = require('path');
const lines = f => fs.readFileSync(path.join(__dirname, 'cards', f), 'utf8').split('\n').map(s => s.trim());
const read = f => lines(f).filter(s => s && !s.startsWith('#'));
const uniq = a => [...new Set(a)];
function pairs(src, tr) {
  const a = lines(src).filter(Boolean), b = lines(tr).filter(Boolean), m = new Map();
  if (a.length !== b.length) { console.warn(`Varoitus: ${src} (${a.length}) ja ${tr} (${b.length}) eri pituiset – suomennokset ohitetaan`); return m; }
  a.forEach((s, i) => { if (!s.startsWith('#') && !m.has(s)) m.set(s, b[i]); });
  return m;
}
module.exports = {
  fi: { P: uniq(read('fi-kysymykset.txt')), A: uniq(read('fi-vastaukset.txt')) },
  sv: { P: uniq(read('sv-fragor.txt')), A: uniq(read('sv-svar.txt')) },
  TR: { sv: new Map([...pairs('sv-fragor.txt', 'sv-fragor.fi.txt'), ...pairs('sv-svar.txt', 'sv-svar.fi.txt')]) },
};
