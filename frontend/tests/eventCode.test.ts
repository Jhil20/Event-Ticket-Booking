import {
  EVENT_CODE_PATTERN,
  generateUniqueEventCode,
  resetGeneratedEventCodesForTest,
} from '../src/utils/eventCode';

describe('eventCode utility', () => {
  beforeEach(() => {
    resetGeneratedEventCodesForTest();
  });

  it('generates codes matching ENC-XXXXXX uppercase alphanumeric format', () => {
    const code = generateUniqueEventCode();
    expect(code).toMatch(EVENT_CODE_PATTERN);
    expect(code).toMatch(/^ENC-[A-Z0-9]{6}$/);
  });

  it('never returns duplicate codes across consecutive invocations', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 60; i += 1) {
      generated.add(generateUniqueEventCode());
    }
    expect(generated.size).toBe(60);
  });

  it('skips collisions present in existingCodes', () => {
    let callCount = 0;
    const deterministicIndex = (alphabetLength: number): number => {
      callCount += 1;
      // First 6 calls yield index 0 -> produces first candidate; subsequent calls yield index 1
      return (callCount <= 6 ? 0 : 1) % alphabetLength;
    };

    const first = generateUniqueEventCode([], deterministicIndex);
    resetGeneratedEventCodesForTest();
    callCount = 0;

    const second = generateUniqueEventCode([first], deterministicIndex);
    expect(second).not.toBe(first);
    expect(second).toMatch(EVENT_CODE_PATTERN);
  });
});
