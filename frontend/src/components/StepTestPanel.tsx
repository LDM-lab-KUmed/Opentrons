import React, { useEffect, useMemo, useState } from 'react';
import type { AssayType, Protocol } from '../types';

export interface StepDef {
  step: number;
  short: string;
  title: string;
  desc: string;
  reagents: string;
  tips: string;
  activeSlots: string[]; // deck slots touched in this step (e.g. ['A1','C2','C3','D1','D2','D3'])
}

const MAGLISTO_STEPS: StepDef[] = [
  {
    step: 1,
    short: 'Step 1 · PM1 현탁',
    title: 'PM1 펠릿 현탁 및 C2 96 딥웰 이송',
    desc: 'A1 튜브랙의 PM1을 강하게 믹싱한 뒤 펠릿 튜브에 분주·현탁해 C2 딥웰로 옮깁니다.',
    reagents: 'A1 펠릿 + PM1',
    tips: 'D2 1000 µL (1채널)',
    activeSlots: ['A1', 'C2', 'D2', 'D3'],
  },
  {
    step: 2,
    short: 'Step 2 · P2 용균',
    title: 'P2 용균 (D1 Heater-Shaker 1000 rpm)',
    desc: 'C2 → D1 이동 후 C3:A4의 P2를 분주하고 1000 rpm × 25초 진탕합니다.',
    reagents: 'C3:A4 P2',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 3,
    short: 'Step 3 · PC 중화',
    title: 'PC 중화 및 C1 마그넷 이동',
    desc: 'D1에서 C3:A5의 PC를 분주·진탕 후 C1 자석 블록으로 이동합니다.',
    reagents: 'C3:A5 PC',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C1', 'C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 4,
    short: 'Step 4 · 자석 정제',
    title: '1·2차 자석 정제 (세포 찌꺼기 제거)',
    desc: 'C1에서 1차(550 µL) → 2차(500 µL) 맑은 상층액을 C2 클린 웰로 옮깁니다.',
    reagents: 'C2 딥웰 시료',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C1', 'C2', 'D2', 'D3'],
  },
  {
    step: 5,
    short: 'Step 5 · PB+Bead 결합',
    title: 'PB + NanoBeads 분주 · 1000 rpm 결합 · 폐기',
    desc: 'D1에서 C3:A7 PB(600 µL)와 A1 NanoBeads(250/400 믹싱 · 100 µL 상한 분할 분주) 후 자석 포집 및 상등액 폐기합니다.',
    reagents: 'C3:A7 PB + A1 Bead',
    tips: 'A2 200 µL + D2 1000 µL',
    activeSlots: ['A1', 'A2', 'B2', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 6,
    short: 'Step 6 · 80% EtOH ×2',
    title: '80% 에탄올 1·2차 세척 (A3 50 mL · 30 µL 에어갭)',
    desc: 'A3 50 mL 튜브에서 80% EtOH(970+30 µL) 분주 → D1 진탕 → C1 포집 → B2 폐기(+30 µL 방울방지)를 2회 수행합니다.',
    reagents: 'A3 50 mL 80% EtOH',
    tips: 'D2 1000 µL (1ch+멀티)',
    activeSlots: ['A3', 'B2', 'C1', 'C2', 'D1', 'D2', 'D3'],
  },
  {
    step: 7,
    short: 'Step 7 · WE·건조',
    title: 'WE 세척 · 초저속 잔량 제거 · 건조',
    desc: 'C1에서 C3:A8 WE(700 µL) 세척 → 15초 배수 → 80 µL 초저속 제거 → 건조를 수행합니다.',
    reagents: 'C3:A8 WE',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['B2', 'C1', 'C2', 'C3', 'D2', 'D3'],
  },
  {
    step: 8,
    short: 'Step 8 · 55°C 용출',
    title: '55°C 가열 용출 · 2중 자석 정제 · A1 회수',
    desc: 'D1 55°C에서 C3:A9 DW/EA 분주·진탕 → C1 2중 자석 정제 → A1 새 회수 튜브로 이송합니다.',
    reagents: 'C3:A9 DW/EA + A1 회수튜브',
    tips: 'A2 200 µL (1채널)',
    activeSlots: ['A1', 'A2', 'C1', 'C2', 'C3', 'D1', 'D3'],
  },
];

const DABEAD_STEPS: StepDef[] = [
  {
    step: 1,
    short: 'Step 1 · P1 현탁',
    title: 'Buffer P1 펠릿 현탁 및 C2 이송',
    desc: 'C3:A1 Buffer P1을 A1 펠릿 튜브에 분주·현탁해 C2 딥웰로 이송합니다.',
    reagents: 'A1 펠릿 + C3:A1 P1',
    tips: 'D2 1000 µL (1채널)',
    activeSlots: ['A1', 'C2', 'C3', 'D2', 'D3'],
  },
  {
    step: 2,
    short: 'Step 2 · P2 용균',
    title: 'Buffer P2 용균 (D1 1000 rpm)',
    desc: 'C2 → D1 이동 후 Buffer P2를 분주하고 1000 rpm 진탕합니다.',
    reagents: 'C3:A2 P2',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 3,
    short: 'Step 3 · N3 중화',
    title: 'Buffer N3 중화 및 C1 마그넷 정제',
    desc: 'D1에서 Buffer N3 분주·진탕 후 C1 마그넷에서 90초 정제합니다.',
    reagents: 'C3:A6~A7 N3',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C1', 'C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 4,
    short: 'Step 4 · 상층액 이송',
    title: '정제 상층액 600 µL 클린 웰 이송',
    desc: 'C1에서 맑은 상층액 600 µL를 C2 클린 웰로 옮깁니다.',
    reagents: 'C2 딥웰 시료',
    tips: 'D2 1000 µL (멀티)',
    activeSlots: ['C1', 'C2', 'D2', 'D3'],
  },
  {
    step: 5,
    short: 'Step 5 · DaBead 결합',
    title: 'Binding Buffer + DaBead 결합 및 포집',
    desc: 'D1에서 Binding Buffer + DaBead(200 µL 정밀 팁, 최대 90 µL 분할) 분주 후 C1 포집·폐기합니다.',
    reagents: 'C3:A3~A5 Binding + DaBead',
    tips: 'A2 200 µL + D2 1000 µL',
    activeSlots: ['A2', 'B2', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3'],
  },
  {
    step: 6,
    short: 'Step 6 · 80% EtOH ×2',
    title: '80% 에탄올 1·2차 세척 · 잔량 제거 · 건조',
    desc: 'A3 50 mL 80% EtOH 2회 세척(+30 µL 방울방지) 후 잔량 제거 및 건조를 수행합니다.',
    reagents: 'A3 50 mL 80% EtOH',
    tips: 'D2 1000 µL (1ch+멀티)',
    activeSlots: ['A3', 'B2', 'C1', 'C2', 'D1', 'D2', 'D3'],
  },
  {
    step: 7,
    short: 'Step 7 · 56°C 용출',
    title: '56°C 가열 용출 · 2중 자석 정제 · A1 회수',
    desc: 'D1 56°C 가열 용출 후 C1 2중 자석 정제를 거쳐 A1 회수 튜브로 이송합니다.',
    reagents: 'C3:A10 Elution + A1 회수튜브',
    tips: 'A2 200 µL (1채널)',
    activeSlots: ['A1', 'A2', 'C1', 'C2', 'C3', 'D1', 'D3'],
  },
];

const ASSAY_OPTIONS: Array<{ value: AssayType; label: string }> = [
  { value: 'miniprep', label: '플라스미드 미니프렙 (Miniprep)' },
  { value: 'pcr_purification', label: 'PCR 정제 (PCR Cleanup)' },
  { value: 'gel_purification', label: '겔 정제 (Gel Extraction)' },
  { value: 'midiprep', label: '미디프렙 (Midiprep)' },
];

const MINI_DECK_ROWS: Array<Array<{ slot: string; label: string }>> = [
  [
    { slot: 'A1', label: '1.7mL 랙' },
    { slot: 'A2', label: '200µL 팁' },
    { slot: 'A3', label: '50mL EtOH' },
    { slot: 'A4', label: '비움(버퍼)' },
  ],
  [
    { slot: 'B1', label: '비움' },
    { slot: 'B2', label: '폐액통' },
    { slot: 'B3', label: '비움' },
    { slot: 'B4', label: '여분1000팁' },
  ],
  [
    { slot: 'C1', label: '자석블록' },
    { slot: 'C2', label: '96딥웰' },
    { slot: 'C3', label: '12칸시약' },
    { slot: 'C4', label: '여분200팁' },
  ],
  [
    { slot: 'D1', label: '히터쉐이커' },
    { slot: 'D2', label: '1000µL 팁' },
    { slot: 'D3', label: '쓰레기통' },
    { slot: 'D4', label: '-' },
  ],
];

function calc12WellMl(ulPerSample: number, n: number): string {
  const ml = (ulPerSample * n) / 1000 + 3.0;
  return `${Math.ceil(ml * 2) / 2} mL`;
}

function describeWellSpan(colStart: number, n: number): string {
  const rows = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const fullCols = Math.floor(n / 8);
  const rem = n % 8;
  const parts: string[] = [];
  if (fullCols > 0) {
    const endCol = colStart + fullCols - 1;
    parts.push(fullCols === 1 ? `${colStart}열(A${colStart}~H${colStart})` : `${colStart}~${endCol}열`);
  }
  if (rem > 0) {
    const c = colStart + fullCols;
    parts.push(`${c}열(A${c}~${rows[rem - 1]}${c})`);
  }
  return parts.join(' + ');
}

interface SetupInstruction {
  c2PlateSetup: string;
  reagentItems: Array<{ slot: string; name: string; amount: string; note?: string }>;
  hardwareChecklist: string[];
}

function buildStepSetupGuide(
  isDabead: boolean,
  startStep: number,
  endStep: number,
  n: number,
  elutionUl: number,
  pm1Well: string,
  beadWell: string,
): SetupInstruction {
  const stride = n <= 24 ? 3 : 4;
  const crudeCol = 1;
  const interCol = 1 + stride;
  const cleanCol = 1 + (isDabead ? stride : stride * 2);
  const polishCol = 1 + (isDabead ? stride * 2 : stride * 3);

  const crudeSpan = describeWellSpan(crudeCol, n);
  const interSpan = describeWellSpan(interCol, n);
  const cleanSpan = describeWellSpan(cleanCol, n);
  const polishSpan = describeWellSpan(polishCol, n);

  const actualElutionAdd = elutionUl <= 40 ? elutionUl + 15 : elutionUl + 10;

  let c2PlateSetup = '';
  if (!isDabead) {
    switch (startStep) {
      case 1:
        c2PlateSetup = `C2에 빈 96 딥웰 플레이트를 올려두세요. (Step 1이 A1 펠릿을 현탁해 C2 ${crudeSpan}으로 자동 이송합니다.)`;
        break;
      case 2:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 PM1 현탁액(또는 테스트용 물 200 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 3:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 용균액(또는 테스트용 물 400 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 4:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 중화 혼합액(또는 테스트용 물 600 µL/well)을 채우고, ${interSpan} 및 ${cleanSpan}은 비워두세요.`;
        break;
      case 5:
        c2PlateSetup = `C2 96 딥웰의 클린 구역 ${cleanSpan}에 정제 상층액(또는 테스트용 물 500 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 6:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 DNA 결합 비드(또는 테스트용 빈/소량 웰)가 있는 상태로 올려두세요.`;
        break;
      case 7:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 에탄올 세척 후 비드(또는 테스트용 빈 웰)가 있는 상태로 올려두세요.`;
        break;
      default:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 건조된 비드(또는 테스트용 웰)를 두고, 2차 자석 정제용 ${polishSpan}은 비워두세요.`;
        break;
    }
  } else {
    switch (startStep) {
      case 1:
        c2PlateSetup = `C2에 빈 96 딥웰 플레이트를 올려두세요. (Step 1이 A1 펠릿을 현탁해 C2 ${crudeSpan}으로 자동 이송합니다.)`;
        break;
      case 2:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 P1 현탁액(또는 테스트용 물 200 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 3:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 용균액(또는 테스트용 물 400 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 4:
        c2PlateSetup = `C2 96 딥웰의 ${crudeSpan}에 중화 혼합액(또는 테스트용 물 700 µL/well)을 채우고, ${cleanSpan}은 비워두세요.`;
        break;
      case 5:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 정제 상층액(또는 테스트용 물 600 µL/well)을 미리 채워 올려두세요.`;
        break;
      case 6:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 DNA 결합 비드(또는 테스트용 빈/소량 웰) 상태로 올려두세요.`;
        break;
      default:
        c2PlateSetup = `C2 96 딥웰의 ${cleanSpan}에 건조된 비드를 두고, 2차 자석 정제용 ${polishSpan}은 비워두세요.`;
        break;
    }
  }

  const reagentItems: Array<{ slot: string; name: string; amount: string; note?: string }> = [];
  const inRange = (s: number) => s >= startStep && s <= endStep;

  if (!isDabead) {
    if (inRange(1)) {
      const pm1Ul = Math.min(1500, n * 200 + 250);
      reagentItems.push({ slot: `A1:A1~(${n}개)`, name: '박테리아 펠릿 1.7 mL 튜브', amount: `${n}개`, note: '뚜껑 개방' });
      reagentItems.push({ slot: `A1:${pm1Well}`, name: 'PM1 버퍼 (1.7 mL 튜브)', amount: `${pm1Ul} µL 이상`, note: '6샘플 초과 시 추가 튜브' });
    }
    if (inRange(2)) {
      reagentItems.push({ slot: 'C3:A4', name: 'P2 용균 버퍼', amount: calc12WellMl(200, n), note: '+3.0 mL 데드볼륨 포함' });
    }
    if (inRange(3)) {
      reagentItems.push({ slot: 'C3:A5', name: 'PC 중화 버퍼', amount: calc12WellMl(200, n), note: '+3.0 mL 데드볼륨 포함' });
    }
    if (inRange(5)) {
      const beadUl = Math.min(1500, n * 50 + 180);
      reagentItems.push({ slot: 'C3:A7', name: 'PB 결합 버퍼', amount: calc12WellMl(600, Math.min(16, n)), note: '17샘플 이상 시 A6 추가' });
      reagentItems.push({ slot: `A1:${beadWell}`, name: 'NanoBeads (1.7 mL 튜브)', amount: `${beadUl} µL 이상`, note: '뚜껑 개방 · 바닥 가라앉아 있어도 자동 믹싱' });
    }
    if (inRange(6)) {
      const etohMl = Math.min(50, Math.max(25, Math.ceil(n * 2.0 + 12)));
      reagentItems.push({ slot: 'A3:A1', name: '80% 에탄올 (50 mL 코니컬)', amount: `${etohMl}~50 mL`, note: '뚜껑 반드시 개방 (19샘플 이상 시 A2 추가)' });
    }
    if (inRange(7)) {
      reagentItems.push({ slot: 'C3:A8', name: 'WE 세척 버퍼', amount: calc12WellMl(700, Math.min(8, n)), note: '9샘플 이상 시 A10~A12 추가' });
    }
    if (inRange(8)) {
      reagentItems.push({ slot: 'C3:A9', name: 'DW / EA (용출액)', amount: calc12WellMl(actualElutionAdd, n), note: `목표 ${elutionUl} µL 회수 기준` });
      reagentItems.push({
        slot: n <= 8 ? 'A1:A4~D5' : 'A1 새 튜브랙',
        name: '최종 DNA 회수용 1.7 mL 빈 튜브',
        amount: `${n}개`,
        note: '뚜껑 개방',
      });
    }
  } else {
    if (inRange(1)) {
      reagentItems.push({ slot: `A1:A1~(${n}개)`, name: '펠릿 1.7 mL 튜브', amount: `${n}개`, note: '뚜껑 개방' });
      reagentItems.push({ slot: 'C3:A1', name: 'Buffer P1', amount: calc12WellMl(200, n) });
    }
    if (inRange(2)) {
      reagentItems.push({ slot: 'C3:A2', name: 'Buffer P2', amount: calc12WellMl(200, n) });
    }
    if (inRange(3)) {
      reagentItems.push({ slot: 'C3:A6', name: 'Buffer N3', amount: calc12WellMl(300, Math.min(16, n)) });
    }
    if (inRange(5)) {
      reagentItems.push({ slot: 'C3:A3', name: 'Binding Buffer', amount: calc12WellMl(400, Math.min(16, n)) });
      reagentItems.push({ slot: 'C3:A5', name: 'DaBead 현탁액', amount: calc12WellMl(30, n) });
    }
    if (inRange(6)) {
      const etohMl = Math.min(50, Math.max(25, Math.ceil(n * 1.7 + 12)));
      reagentItems.push({ slot: 'A3:A1', name: '80% 에탄올 (50 mL 코니컬)', amount: `${etohMl}~50 mL`, note: '뚜껑 개방' });
    }
    if (inRange(7)) {
      reagentItems.push({ slot: 'C3:A10', name: 'DW / Elution Buffer', amount: calc12WellMl(actualElutionAdd, n) });
      reagentItems.push({ slot: n <= 12 ? 'A1:A4~D6' : 'A1 새 튜브랙', name: '최종 DNA 회수용 1.7 mL 튜브', amount: `${n}개`, note: '뚜껑 개방' });
    }
  }

  const hardwareChecklist: string[] = [
    'C2 슬롯: 96 딥웰 플레이트를 정위치에 장착 (위 안내대로 시료/테스트액 준비)',
  ];
  const needs200 = (!isDabead && (inRange(5) || inRange(8))) || (isDabead && (inRange(5) || inRange(7)));
  const needs1000 = (!isDabead && [1, 2, 3, 4, 5, 6, 7].some(inRange)) || (isDabead && [1, 2, 3, 4, 5, 6].some(inRange));
  if (needs200) {
    hardwareChecklist.push('A2 슬롯: 200 µL 필터 팁랙 장착 & 뚜껑 완전히 제거');
  }
  if (needs1000) {
    hardwareChecklist.push('D2 슬롯: 1000 µL 필터 팁랙 장착 & 뚜껑 완전히 제거');
  }
  const needsHS = (!isDabead && [2, 3, 5, 6, 8].some(inRange)) || (isDabead && [2, 3, 5, 6, 7].some(inRange));
  if (needsHS) {
    hardwareChecklist.push('D1 Heater-Shaker: 96딥웰 어댑터 장착 상태 & 위는 반드시 비워두기 (래치 주변 장애물 제거)');
  }
  const needsMag = (!isDabead && [3, 4, 5, 6, 7, 8].some(inRange)) || (isDabead && [3, 4, 5, 6, 7].some(inRange));
  if (needsMag) {
    hardwareChecklist.push('C1 슬롯: Magnetic Block GEN1 장착 및 위 비워두기');
  }
  const needsWaste = (!isDabead && [5, 6, 7].some(inRange)) || (isDabead && [5, 6].some(inRange));
  if (needsWaste) {
    hardwareChecklist.push('B2 슬롯: 195 mL 폐액통 비어 있는지 확인');
  }
  hardwareChecklist.push('D3 쓰레기통 여유 확인 & A4·B1·B3 슬롯 비워두기 (그리퍼 충돌 방지)');

  return { c2PlateSetup, reagentItems, hardwareChecklist };
}

export interface StepTestPanelProps {
  protocols: Protocol[];
  operatorName: string;
  onChangeOperatorName: (v: string) => void;
  pm1Well: string;
  beadWell: string;
  onChangePm1Well: (w: string) => void;
  onChangeBeadWell: (w: string) => void;
  adminPin: string;
  runSubmitting: boolean;
  hasActiveRun: boolean;
  isMockEnv: boolean;
  renderAdminPinBar: () => React.ReactNode;
  renderRobotTargetBanner: () => React.ReactNode;
  renderRunFeedback: () => React.ReactNode;
  onSubmitStepTest: (payload: {
    assay_type: AssayType;
    protocol_id: number;
    protocol_name: string;
    sample_count: number;
    elution_volume_ul: number;
    pm1_well: string;
    bead_well: string;
    start_step: number;
    end_step: number;
  }) => Promise<void>;
}

const A1_WELLS = ['A', 'B', 'C', 'D'].flatMap((r) => [1, 2, 3, 4, 5, 6].map((c) => `${r}${c}`));

export const StepTestPanel: React.FC<StepTestPanelProps> = ({
  protocols,
  operatorName,
  onChangeOperatorName,
  pm1Well,
  beadWell,
  onChangePm1Well,
  onChangeBeadWell,
  adminPin,
  runSubmitting,
  hasActiveRun,
  isMockEnv,
  renderAdminPinBar,
  renderRobotTargetBanner,
  renderRunFeedback,
  onSubmitStepTest,
}) => {
  const [assay, setAssay] = useState<AssayType>('miniprep');
  const [protocolId, setProtocolId] = useState<number | undefined>(undefined);
  const [rangeMode, setRangeMode] = useState<'single' | 'range'>('single');
  const [startStep, setStartStep] = useState<number>(5);
  const [endStep, setEndStep] = useState<number>(5);
  const [sampleCount, setSampleCount] = useState<number>(4);
  const [elutionUl, setElutionUl] = useState<number>(30);
  const [safetyConfirmed, setSafetyConfirmed] = useState<boolean>(false);

  const matchingProtocols = useMemo(() => {
    const seen = new Set<string>();
    return protocols.filter((p) => {
      if (p.assay_type !== assay || !p.is_active) return false;
      const key = `${p.file_path}:${p.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [protocols, assay]);

  useEffect(() => {
    if (matchingProtocols.length > 0) {
      if (!matchingProtocols.some((p) => p.id === protocolId)) {
        setProtocolId(matchingProtocols[0].id);
      }
    } else {
      setProtocolId(undefined);
    }
  }, [matchingProtocols, protocolId]);

  const selectedProtocol = useMemo(
    () => matchingProtocols.find((p) => p.id === protocolId) ?? null,
    [matchingProtocols, protocolId],
  );

  const isDabead = useMemo(() => {
    const hay = `${selectedProtocol?.file_path ?? ''} ${selectedProtocol?.name ?? ''}`.toLowerCase();
    return hay.includes('dabead') || hay.includes('biofact');
  }, [selectedProtocol]);

  const isMaglisto = useMemo(() => {
    const hay = `${selectedProtocol?.file_path ?? ''} ${selectedProtocol?.name ?? ''}`.toLowerCase();
    return hay.includes('maglisto') || hay.includes('k3601');
  }, [selectedProtocol]);

  const supportsStepTest = isMaglisto || isDabead;
  const steps: StepDef[] = isDabead ? DABEAD_STEPS : MAGLISTO_STEPS;
  const maxStep = steps.length;

  useEffect(() => {
    setStartStep((prev) => Math.min(prev, maxStep));
    setEndStep((prev) => Math.min(prev, maxStep));
  }, [maxStep]);

  const effStart = Math.max(1, Math.min(startStep, maxStep));
  const effEnd = rangeMode === 'single' ? effStart : Math.max(effStart, Math.min(endStep, maxStep));

  const selectedSteps = steps.filter((s) => s.step >= effStart && s.step <= effEnd);
  const activeSlotSet = useMemo(() => {
    const set = new Set<string>();
    for (const s of selectedSteps) {
      for (const sl of s.activeSlots) set.add(sl);
    }
    return set;
  }, [selectedSteps]);

  const setupGuide = useMemo(
    () => buildStepSetupGuide(isDabead, effStart, effEnd, sampleCount, elutionUl, pm1Well, beadWell),
    [isDabead, effStart, effEnd, sampleCount, elutionUl, pm1Well, beadWell],
  );

  const handleCardClick = (stepNum: number) => {
    setSafetyConfirmed(false);
    if (rangeMode === 'single') {
      setStartStep(stepNum);
      setEndStep(stepNum);
    } else {
      if (stepNum < effStart) {
        setStartStep(stepNum);
      } else {
        setEndStep(stepNum);
      }
    }
  };

  const canSubmit =
    Boolean(selectedProtocol) &&
    supportsStepTest &&
    Boolean(operatorName.trim()) &&
    Boolean(adminPin.trim()) &&
    safetyConfirmed &&
    !runSubmitting &&
    !hasActiveRun;

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>단계별 부분 테스트 (Step Test)</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#475569' }}>
            수정된 단계만 골라서 빠르게 동작을 검증할 수 있습니다. <strong>전체 실험 팁·C2 딥웰 재고는 자동 차감되지 않습니다.</strong>
          </p>
        </div>
        <span className="pill running" style={{ fontSize: 12 }}>
          플레이트 C2 시작 → 자동 이동 → 완료 후 C2 복귀
        </span>
      </div>

      {renderAdminPinBar()}
      {renderRobotTargetBanner()}

      {/* 1. 실험 방법 & 키트 선택 */}
      <div className="step-test-controls-grid">
        <label className="field">
          <span>1. 실험 방법 (Assay)</span>
          <select value={assay} onChange={(e) => setAssay(e.target.value as AssayType)}>
            {ASSAY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>2. 키트 / 프로토콜</span>
          <select
            value={protocolId ?? ''}
            onChange={(e) => setProtocolId(e.target.value ? Number(e.target.value) : undefined)}
            disabled={matchingProtocols.length === 0}
          >
            {matchingProtocols.length === 0 ? (
              <option value="">등록된 프로토콜 없음</option>
            ) : (
              matchingProtocols.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.vendor_kit || p.file_path})
                </option>
              ))
            )}
          </select>
        </label>

        <label className="field">
          <span>3. 테스트 샘플 수</span>
          <select value={sampleCount} onChange={(e) => setSampleCount(Number(e.target.value))}>
            {[1, 2, 3, 4, 6, 8, 12, 16, 24, 32].map((n) => (
              <option key={n} value={n}>
                {n}개 샘플
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>용출량 (µL)</span>
          <select value={elutionUl} onChange={(e) => setElutionUl(Number(e.target.value))}>
            {[15, 20, 30, 50, 70].map((v) => (
              <option key={v} value={v}>
                {v} µL
              </option>
            ))}
          </select>
        </label>
      </div>

      {isMaglisto ? (
        <div className="step-test-controls-grid" style={{ marginTop: 8 }}>
          <label className="field">
            <span>A1 PM1 튜브 위치</span>
            <select value={pm1Well} onChange={(e) => onChangePm1Well(e.target.value)}>
              {A1_WELLS.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>A1 NanoBeads 튜브 위치</span>
            <select value={beadWell} onChange={(e) => onChangeBeadWell(e.target.value)}>
              {A1_WELLS.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>테스트 담당자</span>
            <input
              value={operatorName}
              onChange={(e) => onChangeOperatorName(e.target.value)}
              placeholder="이름 입력"
            />
          </label>
        </div>
      ) : (
        <div className="step-test-controls-grid" style={{ marginTop: 8 }}>
          <label className="field">
            <span>테스트 담당자</span>
            <input
              value={operatorName}
              onChange={(e) => onChangeOperatorName(e.target.value)}
              placeholder="이름 입력"
            />
          </label>
        </div>
      )}

      {!supportsStepTest ? (
        <div className="banner info" style={{ marginTop: 14 }}>
          현재 선택한 실험 방법/키트에는 단계별 부분 테스트 프로토콜이 아직 등록되지 않았습니다.
          <strong> 플라스미드 미니프렙 (MagListo K-3601 / BioFACT DaBead)</strong>을 선택하면 각 단계별 단독·구간 테스트가 가능합니다.
        </div>
      ) : (
        <>
          {/* 2. 단일 vs 구간 선택 모드 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginTop: 16, marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>4. 테스트할 단계 선택</strong>
              <button
                type="button"
                className={`btn ${rangeMode === 'single' ? 'btn-primary' : ''}`}
                style={{ padding: '5px 11px', fontSize: 12 }}
                onClick={() => {
                  setRangeMode('single');
                  setEndStep(effStart);
                }}
              >
                단일 단계만 실행
              </button>
              <button
                type="button"
                className={`btn ${rangeMode === 'range' ? 'btn-primary' : ''}`}
                style={{ padding: '5px 11px', fontSize: 12 }}
                onClick={() => setRangeMode('range')}
              >
                구간 연속 실행 (시작~종료)
              </button>
            </div>

            {rangeMode === 'range' && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                <span>시작:</span>
                <select
                  value={effStart}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setStartStep(v);
                    if (endStep < v) setEndStep(v);
                    setSafetyConfirmed(false);
                  }}
                >
                  {steps.map((s) => (
                    <option key={s.step} value={s.step}>Step {s.step}</option>
                  ))}
                </select>
                <span>~ 종료:</span>
                <select
                  value={effEnd}
                  onChange={(e) => {
                    setEndStep(Math.max(effStart, Number(e.target.value)));
                    setSafetyConfirmed(false);
                  }}
                >
                  {steps
                    .filter((s) => s.step >= effStart)
                    .map((s) => (
                      <option key={s.step} value={s.step}>Step {s.step}</option>
                    ))}
                </select>
              </div>
            )}
          </div>

          {/* 3. 단계 카드 그리드 */}
          <div className="step-test-grid">
            {steps.map((s) => {
              const isSelected = s.step >= effStart && s.step <= effEnd;
              return (
                <button
                  key={s.step}
                  type="button"
                  className={`step-test-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => handleCardClick(s.step)}
                >
                  <div className="step-test-card-head">
                    <span className="step-test-badge">{s.short}</span>
                    {isSelected && <span className="step-test-check">선택됨</span>}
                  </div>
                  <div className="step-test-title">{s.title}</div>
                  <div className="step-test-desc">{s.desc}</div>
                  <div className="step-test-meta">
                    <span>시약: {s.reagents}</span>
                    <span>팁: {s.tips}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 4. 선택한 단계 전용 사전 배치 & 세팅 가이드 */}
          <div className="step-setup-panel">
            <div className="step-setup-header">
              <div>
                <div className="step-setup-title">
                  5. 실행 전 필수 배치 · 세팅 가이드 —{' '}
                  <span style={{ color: '#4338ca' }}>
                    {effStart === effEnd ? `Step ${effStart} 단독` : `Step ${effStart} ~ Step ${effEnd}`} ({sampleCount}샘플 기준)
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                  선택한 단계에 실제로 사용되는 슬롯·시약·플레이트 위치만 자동으로 정리했습니다. 아래 순서대로 세팅 후 전송하세요.
                </div>
              </div>
            </div>

            <div className="step-setup-body">
              {/* Left: C2 Plate + Reagents + Hardware Checklist */}
              <div className="step-setup-col">
                <div className="step-setup-block">
                  <div className="step-setup-block-title">① C2 96 딥웰 플레이트 사전 준비</div>
                  <div className="step-setup-c2-box">{setupGuide.c2PlateSetup}</div>
                </div>

                <div className="step-setup-block">
                  <div className="step-setup-block-title">② 이 테스트에 필요한 시약 · 튜브 위치 및 준비량</div>
                  {setupGuide.reagentItems.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: '#475569' }}>
                      추가 시약 불필요 (C2 플레이트에 담긴 시료만으로 바로 실행됩니다).
                    </div>
                  ) : (
                    <table className="step-setup-table">
                      <thead>
                        <tr>
                          <th>위치</th>
                          <th>시약 / 튜브</th>
                          <th>권장 준비량</th>
                          <th>참고</th>
                        </tr>
                      </thead>
                      <tbody>
                        {setupGuide.reagentItems.map((item) => (
                          <tr key={`${item.slot}-${item.name}`}>
                            <td><code>{item.slot}</code></td>
                            <td><strong>{item.name}</strong></td>
                            <td style={{ color: '#1d4ed8', fontWeight: 700 }}>{item.amount}</td>
                            <td style={{ color: '#64748b' }}>{item.note ?? '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="step-setup-block">
                  <div className="step-setup-block-title">③ 팁랙 · 모듈 사전 점검</div>
                  <ul className="step-setup-list">
                    {setupGuide.hardwareChecklist.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Right: Mini 4x4 Deck Highlight */}
              <div className="step-setup-deck-wrap">
                <div className="step-setup-block-title" style={{ marginBottom: 6 }}>
                  사용 슬롯 한눈에 보기 (강조 = 이번 테스트 사용)
                </div>
                <div className="step-mini-deck">
                  {MINI_DECK_ROWS.flat().map((cell) => {
                    const isUsed = activeSlotSet.has(cell.slot);
                    const isEmptyRequired = cell.slot === 'A4' || cell.slot === 'B1' || cell.slot === 'B3';
                    return (
                      <div
                        key={cell.slot}
                        className={`step-mini-slot ${isUsed ? 'active' : isEmptyRequired ? 'keep-empty' : 'idle'}`}
                      >
                        <div className="step-mini-slot-id">{cell.slot}</div>
                        <div className="step-mini-slot-label">{cell.label}</div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 8, lineHeight: 1.45 }}>
                  • <strong>파란색 강조 슬롯</strong>만 이번 단계 테스트에 실제 접근합니다.
                  <br />• <strong>A4·B1·B3</strong>은 그리퍼 충돌 방지를 위해 항상 비워두세요.
                </div>
              </div>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: 12,
              padding: '10px 12px',
              borderRadius: 8,
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            <input
              type="checkbox"
              checked={safetyConfirmed}
              onChange={(e) => setSafetyConfirmed(e.target.checked)}
            />
            위 세팅 가이드대로 C2 플레이트, 시약 위치·용량, 팁랙(뚜껑 개방) 및 모듈 배치를 모두 확인했습니다.
          </label>

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSubmit}
              onClick={() => {
                if (!selectedProtocol) return;
                onSubmitStepTest({
                  assay_type: assay,
                  protocol_id: selectedProtocol.id,
                  protocol_name: selectedProtocol.name,
                  sample_count: sampleCount,
                  elution_volume_ul: elutionUl,
                  pm1_well: pm1Well,
                  bead_well: beadWell,
                  start_step: effStart,
                  end_step: effEnd,
                });
              }}
            >
              {runSubmitting
                ? '전송 중...'
                : `${effStart === effEnd ? `Step ${effStart}` : `Step ${effStart}~${effEnd}`}만 ${isMockEnv ? '가상 로봇' : 'Opentrons Flex'}로 전송`}
            </button>
            {hasActiveRun && (
              <span style={{ fontSize: 12.5, color: '#b45309', fontWeight: 600 }}>
                현재 진행/대기 중인 Run이 끝나야 새 테스트를 전송할 수 있습니다.
              </span>
            )}
          </div>
          {renderRunFeedback()}
        </>
      )}
    </div>
  );
};
