export function bytes(...values) {
  return Uint8Array.of(...values);
}

export function textBytes(value) {
  return new TextEncoder().encode(value);
}

export function file(name, size) {
  return { name, size };
}
