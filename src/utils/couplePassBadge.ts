import { maskDisplayName } from './masking';

export interface CoupleBadgeAssetLike {
  is_couple_shared?: boolean;
  is_co_member_view?: boolean;
  owner_member_name?: string | null;
  co_member_name?: string | null;
}

/**
 * [CP-09] 키오스크(타석 배정·동반자 배정·볼 배급기) 공용 이용권 배지 라벨 생성기.
 * 공용 키오스크 화면 개인정보 보호를 위해 주회원/공동이용자 이름은 항상 maskDisplayName으로 마스킹한다.
 */
export function formatKioskCoupleBadge(
  asset: CoupleBadgeAssetLike | null | undefined,
  lang: 'KO' | 'EN' = 'KO'
): string | null {
  if (!asset || (!asset.is_couple_shared && !asset.is_co_member_view)) {
    return null;
  }
  if (asset.is_co_member_view) {
    const ownerMasked = asset.owner_member_name ? maskDisplayName(asset.owner_member_name) : '';
    if (lang === 'EN') {
      return ownerMasked ? `Shared · Owner ${ownerMasked}` : 'Shared Pass';
    }
    return ownerMasked ? `2인 공용 · 주회원 ${ownerMasked}` : '2인 공용';
  }
  const coMasked = asset.co_member_name ? maskDisplayName(asset.co_member_name) : '';
  if (lang === 'EN') {
    return coMasked ? `Shared · Co ${coMasked}` : 'Shared Pass';
  }
  return coMasked ? `2인 공용 · 공동 ${coMasked}` : '2인 공용';
}
