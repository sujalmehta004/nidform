'use strict';

// ISO/IEC 18004 QR Code generator (Byte mode, ECC Level M, Versions 1..12)
// Outputs crisp inline SVG without external dependencies or network requests.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function polyMul(p, q) {
  const out = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < q.length; j++) {
      out[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return out;
}

function getRsGeneratorPoly(ecCount) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    poly = polyMul(poly, new Uint8Array([1, GF_EXP[i]]));
  }
  return poly;
}

function computeRsRemainder(dataBytes, ecCount) {
  const gen = getRsGeneratorPoly(ecCount);
  const res = new Uint8Array(dataBytes.length + ecCount);
  res.set(dataBytes, 0);
  for (let i = 0; i < dataBytes.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(dataBytes.length);
}

// Level M EC tables for Versions 1..12:
// [version, totalDataBytes, ecBytesPerBlock, g1Blocks, g1DataBytes, g2Blocks, g2DataBytes]
const LEVEL_M_VERSIONS = [
  [1, 16, 10, 1, 16, 0, 0],
  [2, 28, 16, 1, 28, 0, 0],
  [3, 44, 26, 1, 44, 0, 0],
  [4, 64, 18, 2, 32, 0, 0],
  [5, 86, 24, 2, 43, 0, 0],
  [6, 108, 16, 4, 27, 0, 0],
  [7, 124, 18, 4, 31, 0, 0],
  [8, 154, 22, 2, 38, 2, 39],
  [9, 182, 22, 3, 36, 2, 37],
  [10, 216, 26, 4, 43, 1, 44],
  [11, 254, 30, 1, 50, 4, 51],
  [12, 290, 22, 6, 36, 2, 37],
];

const ALIGNMENT_POSITIONS = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
};

// Precomputed 18-bit Golay version info strings for versions 7..12
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
  11: 0x0bbf6,
  12: 0x0c762,
};

function getFormatBitsLevelM(maskPattern) {
  // Error correction indicator for M is 0b00; 5-bit data = (0b00 << 3) | maskPattern
  const data = maskPattern & 0x07;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function chooseVersionForByteLength(byteLen) {
  for (const spec of LEVEL_M_VERSIONS) {
    const version = spec[0];
    const totalDataBytes = spec[1];
    const headerBits = 4 + (version >= 10 ? 16 : 8);
    const totalBits = totalDataBytes * 8;
    if (headerBits + byteLen * 8 <= totalBits) {
      return spec;
    }
  }
  throw new Error(`QR payload too long (${byteLen} bytes) for Version 12 Level M`);
}

function encodeDataCodewords(bytes, spec) {
  const [version, totalDataBytes] = spec;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator 0100 = Byte mode
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const maxBits = totalDataBytes * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    out.push(b);
  }
  let padIdx = 0;
  while (out.length < totalDataBytes) {
    out.push(padIdx % 2 === 0 ? 0xec : 0x11);
    padIdx += 1;
  }
  return new Uint8Array(out);
}

function interleaveBlocks(dataBytes, spec) {
  const [, , ecPerBlock, g1Blocks, g1DataBytes, g2Blocks, g2DataBytes] = spec;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let b = 0; b < g1Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + g1DataBytes);
    offset += g1DataBytes;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }
  for (let b = 0; b < g2Blocks; b++) {
    const slice = dataBytes.slice(offset, offset + g2DataBytes);
    offset += g2DataBytes;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }

  const result = [];
  const maxDataLen = Math.max(g1DataBytes, g2DataBytes);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      result.push(blk[i]);
    }
  }
  return new Uint8Array(result);
}

function buildMatrixSkeleton(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  const placeFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setModule(rr, cc, inOuter && (isBorder || isCore));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT_POSITIONS[version] || [];
  for (const rCenter of centers) {
    for (const cCenter of centers) {
      const overlapsFinder =
        (rCenter <= 8 && cCenter <= 8) ||
        (rCenter <= 8 && cCenter >= size - 9) ||
        (rCenter >= size - 9 && cCenter <= 8);
      if (overlapsFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setModule(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setModule(6, i, i % 2 === 0);
    if (!reserved[i][6]) setModule(i, 6, i % 2 === 0);
  }

  // Dark module
  setModule(size - 8, 8, true);

  // Reserve format info zones
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
  }
  for (let i = 0; i < 7; i++) {
    reserved[size - 1 - i][8] = 1;
  }

  // Version info for versions >= 7
  const verBits = VERSION_INFO_BITS[version];
  if (verBits) {
    for (let i = 0; i < 18; i++) {
      const bit = (verBits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setModule(a, b, bit);
      setModule(b, a, bit);
    }
  }

  return { size, modules, reserved };
}

function maskBit(maskPattern, r, c) {
  switch (maskPattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMaskAndFormat(skeleton, codewords, maskPattern) {
  const size = skeleton.size;
  const modules = skeleton.modules.map((row) => new Uint8Array(row));
  const reserved = skeleton.reserved;

  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const cc = col - dx;
        if (reserved[row][cc]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          const byteVal = codewords[bitIndex >> 3];
          bit = (byteVal >> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[row][cc] = bit ^ (maskBit(maskPattern, row, cc) ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const fmt = getFormatBitsLevelM(maskPattern);
  for (let i = 0; i < 6; i++) {
    const bit = (fmt >> i) & 1;
    modules[8][i] = bit;
    modules[size - 1 - i][8] = bit;
  }
  modules[8][7] = (fmt >> 6) & 1;
  modules[size - 7][8] = (fmt >> 6) & 1;
  modules[8][8] = (fmt >> 7) & 1;
  modules[8][size - 8] = (fmt >> 7) & 1;
  modules[7][8] = (fmt >> 8) & 1;
  modules[8][size - 7] = (fmt >> 8) & 1;
  for (let i = 9; i < 15; i++) {
    const bit = (fmt >> i) & 1;
    modules[14 - i][8] = bit;
    modules[8][size - 15 + i] = bit;
  }

  return modules;
}

function evaluatePenalty(modules) {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < size; r++) {
    let runRow = 1;
    let runCol = 1;
    for (let i = 1; i < size; i++) {
      if (modules[r][i] === modules[r][i - 1]) runRow += 1;
      else {
        if (runRow >= 5) penalty += 3 + (runRow - 5);
        runRow = 1;
      }
      if (modules[i][r] === modules[i - 1][r]) runCol += 1;
      else {
        if (runCol >= 5) penalty += 3 + (runCol - 5);
        runCol = 1;
      }
    }
    if (runRow >= 5) penalty += 3 + (runRow - 5);
    if (runCol >= 5) penalty += 3 + (runCol - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: 1:1:3:1:1 finder-like pattern with 4 light modules on either side
  const checkPattern11 = (getVal) => {
    for (let i = 0; i <= size - 11; i++) {
      const a = getVal(i), b = getVal(i + 1), c = getVal(i + 2), d = getVal(i + 3),
        e = getVal(i + 4), f = getVal(i + 5), g = getVal(i + 6), h = getVal(i + 7),
        k = getVal(i + 8), l = getVal(i + 9), m = getVal(i + 10);
      if (
        (a && !b && c && d && e && !f && g && !h && !k && !l && !m) ||
        (!a && !b && !c && !d && e && !f && g && h && k && !l && m)
      ) {
        penalty += 40;
      }
    }
  };
  for (let idx = 0; idx < size; idx++) {
    checkPattern11((k) => modules[idx][k]);
    checkPattern11((k) => modules[k][idx]);
  }

  // Rule 4: dark module ratio deviation from 50%
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) darkCount += modules[r][c];
  }
  const pct = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8');
  const spec = chooseVersionForByteLength(bytes.length);
  const dataBytes = encodeDataCodewords(bytes, spec);
  const finalCodewords = interleaveBlocks(dataBytes, spec);
  const skeleton = buildMatrixSkeleton(spec[0]);

  let bestMatrix = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(skeleton, finalCodewords, mask);
    const score = evaluatePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = candidate;
    }
  }
  return { version: spec[0], size: skeleton.size, matrix: bestMatrix };
}

function generateQrSvg(text, options = {}) {
  const {
    size = 240,
    darkColor = '#0b2c30',
    lightColor = '#ffffff',
    quietZone = 3,
    ariaLabel = 'Verification QR Code',
  } = options;
  const { size: moduleCount, matrix } = encodeQrMatrix(text);
  const total = moduleCount + quietZone * 2;
  const paths = [];

  for (let r = 0; r < moduleCount; r++) {
    let runStart = -1;
    for (let c = 0; c <= moduleCount; c++) {
      const dark = c < moduleCount && matrix[r][c] === 1;
      if (dark && runStart < 0) {
        runStart = c;
      } else if (!dark && runStart >= 0) {
        paths.push(`M${runStart + quietZone},${r + quietZone}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="${ariaLabel}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${paths.join('')}" fill="${darkColor}"/></svg>`;
}

module.exports = {
  encodeQrMatrix,
  generateQrSvg,
  computeRsRemainder,
};

