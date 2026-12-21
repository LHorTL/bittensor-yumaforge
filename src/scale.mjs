/**
 * Zero-dependency Substrate SCALE binary decoder & Bittensor SS58 (prefix 42) encoder
 * for live Bittensor Finney Mainnet & Testnet (`node-subtensor v600`).
 *
 * Works identically in Node.js 20+ and modern browsers (ES Modules, zero external deps).
 */

const RAO_PER_TAO = 1_000_000_000;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const SS58_PREFIX = new TextEncoder().encode('SS58PRE');

/* --- Minimal pure-JS Blake2b-512 (RFC 7693) for valid Bittensor SS58 checksums --- */
const BLAKE2B_IV = new BigUint64Array([
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
]);

const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

const MASK64 = 0xffffffffffffffffn;
const rotr64 = (x, n) => ((x >> n) | ((x << (64n - n)) & MASK64)) & MASK64;

function blake2b512(input) {
  if (input.length > 128) {
    throw new Error(`blake2b512 single-block helper supports <= 128 bytes (got ${input.length})`);
  }
  const h = new BigUint64Array(BLAKE2B_IV);
  h[0] ^= 0x01010040n; // fanout=1, depth=1, outlen=64
  const block = new Uint8Array(128);
  block.set(input.subarray(0, Math.min(input.length, 128)));
  const m = new BigUint64Array(16);
  const dv = new DataView(block.buffer);
  for (let i = 0; i < 16; i++) m[i] = dv.getBigUint64(i * 8, true);

  const v = new BigUint64Array(16);
  for (let i = 0; i < 8; i++) {
    v[i] = h[i];
    v[i + 8] = BLAKE2B_IV[i];
  }
  v[12] ^= BigInt(input.length);
  v[14] ^= MASK64;

  const G = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 63n);
  };

  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r % 10];
    G(0, 4, 8, 12, m[s[0]], m[s[1]]);
    G(1, 5, 9, 13, m[s[2]], m[s[3]]);
    G(2, 6, 10, 14, m[s[4]], m[s[5]]);
    G(3, 7, 11, 15, m[s[6]], m[s[7]]);
    G(0, 5, 10, 15, m[s[8]], m[s[9]]);
    G(1, 6, 11, 12, m[s[10]], m[s[11]]);
    G(2, 7, 8, 13, m[s[12]], m[s[13]]);
    G(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  const out = new Uint8Array(64);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setBigUint64(i * 8, h[i], true);
  return out;
}

function encodeBase58(bytes) {
  let num = 0n;
  for (let i = 0; i < bytes.length; i++) num = (num << 8n) | BigInt(bytes[i]);
  let out = '';
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out = '1' + out;
  return out;
}

export function encodeSs58(pubkey32, prefix = 42) {
  if (!(pubkey32 instanceof Uint8Array) || pubkey32.length !== 32) {
    throw new Error(`encodeSs58 expects 32-byte Uint8Array (got ${pubkey32?.length})`);
  }
  if (!Number.isInteger(prefix) || prefix < 0 || prefix >= 64) {
    throw new Error(`encodeSs58 single-byte prefix must be in [0, 63] (got ${prefix})`);
  }
  const payload = new Uint8Array(33);
  payload[0] = prefix;
  payload.set(pubkey32, 1);
  const hashInput = new Uint8Array(SS58_PREFIX.length + payload.length);
  hashInput.set(SS58_PREFIX, 0);
  hashInput.set(payload, SS58_PREFIX.length);
  const checksum = blake2b512(hashInput);
  const full = new Uint8Array(35);
  full.set(payload, 0);
  full[33] = checksum[0];
  full[34] = checksum[1];
  return encodeBase58(full);
}

export function hexToBytes(hex) {
  const clean = String(hex || '').trim().replace(/^0x/i, '');
  if (clean.length % 2 !== 0 || (clean.length > 0 && !/^[0-9a-fA-F]+$/.test(clean))) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function encodeU16LeHex(val) {
  const n = Number(val) & 0xffff;
  const lo = (n & 0xff).toString(16).padStart(2, '0');
  const hi = ((n >> 8) & 0xff).toString(16).padStart(2, '0');
  return '0x' + lo + hi;
}

export class ScaleReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = 0;
  }

  remaining() {
    return this.bytes.length - this.offset;
  }

  ensure(n) {
    if (n < 0 || this.offset + n > this.bytes.length) {
      throw new Error(`SCALE EOF: needed ${n} bytes at offset ${this.offset}/${this.bytes.length}`);
    }
  }

  u8() {
    this.ensure(1);
    return this.bytes[this.offset++];
  }

  bool() {
    const b = this.u8();
    if (b !== 0 && b !== 1) throw new Error(`Invalid SCALE bool byte ${b} at offset ${this.offset - 1}`);
    return b === 1;
  }

  u16() {
    this.ensure(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u32() {
    this.ensure(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  u64() {
    this.ensure(8);
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return v;
  }

  u128() {
    const lo = this.u64();
    const hi = this.u64();
    return (hi << 64n) | lo;
  }

  i128() {
    const u = this.u128();
    return u >= (1n << 127n) ? u - (1n << 128n) : u;
  }

  i96f32() {
    const raw = this.i128();
    return Number(raw) / 4294967296; // 2^32
  }

  fixedBytes(len) {
    this.ensure(len);
    const s = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return s;
  }

  compactBigInt() {
    const b0 = this.u8();
    const mode = b0 & 0x03;
    if (mode === 0) return BigInt(b0 >> 2);
    if (mode === 1) {
      const b1 = this.u8();
      return BigInt((b0 | (b1 << 8)) >>> 2);
    }
    if (mode === 2) {
      const b1 = this.u8();
      const b2 = this.u8();
      const b3 = this.u8();
      const v = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 2;
      return BigInt(v);
    }
    const numBytes = (b0 >> 2) + 4;
    let res = 0n;
    for (let i = 0; i < numBytes; i++) {
      res |= BigInt(this.u8()) << BigInt(i * 8);
    }
    return res;
  }

  compactNum() {
    return Number(this.compactBigInt());
  }

  vec(fn) {
    const len = this.compactNum();
    if (len > this.remaining()) {
      throw new Error(`SCALE Vec length ${len} exceeds remaining ${this.remaining()} bytes`);
    }
    const arr = new Array(len);
    for (let i = 0; i < len; i++) arr[i] = fn();
    return arr;
  }

  option(fn) {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 1) return fn();
    throw new Error(`Invalid SCALE Option tag ${tag} at offset ${this.offset - 1}`);
  }

  bytesVec() {
    const len = this.compactNum();
    return this.fixedBytes(len);
  }

  utf8Vec() {
    return new TextDecoder('utf-8', { fatal: false }).decode(this.bytesVec());
  }

  compactU8String() {
    const len = this.compactNum();
    const arr = new Uint8Array(len);
    for (let i = 0; i < len; i++) arr[i] = this.compactNum() & 0xff;
    return new TextDecoder('utf-8', { fatal: false }).decode(arr);
  }

  accountId() {
    return encodeSs58(this.fixedBytes(32), 42);
  }
}

function readSubnetIdentityV3(r) {
  return {
    subnetName: r.utf8Vec(),
    githubRepo: r.utf8Vec(),
    subnetContact: r.utf8Vec(),
    subnetUrl: r.utf8Vec(),
    discord: r.utf8Vec(),
    description: r.utf8Vec(),
    logoUrl: r.utf8Vec(),
    additional: r.utf8Vec(),
  };
}

function readAxonInfo(r) {
  return {
    block: Number(r.u64()),
    version: r.u32(),
    ip: r.u128().toString(),
    port: r.u16(),
    ipType: r.u8(),
    protocol: r.u8(),
    placeholder1: r.u8(),
    placeholder2: r.u8(),
  };
}

function readPrometheusInfo(r) {
  return {
    block: Number(r.u64()),
    version: r.u32(),
    ip: r.u128().toString(),
    port: r.u16(),
    ipType: r.u8(),
  };
}

function readDynamicInfoItem(r) {
  const netuid = r.compactNum();
  const ownerHotkey = r.accountId();
  const ownerColdkey = r.accountId();
  const name = r.compactU8String();
  const symbol = r.compactU8String();
  const tempo = r.compactNum();
  const lastStep = Number(r.compactBigInt());
  const blocksSinceLastStep = Number(r.compactBigInt());
  const emission = Number(r.compactBigInt());
  const alphaInRao = r.compactBigInt();
  const alphaOutRao = r.compactBigInt();
  const taoInRao = r.compactBigInt();
  const alphaOutEmissionRao = r.compactBigInt();
  const alphaInEmissionRao = r.compactBigInt();
  const taoInEmissionRao = r.compactBigInt();
  const pendingAlphaEmissionRao = r.compactBigInt();
  const pendingRootEmissionRao = r.compactBigInt();
  const subnetVolumeRao = r.compactBigInt();
  const networkRegisteredAt = Number(r.compactBigInt());
  const identity = r.option(() => readSubnetIdentityV3(r));
  const movingPrice = r.i96f32();

  const taoIn = Number(taoInRao) / RAO_PER_TAO;
  const alphaIn = Number(alphaInRao) / RAO_PER_TAO;
  const alphaOut = Number(alphaOutRao) / RAO_PER_TAO;
  const spotPriceTao = alphaIn > 0 ? taoIn / alphaIn : 0;
  const taoInEmissionPerBlock = Number(taoInEmissionRao) / RAO_PER_TAO;

  return {
    netuid,
    name: identity?.subnetName || name || `Subnet ${netuid}`,
    symbol: symbol || `α${netuid}`,
    ownerHotkey,
    ownerColdkey,
    tempo,
    lastStep,
    blocksSinceLastStep,
    emission,
    taoIn,
    alphaIn,
    alphaOut,
    spotPriceTao,
    movingPrice,
    taoInEmissionPerBlock,
    alphaOutEmissionPerBlock: Number(alphaOutEmissionRao) / RAO_PER_TAO,
    alphaInEmissionPerBlock: Number(alphaInEmissionRao) / RAO_PER_TAO,
    pendingAlphaEmission: Number(pendingAlphaEmissionRao) / RAO_PER_TAO,
    subnetVolumeTao: Number(subnetVolumeRao) / RAO_PER_TAO,
    networkRegisteredAt,
    githubRepo: identity?.githubRepo || '',
    subnetUrl: identity?.subnetUrl || '',
    description: identity?.description || '',
  };
}

export function decodeAllDynamicInfo(hex) {
  const r = new ScaleReader(hexToBytes(hex));
  const items = r.vec(() => r.option(() => readDynamicInfoItem(r))).filter(Boolean);
  return { items, bytesRead: r.offset, bytesTotal: r.bytes.length };
}

export function decodeNeurons(hex) {
  const r = new ScaleReader(hexToBytes(hex));
  const neurons = r.vec(() => {
    const hotkey = r.accountId();
    const coldkey = r.accountId();
    const uid = r.compactNum();
    const netuid = r.compactNum();
    const active = r.bool();
    const axon = readAxonInfo(r);
    const prometheus = readPrometheusInfo(r);
    const stakes = r.vec(() => [r.accountId(), Number(r.compactBigInt()) / RAO_PER_TAO]);
    const rank = r.compactNum() / 65535;
    const emission = Number(r.compactBigInt()) / RAO_PER_TAO;
    const incentive = r.compactNum() / 65535;
    const consensus = r.compactNum() / 65535;
    const trust = r.compactNum() / 65535;
    const validatorTrust = r.compactNum() / 65535;
    const dividends = r.compactNum() / 65535;
    const lastUpdate = Number(r.compactBigInt());
    const validatorPermit = r.bool();
    const weights = r.vec(() => [r.compactNum(), r.compactNum()]);
    const bonds = r.vec(() => [r.compactNum(), r.compactNum()]);
    const pruningScore = r.compactNum() / 65535;
    const totalStake = stakes.reduce((acc, [, s]) => acc + s, 0);

    return {
      uid,
      netuid,
      hotkey,
      coldkey,
      active,
      validatorPermit,
      totalStake,
      stakerCount: stakes.length,
      rank,
      emission,
      incentive,
      consensus,
      trust,
      validatorTrust,
      dividends,
      lastUpdate,
      pruningScore,
      axonPort: axon.port,
      prometheusPort: prometheus.port,
      weights,
      bonds,
    };
  });
  return { neurons, bytesRead: r.offset, bytesTotal: r.bytes.length };
}
