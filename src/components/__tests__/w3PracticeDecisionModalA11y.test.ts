import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const practiceSelectSrc = fs.readFileSync(
  path.resolve(__dirname, '../PracticeSelect.tsx'),
  'utf8'
);

describe('W3-2: PracticeSelect 배정 방식 분기 모달 닫기([×]) 버튼 접근성 레이블 보장', () => {
  it('우측 상단 원형 [×] 닫기 버튼은 aria-label("닫기"/"Close")과 data-testid를 제공해 선점 해제 경로를 접근 가능하게 유지한다', () => {
    const markerIdx = practiceSelectSrc.indexOf('우측 상단 60px 원형 [×] 닫기 버튼');
    expect(markerIdx).toBeGreaterThan(-1);
    const block = practiceSelectSrc.slice(markerIdx, markerIdx + 650);
    expect(block).toContain('handleReleaseAll()');
    expect(block).toContain("aria-label={lang === 'KO' ? '닫기' : 'Close'}");
    expect(block).toContain('data-testid="practice-decision-close-btn"');
  });
});
