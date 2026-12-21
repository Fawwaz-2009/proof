import { STACK } from "../../../../identity.ts";

/**
 * What an agent key looks like, shared by the backend that mints and
 * checks keys and by the CLI, which refuses anything else before sending
 * it. Shaped for secret scanners, the way GitHub's tokens are:
 *
 * - a distinctive prefix, so a leaked key is recognisable as this app's;
 * - 256 random bits in base62, one word that a double-click selects whole;
 * - a CRC32 of those characters, in base62, so a scanner can tell a real
 *   key from a lookalike without asking anyone, and the backend turns
 *   away a mistyped key without a query.
 *
 * The prefix is the stack name, `STACK` in identity.ts, so it can never
 * strand a key: STACK is set once at clone time, a product rename
 * (APP_NAME, APP_SLUG) leaves it alone, and renaming it makes a new stack
 * with an empty database, where no issued key survives anyway.
 */

/**
 * The key prefix for a stack name: its letters and digits in lowercase,
 * each run of anything else as one "_", then "_ak_". `Proof` makes
 * `proof_ak_`.
 */
export const agentKeyPrefixFor = (stack: string) => {
  const name = stack
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  if (name === "") throw new Error(`The stack name "${stack}" has no letters or digits to start an agent key with.`);
  return `${name}_ak_`;
};

export const AgentKeyPrefix = agentKeyPrefixFor(STACK);

const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** 62^43 > 2^256: 43 characters hold 32 bytes. */
const bodyLength = 43;
/** 62^6 > 2^32: 6 characters hold a CRC32. */
const checksumLength = 6;

export const AgentKeyLength = AgentKeyPrefix.length + bodyLength + checksumLength;

const base62 = (value: bigint, length: number) => {
  let text = "";
  for (let digit = 0; digit < length; digit++) {
    text = alphabet[Number(value % 62n)] + text;
    value /= 62n;
  }
  return text;
};

const crcTable = Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

/** CRC-32 (IEEE), the checksum zlib and GitHub's tokens use. */
const crc32 = (text: string) => {
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const checksum = (body: string) => base62(BigInt(crc32(body)), checksumLength);

/** A key from 32 random bytes: the prefix, the bytes in base62, and their checksum. */
export const formatAgentKey = (bytes: Uint8Array) => {
  if (bytes.length !== 32) throw new Error("An agent key is made from exactly 32 random bytes.");
  const body = base62(
    bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n),
    bodyLength,
  );
  return AgentKeyPrefix + body + checksum(body);
};

const shape = new RegExp(`^${AgentKeyPrefix}[0-9A-Za-z]{${bodyLength + checksumLength}}$`);

/** True for a string shaped like a key whose checksum holds: anything else cannot be one. */
export const isWellFormedAgentKey = (key: string) =>
  shape.test(key) && key.slice(-checksumLength) === checksum(key.slice(AgentKeyPrefix.length, AgentKeyPrefix.length + bodyLength));
