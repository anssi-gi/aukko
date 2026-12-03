// Aukko – korttipakat luetaan tekstitiedostoista (yksi kortti per rivi).
// Kysymyksissä aukko merkitään ___ (enintään kaksi aukkoa).
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, 'cards', f), 'utf8')
  .split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
const uniq = a => [...new Set(a)];
module.exports = {
  fi: { P: uniq(read('fi-kysymykset.txt')), A: uniq(read('fi-vastaukset.txt')) },
  sv: { P: uniq(read('sv-fragor.txt')), A: uniq(read('sv-svar.txt')) },
};
