import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

describe('[W1-07] SelfServiceExtendFlow sequence race guard and exception recovery', () => {
  it('guards fetchEligibility with eligibilityReqSeqRef and try/catch/finally, and catches unexpected rejections in handleApply', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../components/SelfServiceExtendFlow.tsx'),
      'utf-8'
    );

    expect(src).toContain('eligibilityReqSeqRef');

    const fetchStart = src.indexOf('const fetchEligibility = useCallback');
    const applyStart = src.indexOf('const handleApply = async', fetchStart);
    expect(fetchStart).toBeGreaterThan(-1);
    expect(applyStart).toBeGreaterThan(fetchStart);

    const fetchSlice = src.slice(fetchStart, applyStart);
    expect(fetchSlice).toContain('++eligibilityReqSeqRef.current');
    expect(fetchSlice).toContain('eligibilityReqSeqRef.current !== reqSeq');
    expect(fetchSlice).toContain('catch');
    expect(fetchSlice).toContain('finally');

    const applyEnd = src.indexOf('const maskedName =', applyStart);
    expect(applyEnd).toBeGreaterThan(applyStart);
    const applySlice = src.slice(applyStart, applyEnd);
    expect(applySlice).toContain('catch');
    expect(applySlice).toContain('setSubmitError(');
  });
});
