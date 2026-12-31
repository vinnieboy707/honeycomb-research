// PURPOSE: Minimal keccak-256 (Ethereum flavour). No dependencies.
// Minimal keccak-256 (Ethereum flavour). No dependencies.
// Used to derive event topic0 and function selectors at runtime, so no
// address/topic constant is guessed from memory.

const MASK = (1n << 64n) - 1n;
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

const RC = [
  '0x0000000000000001', '0x0000000000008082', '0x800000000000808a', '0x8000000080008000',
  '0x000000000000808b', '0x0000000080000001', '0x8000000080008081', '0x8000000000008009',
  '0x000000000000008a', '0x0000000000000088', '0x0000000080008009', '0x000000008000000a',
  '0x000000008000808b', '0x800000000000008b', '0x8000000000008089', '0x8000000000008003',
  '0x8000000000008002', '0x8000000000000080', '0x000000000000800a', '0x800000008000000a',
  '0x8000000080008081', '0x8000000000008080', '0x0000000080000001', '0x8000000080008008',
].map((h) => BigInt(h));

function rotl(x, n) {
  if (n === 0) return x & MASK;
  const b = BigInt(n);
  return ((x << b) | (x >> (64n - b))) & MASK;
}

function permute(A) {
  for (let round = 0; round < 24; round += 1) {
    const C = [0n, 0n, 0n, 0n, 0n];
    for (let x = 0; x < 5; x += 1) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
    for (let x = 0; x < 5; x += 1) {
      const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y += 1) A[x + 5 * y] = (A[x + 5 * y] ^ D) & MASK;
    }
    const B = new Array(25).fill(0n);
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], ROT[x + 5 * y]);
    }
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        A[x + 5 * y] = (B[x + 5 * y] ^ ((~B[((x + 1) % 5) + 5 * y] & MASK) & B[((x + 2) % 5) + 5 * y])) & MASK;
      }
    }
    A[0] = (A[0] ^ RC[round]) & MASK;
  }
}

export function keccak256(input) {
  const data = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  const rate = 136;
  const padLen = rate - (data.length % rate);
  const padded = Buffer.alloc(data.length + padLen);
  data.copy(padded);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;

  const state = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i += 1) state[i] ^= padded.readBigUInt64LE(off + i * 8);
    permute(state);
  }

  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i += 1) out.writeBigUInt64LE(state[i] & MASK, i * 8);
  return `0x${out.toString('hex')}`;
}

export function eventTopic(signature) {
  return keccak256(signature);
}

export function selector(signature) {
  return keccak256(signature).slice(0, 10);
}
