import { describe, expect, it } from 'vitest';
import { formatPersonName } from './dicom-name';

describe('formatPersonName', () => {
  it('reads Ideographic group when Alphabetic group is empty (=孙业德=)', () => {
    expect(formatPersonName('=孙业德=')).toBe('孙业德');
    expect(formatPersonName('=李桂英')).toBe('李桂英');
  });

  it('prefers Alphabetic group when non-empty and formats ^ components', () => {
    expect(formatPersonName('ZHANG^SAN=张三=')).toBe('ZHANG SAN');
    expect(formatPersonName('DOE^JOHN^M^^')).toBe('DOE JOHN M');
  });

  it('returns empty string for null, undefined, or empty groups', () => {
    expect(formatPersonName(null)).toBe('');
    expect(formatPersonName(undefined)).toBe('');
    expect(formatPersonName('')).toBe('');
    expect(formatPersonName('^^=^^=')).toBe('');
  });
});
