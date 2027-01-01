import React, { useEffect, useMemo, useState } from 'react';
import type { AssayType, Protocol } from '../types';

export interface StepDef {
  step: number;
  short: string;
  title: string;
  desc: string;
  reagents: string;
  tips: string;
}

const MAGLISTO_STEPS: StepDef[] = [
  {
    step: 1,
    short: 'Step 1 · PM1 현탁',
    title: 'PM1 펠릿 현탁 및 C2 96 딥웰 이송',
    desc: 'A1 튜브랙의 PM1을 강하게 믹싱한 뒤 펠릿 튜브에 분주·현탁해 C2 딥웰로 옮깁니다.',
    reagents: 'A1 펠릿 + PM1(D6)',
    tips: 'D2 1000 µL (1채널)',
  },
  {
    step: 2,
    short: 'Step 2 · P2 용균',
    title: 'P2 용균 (D1 Heater-Shaker 1000 rpm)',
    desc: 'C2 → D1 이동 후 C3:A4의 P2를 분주하고 1000 rpm × 25초 진탕합니다.',
    reagents: 'C3:A4 P2',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 3,
    short: 'Step 3 · PC 중화',
    title: 'PC 중화 및 C1 마그넷 이동',
    desc: 'D1에서 C3:A5의 PC를 분주·진탕 후 C1 자석 블록으로 이동합니다.',
    reagents: 'C3:A5 PC',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 4,
    short: 'Step 4 · 자석 정제',
    title: '1·2차 자석 정제 (세포 찌꺼기 제거)',
    desc: 'C1에서 1차(550 µL) → 2차(500 µL) 맑은 상층액을 C2 클린 웰로 옮깁니다.',
    reagents: 'C2 딥웰 시료',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 5,
    short: 'Step 5 · PB+Bead 결합',
    title: 'PB + NanoBeads 분주 · 1000 rpm 결합 · 폐기',
    desc: 'D1에서 C3:A7 PB(600 µL)와 A1 NanoBeads(250/400 믹싱 · 100 µL 상한 분할 분주) 후 자석 포집 및 상등액 폐기합니다.',
    reagents: 'C3:A7 PB + A1 Bead',
    tips: 'A2 200 µL + D2 1000 µL',
  },
  {
    step: 6,
    short: 'Step 6 · 80% EtOH ×2',
    title: '80% 에탄올 1·2차 세척 (A3 50 mL · 30 µL 에어갭)',
    desc: 'A3 50 mL 튜브에서 80% EtOH(970+30 µL) 분주 → D1 진탕 → C1 포집 → B2 폐기(+30 µL 방울방지)를 2회 수행합니다.',
    reagents: 'A3 50 mL 80% EtOH',
    tips: 'D2 1000 µL (1ch+멀티)',
  },
  {
    step: 7,
    short: 'Step 7 · WE·건조',
    title: 'WE 세척 · 초저속 잔량 제거 · 건조',
    desc: 'C1에서 C3:A8 WE(700 µL) 세척 → 15초 배수 → 80 µL 초저속 제거 → 건조를 수행합니다.',
    reagents: 'C3:A8 WE',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 8,
    short: 'Step 8 · 55°C 용출',
    title: '55°C 가열 용출 · 2중 자석 정제 · A1 회수',
    desc: 'D1 55°C에서 C3:A9 DW/EA 분주·진탕 → C1 2중 자석 정제 → A1 새 회수 튜브로 이송합니다.',
    reagents: 'C3:A9 DW/EA + A1 회수튜브',
    tips: 'A2 200 µL (1채널)',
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
  },
  {
    step: 2,
    short: 'Step 2 · P2 용균',
    title: 'Buffer P2 용균 (D1 1000 rpm)',
    desc: 'C2 → D1 이동 후 Buffer P2를 분주하고 1000 rpm 진탕합니다.',
    reagents: 'C3 P2',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 3,
    short: 'Step 3 · N3 중화',
    title: 'Buffer N3 중화 및 C1 마그넷 정제',
    desc: 'D1에서 Buffer N3 분주·진탕 후 C1 마그넷에서 90초 정제합니다.',
    reagents: 'C3 N3',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 4,
    short: 'Step 4 · 상층액 이송',
    title: '정제 상층액 600 µL 클린 웰 이송',
    desc: 'C1에서 맑은 상층액 600 µL를 C2 클린 웰로 옮깁니다.',
    reagents: 'C2 딥웰 시료',
    tips: 'D2 1000 µL (멀티)',
  },
  {
    step: 5,
    short: 'Step 5 · DaBead 결합',
    title: 'Binding Buffer + DaBead 결합 및 포집',
    desc: 'D1에서 Binding Buffer + DaBead(200 µL 정밀 팁, 최대 90 µL 분할) 분주 후 C1 포집·폐기합니다.',
    reagents: 'C3 Binding + DaBead',
    tips: 'A2 200 µL + D2 1000 µL',
  },
  {
    step: 6,
    short: 'Step 6 · 80% EtOH ×2',
    title: '80% 에탄올 1·2차 세척 · 잔량 제거 · 건조',
    desc: 'A3 50 mL 80% EtOH 2회 세척(+30 µL 방울방지) 후 잔량 제거 및 건조를 수행합니다.',
    reagents: 'A3 50 mL 80% EtOH',
    tips: 'D2 1000 µL (1ch+멀티)',
  },
  {
    step: 7,
    short: 'Step 7 · 56°C 용출',
    title: '56°C 가열 용출 · 2중 자석 정제 · A1 회수',
    desc: 'D1 56°C 가열 용출 후 C1 2중 자석 정제를 거쳐 A1 회수 튜브로 이송합니다.',
    reagents: 'C3 Elution + A1 회수튜브',
    tips: 'A2 200 µL (1채널)',
  },
];

const ASSAY_OPTIONS: Array<{ value: AssayType; label: string }> = [
  { value: 'miniprep', label: '플라스미드 미니프렙 (Miniprep)' },
  { value: 'pcr_purification', label: 'PCR 정제 (PCR Cleanup)' },
  { value: 'gel_purification', label: '겔 정제 (Gel Extraction)' },
  { value: 'midiprep', label: '미디프렙 (Midiprep)' },
];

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

  const handleCardClick = (stepNum: number) => {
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

      {isMaglisto && (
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
      )}

      {!isMaglisto && (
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
                  }}
                >
                  {steps.map((s) => (
                    <option key={s.step} value={s.step}>Step {s.step}</option>
                  ))}
                </select>
                <span>~ 종료:</span>
                <select
                  value={effEnd}
                  onChange={(e) => setEndStep(Math.max(effStart, Number(e.target.value)))}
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

          {/* 4. 실행 요약 & 안전 확인 */}
          <div className="step-test-summary">
            <div style={{ fontWeight: 700, marginBottom: 6, color: '#0f172a' }}>
              실행 요약:{' '}
              <span style={{ color: '#4338ca' }}>
                {effStart === effEnd ? `Step ${effStart} 단독 테스트` : `Step ${effStart} ~ Step ${effEnd} 구간 테스트`}
              </span>{' '}
              ({selectedProtocol?.name} · {sampleCount}샘플)
            </div>
            <div style={{ fontSize: 12.5, color: '#334155', lineHeight: 1.55 }}>
              • 준비 시약: <strong>{selectedSteps.map((s) => s.reagents).join(' / ')}</strong>
              <br />
              • 사용 팁: <strong>{Array.from(new Set(selectedSteps.map((s) => s.tips))).join(' · ')}</strong>
              <br />
              • 96 딥웰 플레이트는 항상 <strong>C2 슬롯</strong>에 올려두세요. 장비가 선택한 단계 위치(D1/C1)로 자동 이동해 실행하고, 끝나면 팁을 버린 뒤 C2로 안전 복귀합니다.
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
            C2 딥웰 플레이트, 선택한 단계({effStart === effEnd ? `Step ${effStart}` : `Step ${effStart}~${effEnd}`})의 시약·팁랙(뚜껑 개방) 및 그리퍼 경로를 확인했습니다.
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
