import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const FACE_SELF_ENROLL_PATH = path.resolve(__dirname, '../../components/FaceSelfEnrollModal.tsx');

describe('[W2] FaceSelfEnrollModal 등록중 이탈 동기 Ref 차단 및 cancelFaceCaptureMode 무음 예외 제거', () => {
  const readSource = () => fs.readFileSync(FACE_SELF_ENROLL_PATH, 'utf-8');

  it('handleCloseAction은 isEnrollInFlight뿐 아니라 isSubmittingRef.current도 동기 검사해 등록 직전 이탈을 차단해야 한다', () => {
    const src = readSource();
    const start = src.indexOf('const handleCloseAction = () =>');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('const blockNotice =', start);
    expect(end).toBeGreaterThan(start);
    const slice = src.slice(start, end);

    expect(slice).toContain('isSubmittingRef.current');
  });

  it('CAPTURING 단계 [취소하고 나가기] 버튼은 onCancel 직결 대신 handleCloseAction을 경유해야 한다', () => {
    const src = readSource();
    const cancelTextIdx = src.indexOf('취소하고 나가기');
    expect(cancelTextIdx).toBeGreaterThan(-1);
    const btnStart = src.lastIndexOf('<button', cancelTextIdx);
    const btnSlice = src.slice(btnStart, cancelTextIdx + 20);

    expect(btnSlice).toContain('onClick={handleCloseAction}');
    expect(btnSlice).not.toContain('onClick={onCancel}');
  });

  it('api.cancelFaceCaptureMode 호출에 무음 빈 catch(.catch(() => {}))가 남아있지 않아야 한다', () => {
    const src = readSource();
    expect(src).not.toMatch(/cancelFaceCaptureMode\(\)\.catch\(\(\)\s*=>\s*\{\s*\}\)/);
  });
});
