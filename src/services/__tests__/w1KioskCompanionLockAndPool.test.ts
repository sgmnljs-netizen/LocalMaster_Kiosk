import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import * as companionMod from '../../components/CompanionSetupModal';

describe('[W1-04] Kiosk companion phantom bay lock release & missing public daily pass Pre-VAN block', () => {
  it('exports validateCompanionDailyProductAvailability and blocks DAILY targets lacking a real public prodCd', () => {
    const validator = (companionMod as Record<string, unknown>)
      .validateCompanionDailyProductAvailability as
      | ((targets: companionMod.CompanionTargetItem[], hasPublicDaily: boolean, lang?: 'KO' | 'EN') => string | null)
      | undefined;
    expect(typeof validator).toBe('function');

    // No public daily product & target has DAILY with undefined prodCd -> must block
    const err = validator?.(
      [
        {
          bayNo: 1,
          isLeader: true,
          isGuest: false,
          ticketType: 'MEMBERSHIP',
          memberItemId: 10,
          memberNo: 'M001',
          durationMin: 60,
          price: 0,
        },
        {
          bayNo: 2,
          isLeader: false,
          isGuest: true,
          ticketType: 'DAILY',
          durationMin: 60,
          price: 15000,
          prodCd: undefined,
        },
      ],
      false,
      'KO'
    );
    expect(err).toBeTruthy();
    expect(err).toContain('일일');

    // All MEMBERSHIP targets -> allowed even when store has no public daily pass
    const okMembershipOnly = validator?.(
      [
        {
          bayNo: 1,
          isLeader: true,
          isGuest: false,
          ticketType: 'MEMBERSHIP',
          memberItemId: 10,
          memberNo: 'M001',
          durationMin: 60,
          price: 0,
        },
      ],
      false,
      'KO'
    );
    expect(okMembershipOnly).toBeNull();

    // Public daily product loaded with real prodCd -> allowed
    const okPublicDaily = validator?.(
      [
        {
          bayNo: 2,
          isLeader: false,
          isGuest: true,
          ticketType: 'DAILY',
          durationMin: 60,
          price: 18000,
          prodCd: 'PROD_DAILY_60',
        },
      ],
      true,
      'KO'
    );
    expect(okPublicDaily).toBeNull();
  });

  it('KioskApp handleCompanionConfirm releases preoccupied bays on max_assignable_min and closing (<10m) rejections', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    const fnStart = appSrc.indexOf('const handleCompanionConfirm = async');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = appSrc.indexOf('const handleProductSelected = async', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnSlice = appSrc.slice(fnStart, fnEnd);

    // Check max_assignable_min rejection block releases bays
    const maxMinIdx = fnSlice.indexOf('tDur > bObj.max_assignable_min');
    expect(maxMinIdx).toBeGreaterThan(-1);
    const maxMinReturnIdx = fnSlice.indexOf('return;', maxMinIdx);
    const maxMinBlock = fnSlice.slice(maxMinIdx, maxMinReturnIdx + 7);
    expect(maxMinBlock).toContain('releaseBays(');
    expect(maxMinBlock).toContain("setStep('PRACTICE_SELECT')");

    // Check maxUserMin < 10 rejection block releases bays
    const closeMinIdx = fnSlice.indexOf('if (maxUserMin < 10)');
    expect(closeMinIdx).toBeGreaterThan(-1);
    const closeMinReturnIdx = fnSlice.indexOf('return;', closeMinIdx);
    const closeMinBlock = fnSlice.slice(closeMinIdx, closeMinReturnIdx + 7);
    expect(closeMinBlock).toContain('releaseBays(');
    expect(closeMinBlock).toContain("setStep('PRACTICE_SELECT')");
  });
});
