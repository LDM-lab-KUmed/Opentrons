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

function calcMl(ulPerSample: number, sampleCount: number, wellsCount = 1): string {
  // 8ch ALL + PARTIAL_COLUMN uses exact sampleCount wells (no empty-well reagents) + 25% dead-volume margin
  const totalUl = (ulPerSample * Math.max(1, sampleCount)) / wellsCount;
  const withMarginMl = Math.max(1.2, (totalUl * 1.25) / 1000);
  return `${withMarginMl.toFixed(1)} mL`;
}

export function describePipettePlan(sampleCount: number): string {
  const fullCols = Math.floor(sampleCount / 8);
  const rem = sampleCount % 8;
  if (fullCols === 0) return `우측 8채널 부분 노즐 (${rem}팁 1회 병렬 · 팁 낭비 0)`;
  if (rem === 0) return `우측 8채널 풀 컬럼 (${fullCols}열 · 최고 속도)`;
  return `8채널 풀 컬럼 ${fullCols}열 + 부분 노즐 ${rem}팁 병렬`;
}

/** Sample wells to load on the deep-well plate, e.g. "1열 A~H + 2열 A~B". */
export function describeSampleWells(sampleCount: number): string {
  const fullCols = Math.floor(sampleCount / 8);
  const rem = sampleCount % 8;
  const parts: string[] = [];
  if (fullCols > 0) parts.push(fullCols === 1 ? '1열 A~H' : `1~${fullCols}열 A~H`);
  if (rem > 0) parts.push(`${fullCols + 1}열 A~${'ABCDEFGH'[rem - 1]}`);
  return parts.join(' + ');
}

const MAGLISTO_RESERVOIR: ReservoirWellInfo[] = [
  { well: 'A1', reagent: 'PM1 (+RNase A)', ulPerSample: 200, color: '#38bdf8', note: '4°C 보관 · 사용 전 잘 흔들기' },
  { well: 'A2', reagent: 'P2 (Lysis)', ulPerSample: 200, color: '#818cf8', note: '침전 시 56°C 가온 용해' },
  { well: 'A3', reagent: 'PC (중화)', ulPerSample: 200, color: '#a78bfa' },
  { well: 'A4–A5', reagent: 'PB (결합)', ulPerSample: 600, wellsCount: 2, color: '#f59e0b', note: '카오트로픽 염 · 장갑 착용' },
  { well: 'A6', reagent: 'NanoBeads', ulPerSample: 50, color: '#78716c', note: '넣기 직전 볼텍스 현탁' },
  { well: 'A7–A9', reagent: '80% EtOH', ulPerSample: 2000, wellsCount: 3, color: '#10b981', note: '실행 직전 새로 분주' },
  { well: 'A10–A11', reagent: 'WE 세척액', ulPerSample: 700, wellsCount: 2, color: '#06b6d4' },
  { well: 'A12', reagent: 'DW / EA (용출)', ulPerSample: 35, color: '#ec4899', note: '오전 30 µL / 오후 15 µL' },
];

const DABEAD_RESERVOIR: ReservoirWellInfo[] = [
  { well: 'A1', reagent: 'Buffer P1 (+RNase A)', ulPerSample: 200, color: '#38bdf8', note: '4°C 보관' },
  { well: 'A2', reagent: 'Buffer P2 (Lysis)', ulPerSample: 200, color: '#818cf8', note: '침전 시 56°C 가온' },
  { well: 'A3', reagent: 'Buffer N3/P3', ulPerSample: 300, color: '#a78bfa' },
  { well: 'A4–A5', reagent: 'Binding Buffer', ulPerSample: 400, wellsCount: 2, color: '#f59e0b' },
  { well: 'A6', reagent: 'DaBead 비드', ulPerSample: 30, color: '#78716c', note: '사용 직전 충분히 현탁' },
  { well: 'A7–A9', reagent: '80% EtOH', ulPerSample: 1600, wellsCount: 3, color: '#10b981', note: '실행 직전 분주' },
  { well: 'A10', reagent: 'Elution / DW', ulPerSample: 35, color: '#ec4899' },
];

const MAGLISTO_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'PM1 현탁 (200 µL)', detail: 'C3:A1의 PM1(+RNase A + debris 비드)을 C2 샘플 웰에 8채널(풀 컬럼 8팁 / 부분 노즐 2·4·6팁)로 한 번에 분주하고 6회 믹싱해 펠릿을 현탁합니다.', timeHint: '약 1~2분' },
  { step: 2, title: 'P2 용균 (200 µL · 저속 진탕)', detail: 'P2를 액체 위에서 분주(팁 1세트로 전 샘플)한 뒤 그리퍼로 A1 Heater-Shaker에 올려 1000 rpm으로 30초 부드럽게 흔듭니다 (gDNA 전단 방지).', timeHint: '약 1분' },
  { step: 3, title: 'PC 중화 (200 µL · 저속 진탕)', detail: 'PC를 분주하고 A1에서 1000 rpm × 30초 중화 혼합 후 바로 C1 Magnetic Block으로 이동합니다.', timeHint: '약 1분' },
  { step: 4, title: '2중 자석 정제 (Debris 제거)', detail: 'C1에서 2.5분 포집 후 상층액 550 µL를 5~8열로 옮기고, 1.5분 추가 포집 후 500 µL를 9~12열(클린 웰)로 옮깁니다.', timeHint: '약 5분' },
  { step: 5, title: 'PB (600 µL) + NanoBeads (50 µL) 결합', detail: '클린 웰에 PB와 충분히 섞은 NanoBeads를 넣고 10회 피펫 믹싱 후 C1 자석 블록에서 2.5분 포집, 상층액 1100 µL 폐기합니다.', timeHint: '약 5분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (500 µL × 2 + 에어갭)', detail: '휘발·적하 방지를 위해 500 µL씩 2회 에어갭 분주 후 동일 팁으로 8회 믹싱, C1 1.5분 포집 및 폐기합니다. (이 동안 A1을 60°C 백그라운드 예열)', timeHint: '약 6분' },
  { step: 7, title: 'WE 세척 (700 µL) + 잔량 제거 + 건조', detail: '자석 위에서 WE를 벽면 저속 분주(무믹싱) → 1.5분 대기 → 720 µL 폐기 → 30초 대기 후 초저속(25 µL/s) 25 µL 잔량 제거 → 3분 자연 건조합니다.', timeHint: '약 5.5분' },
  { step: 8, title: '60°C 가열 용출 & 최종 회수 (C4 → C2 플레이트)', detail: 'DW(오전 30 µL / 오후 15 µL) 분주·믹싱 → A1에서 60°C 1분 진탕 → C1 1.5분 분리 → 그리퍼가 C4 용출 플레이트를 C2로 옮기고 초저속(25 µL/s)으로 회수합니다.', timeHint: '약 4분' },
];

const DABEAD_STEPS: ProtocolStepInfo[] = [
  { step: 1, title: 'Buffer P1 현탁 (200 µL)', detail: 'C2 샘플 웰 펠릿에 P1(+RNase A) 200 µL를 넣고 6회 피펫 믹싱해 완전히 현탁합니다.', timeHint: '약 1~2분' },
  { step: 2, title: 'Buffer P2 용균 (200 µL · 저속 진탕)', detail: 'P2 분주 후 A1 Heater-Shaker에서 1000 rpm × 30초 부드럽게 혼합합니다.', timeHint: '약 1분' },
  { step: 3, title: 'Buffer N3 중화 (300 µL · 저속 진탕)', detail: 'N3 분주 후 1000 rpm × 30초 혼합하고 C1으로 이동해 3분간 침전/정제합니다.', timeHint: '약 4분' },
  { step: 4, title: '상층액 이송 (600 µL)', detail: '정제된 상층액 600 µL를 C2 5~8열(클린 웰)로 옮깁니다.', timeHint: '약 1분' },
  { step: 5, title: 'Binding Buffer (400 µL) + DaBead (30 µL)', detail: '클린 웰에 Binding Buffer와 현탁된 DaBead를 넣고 10회 믹싱 → C1 2.5분 포집 → 상층액 폐기 (동시에 A1 56°C 백그라운드 예열).', timeHint: '약 4.5분' },
  { step: 6, title: '80% EtOH 1·2차 세척 (400 µL × 2 + 에어갭)', detail: '에어갭 분할 분주·믹싱·포집·폐기 2회 수행 후 30초 대기 → 초저속 25 µL 잔량 제거 → 3분 자연 건조합니다.', timeHint: '약 8분' },
  { step: 7, title: '56°C 가열 용출 & 최종 회수 (C4 → C2 플레이트)', detail: 'Elution/DW 분주·믹싱 → A1에서 56°C 2분 진탕 → C1 1.5분 분리 → 그리퍼가 C4 용출 플레이트를 C2로 옮기고 초저속(25 µL/s)으로 회수합니다.', timeHint: '약 5분' },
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
  const slots: DeckSlotInfo[] = [
    // Row A
    { slot: 'A1', title: 'Heater-Shaker GEN1', sub: '96 Deep-Well 어댑터 장착', kind: 'module', badge: '모듈' },
    { slot: 'A2', title: '비워두기', sub: '부분 노즐 충돌 방지 (B2 위쪽)', kind: 'empty', badge: '비움' },
    { slot: 'A3', title: '1000 µL 팁랙 #1', sub: '풀 컬럼용 · 뚜껑 제거', kind: 'tip1000', badge: '활성' },
    { slot: 'A4', title: 'Staging 예비 1000 µL #1', sub: '그리퍼 자동 교체용 · 뚜껑 제거', kind: 'staging', badge: 'Staging' },
    // Row B
    { slot: 'B1', title: '비워두기', sub: '부분 노즐 충돌 방지 (C1 위쪽)', kind: 'empty', badge: '비움' },
    { slot: 'B2', title: '액체 폐액통 (195 mL)', sub: '비워서 올리기 (Waste)', kind: 'waste', badge: '폐액' },
    { slot: 'B3', title: '비워두기', sub: '부분 노즐 충돌 방지 (C3 위쪽)', kind: 'empty', badge: '비움' },
    { slot: 'B4', title: 'Staging 예비 1000 µL #2', sub: '그리퍼 자동 교체용 · 뚜껑 제거', kind: 'staging', badge: 'Staging' },
    // Row C
    { slot: 'C1', title: 'Magnetic Block GEN1', sub: '비워두기 (자동 이동됨)', kind: 'module', badge: '자석' },
    { slot: 'C2', title: '96 Deep-Well 샘플', sub: `${sampleWells} (${sampleCount}개)`, kind: 'plate', badge: '샘플' },
    { slot: 'C3', title: '12-Well 시약 리저버', sub: isDabead ? 'DaBead 시약 (A1~A10)' : 'MagListo 시약 (A1~A12)', kind: 'reagent', badge: '시약' },
    { slot: 'C4', title: '96웰 용출 플레이트 (새것)', sub: `마지막에 C2로 자동 이동 → ${sampleWells}에 DNA`, kind: 'plate', badge: '결과물' },
    // Row D
    { slot: 'D1', title: 'Temp Module GEN2', sub: '24구 알루미늄 블록 유지', kind: 'module', badge: '모듈' },
    { slot: 'D2', title: '1000 µL 팁랙 #2', sub: sampleCount % 8 ? `부분 노즐 ${sampleCount % 8}팁 전용 · 뚜껑 제거` : '풀 컬럼 추가분 · 뚜껑 제거', kind: 'tip1000', badge: '활성' },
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

  const estElution = elutionVolumeUl > 0 ? elutionVolumeUl : 30;
  const estRecovery = Math.max(10, estElution - (estElution >= 30 ? 8 : 3));

  return (
    <div className="deck-guide-root">
      <div className="deck-guide-summary">
        <div>
          <strong>{kitTitle}</strong> · 기준: <strong>{sampleCount}개 샘플</strong> · 용출{' '}
          <strong>{estElution} µL</strong> → 회수 약 <strong>{estRecovery} µL</strong>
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
            2. C3 12-Well 시약 리저버 분주 가이드 ({sampleCount}샘플 기준 · 여유량 25% 포함)
          </div>
          <div className="reservoir-grid">
            {reservoir.map((r) => (
              <div key={r.well} className="res-well-card" style={{ borderTopColor: r.color }}>
                <div className="res-well-head">
                  <span className="res-well-pos">{r.well}</span>
                  <span className="res-well-vol">
                    {calcMl(r.ulPerSample, sampleCount, r.wellsCount ?? 1)}
                    {(r.wellsCount ?? 1) > 1 ? ' / 칸' : ''}
                  </span>
                </div>
                <div className="res-well-name">{r.reagent}</div>
                {r.note && <div className="res-well-note">{r.note}</div>}
              </div>
            ))}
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
