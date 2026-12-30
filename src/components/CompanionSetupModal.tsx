import React, { useState, useEffect } from 'react';
import { UserPlus, Timer, X, AlertCircle, UserCheck, ArrowRight, CreditCard } from 'lucide-react';
import { api, Member, MemberAsset, Bay, isPeriodMembershipAsset } from '../services/api';
import { getKioskSettings } from '../stores/kioskSettings';
import { TimeMaster } from '../utils/timeMaster';
import { maskDisplayName, maskHp } from '../utils/masking';
import { formatKioskCoupleBadge } from '../utils/couplePassBadge';
import { parseNullableFloorNumber } from '../utils/floorUtils';
import {
  extractKioskProductCooldownMin,
  isKioskChannelProduct,
  isKioskTargetGroupExclusiveProduct,
  normalizeYmdDigits,
} from '../utils/kioskPurchaseEligibility';
import { checkIfKioskDailyProduct, evaluateDailyPassEligibility } from '../utils/kioskProductSpecSummary';
import { isKioskShortgameDailyOnlyProduct } from '../utils/kioskShortgameUtils';
import type { Product } from '../services/api';

/**
 * [B-02] 동반자 타석 기본 일일권 후보 필터:
 * 비회원·일반회원 동반자 슬롯에 대상 단체 전용 상품이나 숏게임 단독 일일권이 배정되어
 * VAN 결제 후 403 거절되는 사고를 차단하기 위해 공용 타석 일일권만 선별한다.
 */
export function filterCompanionDefaultDailyProducts(prods: Product[]): Product[] {
  return prods.filter(
    (p) =>
      isKioskChannelProduct(p) &&
      checkIfKioskDailyProduct(p) &&
      !isKioskTargetGroupExclusiveProduct(p) &&
      !isKioskShortgameDailyOnlyProduct(p) &&
      extractKioskProductCooldownMin(p) <= 0
  );
}

/**
 * Why(W1-04): 대상 단체 전용·숏게임 단독 상품을 제외한 공용 타석 일일권이 매장에 0건일 때
 * 하드코딩 기본가(15,000원)·미지정 prodCd(undefined)로 실물 VAN 결제에 진입하는 사고를 Fail-Closed 차단한다.
 */
export function validateCompanionDailyProductAvailability(
  targets: ReadonlyArray<CompanionTargetItem>,
  hasPublicDailyProduct: boolean,
  lang: 'KO' | 'EN' = 'KO'
): string | null {
  const hasMissingDailyProd = targets.some((t) => t.ticketType === 'DAILY' && !t.prodCd);
  if (!hasPublicDailyProduct && hasMissingDailyProd) {
    return lang === 'KO'
      ? '키오스크에서 결제 가능한 공용 일일 타석권 상품이 없어 동반자 일일권 결제를 진행할 수 없습니다. 회원권을 선택하거나 카운터에 문의해 주세요.'
      : 'No public daily pass is available for companion checkout. Please use a membership or contact the front desk.';
  }
  return null;
}

export interface CompanionTargetItem {
  bayNo: number;
  isLeader: boolean;
  memberNo?: string;
  memberName?: string;
  hp?: string;
  isGuest: boolean;
  ticketType: 'MEMBERSHIP' | 'DAILY';
  memberItemId?: number;
  ticketName?: string;
  durationMin: number;
  price: number;
  prodCd?: string;
  vatYn?: string;
  businessUnitType?: string;
  businessMerchantId?: string;
  proId?: string | number;
  isTargetGroupExclusive?: boolean;
}

interface CompanionSetupModalProps {
  selectedBayNos: number[];
  bays: Bay[];
  leaderMember: Member;
  lang: 'KO' | 'EN';
  selectedDurationMin?: number;
  defaultDailyPrice?: number;
  onConfirm: (targets: CompanionTargetItem[]) => void;
  onCancel: () => void;
}

const NON_ASSIGNABLE_ASSET_STATUSES = new Set([
  'PAUSED',
  'HOLD',
  'SUSPENDED',
  'EXPIRED',
  'CANCEL',
  'CANCELED',
  'CANCELLED',
  'CNL',
  'REFUND',
  'REFUNDED',
  'CONVERTED',
  'REVOKED',
  'EXHAUSTED',
  'INACTIVE',
  'STOP',
  'CLOSED',
]);

const NON_BAY_PASS_TYPES = new Set(['LESSON', 'LOCKER', 'RENTAL', 'PAR3', 'FNB']);

/**
 * [CP-03] 동반자 복수 타석 배정 최종 확정 전(일일권 카드결제 진입 이전) 이용권 사용 무결성 검증기.
 * - 2인 공용(부부/가족) 이용권(PERIOD/COUNT/TIME 불문)은 주회원·공동이용자 동시 2석 이상 사용 불가
 * - 서로 다른 2명 이상의 회원이 동일한 memberItemId를 동시 선택한 경우도 동시 사용 차단
 * - 시간권 잔여분 초과, 기간권 중복 사용, 횟수권 잔여횟수 초과 차단
 */
export const validateCompanionTicketUsage = (
  targets: CompanionTargetItem[],
  allKnownAssets: MemberAsset[]
): string | null => {
  const usageByItemId = new Map<number, number>();
  const requestedMinByItemId = new Map<number, number>();
  const memberNosByItemId = new Map<number, Set<string>>();

  for (const t of targets) {
    if (t.ticketType === 'MEMBERSHIP') {
      if (!t.memberItemId || !t.memberNo) {
        return `${t.bayNo}번 타석의 회원 인증 또는 유효 이용권이 확인되지 않았습니다. 회원 조회 후 이용하거나 일일 타석권을 선택해 주세요.`;
      }
      usageByItemId.set(t.memberItemId, (usageByItemId.get(t.memberItemId) || 0) + 1);
      requestedMinByItemId.set(
        t.memberItemId,
        (requestedMinByItemId.get(t.memberItemId) || 0) + Math.max(0, Number(t.durationMin || 0))
      );
      const memberSet = memberNosByItemId.get(t.memberItemId) || new Set<string>();
      memberSet.add(String(t.memberNo).trim());
      memberNosByItemId.set(t.memberItemId, memberSet);
    }
  }

  for (const [itemId, usedCount] of usageByItemId.entries()) {
    const matchedAsset = allKnownAssets.find(
      (a) => Number(a.member_item_id || a.id) === itemId
    );
    const distinctMembers = memberNosByItemId.get(itemId);
    const isCoupleOrShared = Boolean(
      matchedAsset?.is_couple_shared ||
        matchedAsset?.is_co_member_view ||
        (distinctMembers && distinctMembers.size > 1)
    );
    if (usedCount > 1 && isCoupleOrShared) {
      return '2인 공용 이용권은 주회원과 공동이용자가 동시 배정할 수 없습니다. 동반자 타석은 별도 이용권 또는 일일 타석권을 선택해 주세요.';
    }
    if (!matchedAsset) {
      if (usedCount > 1) {
        // Why(M-03): 동일 이용권 ID를 2석 이상에 선택했으나 보유 자산 메타가 매칭되지 않으면
        // 공용·기간권 중복·잔여 초과 검증을 건너뛰는 Fail-Open 우회를 차단한다.
        return '선택한 이용권 정보를 확인할 수 없어 복수 타석 동시 배정이 차단되었습니다. 이용권을 다시 선택해 주세요.';
      }
      continue;
    }
    const logicType = String(matchedAsset.logic_type || matchedAsset.pass_type || '').toUpperCase();
    if (logicType === 'TIME') {
      const remMin = Number(matchedAsset.remain_min ?? matchedAsset.remain_cnt ?? matchedAsset.rem_count ?? 0);
      const totalRequestedMin = requestedMinByItemId.get(itemId) || 0;
      if (remMin <= 0 || totalRequestedMin > remMin) {
        return `보유하신 시간권의 잔여 시간(${remMin}분)보다 많은 시간(${totalRequestedMin}분)을 차감할 수 없습니다.`;
      }
    }
    if (usedCount > 1) {
      const remCnt = Number(matchedAsset.rem_count ?? matchedAsset.remain_cnt ?? 0);
      if ((logicType === 'PERIOD' || logicType === 'MEMBERSHIP' || logicType === 'MEMBERSHIP_PERIOD') && remCnt <= 0) {
        return '기간제 정기 회원권은 1인 1타석만 배정 가능합니다. 동반자 타석은 횟수권 또는 일일 타석권을 선택해 주세요.';
      }
      if (logicType !== 'TIME' && remCnt > 0 && usedCount > remCnt) {
        return `보유하신 이용권의 잔여 횟수(${remCnt}회)보다 많은 타석(${usedCount}석)에 적용할 수 없습니다.`;
      }
    }
  }

  return null;
};

export const filterCompanionAssignableAssets = (
  assets: MemberAsset[] = [],
  targetZoneCodeInput?: string | null,
  todayYmdInput?: string,
  targetFloorInput?: number | string | null
): MemberAsset[] => {
  const targetZoneCode = (targetZoneCodeInput || 'BAY').toUpperCase();
  const todayDigits = normalizeYmdDigits(todayYmdInput || TimeMaster.getKstYmd(TimeMaster.getSyncedDate()));
  const targetFloorNo = parseNullableFloorNumber(targetFloorInput);
  return assets.filter((a) => {
    if (a.is_assignable === false) return false;
    const rawStatus = String(a.status_cd || a.status || '').trim().toUpperCase();
    if (rawStatus && NON_ASSIGNABLE_ASSET_STATUSES.has(rawStatus)) return false;
    const startDigits = normalizeYmdDigits(a.start_date || a.start_dt);
    if (todayDigits && startDigits && startDigits > todayDigits) return false;
    const endDigits = normalizeYmdDigits(a.end_date || a.end_dt || a.expiry_date);
    if (todayDigits && endDigits && endDigits < todayDigits) return false;
    const logicType = (a.logic_type || 'PERIOD').toUpperCase();
    if (logicType === 'COUNT' || logicType === 'COUPON') {
      const cnt = a.remain_cnt ?? a.rem_count ?? 0;
      if (cnt <= 0) return false;
    } else if (logicType === 'TIME') {
      const remMin = a.remain_min ?? a.remain_cnt ?? a.rem_count ?? 0;
      if (remMin <= 0) return false;
    } else if (a.remain_days !== undefined && a.remain_days !== null && a.remain_days < 0) {
      return false;
    }
    if (targetFloorNo !== null && Array.isArray(a.allowed_floors) && a.allowed_floors.length > 0) {
      const allowedFloorNums = a.allowed_floors
        .map((f) => parseNullableFloorNumber(f))
        .filter((n): n is number => n !== null);
      if (allowedFloorNums.length > 0 && !allowedFloorNums.includes(targetFloorNo)) {
        return false;
      }
    }
    if (!a.allowed_categories || a.allowed_categories.length === 0) {
      const passTypeUpper = String(a.pass_type || '').trim().toUpperCase();
      if (targetZoneCode === 'BAY') {
        if (NON_BAY_PASS_TYPES.has(passTypeUpper) || NON_BAY_PASS_TYPES.has(logicType)) {
          return false;
        }
        const labelUpper = `${a.item_name || ''} ${a.prod_nm || ''}`.toUpperCase();
        if (
          labelUpper.includes('락카') ||
          labelUpper.includes('라카') ||
          labelUpper.includes('LOCKER') ||
          labelUpper.includes('레슨') ||
          labelUpper.includes('LESSON') ||
          labelUpper.includes('대여') ||
          labelUpper.includes('RENTAL')
        ) {
          return false;
        }
      }
      return true;
    }
    const allowedUpper = a.allowed_categories.map((c: string) => String(c).toUpperCase());
    return allowedUpper.includes(targetZoneCode);
  });
};

export const getAssignableAssets = (
  member?: Member | null,
  bay?: Bay | null,
  isQrSessionRestricted = false
) => {
  const bayFloor = bay?.floor_no ?? bay?.floor;
  const qrRestricted =
    (isQrSessionRestricted || member?.auth_channel === 'QR') &&
    getKioskSettings().qrCouponOnlyMode !== false;
  const sourceAssets = qrRestricted
    ? (member?.assets || []).filter((a) => !isPeriodMembershipAsset(a))
    : (member?.assets || []);
  return filterCompanionAssignableAssets(sourceAssets, bay?.zone_code, undefined, bayFloor);
};

const getFirstAssignableAsset = (
  member?: Member | null,
  bay?: Bay | null,
  isQrSessionRestricted = false
) => {
  return getAssignableAssets(member, bay, isQrSessionRestricted)[0];
};

const resolveAssetTicketName = (
  asset?: (Partial<MemberAsset> & { product_nm?: string }) | null
): string => {
  return asset?.product_nm || asset?.item_name || asset?.prod_nm || '정기 회원권 / 잔여 횟수 차감';
};

export const CompanionSetupModal: React.FC<CompanionSetupModalProps> = ({
  selectedBayNos,
  bays = [],
  leaderMember,
  lang,
  selectedDurationMin = 60,
  defaultDailyPrice,
  onConfirm,
  onCancel
}) => {
  const [activeBayIdx, setActiveBayIdx] = useState<number>(0);
  const [countdown, setCountdown] = useState<number>(120); // 120초 락 확장
  const [searchHp, setSearchHp] = useState<string>('');
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string>('');
  const [companionCandidates, setCompanionCandidates] = useState<Member[]>([]);
  const [dailyPrice, setDailyPrice] = useState<number>(defaultDailyPrice || 15000);
  const [dailyProdCd, setDailyProdCd] = useState<string | undefined>(undefined);
  const [dailyVatYn, setDailyVatYn] = useState<string>('Y');
  const [dailyBusinessMeta, setDailyBusinessMeta] = useState<{
    businessUnitType: string;
    businessMerchantId: string;
    proId?: string | number;
  }>({
    businessUnitType: 'MAIN',
    businessMerchantId: 'MAIN',
    proId: undefined,
  });
  const [productsLoaded, setProductsLoaded] = useState<boolean>(false);
  const [hasPublicDailyProduct, setHasPublicDailyProduct] = useState<boolean>(false);
  const [companionMembers, setCompanionMembers] = useState<Record<number, Member>>({});
  const isSubmittingRef = React.useRef<boolean>(false);
  const searchSeqRef = React.useRef<number>(0);
  const activeBayIdxRef = React.useRef<number>(activeBayIdx);
  activeBayIdxRef.current = activeBayIdx;

  const isLeaderQrRestricted =
    leaderMember?.auth_channel === 'QR' && getKioskSettings().qrCouponOnlyMode !== false;

  // 🛡️ [BUG-P02 Fix] selectedDurationMin이 0으로 전달되더라도 대표자 유효 이용권 시간 또는 60분으로 안전 폴백
  const leaderFirstBay = bays.find(b => b.bay_no === selectedBayNos[0]);
  const leaderDefaultAsset = getFirstAssignableAsset(leaderMember, leaderFirstBay, isLeaderQrRestricted);
  const effectiveDurationMin =
    selectedDurationMin && selectedDurationMin > 0
      ? selectedDurationMin
      : Number(leaderDefaultAsset?.duration_min) > 0
        ? Number(leaderDefaultAsset?.duration_min)
        : 60;
  const [dailyDurationMin, setDailyDurationMin] = useState<number>(effectiveDurationMin);
  // Why(SF-H06/SF-M05): 동반자 회원 검색(getMemberByHp) 진행 중 api.getProducts()가 완료될 때
  // 구 렌더 클로저의 dailyProdCd=undefined/구 단가(15000)/구 메타가 슬롯을 덮어쓰지 않도록 최신 Ref로 동기화한다.
  const dailyMetaRef = React.useRef({
    dailyPrice,
    dailyProdCd,
    dailyVatYn,
    dailyDurationMin,
    dailyBusinessMeta,
  });
  dailyMetaRef.current = {
    dailyPrice,
    dailyProdCd,
    dailyVatYn,
    dailyDurationMin,
    dailyBusinessMeta,
  };

  // 각 타석별 배정 설정 상태
  const [targets, setTargets] = useState<CompanionTargetItem[]>(() => {
    const initialDailyPrice = defaultDailyPrice || 15000;
    return selectedBayNos.map((bayNo, idx) => {
      const targetBay = bays.find(b => b.bay_no === bayNo);
      if (idx === 0) {
        // 대표자 타석
        const validAsset = getFirstAssignableAsset(leaderMember, targetBay, isLeaderQrRestricted);
        const assetDur = Number(validAsset?.duration_min);
        const durMin = assetDur > 0 ? assetDur : effectiveDurationMin;
        const parsedId = validAsset ? Number(validAsset.member_item_id || validAsset.id) : undefined;
        return {
          bayNo,
          isLeader: true,
          memberNo: leaderMember.member_no,
          memberName: leaderMember.member_name,
          hp: leaderMember.hp,
          isGuest: false,
          ticketType: validAsset && parsedId ? 'MEMBERSHIP' : 'DAILY',
          memberItemId: validAsset && parsedId ? parsedId : undefined,
          ticketName: validAsset && parsedId ? resolveAssetTicketName(validAsset) : `일일 타석권 ${durMin}분`,
          durationMin: durMin,
          price: validAsset && parsedId ? 0 : initialDailyPrice
        };
      } else {
        // 동반자 타석 (디폴트: 비회원 일일권, 대표자와 동일 시간 상속)
        return {
          bayNo,
          isLeader: false,
          memberName: `동반자 ${idx}`,
          hp: '',
          isGuest: true,
          ticketType: 'DAILY',
          ticketName: `일일 타석권 ${effectiveDurationMin}분`,
          durationMin: effectiveDurationMin,
          price: initialDailyPrice
        };
      }
    });
  });

  // 백엔드 일일권 상품 단가 및 상품코드 동적 조회 (현재 시각·선택 타석 구역 적격 일일권 최우선 매칭)
  useEffect(() => {
    let mounted = true;
    api.getProducts().then((prods) => {
      if (!mounted || !Array.isArray(prods)) return;
      const dailyProds = filterCompanionDefaultDailyProducts(prods);
      const refBay =
        bays.find((b) => b.bay_no === selectedBayNos[1]) ||
        bays.find((b) => b.bay_no === selectedBayNos[0]) ||
        null;
      const nowSynced = TimeMaster.getSyncedDate();
      const eligibleDailyProds = dailyProds.filter(
        (p) => evaluateDailyPassEligibility(p, { selectedBay: refBay, now: nowSynced }).eligible
      );
      const candidatePool = eligibleDailyProds.length > 0 ? eligibleDailyProds : dailyProds;
      const matched =
        candidatePool.find((p) => Number(p.duration_min) === Number(effectiveDurationMin)) || candidatePool[0];
      const resolvedPrice = Number(matched?.sale_price || matched?.standard_price || defaultDailyPrice || 0);
      const matchedDur = Number(matched?.duration_min) > 0 ? Number(matched?.duration_min) : effectiveDurationMin;
      const resolvedProdCd = matched?.prod_cd || undefined;
      const resolvedVatYn = matched?.vat_yn || 'Y';
      const resolvedUnitType = matched?.business_unit_type || 'MAIN';
      const resolvedMerchantId = matched?.business_merchant_id || 'MAIN';
      const resolvedProId = matched?.pro_id ?? undefined;
      const resolvedIsTargetGroupExclusive = isKioskTargetGroupExclusiveProduct(matched);
      if (resolvedProdCd) {
        setDailyProdCd(resolvedProdCd);
        setHasPublicDailyProduct(true);
      } else {
        setHasPublicDailyProduct(false);
      }
      setDailyVatYn(resolvedVatYn);
      setDailyDurationMin(matchedDur);
      setDailyBusinessMeta({
        businessUnitType: resolvedUnitType,
        businessMerchantId: resolvedMerchantId,
        proId: resolvedProId,
      });
      if (resolvedPrice > 0) {
        setDailyPrice(resolvedPrice);
      }
      dailyMetaRef.current = {
        dailyPrice: resolvedPrice > 0 ? resolvedPrice : dailyMetaRef.current.dailyPrice,
        dailyProdCd: resolvedProdCd ?? dailyMetaRef.current.dailyProdCd,
        dailyVatYn: resolvedVatYn,
        dailyDurationMin: matchedDur,
        dailyBusinessMeta: {
          businessUnitType: resolvedUnitType,
          businessMerchantId: resolvedMerchantId,
          proId: resolvedProId,
        },
      };
      if (resolvedPrice > 0) {
        setTargets((prev) =>
          prev.map((t) =>
            t.ticketType === 'DAILY'
              ? {
                  ...t,
                  price: resolvedPrice,
                  prodCd: resolvedProdCd,
                  vatYn: resolvedVatYn,
                  businessUnitType: resolvedUnitType,
                  businessMerchantId: resolvedMerchantId,
                  proId: resolvedProId,
                  isTargetGroupExclusive: resolvedIsTargetGroupExclusive,
                  durationMin: matchedDur,
                  ticketName: `일일 타석권 ${matchedDur}분`,
                }
              : t
          )
        );
      }
    }).catch((err) => {
      console.warn('[CompanionSetupModal] Failed to load daily products:', err);
    }).finally(() => {
      if (mounted) {
        setProductsLoaded(true);
      }
    });
    return () => {
      mounted = false;
    };
  }, [effectiveDurationMin, defaultDailyPrice]);

  const hasAutoCancelledRef = React.useRef(false);

  // 120초 타이머 및 30초 주기 Heartbeat 락 갱신 (state updater 내부 부작용 제거)
  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    // 30초마다 preoccupyBays Heartbeat 백그라운드 갱신 (BUG-P08: false 반환 감지 보강)
    const hbInterval = setInterval(() => {
      api.preoccupyBays(selectedBayNos)
        .then(ok => {
          if (!ok) {
            setSearchError(lang === 'KO' ? '네트워크 지연 또는 시간 초과로 일부 타석의 선점 락이 만료되었습니다. 다시 선택해 주세요.' : 'Teebox lock expired. Please re-select.');
          }
        })
        .catch(err => {
          console.error('Heartbeat lock extension failed:', err);
          setSearchError(lang === 'KO' ? '네트워크 상태 불안정으로 선점 락 갱신이 지연되고 있습니다.' : 'Network unstable. Lock extension delayed.');
        });
    }, 30000);

    return () => {
      clearInterval(timer);
      clearInterval(hbInterval);
    };
  }, [selectedBayNos, lang]);

  useEffect(() => {
    if (countdown <= 0 && !hasAutoCancelledRef.current) {
      hasAutoCancelledRef.current = true;
      onCancel();
    }
  }, [countdown, onCancel]);

  // 특정 타석의 설정 값 업데이트
  const updateTarget = (idx: number, patch: Partial<CompanionTargetItem>) => {
    setTargets(prev => {
      const next = [...prev];
      next[idx] = { ...next[idx], ...patch };
      return next;
    });
  };

  // 동반자 회원 검색 (010- 자동 고정 + 뒷 8자리 필수 입력 및 409 중복 후보 대응)
  const extractCompanionSuffix8 = (raw: string): string => {
    const d = raw.replace(/[^0-9]/g, '');
    return d.startsWith('010') ? d.slice(3, 11) : d.slice(0, 8);
  };

  const formatCompanionHpDisplay = (raw: string): string => {
    const suffix = extractCompanionSuffix8(raw);
    if (!suffix) return '';
    if (suffix.length <= 4) return `010-${suffix}`;
    return `010-${suffix.slice(0, 4)}-${suffix.slice(4, 8)}`;
  };

  const targetsRef = React.useRef(targets);
  targetsRef.current = targets;

  const applyResolvedCompanionMember = (member: Member, targetIdx: number) => {
    const latestTargets = targetsRef.current;
    const latestDaily = dailyMetaRef.current;
    const slotBayNo = latestTargets[targetIdx]?.bayNo;
    const targetBay = bays.find(b => b.bay_no === slotBayNo);
    if (slotBayNo !== undefined) {
      setCompanionMembers(prev => ({ ...prev, [slotBayNo]: member }));
    }
    const memberHpClean = (member.hp || '').replace(/[^0-9]/g, '');
    const alreadyAssignedSlot = latestTargets.find(
      (t, i) =>
        i !== targetIdx &&
        (t.memberNo === member.member_no ||
          (!t.memberNo && memberHpClean && (t.hp || '').replace(/[^0-9]/g, '') === memberHpClean))
    );
    const validAsset = getFirstAssignableAsset(member, targetBay, isLeaderQrRestricted);
    const parsedId = validAsset ? Number(validAsset.member_item_id || validAsset.id) : undefined;
    const assetLogic = String(validAsset?.logic_type || validAsset?.pass_type || '').toUpperCase();
    const assetRemCnt = Number(validAsset?.rem_count ?? validAsset?.remain_cnt ?? 0);
    const isCountAsset = (assetLogic === 'COUNT' || assetLogic === 'COUPON') || assetRemCnt > 0;

    // 동일 회원이 이미 다른 슬롯에 등록되어 있고 횟수권 다회 보유자가 아닌 경우 회원권 중복 차감 차단
    const usedCountForSameAsset = parsedId
      ? latestTargets.filter((t, i) => i !== targetIdx && t.ticketType === 'MEMBERSHIP' && t.memberItemId === parsedId).length
      : 0;
    const canUseMembership = Boolean(
      validAsset &&
      parsedId &&
      (!alreadyAssignedSlot || (isCountAsset && assetRemCnt > usedCountForSameAsset))
    );
    const companionAssetDur = Number(validAsset?.duration_min);
    const resolvedCompanionDur =
      canUseMembership && companionAssetDur > 0 ? companionAssetDur : latestDaily.dailyDurationMin;

    updateTarget(targetIdx, {
      isGuest: false,
      memberNo: member.member_no,
      memberName: member.member_name,
      hp: member.hp,
      ticketType: canUseMembership ? 'MEMBERSHIP' : 'DAILY',
      memberItemId: canUseMembership ? parsedId : undefined,
      ticketName: canUseMembership && validAsset ? resolveAssetTicketName(validAsset) : `일일 타석권 ${resolvedCompanionDur}분`,
      durationMin: resolvedCompanionDur,
      price: canUseMembership ? 0 : latestDaily.dailyPrice,
      prodCd: canUseMembership ? undefined : latestDaily.dailyProdCd,
      vatYn: canUseMembership ? undefined : latestDaily.dailyVatYn,
      businessUnitType: canUseMembership ? undefined : latestDaily.dailyBusinessMeta.businessUnitType,
      businessMerchantId: canUseMembership ? undefined : latestDaily.dailyBusinessMeta.businessMerchantId,
      proId: canUseMembership ? undefined : latestDaily.dailyBusinessMeta.proId,
    });
    if (alreadyAssignedSlot && !canUseMembership) {
      setSearchError(lang === 'KO' ? '이미 다른 타석에 선택된 회원권이므로 일일 타석권 결제로 자동 설정되었습니다.' : 'Membership already used in another slot; set to Daily Pass.');
    }
    setCompanionCandidates([]);
    setSearchHp('');
  };

  const handleSelectCompanionCandidate = async (candidate: Member) => {
    if (searchLoading) return;
    const reqSeq = ++searchSeqRef.current;
    const targetIdx = activeBayIdxRef.current;
    setSearchError('');
    setSearchLoading(true);
    try {
      const fullMember = await api.getMember(candidate.member_no);
      if (searchSeqRef.current !== reqSeq || activeBayIdxRef.current !== targetIdx) return;
      applyResolvedCompanionMember(fullMember || candidate, targetIdx);
    } catch (err: unknown) {
      if (searchSeqRef.current !== reqSeq) return;
      setSearchError(err instanceof Error && err.message ? err.message : '동반 회원 선택 처리 중 오류가 발생했습니다.');
    } finally {
      if (searchSeqRef.current === reqSeq) {
        setSearchLoading(false);
      }
    }
  };

  const handleSearchCompanion = async () => {
    const suffix8 = extractCompanionSuffix8(searchHp);
    if (suffix8.length < 8) {
      setSearchError(
        lang === 'KO'
          ? '휴대폰 번호 뒷 8자리(010 제외)를 모두 입력해주세요.'
          : 'Enter full 8-digit phone number (without 010).'
      );
      return;
    }
    const cleanHp = `010${suffix8}`;
    const reqSeq = ++searchSeqRef.current;
    const targetIdx = activeBayIdxRef.current;
    setSearchError('');
    setCompanionCandidates([]);
    setSearchLoading(true);

    try {
      const member = await api.getMemberByHp(cleanHp);
      if (searchSeqRef.current !== reqSeq || activeBayIdxRef.current !== targetIdx) return;
      if (member) {
        applyResolvedCompanionMember(member, targetIdx);
      } else {
        setSearchError(lang === 'KO' ? '일치하는 회원을 찾을 수 없습니다. 번호를 다시 확인하거나 비회원으로 진행해주세요.' : 'Member not found.');
      }
    } catch (err: unknown) {
      if (searchSeqRef.current !== reqSeq) return;
      const lookupErr = err as {
        message?: string;
        inactive?: boolean;
        duplicate?: boolean;
        status?: number;
        candidates?: Member[];
        response?: { data?: { candidates?: Member[] } };
      } | null;
      if (lookupErr?.inactive || lookupErr?.status === 403) {
        setSearchError(lookupErr?.message || '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다.');
      } else if (lookupErr?.duplicate || lookupErr?.status === 409) {
        const cands = lookupErr?.candidates || lookupErr?.response?.data?.candidates;
        if (Array.isArray(cands) && cands.length > 0) {
          setCompanionCandidates(cands);
          setSearchError('동일 번호로 등록된 가족/다중 회원이 있습니다. 아래에서 동반 회원을 선택해 주세요.');
        } else {
          setSearchError(lookupErr?.message || '동일한 번호를 사용하는 회원이 2명 이상 존재합니다.');
        }
      } else {
        setSearchError(lookupErr?.message || (lang === 'KO' ? '회원 검색 중 오류가 발생했습니다.' : 'Failed to search member.'));
      }
    } finally {
      if (searchSeqRef.current === reqSeq) {
        setSearchLoading(false);
      }
    }
  };

  // 최종 확정 전 슬롯 무결성 검증
  const handleConfirmAll = () => {
    // Why(SF-H06): 더블탭 중복 제출 및 일일권 상품 카탈로그(prodCd/단가/TID메타) 로드 완료 전 성급한 결제 진입 차단
    if (isSubmittingRef.current) return;
    const hasDailyTarget = targets.some((t) => t.ticketType === 'DAILY');
    if (hasDailyTarget && !productsLoaded) {
      setSearchError(lang === 'KO' ? '매장 일일권 상품 정보를 불러오는 중입니다. 잠시 후 다시 눌러 주세요.' : 'Loading daily pass pricing. Please wait.');
      return;
    }

    const dailyAvailError = validateCompanionDailyProductAvailability(
      targets,
      hasPublicDailyProduct,
      lang
    );
    if (dailyAvailError) {
      setSearchError(dailyAvailError);
      return;
    }

    // 대표자 및 동반자 자산과 대조하여 2인 공용 동시 사용, 기간권 중복 사용, 시간권 잔여분 초과, 횟수권 초과 사용 검증
    const allKnownAssets = [
      ...(leaderMember.assets || []),
      ...Object.values(companionMembers).flatMap(m => m?.assets || [])
    ];
    const validationError = validateCompanionTicketUsage(targets, allKnownAssets);
    if (validationError) {
      setSearchError(validationError);
      return;
    }

    isSubmittingRef.current = true;
    try {
      onConfirm(targets);
    } catch (err) {
      isSubmittingRef.current = false;
      throw err;
    }
  };

  const currentTarget = targets[activeBayIdx];
  const currentSlotMember = currentTarget
    ? (currentTarget.isLeader ? leaderMember : companionMembers[currentTarget.bayNo])
    : undefined;
  const currentSlotBay = currentTarget
    ? bays.find(b => b.bay_no === currentTarget.bayNo)
    : undefined;
  const currentAssignableAssets = getAssignableAssets(currentSlotMember, currentSlotBay, isLeaderQrRestricted);
  const selectedAsset = currentAssignableAssets.find(
    a => Number(a.member_item_id || a.id) === Number(currentTarget?.memberItemId)
  ) || currentAssignableAssets[0];
  const totalPrice = targets.reduce((sum, t) => sum + t.price, 0);
  const hasDailyTarget = targets.some((t) => t.ticketType === 'DAILY');

  return (
    <div 
      style={{
        position: 'fixed',
        top: 0, left: 0, right: 0, bottom: 0,
        backgroundColor: 'rgba(15, 36, 29, 0.62)',
        backdropFilter: 'blur(6px)',
        zIndex: 9500,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        paddingBottom: '116px',
        boxSizing: 'border-box'
      }}
    >
      <div 
        style={{
          width: '100%',
          maxWidth: '920px',
          background: '#FFFFFF',
          borderRadius: '32px',
          boxShadow: '0 25px 50px -12px rgba(15, 36, 29, 0.28)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: 'calc(var(--kiosk-vh, 100vh) - 140px)',
          border: '1px solid var(--kiosk-border, #DDD8CA)'
        }}
      >
        {/* Header */}
        <div 
          style={{
            background: '#ffffff',
            borderBottom: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '28px 36px',
            color: 'var(--kiosk-ink, #0F241D)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', border: '1px solid var(--kiosk-border, #DDD8CA)', padding: '12px', borderRadius: '16px' }}>
              <UserPlus size={28} color="var(--kiosk-ink, #0F241D)" />
            </div>
            <div>
              <h2 style={{ fontSize: '26px', fontWeight: 900, margin: 0, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.5px' }}>
                {lang === 'KO' ? '동반자 타석 동시 배정 설정' : 'Companion Bay Allocation Setup'}
              </h2>
              <p style={{ fontSize: '15px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600, margin: '4px 0 0 0' }}>
                {lang === 'KO' ? `선택하신 ${selectedBayNos.length}개 타석의 사용 정보를 설정해주세요.` : `Configure details for ${selectedBayNos.length} selected teeboxes.`}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            {/* Countdown Badge */}
            <div 
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                color: 'var(--kiosk-ink, #0F241D)',
                padding: '8px 16px',
                borderRadius: '999px',
                fontSize: '16px',
                fontWeight: 800
              }}
            >
              <Timer size={18} color="var(--kiosk-ink, #0F241D)" />
              <span>{Math.floor(countdown / 60)}:{String(countdown % 60).padStart(2, '0')}</span>
            </div>
            <button 
              type="button"
              onClick={onCancel}
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '50%',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                color: 'var(--kiosk-ink-body, #4D5A54)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <X size={22} />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div style={{ padding: '32px 36px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* 타석 선택 탭 */}
          <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', padding: '6px', background: 'var(--kiosk-recessed, #E7E3D9)', borderRadius: '20px', border: '1px solid var(--kiosk-border, #DDD8CA)' }}>
            {targets.map((t, idx) => {
              const isActive = idx === activeBayIdx;
              return (
                <button
                  type="button"
                  key={t.bayNo}
                  onClick={() => {
                    searchSeqRef.current += 1;
                    setActiveBayIdx(idx);
                    setSearchError('');
                    setSearchHp('');
                    setCompanionCandidates([]);
                    setSearchLoading(false);
                  }}
                  style={{
                    flex: 1,
                    minWidth: '140px',
                    padding: '14px 20px',
                    borderRadius: '16px',
                    border: 'none',
                    background: isActive ? 'var(--kiosk-primary, #143B2E)' : 'transparent',
                    color: isActive ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-body, #4D5A54)',
                    fontWeight: 800,
                    fontSize: '18px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                    boxShadow: isActive ? '0 4px 12px rgba(15, 36, 29, 0.20)' : 'none',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <span style={{ fontSize: '12px', color: isActive ? 'rgba(255, 255, 255, 0.78)' : 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>
                    {t.isLeader ? '[대표자]' : `[동반자 ${idx}]`}
                  </span>
                  <span>{t.bayNo}번 타석</span>
                </button>
              );
            })}
          </div>

          {/* Active Bay Detail Form */}
          {currentTarget && (
            <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '24px', padding: '28px', border: '1px solid var(--kiosk-border, #DDD8CA)', display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '20px', fontWeight: 900, margin: 0, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.4px' }}>
                  {currentTarget.bayNo}번 타석 설정 ({currentTarget.isLeader ? '대표자' : `동반자 ${activeBayIdx}`})
                </h3>
                {currentTarget.isLeader ? (
                  <span style={{ background: 'var(--kiosk-ink, #0F241D)', color: '#ffffff', padding: '6px 14px', borderRadius: '999px', fontSize: '13px', fontWeight: 800 }}>
                    인증 회원 ({maskDisplayName(currentTarget.memberName)})
                  </span>
                ) : (
                  <div style={{ display: 'flex', gap: '6px', background: '#ffffff', padding: '4px', borderRadius: '999px', border: '1px solid var(--kiosk-border-strong, #CCC6B6)' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchError('');
                        updateTarget(activeBayIdx, { isGuest: false, memberName: currentTarget.memberNo ? currentTarget.memberName : '동반자 회원' });
                      }}
                      style={{
                        padding: '8px 18px',
                        borderRadius: '999px',
                        fontSize: '14px',
                        fontWeight: 800,
                        border: 'none',
                        background: !currentTarget.isGuest ? 'var(--kiosk-ink, #0F241D)' : 'transparent',
                        color: !currentTarget.isGuest ? '#ffffff' : 'var(--kiosk-ink-sub, #5A6862)',
                        cursor: 'pointer'
                      }}
                    >
                      <UserCheck size={15} style={{ display: 'inline', marginRight: '4px' }} /> 회원
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchError('');
                        setSearchHp('');
                        updateTarget(activeBayIdx, {
                          isGuest: true,
                          memberNo: undefined,
                          memberItemId: undefined,
                          memberName: `비회원 ${activeBayIdx}`,
                          ticketType: 'DAILY',
                          durationMin: dailyDurationMin,
                          ticketName: `일일 타석권 ${dailyDurationMin}분`,
                          price: dailyPrice,
                          prodCd: dailyProdCd,
                          vatYn: dailyVatYn,
                          businessUnitType: dailyBusinessMeta.businessUnitType,
                          businessMerchantId: dailyBusinessMeta.businessMerchantId,
                          proId: dailyBusinessMeta.proId,
                        });
                      }}
                      style={{
                        padding: '8px 18px',
                        borderRadius: '999px',
                        fontSize: '14px',
                        fontWeight: 800,
                        border: 'none',
                        background: currentTarget.isGuest ? 'var(--kiosk-ink, #0F241D)' : 'transparent',
                        color: currentTarget.isGuest ? '#ffffff' : 'var(--kiosk-ink-sub, #5A6862)',
                        cursor: 'pointer'
                      }}
                    >
                      비회원
                    </button>
                  </div>
                )}
              </div>

              {/* 회원 검색 폼 + 터치 숫자 키패드 (동반자 회원 선택 시) */}
              {!currentTarget.isLeader && !currentTarget.isGuest && (
                <div style={{ background: '#ffffff', padding: '18px', borderRadius: '18px', border: '1px solid var(--kiosk-border, #DDD8CA)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <input 
                      type="text"
                      inputMode="none"
                      autoComplete="off"
                      spellCheck={false}
                      readOnly
                      placeholder={lang === 'KO' ? '010- 뒷 8자리 터치 입력 (예: 1234-5678)' : '010- Tap 8 digits'}
                      value={formatCompanionHpDisplay(searchHp)}
                      style={{ flex: 1, padding: '12px 16px', borderRadius: '12px', border: '2px solid var(--kiosk-ink, #0F241D)', fontSize: '20px', fontWeight: 900, letterSpacing: '2px', color: 'var(--kiosk-ink, #0F241D)', background: 'var(--kiosk-canvas, #F5F3EC)' }}
                    />
                    <button
                      type="button"
                      onClick={handleSearchCompanion}
                      disabled={searchLoading || extractCompanionSuffix8(searchHp).length < 8}
                      style={{ padding: '14px 28px', background: extractCompanionSuffix8(searchHp).length === 8 ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-border-strong, #CCC6B6)', color: '#fff', border: 'none', borderRadius: '999px', fontSize: '16px', fontWeight: 900, cursor: extractCompanionSuffix8(searchHp).length === 8 ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap' }}
                    >
                      {searchLoading ? '검색 중...' : '회원 조회'}
                    </button>
                  </div>

                  {/* 키오스크 전용 인라인 터치 숫자 패드 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px' }}>
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '←', '초기화'].map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setSearchError('');
                          setCompanionCandidates([]);
                          if (key === '초기화') setSearchHp('');
                          else if (key === '←') setSearchHp((prev) => extractCompanionSuffix8(prev).slice(0, -1));
                          else {
                            setSearchHp((prev) => {
                              const currSuffix = extractCompanionSuffix8(prev);
                              if (currSuffix.length >= 8) return currSuffix;
                              const next = currSuffix + key;
                              return next === '010' ? '' : next;
                            });
                          }
                        }}
                        style={{
                          height: '46px',
                          borderRadius: '12px',
                          border: '1px solid var(--kiosk-border, #DDD8CA)',
                          background: key === '초기화' || key === '←' ? '#e8e8ed' : 'var(--kiosk-canvas, #F5F3EC)',
                          color: 'var(--kiosk-ink, #0F241D)',
                          fontSize: key === '초기화' ? '14px' : '18px',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        {key}
                      </button>
                    ))}
                  </div>

                  {companionCandidates.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {companionCandidates.map((cand) => (
                        <button
                          key={cand.member_no}
                          type="button"
                          onClick={() => handleSelectCompanionCandidate(cand)}
                          style={{
                            padding: '10px 16px',
                            borderRadius: '10px',
                            border: '2px solid var(--kiosk-primary, #143B2E)',
                            background: 'var(--kiosk-sage-bg, #E3F2EA)',
                            color: 'var(--kiosk-primary, #143B2E)',
                            fontSize: '14px',
                            fontWeight: 800,
                            cursor: 'pointer',
                          }}
                        >
                          👤 {cand.masked_name || maskDisplayName(cand.member_name)} 선택
                        </button>
                      ))}
                    </div>
                  )}

                  {currentTarget.memberNo && (
                    <div style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', background: 'var(--kiosk-canvas, #F5F3EC)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)', padding: '10px 14px', borderRadius: '12px' }}>
                      ✅ 조회된 동반 회원: {maskDisplayName(currentTarget.memberName)}{currentTarget.hp ? ` (${maskHp(currentTarget.hp)})` : ''}
                    </div>
                  )}
                </div>
              )}
              {searchError && (
                <div style={{ color: '#dc2626', background: '#fef2f2', border: '1px solid #fecaca', padding: '10px 14px', borderRadius: '10px', fontSize: '14px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertCircle size={16} /> {searchError}
                </div>
              )}

              {/* 이용권 / 상품 지정 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <label style={{ fontSize: '15px', fontWeight: 800, color: 'var(--kiosk-ink-body, #4D5A54)' }}>배정 및 이용 방식 선택</label>
                {!currentTarget.isGuest && currentAssignableAssets.length > 1 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {currentAssignableAssets.map((asset) => {
                      const assetId = Number(asset.member_item_id || asset.id);
                      const isSelectedAsset = currentTarget.ticketType === 'MEMBERSHIP' && Number(currentTarget.memberItemId) === assetId;
                      const assetName = resolveAssetTicketName(asset);
                      const assetLogicUpper = String(asset.logic_type || 'PERIOD').toUpperCase();
                      const remCnt = asset.remain_cnt ?? asset.rem_count;
                      const remBadge =
                        assetLogicUpper === 'COUNT' || assetLogicUpper === 'COUPON'
                          ? remCnt !== undefined && remCnt !== null
                            ? ` (잔여 ${remCnt}회)`
                            : ''
                          : assetLogicUpper === 'TIME'
                            ? ` (잔여 ${asset.remain_min ?? remCnt ?? 0}분)`
                            : asset.remain_days !== undefined && asset.remain_days !== null
                              ? ` (잔여 ${asset.remain_days}일)`
                              : '';
                      return (
                        <button
                          key={assetId}
                          type="button"
                          onClick={() => {
                            setSearchError('');
                            updateTarget(activeBayIdx, {
                              ticketType: 'MEMBERSHIP',
                              memberItemId: assetId,
                              price: 0,
                              prodCd: undefined,
                              vatYn: undefined,
                              ticketName: assetName,
                              durationMin: Number(asset.duration_min || currentTarget.durationMin || effectiveDurationMin)
                            });
                          }}
                          style={{
                            padding: '8px 16px',
                            borderRadius: '999px',
                            fontSize: '13px',
                            fontWeight: 800,
                            border: isSelectedAsset ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                            background: isSelectedAsset ? 'var(--kiosk-ink, #0F241D)' : '#ffffff',
                            color: isSelectedAsset ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                            cursor: 'pointer'
                          }}
                        >
                          🎟️ {assetName}{remBadge}
                          {formatKioskCoupleBadge(asset, lang) ? ` · ${formatKioskCoupleBadge(asset, lang)}` : ''}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                  {/* 이용권 차감 옵션 */}
                  <button
                    type="button"
                    onClick={() => {
                      const resolvedAssetId = currentTarget.memberItemId || (selectedAsset ? Number(selectedAsset.member_item_id || selectedAsset.id) : undefined);
                      if (currentTarget.isGuest || !resolvedAssetId) {
                        setSearchError(lang === 'KO' ? '사용 가능한 회원권이 없습니다. 회원 조회 후 이용하거나 일일 타석권을 선택해 주세요.' : 'No valid membership found.');
                        return;
                      }
                      setSearchError('');
                      updateTarget(activeBayIdx, {
                        ticketType: 'MEMBERSHIP',
                        memberItemId: resolvedAssetId,
                        price: 0,
                        prodCd: undefined,
                        vatYn: undefined,
                        ticketName: resolveAssetTicketName(selectedAsset)
                      });
                    }}
                    disabled={currentTarget.isGuest || (!currentTarget.memberItemId && !selectedAsset)}
                    style={{
                      padding: '20px',
                      borderRadius: '18px',
                      textAlign: 'left',
                      border: currentTarget.ticketType === 'MEMBERSHIP' ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: '#ffffff',
                      cursor: (currentTarget.isGuest || (!currentTarget.memberItemId && !selectedAsset)) ? 'not-allowed' : 'pointer',
                      opacity: (currentTarget.isGuest || (!currentTarget.memberItemId && !selectedAsset)) ? 0.5 : 1,
                      boxShadow: currentTarget.ticketType === 'MEMBERSHIP' ? '0 6px 16px rgba(0, 0, 0, 0.08)' : 'none'
                    }}
                  >
                    <div style={{ fontWeight: 900, fontSize: '17px', color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span>🎟️ 회원권 차감</span>
                      {selectedAsset && formatKioskCoupleBadge(selectedAsset, lang) && (
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: '#eef2ff',
                            border: '1px solid #c7d2fe',
                            color: '#4338ca',
                            fontSize: '11px',
                            fontWeight: 900,
                          }}
                        >
                          {formatKioskCoupleBadge(selectedAsset, lang)}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600, marginTop: '4px' }}>
                      {selectedAsset ? `${resolveAssetTicketName(selectedAsset)} (0원)` : '보유 중인 회원 이용권으로 배정 (0원)'}
                    </div>
                  </button>

                  {/* 일일 이용권 결제 옵션 */}
                  <button
                    type="button"
                    onClick={() =>
                      updateTarget(activeBayIdx, {
                        ticketType: 'DAILY',
                        memberItemId: undefined,
                        durationMin: dailyDurationMin,
                        price: dailyPrice,
                        prodCd: dailyProdCd,
                        vatYn: dailyVatYn,
                        businessUnitType: dailyBusinessMeta.businessUnitType,
                        businessMerchantId: dailyBusinessMeta.businessMerchantId,
                        proId: dailyBusinessMeta.proId,
                        ticketName: `일일 타석권 ${dailyDurationMin}분`,
                      })
                    }
                    style={{
                      padding: '20px',
                      borderRadius: '18px',
                      textAlign: 'left',
                      border: currentTarget.ticketType === 'DAILY' ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: '#ffffff',
                      cursor: 'pointer',
                      boxShadow: currentTarget.ticketType === 'DAILY' ? '0 6px 16px rgba(0, 0, 0, 0.08)' : 'none'
                    }}
                  >
                    <div style={{ fontWeight: 900, fontSize: '17px', color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <CreditCard size={18} color="var(--kiosk-ink, #0F241D)" />
                      <span>일일 타석권 결제</span>
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800, marginTop: '4px' }}>{dailyPrice.toLocaleString()} 원 ({dailyDurationMin}분 이용)</div>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '22px 36px',
            borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
            background: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '20px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0, flex: '1 1 0' }}>
            <div
              style={{
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                borderRadius: '16px',
                padding: '10px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                minWidth: 0,
                maxWidth: '240px',
              }}
            >
              <span style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 800, whiteSpace: 'nowrap' }}>배정 타석 확인</span>
              <span
                style={{
                  fontSize: '16px',
                  fontWeight: 900,
                  color: 'var(--kiosk-ink, #0F241D)',
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                총 {targets.length}개 ({targets.map((t) => `${t.bayNo}번`).join(', ')})
              </span>
            </div>
            <div style={{ flexShrink: 0 }}>
              <span style={{ fontSize: '13px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700, whiteSpace: 'nowrap' }}>총 결제 필요 금액</span>
              <div style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.8px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {totalPrice.toLocaleString()} <span style={{ fontSize: '18px', fontWeight: 800 }}>원</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '12px', flexShrink: 0 }}>
            <button
              type="button"
              onClick={onCancel}
              style={{
                height: '66px',
                padding: '0 26px',
                borderRadius: '999px',
                border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                background: '#ffffff',
                color: 'var(--kiosk-ink-mid, #2E3A35)',
                fontSize: '17px',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                boxShadow: 'inset 0 -3px 0 rgba(15, 23, 42, 0.05)',
              }}
            >
              이전으로
            </button>
            <button
              type="button"
              disabled={hasDailyTarget && !productsLoaded}
              onClick={handleConfirmAll}
              className={`decision-tactile-btn kiosk-action-tactile-btn ${totalPrice > 0 ? 'decision-btn-blue' : 'decision-btn-emerald'}`}
              style={{
                height: '66px',
                minWidth: '215px',
                padding: '0 30px',
                fontSize: '19px',
                whiteSpace: 'nowrap',
                opacity: hasDailyTarget && !productsLoaded ? 0.55 : 1,
                cursor: hasDailyTarget && !productsLoaded ? 'not-allowed' : 'pointer',
              }}
            >
              <span style={{ position: 'relative', zIndex: 2 }}>
                {hasDailyTarget && !productsLoaded
                  ? '상품 정보 확인 중...'
                  : totalPrice > 0
                    ? '일괄 결제 진행'
                    : '다중 배정 확정'}
              </span>
              <ArrowRight size={20} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
