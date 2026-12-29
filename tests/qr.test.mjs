import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { qrMatrix, qrSvg } from '../web/qr.js';

test('links of every length become a QR code', () => {
  // Hashes of matrices that zxing-cpp decoded back to the same text. After changing qr.js, decode again
  // and print new hashes with QR_PRINT=1.
  const text = (n) => 'https://mac.tail0000.ts.net:7543/t/'.padEnd(n, 'a1b2c3d4e5f6');
  const expected = JSON.parse(process.env.QR_PRINT ? '{}' : EXPECTED);
  const seen = {};
  for (const n of [15, 40, 70, 100, 130, 150, 190, 230, 270]) {
    const grid = qrMatrix(n === 15 ? '192.168.1.2:7544' : text(n));
    seen[n] = grid.length + ':' + createHash('sha256').update(grid.flat().join('')).digest('hex').slice(0, 16);
  }
  if (process.env.QR_PRINT) console.log(JSON.stringify(seen));
  else assert.deepEqual(seen, expected);
  assert.equal(qrMatrix(text(280)), null);
  assert.match(qrSvg('x', 'code'), /^<svg viewBox="0 0 21 21"/);
});
const EXPECTED = '{"15":"21:b35ff3387be01873","40":"29:037b6015ce687ae3","70":"33:4dd17a615e03b821","100":"37:b7496d9dd5bd8a28","130":"41:d3494fd7778dc357","150":"45:925269ab99a7d7da","190":"49:a8b888db8a987b10","230":"53:0d6d4c32d9d313d3","270":"57:134e51e417c2f3cb"}';
