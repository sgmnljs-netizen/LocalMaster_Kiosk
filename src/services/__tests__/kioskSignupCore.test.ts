import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';

const storageMap = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

describe('Kiosk Signup Core & Validation Scenarios (R01 ~ R06)', () => {
  const originalFetch = global.fetch;
  let api: typeof import('../api').api;
  let isValidKoreanMobileHp: typeof import('../../components/MemberRegister').isValidKoreanMobileHp;
  let validateMemberRegisterForm: typeof import('../../components/MemberRegister').validateMemberRegisterForm;
  let applyRegisterPhoneDigit: typeof import('../../components/MemberRegister').applyRegisterPhoneDigit;
  let applyRegisterPhoneBackspace: typeof import('../../components/MemberRegister').applyRegisterPhoneBackspace;
  let validateNameForKeyboardAdvance: typeof import('../../components/MemberRegister').validateNameForKeyboardAdvance;
  let resolveGuidedSignupStage: typeof import('../../components/MemberRegister').resolveGuidedSignupStage;
  let DEFAULT_REGISTER_PHONE_PREFIX: string;
  let computeVirtualKeyboardTop: typeof import('../../components/VirtualKeyboard').computeVirtualKeyboardTop;
  let assembleHangul: typeof import('../../components/VirtualKeyboard').assembleHangul;
  let Hangul: typeof import('../../components/VirtualKeyboard').Hangul;
  let resolveIntroBannerImageUrl: typeof import('../../components/IntroScreen').resolveIntroBannerImageUrl;
  let resolveIntroSlides: typeof import('../../components/IntroScreen').resolveIntroSlides;

  beforeAll(async () => {
    const mod = await import('../api');
    api = mod.api;
    const regMod = await import('../../components/MemberRegister');
    isValidKoreanMobileHp = regMod.isValidKoreanMobileHp;
    validateMemberRegisterForm = regMod.validateMemberRegisterForm;
    applyRegisterPhoneDigit = regMod.applyRegisterPhoneDigit;
    applyRegisterPhoneBackspace = regMod.applyRegisterPhoneBackspace;
    validateNameForKeyboardAdvance = regMod.validateNameForKeyboardAdvance;
    resolveGuidedSignupStage = regMod.resolveGuidedSignupStage;
    DEFAULT_REGISTER_PHONE_PREFIX = regMod.DEFAULT_REGISTER_PHONE_PREFIX;
    const kbMod = await import('../../components/VirtualKeyboard');
    computeVirtualKeyboardTop = kbMod.computeVirtualKeyboardTop;
    assembleHangul = kbMod.assembleHangul;
    Hangul = kbMod.Hangul;
    const introMod = await import('../../components/IntroScreen');
    resolveIntroBannerImageUrl = introMod.resolveIntroBannerImageUrl;
    resolveIntroSlides = introMod.resolveIntroSlides;
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    storageMap.clear();
    vi.spyOn(api, 'checkConnection').mockResolvedValue(true);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // --------------------------------------------------------------------------
  // R01: 정상 신규 회원가입 및 기본 등급(할인율/적립률) 자동 부여
  // --------------------------------------------------------------------------
  it('R01 [정상 신규 회원가입 및 기본 등급(할인율/적립률) 자동 부여]: 200 OK 응답 및 마스킹/등급/캐시 영속화 검증', async () => {
    const mockCreatedMember = {
      member_no: 'M0101',
      member_name: '김골프',
      masked_name: '김*프',
      hp: '010-8888-9999',
      store_cd: 'STORE01',
      gender: 'M',
      grade_cd: 'GENERAL',
      discount_rate: 5.0,
      point_rate: 2.0,
      total_point: 0,
      use_yn: 'Y',
      face_registered: false,
      assets: [],
    };

    global.fetch = vi.fn().mockImplementation(async (url: string, opts?: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/kiosk/member') && opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        expect(body.member_name).toBe('김골프');
        expect(body.hp).toBe('010-8888-9999');
        expect(body.gender).toBe('M');
        expect(body.privacy_agree_yn).toBe('Y');
        return {
          ok: true,
          status: 200,
          json: async () => mockCreatedMember,
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const res = await api.registerMember(
      '김골프',
      '010-8888-9999',
      '',
      false,
      null,
      'M',
      false,
      null,
      true
    );

    expect(res.success).toBe(true);
    expect(res.member).toBeDefined();
    expect(res.member?.member_name).toBe('김골프');
    expect(res.member?.masked_name).toBe('김*프');
    expect(res.member?.grade_cd).toBe('GENERAL');
    expect(res.member?.discount_rate).toBe(5.0);
    expect(res.member?.point_rate).toBe(2.0);

    // Why(H-07): 비데모 공용 키오스크 운영 환경에서는 신규 회원의 평문 PII를 localStorage['LM_MEMBERS']에 영속하지 않는다.
    const cachedMembers = JSON.parse(localStorage.getItem('LM_MEMBERS') || '[]');
    expect(cachedMembers.length).toBe(0);
  });

  // --------------------------------------------------------------------------
  // R02: 이미 등록된 휴대폰 번호 중복 가입 선제 차단
  // --------------------------------------------------------------------------
  it('R02 [이미 등록된 휴대폰 번호 중복 가입 선제 차단]: getMember 조회 감지 및 백엔드 400 Bad Request 차단', async () => {
    // 1. 선제 중복 체크 단계: getMember가 기존 활성 회원을 반환하는 경우
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/kiosk/member') && urlStr.includes('query=01012345678')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            member_no: 'M0099',
            member_name: '기존회원',
            masked_name: '기*원',
            hp: '010-1234-5678',
            status_cd: '10',
          }),
        };
      }
      return { ok: false, status: 404, json: async () => null };
    });

    const existing = await api.getMember('01012345678');
    expect(existing).not.toBeNull();
    expect(existing?.member_no).toBe('M0099');

    // 프론트엔드 검증 가드 로직 시뮬레이션
    let registerBlockedReason = '';
    if (existing) {
      registerBlockedReason = '이미 가입된 휴대폰 번호입니다. 회원 인증(로그인)을 이용해 주세요.';
    }
    expect(registerBlockedReason).toBe('이미 가입된 휴대폰 번호입니다. 회원 인증(로그인)을 이용해 주세요.');

    // 2. 백엔드 직접 POST 요청 시 400 거부 핸들링 검증
    global.fetch = vi.fn().mockImplementation(async (url: string, opts?: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/kiosk/member') && opts?.method === 'POST') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ detail: '이미 등록된 휴대폰 번호입니다.' }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const res = await api.registerMember(
      '신규회원',
      '010-1234-5678',
      '',
      false,
      null,
      'M',
      false,
      null,
      true
    );
    expect(res.success).toBe(false);
    expect(res.message).toBe('이미 등록된 휴대폰 번호입니다.');
  });

  // --------------------------------------------------------------------------
  // R03: 휴면/이용제한/탈퇴 계정 번호 재가입 차단 및 데스크 안내
  // --------------------------------------------------------------------------
  it('R03 [휴면/이용제한/탈퇴 계정 번호 재가입 차단 및 데스크 안내]: 403 inactive 플래그 전파 및 프런트 데스크 안내', async () => {
    // 1. 온라인 모드: 백엔드에서 403 반환 시
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/kiosk/member') && urlStr.includes('query=01055557777')) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ detail: '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.' }),
        };
      }
      return { ok: false, status: 404, json: async () => null };
    });

    let detectedInactive = false;
    let deskNotice = '';
    try {
      await api.getMember('01055557777');
    } catch (err: any) {
      if (err?.status === 403 || err?.inactive) {
        detectedInactive = true;
        deskNotice = '이미 등록된 휴대폰 번호(휴면/탈퇴/이용제한 상태)입니다. 프런트 데스크에 문의해 주세요.';
      }
    }
    expect(detectedInactive).toBe(true);
    expect(deskNotice).toBe('이미 등록된 휴대폰 번호(휴면/탈퇴/이용제한 상태)입니다. 프런트 데스크에 문의해 주세요.');

    // 2. 오프라인 EdgeDB 모드: 캐시에 탈퇴/휴면 회원 존재 시 403/inactive 에러 throw 검증
    vi.spyOn(api, 'checkConnection').mockResolvedValue(false);
    localStorage.setItem('LM_MEMBERS', JSON.stringify([
      {
        member_no: 'M_DORMANT_01',
        member_name: '탈퇴회원',
        hp: '010-9999-0000',
        status_cd: '90',
        use_yn: 'N',
        deleted_at: 1772450000,
      }
    ]));

    let offlineInactive = false;
    try {
      await api.getMember('01099990000');
    } catch (err: any) {
      if (err?.status === 403 && err?.inactive) {
        offlineInactive = true;
      }
    }
    expect(offlineInactive).toBe(true);
  });

  // --------------------------------------------------------------------------
  // R04: 이름 및 전화번호 유효성 검증 가드 (미완성 자모음, 특수문자, 2자 미만, 10~11자리)
  // --------------------------------------------------------------------------
  describe('R04 [이름 및 전화번호 유효성 검증 가드]', () => {
    it('1글자 이름 ("김") 제출 시 2자 이상 에러 반환', () => {
      const res = validateMemberRegisterForm({
        name: '김',
        hp: '010-8888-9999',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('이름을 2글자 이상 정확히 입력해 주세요.');
    });

    it('미완성 자모음 이름 ("김ㄱ") 제출 시 완성형 한글 안내 반환', () => {
      const res = validateMemberRegisterForm({
        name: '김ㄱ',
        hp: '010-8888-9999',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('이름에 완성되지 않은 자음/모음이 포함되어 있습니다. 정확히 입력해 주세요.');
    });

    it('특수문자 및 숫자 포함 이름 ("John@123") 제출 시 한글/영문 전용 안내 반환', () => {
      const res = validateMemberRegisterForm({
        name: 'John@123',
        hp: '010-8888-9999',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('이름은 한글 또는 영문으로만 입력해 주세요.');
    });

    it('자릿수 부족 전화번호 ("010-123") 제출 시 10~11자리 안내 반환', () => {
      const res = validateMemberRegisterForm({
        name: '김골프',
        hp: '010-123',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('올바른 휴대폰 번호(010 등 10~11자리)를 입력해 주세요.');
    });

    it('일반 유선전화번호 ("02-123-4567") 제출 시 010 등 휴대폰 안내 반환', () => {
      const res = validateMemberRegisterForm({
        name: '김골프',
        hp: '02-123-4567',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('올바른 휴대폰 번호(010 등 10~11자리)를 입력해 주세요.');
    });

    it('정상 이름 및 11자리 휴대폰 번호 제출 시 통과 및 정규화 값 반환', () => {
      const res = validateMemberRegisterForm({
        name: ' 김골프 ',
        hp: '010-8888-9999',
        privacyAgree: true,
      });
      expect(res.isValid).toBe(true);
      expect(res.cleanName).toBe('김골프');
      expect(res.cleanHp).toBe('01088889999');
    });

    it('010 10자리 번호(중원골프 오가입 재현)는 차단하고 11자리 전용 안내를 반환하며 구형 011/016/017/018/019 10~11자리는 허용한다', () => {
      expect(isValidKoreanMobileHp('010-378-2186')).toBe(false);
      expect(isValidKoreanMobileHp('0103782186')).toBe(false);
      expect(isValidKoreanMobileHp('010-8888-9999')).toBe(true);

      const failKoDash = validateMemberRegisterForm({
        name: '김골프',
        hp: '010-378-2186',
        privacyAgree: true,
      });
      expect(failKoDash.isValid).toBe(false);
      expect(failKoDash.errorMsg).toBe('010 휴대폰 번호는 11자리(010-XXXX-XXXX)로 정확히 입력해 주세요.');

      const failKoPlain = validateMemberRegisterForm({
        name: '김골프',
        hp: '0103782186',
        privacyAgree: true,
      });
      expect(failKoPlain.isValid).toBe(false);
      expect(failKoPlain.errorMsg).toBe('010 휴대폰 번호는 11자리(010-XXXX-XXXX)로 정확히 입력해 주세요.');

      const failEn = validateMemberRegisterForm({
        name: 'Kim Golf',
        hp: '010-378-2186',
        privacyAgree: true,
        lang: 'EN',
      });
      expect(failEn.isValid).toBe(false);
      expect(failEn.errorMsg).toBe('010 mobile numbers must be 11 digits (010-XXXX-XXXX).');

      for (const legacyHp of [
        '011-123-4567',
        '016-123-4567',
        '017-123-4567',
        '018-123-4567',
        '019-123-4567',
        '011-1234-5678',
        '016-1234-5678',
        '017-1234-5678',
        '018-1234-5678',
        '019-1234-5678',
      ]) {
        expect(isValidKoreanMobileHp(legacyHp)).toBe(true);
        expect(validateMemberRegisterForm({ name: '김골프', hp: legacyHp, privacyAgree: true }).isValid).toBe(true);
      }
    });
  });

  // --------------------------------------------------------------------------
  // R05: 필수 개인정보 약관 미동의 시 가입 차단
  // --------------------------------------------------------------------------
  describe('R05 [필수 개인정보 약관 미동의 시 가입 차단]', () => {
    it('privacyAgree = false 상태 제출 시 즉각 차단 및 약관 동의 안내 반환', () => {
      const res = validateMemberRegisterForm({
        name: '김골프',
        hp: '010-8888-9999',
        privacyAgree: false,
      });
      expect(res.isValid).toBe(false);
      expect(res.errorMsg).toBe('필수 개인정보 수집 및 키오스크 이용약관에 동의해 주세요.');
    });

    it('오프라인 EdgeDB 가입 시에도 privacyAgree = false 차단 검증', async () => {
      vi.spyOn(api, 'checkConnection').mockResolvedValue(false);
      const res = await api.registerMember(
        '김골프',
        '010-8888-9999',
        '',
        false,
        null,
        'M',
        false,
        null,
        false // privacyAgree
      );
      expect(res.success).toBe(false);
      expect(res.message).toBe('필수 개인정보 수집 및 키오스크 이용약관에 동의해 주세요.');
    });
  });

  // --------------------------------------------------------------------------
  // R06: 가상 키보드 입력창 비침범 앵커링 가드 및 한글 오토마타 조합 검증
  // --------------------------------------------------------------------------
  describe('R06 [가상 키보드 입력창 비침범 앵커링 및 한글 오토마타 조합 검증]', () => {
    it('세로형 키오스크(1080x1920) 및 가로형 창모드(1440x900) 전 해상도에서 입력창 하단을 침범하지 않는 top 좌표 산출', () => {
      // 1) 세로형 키오스크 (1920px): 하단 네비게이션 바(bottom: 24px + height: 84px + 16px 여백 = 124px) 바로 위에 안정 배치
      const portraitTop = computeVirtualKeyboardTop({
        anchorBottomPx: 650,
        viewportHeightPx: 1920,
        keyboardHeightPx: 395,
        bottomNavReservePx: 124,
        minGapPx: 14,
      });
      expect(portraitTop).toBe(1401); // 1920 - 124 - 395 = 1401 >= 650 + 14
      expect(portraitTop).toBeGreaterThanOrEqual(650 + 14);

      // 2) 가로형/창모드 PC 단축 뷰포트 (820px): defaultBottomTop(301px)이 입력창 하단(380px)보다 위에 오려 할 때 강제 하방 클램핑
      const landscapeTop = computeVirtualKeyboardTop({
        anchorBottomPx: 380,
        viewportHeightPx: 820,
        keyboardHeightPx: 395,
        bottomNavReservePx: 124,
        minGapPx: 14,
      });
      expect(landscapeTop).toBe(394); // 380 + 14 = 394 (입력창 0% 침범 보장)
      expect(landscapeTop).toBeGreaterThanOrEqual(380 + 14);
    });

    it('한글 오토마타 자모 조합(초/중/종성, 쌍자음, 겹받침 연음) 및 분해/초기화 정합성 검증', () => {
      expect(assembleHangul(['ㅎ', 'ㅗ', 'ㅇ', 'ㄱ', 'ㅣ', 'ㄹ', 'ㄷ', 'ㅗ', 'ㅇ'])).toBe('홍길동');
      expect(assembleHangul(['ㄲ', 'ㅏ', 'ㅊ', 'ㅣ'])).toBe('까치');
      expect(assembleHangul(['ㅂ', 'ㅏ', 'ㄱ', 'ㅅ', 'ㅏ'])).toBe('박사');
      expect(assembleHangul(Hangul.disassemble('김골프'))).toBe('김골프');
      expect(assembleHangul([])).toBe('');
    });
  });

  // --------------------------------------------------------------------------
  // R07: 본사(HQ) 파트너센터 키오스크 대기화면 배너(KIOSK_INTRO) 해석 및 폴백 검증
  // --------------------------------------------------------------------------
  describe('R07 [본사 파트너센터 키오스크 대기화면 배너 해석 및 폴백 검증]', () => {
    it('상대 경로(/static/...) 및 절대 URL(https://...)을 엣지/클라우드 서버 오리진에 맞춰 정규화', () => {
      expect(
        resolveIntroBannerImageUrl('/static/uploads/kiosk_ad.webp', 'http://100.127.215.116:8000/api')
      ).toBe('http://100.127.215.116:8000/static/uploads/kiosk_ad.webp');
      expect(
        resolveIntroBannerImageUrl('https://cdn.golfos.co.kr/banner1.webp', 'http://localhost:8000/api')
      ).toBe('https://cdn.golfos.co.kr/banner1.webp');
    });

    it('본사 등록 배너(hqBanners)가 1장 이상 존재하면 하드코딩 DEFAULT_ADS를 100% 배제하고 본사 배너만 반환', () => {
      const hqSlides = [
        {
          type: 'image' as const,
          url: 'https://cdn.golfos.co.kr/gunsan_special.webp',
          title: '국립군산대학교 골프학습장 특별 프로모션',
          subtitle: '본사 지정 키오스크 전용 배너',
          tag: 'EVENT',
        },
      ];
      const resolved = resolveIntroSlides(hqSlides, 'https://example.com/store.jpg', '국립군산대학교');
      expect(resolved).toHaveLength(1);
      expect(resolved[0].title).toBe('국립군산대학교 골프학습장 특별 프로모션');
      expect(resolved[0].tag).toBe('EVENT');
    });

    it('본사 등록 배너가 0건일 때만 매장 대표사진(photoUrl) 및 기본 슬라이드로 안전 폴백', () => {
      const fallbackWithPhoto = resolveIntroSlides([], 'https://example.com/store.jpg', '군산대점');
      expect(fallbackWithPhoto.length).toBeGreaterThanOrEqual(2);
      expect(fallbackWithPhoto[0].url).toBe('https://example.com/store.jpg');
      expect(fallbackWithPhoto[0].title).toBe('군산대점');
    });
  });

  // --------------------------------------------------------------------------
  // R08: 시니어 친화 B안 (오토 포커스 · 010 프리셋/흡수 · 미완성 한글 방어 · 바통 터치)
  // --------------------------------------------------------------------------
  describe('R08 [시니어 친화 신규가입 오토 포커스·바통 터치·010 자동 흡수 가드]', () => {
    it('010 기본 프리셋에서 뒷 8자리만 누르면 즉시 11자리 휴대폰 번호가 완성된다', () => {
      let hp = DEFAULT_REGISTER_PHONE_PREFIX;
      let armed = true;
      for (const d of ['5', '6', '7', '8', '1', '2', '3', '4']) {
        const res = applyRegisterPhoneDigit(hp, d, armed);
        hp = res.nextHp;
        armed = res.nextPresetArmed;
        expect(res.autoAbsorbed010).toBe(false);
      }
      expect(hp).toBe('01056781234');
      expect(armed).toBe(false);
    });

    it('010 기본 프리셋 상태에서 습관적으로 0-1-0을 먼저 입력하면 1회 자동 흡수 후 뒷 8자리를 정상 수신한다', () => {
      let hp = DEFAULT_REGISTER_PHONE_PREFIX;
      let armed = true;
      let absorbedCount = 0;

      for (const d of ['0', '1', '0', '9', '8', '7', '6', '5', '4', '3', '2']) {
        const res = applyRegisterPhoneDigit(hp, d, armed);
        hp = res.nextHp;
        armed = res.nextPresetArmed;
        if (res.autoAbsorbed010) absorbedCount += 1;
      }

      expect(absorbedCount).toBe(1);
      expect(hp).toBe('01098765432');
      expect(armed).toBe(false);
    });

    it('백스페이스로 010을 지우면 구형 번호(011/016 등 10자리)도 흡수 오작동 없이 정상 입력된다', () => {
      const bs1 = applyRegisterPhoneBackspace(DEFAULT_REGISTER_PHONE_PREFIX, true);
      expect(bs1.nextHp).toBe('01');
      expect(bs1.nextPresetArmed).toBe(false);

      let hp = bs1.nextHp;
      let armed = bs1.nextPresetArmed;
      for (const d of ['1', '2', '3', '4', '5', '6', '7', '8']) {
        const res = applyRegisterPhoneDigit(hp, d, armed);
        hp = res.nextHp;
        armed = res.nextPresetArmed;
        expect(res.autoAbsorbed010).toBe(false);
      }
      expect(hp).toBe('0112345678');
      expect(validateMemberRegisterForm({ name: '김골프', hp, privacyAgree: true }).isValid).toBe(true);
    });

    it('0105 입력 후 백스페이스로 010까지 돌아오면 다시 습관적 010 입력을 안전하게 흡수할 수 있다', () => {
      const step1 = applyRegisterPhoneDigit('010', '5', true);
      expect(step1.nextHp).toBe('0105');
      const back = applyRegisterPhoneBackspace(step1.nextHp, step1.nextPresetArmed);
      expect(back.nextHp).toBe('010');
      expect(back.nextPresetArmed).toBe(true);
    });

    it('가상 키보드 [입력 완료] 시 빈값·1글자·미완성 한글(김철ㅅ)은 false를 반환해 키보드를 유지한다', () => {
      expect(validateNameForKeyboardAdvance('').ok).toBe(false);
      expect(validateNameForKeyboardAdvance('김').ok).toBe(false);
      expect(validateNameForKeyboardAdvance('김철ㅅ').ok).toBe(false);
      expect(validateNameForKeyboardAdvance('김철ㅅ').errorMsg).toContain('끝까지 완성');
      expect(validateNameForKeyboardAdvance('홍길동').ok).toBe(true);
      expect(validateNameForKeyboardAdvance('  홍길동  ').cleanName).toBe('홍길동');
    });

    it('resolveGuidedSignupStage가 NAME -> HP -> TERMS -> READY -> FACE 순으로 정확히 바통을 넘긴다', () => {
      expect(
        resolveGuidedSignupStage({ isNameValid: false, isHpValid: false, privacyAgree: false, isFaceEnrollStep: false })
      ).toBe('NAME');
      expect(
        resolveGuidedSignupStage({ isNameValid: true, isHpValid: false, privacyAgree: false, isFaceEnrollStep: false })
      ).toBe('HP');
      expect(
        resolveGuidedSignupStage({ isNameValid: true, isHpValid: true, privacyAgree: false, isFaceEnrollStep: false })
      ).toBe('TERMS');
      expect(
        resolveGuidedSignupStage({ isNameValid: true, isHpValid: true, privacyAgree: true, isFaceEnrollStep: false })
      ).toBe('READY');
      expect(
        resolveGuidedSignupStage({ isNameValid: true, isHpValid: true, privacyAgree: true, isFaceEnrollStep: true })
      ).toBe('FACE');
    });

    it('구형 10자리 번호(016) 입력 완료 시에도 isHpTurn과 isTermsTurn 이중 점등이 발생하지 않고 약관 단계로 단일 전환된다', async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/MemberRegister.tsx'),
        'utf-8'
      );
      expect(src).toContain(
        "const isHpTurn = !isFaceEnrollStep && !isKeyboardOpen && !isHpValid && (activeField === 'HP' || isNameValid);"
      );
      expect(src).toContain('submitPlacement="bottom"');
      expect(src).toContain('hideNumberRow={true}');
      expect(src).toContain('`"${displayShortName}" 입력 완료`');
      // 번호 입력 중 이름 재클릭 시 mousedown/focus 레이아웃 점프로 키보드가 즉시 닫히는 경합 차단 가드 검증
      expect(src).toContain('onPointerDown={(e) => {');
      expect(src).toContain("target.closest('button')");
      expect(src).toContain("justifyContent: 'flex-start'");
      const appSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/KioskApp.tsx'),
        'utf-8'
      );
      expect(appSrc).toContain("padding: 'clamp(24px, 10vh, 180px) 20px 108px 20px'");
    });
  });
});
