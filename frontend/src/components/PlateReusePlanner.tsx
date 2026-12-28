import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { PlateRunLogItem, PlateStatusResponse } from '../types';

interface Props {
  kit: 'maglisto' | 'dabead';
  sampleCount: number;
  elutionVolumeUl: number;
  plateStatus: PlateStatusResponse;
  adminPin: string;
  onUpdated: () => void;
}

const ROW_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

function maskToUsedBits(mask?: string): boolean[] {
  const out = new Array<boolean>(96).fill(false);
  if (!mask) return out;
  for (let i = 0; i < Math.min(96, mask.length); i++) {
    out[i] = mask[i] === '1';
  }
  return out;
}

function usedBitsToMask(bits: boolean[]): string {
  return bits.map((b) => (b ? '1' : '0')).join('');
}

function summarizeRunMask(mask: string | null): string {
  if (!mask || mask.length < 96) return '로그 추정(자동 계산)';
  const cols = new Set<number>();
  const rows = new Set<number>();
  let count = 0;
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 8; r++) {
      if (mask[c * 8 + r] === '1') {
        cols.add(c + 1);
        rows.add(r);
        count++;
      }
    }
  }
  if (count === 0) return '0웰';
  const sortedCols = Array.from(cols).sort((a, b) => a - b);
  const sortedRows = Array.from(rows).sort((a, b) => a - b);
  const colContig = sortedCols.every((v, i) => i === 0 || v === sortedCols[i - 1] + 1);
  const colTxt =
    colContig && sortedCols.length > 1
      ? `${sortedCols[0]}~${sortedCols[sortedCols.length - 1]}열`
      : sortedCols.map((c) => `${c}열`).join('·');
  const rowTxt =
    sortedRows.length === 8
      ? 'A~H'
      : sortedRows.length === 1
        ? ROW_LABELS[sortedRows[0]]
        : `${ROW_LABELS[sortedRows[0]]}~${ROW_LABELS[sortedRows[sortedRows.length - 1]]}`;
  return `${colTxt} (${rowTxt} · ${count}웰)`;
}

function formatKstShort(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const PlateReusePlanner: React.FC<Props> = ({
  kit,
  sampleCount,
  elutionVolumeUl,
  plateStatus,
  adminPin,
  onUpdated,
}) => {
  const [usedBits, setUsedBits] = useState<boolean[]>(() => maskToUsedBits(plateStatus.used_mask));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [selectedRunIds, setSelectedRunIds] = useState<number[]>([]);

  const dragRef = useRef<{ value: boolean } | null>(null);
  const latestBitsRef = useRef(usedBits);
  latestBitsRef.current = usedBits;

  useEffect(() => {
    setUsedBits(maskToUsedBits(plateStatus.used_mask));
  }, [plateStatus.used_mask]);

  const showToast = useCallback((msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => setSavedNotice((prev) => (prev === msg ? null : prev)), 2400);
  }, []);

  const persistPlate = useCallback(
    async (
      payload: {
        used_mask?: string;
        preferred_start_col?: number;
        preferred_start_row?: number;
      },
      msg = 'C2 플레이트 상태가 저장되었습니다 ✓',
    ) => {
      if (!adminPin) return;
      setSaving(true);
      try {
        await api.setPlateInventory(payload, adminPin);
        showToast(msg);
        onUpdated();
      } catch {
        showToast('저장 실패 (담당자 PIN을 확인하세요)');
      } finally {
        setSaving(false);
      }
    },
    [adminPin, onUpdated, showToast],
  );

  const finishDrag = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (adminPin) {
      persistPlate(
        { used_mask: usedBitsToMask(latestBitsRef.current) },
        'C2 사용 웰 위치가 저장되었습니다 ✓',
      );
    }
  }, [adminPin, persistPlate]);

  useEffect(() => {
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [finishDrag]);

  const toggleWell = (idx: number, startDrag = false) => {
    if (!adminPin) return;
    const nextVal = !usedBits[idx];
    if (startDrag) dragRef.current = { value: nextVal };
    setUsedBits((prev) => {
      const next = [...prev];
      next[idx] = nextVal;
      latestBitsRef.current = next;
      return next;
    });
  };

  const paintWell = (idx: number, e: React.PointerEvent) => {
    if (!dragRef.current) return;
    if (e.pointerType === 'mouse' && e.buttons !== 1) {
      finishDrag();
      return;
    }
    const val = dragRef.current.value;
    setUsedBits((prev) => {
      if (prev[idx] === val) return prev;
      const next = [...prev];
      next[idx] = val;
      latestBitsRef.current = next;
      return next;
    });
  };

  const toggleColumn = (col: number) => {
    if (!adminPin || saving) return;
    const allUsed = Array.from({ length: 8 }, (_, r) => usedBits[col * 8 + r]).every(Boolean);
    const next = [...usedBits];
    for (let r = 0; r < 8; r++) next[col * 8 + r] = !allUsed;
    setUsedBits(next);
    persistPlate(
      { used_mask: usedBitsToMask(next) },
      `C2 ${col + 1}열 ${!allUsed ? '사용됨(오염)' : '깨끗함'}으로 저장 ✓`,
    );
  };

  const handleResetPlate = async () => {
    if (!adminPin || saving) return;
    setSaving(true);
    try {
      await api.resetPlateInventory(adminPin);
      setUsedBits(new Array<boolean>(96).fill(false));
      setSelectedRunIds([]);
      showToast('새 C2 96-Well 플레이트(0/96)로 초기화됨 ✓');
      onUpdated();
    } catch {
      showToast('초기화 실패 (담당자 PIN을 확인하세요)');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncFromLogs = async (runIds?: number[]) => {
    if (!adminPin || saving) return;
    setSaving(true);
    try {
      const res = await api.syncPlateFromLogs(
        runIds && runIds.length > 0 ? { run_ids: runIds } : { max_runs: 6 },
        adminPin,
      );
      setUsedBits(maskToUsedBits(res.used_mask));
      showToast(`지난 로그 ${res.applied_runs}건 반영 완료 (${res.used_wells}/96웰 사용) ✓`);
      onUpdated();
    } catch {
      showToast('로그 동기화 실패 (담당자 PIN을 확인하세요)');
    } finally {
      setSaving(false);
    }
  };

  const usedCount = useMemo(() => usedBits.filter(Boolean).length, [usedBits]);
  const remainingCount = 96 - usedCount;
  const plan = plateStatus.plan;
  const isManualOverride =
    plateStatus.preferred_start_col > 0 || plateStatus.preferred_start_row > 0;

  const toggleRunSelection = (id: number) => {
    setSelectedRunIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div className="plate-reuse-box">
      <div
        className={`banner ${plan.needs_new_plate ? 'warn' : 'ok'}`}
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          marginBottom: 10,
        }}
      >
        <div style={{ fontSize: 12.8 }}>
          <strong>
            {plan.needs_new_plate
              ? '🔄 새 C2 96 Deep-Well 플레이트 교체 필요:'
              : '♻️ C2 96 Deep-Well 플레이트 재활용 모드:'}
          </strong>{' '}
          {plan.summary_ko}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="pill" style={{ fontSize: 11 }}>
            누적 재사용 {plateStatus.reuse_count}회 · 사용 {usedCount}/96 · 잔여 {remainingCount}웰
          </span>
          {savedNotice && <span className="applied-pill">{savedNotice}</span>}
        </div>
      </div>

      {/* Proposal chips: Auto vs User-selectable clean zones */}
      {!plan.needs_new_plate && plateStatus.alternatives.length > 0 && (
        <div className="plate-alt-row">
          <span className="plate-alt-label">
            배치 구역 선택 ({kit === 'dabead' ? 'DaBead' : 'MagListo'} {sampleCount}샘플 · 용출 {elutionVolumeUl} µL):
          </span>
          <button
            type="button"
            className={`plate-alt-chip ${!isManualOverride ? 'active' : ''}`}
            disabled={!adminPin || saving}
            onClick={() =>
              persistPlate(
                { preferred_start_col: 0, preferred_start_row: 0 },
                'C2 자동 최적 재활용 추천으로 전환됨 ✓',
              )
            }
          >
            ✨ 자동 추천
          </button>
          {plateStatus.alternatives.map((alt) => {
            const isActive =
              isManualOverride &&
              plateStatus.preferred_start_col === alt.start_col &&
              plateStatus.preferred_start_row === alt.start_row;
            return (
              <button
                key={`${alt.start_col}-${alt.start_row}`}
                type="button"
                className={`plate-alt-chip ${isActive ? 'active' : ''}`}
                disabled={!adminPin || saving}
                onClick={() =>
                  persistPlate(
                    { preferred_start_col: alt.start_col, preferred_start_row: alt.start_row },
                    `C2 사용 구역 [${alt.label_ko}] 선택됨 ✓`,
                  )
                }
              >
                {alt.label_ko}
              </button>
            );
          })}
        </div>
      )}

      <div className="plate-reuse-grid-layout">
        {/* Left: Interactive 8x12 96-well C2 Deep-Well Plate Map */}
        <div className="tip-map-card">
          <div className="tip-map-header">
            <div>
              <strong>C2 96 Deep-Well 플레이트 사용 현황</strong>{' '}
              <span className="pill" style={{ marginLeft: 4, fontSize: 10.5 }}>
                {plan.stages}단계 ({plan.stage_names.join('→')})
              </span>
            </div>
            <span>
              이번 예정 <strong>{plan.planned_well_count}웰</strong> · 남는 웰{' '}
              <strong>{remainingCount}개</strong>
            </span>
          </div>

          <div className="tip-toolbar">
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving || plateStatus.recent_runs.length === 0}
              onClick={() => handleSyncFromLogs()}
              title="최근 완료된 Miniprep 실행 로그를 불러와 C2 사용 구역을 자동 복원합니다"
            >
              📜 지난 로그 불러와 반영 ({plateStatus.recent_runs.length}건)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={handleResetPlate}
              title="C2에 새 96 Deep-Well 플레이트를 올렸을 때 클릭"
            >
              🆕 새 플레이트 교체 (0/96 초기화)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              onClick={() => setShowLogs((v) => !v)}
            >
              {showLogs ? '지난 로그 닫기 ▲' : `지난 로그 상세 (${plateStatus.recent_runs.length}) ▼`}
            </button>
          </div>

          <div className="tip-96-editor">
            <div className="tip-96-corner" />
            {Array.from({ length: 12 }, (_, c) => (
              <button
                key={c}
                type="button"
                className="tip-96-col-hdr"
                disabled={!adminPin || saving}
                onClick={() => toggleColumn(c)}
                title={adminPin ? `클릭하여 ${c + 1}열 전체 사용됨/깨끗함 토글` : 'PIN 입력 후 수정 가능'}
              >
                {c + 1}
              </button>
            ))}

            {ROW_LABELS.map((rowChar, r) => (
              <React.Fragment key={rowChar}>
                <div className="tip-96-row-hdr">{rowChar}</div>
                {Array.from({ length: 12 }, (_, c) => {
                  const idx = c * 8 + r;
                  const isUsed = usedBits[idx];
                  const stageCode = plan.planned_mask[idx] ?? '0';
                  const isPlanned = !plan.needs_new_plate && stageCode !== '0';

                  let cls = 'plate-clean';
                  let label = '깨끗함(사용 가능)';
                  if (isUsed) {
                    cls = 'plate-used';
                    label = '이미 사용됨(오염)';
                  } else if (isPlanned) {
                    if (stageCode === '1') {
                      cls = 'plate-stage-1';
                      label = '이번 실행: 1단계 Crude(현탁·용균)';
                    } else if (stageCode === '2') {
                      cls = 'plate-stage-2';
                      label = '이번 실행: 2단계 Inter(1차 자석 정제)';
                    } else if (stageCode === '3') {
                      cls = 'plate-stage-3';
                      label = '이번 실행: 3단계 Clean(결합·세척·1차 용출)';
                    } else {
                      cls = 'plate-stage-4';
                      label = '이번 실행: 4단계 Polish(2차 자석 정제)';
                    }
                  }

                  return (
                    <button
                      key={idx}
                      type="button"
                      className={`plate-96-well ${cls}`}
                      disabled={!adminPin}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        toggleWell(idx, true);
                      }}
                      onPointerEnter={(e) => paintWell(idx, e)}
                      title={`${rowChar}${c + 1} | ${label} (클릭/드래그로 사용 여부 변경)`}
                    />
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          <div className="tip-map-legend">
            <span><i className="dot plate-used" />이전 사용됨(오염)</span>
            <span><i className="dot plate-stage-1" />1차 Crude</span>
            {kit === 'maglisto' && <span><i className="dot plate-stage-2" />2차 Inter</span>}
            <span><i className="dot plate-stage-3" />Clean(결합·세척)</span>
            {plan.stages >= (kit === 'dabead' ? 3 : 4) && (
              <span><i className="dot plate-stage-4" />2차 Polish</span>
            )}
            <span><i className="dot plate-clean" />깨끗함</span>
            <span style={{ marginLeft: 'auto', color: '#64748b' }}>
              {adminPin ? '칸 클릭·드래그 / 열 번호 클릭으로 오염 구역 표시' : '상단 담당자 PIN 해제 후 수정 가능'}
            </span>
          </div>
        </div>
      </div>

      {/* Collapsible past run logs panel */}
      {showLogs && (
        <div className="plate-logs-panel">
          <div className="plate-logs-header">
            <strong>📜 지난 Miniprep 실행 로그 (C2 플레이트 사용 이력)</strong>
            {selectedRunIds.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                disabled={!adminPin || saving}
                onClick={() => handleSyncFromLogs(selectedRunIds)}
              >
                선택한 {selectedRunIds.length}건만 C2에 반영하기
              </button>
            )}
          </div>
          {plateStatus.recent_runs.length === 0 ? (
            <div style={{ fontSize: 12, color: '#64748b', padding: '8px 0' }}>
              아직 완료된 Miniprep 실행 로그가 없습니다. 첫 실행이 완료되면 사용한 C2 웰이 자동으로 기록됩니다.
            </div>
          ) : (
            <div className="plate-logs-list">
              {plateStatus.recent_runs.map((r: PlateRunLogItem) => {
                const checked = selectedRunIds.includes(r.id);
                return (
                  <label key={r.id} className={`plate-log-item ${checked ? 'checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!adminPin}
                      onChange={() => toggleRunSelection(r.id)}
                    />
                    <span className="plate-log-id">#{r.id}</span>
                    <span className="plate-log-time">{formatKstShort(r.started_at)}</span>
                    <span className="plate-log-proto">
                      {r.protocol_name} ({r.sample_count}개 · {r.elution_volume_ul}µL)
                    </span>
                    <span className="plate-log-wells">{summarizeRunMask(r.c2_used_wells_mask)}</span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
