// Kiểm chữ ký Ed25519 của Discord HTTP Interactions bằng WebCrypto.
// Chữ ký ký trên chuỗi `timestamp + body` (body thô, chưa parse).

export const SIGNATURE_HEADER = "X-Signature-Ed25519";
export const TIMESTAMP_HEADER = "X-Signature-Timestamp";

function hexToBytes(hex: string, byteLength: number): Uint8Array | null {
  if (hex.length !== byteLength * 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Trả true nếu chữ ký đúng. Mọi đầu vào sai định dạng (kể cả public key) đều trả false.
 * `publicKey` và `signature` là chuỗi hex.
 */
export async function verifyDiscordSignature(input: {
  publicKey: string;
  signature: string | null;
  timestamp: string | null;
  body: string;
}): Promise<boolean> {
  const publicKey = hexToBytes(input.publicKey ?? "", 32);
  const signature = hexToBytes(input.signature ?? "", 64);
  if (!publicKey || !signature || !input.timestamp) return false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      signature,
      new TextEncoder().encode(input.timestamp + input.body),
    );
  } catch {
    return false;
  }
}
