import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Clock, Coffee, Compass, Layers, Minus, Plus, ShieldAlert, ShoppingBag, ShoppingCart, Trash2, UserCheck, X } from 'lucide-react';
import { api, Bay, MemberAsset, Product } from '../services/api';
import {
  buildKioskProductSpecSummary,
  checkIfKioskDailyProduct,
  evaluateDailyPassEligibility,
  evaluateKioskProductSaleWindow,
  evaluateKioskSeasonChainingEligibility,
  getKstYmdHyphen,
  normalizeTargetGenderLabel,
  resolveKioskProductDurationMin,
  shouldOpenMembershipDetailModal,
} from '../utils/kioskProductSpecSummary';
import { MembershipDetailModal } from './MembershipDetailModal';
import { KioskTimeDisplay, KioskTimeRangeDisplay } from './common/KioskTimeDisplay';
import {
  isKioskGuestWalkinPackage,
  isKioskShortgameDailyOnlyProduct,
} from '../utils/kioskShortgameUtils';
import {
  applyKioskBucketedTargetGroupCatalogPolicy,
  buildAutoFallbackKioskDisplayCategories,
  canAddProductToKioskCart,
  clampKioskProductOrderQty,
  evaluateKioskGenderEligibility,
  evaluateKioskRepurchaseCooldown,
  formatKioskTargetGroupBadge,
  isKioskChannelProduct,
  isKioskGuestPurchasableProduct,
  isKioskRetailStoreProduct,
  isKioskTargetGroupExclusiveProduct,
  normalizeKioskDiscountRatePercent,
  reconcileKioskCartWithProducts,
  requiresMemberAuthForKioskProduct,
  resolveKioskProductImageUrl,
  resolveKioskProductMaxOrderQty,
  resolveKioskProductUnitPrice,
  resolveKioskRetailSubCategoryLabel,
  summarizeKioskCart,
  type KioskCartLine,
} from '../utils/kioskPurchaseEligibility';
import { TimeMaster, type KioskBreakTimeSlot } from '../utils/timeMaster';
import { maskDisplayName } from '../utils/masking';

const resolveProductTypeMeta = (
  resolvedLogicType: string,
  isWaitlist: boolean,
  operationMode?: 'STANDARD' | 'BALL_DISPENSER',
  rawLogicType?: string
): { label: string; dotColor: string } => {
  const rawUpper = (rawLogicType || '').trim().toUpperCase();
  if (resolvedLogicType === 'DAILY') {
    return { label: '일일 타석권', dotColor: isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-receipt-blue, #1D4E6B)' };
  }
  if (rawUpper === 'PAR3' || resolvedLogicType === 'PAR3') {
    return { label: '파3 이용권', dotColor: 'var(--kiosk-primary, #143B2E)' };
  }
  if (rawUpper === 'COMPLEX' || resolvedLogicType === 'COMPLEX') {
    return { label: '복합 패키지', dotColor: 'var(--kiosk-primary, #143B2E)' };
  }
  if (resolvedLogicType === 'COUNT') {
    return {
      label: operationMode === 'BALL_DISPENSER' ? '볼 쿠폰 이용권' : '횟수 이용권',
      dotColor: '#8A6B38',
    };
  }
  if (resolvedLogicType === 'TIME') {
    return { label: '시간 정액권', dotColor: 'var(--kiosk-receipt-blue, #1D4E6B)' };
  }
  if (resolvedLogicType === 'LESSON') {
    return { label: '프로 레슨권', dotColor: '#453C7A' };
  }
  if (resolvedLogicType === 'RETAIL' || resolvedLogicType === 'RENTAL') {
    return { label: '부가 서비스', dotColor: 'var(--kiosk-ink-body, #4D5A54)' };
  }
  return { label: '정기 회원권', dotColor: 'var(--kiosk-primary, #143B2E)' };
};

export interface DailyPassCardFooterProps {
  priceFormatted: string;
  hasAnyDiscount: boolean;
  hasGradeDiscount: boolean;
  safeStandardPrice: number;
  safeDiscountRate: number;
  gradeName?: string;
  startHhmm?: string | null;
  endHhmm?: string | null;
  isWaitlist?: boolean;
  effectiveDurationMin?: number | null;
  prepareMin?: number;
}

/**
 * 일일권 상품 카드 2단 수직 스노우 푸터
 * - Why: 1080×1920 2열 그리드(카드 내부 ~344px)에서 100,000원 요금과 교차/2자리 시간대(오전 11:30 ~ 오후 12:30)를
 *   가로 병렬 배치하면 요금이 "15,000\n원"으로 2줄 줄바꿈되는 레이아웃 파손이 발생하므로 2단 수직으로 분리한다.
 */
export const DailyPassCardFooter: React.FC<DailyPassCardFooterProps> = ({
  priceFormatted,
  hasAnyDiscount,
  hasGradeDiscount,
  safeStandardPrice,
  safeDiscountRate,
  gradeName,
  startHhmm,
  endHhmm,
  isWaitlist = false,
  effectiveDurationMin,
  prepareMin = 0,
}) => (
  <div
    data-testid="daily-pass-card-footer"
    style={{
      background: 'var(--kiosk-canvas, #F5F3EC)',
      borderRadius: '18px',
      padding: '13px 16px',
      border: '1px solid var(--kiosk-border, #DDD8CA)',
      display: 'flex',
      flexDirection: 'column',
      gap: '9px',
    }}
  >
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: '8px',
        minWidth: 0,
      }}
    >
      <span
        style={{
          fontSize: '31px',
          fontWeight: 950,
          color: hasAnyDiscount ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
          letterSpacing: '-0.8px',
          lineHeight: 1.05,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        {priceFormatted}원
      </span>
      {hasAnyDiscount && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span style={{ fontSize: '14px', color: '#8A9691', textDecoration: 'line-through', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {safeStandardPrice.toLocaleString()}원
          </span>
          <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', background: 'var(--kiosk-sage-bg, #E3F2EA)', padding: '2px 7px', borderRadius: '6px', whiteSpace: 'nowrap' }}>
            {hasGradeDiscount ? `${gradeName || 'VIP'} ${safeDiscountRate}%` : '할인가'}
          </span>
        </div>
      )}
    </div>

    {startHhmm && endHhmm && (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          paddingTop: '9px',
          borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
        }}
      >
        <KioskTimeRangeDisplay
          start={startHhmm}
          end={endHhmm}
          lang="KO"
          digitFontSize={21}
          crossPeriodDigitFontSize={17.5}
          badgeFontSize={12}
          fontWeight={950}
          color={isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)'}
        />
        {prepareMin > 0 && effectiveDurationMin != null && (
          <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', whiteSpace: 'nowrap', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
            {effectiveDurationMin}분 · 준비 {prepareMin}분
          </span>
        )}
      </div>
    )}
  </div>
);

interface ProductShopProps {
  memberNo?: string;
  memberName?: string;
  memberGender?: string;
  groupPreferExclusiveProducts?: boolean;
  discountRate?: number;
  gradeName?: string;
  purposeType?: 'ALLOCATE_DAILY' | 'PURCHASE_PRODUCT' | 'SELECT_DAILY_PASS';
  hasTopDotMap?: boolean;
  maxAssignableMin?: number | null;
  nextLimitResStartTime?: string | null;
  selectedBay?: Bay | null;
  prepareMin?: number;
  allStoreFloors?: string[];
  zoneLabelMap?: Record<string, string>;
  hasActiveMembership?: boolean;
  memberAssets?: MemberAsset[];
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  isForegroundBlocked?: boolean;
  isStoreClosed?: boolean;
  storeClosedReason?: string | null;
  storeOpenTime?: string | null;
  storeCloseTime?: string | null;
  isStore24h?: boolean;
  storeBreakTimes?: KioskBreakTimeSlot[] | null;
  nowOverride?: Date;
  initialProducts?: Product[];
  initialCartItems?: KioskCartLine<Product>[];
  onCartChange?: (items: KioskCartLine<Product>[]) => void;
  initialActiveTabId?: number | null;
  onActiveTabChange?: (tabId: number) => void;
  isAutoFaceActive?: boolean;
  onMemberAuthClick?: () => void;
  onRequireMemberAuthForProduct?: (product: Product, quantity?: number) => void;
  onCartCheckout?: (items: KioskCartLine<Product>[]) => void;
  onReauthenticate?: () => void;
  onSwitchToGuest?: () => void;
  assignablePassCountForBay?: number;
  onSwitchToMembershipAsset?: () => void;
  onProductSelected: (product: Product, quantity?: number) => void;
  onCancel: () => void;
}

export interface DisplayCategoryItem {
  category_id: number;
  name: string;
  sort_order: number;
  items: Array<Partial<Product> & { prod_cd?: string; prod_nm?: string }>;
}

/**
 * 실매장 POS 판매 탭(categories) 유무와 데모/미설정 폴백을 결정론적으로 해석한다.
 * - Why(H2): 실매장에 POS 판매 탭이 1개 이상 설정되어 있으나 비일일권 유효 탭이 0건(예: 일일타석 탭만 KIOSK ON)인 경우
 *            hasServerDisplayCategories=true를 유지해 미배치 상품이 매대에 무단 노출되지 않도록 차단한다.
 */
export function resolveProductShopDisplayCatalog(params: {
  categories: ReadonlyArray<DisplayCategoryItem>;
  products: ReadonlyArray<Product>;
  isDailyMode: boolean;
  nonDailyFilter: (p: Product) => boolean;
  groupPreferExclusiveProducts?: boolean;
  memberGender?: string | null;
}): {
  hasServerDisplayCategories: boolean;
  displayCategories: DisplayCategoryItem[];
} {
  const {
    categories,
    products,
    isDailyMode,
    nonDailyFilter,
    groupPreferExclusiveProducts = false,
    memberGender = null,
  } = params;
  const hasServerDisplayCategories = categories.length > 0;
  if (isDailyMode) {
    return { hasServerDisplayCategories, displayCategories: [...categories] };
  }

  if (!hasServerDisplayCategories) {
    const filteredNonDaily = applyKioskBucketedTargetGroupCatalogPolicy(
      products.filter(nonDailyFilter),
      {
        preferExclusiveProducts: groupPreferExclusiveProducts,
        memberGender,
      }
    );
    return {
      hasServerDisplayCategories,
      displayCategories: buildAutoFallbackKioskDisplayCategories(filteredNonDaily),
    };
  }

  const resolvedCats = categories.map((cat) => {
    const items = Array.isArray(cat.items) ? cat.items : [];
    const resolvedItems = items
      .map(
        (item) =>
          products.find((p) => p.prod_cd === item.prod_cd) ||
          (item?.prod_nm ? (item as Product) : undefined)
      )
      .filter((p): p is Product => Boolean(p && nonDailyFilter(p)));
    return { ...cat, items: resolvedItems };
  });

  const crossTabPool = resolvedCats.flatMap((cat) => cat.items);
  const displayCategories = resolvedCats
    .map((cat) => ({
      ...cat,
      items: applyKioskBucketedTargetGroupCatalogPolicy(cat.items, {
        preferExclusiveProducts: groupPreferExclusiveProducts,
        memberGender,
        crossTabPool,
      }),
    }))
    .filter((cat) => cat.items.length > 0);

  return { hasServerDisplayCategories, displayCategories };
}

export const ProductShop: React.FC<ProductShopProps> = ({
  memberNo,
  memberName,
  memberGender,
  groupPreferExclusiveProducts = false,
  discountRate = 0,
  gradeName,
  purposeType,
  hasTopDotMap = false,
  maxAssignableMin = null,
  nextLimitResStartTime = null,
  selectedBay = null,
  prepareMin,
  allStoreFloors,
  zoneLabelMap,
  hasActiveMembership = false,
  memberAssets,
  operationMode = 'STANDARD',
  isForegroundBlocked = false,
  isStoreClosed = false,
  storeClosedReason = null,
  storeOpenTime = null,
  storeCloseTime = null,
  isStore24h = false,
  storeBreakTimes = null,
  nowOverride,
  initialProducts,
  initialCartItems,
  onCartChange,
  initialActiveTabId = null,
  onActiveTabChange,
  isAutoFaceActive = false,
  onMemberAuthClick,
  onRequireMemberAuthForProduct,
  onCartCheckout,
  onReauthenticate,
  onSwitchToGuest,
  assignablePassCountForBay = 0,
  onSwitchToMembershipAsset,
  onProductSelected,
  onCancel
}) => {
  const isDailyPurpose = purposeType === 'ALLOCATE_DAILY' || purposeType === 'SELECT_DAILY_PASS';

  // activeTab: number(동적 카테고리 ID) 또는 'DAILY_PASS'(일일 타석 배정 모드 전용 탭)
  const [activeTab, setActiveTab] = useState<number | 'DAILY_PASS'>(
    isDailyPurpose ? 'DAILY_PASS' : (typeof initialActiveTabId === 'number' ? initialActiveTabId : 0)
  );
  const [displayCategories, setDisplayCategories] = useState<DisplayCategoryItem[]>([]);
  const [hasServerDisplayCategories, setHasServerDisplayCategories] = useState(false);
  const [allProducts, setAllProducts] = useState<Product[]>(initialProducts || []);
  const [loading, setLoading] = useState(false);
  const [warningTitle, setWarningTitle] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [detailProductCd, setDetailProductCd] = useState<string | null>(null);
  const [cartItems, setCartItems] = useState<KioskCartLine<Product>[]>(initialCartItems || []);
  const cartItemsRef = useRef<KioskCartLine<Product>[]>(cartItems);
  cartItemsRef.current = cartItems;
  const onCartChangeRef = useRef(onCartChange);
  onCartChangeRef.current = onCartChange;
  const [failedImageCodes, setFailedImageCodes] = useState<Record<string, boolean>>({});
  const apiBaseUrl = typeof api.getBaseUrl === 'function' ? api.getBaseUrl() : '';

  // 일일 타석 배정권 여부 판별 헬퍼 (상품 DB 속성 + KIOSK 판매채널 + 판매기간 SSOT 직접 참조, HGH-23)
  // Way A(allow_guest_package_walkin) 일일+파3 패키지는 비회원 일일 타석 배정 목록에 포함하고, 숏게임 단독 일일권은 제외한다.
  const checkIfDaily = (prod: Product) => {
    if (!isKioskChannelProduct(prod)) return false;
    if (!memberNo && isKioskTargetGroupExclusiveProduct(prod)) return false;
    if (isKioskShortgameDailyOnlyProduct(prod)) return false;
    const isRegularDaily = checkIfKioskDailyProduct(prod);
    const isWayAGuestPkg = isKioskGuestWalkinPackage(prod);
    if (!isRegularDaily && !isWayAGuestPkg) return false;
    const effectiveNow = nowOverride ?? TimeMaster.getSyncedDate();
    return evaluateKioskProductSaleWindow(prod, effectiveNow).sellable;
  };

  const [kstDateKey, setKstDateKey] = useState<string>(() =>
    getKstYmdHyphen(nowOverride ?? TimeMaster.getSyncedDate())
  );

  useEffect(() => {
    if (!warningMessage || isForegroundBlocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWarningMessage(null);
        setWarningTitle(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [warningMessage, isForegroundBlocked]);

  useEffect(() => {
    if (nowOverride) return;
    const timer = window.setInterval(() => {
      const nextYmd = getKstYmdHyphen(TimeMaster.getSyncedDate());
      setKstDateKey((prev) => (prev === nextYmd ? prev : nextYmd));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [nowOverride]);

  const nonDailyFilter = (p: Product) => {
    if (!isKioskChannelProduct(p)) return false;
    // Why(P0-6 / R2-B3): Way A 워크인 패키지 및 숏게임 단독 일일권이 일반 상품 구매 탭으로 역류해
    // MemberItem으로 오발급(또는 백엔드 400 거절)되는 것을 원천 차단한다.
    if (isKioskGuestWalkinPackage(p) || isKioskShortgameDailyOnlyProduct(p)) return false;
    const effectiveNow = nowOverride ?? TimeMaster.getSyncedDate();
    if (!evaluateKioskProductSaleWindow(p, effectiveNow).sellable) return false;
    const lt = (p.logic_type || '').toUpperCase();
    return lt !== 'DAILY' && lt !== 'RENTAL' && !checkIfDaily(p);
  };

  const [catalogRefreshSeq, setCatalogRefreshSeq] = useState(0);
  const lastLoadedKeyRef = useRef<string>('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleCatalogUpdated = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        setCatalogRefreshSeq((prev) => prev + 1);
      }, 350);
    };
    window.addEventListener('lm-kiosk-catalog-updated', handleCatalogUpdated);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener('lm-kiosk-catalog-updated', handleCatalogUpdated);
    };
  }, []);

  useEffect(() => {
    if (initialProducts && initialProducts.length > 0) {
      setAllProducts(initialProducts);
      return;
    }
    let mounted = true;
    const loadKey = `${memberNo || ''}|${purposeType || ''}|${kstDateKey}`;
    const isSilentRefresh = lastLoadedKeyRef.current === loadKey && catalogRefreshSeq > 0;
    const loadKioskShopData = async () => {
      if (!isSilentRefresh) {
        setLoading(true);
      }
      try {
        // 1. KIOSK 전시 카테고리 및 전체 상품을 병렬 조회하여 체감 응답 지연 절반 단축 (인증 회원 시 소속 단체 전용 상품 자동 노출)
        const [categories, products] = await Promise.all([
          api.getKioskDisplayCategories(memberNo),
          api.getProducts(memberNo),
        ]);
        if (!mounted) return;
        lastLoadedKeyRef.current = loadKey;
        setAllProducts(products);
        // Why: 결제창/회원인증 복귀 후 재마운트 및 실시간 카탈로그 갱신 시 최신 가격·재고·판매활성·사업자·과세구분으로 보존 장바구니를 재동기화한다.
        if (cartItemsRef.current.length > 0) {
          const prevCart = cartItemsRef.current;
          const reconciledCart = reconcileKioskCartWithProducts(prevCart, products);
          const cartMutated =
            reconciledCart.length !== prevCart.length ||
            reconciledCart.some((line, idx) => {
              const prevLine = prevCart[idx];
              return (
                !prevLine ||
                prevLine.product.prod_cd !== line.product.prod_cd ||
                prevLine.quantity !== line.quantity ||
                Number(prevLine.product.sale_price || 0) !== Number(line.product.sale_price || 0)
              );
            });
          setCartItems(reconciledCart);
          onCartChangeRef.current?.(reconciledCart);
          if (isSilentRefresh && cartMutated) {
            setWarningTitle('장바구니 상품 정보가 변경되었습니다');
            setWarningMessage(
              reconciledCart.length < prevCart.length
                ? '품절 또는 판매 중지된 상품이 장바구니에서 자동 제외되었습니다. 내역을 확인해 주세요.'
                : '매장 상품 재고 또는 가격이 변경되어 장바구니가 최신 정보로 업데이트되었습니다.'
            );
          }
        }

        const isDailyMode = purposeType === 'ALLOCATE_DAILY' || purposeType === 'SELECT_DAILY_PASS';
        // Why(PreferExclusive): 서버(/kiosk/display-categories)는 시설·품절·즉시이용·성별 버킷 정책을 적용해 반환하며
        // (Way A·PAR3 버킷 분리로 nonDailyFilter와 충돌 없음), state에는 추가 재억제 없이 보관하고
        // effectiveDisplayCategories(useMemo)에서 prop 변경·오프라인/자동분류 폴백에 대해 동일 버킷 정책을 재적용한다.
        const {
          hasServerDisplayCategories: hasServerCats,
          displayCategories: baseCategories,
        } = resolveProductShopDisplayCatalog({
          categories,
          products,
          isDailyMode,
          nonDailyFilter,
          groupPreferExclusiveProducts: false,
          memberGender,
        });
        const { displayCategories: resolvedCategories } = resolveProductShopDisplayCatalog({
          categories,
          products,
          isDailyMode,
          nonDailyFilter,
          groupPreferExclusiveProducts,
          memberGender,
        });

        setHasServerDisplayCategories(hasServerCats);
        setDisplayCategories(baseCategories);

        // 기본 활성 탭 설정 (결제창 이전 단계·회원 인증 복귀 시 직전 탭 또는 장바구니 상품 소속 탭 자동 복원)
        if (isDailyMode) {
          setActiveTab('DAILY_PASS');
        } else if (resolvedCategories.length > 0) {
          const cartAnchorCode =
            cartItemsRef.current?.[0]?.product?.prod_cd ?? initialCartItems?.[0]?.product?.prod_cd;
          const cartMatchedCat = cartAnchorCode
            ? resolvedCategories.find((c) => c.items.some((it) => it.prod_cd === cartAnchorCode))
            : undefined;
          setActiveTab((prev) => {
            if (typeof prev === 'number' && resolvedCategories.some((c) => c.category_id === prev)) {
              return prev;
            }
            if (
              typeof initialActiveTabId === 'number' &&
              resolvedCategories.some((c) => c.category_id === initialActiveTabId)
            ) {
              return initialActiveTabId;
            }
            if (cartMatchedCat) {
              return cartMatchedCat.category_id;
            }
            return resolvedCategories[0].category_id;
          });
        } else {
          setActiveTab(0);
        }
      } catch (err) {
        console.error('Failed to load kiosk shop data:', err);
      } finally {
        if (mounted && !isSilentRefresh) {
          setLoading(false);
        }
      }
    };
    loadKioskShopData();
    return () => {
      mounted = false;
    };
  }, [memberNo, purposeType, initialProducts, kstDateKey, catalogRefreshSeq]);

  // 일일 타석 배정권 시간(분) 추출 헬퍼 (DB 물리 컬럼 ➔ time_min ➔ JSON access_rules/rules_detail 직접 참조)
  const getDurationMin = (prod: Product) => resolveKioskProductDurationMin(prod);

  // 단체 전용 최상단 정렬 및 버킷별 스마트 폴백을 prop 변경 시에도 즉시 반영한다.
  const effectiveDisplayCategories = useMemo<DisplayCategoryItem[]>(() => {
    if (isDailyPurpose || displayCategories.length === 0) return displayCategories;
    const resolvedCats = displayCategories.map((cat) => {
      const items = Array.isArray(cat.items) ? cat.items : [];
      const resolvedItems = items
        .map(
          (item) =>
            allProducts.find((p) => p.prod_cd === item.prod_cd) ||
            (item?.prod_nm ? (item as Product) : undefined)
        )
        .filter((p): p is Product => Boolean(p && nonDailyFilter(p)));
      return { ...cat, items: resolvedItems };
    });
    const crossTabPool = resolvedCats.flatMap((cat) => cat.items);
    return resolvedCats
      .map((cat) => ({
        ...cat,
        items: applyKioskBucketedTargetGroupCatalogPolicy(cat.items, {
          preferExclusiveProducts: Boolean(groupPreferExclusiveProducts),
          memberGender,
          crossTabPool,
        }),
      }))
      .filter((cat) => cat.items.length > 0);
  }, [
    isDailyPurpose,
    displayCategories,
    hasServerDisplayCategories,
    allProducts,
    groupPreferExclusiveProducts,
    memberGender,
    memberNo,
    nowOverride,
    kstDateKey,
  ]);

  const resolvedActiveTab =
    typeof activeTab === 'number' &&
    effectiveDisplayCategories.some((c) => c.category_id === activeTab)
      ? activeTab
      : (effectiveDisplayCategories[0]?.category_id ?? activeTab);

  // 현재 탭 및 목적(purposeType)에 맞는 노출 상품 목록 필터링
  const getFilteredProducts = (): Product[] => {
    if (isDailyPurpose || activeTab === 'DAILY_PASS') {
      // 일일 타석 배정권 전용 필터링 (Way A 워크인 패키지와 일반 DAILY 버킷 분리 + 선택 타석·성별·쿨타임 스마트 폴백)
      const dailyList = allProducts.filter(checkIfDaily);
      return applyKioskBucketedTargetGroupCatalogPolicy(dailyList, {
        preferExclusiveProducts: Boolean(groupPreferExclusiveProducts),
        memberGender,
        isItemEligibleForFallback: (prod) => {
          if (
            prod.is_stock_managed === true &&
            prod.current_stock !== undefined &&
            prod.current_stock !== null &&
            Number(prod.current_stock) <= 0
          ) {
            return false;
          }
          if (prod.repurchase_cooldown_active === true) {
            return false;
          }
          const genderCheck = evaluateKioskGenderEligibility(prod, {
            isAuthenticated: Boolean(memberNo),
            memberGender,
          });
          if (!genderCheck.allowed) return false;
          if (isStoreClosed) return true;
          return evaluateDailyPassEligibility(prod, {
            maxAssignableMin,
            nextLimitResStartTime,
            selectedBay,
            now: nowOverride,
            allStoreFloors,
            zoneLabelMap,
            isStoreClosed,
            storeClosedReason,
            storeOpenTime,
            storeCloseTime,
            isStore24h,
          }).eligible;
        },
      });
    } else {
      const matchedCat = effectiveDisplayCategories.find(c => c.category_id === resolvedActiveTab);
      if (!matchedCat) {
        if (effectiveDisplayCategories.length === 0 && !hasServerDisplayCategories) {
          return applyKioskBucketedTargetGroupCatalogPolicy(
            allProducts.filter(nonDailyFilter),
            {
              preferExclusiveProducts: Boolean(groupPreferExclusiveProducts),
              memberGender,
            }
          );
        }
        return [];
      }
      return matchedCat.items as Product[];
    }
  };

  const filteredProducts = getFilteredProducts();
  const hasAnyRetailInFilteredTab =
    !isDailyPurpose && filteredProducts.some((p) => isKioskRetailStoreProduct(p));
  const cartQtyByCode = new Map(cartItems.map((line) => [line.product.prod_cd, line.quantity]));
  const cartSummary = summarizeKioskCart(cartItems, discountRate);

  const updateCartItems = (updater: (prev: KioskCartLine<Product>[]) => KioskCartLine<Product>[]) => {
    const next = updater(cartItems);
    setCartItems(next);
    onCartChange?.(next);
  };

  const handleAddRetailToCart = (prod: Product) => {
    const check = canAddProductToKioskCart(cartItems, prod);
    if (!check.allowed) {
      setWarningTitle(
        check.reason === 'MERCHANT_MISMATCH'
          ? '결제 단말기 분리 안내'
          : check.reason === 'VAT_MISMATCH'
            ? '과세·면세 분리 안내'
            : check.reason === 'SOLD_OUT'
              ? '품절 안내'
              : '재고 한도 안내'
      );
      setWarningMessage(check.message || '장바구니에 담을 수 없는 상품입니다.');
      return;
    }
    const genderCheck = evaluateKioskGenderEligibility(prod, {
      isAuthenticated: Boolean(memberNo),
      memberGender,
    });
    if (!genderCheck.allowed) {
      if (genderCheck.reason === 'AUTH_REQUIRED' && onRequireMemberAuthForProduct) {
        onRequireMemberAuthForProduct(prod, 1);
        return;
      }
      setWarningTitle(genderCheck.reason === 'AUTH_REQUIRED' ? '회원 인증 필요' : '상품 구매 제한 안내');
      setWarningMessage(genderCheck.message || '선택하신 상품은 성별 제한 상품입니다.');
      return;
    }
    updateCartItems((prev) => {
      const existing = prev.find((l) => l.product.prod_cd === prod.prod_cd);
      if (existing) {
        const nextQty = clampKioskProductOrderQty(prod, existing.quantity + 1);
        return prev.map((l) =>
          l.product.prod_cd === prod.prod_cd ? { ...l, product: prod, quantity: Math.max(1, nextQty) } : l
        );
      }
      return [...prev, { product: prod, quantity: 1 }];
    });
  };

  const handleAdjustCartItemQty = (prod: Product, nextQty: number) => {
    if (nextQty <= 0) {
      updateCartItems((prev) => prev.filter((l) => l.product.prod_cd !== prod.prod_cd));
      return;
    }
    const clamped = clampKioskProductOrderQty(prod, nextQty);
    if (clamped <= 0) {
      updateCartItems((prev) => prev.filter((l) => l.product.prod_cd !== prod.prod_cd));
      return;
    }
    updateCartItems((prev) =>
      prev.map((l) => (l.product.prod_cd === prod.prod_cd ? { ...l, product: prod, quantity: clamped } : l))
    );
  };

  const handleRemoveCartItem = (prodCd: string) => {
    updateCartItems((prev) => prev.filter((l) => l.product.prod_cd !== prodCd));
  };

  const handleClearCart = () => {
    updateCartItems(() => []);
  };

  const handleProceedCartCheckout = () => {
    if (cartItems.length === 0) return;
    if (onCartCheckout) {
      onCartCheckout(cartItems);
      return;
    }
    if (cartItems.length === 1) {
      onProductSelected(cartItems[0].product, cartItems[0].quantity);
    }
  };

  // 회원 전환·목적 전환 시 열려 있던 회원권 상세 확인 모달을 안전하게 닫는다.
  useEffect(() => {
    setDetailProductCd(null);
  }, [memberNo, purposeType]);

  // 전 탭 구경은 비회원에게도 100% 개방 (회원 인증은 회원권/쿠폰 등 자산 귀속 상품 선택 시점에 1회만 수행)
  const handleTabClick = (tabId: number | 'DAILY_PASS') => {
    setDetailProductCd(null);
    setActiveTab(tabId);
    if (typeof tabId === 'number') {
      onActiveTabChange?.(tabId);
    }
  };

  const resolveProductPricing = (prod: Product) => {
    const safeStandardPrice = Number.isFinite(Number(prod.standard_price))
      ? Math.max(0, Number(prod.standard_price))
      : 0;
    const safeSalePrice = Number.isFinite(Number(prod.sale_price))
      ? Number(prod.sale_price)
      : 0;
    const effectiveSalePrice = safeSalePrice > 0 ? safeSalePrice : safeStandardPrice;
    const hasSaleDiscount = safeStandardPrice > effectiveSalePrice;
    const isTargetGroupExclusive = isKioskTargetGroupExclusiveProduct(prod);
    const targetGroupBadge = formatKioskTargetGroupBadge(prod);
    // Why(TargetGroup SSOT): 단체 전용 상품은 백엔드와 동일하게 회원등급 할인(%) 중복 적용을 제외한다.
    const safeDiscountRate = isTargetGroupExclusive
      ? 0
      : normalizeKioskDiscountRatePercent(discountRate);
    const hasGradeDiscount = safeDiscountRate > 0;
    const gradeDiscountAmt = hasGradeDiscount ? Math.round(effectiveSalePrice * (safeDiscountRate / 100)) : 0;
    const finalPrice = Math.max(0, effectiveSalePrice - gradeDiscountAmt);
    const hasAnyDiscount = hasSaleDiscount || hasGradeDiscount;
    const customBadge =
      prod.badge ||
      prod.meta_data?.pos_button?.badge ||
      prod.meta_data?.badges?.[0] ||
      prod.meta_data?.badge ||
      null;
    const displayName = prod.meta_data?.display_nm || prod.display_nm || prod.prod_nm;
    return {
      safeStandardPrice,
      safeDiscountRate,
      hasGradeDiscount,
      finalPrice,
      hasAnyDiscount,
      priceFormatted: finalPrice.toLocaleString(),
      customBadge,
      targetGroupBadge,
      displayName,
    };
  };

  const proceedToProductCheckout = (prod: Product) => {
    setDetailProductCd(null);
    if (!isKioskChannelProduct(prod)) {
      setWarningTitle('판매 제한 안내');
      setWarningMessage('현재 키오스크에서 구매할 수 없는 상품입니다.');
      return;
    }
    const effectiveNowForCheckout = nowOverride ?? TimeMaster.getSyncedDate();
    const saleWindowCheck = evaluateKioskProductSaleWindow(prod, effectiveNowForCheckout);
    if (!saleWindowCheck.sellable) {
      setWarningTitle('판매 기간 안내');
      setWarningMessage(saleWindowCheck.reason || '현재 판매 기간이 아닌 상품입니다.');
      return;
    }
    if (memberNo) {
      const seasonCheck = evaluateKioskSeasonChainingEligibility(
        prod,
        memberAssets,
        effectiveNowForCheckout
      );
      if (!seasonCheck.allowed) {
        setWarningTitle('시즌권 중복 보유 안내');
        setWarningMessage(
          seasonCheck.reason || '이미 시즌 만료일 이후까지 이용 가능한 회원권을 보유 중입니다.'
        );
        return;
      }
      const cooldownCheck = evaluateKioskRepurchaseCooldown(prod, {
        isAuthenticated: true,
        now: effectiveNowForCheckout,
      });
      if (!cooldownCheck.allowed && cooldownCheck.reason === 'COOLDOWN_ACTIVE') {
        setWarningTitle('재구매 보류시간 안내');
        setWarningMessage(
          cooldownCheck.message || '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.'
        );
        return;
      }
    }
    if (
      !memberNo &&
      (prod.logic_type || '').toUpperCase() !== 'DAILY' &&
      !checkIfDaily(prod) &&
      !isKioskGuestWalkinPackage(prod)
    ) {
      if (requiresMemberAuthForKioskProduct(prod)) {
        if (onRequireMemberAuthForProduct) {
          onRequireMemberAuthForProduct(prod, 1);
          return;
        }
        setWarningTitle('회원 인증 필요');
        setWarningMessage('회원 전용 상품입니다. 먼저 회원 인증을 진행해 주세요.');
        return;
      }
    }
    const genderCheck = evaluateKioskGenderEligibility(prod, {
      isAuthenticated: Boolean(memberNo),
      memberGender,
    });
    if (!genderCheck.allowed) {
      if (genderCheck.reason === 'AUTH_REQUIRED' && onRequireMemberAuthForProduct) {
        onRequireMemberAuthForProduct(prod, 1);
        return;
      }
      setWarningTitle(genderCheck.reason === 'AUTH_REQUIRED' ? '회원 인증 필요' : '상품 구매 제한 안내');
      setWarningMessage(genderCheck.message || '선택하신 상품은 성별 제한 상품입니다.');
      return;
    }
    onProductSelected(prod, 1);
  };

  const detailTargetProduct = detailProductCd
    ? filteredProducts.find((p) => p.prod_cd === detailProductCd) ||
      allProducts.find((p) => p.prod_cd === detailProductCd && nonDailyFilter(p)) ||
      null
    : null;
  const detailTargetPricing = detailTargetProduct ? resolveProductPricing(detailTargetProduct) : null;

  return (
    <div 
      className={isDailyPurpose ? 'kiosk-ultra-scrollbar' : undefined}
      style={{
        width: '100%',
        maxWidth: isDailyPurpose ? '980px' : '1052px',
        height: isDailyPurpose ? undefined : 'calc(var(--kiosk-vh, 100vh) - 188px)',
        minHeight: isDailyPurpose ? 0 : '640px',
        maxHeight: isDailyPurpose ? '100%' : 'calc(var(--kiosk-vh, 100vh) - 188px)',
        flex: isDailyPurpose ? '0 1 auto' : undefined,
        overflowY: isDailyPurpose ? 'auto' : 'hidden',
        margin: isDailyPurpose ? '0 auto' : '0 auto',
        padding: isDailyPurpose ? (hasTopDotMap ? '36px 44px' : '42px 46px') : '24px 24px 20px 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: isDailyPurpose ? '24px' : '16px',
        background: '#ffffff',
        borderRadius: isDailyPurpose ? '40px' : '34px',
        border: '1px solid var(--kiosk-border, #DDD8CA)',
        boxShadow: '0 25px 70px rgba(0, 0, 0, 0.16), 0 4px 18px rgba(0, 0, 0, 0.04)',
        boxSizing: 'border-box',
        fontFamily: '"Pretendard", -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif'
      }}
    >
      {/* 상품 매대 헤더 (Apple HIG 통일 — 이중 헤일로 아이콘 + 38px 타이틀 + 60px 닫기 버튼) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
          <div
            style={{
              padding: '7px',
              borderRadius: '50%',
              background: isDailyPurpose ? 'rgba(0, 113, 227, 0.12)' : 'rgba(5, 150, 105, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                background: isDailyPurpose
                  ? 'linear-gradient(145deg, #1a8cff 0%, var(--kiosk-primary, #143B2E) 100%)'
                  : 'linear-gradient(145deg, #10b981 0%, var(--kiosk-primary, #143B2E) 100%)',
                borderRadius: '50%',
                width: '56px',
                height: '56px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: isDailyPurpose
                  ? '0 8px 20px rgba(0, 113, 227, 0.25)'
                  : '0 8px 20px rgba(5, 150, 105, 0.25)',
              }}
            >
              <ShoppingBag size={26} color="#ffffff" strokeWidth={2.5} />
            </div>
          </div>
          <div>
            <h2 style={{ fontSize: '38px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.9px', lineHeight: 1.15 }}>
              {isDailyPurpose ? '일일 타석권 선택 및 결제' : '회원권 · 쿠폰 · 상품 구매'}
            </h2>
            {memberName ? (
              <p style={{ fontSize: '17px', color: '#4b5563', fontWeight: 700, margin: '6px 0 0 0', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ background: 'var(--kiosk-sage-bg, #E3F2EA)', color: 'var(--kiosk-primary, #143B2E)', border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)', padding: '3px 10px', borderRadius: '999px', fontSize: '13px', fontWeight: 800 }}>
                  인증 완료
                </span>
                <span><strong style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>{maskDisplayName(memberName)}</strong> 님 전용 구매</span>
              </p>
            ) : isAutoFaceActive ? (
              <p
                data-testid="product-shop-auto-face-hint"
                style={{ fontSize: '16px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800, margin: '6px 0 0 0' }}
              >
                {isDailyPurpose
                  ? '안면인식기에 얼굴을 비추면 회원 할인가·보유 이용권이 자동 적용됩니다.'
                  : '안면인식기에 얼굴을 비추면 회원 전용 상품·할인가가 자동으로 표시됩니다.'}
              </p>
            ) : !isDailyPurpose ? (
              <p style={{ fontSize: '17px', color: '#515154', fontWeight: 700, margin: '6px 0 0 0' }}>
                회원권·쿠폰은 결제 시 1회 회원 인증이 진행됩니다.
              </p>
            ) : null}
            {isDailyPurpose && typeof maxAssignableMin === 'number' && maxAssignableMin > 0 && (
              <p style={{ fontSize: '15px', color: 'var(--kiosk-amber-ink, #9A5412)', fontWeight: 800, margin: '6px 0 0 0' }}>
                다음 예약({TimeMaster.formatDisplayTime(nextLimitResStartTime, 'KO', '예정')}) 전까지 최대 [{maxAssignableMin}분] 이용 가능
              </p>
            )}
          </div>
        </div>

        {/* 우측 액션: 모달 내 회원 인증/변경 버튼 + 60px 애플 볼드 원형 닫기 버튼 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
          {onReauthenticate && Boolean(memberNo) && (
            <button
              type="button"
              data-testid="product-shop-reauthenticate-btn"
              onClick={onReauthenticate}
              style={{
                height: '50px',
                padding: '0 18px',
                borderRadius: '999px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                color: 'var(--kiosk-ink-mid, #2E3A35)',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              다른 회원으로 변경
            </button>
          )}
          {onSwitchToGuest && Boolean(memberNo) && (
            <button
              type="button"
              data-testid="product-shop-switch-guest-btn"
              onClick={() => {
                setDetailProductCd(null);
                setCartItems([]);
                setWarningMessage(null);
                setWarningTitle(null);
                onSwitchToGuest();
              }}
              style={{
                height: '50px',
                padding: '0 18px',
                borderRadius: '999px',
                background: '#ffffff',
                border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                color: 'var(--kiosk-ink-body, #4D5A54)',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              비회원으로 전환
            </button>
          )}
          {onMemberAuthClick && !memberNo && (
            <button
              type="button"
              data-testid="product-shop-member-auth-btn"
              onClick={onMemberAuthClick}
              style={{
                height: '54px',
                padding: '0 20px',
                borderRadius: '999px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '2px solid #d1d5db',
                color: 'var(--kiosk-ink, #0F241D)',
                fontSize: '16px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                whiteSpace: 'nowrap',
                boxShadow: '0 3px 10px rgba(0, 0, 0, 0.05)',
                transition: 'all 0.15s ease',
              }}
            >
              <UserCheck size={19} strokeWidth={2.5} />
              <span>회원 인증 / 로그인</span>
            </button>
          )}
          <button 
            onClick={onCancel}
            aria-label="돌아가기"
            style={{
              width: '60px',
              height: '60px',
              borderRadius: '50%',
              background: 'var(--kiosk-recessed, #EAE6DA)',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
              transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
              flexShrink: 0
            }}
            onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.92)'; e.currentTarget.style.background = 'var(--kiosk-border, #DDD8CA)'; }}
            onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.background = 'var(--kiosk-recessed, #EAE6DA)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.background = 'var(--kiosk-recessed, #EAE6DA)'; }}
          >
            <X size={28} strokeWidth={2.6} />
          </button>
        </div>
      </div>

      {/* 일일 타석 배정 모드 시 2열 Double-Check 배정 티켓 (AssetSelectModal 동일 위계) */}
      {isDailyPurpose && selectedBay && (() => {
        const shopPreview = TimeMaster.buildBayAllocationPreview({
          bay: selectedBay,
          durationMin: null,
          prepareMin,
          storeCloseTime,
          storeOpenTime,
          isStore24h,
          storeBreakTimes,
          now: nowOverride,
        });
        return (
          <div
            data-testid="product-shop-allocation-banner"
            style={{
              borderRadius: '24px',
              padding: '24px 28px',
              minHeight: '94px',
              boxSizing: 'border-box',
              background: shopPreview.isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)',
              border: shopPreview.isWaitlist ? '2px solid #f59e0b' : '2px solid var(--kiosk-sage-border, #8FC4AA)',
              boxShadow: shopPreview.isWaitlist
                ? '0 8px 20px rgba(217, 119, 6, 0.10)'
                : '0 8px 20px rgba(5, 150, 105, 0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '20px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
              <span style={{ fontSize: '40px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1.1px', fontVariantNumeric: 'tabular-nums', lineHeight: 1.05, whiteSpace: 'nowrap' }}>
                {shopPreview.bayWithFloorLabel}
              </span>
              <span
                style={{
                  padding: '7px 16px',
                  borderRadius: '999px',
                  background: shopPreview.isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)',
                  color: '#ffffff',
                  fontSize: '17px',
                  fontWeight: 900,
                  whiteSpace: 'nowrap',
                }}
              >
                {shopPreview.isWaitlist ? `대기 예약 · 약 ${shopPreview.waitMinutes}분` : '즉시 배정'}
              </span>
            </div>

            <KioskTimeDisplay
              value={shopPreview.startHhmm}
              lang="KO"
              suffix={shopPreview.isWaitlist ? ' 입장 예정' : ' 시작'}
              digitFontSize={36}
              badgeFontSize={18}
              fontWeight={950}
              color={shopPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)'}
              gap={7}
            />
          </div>
        );
      })()}

      {/* 일일 타석권 진입 중 유효 보유 이용권 존재 시 1-Tap 보유 이용권 배정 전환 배너 */}
      {isDailyPurpose && Boolean(memberNo) && assignablePassCountForBay > 0 && onSwitchToMembershipAsset && (
        <div
          data-testid="product-shop-use-membership-banner"
          style={{
            borderRadius: '22px',
            padding: '18px 24px',
            background: 'linear-gradient(135deg, var(--kiosk-sage-bg, #E3F2EA) 0%, var(--kiosk-mint-wash, #F0F7F3) 100%)',
            border: '2px solid #34d399',
            boxShadow: '0 6px 18px rgba(5, 150, 105, 0.10)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
            <span style={{ fontSize: '21px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', letterSpacing: '-0.4px' }}>
              보유 이용권 {assignablePassCountForBay}건 사용 가능
            </span>
            <span style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)' }}>
              일일권을 새로 결제하지 않고 보유 중인 이용권으로 바로 배정할 수 있습니다.
            </span>
          </div>
          <button
            type="button"
            data-testid="product-shop-use-membership-btn"
            onClick={onSwitchToMembershipAsset}
            style={{
              height: '58px',
              padding: '0 24px',
              borderRadius: '16px',
              background: 'linear-gradient(135deg, var(--kiosk-primary, #143B2E) 0%, var(--kiosk-primary, #143B2E) 100%)',
              border: 'none',
              color: '#ffffff',
              fontSize: '19px',
              fontWeight: 900,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              boxShadow: '0 6px 16px rgba(5, 150, 105, 0.28)',
              flexShrink: 0,
            }}
          >
            보유 이용권으로 배정
          </button>
        </div>
      )}

      {/* 동적 카테고리 탭 목록 (회원권 · 쿠폰 · 기타 상품 매대 — 27인치 원거리 시인성 대형 탭) */}
      {!isDailyPurpose && effectiveDisplayCategories.length > 0 && (
        <div
          data-testid="product-shop-category-tabs"
          style={{
            display: 'flex',
            overflowX: 'auto',
            gap: '10px',
            padding: '8px',
            background: 'var(--kiosk-recessed, #EAE6DA)',
            borderRadius: '22px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            flexShrink: 0,
          }}
        >
          {/* 어드민 POS 판매 탭(KIOSK 노출) 또는 데모/미설정 자동 유형별 탭 렌더링 */}
          {effectiveDisplayCategories.map((cat) => {
            const isActive = resolvedActiveTab === cat.category_id;
            const visibleCount = Array.isArray(cat.items) ? cat.items.length : 0;

            return (
              <button
                key={cat.category_id}
                type="button"
                data-testid={`product-shop-tab-${cat.category_id}`}
                onClick={() => handleTabClick(cat.category_id)}
                style={{
                  flex: effectiveDisplayCategories.length <= 4 ? '1' : '0 0 auto',
                  minWidth: '172px',
                  minHeight: '68px',
                  padding: '16px 22px',
                  fontSize: '23px',
                  fontWeight: 900,
                  letterSpacing: '-0.5px',
                  borderRadius: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  border: isActive ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border, #DDD8CA)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  color: isActive ? '#ffffff' : 'var(--kiosk-ink-mid, #2E3A35)',
                  background: isActive ? 'var(--kiosk-ink, #0F241D)' : '#ffffff',
                  boxShadow: isActive
                    ? '0 6px 16px rgba(15, 23, 42, 0.22)'
                    : '0 2px 6px rgba(15, 23, 42, 0.04)',
                  whiteSpace: 'nowrap',
                }}
              >
                <Layers size={22} strokeWidth={2.5} style={{ color: isActive ? '#34d399' : 'var(--kiosk-ink-sub, #5A6862)', flexShrink: 0 }} />
                <span>{cat.name}</span>
                {visibleCount > 0 && (
                  <span
                    style={{
                      fontSize: '16px',
                      fontWeight: 900,
                      padding: '3px 10px',
                      borderRadius: '999px',
                      background: isActive ? 'rgba(255, 255, 255, 0.16)' : 'var(--kiosk-recessed, #EAE6DA)',
                      color: isActive ? 'var(--kiosk-sage-border-soft, #9CCAB3)' : 'var(--kiosk-ink-body, #4D5A54)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {visibleCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 💳 Apple HIG 통일 카드 그리드 (회원권·쿠폰 2열 스펙카드 / 일반 현물 4열 고정 스토어 카드 + 내부 스크롤) */}
      <div
        className={!isDailyPurpose ? 'kiosk-ultra-scrollbar' : undefined}
        style={
          !isDailyPurpose
            ? {
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                paddingRight: '4px',
                paddingBottom: '6px',
              }
            : undefined
        }
      >
      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '260px', fontSize: '20px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>
          상품 정보를 로딩하고 있습니다...
        </div>
      ) : filteredProducts.length > 0 ? (() => {
        const preparedItems = filteredProducts.map((prod) => {
          const isDaily = checkIfDaily(prod);
          const durationMin = getDurationMin(prod);
          const specSummary = buildKioskProductSpecSummary(prod, {
            allStoreFloors,
            zoneLabelMap,
            hasActiveMembership,
            operationMode,
          });
          const {
            safeStandardPrice,
            safeDiscountRate,
            hasGradeDiscount,
            finalPrice,
            hasAnyDiscount,
            priceFormatted,
            customBadge,
            targetGroupBadge,
            displayName,
          } = resolveProductPricing(prod);
          const genderInfo = normalizeTargetGenderLabel(prod);
          const targetGenderNorm = genderInfo.code;
          const genderBadge = genderInfo.label;
          const dailyEligibility =
            isDailyPurpose && isDaily
              ? evaluateDailyPassEligibility(prod, {
                  maxAssignableMin,
                  nextLimitResStartTime,
                  selectedBay,
                  now: nowOverride,
                  allStoreFloors,
                  zoneLabelMap,
                  isStoreClosed,
                  storeClosedReason,
                  storeOpenTime,
                  storeCloseTime,
                  isStore24h,
                })
              : null;
          const isRetailStoreItem = !isDailyPurpose && isKioskRetailStoreProduct(prod);
          const maxOrderQty = resolveKioskProductMaxOrderQty(prod);
          const isSoldOut = isRetailStoreItem && maxOrderQty <= 0;
          const inCartQty = isRetailStoreItem ? (cartQtyByCode.get(prod.prod_cd) || 0) : 0;
          const rawImageUrl = isRetailStoreItem ? resolveKioskProductImageUrl(prod, apiBaseUrl) : null;
          const resolvedImageUrl =
            rawImageUrl && !failedImageCodes[prod.prod_cd] ? rawImageUrl : null;
          const retailSubCat = isRetailStoreItem ? resolveKioskRetailSubCategoryLabel(prod) : null;
          const isLowStock =
            isRetailStoreItem &&
            prod.is_stock_managed === true &&
            maxOrderQty > 0 &&
            maxOrderQty <= 5;
          const cooldownCheck = evaluateKioskRepurchaseCooldown(prod, {
            isAuthenticated: Boolean(memberNo),
            now: nowOverride,
          });
          const isCooldownBlocked =
            Boolean(memberNo) && cooldownCheck.reason === 'COOLDOWN_ACTIVE';
          const isCardDisabled =
            Boolean(dailyEligibility && !dailyEligibility.eligible) ||
            isCooldownBlocked;
          const cardPreview =
            isDailyPurpose && selectedBay && durationMin > 0
              ? TimeMaster.buildBayAllocationPreview({
                  bay: selectedBay,
                  durationMin,
                  prepareMin,
                  storeCloseTime,
                  storeOpenTime,
                  isStore24h,
                  storeBreakTimes,
                  now: nowOverride,
                })
              : null;
          return {
            prod,
            durationMin,
            specSummary,
            safeStandardPrice,
            safeDiscountRate,
            hasGradeDiscount,
            finalPrice,
            hasAnyDiscount,
            priceFormatted,
            customBadge,
            targetGroupBadge,
            targetGenderNorm,
            genderBadge,
            dailyEligibility,
            cooldownCheck,
            isCooldownBlocked,
            isCardDisabled,
            isRetailStoreItem,
            maxOrderQty,
            isSoldOut,
            inCartQty,
            resolvedImageUrl,
            retailSubCat,
            isLowStock,
            displayName,
            cardPreview,
          };
        });

        const activeItems = preparedItems.filter((item) => !item.isCardDisabled);
        const disabledItems = preparedItems.filter((item) => item.isCardDisabled);
        const allActiveAreRetail =
          !isDailyPurpose &&
          activeItems.length > 0 &&
          activeItems.every((item) => item.isRetailStoreItem);
        const tabHasAnyRetailImage = activeItems.some(
          (item) => item.isRetailStoreItem && Boolean(item.resolvedImageUrl)
        );

        const handleProductItemClick = (item: (typeof preparedItems)[number]) => {
          const { prod, isCardDisabled, isSoldOut, isRetailStoreItem, dailyEligibility, isCooldownBlocked, cooldownCheck } = item;
          if (isSoldOut) {
            setWarningTitle('품절 안내');
            setWarningMessage('현재 품절(재고 소진)된 상품입니다.\n다른 상품을 선택해 주세요.');
            return;
          }
          if (isCooldownBlocked) {
            setWarningTitle('재구매 보류시간 안내');
            setWarningMessage(cooldownCheck.message || '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.');
            return;
          }
          if (isCardDisabled && dailyEligibility) {
            setWarningTitle(dailyEligibility.modalTitle || '이용 제한 안내');
            setWarningMessage(dailyEligibility.modalMessage || '현재 선택하실 수 없는 상품입니다.');
            return;
          }
          // 🛒 일반 현물/음료 상품은 터치 시 하단 장바구니에 즉시 +1 담기
          if (isRetailStoreItem) {
            handleAddRetailToCart(prod);
            return;
          }
          // 🎫 회원권·쿠폰·레슨·복합권 등 자산 구매 상품은 결제 전 대형 상세 확인 모달로 조건·시간표를 먼저 안내
          if (shouldOpenMembershipDetailModal({ prod, isDailyPurpose, isRetailStoreItem })) {
            setDetailProductCd(prod.prod_cd);
            return;
          }
          proceedToProductCheckout(prod);
        };

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {activeItems.length > 0 && (
              <div
                data-testid={allActiveAreRetail ? 'retail-store-4col-grid' : 'product-standard-grid'}
                style={{
                  display: 'grid',
                  gridTemplateColumns: allActiveAreRetail
                    ? 'repeat(4, minmax(0, 1fr))'
                    : activeItems.length === 1
                      ? 'minmax(0, 480px)'
                      : 'repeat(2, minmax(0, 1fr))',
                  justifyContent: !allActiveAreRetail && activeItems.length === 1 ? 'center' : 'stretch',
                  gap: allActiveAreRetail ? '12px' : isDailyPurpose ? '20px' : '14px',
                }}
              >
                {activeItems.map((item, idx) => {
                  const {
                    prod,
                    durationMin,
                    specSummary,
                    safeStandardPrice,
                    safeDiscountRate,
                    hasGradeDiscount,
                    finalPrice,
                    hasAnyDiscount,
                    priceFormatted,
                    customBadge,
                    targetGroupBadge,
                    targetGenderNorm,
                    genderBadge,
                    isRetailStoreItem,
                    maxOrderQty,
                    isSoldOut,
                    inCartQty,
                    resolvedImageUrl,
                    retailSubCat,
                    isLowStock,
                    displayName,
                    cardPreview,
                  } = item;

                  // 🛍️ 일반 현물 상품(RETAIL/GOODS/F&B) 전용 4열 고정 비주얼 스토어 카드 (터치=장바구니 +1)
                  if (isRetailStoreItem) {
                    const isGuestAllowed = isKioskGuestPurchasableProduct(prod);
                    const isFnb = retailSubCat?.kind === 'FNB';
                    const showPhotoStage = tabHasAnyRetailImage;
                    const isInCart = inCartQty > 0;

                    return (
                      <div
                        key={prod.prod_cd}
                        data-testid={`product-card-${prod.prod_cd}`}
                        data-card-variant="retail-store"
                        data-in-cart-qty={inCartQty}
                        data-duration={0}
                        data-disabled={isSoldOut ? 'true' : 'false'}
                        className={isSoldOut ? undefined : 'shop-tactile-card'}
                        onClick={() => handleProductItemClick(item)}
                        style={{
                          borderRadius: '20px',
                          border: isSoldOut
                            ? '2px solid var(--kiosk-border-strong, #CCC6B6)'
                            : isInCart
                              ? '2px solid var(--kiosk-primary, #143B2E)'
                              : '1px solid var(--kiosk-border, #DDD8CA)',
                          background: isInCart ? '#f8fffc' : '#ffffff',
                          cursor: isSoldOut ? 'not-allowed' : 'pointer',
                          opacity: isSoldOut ? 0.72 : 1,
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          boxShadow: isSoldOut
                            ? 'none'
                            : isInCart
                              ? '0 10px 24px rgba(5, 150, 105, 0.16), inset 0 1px 0 #ffffff'
                              : '0 6px 18px rgba(15, 23, 42, 0.06), inset 0 1px 0 #ffffff',
                          position: 'relative',
                          overflow: 'hidden',
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* 상단 비주얼 영역: 4열 고정 일정 비율(146px) 스튜디오 썸네일 / 미등록 시 미니멀 아이콘 */}
                        {showPhotoStage ? (
                          <div
                            style={{
                              position: 'relative',
                              width: '100%',
                              height: '146px',
                              background: resolvedImageUrl
                                ? '#f3f5f8'
                                : isFnb
                                  ? 'linear-gradient(145deg, #fff7ed 0%, var(--kiosk-canvas, #F5F3EC) 100%)'
                                  : 'linear-gradient(145deg, var(--kiosk-mint-wash, #F0F7F3) 0%, var(--kiosk-canvas, #F5F3EC) 100%)',
                              borderBottom: '1px solid #eef2f6',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              overflow: 'hidden',
                              flexShrink: 0,
                            }}
                          >
                            {resolvedImageUrl ? (
                              <img
                                src={resolvedImageUrl}
                                alt={displayName}
                                onError={() =>
                                  setFailedImageCodes((prev) => ({ ...prev, [prod.prod_cd]: true }))
                                }
                                style={{
                                  width: '100%',
                                  height: '100%',
                                  objectFit: 'cover',
                                  display: 'block',
                                }}
                              />
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'center',
                                  gap: '6px',
                                }}
                              >
                                <div
                                  style={{
                                    width: '54px',
                                    height: '54px',
                                    borderRadius: '16px',
                                    background: '#ffffff',
                                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                                    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: isFnb ? '#ea580c' : 'var(--kiosk-primary, #143B2E)',
                                  }}
                                >
                                  {isFnb ? (
                                    <Coffee size={26} strokeWidth={2.2} />
                                  ) : (
                                    <ShoppingBag size={26} strokeWidth={2.2} />
                                  )}
                                </div>
                                <span
                                  style={{
                                    fontSize: '12px',
                                    fontWeight: 800,
                                    color: 'var(--kiosk-ink-sub, #5A6862)',
                                    letterSpacing: '-0.2px',
                                  }}
                                >
                                  {retailSubCat?.label || '프로샵 용품'}
                                </span>
                              </div>
                            )}

                            {/* 좌상단: 배지 또는 서브카테고리 */}
                            <div
                              style={{
                                position: 'absolute',
                                top: '8px',
                                left: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                            >
                              {targetGroupBadge ? (
                                <span
                                  data-testid="kiosk-target-group-badge"
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: 900,
                                    padding: '3px 8px',
                                    borderRadius: '999px',
                                    background: '#4f46e5',
                                    color: '#ffffff',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {targetGroupBadge}
                                </span>
                              ) : null}
                              {customBadge ? (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: 900,
                                    padding: '3px 8px',
                                    borderRadius: '999px',
                                    background: 'rgba(15, 23, 42, 0.86)',
                                    color: '#ffffff',
                                  }}
                                >
                                  {customBadge}
                                </span>
                              ) : (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: 800,
                                    padding: '3px 8px',
                                    borderRadius: '999px',
                                    background: 'rgba(255, 255, 255, 0.92)',
                                    color: isFnb ? '#c2410c' : 'var(--kiosk-ink-mid, #2E3A35)',
                                    border: '1px solid rgba(203, 213, 225, 0.8)',
                                  }}
                                >
                                  {retailSubCat?.label || '프로샵 용품'}
                                </span>
                              )}
                            </div>

                            {/* 우상단: 장바구니 수량 뱃지(우선) / 품절 임박 / 비회원 가능 */}
                            <div
                              style={{
                                position: 'absolute',
                                top: '8px',
                                right: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                            >
                              {isInCart ? (
                                <span
                                  data-testid={`cart-badge-${prod.prod_cd}`}
                                  style={{
                                    minWidth: '28px',
                                    height: '28px',
                                    padding: '0 8px',
                                    borderRadius: '999px',
                                    background: 'var(--kiosk-primary, #143B2E)',
                                    color: '#ffffff',
                                    fontSize: '14px',
                                    fontWeight: 950,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    boxShadow: '0 4px 12px rgba(5, 150, 105, 0.35)',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {inCartQty}
                                </span>
                              ) : isLowStock ? (
                                <span
                                  data-testid={`stock-low-badge-${prod.prod_cd}`}
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: 900,
                                    padding: '3px 7px',
                                    borderRadius: '999px',
                                    background: 'rgba(255, 251, 235, 0.96)',
                                    color: 'var(--kiosk-amber-ink, #9A5412)',
                                    border: '1px solid #D9B477',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  품절 임박 · {maxOrderQty}개
                                </span>
                              ) : !memberNo ? (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: 800,
                                    padding: '3px 7px',
                                    borderRadius: '999px',
                                    background: isGuestAllowed
                                      ? 'rgba(236, 253, 245, 0.95)'
                                      : 'rgba(239, 246, 255, 0.95)',
                                    color: isGuestAllowed ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                    border: isGuestAllowed
                                      ? '1px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                                      : '1px solid #BDD4E0',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {isGuestAllowed ? '비회원 구매 가능' : '회원 인증 필요'}
                                </span>
                              ) : null}
                            </div>

                            {isSoldOut && (
                              <div
                                style={{
                                  position: 'absolute',
                                  inset: 0,
                                  background: 'rgba(15, 23, 42, 0.54)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <span
                                  style={{
                                    padding: '6px 16px',
                                    borderRadius: '999px',
                                    background: 'var(--kiosk-ink, #0F241D)',
                                    color: '#ffffff',
                                    fontSize: '14px',
                                    fontWeight: 900,
                                  }}
                                >
                                  품절
                                </span>
                              </div>
                            )}
                          </div>
                        ) : null}

                        {/* 카드 본문: 상품명 + 판매가 + 슬림 담기/수량 컨트롤 */}
                        <div
                          style={{
                            padding: '12px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                            flex: 1,
                            justifyContent: 'space-between',
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            {!showPhotoStage && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: '4px',
                                  flexWrap: 'wrap',
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    fontSize: '12px',
                                    fontWeight: 800,
                                    color: isFnb ? '#c2410c' : 'var(--kiosk-ink-body, #4D5A54)',
                                  }}
                                >
                                  {isFnb ? <Coffee size={13} strokeWidth={2.4} /> : <ShoppingBag size={13} strokeWidth={2.4} />}
                                  <span>{retailSubCat?.label || '프로샵 용품'}</span>
                                </span>
                                {isInCart ? (
                                  <span
                                    data-testid={`cart-badge-${prod.prod_cd}`}
                                    style={{
                                      minWidth: '24px',
                                      height: '24px',
                                      padding: '0 7px',
                                      borderRadius: '999px',
                                      background: 'var(--kiosk-primary, #143B2E)',
                                      color: '#ffffff',
                                      fontSize: '13px',
                                      fontWeight: 950,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                    }}
                                  >
                                    {inCartQty}
                                  </span>
                                ) : isLowStock ? (
                                  <span
                                    data-testid={`stock-low-badge-${prod.prod_cd}`}
                                    style={{
                                      fontSize: '11px',
                                      fontWeight: 900,
                                      padding: '2px 7px',
                                      borderRadius: '999px',
                                      background: 'var(--kiosk-amber-soft, #FAF3E8)',
                                      color: 'var(--kiosk-amber-ink, #9A5412)',
                                      border: '1px solid #D9B477',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    품절 임박 · {maxOrderQty}개
                                  </span>
                                ) : !memberNo ? (
                                  <span
                                    style={{
                                      fontSize: '10px',
                                      fontWeight: 800,
                                      padding: '2px 7px',
                                      borderRadius: '999px',
                                      background: isGuestAllowed ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#F0F5F7',
                                      color: isGuestAllowed ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                      border: isGuestAllowed ? '1px solid var(--kiosk-sage-border-soft, #9CCAB3)' : '1px solid #BDD4E0',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {isGuestAllowed ? '비회원 구매 가능' : '회원 인증 필요'}
                                  </span>
                                ) : null}
                              </div>
                            )}

                            <h3
                              style={{
                                fontSize: '17px',
                                fontWeight: 900,
                                color: 'var(--kiosk-ink, #0F241D)',
                                letterSpacing: '-0.4px',
                                margin: 0,
                                lineHeight: 1.28,
                                wordBreak: 'keep-all',
                                minHeight: '42px',
                              }}
                            >
                              {displayName}
                            </h3>

                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'baseline',
                                justifyContent: 'space-between',
                                gap: '4px',
                                flexWrap: 'wrap',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'baseline', gap: '5px', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                                  판매가
                                </span>
                                <span
                                  style={{
                                    fontSize: '20px',
                                    fontWeight: 950,
                                    color: hasAnyDiscount ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                                    letterSpacing: '-0.5px',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {priceFormatted}원
                                </span>
                                {hasAnyDiscount && (
                                  <span
                                    style={{
                                      fontSize: '12px',
                                      color: '#94a3b8',
                                      textDecoration: 'line-through',
                                      fontWeight: 600,
                                    }}
                                  >
                                    {safeStandardPrice.toLocaleString()}원
                                  </span>
                                )}
                              </div>
                              {genderBadge && (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: 800,
                                    padding: '2px 7px',
                                    borderRadius: '999px',
                                    background: targetGenderNorm === 'F' ? '#fdf2f8' : '#F0F5F7',
                                    color: targetGenderNorm === 'F' ? '#db2777' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                    border:
                                      targetGenderNorm === 'F' ? '1px solid #fbcfe8' : '1px solid #BDD4E0',
                                  }}
                                >
                                  {genderBadge}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* 하단 슬림 액션: 미담김 시 [+ 담기], 담긴 후 [- N개 +] 콤팩트 스테퍼 */}
                          {isSoldOut ? (
                            <div
                              style={{
                                height: '38px',
                                borderRadius: '11px',
                                background: 'var(--kiosk-border, #DDD8CA)',
                                color: 'var(--kiosk-ink-sub, #5A6862)',
                                fontSize: '14px',
                                fontWeight: 900,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              품절
                            </div>
                          ) : isInCart ? (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                height: '38px',
                                borderRadius: '11px',
                                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                                border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                                padding: '0 4px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '4px',
                              }}
                            >
                              <button
                                type="button"
                                aria-label="수량 감소"
                                data-testid={`qty-dec-${prod.prod_cd}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAdjustCartItemQty(prod, inCartQty - 1);
                                }}
                                style={{
                                  width: '30px',
                                  height: '30px',
                                  borderRadius: '8px',
                                  border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                                  background: '#ffffff',
                                  color: 'var(--kiosk-primary, #143B2E)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: 'pointer',
                                  flexShrink: 0,
                                }}
                              >
                                <Minus size={15} strokeWidth={3} />
                              </button>
                              <span
                                data-testid={`qty-value-${prod.prod_cd}`}
                                style={{
                                  fontSize: '15px',
                                  fontWeight: 950,
                                  color: 'var(--kiosk-primary, #143B2E)',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {inCartQty}개 담김
                              </span>
                              <button
                                type="button"
                                aria-label="수량 증가"
                                data-testid={`qty-inc-${prod.prod_cd}`}
                                disabled={inCartQty >= maxOrderQty}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAddRetailToCart(prod);
                                }}
                                style={{
                                  width: '30px',
                                  height: '30px',
                                  borderRadius: '8px',
                                  border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                                  background: inCartQty >= maxOrderQty ? 'var(--kiosk-recessed, #EAE6DA)' : 'var(--kiosk-primary, #143B2E)',
                                  color: inCartQty >= maxOrderQty ? '#94a3b8' : '#ffffff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: inCartQty >= maxOrderQty ? 'not-allowed' : 'pointer',
                                  flexShrink: 0,
                                }}
                              >
                                <Plus size={15} strokeWidth={3} />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              data-testid={`qty-inc-${prod.prod_cd}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleAddRetailToCart(prod);
                              }}
                              style={{
                                width: '100%',
                                height: '38px',
                                borderRadius: '11px',
                                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                                background: 'var(--kiosk-mint-wash, #F0F7F3)',
                                color: 'var(--kiosk-primary, #143B2E)',
                                fontSize: '14px',
                                fontWeight: 900,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '5px',
                                cursor: 'pointer',
                              }}
                            >
                              <Plus size={15} strokeWidth={3} />
                              <span>장바구니 담기</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }

                  const isWaitlistCard = Boolean(cardPreview?.isWaitlist);
                  const typeMeta = resolveProductTypeMeta(
                    specSummary.resolvedLogicType,
                    isWaitlistCard,
                    operationMode,
                    prod.logic_type
                  );
                  const ctaColorClass =
                    isDailyPurpose
                      ? (isWaitlistCard ? 'decision-btn-amber' : 'decision-btn-blue')
                      : 'decision-btn-emerald';
                  const isPar3Pass =
                    specSummary.resolvedLogicType === 'PAR3' ||
                    String(prod.logic_type || '').trim().toUpperCase() === 'PAR3';
                  const isDispenserNonTimePass =
                    operationMode === 'BALL_DISPENSER' &&
                    !isPar3Pass &&
                    (specSummary.resolvedLogicType === 'PERIOD' ||
                      specSummary.resolvedLogicType === 'COUNT' ||
                      specSummary.resolvedLogicType === 'COMPLEX');
                  const hasTimeBenefit =
                    !isDispenserNonTimePass &&
                    specSummary.resolvedLogicType !== 'RETAIL' &&
                    specSummary.resolvedLogicType !== 'RENTAL' &&
                    durationMin > 0;
                  const nonTimeTokens = specSummary.benefitTokens.filter((tok) => {
                    const combined = `${tok.label}${tok.highlight ?? ''}${tok.suffix ?? ''}`;
                    return !(durationMin > 0 && combined.includes(`${durationMin}분`));
                  });

                  // 🎫 회원권·쿠폰·레슨·복합권 매대(PURCHASE_PRODUCT) 전용 2열 슬림 카드 (~195px, 한 화면 10~12개 노출)
                  // Why: 일일권 배정(ALLOCATE_DAILY)의 대형 예상시간/가격 박스를 재사용하면 회원권 10개+ 매장에서
                  //      스크롤 과다·가격 이중 표기·중복 라벨 노이즈가 발생하므로 단일 푸터 2열 슬림 카드로 분리한다.
                  if (!isDailyPurpose) {
                    return (
                      <div
                        key={prod.prod_cd}
                        data-testid={`product-card-${prod.prod_cd}`}
                        data-duration={durationMin}
                        data-disabled="false"
                        data-card-variant="pass-slim"
                        className="shop-tactile-card"
                        onClick={() => handleProductItemClick(item)}
                        style={{
                          padding: '16px 18px 14px 18px',
                          borderRadius: '20px',
                          border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                          background: 'linear-gradient(180deg, #f8fffc 0%, #ffffff 34%)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: '10px',
                          boxShadow: '0 4px 14px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff',
                          position: 'relative',
                          overflow: 'hidden',
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* [1단: 초슬림 유형 라벨 & 우측 변별 배지] */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
                            <span
                              style={{
                                width: '8px',
                                height: '8px',
                                borderRadius: '50%',
                                background: typeMeta.dotColor,
                                flexShrink: 0,
                              }}
                            />
                            <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink-sub, #5A6862)', letterSpacing: '-0.2px', whiteSpace: 'nowrap' }}>
                              {typeMeta.label}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                            {!memberNo && (
                              <span
                                style={{
                                  fontSize: '12px',
                                  fontWeight: 800,
                                  padding: '2px 8px',
                                  borderRadius: '999px',
                                  background: isKioskGuestPurchasableProduct(prod) ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-recessed, #EAE6DA)',
                                  color: isKioskGuestPurchasableProduct(prod) ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-body, #4D5A54)',
                                  border: isKioskGuestPurchasableProduct(prod)
                                    ? '1px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                                    : '1px solid var(--kiosk-border, #DDD8CA)',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {isKioskGuestPurchasableProduct(prod) ? '비회원 구매 가능' : '회원 인증 필요'}
                              </span>
                            )}
                            {genderBadge && (
                              <span style={{
                                fontSize: '12px',
                                fontWeight: 800,
                                padding: '2px 9px',
                                borderRadius: '999px',
                                background: targetGenderNorm === 'F' ? '#fdf2f8' : '#F0F5F7',
                                color: targetGenderNorm === 'F' ? '#db2777' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                border: targetGenderNorm === 'F' ? '1px solid #fbcfe8' : '1px solid #BDD4E0',
                                whiteSpace: 'nowrap',
                              }}>
                                {genderBadge}
                              </span>
                            )}
                            {targetGroupBadge && (
                              <span
                                data-testid="kiosk-target-group-badge"
                                style={{
                                  fontSize: '12px',
                                  fontWeight: 900,
                                  padding: '2px 9px',
                                  borderRadius: '999px',
                                  background: '#eef2ff',
                                  color: '#4338ca',
                                  border: '1px solid #c7d2fe',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {targetGroupBadge}
                              </span>
                            )}
                            {customBadge && (
                              <span style={{
                                fontSize: '12px',
                                fontWeight: 900,
                                padding: '2px 9px',
                                borderRadius: '999px',
                                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                                color: 'var(--kiosk-primary, #143B2E)',
                                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                                whiteSpace: 'nowrap',
                              }}>
                                {customBadge}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* [2단: 상품명 + 핵심 스펙 1줄 + Exception-Only 제한 칩] */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                          <h3 style={{ fontSize: '23px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px', margin: 0, lineHeight: 1.22, wordBreak: 'keep-all' }}>
                            {displayName}
                          </h3>

                          <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' }}>
                            {hasTimeBenefit && (
                              <span
                                style={{
                                  fontSize: '18px',
                                  fontWeight: 900,
                                  color: 'var(--kiosk-primary, #143B2E)',
                                  fontVariantNumeric: 'tabular-nums',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                1회 {durationMin}분
                              </span>
                            )}
                            {nonTimeTokens.map((tok, tokIdx) => (
                              <React.Fragment key={tokIdx}>
                                {(hasTimeBenefit || tokIdx > 0) && (
                                  <span style={{ fontSize: '15px', color: 'var(--kiosk-border-strong, #CCC6B6)', fontWeight: 700 }}>·</span>
                                )}
                                <span style={{ fontSize: '15px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                  {tok.label}
                                  {tok.highlight ? <strong style={{ color: 'var(--kiosk-primary, #143B2E)', fontWeight: 900 }}>{tok.highlight}</strong> : null}
                                  {tok.suffix || ''}
                                </span>
                              </React.Fragment>
                            ))}
                          </div>

                          {specSummary.restrictionChips.length > 0 && (
                            <div
                              data-testid={`product-restriction-chips-${prod.prod_cd}`}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                                flexWrap: 'wrap',
                                marginTop: '2px',
                              }}
                            >
                              {specSummary.restrictionChips.map((chip) => {
                                const chipStyle =
                                  chip.tone === 'amber'
                                    ? { background: 'var(--kiosk-amber-soft, #FAF3E8)', color: 'var(--kiosk-amber-ink, #9A5412)', border: '1px solid var(--kiosk-accent-border, #DEC08F)' }
                                    : chip.tone === 'emerald'
                                      ? { background: 'var(--kiosk-sage-bg, #E3F2EA)', color: 'var(--kiosk-primary, #143B2E)', border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)' }
                                      : { background: 'var(--kiosk-recessed, #EAE6DA)', color: 'var(--kiosk-ink-mid, #2E3A35)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)' };
                                return (
                                  <span
                                    key={chip.key}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      padding: '3px 9px',
                                      borderRadius: '999px',
                                      fontSize: '12px',
                                      fontWeight: 800,
                                      lineHeight: 1.2,
                                      whiteSpace: 'nowrap',
                                      ...chipStyle,
                                    }}
                                  >
                                    {chip.label}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* [3단: 단일 통합 푸터 — 좌 최종가(할인 시 원가 병기) · 우 슬림 선택 및 결제 CTA] */}
                        <div
                          style={{
                            borderTop: '1px solid #eef2f6',
                            paddingTop: '12px',
                            marginTop: 'auto',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                            {hasAnyDiscount && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '12px', color: '#94a3b8', textDecoration: 'line-through', fontWeight: 600 }}>
                                  {safeStandardPrice.toLocaleString()}원
                                </span>
                                <span style={{ fontSize: '11px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', background: '#dcfce7', padding: '1px 6px', borderRadius: '6px' }}>
                                  {hasGradeDiscount ? `${gradeName || 'VIP'} ${safeDiscountRate}%` : '할인가'}
                                </span>
                              </div>
                            )}
                            <span
                              style={{
                                fontSize: '26px',
                                fontWeight: 950,
                                color: hasAnyDiscount ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                                letterSpacing: '-0.7px',
                                lineHeight: 1.08,
                                fontVariantNumeric: 'tabular-nums',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {priceFormatted}원
                            </span>
                          </div>

                          <button
                            type="button"
                            className={`decision-tactile-btn ${ctaColorClass}`}
                            style={{
                              '--decision-sheen-delay': `${(idx % 4) * 0.6}s`,
                              width: 'auto',
                              height: '46px',
                              minHeight: '46px',
                              padding: '0 18px',
                              borderRadius: '13px',
                              fontSize: '16px',
                              fontWeight: 900,
                              gap: '6px',
                              flexShrink: 0,
                              whiteSpace: 'nowrap',
                            } as React.CSSProperties}
                          >
                            <span style={{ position: 'relative', zIndex: 2 }}>
                              선택 및 결제
                            </span>
                            <ArrowRight
                              size={17}
                              strokeWidth={3}
                              className="decision-btn-arrow"
                              aria-hidden="true"
                              style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={prod.prod_cd}
                      data-testid={`product-card-${prod.prod_cd}`}
                      data-duration={durationMin}
                      data-disabled="false"
                      className="shop-tactile-card"
                      onClick={() => handleProductItemClick(item)}
                      style={{
                        padding: '24px 24px 22px 24px',
                        borderRadius: '26px',
                        border: isWaitlistCard
                          ? '2px solid #D9B477'
                          : isDailyPurpose
                            ? '2px solid #BDD4E0'
                            : '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                        background: isWaitlistCard
                          ? 'linear-gradient(180deg, var(--kiosk-amber-soft, #FAF3E8) 0%, #ffffff 42%)'
                          : isDailyPurpose
                            ? 'linear-gradient(180deg, #F0F5F7 0%, #ffffff 42%)'
                            : 'linear-gradient(180deg, #f0fdf8 0%, #ffffff 42%)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: '16px',
                        boxShadow: isWaitlistCard
                          ? '0 12px 30px rgba(217, 119, 6, 0.10), inset 0 1px 0 #ffffff'
                          : isDailyPurpose
                            ? '0 12px 30px rgba(0, 113, 227, 0.09), inset 0 1px 0 #ffffff'
                            : '0 12px 30px rgba(5, 150, 105, 0.09), inset 0 1px 0 #ffffff',
                        position: 'relative',
                        overflow: 'hidden',
                        boxSizing: 'border-box',
                      }}
                    >
                      {/* [1단: 예외 배지 전용(일일권 모드에서는 중복 라벨/영문 생략, 일반 매대는 한글 유형 라벨만 간결 표출)] */}
                      {(!isDailyPurpose || genderBadge || targetGroupBadge || customBadge) && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '10px' }}>
                          {!isDailyPurpose ? (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                              <span
                                style={{
                                  width: '10px',
                                  height: '10px',
                                  borderRadius: '50%',
                                  background: typeMeta.dotColor,
                                  flexShrink: 0,
                                }}
                              />
                              <span style={{ fontSize: '15px', fontWeight: 800, color: '#4b5563', letterSpacing: '-0.2px' }}>
                                {typeMeta.label}
                              </span>
                            </div>
                          ) : <div />}

                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {!isDailyPurpose && !memberNo && (
                              <span
                                style={{
                                  fontSize: '12px',
                                  fontWeight: 800,
                                  padding: '4px 10px',
                                  borderRadius: '999px',
                                  background: isKioskGuestPurchasableProduct(prod) ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#F0F5F7',
                                  color: isKioskGuestPurchasableProduct(prod) ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                  border: isKioskGuestPurchasableProduct(prod)
                                    ? '1px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                                    : '1px solid #BDD4E0',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {isKioskGuestPurchasableProduct(prod) ? '비회원 구매 가능' : '회원 인증 필요'}
                              </span>
                            )}
                            {genderBadge && (
                              <span style={{
                                fontSize: '13px',
                                fontWeight: 800,
                                padding: '5px 12px',
                                borderRadius: '999px',
                                background: targetGenderNorm === 'F' ? '#fdf2f8' : '#F0F5F7',
                                color: targetGenderNorm === 'F' ? '#db2777' : 'var(--kiosk-receipt-blue, #1D4E6B)',
                                border: targetGenderNorm === 'F' ? '1px solid #fbcfe8' : '1px solid #BDD4E0'
                              }}>
                                {genderBadge}
                              </span>
                            )}
                            {targetGroupBadge && (
                              <span
                                data-testid="kiosk-target-group-badge"
                                style={{
                                  fontSize: '13px',
                                  fontWeight: 900,
                                  padding: '5px 12px',
                                  borderRadius: '999px',
                                  background: '#eef2ff',
                                  color: '#4338ca',
                                  border: '1px solid #c7d2fe',
                                }}
                              >
                                {targetGroupBadge}
                              </span>
                            )}
                            {customBadge && (
                              <span style={{
                                fontSize: '13px',
                                fontWeight: 800,
                                padding: '5px 12px',
                                borderRadius: '999px',
                                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                                color: 'var(--kiosk-primary, #143B2E)',
                                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                              }}>
                                {customBadge}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* [2단: 대형 상품명 + 우측 통일 시간 칩(일일권) + 일반 매대 KPI + Exception-Only 제한 칩] */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                          <h3 style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.8px', margin: 0, lineHeight: 1.2, wordBreak: 'keep-all' }}>
                            {displayName}
                          </h3>
                          {isDailyPurpose && hasTimeBenefit && (
                            <span
                              style={{
                                flexShrink: 0,
                                padding: '6px 14px',
                                borderRadius: '999px',
                                fontSize: '17px',
                                fontWeight: 900,
                                fontVariantNumeric: 'tabular-nums',
                                whiteSpace: 'nowrap',
                                background: isWaitlistCard ? 'var(--kiosk-amber-bg, #FAF0E4)' : '#F0F5F7',
                                color: isWaitlistCard ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)',
                                border: isWaitlistCard ? '2px solid #D9B477' : '2px solid #BDD4E0',
                              }}
                            >
                              {cardPreview?.isTruncated && cardPreview.effectiveDurationMin
                                ? `최대 ${cardPreview.effectiveDurationMin}분`
                                : `${durationMin}분`}
                            </span>
                          )}
                        </div>

                        {!isDailyPurpose && (
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                            {hasTimeBenefit && (
                              <span
                                style={{
                                  fontSize: '23px',
                                  fontWeight: 900,
                                  color: isWaitlistCard ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)',
                                  fontVariantNumeric: 'tabular-nums',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                1회 {durationMin}분
                              </span>
                            )}
                            {nonTimeTokens.map((tok, tokIdx) => (
                              <React.Fragment key={tokIdx}>
                                {(hasTimeBenefit || tokIdx > 0) && (
                                  <span style={{ fontSize: '18px', color: 'var(--kiosk-border-strong, #CCC6B6)', fontWeight: 700 }}>·</span>
                                )}
                                <span style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 800, whiteSpace: 'nowrap' }}>
                                  {tok.label}
                                  {tok.highlight ? <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>{tok.highlight}</strong> : null}
                                  {tok.suffix || ''}
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                        )}

                        {specSummary.restrictionChips.length > 0 && (
                          <div
                            data-testid={`product-restriction-chips-${prod.prod_cd}`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              flexWrap: 'wrap',
                              marginTop: '4px'
                            }}
                          >
                            {specSummary.restrictionChips.map((chip) => {
                              const chipStyle =
                                chip.tone === 'amber'
                                  ? { background: 'var(--kiosk-amber-soft, #FAF3E8)', color: 'var(--kiosk-amber-ink, #9A5412)', border: '1px solid var(--kiosk-accent-border, #DEC08F)' }
                                  : chip.tone === 'emerald'
                                    ? { background: 'var(--kiosk-sage-bg, #E3F2EA)', color: 'var(--kiosk-primary, #143B2E)', border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)' }
                                    : { background: 'var(--kiosk-recessed, #EAE6DA)', color: 'var(--kiosk-ink-mid, #2E3A35)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)' };
                              return (
                                <span
                                  key={chip.key}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    padding: '5px 11px',
                                    borderRadius: '999px',
                                    fontSize: '14px',
                                    fontWeight: 800,
                                    lineHeight: 1.2,
                                    whiteSpace: 'nowrap',
                                    ...chipStyle
                                  }}
                                >
                                  {chip.label}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* [3단: 2단 수직 스노우 푸터 — 상 요금 · 하 예상 이용시간 (2줄 깨짐 원천 차단)] */}
                      <DailyPassCardFooter
                        priceFormatted={priceFormatted}
                        hasAnyDiscount={hasAnyDiscount}
                        hasGradeDiscount={hasGradeDiscount}
                        safeStandardPrice={safeStandardPrice}
                        safeDiscountRate={safeDiscountRate}
                        gradeName={gradeName}
                        startHhmm={cardPreview?.startHhmm}
                        endHhmm={cardPreview?.endHhmm}
                        isWaitlist={Boolean(cardPreview?.isWaitlist)}
                        effectiveDurationMin={cardPreview?.effectiveDurationMin}
                        prepareMin={cardPreview?.prepareMin ?? 0}
                      />

                      {/* [4단: 3D 입체 택타일 결제 버튼 (교차 유리 광택 스윕 + 화살표 넛지)] */}
                      <button
                        type="button"
                        className={`decision-tactile-btn shop-tactile-btn ${ctaColorClass}`}
                        style={{ '--decision-sheen-delay': `${(idx % 4) * 0.6}s` } as React.CSSProperties}
                      >
                        <span style={{ position: 'relative', zIndex: 2 }}>
                          {priceFormatted}원 선택 및 결제
                        </span>
                        <ArrowRight
                          size={23}
                          strokeWidth={3}
                          className="decision-btn-arrow"
                          aria-hidden="true"
                          style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 이용 불가 상품 하단 1줄 분리 (AssetSelectModal disabledAssets 패턴 통일 — data-testid & reason 100% 보존) */}
            {disabledItems.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
                {disabledItems.map((item) => {
                  const { prod, durationMin, specSummary, priceFormatted, dailyEligibility, cooldownCheck, isCooldownBlocked, displayName } = item;
                  const disabledBadgeText = isCooldownBlocked
                    ? cooldownCheck.badgeLabel
                    : dailyEligibility?.badgeLabel;
                  return (
                    <div
                      key={prod.prod_cd}
                      data-testid={`product-card-${prod.prod_cd}`}
                      data-duration={durationMin}
                      data-disabled="true"
                      onClick={() => handleProductItemClick(item)}
                      style={{
                        width: '100%',
                        borderRadius: '20px',
                        border: '2px dashed var(--kiosk-border-strong, #CCC6B6)',
                        background: 'var(--kiosk-canvas, #F5F3EC)',
                        opacity: 0.82,
                        cursor: 'not-allowed',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '16px',
                        padding: '16px 22px',
                        boxSizing: 'border-box',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '21px', fontWeight: 800, color: '#4b5563' }}>
                            {displayName}
                          </span>
                          <span style={{ fontSize: '16px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', fontVariantNumeric: 'tabular-nums' }}>
                            {priceFormatted}원
                          </span>
                          {disabledBadgeText && (
                            <span
                              style={{
                                fontSize: '13px',
                                fontWeight: 800,
                                padding: '3px 10px',
                                borderRadius: '999px',
                                background: 'var(--kiosk-amber-bg, #FAF0E4)',
                                color: 'var(--kiosk-amber-ink, #9A5412)',
                                border: '1px solid #D9B477',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {disabledBadgeText}
                            </span>
                          )}
                        </div>
                        {specSummary.restrictionChips.length > 0 && (
                          <div
                            data-testid={`product-restriction-chips-${prod.prod_cd}`}
                            style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
                          >
                            {specSummary.restrictionChips.map((chip) => (
                              <span
                                key={chip.key}
                                style={{
                                  fontSize: '13px',
                                  fontWeight: 700,
                                  color: 'var(--kiosk-ink-body, #4D5A54)',
                                  background: 'var(--kiosk-border, #DDD8CA)',
                                  padding: '3px 9px',
                                  borderRadius: '999px',
                                }}
                              >
                                {chip.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled
                        style={{
                          padding: '9px 16px',
                          borderRadius: '999px',
                          background: '#fef2f2',
                          border: '1px solid #fecaca',
                          color: '#dc2626',
                          fontSize: '15px',
                          fontWeight: 800,
                          whiteSpace: 'nowrap',
                          cursor: 'not-allowed',
                          flexShrink: 0,
                        }}
                      >
                        {dailyEligibility?.buttonLabel || '현재 선택 불가'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })() : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '240px', gap: '10px' }}>
          <span style={{ fontSize: '18px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>
            {isDailyPurpose
              ? '현재 선택 가능한 일일 타석권 상품이 없습니다.'
              : '이 카테고리에는 판매 중인 상품이 없습니다.'}
          </span>
        </div>
      )}
      </div>

      {/* 하단 고정 영역: 일반 현물 탭은 장바구니 도크 / 회원권·쿠폰·일일권 탭은 구매 안내 바 */}
      {hasAnyRetailInFilteredTab ? (
        <div
          data-testid="retail-cart-dock"
          style={{
            flexShrink: 0,
            background: cartItems.length > 0 ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-canvas, #F5F3EC)',
            border: cartItems.length > 0 ? '1px solid #1e293b' : '1px solid var(--kiosk-border, #DDD8CA)',
            borderRadius: '24px',
            padding: cartItems.length > 0 ? '16px 20px' : '14px 20px',
            color: cartItems.length > 0 ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
            boxShadow:
              cartItems.length > 0
                ? '0 16px 36px rgba(15, 23, 42, 0.24)'
                : '0 4px 12px rgba(15, 23, 42, 0.04)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {cartItems.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                <div
                  style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '14px',
                    background: 'var(--kiosk-sage-bg, #E3F2EA)',
                    border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                    color: 'var(--kiosk-primary, #143B2E)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <ShoppingCart size={22} strokeWidth={2.4} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                  <span style={{ fontSize: '16px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                    장바구니가 비어 있습니다
                  </span>
                  <span style={{ fontSize: '14px', fontWeight: 600, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                    위 상품을 터치해 담아주세요 · 결제 후 영수증을 지참해 카운터에서 수령합니다
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled
                data-testid="retail-cart-checkout-btn"
                style={{
                  height: '52px',
                  padding: '0 24px',
                  borderRadius: '16px',
                  border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                  background: 'var(--kiosk-border, #DDD8CA)',
                  color: '#94a3b8',
                  fontSize: '16px',
                  fontWeight: 900,
                  whiteSpace: 'nowrap',
                  cursor: 'not-allowed',
                  flexShrink: 0,
                }}
              >
                0원 결제하기
              </button>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <ShoppingCart size={20} style={{ color: '#34d399', flexShrink: 0 }} strokeWidth={2.5} />
                  <span style={{ fontSize: '17px', fontWeight: 900, color: '#ffffff' }}>장바구니</span>
                  <span
                    data-testid="retail-cart-total-qty"
                    style={{
                      fontSize: '13px',
                      fontWeight: 900,
                      padding: '3px 10px',
                      borderRadius: '999px',
                      background: 'rgba(16, 185, 129, 0.22)',
                      color: 'var(--kiosk-sage-border, #8FC4AA)',
                      border: '1px solid rgba(52, 211, 153, 0.35)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    총 {cartSummary.totalQty}개
                  </span>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: '#94a3b8' }}>
                    결제 후 영수증 지참 · 카운터에서 수령
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="retail-cart-clear-btn"
                  onClick={handleClearCart}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: '10px',
                    background: 'rgba(255, 255, 255, 0.08)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    color: 'var(--kiosk-border-strong, #CCC6B6)',
                    fontSize: '13px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Trash2 size={14} strokeWidth={2.4} />
                  <span>전체 비우기</span>
                </button>
              </div>

              {/* 담긴 품목 리스트 (최대 2줄 스크롤) */}
              <div
                className="kiosk-ultra-scrollbar"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px',
                  maxHeight: '108px',
                  overflowY: 'auto',
                  paddingRight: '4px',
                }}
              >
                {cartItems.map((line) => {
                  const unitP = resolveKioskProductUnitPrice(line.product);
                  const lineTotal = unitP * line.quantity;
                  const maxQ = resolveKioskProductMaxOrderQty(line.product);
                  const nm = line.product.meta_data?.display_nm || line.product.display_nm || line.product.prod_nm;
                  return (
                    <div
                      key={line.product.prod_cd}
                      data-testid={`cart-line-${line.product.prod_cd}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '6px 10px',
                        borderRadius: '12px',
                        background: 'rgba(255, 255, 255, 0.09)',
                        border: '1px solid rgba(255, 255, 255, 0.14)',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '14px',
                          fontWeight: 800,
                          color: 'var(--kiosk-canvas, #F5F3EC)',
                          maxWidth: '180px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {nm}
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <button
                          type="button"
                          aria-label={`${nm} 수량 감소`}
                          onClick={() => handleAdjustCartItemQty(line.product, line.quantity - 1)}
                          style={{
                            width: '26px',
                            height: '26px',
                            borderRadius: '7px',
                            border: '1px solid rgba(255,255,255,0.2)',
                            background: 'rgba(255,255,255,0.1)',
                            color: '#ffffff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <Minus size={13} strokeWidth={3} />
                        </button>
                        <span
                          style={{
                            minWidth: '22px',
                            textAlign: 'center',
                            fontSize: '14px',
                            fontWeight: 900,
                            color: 'var(--kiosk-sage-border, #8FC4AA)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`${nm} 수량 증가`}
                          disabled={line.quantity >= maxQ}
                          onClick={() => handleAddRetailToCart(line.product)}
                          style={{
                            width: '26px',
                            height: '26px',
                            borderRadius: '7px',
                            border: '1px solid rgba(255,255,255,0.2)',
                            background: line.quantity >= maxQ ? 'rgba(255,255,255,0.04)' : 'rgba(16,185,129,0.3)',
                            color: line.quantity >= maxQ ? 'var(--kiosk-ink-sub, #5A6862)' : '#ffffff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: line.quantity >= maxQ ? 'not-allowed' : 'pointer',
                          }}
                        >
                          <Plus size={13} strokeWidth={3} />
                        </button>
                      </div>
                      <span
                        style={{
                          fontSize: '14px',
                          fontWeight: 900,
                          color: '#ffffff',
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {lineTotal.toLocaleString()}원
                      </span>
                      <button
                        type="button"
                        aria-label={`${nm} 삭제`}
                        onClick={() => handleRemoveCartItem(line.product.prod_cd)}
                        style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '999px',
                          border: 'none',
                          background: 'rgba(255,255,255,0.12)',
                          color: 'var(--kiosk-border-strong, #CCC6B6)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <X size={13} strokeWidth={2.8} />
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* 결제 요약 + 대형 결제 버튼 */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '16px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.12)',
                  paddingTop: '12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: '#94a3b8' }}>
                    {discountRate && discountRate > 0 && cartSummary.eligibleGradeBase > 0 ? `회원 등급 할인(${discountRate}%) 예상 합계` : '장바구니 총 결제 금액'}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                    <span
                      style={{
                        fontSize: '30px',
                        fontWeight: 950,
                        color: '#ffffff',
                        letterSpacing: '-0.8px',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {cartSummary.totalDiscountedAmount.toLocaleString()}원
                    </span>
                    {cartSummary.totalBaseAmount > cartSummary.totalDiscountedAmount && (
                      <span style={{ fontSize: '14px', color: '#94a3b8', textDecoration: 'line-through', fontWeight: 600 }}>
                        {cartSummary.totalBaseAmount.toLocaleString()}원
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="retail-cart-checkout-btn"
                  onClick={handleProceedCartCheckout}
                  className="decision-tactile-btn shop-tactile-btn decision-btn-emerald"
                  style={{
                    width: 'auto',
                    minWidth: '300px',
                    height: '58px',
                    padding: '0 28px',
                    borderRadius: '16px',
                    fontSize: '19px',
                  }}
                >
                  <span style={{ position: 'relative', zIndex: 2, whiteSpace: 'nowrap' }}>
                    총 {cartSummary.totalQty}개 · {cartSummary.totalDiscountedAmount.toLocaleString()}원 결제하기
                  </span>
                  <ArrowRight
                    size={22}
                    strokeWidth={3}
                    className="decision-btn-arrow"
                    aria-hidden="true"
                    style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                  />
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div
          style={{
            flexShrink: 0,
            textAlign: 'center',
            padding: '6px 12px 2px 12px',
            fontSize: '14px',
            fontWeight: 700,
            color: 'var(--kiosk-ink-muted, #6A7570)',
          }}
        >
          {isDailyPurpose
            ? '카드 결제 전용 · 현금 결제 및 환불은 안내 데스크에 문의해 주세요.'
            : '카드 결제 전용 · 일반 상품은 영수증 지참 후 카운터 수령 (현금/환불 안내 데스크 문의)'}
        </div>
      )}

      {/* 🎫 회원권·쿠폰·레슨·복합권 대형 상세 조건 확인 모달 (KioskBottomBar 99990 상단 Portal + zoomScale 동기화) */}
      {detailTargetProduct && detailTargetPricing && (
        <MembershipDetailModal
          product={detailTargetProduct}
          displayName={detailTargetPricing.displayName}
          customBadge={detailTargetPricing.customBadge}
          standardPrice={detailTargetPricing.safeStandardPrice}
          finalPrice={detailTargetPricing.finalPrice}
          hasAnyDiscount={detailTargetPricing.hasAnyDiscount}
          hasGradeDiscount={detailTargetPricing.hasGradeDiscount}
          discountRate={detailTargetPricing.safeDiscountRate}
          gradeName={gradeName}
          memberNo={memberNo}
          memberGender={memberGender}
          allStoreFloors={allStoreFloors}
          zoneLabelMap={zoneLabelMap}
          hasActiveMembership={hasActiveMembership}
          memberAssets={memberAssets}
          operationMode={operationMode}
          isForegroundBlocked={Boolean(isForegroundBlocked || warningMessage)}
          nowOverride={nowOverride}
          onConfirmCheckout={() => proceedToProductCheckout(detailTargetProduct)}
          onClose={() => setDetailProductCd(null)}
        />
      )}

      {/* 회원 전용 상품 인증 및 이용 제한 안내 모달 (동기식 alert 대체 · [M-13] KioskBottomBar 99990 상단 Portal 렌더링 + [AUD-M04] zoomScale 동기화) */}
      {warningMessage && (() => {
        const containerEl =
          typeof document !== 'undefined'
            ? (document.querySelector('.kiosk-container') as HTMLElement | null)
            : null;
        const inlineZoom = containerEl?.style?.zoom ? parseFloat(containerEl.style.zoom) : NaN;
        let savedZoom = NaN;
        try {
          savedZoom = parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1');
        } catch {
          savedZoom = 1;
        }
        const portalZoom =
          Number.isFinite(inlineZoom) && inlineZoom > 0
            ? inlineZoom
            : Number.isFinite(savedZoom) && savedZoom > 0
              ? savedZoom
              : 1;
        const modalNode = (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zoom: portalZoom,
          backgroundColor: 'rgba(0, 0, 0, 0.72)',
          backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 99995, // KioskBottomBar(99990) 위, Maintenance/AdminPin(99997+) 아래
          padding: '24px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '28px',
            padding: '36px 32px',
            maxWidth: '440px',
            width: '100%',
            textAlign: 'center',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
            border: '1px solid var(--kiosk-border, #DDD8CA)'
          }}>
            <div
              style={{
                width: '72px',
                height: '72px',
                borderRadius: '50%',
                margin: '0 auto 16px auto',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: warningMessage.includes('다음 예약') || warningTitle?.includes('시간')
                  ? 'var(--kiosk-amber-soft, #FAF3E8)'
                  : warningTitle?.includes('구역')
                    ? '#F0F5F7'
                    : '#fef2f2',
                color: warningMessage.includes('다음 예약') || warningTitle?.includes('시간')
                  ? 'var(--kiosk-amber, #B4691E)'
                  : warningTitle?.includes('구역')
                    ? 'var(--kiosk-primary, #143B2E)'
                    : '#dc2626',
              }}
            >
              {warningMessage.includes('다음 예약') || warningTitle?.includes('시간') ? (
                <Clock size={36} strokeWidth={2.4} />
              ) : warningTitle?.includes('구역') ? (
                <Compass size={36} strokeWidth={2.4} />
              ) : (
                <ShieldAlert size={36} strokeWidth={2.4} />
              )}
            </div>
            <h3 style={{ fontSize: '22px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '12px' }}>
              {warningTitle ||
                (warningMessage.includes('다음 예약')
                  ? '이용 시간 초과 상품 안내'
                  : (warningMessage.includes('전용]') ? '상품 구매 제한 안내' : '회원 인증 필요'))}
            </h3>
            <p style={{ fontSize: '16px', color: '#515154', lineHeight: '1.6', whiteSpace: 'pre-line', marginBottom: '28px', fontWeight: 600 }}>
              {warningMessage}
            </p>
            <button
              onClick={() => {
                setWarningTitle(null);
                setWarningMessage(null);
              }}
              style={{
                width: '100%',
                height: '56px',
                borderRadius: '999px',
                background: 'var(--kiosk-ink, #0F241D)',
                color: '#ffffff',
                fontSize: '18px',
                fontWeight: 800,
                border: 'none',
                cursor: 'pointer',
                boxShadow: '0 8px 18px rgba(0, 0, 0, 0.16)'
              }}
            >
              확인
            </button>
          </div>
        </div>
        );
        return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
      })()}
    </div>
  );
};
