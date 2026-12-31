import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { AssayType, PlateStatusResponse, TipStatusResponse } from '../types';
import { PlateReusePlanner } from './PlateReusePlanner';
import { TipRackPlanner } from './TipRackPlanner';

export type GuideKitKey = 'maglisto' | 'dabead' | 'pcr' | 'gel' | 'midiprep';

interface Props {
  kitKey: GuideKitKey;
  sampleCount: number;
  elutionVolumeUl?: number;
  compact?: boolean;
  adminPin?: string;
  refreshKey?: number;
  pm1Well?: string;
  beadWell?: string;
  onChangePm1Well?: (well: string) => void;
  onChangeBeadWell?: (well: string) => void;
}

type SlotIconKind =
  | 'tuberack'
  | 'empty_guard'
  | 'tip200'
  | 'tip1000'
  | 'waste'
  | 'etoh'
  | 'mag'
  | 'deepwell'
  | 'res12'
  | 'hs'
  | 'trash'
  | 'unused';

interface DeckSlotInfo {
  slot: string;
  title: string;
  sub: string;
  kind: 'tip200' | 'tip1000' | 'staging' | 'module' | 'plate' | 'reagent' | 'waste' | 'empty';
  icon: SlotIconKind;
  badge?: string;
}

interface C3WellSlot {
  wellIndex: number; // 1..12 -> A1..A12
  label: string;
  ml: number | null; // null = unused/empty
  color: string;
  hint?: string;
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
 * Mathematically & experimentally verified bubble-free fill volume for opentrons_tough_12_reservoir_22ml:
 * - Inner area A = 8.2 * 70.7 = 579.7 mm^2 (0.580 mL/mm), max 22.0 mL.
 * - Aspiration height z = 0.6 mm @ 150 uL/s -> +3.0 mL dead volume guarantees >= 5.17 mm depth (zero vortex bubbles!).
 */
function calc12WellMl(ulPerSample: number, samplesInWell: number): number {
  const consumedMl = (ulPerSample * Math.max(1, samplesInWell)) / 1000;
  return consumedMl * 1.1 + 3.0;
}

/**
 * Mathematically verified fill volume for PM1 in 1.7 mL conical tubes (A1 Col 6: D6 -> A6, max 6 samples/tube):
 * - Max at 6 samples: 6 * 200 * 1.05 + 150 = 1410 uL <= 1500 uL safe tube capacity.
 */
function calcPm1TubeMl(samplesInTube: number): number {
  const consumedMl = (200 * Math.max(1, samplesInTube)) / 1000;
  return consumedMl * 1.05 + 0.15;
}

/**
 * Mathematically verified fill volume for NanoBeads in 1.7 mL conical tubes (A1:A6 [+ D5 if n>24]):
 * - Up to 24 samples in 1 tube: 24 * 50 * 1.05 + 200 = 1460 uL <= 1500 uL safe tube capacity.
 */
function calcBeadTubeMl(samplesInTube: number): number {
  const consumedMl = (50 * Math.max(1, samplesInTube)) / 1000;
  return consumedMl * 1.05 + 0.2;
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

function buildC3WellSlots(isDabead: boolean, sampleCount: number, actualElutionAdd: number): C3WellSlot[] {
  const n = Math.max(1, Math.min(32, sampleCount));
  const n16a = Math.min(16, n);
  const n16b = Math.max(0, n - 16);

  if (isDabead) {
    return [
      { wellIndex: 1, label: 'P1', ml: calc12WellMl(200, n), color: '#38bdf8', hint: '현탁(+RNase)' },
      { wellIndex: 2, label: 'P2', ml: calc12WellMl(200, n), color: '#818cf8', hint: '용균' },
      { wellIndex: 3, label: 'N3 #1', ml: calc12WellMl(300, n16a), color: '#a78bfa', hint: '1~16번' },
      { wellIndex: 4, label: 'Bind #1', ml: calc12WellMl(400, n16a), color: '#f59e0b', hint: '1~16번' },
      { wellIndex: 5, label: 'Bind #2', ml: n16b > 0 ? calc12WellMl(400, n16b) : null, color: '#f59e0b', hint: '17~32번' },
      { wellIndex: 6, label: 'DaBead', ml: calc12WellMl(30, n), color: '#78716c', hint: '볼텍스' },
      { wellIndex: 7, label: 'N3 #2', ml: n16b > 0 ? calc12WellMl(300, n16b) : null, color: '#a78bfa', hint: '17~32번' },
      { wellIndex: 8, label: '비움', ml: null, color: '#cbd5e1' },
      { wellIndex: 9, label: '비움', ml: null, color: '#cbd5e1' },
      { wellIndex: 10, label: 'DW/Elu', ml: calc12WellMl(actualElutionAdd, n), color: '#ec4899', hint: `1차 ${actualElutionAdd}µL` },
      { wellIndex: 11, label: '비움', ml: null, color: '#cbd5e1' },
      { wellIndex: 12, label: '비움', ml: null, color: '#cbd5e1' },
    ];
  }

  // MagListo v27: PM1 & NanoBeads are in A1 1.7mL tubes; C3: A4=P2, A5=PC, A7=PB (+A6 if >16), A8=WE (+A10..A12 if >8), A9=DW/EA
  const weCount = (idx: number) => Math.min(8, Math.max(0, n - idx * 8));
  return [
    { wellIndex: 1, label: '비움', ml: null, color: '#cbd5e1' },
    { wellIndex: 2, label: '비움', ml: null, color: '#cbd5e1' },
    { wellIndex: 3, label: '비움', ml: null, color: '#cbd5e1' },
    { wellIndex: 4, label: 'P2', ml: calc12WellMl(200, n), color: '#818cf8', hint: '용균' },
    { wellIndex: 5, label: 'PC', ml: calc12WellMl(200, n), color: '#a78bfa', hint: '중화' },
    { wellIndex: 6, label: n16b > 0 ? 'PB #2' : '비움', ml: n16b > 0 ? calc12WellMl(600, n16b) : null, color: n16b > 0 ? '#f59e0b' : '#cbd5e1', hint: n16b > 0 ? '17~32번' : undefined },
    { wellIndex: 7, label: n16b > 0 ? 'PB #1' : 'PB', ml: calc12WellMl(600, n16a), color: '#f59e0b', hint: n16b > 0 ? '1~16번' : '결합' },
    { wellIndex: 8, label: weCount(1) > 0 ? 'WE #1' : 'WE', ml: weCount(0) > 0 ? calc12WellMl(700, weCount(0)) : null, color: '#06b6d4', hint: weCount(1) > 0 ? '1~8번' : '세척' },
    { wellIndex: 9, label: 'DW/EA', ml: calc12WellMl(actualElutionAdd, n), color: '#ec4899', hint: `1차 ${actualElutionAdd}µL` },
    { wellIndex: 10, label: weCount(1) > 0 ? 'WE #2' : '비움', ml: weCount(1) > 0 ? calc12WellMl(700, weCount(1)) : null, color: weCount(1) > 0 ? '#06b6d4' : '#cbd5e1', hint: weCount(1) > 0 ? '9~16번' : undefined },
    { wellIndex: 11, label: weCount(2) > 0 ? 'WE #3' : '비움', ml: weCount(2) > 0 ? calc12WellMl(700, weCount(2)) : null, color: weCount(2) > 0 ? '#06b6d4' : '#cbd5e1', hint: weCount(2) > 0 ? '17~24번' : undefined },
    { wellIndex: 12, label: weCount(3) > 0 ? 'WE #4' : '비움', ml: weCount(3) > 0 ? calc12WellMl(700, weCount(3)) : null, color: weCount(3) > 0 ? '#06b6d4' : '#cbd5e1', hint: weCount(3) > 0 ? '25~32번' : undefined },
  ];
}

/** Small top-down labware schematic SVG inside each 4x4 deck slot card */
const SlotIcon: React.FC<{ icon: SlotIconKind; isMaglisto?: boolean }> = ({ icon, isMaglisto }) => {
  switch (icon) {
    case 'tuberack':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ffffff" stroke="#16a34a" strokeWidth="1.8" />
          {[0, 1, 2, 3, 4, 5].map((c) =>
            [0, 1, 2, 3].map((r) => {
              const isBeadDot = isMaglisto && c === 5 && r === 0;
              const isPm1Dot = isMaglisto && c === 5 && r >= 1;
              const fill = isBeadDot ? '#9333ea' : isPm1Dot ? '#f97316' : c < 2 ? '#22c55e' : c >= 3 && c < 5 ? '#38bdf8' : '#cbd5e1';
              return <circle key={`${r}-${c}`} cx={9 + c * 9.2} cy={8 + r * 7.2} r="2.6" fill={fill} opacity={0.92} />;
            }),
          )}
        </svg>
      );
    case 'res12':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ffffff" stroke="#ea580c" strokeWidth="1.8" />
          {Array.from({ length: 12 }, (_, i) => (
            <rect
              key={i}
              x={4.5 + i * 4.65}
              y="5"
              width="3.4"
              height="28"
              rx="1"
              fill={
                i === 0 ? '#818cf8' : i === 1 ? '#a78bfa' : i < 4 ? '#f59e0b' : i === 4 ? '#e2e8f0' : i < 9 ? '#06b6d4' : i === 9 ? '#ec4899' : '#e2e8f0'
              }
            />
          ))}
        </svg>
      );
    case 'etoh':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ffffff" stroke="#059669" strokeWidth="1.8" />
          {[0, 1, 2].map((c) =>
            [0, 1].map((r) => {
              const active = r === 0 && c === 0;
              const secondary = r === 0 && c === 1;
              return (
                <circle
                  key={`${r}-${c}`}
                  cx={14 + c * 18}
                  cy={12 + r * 14}
                  r="5.5"
                  fill={active ? '#10b981' : secondary ? '#a7f3d0' : '#f1f5f9'}
                  stroke={active || secondary ? '#059669' : '#cbd5e1'}
                  strokeWidth="1.3"
                />
              );
            }),
          )}
        </svg>
      );
    case 'waste':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#f8fafc" stroke="#64748b" strokeWidth="1.8" />
          <rect x="6" y="7" width="52" height="24" rx="3" fill="#e2e8f0" stroke="#94a3b8" strokeDasharray="3 2" />
          <text x="32" y="22.5" textAnchor="middle" fontSize="9" fontWeight="800" fill="#475569">WASTE</text>
        </svg>
      );
    case 'deepwell':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ffffff" stroke="#16a34a" strokeWidth="1.8" />
          {[0, 1, 2, 3, 4, 5, 6, 7].map((c) =>
            [0, 1, 2, 3].map((r) => (
              <rect
                key={`${r}-${c}`}
                x={6 + c * 6.8}
                y={6 + r * 6.8}
                width="4.5"
                height="4.5"
                rx="0.8"
                fill={c < 3 ? '#86efac' : '#e2e8f0'}
              />
            )),
          )}
        </svg>
      );
    case 'tip200':
    case 'tip1000':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill={icon === 'tip200' ? '#fefce8' : '#f0f9ff'} stroke={icon === 'tip200' ? '#ca8a04' : '#0284c7'} strokeWidth="1.8" />
          {[0, 1, 2, 3, 4, 5, 6, 7].map((c) =>
            [0, 1, 2, 3].map((r) => (
              <circle
                key={`${r}-${c}`}
                cx={8 + c * 6.8}
                cy={8 + r * 7}
                r={icon === 'tip200' ? '1.8' : '2.2'}
                fill={icon === 'tip200' ? '#eab308' : '#0284c7'}
              />
            )),
          )}
        </svg>
      );
    case 'mag':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ede9fe" stroke="#7c3aed" strokeWidth="1.8" />
          <path d="M22 10 L22 22 A10 10 0 0 0 42 22 L42 10" fill="none" stroke="#6d28d9" strokeWidth="4.5" strokeLinecap="round" />
          <rect x="19.5" y="8" width="5" height="4" fill="#ef4444" />
          <rect x="39.5" y="8" width="5" height="4" fill="#2563eb" />
        </svg>
      );
    case 'hs':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#ede9fe" stroke="#7c3aed" strokeWidth="1.8" />
          <rect x="10" y="8" width="44" height="22" rx="3" fill="#ffffff" stroke="#7c3aed" strokeWidth="1.5" />
          <path d="M16 19 Q24 13 32 19 T48 19" fill="none" stroke="#ea580c" strokeWidth="2.2" />
        </svg>
      );
    case 'trash':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="#e2e8f0" stroke="#475569" strokeWidth="1.8" />
          <rect x="10" y="7" width="44" height="24" rx="2" fill="#334155" />
          <text x="32" y="22.5" textAnchor="middle" fontSize="9" fontWeight="800" fill="#f8fafc">TRASH</text>
        </svg>
      );
    case 'empty_guard':
      return (
        <svg viewBox="0 0 64 38" className="deck-slot-svg" aria-hidden="true">
          <rect x="2" y="2" width="60" height="34" rx="4" fill="rgba(255,255,255,0.06)" stroke="#f87171" strokeWidth="1.4" strokeDasharray="4 2" />
          <line x1="16" y1="10" x2="48" y2="28" stroke="#f87171" strokeWidth="2" />
          <line x1="48" y1="10" x2="16" y2="28" stroke="#f87171" strokeWidth="2" />
        </svg>
      );
    default:
      return null;
  }
};

const MAGLISTO_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'A1 6열(D6~B6) PM1 튜브 → 펠릿 현탁 → C2 자동 이송 (좌 1채널)', detail: '좌측 1채널로 A1 6열(D6~B6) PM1 1.7 mL 튜브를 500/650 µL/s 고압 제트 재현탁(마지막 저속 기포 제거)한 뒤 펠릿 튜브에 200 µL 분주·6회 고속 현탁·touch_tip 완전 배출로 C2 96 딥웰에 옮깁니다.', timeHint: '약 2분' },
  { step: 2, title: 'P2 용균 (200 µL · D1 직접 이동·1000 rpm × 25초)', detail: '플레이트를 D1 Heater-Shaker(96웰 어댑터)로 바로 올려 P2 비접촉 분주 후 1000 rpm × 25초 부드럽게 흔듭니다. (플레이트 D1 유지)', timeHint: '약 35초' },
  { step: 3, title: 'PC 중화 (200 µL · D1 즉시 중화 × 25초 → C1)', detail: 'D1에서 왕복 이동 없이 즉시 PC를 분주해 알칼리 노출(gDNA 오염)을 최소화하고 1000 rpm × 25초 혼합 후 C1 Magnetic Block으로 옮깁니다.', timeHint: '약 35초' },
  { step: 4, title: '2중 자석 정제 (Debris 제거 · 60초 + 45초)', detail: 'C1에서 60초 포집 → 상층액 550 µL를 4~6열(25↑: 5~8열)로, 45초 추가 포집 → 500 µL를 7~9열(25↑: 9~12열)로 옮깁니다.', timeHint: '약 2.5분' },
  { step: 5, title: 'PB + A1:A6 NanoBeads (D1 직접 이동 · A2 고정 200 µL 팁) · 1000 rpm × 45초', detail: 'C1→D1 직접 이동 후 PB(1000 µL 팁)와 A1:A6 NanoBeads(50 µL, A2 고정 200 µL 팁 1개로 10회 고압 재현탁+저속 기포 제거)를 분주하고 D1에서 1000 rpm × 45초 결합 → C1 60초 포집합니다.', timeHint: '약 2.5분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (A3 50 mL 튜브랙 · 프리웨팅 · D1 직접 이동)', detail: 'A3 50 mL 튜브(A1, 19↑ 시 A2 추가)에서 팁 1회 프리웨팅 후 980 µL(+20 µL 에어갭) 동적 수위 추적 분주 → D1 1000 rpm × 20초 진탕 → C1 35초 포집. (2차 세척 직후 60°C 예열 시작)', timeHint: '약 2.5분' },
  { step: 7, title: 'WE 세척 (700 µL · 20초) + 파이프라인 잔량 제거 + 75초 건조', detail: 'C1 위에서 WE 벽면 저속 분주 → 20초 대기 → 전체 열 720 µL 1차 폐기 + 15초 배수 후 초저속(25 µL/s) 80 µL 완전 잔량 제거 → 75초 건조(과건조 방지)합니다.', timeHint: '약 2.5분' },
  { step: 8, title: '60°C 용출 (D1 직접 이동·멀티 분주) → C2 2중 자석 정제(50+45초) → A1 1.7 mL 회수', detail: 'C1→D1 직접 이동 후 A2 고정 200 µL 팁으로 용출 버퍼 멀티 분주 + 60°C · 1200 rpm × 60초 1차 용출 → C1 50초 포집 + C2 내부 45초 2차 자석 정제 → 8 µL/s 초저속 흡입·blow_out·touch_tip으로 A1 새 1.7 mL 튜브에 완전 회수합니다.', timeHint: '약 3분' },
];

const DABEAD_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'C3:A1의 Buffer P1 → A1 1.7 mL 펠릿 현탁 → C2 자동 이송 (좌 1채널)', detail: '좌측 1채널로 A1 1.7 mL 튜브에 Buffer P1 200 µL를 넣어 6회 현탁·touch_tip 완전 배출로 빈 C2 96 딥웰 플레이트로 옮깁니다.', timeHint: '약 2분' },
  { step: 2, title: 'Buffer P2 용균 (200 µL · D1 직접 이동·1000 rpm × 25초)', detail: '플레이트를 D1 Heater-Shaker로 바로 올려 P2 비접촉 분주 후 1000 rpm × 25초 부드럽게 흔듭니다. (플레이트 D1 유지)', timeHint: '약 35초' },
  { step: 3, title: 'Buffer N3 중화 (300 µL · D1 즉시 중화 × 25초 → C1)', detail: 'D1에서 왕복 이동 없이 즉시 N3를 분주해 gDNA 오염을 최소화하고 1000 rpm × 25초 혼합 후 C1에서 90초 정제합니다.', timeHint: '약 2.5분' },
  { step: 4, title: '상층액 이송 (600 µL)', detail: '새 1000 µL 팁으로 정제된 상층액 600 µL를 C2 5~8열(클린 웰)로 옮깁니다.', timeHint: '약 45초' },
  { step: 5, title: 'Binding + DaBead (D1 직접 이동 · A2 고정 200 µL 팁) · 1000 rpm × 45초', detail: 'C1→D1 직접 이동 후 Binding Buffer와 DaBead(30 µL, A2 고정 200 µL 팁으로 고압 재현탁)를 분주하고 D1 1000 rpm × 45초 결합 → C1 60초 포집 및 폐기합니다.', timeHint: '약 2.5분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (A3 50 mL 튜브랙 · 프리웨팅 · D1 직접 이동)', detail: 'A3 50 mL 튜브(A1, 23↑ 시 A2 추가)에서 팁 1회 프리웨팅 후 800 µL(+20 µL 에어갭) 동적 수위 추적 분주 + D1 1000 rpm × 20초 진탕 · C1 35초 포집 2회(2차 직후 56°C 예열) → 15초 배수·80 µL 완전 잔량 제거 → 75초 건조합니다.', timeHint: '약 3.5분' },
  { step: 7, title: '56°C 용출 (D1 직접 이동·멀티 분주) → C2 2중 자석 정제(50+45초) → A1 1.7 mL 회수', detail: 'C1→D1 직접 이동 후 A2 고정 200 µL 팁으로 용출 버퍼 멀티 분주 + 56°C · 1200 rpm × 60초 1차 용출 → C1 50초 포집 + C2 내부 45초 2차 자석 정제 → 8 µL/s 초저속 흡입·blow_out·touch_tip으로 A1 새 1.7 mL 튜브에 완전 회수합니다.', timeHint: '약 3분' },
];

export const DeckSetupGuide: React.FC<Props> = ({
  kitKey,
  sampleCount,
  elutionVolumeUl = 30,
  compact = false,
  adminPin = '',
  refreshKey = 0,
  pm1Well = 'D6',
  beadWell = 'A6',
  onChangePm1Well,
  onChangeBeadWell,
}) => {
  const isMaglisto = kitKey === 'maglisto';
  const isDabead = kitKey === 'dabead';
  const isMiniprep = isMaglisto || isDabead;

  const nSamples = Math.max(1, Math.min(32, sampleCount));
  const [tipStatus, setTipStatus] = useState<TipStatusResponse | null>(null);
  const [plateStatus, setPlateStatus] = useState<PlateStatusResponse | null>(null);
  const [a1PickMode, setA1PickMode] = useState<'pm1' | 'bead'>('pm1');
  const tipReqIdRef = useRef(0);
  const plateReqIdRef = useRef(0);

  const loadTipStatus = useCallback(() => {
    if (!isMiniprep) return;
    const reqId = ++tipReqIdRef.current;
    api
      .getTipStatus(isDabead ? 'dabead' : 'maglisto', nSamples, elutionVolumeUl > 0 ? elutionVolumeUl : 30)
      .then((res) => {
        if (reqId === tipReqIdRef.current) setTipStatus(res);
      })
      .catch(() => {});
  }, [isMiniprep, isDabead, nSamples, elutionVolumeUl]);

  const loadPlateStatus = useCallback(() => {
    if (!isMiniprep) return;
    const reqId = ++plateReqIdRef.current;
    api
      .getPlateStatus(isDabead ? 'dabead' : 'maglisto', nSamples, elutionVolumeUl > 0 ? elutionVolumeUl : 30)
      .then((res) => {
        if (reqId === plateReqIdRef.current) setPlateStatus(res);
      })
      .catch(() => {});
  }, [isMiniprep, isDabead, nSamples, elutionVolumeUl]);

  useEffect(() => {
    loadTipStatus();
    loadPlateStatus();
  }, [loadTipStatus, loadPlateStatus, refreshKey]);
  const sampleWells = describeSampleWells(nSamples);
  const tubeCountInA1 = isMaglisto ? Math.min(18, nSamples) : Math.min(24, nSamples);
  const etohTubeLimit = isDabead ? 22 : 18;
  const etohTubeCount = nSamples > etohTubeLimit ? 2 : 1;
  const etohUsedMl = ((isDabead ? 1600 : 1960) * nSamples) / 1000;

  const estTarget = elutionVolumeUl > 0 ? elutionVolumeUl : 30;
  const canPolishInPlate = isDabead || nSamples <= 24;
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

  const c3Wells = buildC3WellSlots(isDabead, nSamples, actualElutionAdd);

  // Reserved sample wells on A1 24-tube rack (Pellets + DNA output tubes for n <= 8)
  const a1AllWells = [
    'A1', 'B1', 'C1', 'D1', 'A2', 'B2', 'C2', 'D2', 'A3', 'B3', 'C3', 'D3',
    'A4', 'B4', 'C4', 'D4', 'A5', 'B5', 'C5', 'D5', 'A6', 'B6', 'C6', 'D6',
  ];
  const reservedA1Set = new Set<string>();
  for (let i = 0; i < tubeCountInA1; i++) reservedA1Set.add(a1AllWells[i]);
  if (isMaglisto && nSamples <= 8) {
    for (let i = 0; i < nSamples; i++) reservedA1Set.add(a1AllWells[12 + i]);
  }
  const availableA1Wells = a1AllWells.filter((w) => !reservedA1Set.has(w));

  // Normalize effective PM1 and Bead well (auto-fallback if sample count grew into a custom well)
  const effBeadWell =
    isMaglisto && availableA1Wells.includes(beadWell)
      ? beadWell
      : availableA1Wells.includes('A6')
        ? 'A6'
        : availableA1Wells[availableA1Wells.length - 1] ?? 'A6';
  const effPm1Well =
    isMaglisto && availableA1Wells.includes(pm1Well) && pm1Well !== effBeadWell
      ? pm1Well
      : availableA1Wells.find((w) => w === 'D6' && w !== effBeadWell) ??
        availableA1Wells.find((w) => w !== effBeadWell) ??
        'D6';

  // MagListo PM1 tubes (starting at effPm1Well, 6 samples/tube) + NanoBeads (starting at effBeadWell)
  const pm1Map = new Map<string, number>();
  const beadMap = new Map<string, number>();
  const pm1WellOrder: string[] = [];
  let beadSecondaryWell = 'D5';
  if (isMaglisto) {
    pm1WellOrder.push(effPm1Well);
    for (const cand of ['D6', 'C6', 'B6', 'A6', 'D5', 'C5', 'B5', 'A5', 'D4', 'C4', 'B4', 'A4', 'D3', 'C3', 'B3', 'A3']) {
      if (pm1WellOrder.length >= 3) break;
      if (!pm1WellOrder.includes(cand) && cand !== effBeadWell && !reservedA1Set.has(cand)) {
        pm1WellOrder.push(cand);
      }
    }
    const batch1 = Math.min(18, nSamples);
    for (let i = 0; i < pm1WellOrder.length; i++) {
      const cnt = Math.min(6, Math.max(0, batch1 - i * 6));
      if (cnt > 0) pm1Map.set(pm1WellOrder[i], calcPm1TubeMl(cnt));
    }
    beadSecondaryWell =
      ['D5', 'C5', 'B5', 'A5', 'A6', 'B6', 'C6', 'D6'].find(
        (cand) => cand !== effBeadWell && cand !== effPm1Well && !reservedA1Set.has(cand),
      ) ?? 'D5';
    if (nSamples <= 24) {
      beadMap.set(effBeadWell, calcBeadTubeMl(nSamples));
    } else {
      beadMap.set(effBeadWell, calcBeadTubeMl(16));
      beadMap.set(beadSecondaryWell, calcBeadTubeMl(nSamples - 16));
    }
  }

  const pm1ActiveLabel = Array.from(pm1Map.keys()).join('·') || effPm1Well;
  const beadActiveLabel = Array.from(beadMap.keys()).join('·') || effBeadWell;

  const handleSelectA1Well = (pos: string) => {
    if (!isMaglisto || !onChangePm1Well || !onChangeBeadWell) return;
    if (reservedA1Set.has(pos)) return;
    if (a1PickMode === 'pm1') {
      if (pos === effBeadWell) {
        // Swap PM1 and Bead cleanly
        onChangeBeadWell(effPm1Well);
      }
      onChangePm1Well(pos);
    } else {
      if (pos === effPm1Well) {
        onChangePm1Well(effBeadWell);
      }
      onChangeBeadWell(pos);
    }
  };

  const a1Sub = isMaglisto
    ? nSamples <= 8
      ? `1~2열: 펠릿 ${nSamples}개 · 4~5열: 회수 튜브 · PM1: ${pm1ActiveLabel} · Bead: ${beadActiveLabel}`
      : `1~5열: 펠릿 1~${tubeCountInA1}번 · PM1: ${pm1ActiveLabel} · Bead: ${beadActiveLabel} (회수 전 랙 교체)`
    : nSamples <= 12
      ? `1~3열: 펠릿 ${nSamples}개 · 4~6열: 새 회수 튜브 ${nSamples}개 (뚜껑 열기)`
      : `1~${tubeCountInA1}번 펠릿 (회수 직전 새 튜브랙으로 1회 교체)`;

  const slots: DeckSlotInfo[] = [
    // Row A
    {
      slot: 'A1',
      title: '24구 1.7 mL 튜브랙',
      sub: a1Sub,
      kind: 'plate',
      icon: 'tuberack',
      badge: isMaglisto ? '펠릿·비드·회수' : '펠릿·회수',
    },
    {
      slot: 'A2',
      title: '200 µL 정밀 팁랙 #1 (활성)',
      sub: tipStatus
        ? `잔여 ${tipStatus.a2_200.remaining_tips}/96개 (필요 ${tipStatus.a2_200.needed_tips}개 · 소진 시 C4 자동 교체)`
        : '뚜껑 제거 · 좌 1채널 전용 (소진 시 C4에서 자동 스왑)',
      kind: 'tip200',
      icon: 'tip200',
      badge: tipStatus?.c4_spare_required ? 'C4 스왑 예정' : '200µL 활성',
    },
    {
      slot: 'A3',
      title: '80% EtOH 50mL 튜브랙',
      sub:
        etohTubeCount === 1
          ? `A1에 50 mL 튜브 1개 (45~50 mL · 뚜껑 열기 · 사용 ${etohUsedMl.toFixed(1)} mL)`
          : `A1·A2에 50 mL 튜브 2개 (각 45~50 mL · 뚜껑 열기 · 총 ${etohUsedMl.toFixed(1)} mL)`,
      kind: 'reagent',
      icon: 'etoh',
      badge: '50mL EtOH',
    },
    { slot: 'A4', title: '반드시 비우기', sub: 'D2↔B4 · A2↔C4 팁랙 교체 시 임시 거치', kind: 'empty', icon: 'empty_guard', badge: '스왑 버퍼' },
    // Row B
    { slot: 'B1', title: '반드시 비우기', sub: 'C1 자석 블록 부분 노즐 충돌 방지', kind: 'empty', icon: 'empty_guard', badge: '비움' },
    { slot: 'B2', title: '액체 폐액통 (195 mL)', sub: '빈 통 올리기 (Waste)', kind: 'waste', icon: 'waste', badge: '폐액' },
    { slot: 'B3', title: '반드시 비우기', sub: 'C3 12-Well 부분 노즐 충돌 방지', kind: 'empty', icon: 'empty_guard', badge: '비움' },
    {
      slot: 'B4',
      title: tipStatus?.b4_spare_required ? '★ 여분 1000 µL 팁랙 필수!' : '여분 1000 µL 팁랙 #2',
      sub: tipStatus?.b4_spare_required
        ? `D2 잔여(${tipStatus.d2_1000.remaining_tips}개) 부족 또는 1랙 초과 → 실행 중 B4에서 자동 스왑!`
        : '뚜껑 제거 · D2 1000 µL 소진 시 자동 교체',
      kind: tipStatus?.b4_spare_required ? 'reagent' : 'staging',
      icon: 'tip1000',
      badge: tipStatus?.b4_spare_required ? '자동 스왑 예정' : '1000µL 여분',
    },
    // Row C
    { slot: 'C1', title: 'Magnetic Block GEN1', sub: '자석 모듈 · 위 비워두기', kind: 'module', icon: 'mag', badge: '자석' },
    {
      slot: 'C2',
      title: plateStatus?.plan.needs_new_plate
        ? '★ 새 96 Deep-Well 교체 필수!'
        : '96 Deep-Well 플레이트 (재활용)',
      sub: plateStatus
        ? plateStatus.plan.needs_new_plate
          ? `기존 플레이트 잔여(${plateStatus.remaining_wells}웰) 부족 → 새 플레이트로 교체`
          : `잔여 ${plateStatus.remaining_wells}/96웰 · 이번 예정 ${plateStatus.plan.planned_well_count}웰 (재사용 ${plateStatus.reuse_count}회)`
        : `비워서 올림 (${sampleWells} 자동 이송 · 2차 정제 포함)`,
      kind: plateStatus?.plan.needs_new_plate ? 'reagent' : 'plate',
      icon: 'deepwell',
      badge: plateStatus?.plan.needs_new_plate ? '교체 필요' : '재활용',
    },
    { slot: 'C3', title: '12-Well 시약 리저버', sub: isDabead ? '아래 3번 그림대로 P1~Elu 채우기' : '아래 3번 그림대로 A4=P2·A5=PC·A7=PB·A8=WE·A9=DW/EA 채우기', kind: 'reagent', icon: 'res12', badge: '시약' },
    {
      slot: 'C4',
      title: tipStatus?.c4_spare_required ? '★ 여분 200 µL 팁랙 필수!' : '여분 200 µL 팁랙 #2',
      sub: tipStatus?.c4_spare_required
        ? `A2 잔여(${tipStatus.a2_200.remaining_tips}개) 부족 → 실행 중 C4에서 자동 스왑!`
        : '뚜껑 제거 · A2 200 µL 소진 시 자동 교체',
      kind: tipStatus?.c4_spare_required ? 'reagent' : 'tip200',
      icon: 'tip200',
      badge: tipStatus?.c4_spare_required ? '자동 스왑 예정' : '200µL 여분',
    },
    // Row D
    { slot: 'D1', title: 'Heater-Shaker GEN1', sub: '96-Well 어댑터 장착 (1000 / 용출 1200 rpm · 위 비움)', kind: 'module', icon: 'hs', badge: '진탕·가열' },
    {
      slot: 'D2',
      title: '1000 µL 팁랙 #1 (활성)',
      sub: tipStatus
        ? tipStatus.b4_spare_required
          ? `잔여 ${tipStatus.d2_1000.remaining_tips}/96개 (필요 ${tipStatus.d2_1000.needed_tips}개 · B4 자동 스왑 예정)`
          : `잔여 ${tipStatus.d2_1000.remaining_tips}/96개 (필요 ${tipStatus.d2_1000.needed_tips}개 · 8채널 준비 완료 ✓)`
        : '뚜껑 제거 · 1채널+8채널 공용',
      kind: 'tip1000',
      icon: 'tip1000',
      badge: tipStatus?.b4_spare_required ? 'B4 스왑 예정' : '1000µL 활성',
    },
    { slot: 'D3', title: 'Trash Bin (쓰레기통)', sub: '팁 통 비워두기', kind: 'waste', icon: 'trash', badge: '폐기' },
    { slot: 'D4', title: '미장착 슬롯', sub: '비어 있음', kind: 'empty', icon: 'unused' },
  ];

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

  const tubeRows = ['A', 'B', 'C', 'D'];
  const tubeCols = [1, 2, 3, 4, 5, 6];
  const singleRackMax = isMaglisto ? 8 : 12;

  return (
    <div className="deck-guide-root">
      <div className="deck-guide-summary">
        <div>
          <strong>{kitTitle}</strong> · 기준: <strong>{nSamples}개 샘플</strong>
          {nSamples <= 4 && isMiniprep && (
            <>
              {' '}· 예상 소요: <strong>{isDabead ? '약 17.8분' : '약 19.0분'} (≤ 20분)</strong>
            </>
          )}{' '}
          ·{' '}
          {twoStagePolish ? (
            <>
              1차 용출 <strong>{actualElutionAdd} µL</strong> → C2 내부 2차 자석 정제 → 최종{' '}
              <strong>{estRecovery} µL</strong> (A1 새 1.7 mL 튜브 회수)
            </>
          ) : (
            <>
              용출 <strong>{actualElutionAdd} µL</strong> → 회수 약 <strong>{estRecovery} µL</strong>
            </>
          )}
        </div>
        <span className="pill locked">{describePipettePlan(nSamples)}</span>
      </div>

      {isMiniprep && tipStatus && (
        <TipRackPlanner
          kit={isDabead ? 'dabead' : 'maglisto'}
          sampleCount={nSamples}
          elutionVolumeUl={estTarget}
          tipStatus={tipStatus}
          adminPin={adminPin}
          onUpdated={loadTipStatus}
        />
      )}

      {isMiniprep && plateStatus && (
        <PlateReusePlanner
          kit={isDabead ? 'dabead' : 'maglisto'}
          sampleCount={nSamples}
          elutionVolumeUl={estTarget}
          plateStatus={plateStatus}
          adminPin={adminPin}
          onUpdated={loadPlateStatus}
        />
      )}

      {/* SECTION 1: Visual 4x4 Opentrons Flex Deck Diagram */}
      <div className="deck-section-title">1. Opentrons Flex 전체 덱 배치도 (장비 정면에서 바라본 모습)</div>
      <div className="flex-deck-frame">
        <div className="flex-deck-col-headers">
          <span>1열 (좌측 모듈)</span>
          <span>2열 (작업 구역)</span>
          <span>3열 (시약 · 폐기)</span>
          <span>4열 (우측 Staging)</span>
        </div>
        <div className="flex-deck-grid">
          {slots.map((s) => (
            <div key={s.slot} className={`deck-slot kind-${s.kind}`}>
              <div className="deck-slot-top">
                <span className="deck-slot-id">{s.slot}</span>
                {s.badge && <span className="deck-slot-badge">{s.badge}</span>}
              </div>
              {s.icon !== 'unused' && <SlotIcon icon={s.icon} isMaglisto={isMaglisto} />}
              <div className="deck-slot-title">{s.title}</div>
              <div className="deck-slot-sub">{s.sub}</div>
            </div>
          ))}
        </div>
        <div className="flex-deck-front-bar">▲ 장비 전면 도어 (작업자 서 있는 방향) ▲</div>
      </div>

      {isMiniprep && (
        <>
          {/* SECTION 2: A1 24-Tube Rack Physical Diagram (Pellets + PM1/NanoBeads + Output Tubes) */}
          <div className="deck-section-title" style={{ marginTop: 18 }}>
            2. A1 슬롯 24구 1.7 mL 튜브랙 꽂는 위치 ({nSamples}샘플 · 모든 튜브 뚜껑 열기)
          </div>
          <div className="tuberack-guide-box">
            {isMaglisto && onChangePm1Well && onChangeBeadWell && (
              <div className="a1-reagent-picker">
                <span className="a1-picker-label">시약 튜브 위치 지정 (빈 칸 클릭 또는 선택):</span>
                <button
                  type="button"
                  className={`a1-mode-btn pm1 ${a1PickMode === 'pm1' ? 'active' : ''}`}
                  onClick={() => setA1PickMode('pm1')}
                >
                  PM1: {effPm1Well}
                </button>
                <select
                  className="a1-well-select"
                  value={effPm1Well}
                  aria-label="PM1 튜브 위치"
                  onChange={(e) => {
                    const next = e.target.value;
                    if (next === effBeadWell) onChangeBeadWell(effPm1Well);
                    onChangePm1Well(next);
                  }}
                >
                  {availableA1Wells.map((w) => (
                    <option key={w} value={w}>
                      PM1 → {w}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={`a1-mode-btn bead ${a1PickMode === 'bead' ? 'active' : ''}`}
                  onClick={() => setA1PickMode('bead')}
                >
                  NanoBeads: {effBeadWell}
                </button>
                <select
                  className="a1-well-select"
                  value={effBeadWell}
                  aria-label="NanoBeads 튜브 위치"
                  onChange={(e) => {
                    const next = e.target.value;
                    if (next === effPm1Well) onChangePm1Well(effBeadWell);
                    onChangeBeadWell(next);
                  }}
                >
                  {availableA1Wells.map((w) => (
                    <option key={w} value={w}>
                      Bead → {w}
                    </option>
                  ))}
                </select>
                {(effPm1Well !== 'D6' || effBeadWell !== 'A6') && (
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '3px 8px', fontSize: 11 }}
                    onClick={() => {
                      onChangePm1Well('D6');
                      onChangeBeadWell('A6');
                    }}
                  >
                    기본값(D6·A6)
                  </button>
                )}
              </div>
            )}
            <div className="tuberack-legend">
              <span className="tr-chip pellet">● 펠릿 튜브 (상층액 버린 균체)</span>
              {isMaglisto && (
                <>
                  <span className="tr-chip pm1">● PM1 1.7 mL 튜브 ({pm1ActiveLabel})</span>
                  <span className="tr-chip bead">● NanoBeads 1.7 mL 튜브 ({beadActiveLabel} · C3 제외)</span>
                </>
              )}
              {nSamples <= singleRackMax ? (
                <span className="tr-chip elute">● 새 빈 1.7 mL 튜브 (최종 DNA 회수용 · 동시 장착)</span>
              ) : (
                <span className="tr-chip warn">
                  ⚠ {singleRackMax + 1}개 이상: 1~{tubeCountInA1}번 펠릿{isMaglisto ? ` + PM1(${pm1ActiveLabel})·비드(${beadActiveLabel})` : ''}만 먼저 꽂고, 회수 직전 Pause 때 새 1.7 mL 튜브랙으로 교체합니다.
                  {isMaglisto && nSamples > 18 ? ' (19~32번은 18번 완료 후 펠릿+PM1+비드 1회 추가 교체)' : ''}
                </span>
              )}
            </div>
            <div className="tuberack-grid">
              <div className="tr-corner">A1랙</div>
              {tubeCols.map((c) => (
                <div key={c} className="tr-col-head">
                  {c}열
                </div>
              ))}
              {tubeRows.map((row, rIdx) => (
                <React.Fragment key={row}>
                  <div className="tr-row-head">{row}</div>
                  {tubeCols.map((col, cIdx) => {
                    const pos = `${row}${col}`;
                    const slotIdx = cIdx * 4 + rIdx; // 0..23 column-major
                    const pm1Ml = pm1Map.get(pos);
                    const beadMl = beadMap.get(pos);
                    const isPellet = pm1Ml == null && beadMl == null && slotIdx < tubeCountInA1;
                    const isElute =
                      pm1Ml == null && beadMl == null && nSamples <= singleRackMax && cIdx >= 3 && slotIdx - 12 < nSamples;
                    const kindClass =
                      beadMl != null
                        ? 'bead'
                        : pm1Ml != null
                          ? 'pm1'
                          : isPellet
                            ? 'pellet'
                            : isElute
                              ? 'elute'
                              : 'empty';
                    const label =
                      beadMl != null
                        ? `Bead ${beadMl.toFixed(1)}mL`
                        : pm1Ml != null
                          ? `PM1 ${pm1Ml.toFixed(1)}mL`
                          : isPellet
                            ? `펠릿 #${slotIdx + 1}`
                            : isElute
                              ? `DNA #${slotIdx - 11}`
                              : '·';
                    const canPick =
                      isMaglisto && Boolean(onChangePm1Well && onChangeBeadWell) && !reservedA1Set.has(pos);
                    return (
                      <button
                        key={pos}
                        type="button"
                        className={`tr-well ${kindClass} ${canPick ? 'pickable' : ''}`}
                        disabled={!canPick}
                        onClick={() => handleSelectA1Well(pos)}
                        title={
                          canPick
                            ? `${pos} · 클릭하여 ${a1PickMode === 'pm1' ? 'PM1' : 'NanoBeads'} 위치로 지정`
                            : `${pos} · ${label}`
                        }
                      >
                        <span className="tr-well-pos">{pos}</span>
                        <span className="tr-well-lbl">{label}</span>
                      </button>
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* SECTION 3: C3 12-Well Reagent Reservoir Physical Diagram + A3 50mL Conical EtOH Rack */}
          <div className="deck-section-title" style={{ marginTop: 18 }}>
            3. 시약 채우기 그림 — C3 12칸 리저버 & A3 50 mL 에탄올 튜브랙 ({nSamples}샘플 기준)
          </div>

          <div className="reagent-visual-layout">
            <div className="res12-chassis">
              <div className="res12-header">
                <strong>C3 슬롯: Opentrons Tough 12-Well 리저버 (최대 22 mL/칸)</strong>
                <span className="res12-tip">
                  {isMaglisto
                    ? `PM1(${pm1ActiveLabel})과 NanoBeads(${beadActiveLabel})는 위 2번 [A1 튜브랙]에 넣습니다. C3는 A4=P2, A5=PC, A7=PB, A8=WE, A9=DW/EA입니다.`
                    : '※ DaBead Buffer P1은 C3 1번 칸(A1)에 채웁니다.'}
                </span>
              </div>
              <div className="res12-wells-row">
                {c3Wells.map((w) => {
                  const pct = w.ml != null ? Math.min(100, Math.round((w.ml / 22) * 100)) : 0;
                  return (
                    <div key={w.wellIndex} className={`res12-col ${w.ml == null ? 'unused' : 'active'}`}>
                      <div className="res12-col-id">A{w.wellIndex}</div>
                      <div className="res12-trough">
                        {w.ml != null ? (
                          <div
                            className="res12-fill"
                            style={{ height: `${Math.max(18, pct)}%`, backgroundColor: w.color }}
                          />
                        ) : (
                          <div className="res12-empty-mark">−</div>
                        )}
                      </div>
                      <div className="res12-col-name">{w.label}</div>
                      <div className="res12-col-ml">{w.ml != null ? `${w.ml.toFixed(1)} mL` : '비움'}</div>
                      {w.hint && w.ml != null && <div className="res12-col-hint">{w.hint}</div>}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="b3-etoh-box">
              <div className="b3-etoh-badge">A3 슬롯 · 6구 50 mL 튜브랙</div>
              <div className="b3-etoh-title">80% Ethanol (50 mL 코니칼)</div>
              <div className="b3-etoh-vol">
                {etohTubeCount === 1 ? 'A1: 45~50 mL (1개)' : 'A1·A2: 각 45~50 mL (2개)'}
              </div>
              <div className="b3-etoh-bar-track">
                <div
                  className="b3-etoh-bar-fill"
                  style={{ width: `${Math.min(100, Math.round((etohUsedMl / (etohTubeCount * 48.5)) * 100))}%` }}
                />
              </div>
              <div className="b3-etoh-note">
                실사용 <strong>{etohUsedMl.toFixed(1)} mL</strong> · <strong>A3 50 mL 튜브랙 {etohTubeCount === 1 ? 'A1' : 'A1, A2'}</strong>에 뚜껑을 열고 꽂아주세요. (B3는 C3 부분노즐 충돌 방지를 위해 비웁니다!)
              </div>
            </div>
          </div>
        </>
      )}

      {/* SECTION 4: Easy-to-read Step-by-Step Protocol Text */}
      {!compact && (
        <>
          <div className="deck-section-title" style={{ marginTop: 20 }}>
            4. 프로토콜 진행 순서 (자동 실행 흐름)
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
