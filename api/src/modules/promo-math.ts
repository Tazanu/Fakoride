/**
 * The arithmetic of promotions, apart from the database so it can be tested
 * on its own. See promos.ts for the rules.
 */

import crypto from "node:crypto";
import { MIN_TRANSFER_XAF } from "./payments/provider";

/**
 * How much comes off a phone-paid price. She always pays something: the
 * provider will not move less than MIN_TRANSFER_XAF, and a ride that costs
 * nothing is a ride nobody can check was paid.
 */
export function cappedDiscount(payXaf: number, wantedXaf: number): number {
  if (wantedXaf <= 0) return 0;
  return Math.max(0, Math.min(wantedXaf, payXaf - MIN_TRANSFER_XAF));
}

/** No 0/O, 1/I/L: read aloud at a bus stop, or copied off a cracked screen. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

export function newInviteCode(): string {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = "";
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

/** Spaces, dashes and lower case are how people type a code they were told. */
export function normaliseCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

