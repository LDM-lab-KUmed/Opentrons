import React from 'react';
import type { AssayType } from '../types';

export type GuideKitKey = 'maglisto' | 'dabead' | 'pcr' | 'gel' | 'midiprep';

interface Props {
  kitKey: GuideKitKey;
  sampleCount: number;
  elutionVolumeUl?: number;
  compact?: boolean;
}

interface DeckSlotInfo {
  slot: string;
  title: string;
  sub: string;
  kind: 'tip200' | 'tip1000' | 'staging' | 'module' | 'plate' | 'reagent' | 'waste' | 'empty';
  badge?: string;
}

interface ReservoirWellInfo {
  well: string;
  reagent: string;
  ulPerSample: number;
  wellsCount?: number;
  color: string;
  note?: string;
}

interface ProtocolStepInfo {
  step: number;
  title: string;
  detail: string;
  timeHint: string;
}

export function resolveGuideKitKey(
  assayType: AssayType | string,
  protocolFilePath?: string,
  protocolName?: string,
): GuideKitKey {
  if (assayType === 'pcr_purification') return 'pcr';
  if (assayType === 'gel_purification') return 'gel';
  if (assayType === 'midiprep') return 'midiprep';
  const combined = `${protocolFilePath ?? ''} ${protocolName ?? ''}`.toLowerCase();
  if (combined.includes('dabead')) return 'dabead';
  return 'maglisto';
}

/**
 * Mathematically verified fill volume for nest_12_reservoir_15ml:
 * - Inner area A = 8.2 * 71.2 = 583.8 mm^2 (0.584 mL/mm), max 15.0 mL.
 * - Aspiration height z = 0.8 mm -> +1.2 mL additive dead volume guarantees >= 2.05 mm depth even at last sample.
 */
function calc12WellMl(ulPerSample: number, samplesInWell: number): number {
  const consumedMl = (ulPerSample * Math.max(1, samplesInWell)) / 1000;
  return consumedMl * 1.05 + 1.2;
}

/**
 * Mathematically verified fill volume for nest_1_reservoir_195ml (B3 80% EtOH):
 * - Inner area A = 107.76 * 71.26 = 7679 mm^2 (7.68 mL/mm), max 195.0 mL.
 * - Aspiration height z = 0.8 mm -> +15.0 mL additive dead volume guarantees >= 1.95 mm depth (prevents air aspiration).
 */
function calc195Ml(ulPerSample: number, sampleCount: number): number {
  const consumedMl = (ulPerSample * Math.max(1, sampleCount)) / 1000;
  return consumedMl * 1.1 + 15.0;
}

/**
 * Mathematically verified fill volume for PM1 in 1.7 mL conical tubes (A1 Col 6: D6 -> A6, max 6 samples/tube):
 * - Conical bottom holds 150 uL up to h ~ 8.5 mm (vs 2.05 mm at 1.2 mL in 15 mL reservoir) -> 50% less reagent & superior nanobead mixing!
 * - Max at 6 samples: 6 * 200 * 1.05 + 150 = 1410 uL <= 1500 uL safe tube capacity.
 */
function calcPm1TubeMl(samplesInTube: number): number {
  const consumedMl = (200 * Math.max(1, samplesInTube)) / 1000;
  return consumedMl * 1.05 + 0.15;
}

function formatPm1Tubes(sampleCount: number): string {
  const n = Math.max(1, sampleCount);
  const labels = ['D6', 'C6', 'B6', 'A6'];
  const batch1 = Math.min(20, n);
  const parts1: string[] = [];
  for (let i = 0; i < 4; i++) {
    const cnt = Math.min(6, Math.max(0, batch1 - i * 6));
    if (cnt > 0) parts1.push(`${labels[i]} ${calcPm1TubeMl(cnt).toFixed(1)}`);
  }
  if (n <= 20) {
    return `${parts1.join(' · ')} mL`;
  }
  const batch2 = n - 20;
  const parts2: string[] = [];
  for (let i = 0; i < 2; i++) {
    const cnt = Math.min(6, Math.max(0, batch2 - i * 6));
    if (cnt > 0) parts2.push(`${labels[i]} ${calcPm1TubeMl(cnt).toFixed(1)}`);
  }
  return `1차(${parts1.join('·')}) + 2차(${parts2.join('·')}) mL`;
}

function formatReservoirFill(r: ReservoirWellInfo, effUl: number, sampleCount: number): string {
  const n = Math.max(1, sampleCount);
  if (r.well.startsWith('A1:')) {
    return formatPm1Tubes(n);
  }
  if (r.well.startsWith('B3')) {
    return `${calc195Ml(effUl, n).toFixed(1)} mL`;
  }
  if ((r.wellsCount ?? 1) === 4) {
    // 1 well per 8 samples (A7: 1-8, A8: 9-16, A9: 17-24, A10: 25-32) -> max 7.1 mL/well, zero overflow!
    const labels = ['A7', 'A8', 'A9', 'A10'];
    const parts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const cnt = Math.min(8, Math.max(0, n - i * 8));
      if (cnt > 0) {
        parts.push(`${labels[i]} ${calc12WellMl(effUl, cnt).toFixed(1)}`);
      }
    }
    return `${parts.join(' · ')} mL`;
  }
  if ((r.wellsCount ?? 1) === 2) {
    // Protocol draws cols 0-1 (samples 1..16) from first well, cols 2-3 (samples 17..32) from second well
    const n1 = Math.min(16, n);
    const n2 = Math.max(0, n - 16);
    if (n2 === 0) {
      return `1번칸 ${calc12WellMl(effUl, n1).toFixed(1)} mL`;
    }
    return `1번칸 ${calc12WellMl(effUl, n1).toFixed(1)} · 2번칸 ${calc12WellMl(effUl, n2).toFixed(1)} mL`;
  }
  return `${calc12WellMl(effUl, n).toFixed(1)} mL`;
}

export function describePipettePlan(sampleCount: number): string {
  const fullCols = Math.floor(sampleCount / 8);
  const rem = sampleCount % 8;
  if (fullCols === 0 && rem === 1) return '우측 8채널 단일 노즐 (1팁 · 팁 낭비 0)';
  if (fullCols === 0) return `우측 8채널 부분 노즐 (${rem}팁 1회 병렬 · 팁 낭비 0)`;
  if (rem === 0) return `우측 8채널 풀 컬럼 (${fullCols}열 · 최고 속도)`;
  if (rem === 1) return `8채널 풀 컬럼 ${fullCols}열 + 단일 노즐 1팁`;
  return `8채널 풀 컬럼 ${fullCols}열 + 부분 노즐 ${rem}팁 병렬`;
}

/** Sample wells to load on the deep-well plate, e.g. "1열 A~H + 2열 A~B". */
export function describeSampleWells(sampleCount: number): string {
  const fullCols = Math.floor(sampleCount / 8);
  const rem = sampleCount % 8;
  const parts: string[] = [];
  if (fullCols > 0) parts.push(fullCols === 1 ? '1열 A~H' : `1~${fullCols}열 A~H`);
  if (rem === 1) parts.push(`${fullCols + 1}열 A`);
  else if (rem > 1) parts.push(`${fullCols + 1}열 A~${'ABCDEFGH'[rem - 1]}`);
  return parts.join(' + ');
}

const MAGLISTO_RESERVOIR: ReservoirWellInfo[] = [
  { well: 'A1:D6–A6 (1.7 mL 튜브)', reagent: 'PM1 (+RNase A · 비드)', ulPerSample: 200, color: '#38bdf8', note: '볼텍스 후 1.7 mL 튜브 분주(6샘플/튜브 · 뚜껑 개방 · C3:A1 비움)' },
  { well: 'C3:A2', reagent: 'P2 (Lysis)', ulPerSample: 200, color: '#818cf8', note: '침전 시 56°C 가온 용해' },
  { well: 'C3:A3', reagent: 'PC (중화)', ulPerSample: 200, color: '#a78bfa' },
  { well: 'C3:A4–A5', reagent: 'PB (결합)', ulPerSample: 600, wellsCount: 2, color: '#f59e0b', note: '카오트로픽 염 · 장갑 착용' },
  { well: 'C3:A6', reagent: 'NanoBeads', ulPerSample: 50, color: '#78716c', note: '200 µL 정밀 팁 · 볼텍스 현탁' },
  { well: 'B3 (전용통)', reagent: '80% EtOH (195 mL통)', ulPerSample: 2000, color: '#10b981', note: '감량 없이 정량 2 mL/샘플 · 직전 분주' },
  { well: 'C3:A7–A10', reagent: 'WE 세척액 (8개당 1칸)', ulPerSample: 700, wellsCount: 4, color: '#06b6d4', note: '넘침 방지 4칸 분할 (최대 7.1 mL/칸 · 필요한 칸만 채우기)' },
  { well: 'C3:A12', reagent: 'DW / EA (용출)', ulPerSample: 30, color: '#ec4899', note: '200 µL 정밀 팁 사용' },
];

const DABEAD_RESERVOIR: ReservoirWellInfo[] = [
  { well: 'C3:A1', reagent: 'Buffer P1 (+RNase A)', ulPerSample: 200, color: '#38bdf8', note: '4°C 보관' },
  { well: 'C3:A2', reagent: 'Buffer P2 (Lysis)', ulPerSample: 200, color: '#818cf8', note: '침전 시 56°C 가온' },
  { well: 'C3:A3, A7', reagent: 'Buffer N3/P3 (16개당 1칸)', ulPerSample: 300, wellsCount: 2, color: '#a78bfa', note: '1~16번 A3, 17~32번 A7 (최대 6.2 mL/칸)' },
  { well: 'C3:A4–A5', reagent: 'Binding Buffer', ulPerSample: 400, wellsCount: 2, color: '#f59e0b' },
  { well: 'C3:A6', reagent: 'DaBead 비드', ulPerSample: 30, color: '#78716c', note: '200 µL 정밀 팁 · 볼텍스 현탁' },
  { well: 'B3 (전용통)', reagent: '80% EtOH (195 mL통)', ulPerSample: 1600, color: '#10b981', note: '감량 없이 정량 1.6 mL/샘플 · 직전 분주' },
  { well: 'C3:A10', reagent: 'Elution / DW', ulPerSample: 30, color: '#ec4899', note: '200 µL 정밀 팁 사용' },
];

const MAGLISTO_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'A1 6열(D6~A6) PM1 튜브 → 펠릿 현탁 → C2 자동 이송 (좌 1채널)', detail: '좌측 1채널로 A1 6열(D6~A6) PM1 1.7 mL 튜브를 재현탁한 뒤 펠릿 튜브에 200 µL 분주·6회 고속 현탁하여 C2 96 딥웰로 옮깁니다. (21~32개는 20번 후 A1 랙 1회 교체)', timeHint: '약 1~3분' },
  { step: 2, title: 'P2 용균 (200 µL · D1 1000 rpm)', detail: '우측 8채널 비접촉 분주 후 그리퍼로 D1 Heater-Shaker(96웰 어댑터)에 올려 1000 rpm × 30초 부드럽게 흔듭니다.', timeHint: '약 45초' },
  { step: 3, title: 'PC 중화 (200 µL · D1 1000 rpm)', detail: '비접촉 분주 후 D1에서 1000 rpm × 30초 혼합하고 바로 C1 Magnetic Block으로 옮깁니다.', timeHint: '약 45초' },
  { step: 4, title: '2중 자석 정제 (Debris 제거)', detail: 'C1에서 90초 포집 → 상층액 550 µL를 4~6열(25↑: 5~8열)로, 60초 추가 포집 → 500 µL를 7~9열(25↑: 9~12열)로 옮깁니다.', timeHint: '약 3.5분' },
  { step: 5, title: 'PB + NanoBeads (200 µL 정밀 팁 · 컬럼마다 2회 재현탁) · D1 1000 rpm', detail: 'PB는 1000 µL 팁, NanoBeads(50 µL)는 A4→D2 자동 교체된 200 µL 정밀 팁으로 첫 컬럼 6회 + 이후 컬럼마다 2회 재현탁 후 분주하고 D1에서 1000 rpm × 60초 결합합니다.', timeHint: '약 3.5분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (B3 전용통 · 정량 100%)', detail: 'B3 195 mL 전용통에서 감량 없이 500 µL × 2회 에어갭 분주 → D1 1000 rpm × 30초 진탕 → C1 60초 포집. (2차 세척 직후 60°C 백그라운드 예열 시작)', timeHint: '약 3.5분' },
  { step: 7, title: 'WE 세척 (700 µL) + 파이프라인 잔량 제거 + 건조', detail: 'C1 위에서 WE 벽면 저속 분주 → 30초 대기 → 전체 열 720 µL 1차 폐기(z=1.8 mm) + 파이프라인 벽면 배수 → 초저속(25 µL/s) 80 µL 완전 잔량 제거 → 2분 건조합니다.', timeHint: '약 3.5분' },
  { step: 8, title: '60°C 용출 (1200 rpm) → C2 내부 2중 90초 자석 정제 → A1 새 1.7 mL 튜브 회수', detail: '15/30 µL 목표(24개 이하) 시 28/44 µL로 D1 60°C · 1200 rpm 1차 용출 → C1 90초 포집 후 C2 빈 열(10~12열)로 10 µL/s 이송 → C1 90초 2차 자석 정제 → 좌측 1채널 + 새 200 µL 팁(8 µL/s 초저속)으로 비드 없는 깨끗한 DNA를 A1 1.7 mL 튜브에 회수합니다. (PCR 플레이트 불필요)', timeHint: '약 4분' },
];

const DABEAD_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'A1 1.7 mL 펠릿 현탁 → C2 자동 이송 (좌 1채널)', detail: '좌측 1채널로 A1 1.7 mL 튜브에 Buffer P1 200 µL를 넣어 6회 현탁한 뒤 빈 C2 96 딥웰 플레이트로 자동 옮깁니다.', timeHint: '약 1~3분' },
  { step: 2, title: 'Buffer P2 용균 (200 µL · D1 1000 rpm)', detail: '우측 8채널 비접촉 분주 후 D1 Heater-Shaker에서 1000 rpm × 30초 부드럽게 흔듭니다.', timeHint: '약 45초' },
  { step: 3, title: 'Buffer N3 중화 (300 µL · D1 1000 rpm)', detail: '비접촉 분주 후 D1 1000 rpm × 30초 혼합하고 C1에서 2분간 정제합니다.', timeHint: '약 3분' },
  { step: 4, title: '상층액 이송 (600 µL)', detail: '새 1000 µL 팁으로 정제된 상층액 600 µL를 C2 5~8열(클린 웰)로 옮깁니다.', timeHint: '약 1분' },
  { step: 5, title: 'Binding + DaBead (200 µL 정밀 팁 · 컬럼마다 2회 재현탁) · D1 1000 rpm', detail: 'DaBead(30 µL)는 200 µL 정밀 팁으로 첫 컬럼 6회 + 이후 컬럼마다 2회 재현탁(마지막 저속 팁 세척) 후 분주하고 D1 1000 rpm × 60초 결합 → C1 90초 포집 및 폐기합니다.', timeHint: '약 3분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (B3 전용통 · 정량 100%)', detail: 'B3 195 mL 전용통에서 400 µL × 2회 에어갭 분주 + D1 1000 rpm × 30초 진탕 2회(2차 직후 56°C 예열) → 80 µL 완전 잔량 제거 → 2분 건조합니다.', timeHint: '약 5.5분' },
  { step: 7, title: '56°C 용출 (1200 rpm) → C2 내부 2중 90초 자석 정제 → A1 새 1.7 mL 튜브 회수', detail: '15/30 µL 목표 시 28/44 µL로 D1 56°C · 1200 rpm 1차 용출 → C1 90초 포집 후 C2 빈 열(9~12열)로 10 µL/s 이송 → C1 90초 2차 자석 정제 → 좌측 1채널 + 새 200 µL 팁(8 µL/s 초저속)으로 비드 없는 깨끗한 DNA를 A1 1.7 mL 튜브에 회수합니다. (PCR 플레이트 불필요)', timeHint: '약 4분' },
];

export const DeckSetupGuide: React.FC<Props> = ({
  kitKey,
  sampleCount,
  elutionVolumeUl = 30,
  compact = false,
}) => {
  const isMaglisto = kitKey === 'maglisto';
  const isDabead = kitKey === 'dabead';
  const isMiniprep = isMaglisto || isDabead;

  const sampleWells = describeSampleWells(sampleCount);
  const tubeCountInA1 = isMaglisto ? Math.min(20, sampleCount) : Math.min(24, sampleCount);
  const a1Sub = isMaglisto
    ? sampleCount <= 10
      ? `1~3열: 펠릿 ${sampleCount}개 · 4~6열(A4~B6): 새 회수 튜브 ${sampleCount}개 · 6열(${sampleCount <= 6 ? 'D6' : 'D6·C6'}): PM1 튜브 (뚜껑 개방)`
      : `1~${tubeCountInA1}번 펠릿(1~5열) + 6열(D6~A6) PM1 튜브 (최종 회수 직전 새 1.7 mL 튜브랙 교체)`
    : sampleCount <= 12
      ? `1~3열: 펠릿 ${sampleCount}개 · 4~6열: 새 회수 1.7 mL 튜브 ${sampleCount}개 (뚜껑 개방)`
      : `1~${tubeCountInA1}번 펠릿 (최종 회수 직전 새 1.7 mL 튜브랙으로 1회 교체)`;
  const slots: DeckSlotInfo[] = [
    // Row A
    {
      slot: 'A1',
      title: '24구 1.7 mL 튜브랙',
      sub: a1Sub,
      kind: 'plate',
      badge: isMaglisto ? '펠릿·PM1·회수' : '입·출력',
    },
    { slot: 'A2', title: '비워두기', sub: 'B2 폐액 충돌 방지 + 그리퍼 버퍼', kind: 'empty', badge: '비움' },
    { slot: 'A3', title: '비워두기', sub: 'B3 80% EtOH 부분 노즐 충돌 방지', kind: 'empty', badge: '비움' },
    { slot: 'A4', title: '200 µL 정밀 팁랙', sub: '비드·용출·1.7 mL 최종 회수 (D2 자동 교체)', kind: 'tip200', badge: '정밀' },
    // Row B
    { slot: 'B1', title: '비워두기', sub: 'C1 자석 블록 부분 노즐 충돌 방지', kind: 'empty', badge: '비움' },
    { slot: 'B2', title: '액체 폐액통 (195 mL)', sub: '비워서 올리기 (Waste)', kind: 'waste', badge: '폐액' },
    { slot: 'B3', title: '80% EtOH 전용통 (195 mL)', sub: `정량 100% · ${calc195Ml(isDabead ? 1600 : 2000, sampleCount).toFixed(1)} mL 채우기 (데드볼륨 15 mL 포함)`, kind: 'reagent', badge: 'EtOH' },
    { slot: 'B4', title: 'Staging 1000 µL #2', sub: 'D2 소진 시 그리퍼 자동 교체 · 뚜껑 제거', kind: 'staging', badge: 'Staging' },
    // Row C
    { slot: 'C1', title: 'Magnetic Block GEN1', sub: '96-Well 자석 · 위 비워두기', kind: 'module', badge: '자석' },
    { slot: 'C2', title: '빈 96 Deep-Well 플레이트', sub: `Step 1에서 A1 펠릿 → ${sampleWells} 이송 (2차 정제 포함 1장으로 완결)`, kind: 'plate', badge: '작업용' },
    { slot: 'C3', title: '12-Well 시약 리저버', sub: isDabead ? 'DaBead 시약 (A1~A7, A10)' : 'MagListo 시약 (A2~A10, A12 · A1 비움)', kind: 'reagent', badge: '시약' },
    { slot: 'C4', title: '비워두기', sub: 'PCR 플레이트 불필요 (C2 빈 열에서 2차 정제)', kind: 'empty', badge: '비움' },
    // Row D
    { slot: 'D1', title: 'Heater-Shaker GEN1', sub: '96-Well 어댑터 장착 (1000 rpm / 용출 1200 rpm · 위 비움)', kind: 'module', badge: '모듈' },
    { slot: 'D2', title: '1000 µL 팁랙 #1', sub: '1채널 + 8채널 풀/부분 공용 · 뚜껑 제거', kind: 'tip1000', badge: '활성' },
    { slot: 'D3', title: 'Trash Bin (쓰레기통)', sub: '팁 통 비워두기', kind: 'waste', badge: '폐기' },
    { slot: 'D4', title: '미장착 슬롯', sub: '비어 있음', kind: 'empty' },
  ];

  const reservoir = isDabead ? DABEAD_RESERVOIR : MAGLISTO_RESERVOIR;
  const steps = isDabead ? DABEAD_STEPS : MAGLISTO_STEPS;
  const kitTitle = isMaglisto
    ? '바이오니아 MagListo 5M (K-3601 v27)'
    : isDabead
      ? '바이오팩트 DaBead™ Miniprep (v1)'
      : kitKey === 'pcr'
        ? 'PCR Purification (프로토콜 준비 예정)'
        : kitKey === 'gel'
          ? 'Gel Purification (프로토콜 준비 예정)'
          : 'Midiprep (프로토콜 준비 예정)';

  const estTarget = elutionVolumeUl > 0 ? elutionVolumeUl : 30;
  const canPolishInPlate = isDabead || sampleCount <= 24;
  const twoStagePolish = estTarget <= 30 && canPolishInPlate;
  const actualElutionAdd =
    estTarget <= 15
      ? canPolishInPlate
        ? 28
        : estTarget + 8
      : estTarget <= 30
        ? canPolishInPlate
          ? 44
          : estTarget + 8
        : estTarget;
  const estRecovery = estTarget <= 30 ? estTarget : Math.max(10, estTarget - 8);

  return (
    <div className="deck-guide-root">
      <div className="deck-guide-summary">
        <div>
          <strong>{kitTitle}</strong> · 기준: <strong>{sampleCount}개 샘플</strong> ·{' '}
          {twoStagePolish ? (
            <>
              1차 용출 <strong>{actualElutionAdd} µL</strong> → 2차 자석 정제 → 최종 정확히{' '}
              <strong>{estRecovery} µL</strong> (200 µL 정밀 팁)
            </>
          ) : (
            <>
              용출 <strong>{actualElutionAdd} µL</strong> → 회수 약 <strong>{estRecovery} µL</strong>
            </>
          )}
        </div>
        <span className="pill locked">{describePipettePlan(sampleCount)}</span>
      </div>

      {/* Visual 4x4 Opentrons Flex Deck Diagram */}
      <div className="deck-section-title">1. Opentrons Flex 덱 배치도 (정면에서 본 기준 A1 → D4)</div>
      <div className="flex-deck-frame">
        <div className="flex-deck-col-headers">
          <span>1열 (좌측 모듈)</span>
          <span>2열 (작업 구역)</span>
          <span>3열 (우측 구역)</span>
          <span>4열 (Staging Area)</span>
        </div>
        <div className="flex-deck-grid">
          {slots.map((s) => (
            <div key={s.slot} className={`deck-slot kind-${s.kind}`}>
              <div className="deck-slot-top">
                <span className="deck-slot-id">{s.slot}</span>
                {s.badge && <span className="deck-slot-badge">{s.badge}</span>}
              </div>
              <div className="deck-slot-title">{s.title}</div>
              <div className="deck-slot-sub">{s.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 12-Well Reagent Reservoir Fill Calculator */}
      {isMiniprep && (
        <>
          <div className="deck-section-title" style={{ marginTop: 18 }}>
            2. C3 12-Well 시약 리저버 & B3 EtOH 분주 가이드 ({sampleCount}샘플 기준 · 데드볼륨 수학 검증 반영)
          </div>
          <div className="reservoir-grid">
            {reservoir.map((r) => {
              const isElutionWell = r.well.endsWith('A12') || (isDabead && r.well.endsWith('A10'));
              const effUl = isElutionWell ? actualElutionAdd : r.ulPerSample;
              const isTwoWell = (r.wellsCount ?? 1) === 2;
              const splitHint =
                isTwoWell && sampleCount <= 16
                  ? `${r.note ? `${r.note} · ` : ''}16개 이하는 첫 번째 칸만 채우면 됩니다`
                  : r.note;
              const effNote = isElutionWell
                ? twoStagePolish
                  ? `1차 ${actualElutionAdd} µL 용출 → 2차 자석 정제 후 정확히 ${estRecovery} µL 회수`
                  : `선택 용출량 ${actualElutionAdd} µL (회수 약 ${estRecovery} µL)`
                : splitHint;
              return (
                <div key={r.well} className="res-well-card" style={{ borderTopColor: r.color }}>
                  <div className="res-well-head">
                    <span className="res-well-pos">{r.well}</span>
                    <span className="res-well-vol">
                      {formatReservoirFill(r, effUl, sampleCount)}
                    </span>
                  </div>
                  <div className="res-well-name">{r.reagent}</div>
                  {effNote && <div className="res-well-note">{effNote}</div>}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Easy-to-read Step-by-Step Protocol Text */}
      {!compact && (
        <>
          <div className="deck-section-title" style={{ marginTop: 20 }}>
            3. 프로토콜 진행 순서 (읽기 쉬운 요약)
          </div>
          {isMiniprep ? (
            <div className="protocol-steps-list">
              {steps.map((st) => (
                <div key={st.step} className="protocol-step-row">
                  <div className="protocol-step-num">{st.step}</div>
                  <div className="protocol-step-body">
                    <div className="protocol-step-head">
                      <strong>{st.title}</strong>
                      <span className="pill">{st.timeHint}</span>
                    </div>
                    <div className="protocol-step-desc">{st.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="banner info" style={{ marginBottom: 0 }}>
              <span>
                <strong>{kitTitle}</strong> 프로토콜 파일이 아직 등록되지 않았습니다. 사용하시는 키트
                매뉴얼을 올려주시면 위와 동일한 덱 배치도·시약량 계산기·단계별 가이드를 바로 연결해
                드립니다.
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
