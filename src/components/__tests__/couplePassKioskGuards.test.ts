import { describe, it, expect } from 'vitest';
import {
  validateCompanionTicketUsage,
  type CompanionTargetItem,
} from '../CompanionSetupModal';
import type { MemberAsset } from '../../services/api';
import { formatKioskCoupleBadge } from '../../utils/couplePassBadge';

describe('CP-03 & CP-09: 키오스크 2인 공용 이용권 동반자 사전 차단 및 마스킹 배지 검증', () => {
  it('CP-03: 2인 공용 횟수권(COUNT)을 주회원과 공동이용자가 동시 선택하면 결제 진입 전 즉시 차단한다', () => {
    const sharedCountAsset: MemberAsset = {
      member_item_id: '501',
      item_name: '부부 20회 쿠폰',
      logic_type: 'COUNT',
      rem_count: 15,
      remain_cnt: 15,
      is_couple_shared: true,
      is_co_member_view: false,
      co_member_name: '이영희',
    };
    const targets: CompanionTargetItem[] = [
      {
        bayNo: 1,
        isLeader: true,
        memberNo: 'M-OWNER',
        memberName: '김철수',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 501,
        durationMin: 60,
        price: 0,
      },
      {
        bayNo: 2,
        isLeader: false,
        memberNo: 'M-SPOUSE',
        memberName: '이영희',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 501,
        durationMin: 60,
        price: 0,
      },
    ];

    const err = validateCompanionTicketUsage(targets, [sharedCountAsset]);
    expect(err).toContain('2인 공용 이용권은 주회원과 공동이용자가 동시 배정할 수 없습니다');
  });

  it('CP-03: 2인 공용 시간권(TIME)도 잔여 시간이 충분하더라도 동시 2석 선택 시 사전 차단한다', () => {
    const sharedTimeAsset: MemberAsset = {
      member_item_id: '502',
      item_name: '부부 600분 시간권',
      logic_type: 'TIME',
      remain_min: 500,
      is_couple_shared: true,
      is_co_member_view: true,
      owner_member_name: '김철수',
    };
    const targets: CompanionTargetItem[] = [
      {
        bayNo: 3,
        isLeader: true,
        memberNo: 'M-SPOUSE',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 502,
        durationMin: 60,
        price: 0,
      },
      {
        bayNo: 4,
        isLeader: false,
        memberNo: 'M-OWNER',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 502,
        durationMin: 60,
        price: 0,
      },
    ];

    const err = validateCompanionTicketUsage(targets, [sharedTimeAsset]);
    expect(err).toContain('2인 공용 이용권은 주회원과 공동이용자가 동시 배정할 수 없습니다');
  });

  it('CP-03: 일반 개인 횟수권(비공용)은 동일 회원이 잔여 횟수 내에서 2석 동시 배정 시 허용한다', () => {
    const personalCountAsset: MemberAsset = {
      member_item_id: '503',
      item_name: '개인 10회 쿠폰',
      logic_type: 'COUNT',
      rem_count: 5,
      remain_cnt: 5,
      is_couple_shared: false,
      is_co_member_view: false,
    };
    const targets: CompanionTargetItem[] = [
      {
        bayNo: 1,
        isLeader: true,
        memberNo: 'M-SOLO',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 503,
        durationMin: 60,
        price: 0,
      },
      {
        bayNo: 2,
        isLeader: false,
        memberNo: 'M-SOLO',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 503,
        durationMin: 60,
        price: 0,
      },
    ];

    expect(validateCompanionTicketUsage(targets, [personalCountAsset])).toBeNull();
  });

  it('M-03: 동일 이용권을 2석 이상에 선택했으나 자산 목록(allKnownAssets)에 미매칭이면 Fail-Closed 차단한다', () => {
    const targets: CompanionTargetItem[] = [
      {
        bayNo: 1,
        isLeader: true,
        memberNo: 'M-OWNER',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 999,
        durationMin: 60,
        price: 0,
      },
      {
        bayNo: 2,
        isLeader: false,
        memberNo: 'M-OWNER',
        isGuest: false,
        ticketType: 'MEMBERSHIP',
        memberItemId: 999,
        durationMin: 60,
        price: 0,
      },
    ];

    const err = validateCompanionTicketUsage(targets, []);
    expect(err).toContain('복수 타석 동시 배정이 차단되었습니다');
  });

  it('CP-09: 키오스크 공용 이용권 배지는 주회원/공동이용자 이름을 마스킹하여 반환하고 비공용은 null 반환한다', () => {
    expect(formatKioskCoupleBadge({ is_couple_shared: false, is_co_member_view: false })).toBeNull();
    expect(
      formatKioskCoupleBadge({
        is_couple_shared: true,
        is_co_member_view: false,
        co_member_name: '이영희',
      })
    ).toBe('2인 공용 · 공동 이*희');
    expect(
      formatKioskCoupleBadge({
        is_couple_shared: true,
        is_co_member_view: true,
        owner_member_name: '김철수',
      })
    ).toBe('2인 공용 · 주회원 김*수');
    expect(
      formatKioskCoupleBadge({
        is_couple_shared: true,
        is_co_member_view: false,
        co_member_name: null,
      })
    ).toBe('2인 공용');
  });
});
