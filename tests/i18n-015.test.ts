import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { zhCN } from '../src/i18n/zh-cn';
import { en015, zh015 } from '../src/i18n/v015';

describe('0.1.5 bilingual i18n parity (TC-S04)', () => {
  it('ensures en015 and zh015 share identical non-empty keys and merge into en / zhCN', () => {
    const enKeys = Object.keys(en015).sort();
    const zhKeys = Object.keys(zh015).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const key of enKeys) {
      expect(en[key as keyof typeof en]?.trim().length).toBeGreaterThan(0);
      expect(zhCN[key as keyof typeof zhCN]?.trim().length).toBeGreaterThan(0);
    }
  });
});
