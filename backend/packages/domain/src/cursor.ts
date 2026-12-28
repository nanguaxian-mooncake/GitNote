import { base64UrlDecode, base64UrlEncode } from './id.ts';

export interface CursorPayload {
  v: number;
  o: number;
  k?: string;
  [key: string]: unknown;
}

export function encodeCursor(payload: CursorPayload): string {
  return base64UrlEncode(JSON.stringify(payload));
}

export function decodeCursor(value: string | null | undefined): CursorPayload | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(value));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.o !== 'number' || parsed.o < 0) return null;
    return parsed as CursorPayload;
  } catch {
    return null;
  }
}
