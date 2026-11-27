import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, decryptSecret, encryptSecret, hotp, mfaKey, newRecoveryCodes, otpauthUrl, verifyTotp } from '../src/common/totp';

// RFC 6238 Appendix B (SHA1): secret "12345678901234567890".
const rfcSecret = Buffer.from('12345678901234567890');

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    expect(hotp(rfcSecret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(rfcSecret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(rfcSecret, Math.floor(1234567890 / 30), 8)).toBe('89005924');
    expect(hotp(rfcSecret, Math.floor(2000000000 / 30), 8)).toBe('69279037');
  });
  it('accepts one step of drift, refuses replays and junk', () => {
    const now = 1_795_000_000_000;
    const step = Math.floor(now / 30_000);
    const code = hotp(rfcSecret, step);
    expect(verifyTotp(rfcSecret, code, { nowMs: now })).toBe(step);
    expect(verifyTotp(rfcSecret, hotp(rfcSecret, step - 1), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(rfcSecret, hotp(rfcSecret, step - 2), { nowMs: now })).toBeNull();
    expect(verifyTotp(rfcSecret, code, { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(rfcSecret, '12345', { nowMs: now })).toBeNull();
    expect(verifyTotp(rfcSecret, 'abcdef', { nowMs: now })).toBeNull();
  });
  it('round-trips base32 and builds an otpauth URL', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(otpauthUrl(rfcSecret, 'a@b.test')).toMatch(/^otpauth:\/\/totp\/FlowLedger%3Aa%40b\.test\?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=FlowLedger/);
  });
  it('encrypts secrets with AES-GCM bound to the user', () => {
    const key = mfaKey(undefined, 'x'.repeat(40));
    const stored = encryptSecret(key, rfcSecret, 'user-1');
    expect(stored).not.toContain(base32Encode(rfcSecret));
    expect(decryptSecret(key, stored, 'user-1').equals(rfcSecret)).toBe(true);
    expect(() => decryptSecret(key, stored, 'user-2')).toThrow();
    expect(() => mfaKey(Buffer.alloc(16).toString('base64'), 'x')).toThrow(/32 bytes/);
  });
  it('makes unique recovery codes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  });
});
