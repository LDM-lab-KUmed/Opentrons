import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { PlateMap96 } from './components/PlateMap96';
import type {
  Batch,
  BatchDetail,
  GapPolicy,
  HealthResponse,
  MetaResponse,
  Protocol,
  RobotLog,
} from './types';

type TabKey = 'apply' | 'control' | 'history';

const QUICK_COUNTS = [1, 2, 4, 8, 12, 16];
const RUN_PRESETS = [8, 16, 24, 32];

const CHECKLIST_ITEMS = [
  { key: 'plate_loaded', label: 'C2 딥웰 플레이트에 샘플을 옮겨 담고 A1 방향을 확인했어요' },
  { key: 'tips_ok', label: '팁랙 뚜껑을 모두 벗기고 팁 잔량을 확인했어요 (A1 200 µL, A2/A3/C3 1000 µL)' },
  { key: 'modules_ok', label: 'B1 Heater-Shaker, C1 자석 블록, D1 온도 모듈이 제자리에 있어요' },
  { key: 'trash_ok', label: 'D3 쓰레기통·B3 폐액통을 비우고, D2 새 96웰 용출 플레이트를 올렸어요' },
  { key: 'gripper_clear', label: '그리퍼 이동 경로에 장애물이 없고 장비 문을 닫았어요' },
];

const GAP_LABELS: Record<GapPolicy, string> = {
  new_column: '신청자마다 새 열에서 시작 (8채널 추천)',
  one_well: '신청자 사이 1칸 띄우기',
  one_column: '신청자 사이 1줄(8칸) 통째로 비우기',
  none: '빈칸 없이 붙여서 배치',
};

function batchStatusKo(status: string): string {
  switch (status) {
    case 'open':
      return '접수 중';
    case 'locked':
      return '자리 확정됨';
    case 'running':
      return '로봇 실행 중';
    case 'completed':
      return '완료';
    case 'failed':
      return '실패';
    case 'cancelled':
      return '취소됨';
    default:
      return status;
  }
}

function requestStatusKo(status: string): string {
  switch (status) {
    case 'queued':
      return '접수 완료';
    case 'assigned':
      return '웰 배정됨';
    case 'deferred':
      return '다음 배치 이월';
    case 'cancelled':
      return '취소됨';
    default:
      return status;
  }
}

function runStatusKo(status: string): string {
  switch (status) {
    case 'running':
      return '실행 중';
    case 'paused':
      return '일시정지';
    case 'awaiting-recovery':
      return '현장 확인 필요';
    case 'succeeded':
      return '정상 완료';
    case 'failed':
      return '에러로 중단';
    case 'stopped':
      return '수동 중단됨';
    default:
      return status;
  }
}

function modeShortTitle(mode: string): string {
  return mode === 'MORNING_OV' ? '오전 프렙 (10:30)' : '오후 프렙 (15:30)';
}

function modeDetailSubtitle(mode: string): string {
  return mode === 'MORNING_OV'
    ? 'Overnight 배양 · 용출 30 µL (회수 ~22 µL)'
    : '당일 5.5시간 배양 · 빠른 스크리닝 · 용출 ~12 µL';
}

function formatKstTime(iso: string): string {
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

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabKey>('apply');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [todayBatches, setTodayBatches] = useState<Batch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);
  const [detail, setDetail] = useState<BatchDetail | null>(null);

  const [adminPin, setAdminPin] = useState<string>(
    () => sessionStorage.getItem('opentrons_admin_pin') ?? '',
  );
  const [showPinInput, setShowPinInput] = useState<boolean>(
    () => !sessionStorage.getItem('opentrons_admin_pin'),
  );

  const [myTokens, setMyTokens] = useState<Record<number, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('opentrons_edit_tokens') ?? '{}');
    } catch {
      return {};
    }
  });

  // Tab 1 form state (remember last user name for convenience)
  const [reqName, setReqName] = useState<string>(
    () => localStorage.getItem('opentrons_last_requester') ?? '',
  );
  const [reqCount, setReqCount] = useState(4);
  const [reqPrefix, setReqPrefix] = useState('');
  const [reqNote, setReqNote] = useState('');
  const [showOptional, setShowOptional] = useState(false);

  // Tab 2 operator state
  const [operatorName, setOperatorName] = useState<string>(
    () => localStorage.getItem('opentrons_last_operator') ?? '',
  );
  const [quickAddName, setQuickAddName] = useState('');
  const [quickAddCount, setQuickAddCount] = useState(4);
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [runSampleCount, setRunSampleCount] = useState<number>(8);
  const [runElutionUl, setRunElutionUl] = useState<number>(0); // 0 = auto by batch mode
  const [mockOutcome, setMockOutcome] = useState<string>('succeed');

  // Tab 3 history/logs/protocols state
  const [allBatches, setAllBatches] = useState<Batch[]>([]);
  const [logs, setLogs] = useState<RobotLog[]>([]);
  const [protocols, setProtocols] = useState<Protocol[]>([]);
  const [logErrorCode, setLogErrorCode] = useState('');
  const [logLevel, setLogLevel] = useState('');
  const [protoName, setProtoName] = useState('');
  const [protoPath, setProtoPath] = useState('');
  const [protoMode, setProtoMode] = useState<'MORNING_OV' | 'AFTERNOON_FAST'>('MORNING_OV');

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const savePin = (val: string) => {
    setAdminPin(val);
    sessionStorage.setItem('opentrons_admin_pin', val);
  };

  const refreshCore = useCallback(async () => {
    try {
      const [h, m, today] = await Promise.all([
        api.getHealth(),
        api.getMeta(),
        api.getTodayBatches(),
      ]);
      setHealth(h);
      setMeta(m);
      setTodayBatches(today);
      setSelectedBatchId((prev) => prev ?? today[0]?.id ?? null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '서버에 연결할 수 없습니다.');
    }
  }, []);

  const refreshDetail = useCallback(async (batchId: number | null) => {
    if (!batchId) return;
    try {
      const d = await api.getBatchDetail(batchId);
      setDetail(d);
      const assigned = d.wells.filter((w) => w.slot_type === 'sample').length;
      const fallbackCount = assigned > 0 ? assigned : Math.max(1, d.batch.total_samples);
      setRunSampleCount(fallbackCount);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '배치 정보를 불러오지 못했습니다.');
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      const [b, l, p] = await Promise.all([
        api.listBatches(),
        api.listLogs({ error_code: logErrorCode || undefined, level: logLevel || undefined }),
        api.listProtocols(),
      ]);
      setAllBatches(b);
      setLogs(l);
      setProtocols(p);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '이력을 불러오지 못했습니다.');
    }
  }, [logErrorCode, logLevel]);

  useEffect(() => {
    refreshCore();
  }, [refreshCore]);

  useEffect(() => {
    refreshDetail(selectedBatchId);
  }, [selectedBatchId, refreshDetail]);

  useEffect(() => {
    if (tab === 'history') {
      refreshHistory();
    }
  }, [tab, refreshHistory]);

  useEffect(() => {
    const es = new EventSource('/api/events');
    const onEvent = () => {
      refreshCore();
      if (selectedBatchId) refreshDetail(selectedBatchId);
    };
    es.addEventListener('run_started', onEvent);
    es.addEventListener('run_status', onEvent);
    es.addEventListener('robot_error', onEvent);
    es.addEventListener('batch_locked', onEvent);
    es.addEventListener('request_created', onEvent);
    return () => es.close();
  }, [refreshCore, refreshDetail, selectedBatchId]);

  const allChecked = useMemo(
    () => CHECKLIST_ITEMS.every((item) => Boolean(checklist[item.key])),
    [checklist],
  );

  const handleToggleAllChecklist = () => {
    const nextVal = !allChecked;
    const next: Record<string, boolean> = {};
    for (const item of CHECKLIST_ITEMS) {
      next[item.key] = nextVal;
    }
    setChecklist(next);
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBatchId) return;
    setErrorMsg(null);
    setNotice(null);
    try {
      localStorage.setItem('opentrons_last_requester', reqName.trim());
      const res = await api.createRequest(selectedBatchId, {
        requester_name: reqName,
        sample_count: reqCount,
        sample_prefix: reqPrefix,
        note: reqNote,
      });
      const updatedTokens = { ...myTokens, [res.request.id]: res.edit_token };
      setMyTokens(updatedTokens);
      localStorage.setItem('opentrons_edit_tokens', JSON.stringify(updatedTokens));
      setReqPrefix('');
      setReqNote('');
      setNotice(
        res.request.status === 'deferred'
          ? '이미 마감된 배치라 대기열로 등록되었어요. 담당자에게 편입을 요청해 주세요.'
          : `${res.request.requester_name}님 샘플 ${res.request.sample_count}개가 접수되었습니다!`,
      );
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '신청에 실패했습니다.');
    }
  };

  const handleQuickAddOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBatchId || !quickAddName.trim()) return;
    setErrorMsg(null);
    try {
      await api.createRequest(selectedBatchId, {
        requester_name: quickAddName.trim(),
        sample_count: quickAddCount,
        sample_prefix: '',
        note: '현장 추가',
      });
      setQuickAddName('');
      setQuickAddCount(4);
      setNotice('현장 샘플을 바로 추가했습니다.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '현장 추가 실패');
    }
  };

  const handleAdjustSampleCount = async (reqId: number, currentCount: number, delta: number) => {
    const nextCount = Math.max(1, Math.min(96, currentCount + delta));
    if (nextCount === currentCount) return;
    setErrorMsg(null);
    try {
      await api.updateRequest(
        reqId,
        { sample_count: nextCount, edit_token: myTokens[reqId] },
        adminPin || undefined,
      );
      setNotice(`샘플 수를 ${nextCount}개로 조정했습니다.`);
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '샘플 수 변경 실패 (본인 신청이거나 담당자 PIN이 필요합니다)');
    }
  };

  const handleCancelRequest = async (reqId: number) => {
    setErrorMsg(null);
    try {
      await api.deleteRequest(reqId, myTokens[reqId], adminPin || undefined);
      setNotice('신청이 취소되었습니다.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '취소 실패');
    }
  };

  const handleGapPolicyChange = async (policy: GapPolicy) => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.updateGapPolicy(selectedBatchId, policy, adminPin);
      setNotice(`빈칸 규칙을 "${GAP_LABELS[policy]}"로 변경했습니다.`);
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '변경 실패 (담당자 PIN을 확인하세요)');
    }
  };

  const handleLockBatch = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.lockBatch(selectedBatchId, adminPin);
      setNotice('접수가 마감되고 96웰 자리가 자동 배치되었습니다! 이제 2단계 도면을 확인하세요.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '마감 실패 (담당자 PIN을 확인하세요)');
    }
  };

  const handleReopenBatch = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.reopenBatch(selectedBatchId, adminPin);
      setNotice('접수를 다시 열었습니다. 샘플 수를 수정한 뒤 다시 마감하세요.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '마감 해제 실패');
    }
  };

  const handleRequestStatus = async (reqId: number, status: string) => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.updateRequestStatus(selectedBatchId, reqId, status, adminPin);
      setNotice(`신청 상태를 "${requestStatusKo(status)}"로 변경했습니다.`);
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '상태 변경 실패');
    }
  };

  const handleTriggerRun = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      localStorage.setItem('opentrons_last_operator', operatorName.trim());
      const isMock = meta?.robot_url.includes('mock') || meta?.robot_url.includes('localhost');
      await api.triggerRun(
        selectedBatchId,
        {
          triggered_by: operatorName,
          checklist_snapshot: checklist,
          sample_count: runSampleCount,
          elution_volume_ul: runElutionUl,
          mock_outcome: isMock ? mockOutcome : undefined,
        },
        adminPin,
      );
      setNotice(`오픈트론 Flex 실행을 시작했습니다! (${runSampleCount}개 샘플 기준)`);
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '실행 실패');
    }
  };

  const handleRunAction = async (action: 'play' | 'pause' | 'stop') => {
    const runId = detail?.latest_run?.id;
    if (!runId) return;
    setErrorMsg(null);
    try {
      await api.issueRunAction(runId, action, adminPin);
      const label = action === 'pause' ? '일시정지' : action === 'play' ? '재개' : '비상 중단';
      setNotice(`로봇에 "${label}" 명령을 보냈습니다.`);
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '제어 명령 실패');
    }
  };

  const handleRegisterProtocol = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      await api.registerProtocol(
        { name: protoName, file_path: protoPath, batch_mode: protoMode },
        adminPin,
      );
      setProtoName('');
      setProtoPath('');
      setNotice('프로토콜이 등록되었습니다.');
      await refreshHistory();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '프로토콜 등록 실패');
    }
  };

  const isMockEnv = Boolean(
    meta?.robot_url.includes('mock') || meta?.robot_url.includes('localhost'),
  );

  // Determine current operator step in Tab 2
  const currentStep = useMemo(() => {
    if (!detail) return 1;
    if (detail.batch.status === 'open') return 1;
    if (detail.batch.status === 'locked' && !allChecked) return 2;
    return 3;
  }, [detail, allChecked]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-logo-wrap">
            <img src="/ldm-logo.jpg" alt="LDM Biotech Lab Tiger-Cat Logo" className="brand-logo" />
          </div>
          <div>
            <div className="brand-eyebrow">KOREA UNIVERSITY · LDM BIOTECH LAB</div>
            <h1>LDM 미니프렙 자동화</h1>
            <div className="topbar-sub">
              <span>Opentrons Flex · 하루 2회 자동 미니프렙 신청 및 실행</span>
            </div>
          </div>
        </div>

        <div className="status-pills">
          <span className={`status-chip ${health?.ok ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            서버 {health?.ok ? '정상' : '연결 확인 필요'}
          </span>
          <span className={`status-chip ${health?.robot.connected ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            로봇 {health?.robot.connected ? '연결됨' : '미연결'}
          </span>
          {health?.deploy_locked && (
            <span className="status-chip warn">
              <span className="status-dot" />
              로봇 가동 중
            </span>
          )}
        </div>
      </header>

      <nav className="tabs" role="tablist">
        <button
          className={`tab-btn ${tab === 'apply' ? 'active' : ''}`}
          onClick={() => setTab('apply')}
        >
          1. 샘플 신청 (랩원)
        </button>
        <button
          className={`tab-btn ${tab === 'control' ? 'active' : ''}`}
          onClick={() => setTab('control')}
        >
          2. 자리 배치 & 로봇 실행 (담당자)
        </button>
        <button
          className={`tab-btn ${tab === 'history' ? 'active' : ''}`}
          onClick={() => setTab('history')}
        >
          3. 기록 · CSV · 설정
        </button>
      </nav>

      {errorMsg && <div className="banner error">{errorMsg}</div>}
      {notice && <div className="banner info">{notice}</div>}

      {/* Today's Morning / Afternoon Batch Selector */}
      {(tab === 'apply' || tab === 'control') && (
        <div className="batch-strip">
          {todayBatches.map((b) => {
            const pct = Math.min(100, Math.round((b.total_samples / 96) * 100));
            return (
              <button
                key={b.id}
                type="button"
                className={`batch-card ${selectedBatchId === b.id ? 'selected' : ''}`}
                onClick={() => setSelectedBatchId(b.id)}
              >
                <div className="batch-card-head">
                  <span className="batch-title">{modeShortTitle(b.mode)}</span>
                  <span className={`pill ${b.status}`}>{batchStatusKo(b.status)}</span>
                </div>
                <div className="batch-meta">{modeDetailSubtitle(b.mode)}</div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="batch-foot">
                  <span>현재 {b.total_samples}개 신청됨 (최대 96)</span>
                  <span>마감 {formatKstTime(b.cutoff_at)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* ==================== TAB 1: SIMPLE LAB MEMBER APPLY ==================== */}
      {tab === 'apply' && detail && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h2>{modeShortTitle(detail.batch.mode)} 신청하기</h2>
              <span className={`pill ${detail.batch.status}`}>
                {batchStatusKo(detail.batch.status)}
              </span>
            </div>
            <form onSubmit={handleSubmitRequest}>
              <div className="form-row">
                <label>이름</label>
                <input
                  required
                  value={reqName}
                  onChange={(e) => setReqName(e.target.value)}
                  placeholder="이름을 입력하세요 (예: 홍길동)"
                />
              </div>

              <div className="form-row">
                <label>샘플 개수</label>
                <div className="quick-counts">
                  {QUICK_COUNTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`chip-btn ${reqCount === n ? 'active' : ''}`}
                      onClick={() => setReqCount(n)}
                    >
                      {n}개
                    </button>
                  ))}
                </div>
                <div className="counter-group">
                  <button
                    type="button"
                    className="counter-btn"
                    onClick={() => setReqCount((c) => Math.max(1, c - 1))}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={96}
                    required
                    value={reqCount}
                    onChange={(e) => setReqCount(Math.max(1, Math.min(96, Number(e.target.value) || 1)))}
                    style={{ width: 88, textAlign: 'center', fontWeight: 800 }}
                  />
                  <button
                    type="button"
                    className="counter-btn"
                    onClick={() => setReqCount((c) => Math.min(96, c + 1))}
                  >
                    +
                  </button>
                  <span style={{ fontSize: 13, color: '#64748b' }}>개 (1~96)</span>
                </div>
              </div>

              <button
                type="button"
                className="optional-toggle"
                onClick={() => setShowOptional((v) => !v)}
              >
                {showOptional ? '▾ 선택 입력 닫기' : '▸ 샘플 이름 · 메모 추가하기 (선택)'}
              </button>

              {showOptional && (
                <>
                  <div className="form-row">
                    <label>샘플 이름 접두어 (안 적으면 본인 이름으로 자동 표시)</label>
                    <input
                      value={reqPrefix}
                      onChange={(e) => setReqPrefix(e.target.value)}
                      placeholder="예: pUC19_mut"
                    />
                  </div>
                  <div className="form-row">
                    <label>메모</label>
                    <input
                      value={reqNote}
                      onChange={(e) => setReqNote(e.target.value)}
                      placeholder="예: 저복제 플라스미드"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: '100%', padding: '12px 16px', fontSize: 15 }}
                disabled={detail.batch.status !== 'open' && detail.batch.status !== 'locked'}
              >
                {detail.batch.status === 'locked'
                  ? `늦은 신청으로 ${reqCount}개 등록하기`
                  : `${reqCount}개 샘플 신청하기`}
              </button>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>오늘 신청 목록 (총 {detail.batch.total_samples}개)</h2>
              <span style={{ fontSize: 12, color: '#64748b' }}>
                마감 전까지 내 샘플 수를 바로 바꿀 수 있어요
              </span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>샘플 수 조정</th>
                    <th>상태</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {detail.requests.filter((r) => r.status !== 'cancelled').length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 28 }}>
                        아직 신청자가 없습니다. 왼쪽에서 첫 신청을 등록해 보세요!
                      </td>
                    </tr>
                  ) : (
                    detail.requests
                      .filter((r) => r.status !== 'cancelled')
                      .map((r) => {
                        const canEdit =
                          detail.batch.status === 'open' && Boolean(myTokens[r.id] || adminPin);
                        return (
                          <tr key={r.id}>
                            <td>
                              <strong>{r.requester_name}</strong>
                              {myTokens[r.id] && (
                                <span
                                  className="pill open"
                                  style={{ marginLeft: 6, fontSize: 10.5 }}
                                >
                                  내 신청
                                </span>
                              )}
                              {r.note && (
                                <div style={{ fontSize: 11.5, color: '#64748b' }}>{r.note}</div>
                              )}
                            </td>
                            <td>
                              {canEdit ? (
                                <div className="counter-group">
                                  <button
                                    type="button"
                                    className="counter-btn"
                                    disabled={r.sample_count <= 1}
                                    onClick={() =>
                                      handleAdjustSampleCount(r.id, r.sample_count, -1)
                                    }
                                  >
                                    −
                                  </button>
                                  <span className="counter-val">{r.sample_count}개</span>
                                  <button
                                    type="button"
                                    className="counter-btn"
                                    disabled={r.sample_count >= 96}
                                    onClick={() =>
                                      handleAdjustSampleCount(r.id, r.sample_count, +1)
                                    }
                                  >
                                    +
                                  </button>
                                </div>
                              ) : (
                                <strong>{r.sample_count}개</strong>
                              )}
                            </td>
                            <td>
                              <span className={`pill ${r.status}`}>{requestStatusKo(r.status)}</span>
                            </td>
                            <td>
                              {canEdit && (
                                <button
                                  className="btn"
                                  style={{ padding: '5px 10px', fontSize: 12 }}
                                  onClick={() => handleCancelRequest(r.id)}
                                >
                                  취소
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: GUIDED 3-STEP OPERATOR VIEW ==================== */}
      {tab === 'control' && detail && (
        <>
          {/* Compact Admin PIN Unlock Bar */}
          <div className={`pin-bar ${adminPin && !showPinInput ? 'unlocked' : ''}`}>
            {adminPin && !showPinInput ? (
              <>
                <strong style={{ color: '#166534' }}>담당자 모드 활성화됨 ✓</strong>
                <span style={{ color: '#475569' }}>
                  샘플 수 조정 · 마감 · 로봇 실행 기능을 사용할 수 있습니다.
                </span>
                <button
                  type="button"
                  className="btn"
                  style={{ marginLeft: 'auto', padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setShowPinInput(true)}
                >
                  PIN 변경
                </button>
              </>
            ) : (
              <>
                <strong>담당자 PIN 입력</strong>
                <input
                  type="password"
                  value={adminPin}
                  onChange={(e) => savePin(e.target.value)}
                  placeholder="기본값: 1234"
                  style={{ width: 140, padding: '6px 10px' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '6px 12px' }}
                  disabled={!adminPin.trim()}
                  onClick={() => setShowPinInput(false)}
                >
                  잠금 해제
                </button>
                <span style={{ color: '#64748b' }}>
                  실수로 로봇이 움직이는 것을 막기 위한 담당자 비밀번호입니다.
                </span>
              </>
            )}
          </div>

          {/* 3-Step Visual Progress Guide */}
          <div className="stepper-bar">
            <div className={`step-pill ${currentStep === 1 ? 'current' : 'done'}`}>
              <span className="step-num">{currentStep > 1 ? '✓' : '1'}</span>
              <span>샘플 수 확인 & 접수 마감</span>
            </div>
            <div
              className={`step-pill ${
                currentStep === 2 ? 'current' : currentStep > 2 ? 'done' : ''
              }`}
            >
              <span className="step-num">{currentStep > 2 ? '✓' : '2'}</span>
              <span>96웰 도면 보고 샘플 담기</span>
            </div>
            <div className={`step-pill ${currentStep === 3 ? 'current' : ''}`}>
              <span className="step-num">3</span>
              <span>준비 확인 & 오픈트론 실행</span>
            </div>
          </div>

          {/* Active Run Status Banner */}
          {detail.latest_run && (
            <div
              className={`banner ${
                detail.latest_run.status === 'failed' ||
                detail.latest_run.status === 'awaiting-recovery'
                  ? 'error'
                  : detail.latest_run.status === 'paused'
                    ? 'warn'
                    : 'info'
              }`}
            >
              <div>
                <strong>최근 실행 (#{detail.latest_run.id})</strong> · 상태:{' '}
                <span className={`pill ${detail.latest_run.status}`}>
                  {runStatusKo(detail.latest_run.status)}
                </span>{' '}
                · 담당자: {detail.latest_run.triggered_by}
                {detail.latest_run.error_summary && (
                  <div style={{ marginTop: 4 }}>상세: {detail.latest_run.error_summary}</div>
                )}
              </div>
              {['running', 'paused', 'awaiting-recovery'].includes(detail.latest_run.status) && (
                <div className="btn-row">
                  <button
                    className="btn btn-warn"
                    onClick={() =>
                      handleRunAction(detail.latest_run?.status === 'running' ? 'pause' : 'play')
                    }
                  >
                    {detail.latest_run.status === 'running' ? '일시정지' : '다시 재개'}
                  </button>
                  <button className="btn btn-danger" onClick={() => handleRunAction('stop')}>
                    비상 중단
                  </button>
                </div>
              )}
            </div>
          )}

          {/* STEP 1 CARD: Sample Count Adjustment & Lock */}
          <div className="card">
            <div className="card-header">
              <h2>STEP 1. 샘플 수 조정 & 자리 배치 확정 (총 {detail.batch.total_samples}개)</h2>
              <span className={`pill ${detail.batch.status}`}>
                {batchStatusKo(detail.batch.status)}
              </span>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>신청자</th>
                    <th>샘플 수 조정</th>
                    <th>상태</th>
                    <th>담당자 관리</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.requests.filter((r) => r.status !== 'cancelled').length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 18 }}>
                        접수된 샘플이 없습니다. 아래에서 현장 샘플을 바로 추가할 수도 있습니다.
                      </td>
                    </tr>
                  ) : (
                    detail.requests
                      .filter((r) => r.status !== 'cancelled')
                      .map((r) => (
                        <tr key={r.id}>
                          <td>
                            <strong>{r.requester_name}</strong>
                          </td>
                          <td>
                            {detail.batch.status === 'open' ? (
                              <div className="counter-group">
                                <button
                                  type="button"
                                  className="counter-btn"
                                  disabled={r.sample_count <= 1}
                                  onClick={() =>
                                    handleAdjustSampleCount(r.id, r.sample_count, -1)
                                  }
                                >
                                  −
                                </button>
                                <span className="counter-val">{r.sample_count}개</span>
                                <button
                                  type="button"
                                  className="counter-btn"
                                  disabled={r.sample_count >= 96}
                                  onClick={() =>
                                    handleAdjustSampleCount(r.id, r.sample_count, +1)
                                  }
                                >
                                  +
                                </button>
                              </div>
                            ) : (
                              <strong>{r.sample_count}개</strong>
                            )}
                          </td>
                          <td>
                            <span className={`pill ${r.status}`}>{requestStatusKo(r.status)}</span>
                          </td>
                          <td className="btn-row">
                            {detail.batch.status === 'open' && r.status === 'deferred' && (
                              <button
                                className="btn"
                                onClick={() => handleRequestStatus(r.id, 'queued')}
                              >
                                이번 배치에 포함
                              </button>
                            )}
                            {detail.batch.status === 'open' && r.status === 'queued' && (
                              <button
                                className="btn"
                                onClick={() => handleRequestStatus(r.id, 'deferred')}
                              >
                                다음 배치로 미루기
                              </button>
                            )}
                            {detail.batch.status === 'open' && (
                              <button
                                className="btn"
                                onClick={() => handleCancelRequest(r.id)}
                              >
                                삭제
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Quick Walk-up Sample Add (while open) */}
            {detail.batch.status === 'open' && (
              <form className="inline-add-bar" onSubmit={handleQuickAddOperator}>
                <strong style={{ fontSize: 12.5 }}>+ 현장 샘플 바로 추가:</strong>
                <input
                  value={quickAddName}
                  onChange={(e) => setQuickAddName(e.target.value)}
                  placeholder="이름"
                  style={{ width: 130, padding: '6px 10px' }}
                />
                <input
                  type="number"
                  min={1}
                  max={96}
                  value={quickAddCount}
                  onChange={(e) => setQuickAddCount(Math.max(1, Number(e.target.value) || 1))}
                  style={{ width: 72, padding: '6px 8px', textAlign: 'center' }}
                />
                <span style={{ fontSize: 12.5 }}>개</span>
                <button type="submit" className="btn" style={{ padding: '6px 12px' }}>
                  추가
                </button>
              </form>
            )}

            <div className="btn-row" style={{ marginTop: 16, justifyContent: 'space-between' }}>
              <div className="btn-row">
                <label style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>
                  신청자 간 빈칸:
                </label>
                <select
                  value={detail.batch.gap_policy}
                  disabled={detail.batch.status !== 'open'}
                  onChange={(e) => handleGapPolicyChange(e.target.value as GapPolicy)}
                >
                  {(Object.keys(GAP_LABELS) as GapPolicy[]).map((k) => (
                    <option key={k} value={k}>
                      {GAP_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="btn-row">
                {detail.batch.status === 'open' ? (
                  <button
                    className="btn btn-primary"
                    style={{ padding: '10px 20px', fontSize: 14 }}
                    onClick={handleLockBatch}
                  >
                    접수 마감하고 96웰 자리 배치하기 →
                  </button>
                ) : (
                  <button
                    className="btn"
                    disabled={detail.batch.status !== 'locked'}
                    onClick={handleReopenBatch}
                  >
                    ← 샘플 수 다시 수정하기 (마감 해제)
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* STEP 2 CARD: 96-Well Plate Map */}
          <div className="card">
            <div className="card-header">
              <h2>STEP 2. 96웰 도면 보고 플레이트에 샘플 옮기기</h2>
              {detail.wells.length > 0 && (
                <a
                  className="btn"
                  href={`/api/batches/${detail.batch.id}/csv`}
                  download
                  style={{ textDecoration: 'none' }}
                >
                  시퀀싱 의뢰용 CSV 저장
                </a>
              )}
            </div>
            {detail.wells.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: 13.5, padding: '18px 4px' }}>
                위에서 <strong>[접수 마감하고 96웰 자리 배치하기]</strong>를 누르면 신청자별 색상으로
                96웰 위치가 자동 배정됩니다.
              </div>
            ) : (
              <PlateMap96 wells={detail.wells} />
            )}
          </div>

          {/* STEP 3 CARD: Run Sample Count Adjustment + Checklist + Launch */}
          <div className="card">
            <div className="card-header">
              <h2>STEP 3. 실행 조건 확인 & 오픈트론 시작</h2>
              <button type="button" className="btn" onClick={handleToggleAllChecklist}>
                {allChecked ? '체크 모두 해제' : '준비 항목 전체 확인 ✓'}
              </button>
            </div>

            <div className="grid-2">
              <div>
                <div className="run-config-box">
                  <div className="run-config-title">실행 샘플 수 & 용출량 조정</div>
                  <div className="form-row">
                    <label>로봇에 전달할 실제 샘플 수 (자동 계산: {detail.batch.total_samples}개)</label>
                    <div className="quick-counts">
                      {RUN_PRESETS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`chip-btn ${runSampleCount === n ? 'active' : ''}`}
                          onClick={() => setRunSampleCount(n)}
                        >
                          {n}개
                        </button>
                      ))}
                    </div>
                    <div className="counter-group">
                      <button
                        type="button"
                        className="counter-btn"
                        onClick={() => setRunSampleCount((c) => Math.max(1, c - 1))}
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={96}
                        value={runSampleCount}
                        onChange={(e) =>
                          setRunSampleCount(Math.max(1, Math.min(96, Number(e.target.value) || 1)))
                        }
                        style={{ width: 84, textAlign: 'center', fontWeight: 800 }}
                      />
                      <button
                        type="button"
                        className="counter-btn"
                        onClick={() => setRunSampleCount((c) => Math.min(96, c + 1))}
                      >
                        +
                      </button>
                      <span style={{ fontSize: 12.5, color: '#64748b' }}>
                        (8채널 {Math.ceil(runSampleCount / 8)}열 사용)
                      </span>
                    </div>
                  </div>

                  <div className="form-row" style={{ marginBottom: 0 }}>
                    <label>용출 버퍼 양 (DW / EA)</label>
                    <select
                      value={runElutionUl}
                      onChange={(e) => setRunElutionUl(Number(e.target.value))}
                    >
                      <option value={0}>
                        자동 ({detail.batch.mode === 'MORNING_OV' ? '오전 기본 30 µL' : '오후 기본 15 µL'})
                      </option>
                      <option value={30}>30 µL (오전 표준)</option>
                      <option value={15}>15 µL (오후 저균체 농축)</option>
                      <option value={50}>50 µL (고수율)</option>
                      <option value={100}>100 µL (매뉴얼 정량)</option>
                    </select>
                  </div>
                </div>

                <div className="form-row">
                  <label>실행 담당자 이름 *</label>
                  <input
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    placeholder="담당자 성함을 입력하세요"
                  />
                </div>

                {isMockEnv && (
                  <div className="form-row">
                    <label>테스트용 가상 로봇 시나리오</label>
                    <select value={mockOutcome} onChange={(e) => setMockOutcome(e.target.value)}>
                      <option value="succeed">정상 완료 테스트</option>
                      <option value="fail">중간 에러 발생 테스트 (3001)</option>
                      <option value="awaiting_recovery">현장 확인 대기 테스트 (4012)</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <div className="checklist" style={{ marginTop: 0 }}>
                  {CHECKLIST_ITEMS.map((item) => {
                    const checked = Boolean(checklist[item.key]);
                    return (
                      <label
                        key={item.key}
                        className={`checklist-item ${checked ? 'checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setChecklist((prev) => ({ ...prev, [item.key]: e.target.checked }))
                          }
                        />
                        <span>{item.label}</span>
                      </label>
                    );
                  })}
                </div>

                <button
                  className="btn btn-primary"
                  style={{ width: '100%', padding: '13px 18px', fontSize: 15 }}
                  disabled={
                    !allChecked ||
                    !operatorName.trim() ||
                    (detail.batch.status !== 'locked' && detail.batch.status !== 'failed')
                  }
                  onClick={handleTriggerRun}
                >
                  오픈트론 실행 시작 ({runSampleCount}개 샘플)
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ==================== TAB 3: HISTORY, CSV, PROTOCOLS ==================== */}
      {tab === 'history' && (
        <>
          <div className={`pin-bar ${adminPin ? 'unlocked' : ''}`}>
            <strong>운영자 PIN</strong>
            <input
              type="password"
              value={adminPin}
              onChange={(e) => savePin(e.target.value)}
              placeholder="기본값: 1234"
              style={{ width: 140, padding: '6px 10px' }}
            />
            <span>
              버전: <code>{meta?.commit_hash ?? '...'}</code>
            </span>
            {meta?.rollback_workflow_url && (
              <a
                href={meta.rollback_workflow_url}
                target="_blank"
                rel="noreferrer"
                className="btn"
                style={{ textDecoration: 'none', marginLeft: 'auto' }}
              >
                GitHub 롤백 페이지 열기 ↗
              </a>
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-header">
                <h2>과거 배치 기록 & CSV 다운로드</h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>날짜</th>
                      <th>구분</th>
                      <th>샘플 수</th>
                      <th>상태</th>
                      <th>CSV</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allBatches.map((b) => (
                      <tr key={b.id}>
                        <td>{b.batch_date}</td>
                        <td>{b.mode === 'MORNING_OV' ? '오전' : '오후'}</td>
                        <td>{b.total_samples}개</td>
                        <td>
                          <span className={`pill ${b.status}`}>{batchStatusKo(b.status)}</span>
                        </td>
                        <td>
                          <a href={`/api/batches/${b.id}/csv`} download>
                            저장
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <h2>프로토콜 연결 설정</h2>
              </div>
              <form onSubmit={handleRegisterProtocol} style={{ marginBottom: 16 }}>
                <div className="form-row">
                  <label>프로토콜 이름</label>
                  <input
                    required
                    value={protoName}
                    onChange={(e) => setProtoName(e.target.value)}
                    placeholder="예: 바이오니아 MagListo v27"
                  />
                </div>
                <div className="form-row">
                  <label>protocols/ 폴더 파일명</label>
                  <input
                    required
                    value={protoPath}
                    onChange={(e) => setProtoPath(e.target.value)}
                    placeholder="예: maglisto_k3601_flex_v27.py"
                  />
                </div>
                <div className="form-row">
                  <label>적용할 배치</label>
                  <select
                    value={protoMode}
                    onChange={(e) =>
                      setProtoMode(e.target.value as 'MORNING_OV' | 'AFTERNOON_FAST')
                    }
                  >
                    <option value="MORNING_OV">오전 프렙 (10:30)</option>
                    <option value="AFTERNOON_FAST">오후 프렙 (15:30)</option>
                  </select>
                </div>
                <button type="submit" className="btn btn-primary">
                  프로토콜 등록
                </button>
              </form>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>배치</th>
                      <th>이름</th>
                      <th>파일명</th>
                      <th>상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {protocols.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 18 }}>
                          등록된 프로토콜이 없습니다 (현재 테스트 모드).
                        </td>
                      </tr>
                    ) : (
                      protocols.map((p) => (
                        <tr key={p.id}>
                          <td>{p.batch_mode === 'MORNING_OV' ? '오전' : '오후'}</td>
                          <td>{p.name}</td>
                          <td>
                            <code>{p.file_path}</code>
                          </td>
                          <td>
                            <span className={`pill ${p.is_active ? 'open' : ''}`}>
                              {p.is_active ? '사용 중' : '-'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>로봇 실행 · 에러 기록</h2>
            </div>
            <div className="btn-row" style={{ marginBottom: 14 }}>
              <input
                placeholder="에러 코드 검색 (예: 3001)"
                value={logErrorCode}
                onChange={(e) => setLogErrorCode(e.target.value)}
              />
              <select value={logLevel} onChange={(e) => setLogLevel(e.target.value)}>
                <option value="">전체 보기</option>
                <option value="error">에러만 보기</option>
                <option value="info">일반 기록만 보기</option>
              </select>
              <button className="btn" onClick={refreshHistory}>
                검색
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>시각</th>
                    <th>실행</th>
                    <th>구분</th>
                    <th>에러 코드</th>
                    <th>내용</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ color: '#64748b', textAlign: 'center', padding: 20 }}>
                        기록된 로그가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    logs.map((l) => (
                      <tr key={l.id}>
                        <td>{formatKstTime(l.created_at)}</td>
                        <td>#{l.run_id}</td>
                        <td>
                          <span className={`pill ${l.log_level}`}>
                            {l.log_level === 'error' ? '에러' : '기록'}
                          </span>
                        </td>
                        <td>
                          {l.error_code ? `${l.error_code} (${l.error_type ?? ''})` : '-'}
                        </td>
                        <td>{l.detail}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
