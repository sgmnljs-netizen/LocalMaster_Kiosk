import { kioskHardwareBridge } from '../services/hardware/services/HardwareBridgeClient';
import type { ReceiptPrintData, ReceiptStoreData, PrintResult } from '../services/hardware/types/hardware_types';
import { TimeMaster } from './timeMaster';

export interface KioskBayAllocationSlipOptions {
  bayNo: number | string;
  oldBayNo?: number | string;
  floor?: string | number | null;
  resId?: string;
  memberName?: string;
  memberNo?: string | null;
  productName?: string;
  actionLabel?: string;
  checkinMode?: string;
  durationMin?: number;
  startTime?: string | null;
  endTime?: string | null;
  remainInfo?: string;
  extraNote?: string;
  storeInfo: ReceiptStoreData;
  tradeDt?: string;
}

export interface KioskLockerSlipOptions {
  lockerNo: number | string;
  memberName?: string;
  memberNo?: string | null;
  productName?: string;
  actionLabel?: string;
  startDate?: string | null;
  endDate?: string | null;
  days?: number;
  extraNote?: string;
  storeInfo: ReceiptStoreData;
  tradeDt?: string;
}

export interface KioskDispenserSlipOptions {
  passId?: string;
  memberName?: string;
  memberNo?: string | null;
  productName?: string;
  isDaily?: boolean;
  remainingQuota?: number | null;
  totalQuota?: number | null;
  locationLabel?: string | null;
  storeInfo: ReceiptStoreData;
  tradeDt?: string;
}

export function formatKioskHhMm(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (/^\d{3,4}$/.test(trimmed)) {
    const padded = trimmed.padStart(4, '0');
    const hh = Number(padded.slice(0, 2));
    const mm = Number(padded.slice(2, 4));
    if ((hh === 24 && mm === 0) || (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) {
      return `${padded.slice(0, 2)}:${padded.slice(2, 4)}`;
    }
  }
  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (colonMatch) {
    const hhStr = colonMatch[1].padStart(2, '0');
    const mmStr = colonMatch[2];
    const hh = Number(hhStr);
    const mm = Number(mmStr);
    if ((hh === 24 && mm === 0) || (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) {
      return `${hhStr}:${mmStr}`;
    }
  }
  if (trimmed.includes('T') || /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(trimmed)) {
    const d = TimeMaster.parseIsoAsKstDate(trimmed);
    if (!isNaN(d.getTime())) {
      const { hours, minutes } = TimeMaster.getKstParts(d);
      return `${hours}:${minutes}`;
    }
  }
  return trimmed;
}

export function formatKioskYmd(raw?: string | null): string {
  if (!raw) return '-';
  const clean = String(raw).replace(/[^0-9]/g, '');
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return String(raw).slice(0, 10);
}

export function buildKioskBayAllocationSlipPayload(options: KioskBayAllocationSlipOptions): ReceiptPrintData {
  const nowStr = options.tradeDt || TimeMaster.formatKstDateTime(new Date());
  const startHhMm = formatKioskHhMm(options.startTime) || nowStr.slice(11, 16);
  const endHhMm = formatKioskHhMm(options.endTime);

  const isMoveBay = options.checkinMode === 'MOVE_BAY';
  const isPreCheckin = options.checkinMode === 'PRE_CHECKIN';
  const isPendingWait = options.checkinMode === 'PENDING_WAIT';
  const isWaitlist = options.checkinMode === 'WAITLIST_ASSIGNED';
  const isReprint = options.checkinMode === 'REPRINT';

  const headerMessage = isMoveBay
    ? '★ [ 타 석 이 동 확 인 표 ] ★'
    : isPreCheckin
      ? '★ [ 사 전 체 크 인 확 인 표 ] ★'
      : isPendingWait
        ? '★ [ 체 크 인 대 기 확 인 표 ] ★'
        : isWaitlist
          ? '★ [ 타 석 대 기 예 약 표 ] ★'
          : isReprint
            ? '★ [ 타 석 배 정 표 (재출력) ] ★'
            : '★ [ 타 석 배 정 표 ] ★';

  const floorStr = options.floor
    ? String(options.floor).toUpperCase().endsWith('F') || String(options.floor).includes('층')
      ? String(options.floor)
      : `${options.floor}F`
    : '';

  const rawBayStr = String(options.bayNo ?? '').trim();
  const bayStr = /^\d+$/.test(rawBayStr)
    ? `${rawBayStr.padStart(2, '0')}번 타석`
    : (rawBayStr || '미지정 타석');

  const rawOldBayStr =
    options.oldBayNo !== undefined && options.oldBayNo !== null
      ? String(options.oldBayNo).trim()
      : '';
  const oldBayStr = rawOldBayStr
    ? (/^\d+$/.test(rawOldBayStr) ? `${rawOldBayStr.padStart(2, '0')}번` : rawOldBayStr)
    : '';

  const badgeText = isMoveBay && oldBayStr
    ? `${oldBayStr} → ${bayStr}`
    : (floorStr && !bayStr.includes(floorStr) ? `${floorStr} - ${bayStr}` : bayStr);

  const resolvedActionLabel = options.actionLabel || (
    isMoveBay
      ? '타석 이동'
      : isPreCheckin
        ? '사전예약 체크인'
        : isPendingWait
          ? '체크인 대기'
          : isWaitlist
            ? '타석 대기 예약'
            : isReprint
              ? '배정표 재출력'
              : '타석 배정'
  );

  const timeRangeStr = endHhMm ? `${startHhMm} ~ ${endHhMm}` : `${startHhMm} ~ 종료시`;
  const durationLabelStr = options.durationMin && options.durationMin > 0 ? `${options.durationMin}분` : '';

  const footerMessage = isMoveBay
    ? `변경된 ${bayStr}으로 이동하여 연습을 계속해 주십시오.`
    : isPreCheckin
      ? '예약시간 정각에 타석 전원이 자동 가동됩니다.'
      : isPendingWait
        ? '앞 타임 종료 즉시 타석이 가동됩니다.'
        : isWaitlist
          ? '앞 타임 종료 후 지정 시각부터 입장해 주십시오.'
          : '';

  const cleanTimeToken = startHhMm.replace(/[^0-9]/g, '') || nowStr.slice(11, 16).replace(/[^0-9]/g, '');
  const cleanBayToken = String(options.bayNo).replace(/[^0-9A-Za-z]/g, '') || '0';

  return {
    sale_id: options.resId ? `SLIP-${options.resId}` : `SLIP-BAY-${cleanBayToken}-${Date.now()}`,
    receipt_no: options.resId ? `TICK-${options.resId.slice(-6)}` : `BAY-${cleanBayToken}-${cleanTimeToken}`,
    trade_dt: nowStr,
    bay_no: options.bayNo,
    bayNo: options.bayNo,
    use_minutes: options.durationMin,
    useMinutes: options.durationMin,
    start_time: startHhMm,
    startTime: startHhMm,
    end_time: endHhMm || undefined,
    endTime: endHhMm || undefined,
    member_name: options.memberName || '회원',
    member_no: options.memberNo || undefined,
    pay_method: 'ALLOCATION_SLIP',
    client_type: 'KIOSK',
    store_info: options.storeInfo,
    items: [
      {
        name: badgeText,
        qty: 1,
        unit_price: 0,
        amount: 0,
      },
    ],
    tax_summary: {
      supply_amt: 0,
      tax_amt: 0,
      tax_free_amt: 0,
      total_amt: 0,
      discount_amt: 0,
      pay_amt: 0,
    },
    slip_meta: {
      title: headerMessage,
      badge_text: badgeText,
      action_label: resolvedActionLabel,
      product_name: options.productName || '타석 이용',
      time_range: timeRangeStr,
      duration_label: durationLabelStr,
      remain_info: options.remainInfo || '',
      extra_note: options.extraNote || '',
    },
    barcode_text: `BAY-${cleanBayToken}-${cleanTimeToken}`,
    header_message: headerMessage,
    footer_message: footerMessage,
    print_mode: 'AUTO',
    open_cash_drawer: false,
  };
}

export async function printKioskBayAllocationSlip(options: KioskBayAllocationSlipOptions): Promise<PrintResult> {
  const payload = buildKioskBayAllocationSlipPayload(options);
  return kioskHardwareBridge.printReceipt(payload);
}

export function buildKioskLockerSlipPayload(options: KioskLockerSlipOptions): ReceiptPrintData {
  const nowStr = options.tradeDt || TimeMaster.formatKstDateTime(new Date());
  const startDateStr = formatKioskYmd(options.startDate);
  const endDateStr = formatKioskYmd(options.endDate);
  const cleanLockerStr = String(options.lockerNo).replace(/번$/, '').trim();
  const badgeText = `라카 NO. ${cleanLockerStr}번`;
  const durationLabel = options.days && options.days > 0 ? `${options.days}일` : '';

  return {
    sale_id: `SLIP-LOCKER-${cleanLockerStr}-${Date.now()}`,
    receipt_no: `LCK-${cleanLockerStr}-${nowStr.slice(11, 16).replace(':', '')}`,
    trade_dt: nowStr,
    member_name: options.memberName || '회원',
    member_no: options.memberNo || undefined,
    pay_method: 'LOCKER_SLIP',
    client_type: 'KIOSK',
    store_info: options.storeInfo,
    items: [
      {
        name: badgeText,
        qty: 1,
        unit_price: 0,
        amount: 0,
      },
    ],
    tax_summary: {
      supply_amt: 0,
      tax_amt: 0,
      tax_free_amt: 0,
      total_amt: 0,
      discount_amt: 0,
      pay_amt: 0,
    },
    slip_meta: {
      title: '★ [ 라 카 배 정 확 인 증 ] ★',
      badge_text: badgeText,
      action_label: options.actionLabel || '라카 대여/연장',
      product_name: options.productName || `${cleanLockerStr}번 개인 사물함`,
      start_date: startDateStr,
      end_date: endDateStr,
      duration_label: durationLabel,
      extra_note: options.extraNote || '',
    },
    barcode_text: `LCK-${cleanLockerStr.replace(/[^0-9A-Za-z-]/g, '') || '0'}`,
    header_message: '★ [ 라 카 배 정 확 인 증 ] ★',
    footer_message: '기간 만료 후 미연장 시 보관 물품이 회수될 수 있으니 만료일을 확인해 주세요.',
    print_mode: 'AUTO',
    open_cash_drawer: false,
  };
}

export async function printKioskLockerSlip(options: KioskLockerSlipOptions): Promise<PrintResult> {
  const payload = buildKioskLockerSlipPayload(options);
  return kioskHardwareBridge.printReceipt(payload);
}

/**
 * 무타석 볼 배급기(BALL_DISPENSER) 4.6~5.0cm 초절약 에코 입실 확인표 페이로드 생성.
 * - Why: 안면인식 배급기이므로 2cm 출입 바코드 및 8.5cm 사업자/세무 영역을 제거하고
 *   pay_method='ALLOCATION_SLIP' + slip_meta.is_dispenser_slip=true로 L1 하위호환을 유지한다.
 */
export function buildKioskDispenserSlipPayload(options: KioskDispenserSlipOptions): ReceiptPrintData {
  const sanitizeSlipField = (raw?: string | null): string =>
    String(raw || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\[(S|T|C|Q|B|L)\]/gi, '($1)')
      .replace(/\s+/g, ' ')
      .trim();

  const nowStr = options.tradeDt || TimeMaster.formatKstDateTime(new Date());
  const isDaily = Boolean(options.isDaily);
  const prodName = sanitizeSlipField(options.productName) || (isDaily ? '일일 볼배급권' : '정기 이용권');
  const safeLocation = sanitizeSlipField(options.locationLabel) || '볼 배급기';
  const isUnlimited = options.totalQuota === null || options.totalQuota === undefined;
  const rawTotalNum = isUnlimited ? 0 : Number(options.totalQuota);
  const safeTotal = Number.isFinite(rawTotalNum) ? Math.max(0, Math.floor(rawTotalNum)) : 0;
  const rawRemNum = isUnlimited ? 0 : Number(options.remainingQuota ?? safeTotal);
  const safeRem = Number.isFinite(rawRemNum) ? Math.max(0, Math.floor(rawRemNum)) : safeTotal;

  const heroText = isUnlimited
    ? '당일 무제한 이용 가능'
    : isDaily
      ? `${prodName} (${safeRem}/${safeTotal}회)`
      : `오늘 ${safeRem} / ${safeTotal}회 가능`;

  const rawMemberName = sanitizeSlipField(options.memberName);
  const displayCustomerName = isDaily
    ? (!rawMemberName || /^(일일방문객|비회원|일일타석 고객|일일 고객|방문 고객)(\s*\([^)]*\))?$/i.test(rawMemberName)
        ? '일일방문객'
        : rawMemberName)
    : (rawMemberName || '회원');

  const safeMemberNo = sanitizeSlipField(options.memberNo);
  const tokenSuffix = (options.passId || safeMemberNo || String(Date.now())).replace(/[^0-9A-Za-z]/g, '').slice(-8) || '0000';

  return {
    sale_id: options.passId ? `SLIP-DISP-${options.passId}` : `SLIP-DISP-${tokenSuffix}-${Date.now()}`,
    receipt_no: `DSP-${tokenSuffix.slice(-6)}`,
    trade_dt: nowStr,
    member_name: displayCustomerName,
    member_no: safeMemberNo || undefined,
    pay_method: 'ALLOCATION_SLIP',
    client_type: 'KIOSK',
    store_info: options.storeInfo,
    items: [
      {
        name: heroText,
        qty: 1,
        unit_price: 0,
        amount: 0,
      },
    ],
    tax_summary: {
      supply_amt: 0,
      tax_amt: 0,
      tax_free_amt: 0,
      total_amt: 0,
      discount_amt: 0,
      pay_amt: 0,
    },
    slip_meta: {
      is_dispenser_slip: true,
      is_daily_dispenser: isDaily,
      title: '[ 볼 배 급 입 실 확 인 표 ]',
      badge_text: heroText,
      action_label: isDaily ? '일일권' : prodName,
      product_name: prodName,
      location_label: safeLocation,
      guide_text: '바구니 올리기 → [인증] → 얼굴 인증',
      extra_note: isDaily ? '※ 안면인식 문의 시 위 임시번호 제시' : '',
    },
    barcode_text: '',
    header_message: '[ 볼 배 급 입 실 확 인 표 ]',
    footer_message: '',
    print_mode: 'AUTO',
    open_cash_drawer: false,
  };
}

export async function printKioskDispenserSlip(options: KioskDispenserSlipOptions): Promise<PrintResult> {
  const payload = buildKioskDispenserSlipPayload(options);
  return kioskHardwareBridge.printReceipt(payload);
}

export interface KioskShortgameTicketSlipOptions {
  seqDisplay: string;
  shortgameLabel: string;
  productName?: string;
  categoryName?: string;
  memberName?: string;
  memberNo?: string | null;
  issuedAt?: string | null;
  expiresAt?: string | null;
  expectedMin?: number;
  storeInfo: ReceiptStoreData;
  tradeDt?: string;
}

export function buildKioskShortgameTicketSlipPayload(
  options: KioskShortgameTicketSlipOptions
): ReceiptPrintData {
  const nowStr = options.tradeDt || TimeMaster.formatKstDateTime(new Date());
  const categoryTitle = (options.categoryName || '숏게임').trim();
  const seqDisplay = (options.seqDisplay || '#001').trim();
  const holeLabel = (options.shortgameLabel || options.productName || '입장권').trim();
  const issuedHhMm = formatKioskHhMm(options.issuedAt) || nowStr.slice(11, 16);
  const expiresHhMm = formatKioskHhMm(options.expiresAt);
  const durationLabel =
    options.expectedMin && options.expectedMin > 0
      ? `${options.expectedMin}분 (권장)`
      : '무제한 (당일)';
  const seqToken = seqDisplay.replace(/[^A-Za-z0-9]/g, '') || '001';

  return {
    sale_id: `SLIP-SG-${seqToken}-${Date.now()}`,
    receipt_no: `SG-${seqToken}`,
    trade_dt: nowStr,
    member_name: options.memberName || '비회원',
    member_no: options.memberNo || undefined,
    pay_method: 'SHORTGAME_SLIP',
    client_type: 'KIOSK',
    store_info: options.storeInfo,
    items: [
      {
        name: `${seqDisplay} ${holeLabel}`,
        qty: 1,
        unit_price: 0,
        amount: 0,
      },
    ],
    tax_summary: {
      supply_amt: 0,
      tax_amt: 0,
      tax_free_amt: 0,
      total_amt: 0,
      discount_amt: 0,
      pay_amt: 0,
    },
    slip_meta: {
      is_shortgame_ticket: true,
      category_name: categoryTitle,
      seq_display: seqDisplay,
      badge_text: seqDisplay,
      shortgame_label: holeLabel,
      product_name: options.productName || holeLabel,
      issued_at: issuedHhMm,
      expires_at: expiresHhMm || undefined,
      duration_label: durationLabel,
    },
    barcode_text: '',
    header_message: `[ ${categoryTitle} 입 장 권 ]`,
    footer_message: expiresHhMm
      ? `유효시각 ~${expiresHhMm} · 입장 시 직원에게 제시해 주세요.`
      : '입장 시 현장 직원에게 제시해 주세요.',
    print_mode: 'AUTO',
    open_cash_drawer: false,
  };
}

export async function printKioskShortgameTicketSlip(
  options: KioskShortgameTicketSlipOptions
): Promise<PrintResult> {
  const payload = buildKioskShortgameTicketSlipPayload(options);
  return kioskHardwareBridge.printReceipt(payload);
}
