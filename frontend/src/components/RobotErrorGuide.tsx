import React, { useState } from 'react';
import type { RobotLog } from '../types';

export type ErrorCategoryKey =
  | 'overpressure'
  | 'tip_pickup'
  | 'liquid_missing'
  | 'gripper_collision'
  | 'door_estop'
  | 'heater_shaker'
  | 'protocol_deck'
  | 'network'
  | 'generic';

export interface ErrorGuideEntry {
  key: ErrorCategoryKey;
  codes: string[];
  severity: 'critical' | 'warning' | 'info';
  severityLabel: string;
  titleKo: string;
  shortSummary: string;
  causeKo: string;
  stepsKo: string[];
  preventTipKo: string;
}

export const ERROR_GUIDE_CATALOG: ErrorGuideEntry[] = [
  {
    key: 'overpressure',
    codes: ['3006', '2018', 'PipetteOverpressure', 'Overpressure', 'TipHitWellBottom'],
    severity: 'critical',
    severityLabel: '긴급 · 피펫 압력 이상',
    titleKo: '피펫 팁이 막혔거나 튜브/웰 바닥에 닿았습니다',
    shortSummary: '흡입·분주 중 피펫 내부 압력이 허용치를 초과해 자동 정지했습니다.',
    causeKo:
      '펠릿 덩어리·비드 뭉침이 팁 끝을 막았거나, 1.7 mL 튜브 뚜껑이 덜 열렸거나, 랩웨어 높이 오프셋이 낮아 팁이 바닥을 찍었을 때 발생합니다.',
    stepsKo: [
      'Flex 전면 도어를 열고 현재 팁 끝에 펠릿·비드 덩어리가 끼었는지 확인합니다.',
      'A1 1.7 mL 튜브 뚜껑이 완전히 열려 있고, C2 딥웰 플레이트가 슬롯에 평평하게 안착됐는지 확인합니다.',
      '문제가 된 팁을 제거하거나 Opentrons App의 [Recovery] 안내에 따라 새 팁으로 교체 후 재개(Resume)하세요.',
    ],
    preventTipKo: '펠릿이 큰 샘플은 Step 1 전에 살짝 탭핑해 풀어주면 과압 에러를 예방할 수 있습니다.',
  },
  {
    key: 'tip_pickup',
    codes: [
      '3003',
      '3004',
      '3005',
      '3012',
      '2012',
      '3018',
      'TipPickupFailed',
      'TipPickupError',
      'TipPhysicallyMissing',
      'TipPhysicallyAttached',
      'TipNotAttached',
      'TipAttachedError',
      'NoTipDetected',
      'TipDropFailed',
      'UnexpectedTipRemoval',
      'UnexpectedTipAttach',
    ],
    severity: 'warning',
    severityLabel: '현장 확인 · 팁 장착/인식 오류',
    titleKo: '팁이 노즐에 정상 장착되지 않았거나 팁랙 위치가 어긋났습니다',
    shortSummary: '피펫 노즐이 팁을 집지 못했거나(Error 3003), 팁 탈착/잔류 센서가 이상을 감지했습니다.',
    causeKo:
      'A2(200 µL 고정) · D2/B4(1000 µL) 팁랙 뚜껑을 안 벗겼거나, 팁랙이 슬롯 클립에 삐딱하게 안착됐거나, 이전 실행 후 빈 칸이 있는 팁랙을 올렸을 때 발생합니다.',
    stepsKo: [
      'A2(200 µL 고정), D2·B4(1000 µL) 팁랙의 투명 뚜껑이 모두 제거되어 있는지 확인합니다.',
      '팁랙이 슬롯 모서리 클립에 수평으로 딱 맞게 끼워져 있는지, 빈 칸이 없는 새 팁랙인지 확인합니다.',
      '피펫 노즐에 팁이 남아있다면 손으로 빼고 Opentrons App에서 재시도(Retry) 또는 Resume을 누르세요.',
    ],
    preventTipKo: '200 µL 팁랙은 A2에 고정 장착해 그리퍼 이동 없이 사용하며, 실행 전 뚜껑 제거·수평 안착을 꼭 확인하세요.',
  },
  {
    key: 'liquid_missing',
    codes: [
      '2017',
      'PipetteLiquidNotFound',
      'LiquidPresenceError',
      'LiquidNotFound',
      'LiquidHeight',
      'InsufficientLiquid',
    ],
    severity: 'warning',
    severityLabel: '현장 확인 · 시약/액체 부족',
    titleKo: '리저버 또는 웰에서 액체가 감지되지 않았습니다',
    shortSummary: '지정한 위치에 액체가 부족해 공기를 흡입하기 전 자동으로 멈췄습니다 (Error 2017).',
    causeKo:
      'C3 Opentrons Tough 22 mL 12-Well 리저버 또는 A3 50 mL 80% EtOH 튜브의 시약량이 데드볼륨보다 적거나, 잘못된 칸에 넣었을 때 발생합니다.',
    stepsKo: [
      '웹 대시보드의 [덱 구성 · 시약량 가이드] 표와 실제 C3(A1~A10) / A3 50 mL 에탄올 튜브 충전량을 비교합니다.',
      'MagListo C3: P2(A1)·PC(A2)·PB(A3~A4)·WE(A6~A9)·DW(A10, 각 +3.0 mL 데드볼륨), A1 튜브랙: PM1(D6~B6)·NanoBeads(A6), A3 50 mL EtOH(A1 45~50 mL)가 맞는지 확인합니다.',
      '부족한 시약을 보충한 뒤 Flex 터치스크린/앱에서 Resume을 누르세요.',
    ],
    preventTipKo: '웹 가이드의 mL 수치는 버블 방지 데드볼륨(+3.0 mL)까지 반영된 기준량이므로 그대로 채워주세요.',
  },
  {
    key: 'gripper_collision',
    codes: [
      '2003',
      '2015',
      '3001',
      '3002',
      '3011',
      'StallOrCollision',
      'FailedGripperPickup',
      'LabwareDropped',
      'LabwareNotPickedUp',
      'Gripper',
      'Collision',
      'Stall',
      'MoveLabware',
    ],
    severity: 'critical',
    severityLabel: '긴급 · 그리퍼/충돌 감지',
    titleKo: '그리퍼 이동 중 장애물 충돌 또는 플레이트 잡기 실패',
    shortSummary: '플레이트/팁랙을 옮기던 그리퍼 또는 갠트리가 저항/충돌을 감지해 안전 정지했습니다.',
    causeKo:
      'A4·B1·B3 비움 슬롯에 물건이 놓여 있거나, D1 Heater-Shaker 래치가 닫혀 있거나, 팁랙/플레이트가 삐딱하게 올려졌을 때 발생합니다.',
    stepsKo: [
      'A4, B1, B3 슬롯이 완전히 비어 있는지 확인합니다 (부분 노즐·그리퍼 스왑 버퍼 전용, C4는 200 µL 여분 팁랙).',
      'D1 Heater-Shaker 래치가 열려 있고 96-Well 어댑터 위에 플레이트가 수평으로 놓였는지 확인합니다.',
      '그리퍼에 플레이트가 걸려 있으면 두 손으로 안전하게 받친 뒤 정지(Stop) → 홈(Home) 후 재시작하세요.',
    ],
    preventTipKo: 'A4·B1·B3 슬롯에는 절대 팁랙이나 튜브랙을 올려두지 마세요.',
  },
  {
    key: 'door_estop',
    codes: ['3008', '3009', 'DoorOpen', 'EStop', 'E_STOP', 'Safety', 'Door'],
    severity: 'info',
    severityLabel: '안전 정지 · 도어/비상버튼',
    titleKo: '장비 전면 도어가 열렸거나 비상정지(E-Stop)가 눌렸습니다',
    shortSummary: '작업자 안전을 위해 로봇 동작이 일시 정지되었습니다.',
    causeKo:
      '실행 중 전면 아크릴 문이 열렸거나, 본체 측면 비상정지 버튼이 눌렸을 때 발생합니다.',
    stepsKo: [
      '덱 내부에 손이나 도구(가위·뚜껑 등)가 남아있지 않은지 확인합니다.',
      '전면 도어를 딸깍 소리가 나게 완전히 닫고, E-Stop 버튼이 눌렸다면 시계 방향으로 돌려 해제합니다.',
      'Flex 화면 또는 상단 [재개] 버튼으로 이어서 진행할 수 있습니다.',
    ],
    preventTipKo: '중간 Pause(A1 튜브랙 교체 등) 안내가 뜰 때만 도어를 열어주세요.',
  },
  {
    key: 'heater_shaker',
    codes: ['1003', '3015', 'HeaterShaker', 'Latch', 'Temperature', 'ModuleCommunication', 'ModuleNotPresent'],
    severity: 'warning',
    severityLabel: '모듈 이상 · D1 Heater-Shaker',
    titleKo: 'D1 Heater-Shaker 래치·진탕 또는 온도 제어 오류',
    shortSummary: 'D1 Heater-Shaker 모듈 응답이 지연되거나 래치 잠금에 실패했습니다.',
    causeKo:
      '96-Well 어댑터 나사가 느슨하거나, 플레이트가 래치에 걸려 잠기지 않았거나, USB 전원 케이블 접촉이 불안정할 때 발생합니다.',
    stepsKo: [
      'D1 Heater-Shaker 위에 96-Well Deep-Well 어댑터가 제대로 장착됐는지 확인합니다.',
      '플레이트가 어댑터 홈에 수평으로 들어갔는지 확인하고 래치 주변 이물질을 제거합니다.',
      'Opentrons App → Devices에서 D1 Heater-Shaker 모듈이 정상 인식(초록불)되는지 확인하세요.',
    ],
    preventTipKo: 'D1은 반드시 Heater-Shaker + 96-Well 어댑터 상태여야 합니다 (Temp Module 미사용).',
  },
  {
    key: 'protocol_deck',
    codes: ['2004', '4000', '4012', 'PartialTip', 'MotionPlanning', 'ExceptionInProtocol', 'SAFETY LOCK'],
    severity: 'warning',
    severityLabel: '프로토콜 · 덱 구성/안전잠금',
    titleKo: '덱 구성 불일치 또는 안전 잠금(체크리스트) 미해제',
    shortSummary: '프로토콜이 요구하는 슬롯 구성이나 안전 조건이 충족되지 않았습니다.',
    causeKo:
      'Opentrons App Deck Configuration에 D3 Trash Bin / A4~C4 Staging Area가 미등록되었거나, 팁/모듈 위치가 코드와 다를 때 발생합니다.',
    stepsKo: [
      'Opentrons App → Devices → Deck Configuration에서 D3 Trash Bin, A4·B4·C4 Staging Area 등록 여부를 확인합니다.',
      'SAFETY LOCK 메시지라면 웹 체크리스트를 모두 체크한 뒤 다시 전송하세요.',
      '에러 상세(JSON)의 line 번호와 메시지를 확인해 필요 시 관리자에게 공유하세요.',
    ],
    preventTipKo: 'Flex 터치스크린 Deck Configuration은 최초 1회만 맞춰두면 계속 유지됩니다.',
  },
  {
    key: 'network',
    codes: ['5000', 'Connection', 'Timeout', 'Unreachable', '502'],
    severity: 'info',
    severityLabel: '통신 끊김 · 네트워크 확인',
    titleKo: '중앙 서버와 Opentrons Flex 통신이 끊어졌습니다',
    shortSummary: '노트북 중앙 서버가 로봇(31950 포트)에 접속하지 못했습니다.',
    causeKo:
      'Flex 전원이 꺼졌거나, 와이파이(Koreauniv_AP) IP가 바뀌었거나, 노트북과 로봇이 서로 다른 네트워크에 연결됐을 때 발생합니다.',
    stepsKo: [
      'Flex 터치스크린 우측 상단 Wi-Fi/네트워크 설정에서 현재 IP 주소(예: 10.5.79.35)를 확인합니다.',
      '노트북과 Flex가 같은 네트워크에 붙어 있는지 확인합니다.',
      'IP가 바뀌었다면 C:\\opentrons\\.env의 ROBOT_URL을 새 IP로 수정 후 backend를 재시작하세요.',
    ],
    preventTipKo: '장기적으로는 노트북-Flex 간 유선 LAN 직결을 사용하면 통신 끊김이 사라집니다.',
  },
];

const GENERIC_ERROR_GUIDE: ErrorGuideEntry = {
  key: 'generic',
  codes: [],
  severity: 'warning',
  severityLabel: '장비 에러 · 상세 확인 필요',
  titleKo: 'Opentrons Flex 장비에서 오류가 보고되었습니다',
  shortSummary: '아래 원본 에러 코드와 상세 내용을 확인하고 현장 상태를 점검하세요.',
  causeKo:
    '하드웨어 센서 감지, 랩웨어 위치 오차, 또는 프로토콜 실행 중 예외가 발생했습니다.',
  stepsKo: [
    'Flex 터치스크린에 표시된 안내 메시지와 현재 피펫/플레이트 위치를 먼저 눈으로 확인합니다.',
    '아래 [원본 장비 에러 메시지]를 펼쳐 정확한 errorCode와 detail을 확인합니다.',
    '안전하게 복구하기 어렵다면 상단 [비상 중단]을 누르고 홈(Home) 복귀 후 처음부터 재확인하세요.',
  ],
  preventTipKo: '반복 발생하는 에러 코드는 이력 탭에 자동 기록되므로 코드 번호를 알려주시면 바로 보완해 드립니다.',
};

export function matchErrorGuide(
  errorCode?: string | null,
  errorType?: string | null,
  detail?: string | null,
): ErrorGuideEntry {
  const codeTrim = (errorCode ?? '').trim();
  const typeText = (errorType ?? '').toLowerCase();
  const detailText = (detail ?? '').toLowerCase();
  const haystack = `${codeTrim} ${typeText} ${detailText}`.toLowerCase();
  if (!haystack.trim()) return GENERIC_ERROR_GUIDE;

  // Pass 1: Exact official Opentrons numeric errorCode match (e.g. 3003 -> tip_pickup, 2017 -> liquid_missing)
  if (codeTrim && /^\d+$/.test(codeTrim)) {
    for (const entry of ERROR_GUIDE_CATALOG) {
      if (entry.codes.includes(codeTrim)) {
        return entry;
      }
    }
  }

  // Pass 2: Match semantic errorType name (e.g. tipPhysicallyMissing, pipetteOverpressure)
  if (typeText.trim()) {
    for (const entry of ERROR_GUIDE_CATALOG) {
      for (const token of entry.codes) {
        if (!/^\d+$/.test(token) && typeText.includes(token.toLowerCase())) {
          return entry;
        }
      }
    }
  }

  // Pass 3: Match non-numeric semantic keywords in detail / full payload
  for (const entry of ERROR_GUIDE_CATALOG) {
    for (const token of entry.codes) {
      if (!/^\d+$/.test(token) && haystack.includes(token.toLowerCase())) {
        return entry;
      }
    }
  }
  if (haystack.includes('tip') && (haystack.includes('pick') || haystack.includes('attach') || haystack.includes('missing') || haystack.includes('drop'))) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'tip_pickup') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('liquid') || haystack.includes('meniscus')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'liquid_missing') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('pressure') || haystack.includes('clog')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'overpressure') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('grip') || haystack.includes('stall') || haystack.includes('collision')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'gripper_collision') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('door') || haystack.includes('estop') || haystack.includes('e-stop')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'door_estop') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('heater') || haystack.includes('shaker') || haystack.includes('latch')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'heater_shaker') ?? GENERIC_ERROR_GUIDE;
  }
  if (haystack.includes('connect') || haystack.includes('timeout') || haystack.includes('refused')) {
    return ERROR_GUIDE_CATALOG.find((e) => e.key === 'network') ?? GENERIC_ERROR_GUIDE;
  }
  return GENERIC_ERROR_GUIDE;
}

/** Crisp inline SVG technical illustration per error category so lab members understand visually at a glance. */
export const ErrorIllustration: React.FC<{ category: ErrorCategoryKey }> = ({ category }) => {
  switch (category) {
    case 'overpressure':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#fff1f2" />
          {/* Tube / well */}
          <path d="M62 56 L68 104 Q90 112 112 104 L118 56 Z" fill="#ffffff" stroke="#94a3b8" strokeWidth="2.2" />
          <path d="M67 84 L113 84 L111 103 Q90 110 69 103 Z" fill="#bae6fd" />
          {/* Pellet clog at bottom */}
          <ellipse cx="90" cy="100" rx="11" ry="5" fill="#92400e" />
          {/* Pipette tip hitting clog */}
          <polygon points="82,16 98,16 93,96 87,96" fill="#e2e8f0" stroke="#334155" strokeWidth="2" />
          {/* Pressure waves */}
          <path d="M74 44 Q64 44 64 52" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M106 44 Q116 44 116 52" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="90" cy="96" r="9" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeDasharray="3 2" />
          <text x="132" y="34" fontSize="11" fontWeight="800" fill="#be123c">과압!</text>
          <text x="128" y="48" fontSize="9.5" fill="#9f1239">막힘/바닥접촉</text>
        </svg>
      );
    case 'tip_pickup':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#fffbeb" />
          {/* Tip rack */}
          <rect x="34" y="68" width="112" height="36" rx="6" fill="#ffffff" stroke="#d97706" strokeWidth="2" />
          <rect x="44" y="76" width="12" height="20" rx="2" fill="#94a3b8" />
          <rect x="64" y="76" width="12" height="20" rx="2" fill="#94a3b8" />
          {/* Missing tip slot */}
          <rect x="84" y="76" width="12" height="20" rx="2" fill="#fef3c7" stroke="#dc2626" strokeWidth="2" strokeDasharray="3 2" />
          <rect x="104" y="76" width="12" height="20" rx="2" fill="#94a3b8" />
          <rect x="124" y="76" width="12" height="20" rx="2" fill="#94a3b8" />
          {/* Lid warning bar */}
          <line x1="30" y1="62" x2="150" y2="62" stroke="#f59e0b" strokeWidth="3" strokeDasharray="6 3" />
          {/* Nozzle descending */}
          <rect x="82" y="14" width="16" height="36" rx="3" fill="#334155" />
          <polygon points="85,50 95,50 92,60 88,60" fill="#64748b" />
          <text x="114" y="34" fontSize="10.5" fontWeight="800" fill="#b45309">팁 없음 / 뚜껑</text>
          <text x="114" y="48" fontSize="9.5" fill="#92400e">A2·C4·D2·B4 확인</text>
        </svg>
      );
    case 'liquid_missing':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#f0f9ff" />
          {/* Reservoir trough */}
          <rect x="36" y="48" width="108" height="56" rx="6" fill="#ffffff" stroke="#0284c7" strokeWidth="2.2" />
          {/* Very low liquid */}
          <rect x="38" y="94" width="104" height="8" rx="2" fill="#38bdf8" />
          {/* Tip above liquid sucking air */}
          <polygon points="83,12 97,12 93,82 87,82" fill="#e2e8f0" stroke="#334155" strokeWidth="2" />
          {/* Air bubbles */}
          <circle cx="90" cy="88" r="3" fill="none" stroke="#e11d48" strokeWidth="1.8" />
          <text x="108" y="32" fontSize="10.5" fontWeight="800" fill="#0369a1">수위 부족!</text>
          <text x="108" y="45" fontSize="9" fill="#0c4a6e">C3 / A3 보충</text>
        </svg>
      );
    case 'gripper_collision':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#fff1f2" />
          {/* Gripper paddles */}
          <rect x="76" y="10" width="28" height="16" rx="3" fill="#1e293b" />
          <path d="M78 26 L56 42 L56 76" fill="none" stroke="#334155" strokeWidth="4" strokeLinecap="round" />
          <path d="M102 26 L124 42 L124 76" fill="none" stroke="#334155" strokeWidth="4" strokeLinecap="round" />
          {/* Tilted plate */}
          <rect x="58" y="64" width="64" height="24" rx="4" fill="#cbd5e1" stroke="#475569" strokeWidth="2" transform="rotate(-7 90 76)" />
          {/* Collision spark */}
          <path d="M44 68 L52 74 L44 80 M136 68 L128 74 L136 80" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeLinecap="round" />
          <text x="48" y="108" fontSize="10" fontWeight="800" fill="#be123c">A4·B1·B3 비움 / 래치</text>
        </svg>
      );
    case 'door_estop':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#eff6ff" />
          {/* Robot body */}
          <rect x="44" y="18" width="92" height="84" rx="8" fill="#ffffff" stroke="#1e40af" strokeWidth="2.2" />
          {/* Open door */}
          <polygon points="44,18 22,28 22,94 44,102" fill="#dbeafe" stroke="#2563eb" strokeWidth="2" />
          {/* E-Stop button */}
          <circle cx="152" cy="76" r="14" fill="#ef4444" stroke="#991b1b" strokeWidth="2.5" />
          <text x="142" y="80" fontSize="8.5" fontWeight="800" fill="#ffffff">STOP</text>
          <text x="58" y="64" fontSize="11" fontWeight="800" fill="#1d4ed8">도어 열림</text>
          <text x="58" y="79" fontSize="9.5" fill="#1e40af">닫고 재개</text>
        </svg>
      );
    case 'heater_shaker':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#fff7ed" />
          {/* D1 Heater-Shaker base */}
          <rect x="34" y="64" width="112" height="38" rx="6" fill="#334155" />
          <rect x="46" y="44" width="88" height="22" rx="4" fill="#fed7aa" stroke="#ea580c" strokeWidth="2" />
          {/* Heat waves */}
          <path d="M68 38 Q72 30 68 22 M90 38 Q94 30 90 22 M112 38 Q116 30 112 22" fill="none" stroke="#ea580c" strokeWidth="2.2" strokeLinecap="round" />
          {/* Latch arrows */}
          <text x="52" y="88" fontSize="10.5" fontWeight="800" fill="#ffffff">D1 Heater-Shaker</text>
        </svg>
      );
    case 'protocol_deck':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#f5f3ff" />
          {/* Mini 4x3 deck */}
          {[0, 1, 2].map((r) =>
            [0, 1, 2, 3].map((c) => {
              const isEmptyGuard = (r === 0 && (c === 1 || c === 2)) || (r === 1 && c === 0);
              return (
                <rect
                  key={`${r}-${c}`}
                  x={26 + c * 33}
                  y={20 + r * 28}
                  width="28"
                  height="22"
                  rx="4"
                  fill={isEmptyGuard ? '#fee2e2' : '#ffffff'}
                  stroke={isEmptyGuard ? '#dc2626' : '#7c3aed'}
                  strokeWidth="1.6"
                  strokeDasharray={isEmptyGuard ? '3 2' : undefined}
                />
              );
            }),
          )}
          <text x="30" y="112" fontSize="9.5" fontWeight="800" fill="#5b21b6">덱 슬롯 / Deck Config 확인</text>
        </svg>
      );
    case 'network':
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#f8fafc" />
          <rect x="20" y="42" width="42" height="32" rx="4" fill="#ffffff" stroke="#334155" strokeWidth="2" />
          <text x="27" y="62" fontSize="9" fontWeight="800" fill="#334155">서버PC</text>
          <rect x="118" y="34" width="42" height="46" rx="6" fill="#ffffff" stroke="#0284c7" strokeWidth="2" />
          <text x="128" y="61" fontSize="9.5" fontWeight="800" fill="#0284c7">Flex</text>
          <line x1="66" y1="58" x2="114" y2="58" stroke="#ef4444" strokeWidth="2.5" strokeDasharray="4 4" />
          <circle cx="90" cy="58" r="10" fill="#ef4444" />
          <text x="86" y="62" fontSize="12" fontWeight="900" fill="#ffffff">×</text>
          <text x="52" y="102" fontSize="9.5" fontWeight="700" fill="#475569">IP · 31950 포트 확인</text>
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 180 120" className="err-svg" aria-hidden="true">
          <rect width="180" height="120" rx="12" fill="#fef2f2" />
          <polygon points="90,20 136,96 44,96" fill="#fee2e2" stroke="#dc2626" strokeWidth="3" strokeLinejoin="round" />
          <text x="85" y="76" fontSize="34" fontWeight="900" fill="#dc2626">!</text>
        </svg>
      );
  }
};

interface VisualErrorCardProps {
  errorCode?: string | null;
  errorType?: string | null;
  detail?: string | null;
  timestamp?: string | null;
  runId?: number | null;
  rawPayload?: unknown;
  compact?: boolean;
  onDismiss?: () => void;
}

export const VisualErrorCard: React.FC<VisualErrorCardProps> = ({
  errorCode,
  errorType,
  detail,
  timestamp,
  runId,
  rawPayload,
  compact = false,
  onDismiss,
}) => {
  const [showRaw, setShowRaw] = useState(false);
  const guide = matchErrorGuide(errorCode, errorType, detail);

  return (
    <div className={`err-visual-card sev-${guide.severity} ${compact ? 'compact' : ''}`}>
      <div className="err-visual-left">
        <ErrorIllustration category={guide.key} />
        <div className="err-code-chip-row">
          <span className={`err-sev-badge sev-${guide.severity}`}>{guide.severityLabel}</span>
          {errorCode && <span className="err-code-pill">코드 {errorCode}</span>}
          {errorType && <span className="err-type-pill">{errorType}</span>}
        </div>
      </div>

      <div className="err-visual-body">
        <div className="err-visual-head">
          <div>
            <h3 className="err-visual-title">{guide.titleKo}</h3>
            <p className="err-visual-summary">{guide.shortSummary}</p>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {runId && <span className="pill">Run #{runId}</span>}
            {timestamp && (
              <span style={{ fontSize: 11.5, color: 'var(--slate-500)' }}>
                {(() => {
                  try {
                    const d = new Date(timestamp);
                    if (Number.isNaN(d.getTime())) return timestamp;
                    return d.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
                  } catch {
                    return timestamp;
                  }
                })()}
              </span>
            )}
            {onDismiss && (
              <button type="button" className="btn" onClick={onDismiss} style={{ padding: '4px 10px', fontSize: 12 }}>
                닫기
              </button>
            )}
          </div>
        </div>

        <div className="err-cause-box">
          <strong>왜 발생했나요?</strong> {guide.causeKo}
        </div>

        <div className="err-steps-box">
          <strong>현장 해결 방법 (순서대로 진행):</strong>
          <ol className="err-steps-list">
            {guide.stepsKo.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>

        <div className="err-footer-row">
          <span className="err-prevent-tip">💡 예방 팁: {guide.preventTipKo}</span>
          {Boolean(detail || rawPayload != null) && (
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 10px', fontSize: 11.5 }}
              onClick={() => setShowRaw((v) => !v)}
            >
              {showRaw ? '원본 장비 메시지 숨기기' : '원본 장비 에러 보기'}
            </button>
          )}
        </div>

        {showRaw && (
          <pre className="err-raw-pre">
            {detail ? `Detail: ${detail}\n` : ''}
            {rawPayload != null ? JSON.stringify(rawPayload, null, 2) : ''}
          </pre>
        )}
      </div>
    </div>
  );
};

interface RobotErrorCenterProps {
  logs: RobotLog[];
}

export const RobotErrorCenter: React.FC<RobotErrorCenterProps> = ({ logs }) => {
  const [showCatalog, setShowCatalog] = useState(false);
  const errorLogs = logs.filter((l) => l.log_level === 'error' || Boolean(l.error_code));

  return (
    <div className="err-center">
      <div className="err-center-toolbar">
        <div>
          <strong style={{ fontSize: 14 }}>
            장비에서 수신된 에러 ({errorLogs.length}건)
          </strong>
          <span style={{ fontSize: 12.5, color: 'var(--slate-500)', marginLeft: 8 }}>
            중앙 서버가 Flex(31950 포트)를 1.5초마다 자동 감시해 에러 코드를 수집합니다.
          </span>
        </div>
        <button
          type="button"
          className={`btn ${showCatalog ? 'primary' : ''}`}
          onClick={() => setShowCatalog((v) => !v)}
        >
          {showCatalog ? '에러 도감 닫기' : '자주 발생하는 Flex 에러 도감 보기 (8종)'}
        </button>
      </div>

      {errorLogs.length === 0 ? (
        <div className="err-empty-ok">
          <span style={{ fontSize: 20 }}>✅</span>
          <div>
            <strong>현재 기록된 장비 에러가 없습니다.</strong>
            <div style={{ fontSize: 12.5, color: 'var(--slate-500)', marginTop: 2 }}>
              실행 중 에러가 발생하면 위쪽 실시간 알림과 이곳에 그림·원인·해결 방법이 자동으로 표시됩니다.
            </div>
          </div>
        </div>
      ) : (
        <div className="err-cards-stack">
          {errorLogs.slice(0, 12).map((l) => (
            <VisualErrorCard
              key={l.id}
              errorCode={l.error_code}
              errorType={l.error_type}
              detail={l.detail}
              timestamp={l.created_at}
              runId={l.run_id}
              rawPayload={l.raw_payload}
            />
          ))}
        </div>
      )}

      {showCatalog && (
        <div style={{ marginTop: 18 }}>
          <div className="deck-section-title">
            Opentrons Flex 주요 에러 코드 도감 (그림 · 원인 · 해결 가이드)
          </div>
          <div className="err-cards-stack">
            {ERROR_GUIDE_CATALOG.map((entry) => (
              <VisualErrorCard
                key={entry.key}
                errorCode={entry.codes[0]}
                errorType={entry.codes[1] ?? null}
                detail={null}
                compact
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
