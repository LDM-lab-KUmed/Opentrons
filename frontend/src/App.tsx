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

const CHECKLIST_ITEMS = [
  { key: 'plate_loaded', label: '96웰 샘플 플레이트 분주 완료 및 A1 방향 확인' },
  { key: 'tips_ok', label: '팁랙 잔량 확인 (A1: 200 µL, A2: 1000 µL)' },
  { key: 'modules_ok', label: 'Magnetic Block (C1) 및 Temp Module + 24구 블록 (D1) 세팅 확인' },
  { key: 'trash_ok', label: 'Trash Bin (D3) 비움 및 Staging Area (A4~C4) 확인' },
  { key: 'gripper_clear', label: 'Flex Gripper 이동 경로 장애물 및 도어 닫힘 확인' },
];

function modeLabel(mode: string): string {
  return mode === 'MORNING_OV'
    ? '오전 배치 (MORNING_OV · Elution 30 µL)'
    : '오후 배치 (AFTERNOON_FAST · 5.5h 저균체 · Elution ~12 µL)';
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

  // Admin PIN stored in sessionStorage for Tabs 2 & 3
  const [adminPin, setAdminPin] = useState<string>(
    () => sessionStorage.getItem('opentrons_admin_pin') ?? '',
  );

  // Local edit tokens for Tab 1 self-cancel
  const [myTokens, setMyTokens] = useState<Record<number, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('opentrons_edit_tokens') ?? '{}');
    } catch {
      return {};
    }
  });

  // Tab 1 form state
  const [reqName, setReqName] = useState('');
  const [reqCount, setReqCount] = useState(4);
  const [reqPrefix, setReqPrefix] = useState('');
  const [reqNote, setReqNote] = useState('');

  // Tab 2 operator state
  const [operatorName, setOperatorName] = useState('');
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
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

  // Feedback banners
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sseNotice, setSseNotice] = useState<string | null>(null);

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
      setErrorMsg(e instanceof Error ? e.message : '서버 연결 실패');
    }
  }, []);

  const refreshDetail = useCallback(async (batchId: number | null) => {
    if (!batchId) return;
    try {
      const d = await api.getBatchDetail(batchId);
      setDetail(d);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '배치 상세 조회 실패');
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
      setErrorMsg(e instanceof Error ? e.message : '이력 조회 실패');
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

  // Subscribe to SSE real-time updates
  useEffect(() => {
    const es = new EventSource('/api/events');
    const onEvent = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data);
        setSseNotice(
          `[${data.event_type}] ${data.status ?? ''} ${data.message ?? ''}`.trim(),
        );
      } catch {
        // ignore parse error
      }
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

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBatchId) return;
    setErrorMsg(null);
    setNotice(null);
    try {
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
          ? '마감 이후 접수되어 대기열(deferred)로 등록되었습니다. 담당자에게 알려주세요.'
          : `${res.request.requester_name}님 샘플 ${res.request.sample_count}개 신청 완료!`,
      );
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '신청 실패');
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
      setNotice(`빈칸 규칙(gap_policy)을 ${policy}로 변경했습니다.`);
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'gap_policy 변경 실패');
    }
  };

  const handleLockBatch = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.lockBatch(selectedBatchId, adminPin);
      setNotice('배치가 마감되고 96웰 좌표가 확정되었습니다.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '마감 실패');
    }
  };

  const handleReopenBatch = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.reopenBatch(selectedBatchId, adminPin);
      setNotice('배치를 재개(open)했습니다. 기존 웰 매핑은 초기화되었습니다.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '재개 실패');
    }
  };

  const handleRequestStatus = async (reqId: number, status: string) => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      await api.updateRequestStatus(selectedBatchId, reqId, status, adminPin);
      setNotice(`신청 #${reqId} 상태를 ${status}로 변경했습니다.`);
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '상태 변경 실패');
    }
  };

  const handleTriggerRun = async () => {
    if (!selectedBatchId) return;
    setErrorMsg(null);
    try {
      const isMock = meta?.robot_url.includes('mock') || meta?.robot_url.includes('localhost');
      await api.triggerRun(
        selectedBatchId,
        {
          triggered_by: operatorName,
          checklist_snapshot: checklist,
          mock_outcome: isMock ? mockOutcome : undefined,
        },
        adminPin,
      );
      setNotice('오픈트론 Flex 실행을 시작했습니다.');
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
      setNotice(`로봇 제어 명령(${action})을 전송했습니다.`);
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
      setNotice('프로토콜 매핑을 등록했습니다.');
      await refreshHistory();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '프로토콜 등록 실패');
    }
  };

  const isMockEnv = Boolean(
    meta?.robot_url.includes('mock') || meta?.robot_url.includes('localhost'),
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>Opentrons Flex 중앙 관제 대시보드</h1>
          <div className="topbar-sub">
            Flex (Gripper · 1ch/8ch 1000µL · Mag C1 · Temp D1) · Commit:{' '}
            <code>{health?.commit_hash ?? '...'}</code>
          </div>
        </div>
        <div className="status-pills">
          <span className={`pill ${health?.ok ? 'ok' : 'err'}`}>
            DB: {health?.db ?? 'checking'}
          </span>
          <span className={`pill ${health?.robot.connected ? 'ok' : 'err'}`}>
            Robot: {health?.robot.connected ? health.robot.info?.name ?? 'Connected' : 'Disconnected'}
          </span>
          {health?.deploy_locked && <span className="pill warn">Deploy Lock 활성 (실행 중)</span>}
          {health?.maintenance_mode && <span className="pill warn">유지보수 잠금</span>}
        </div>
      </header>

      <nav className="tabs">
        <button
          className={`tab-btn ${tab === 'apply' ? 'active' : ''}`}
          onClick={() => setTab('apply')}
        >
          1. 프렙 신청 (랩원)
        </button>
        <button
          className={`tab-btn ${tab === 'control' ? 'active' : ''}`}
          onClick={() => setTab('control')}
        >
          2. 배치 관제 & 96웰 맵 (담당자)
        </button>
        <button
          className={`tab-btn ${tab === 'history' ? 'active' : ''}`}
          onClick={() => setTab('history')}
        >
          3. 이력 · 에러 · 배포 관리
        </button>
      </nav>

      {errorMsg && <div className="banner error">{errorMsg}</div>}
      {notice && <div className="banner info">{notice}</div>}
      {sseNotice && <div className="banner warn">실시간 이벤트: {sseNotice}</div>}

      {/* Batch selector shared by Tabs 1 & 2 */}
      {(tab === 'apply' || tab === 'control') && (
        <div className="card">
          <div className="btn-row" style={{ justifyContent: 'space-between' }}>
            <div className="btn-row">
              {todayBatches.map((b) => (
                <button
                  key={b.id}
                  className={`btn ${selectedBatchId === b.id ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedBatchId(b.id)}
                >
                  {b.mode === 'MORNING_OV' ? '오전 (10:30)' : '오후 (15:30)'} ·{' '}
                  {b.total_samples}개 [{b.status}]
                </button>
              ))}
            </div>
            {detail && (
              <div style={{ fontSize: 13, color: '#475569' }}>
                마감: <strong>{formatKstTime(detail.batch.cutoff_at)}</strong> · 실행 예정:{' '}
                <strong>{formatKstTime(detail.batch.scheduled_run_at)}</strong>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 1: Lab member request form */}
      {tab === 'apply' && detail && (
        <div className="grid-2">
          <div className="card">
            <h2>미니프렙 샘플 신청 — {modeLabel(detail.batch.mode)}</h2>
            <form onSubmit={handleSubmitRequest}>
              <div className="form-row">
                <label>신청자 이름 *</label>
                <input
                  required
                  value={reqName}
                  onChange={(e) => setReqName(e.target.value)}
                  placeholder="예: 홍길동"
                />
              </div>
              <div className="form-row">
                <label>샘플 개수 (1~96) *</label>
                <input
                  type="number"
                  min={1}
                  max={96}
                  required
                  value={reqCount}
                  onChange={(e) => setReqCount(Number(e.target.value))}
                />
              </div>
              <div className="form-row">
                <label>샘플명 접두어 (선택, 미입력 시 이름 사용)</label>
                <input
                  value={reqPrefix}
                  onChange={(e) => setReqPrefix(e.target.value)}
                  placeholder="예: pUC19_mut"
                />
              </div>
              <div className="form-row">
                <label>메모 (선택)</label>
                <input
                  value={reqNote}
                  onChange={(e) => setReqNote(e.target.value)}
                  placeholder="예: 저복제 플라스미드"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={detail.batch.status !== 'open' && detail.batch.status !== 'locked'}
              >
                {detail.batch.status === 'locked' ? '늦은 신청(대기열) 등록' : '신청 등록'}
              </button>
            </form>
          </div>

          <div className="card">
            <h2>
              현재 접수 현황 (누적 {detail.batch.total_samples} / 96 샘플 · 빈칸규칙:{' '}
              <code>{detail.batch.gap_policy}</code>)
            </h2>
            <table>
              <thead>
                <tr>
                  <th>이름</th>
                  <th>샘플 수</th>
                  <th>접두어</th>
                  <th>상태</th>
                  <th>작업</th>
                </tr>
              </thead>
              <tbody>
                {detail.requests.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: '#64748b' }}>
                      아직 등록된 신청이 없습니다.
                    </td>
                  </tr>
                ) : (
                  detail.requests.map((r) => (
                    <tr key={r.id}>
                      <td>{r.requester_name}</td>
                      <td>{r.sample_count}</td>
                      <td>{r.sample_prefix || '-'}</td>
                      <td>
                        <span className="pill">{r.status}</span>
                      </td>
                      <td>
                        {detail.batch.status === 'open' &&
                          r.status !== 'cancelled' &&
                          (myTokens[r.id] || adminPin) && (
                            <button
                              className="btn"
                              onClick={() => handleCancelRequest(r.id)}
                            >
                              취소
                            </button>
                          )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Operator control & 96-well plate map */}
      {tab === 'control' && detail && (
        <>
          <div className="pin-bar">
            <strong>담당자 PIN:</strong>
            <input
              type="password"
              value={adminPin}
              onChange={(e) => savePin(e.target.value)}
              placeholder="PIN 입력 (기본 1234)"
              style={{ width: 160 }}
            />
            <span style={{ color: '#64748b' }}>
              마감/재개/실행/중단 등 제어 API 호출 시 필요합니다.
            </span>
          </div>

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
              <strong>최근 실행 #{detail.latest_run.id}</strong> · 상태:{' '}
              <strong>{detail.latest_run.status}</strong> · 담당자:{' '}
              {detail.latest_run.triggered_by}
              {detail.latest_run.error_summary && (
                <div style={{ marginTop: 4 }}>에러: {detail.latest_run.error_summary}</div>
              )}
            </div>
          )}

          <div className="card">
            <h2>배치 마감 및 빈칸 규칙(gap_policy) 제어</h2>
            <div className="btn-row">
              <label style={{ fontSize: 13, fontWeight: 600 }}>빈칸 규칙:</label>
              <select
                value={detail.batch.gap_policy}
                disabled={detail.batch.status !== 'open'}
                onChange={(e) => handleGapPolicyChange(e.target.value as GapPolicy)}
              >
                <option value="new_column">new_column (새 컬럼 시작 · 8채널 권장)</option>
                <option value="one_well">one_well (1웰 비우기)</option>
                <option value="one_column">one_column (1컬럼 통째로 비우기)</option>
                <option value="none">none (빈칸 없음)</option>
              </select>

              <button
                className="btn btn-primary"
                disabled={detail.batch.status !== 'open'}
                onClick={handleLockBatch}
              >
                접수 마감 & 96웰 자동 배정
              </button>
              <button
                className="btn"
                disabled={detail.batch.status !== 'locked'}
                onClick={handleReopenBatch}
              >
                마감 해제 (재개)
              </button>
              <a
                className="btn"
                href={`/api/batches/${detail.batch.id}/csv`}
                download
                style={{ textDecoration: 'none' }}
              >
                플레이트 맵 CSV 다운로드
              </a>
            </div>
          </div>

          <div className="card">
            <h2>96웰 플레이트 배정 도면 (세로 컬럼 우선 A1→H1)</h2>
            {detail.wells.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: 13 }}>
                [접수 마감 & 96웰 자동 배정]을 누르면 여기에 96웰 도면이 생성됩니다.
              </div>
            ) : (
              <PlateMap96 wells={detail.wells} />
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <h2>신청 목록 / 늦은 신청 관리</h2>
              <table>
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>개수</th>
                    <th>상태</th>
                    <th>담당자 조치</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.requests.map((r) => (
                    <tr key={r.id}>
                      <td>{r.requester_name}</td>
                      <td>{r.sample_count}</td>
                      <td>
                        <span className="pill">{r.status}</span>
                      </td>
                      <td className="btn-row">
                        {detail.batch.status === 'open' && r.status === 'deferred' && (
                          <button
                            className="btn"
                            onClick={() => handleRequestStatus(r.id, 'queued')}
                          >
                            편입
                          </button>
                        )}
                        {detail.batch.status === 'open' && r.status === 'queued' && (
                          <button
                            className="btn"
                            onClick={() => handleRequestStatus(r.id, 'deferred')}
                          >
                            이월
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <h2>준비 체크리스트 & 오픈트론 실행</h2>
              <div className="form-row">
                <label>실행 담당자 이름 *</label>
                <input
                  value={operatorName}
                  onChange={(e) => setOperatorName(e.target.value)}
                  placeholder="담당자 성함"
                />
              </div>

              <div className="checklist">
                {CHECKLIST_ITEMS.map((item) => (
                  <label key={item.key}>
                    <input
                      type="checkbox"
                      checked={Boolean(checklist[item.key])}
                      onChange={(e) =>
                        setChecklist((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                    />
                    {item.label}
                  </label>
                ))}
              </div>

              {isMockEnv && (
                <div className="form-row">
                  <label>Mock-Robot 테스트 시나리오</label>
                  <select
                    value={mockOutcome}
                    onChange={(e) => setMockOutcome(e.target.value)}
                  >
                    <option value="succeed">정상 완료 (succeeded)</option>
                    <option value="fail">중간 에러 실패 (failed · TipPickupError 3001)</option>
                    <option value="awaiting_recovery">
                      복구 대기 (awaiting-recovery · LiquidPresenceError 4012)
                    </option>
                  </select>
                </div>
              )}

              <div className="btn-row">
                <button
                  className="btn btn-primary"
                  disabled={
                    !allChecked ||
                    !operatorName.trim() ||
                    (detail.batch.status !== 'locked' && detail.batch.status !== 'failed')
                  }
                  onClick={handleTriggerRun}
                >
                  오픈트론 실행
                </button>
                <button
                  className="btn btn-warn"
                  disabled={
                    !detail.latest_run ||
                    !['running', 'paused', 'awaiting-recovery'].includes(detail.latest_run.status)
                  }
                  onClick={() =>
                    handleRunAction(
                      detail.latest_run?.status === 'running' ? 'pause' : 'play',
                    )
                  }
                >
                  {detail.latest_run?.status === 'running' ? '일시정지' : '재개'}
                </button>
                <button
                  className="btn btn-danger"
                  disabled={
                    !detail.latest_run ||
                    !['running', 'paused', 'awaiting-recovery'].includes(detail.latest_run.status)
                  }
                  onClick={() => handleRunAction('stop')}
                >
                  비상 중단
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* TAB 3: History, Error Logs, Protocol Slots & Rollback */}
      {tab === 'history' && (
        <>
          <div className="pin-bar">
            <strong>운영자 PIN:</strong>
            <input
              type="password"
              value={adminPin}
              onChange={(e) => savePin(e.target.value)}
              placeholder="PIN 입력"
              style={{ width: 160 }}
            />
            <span>
              현재 배포 커밋: <code>{meta?.commit_hash ?? '...'}</code>
            </span>
            {meta?.rollback_workflow_url && (
              <a
                href={meta.rollback_workflow_url}
                target="_blank"
                rel="noreferrer"
                className="btn"
                style={{ textDecoration: 'none', marginLeft: 'auto' }}
              >
                GitHub Actions 롤백 워크플로우 열기 ↗
              </a>
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <h2>과거 배치 이력 & CSV 다운로드</h2>
              <table>
                <thead>
                  <tr>
                    <th>날짜</th>
                    <th>모드</th>
                    <th>샘플</th>
                    <th>상태</th>
                    <th>CSV</th>
                  </tr>
                </thead>
                <tbody>
                  {allBatches.map((b) => (
                    <tr key={b.id}>
                      <td>{b.batch_date}</td>
                      <td>{b.mode}</td>
                      <td>{b.total_samples}</td>
                      <td>
                        <span className="pill">{b.status}</span>
                      </td>
                      <td>
                        <a href={`/api/batches/${b.id}/csv`} download>
                          다운로드
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <h2>프로토콜 슬롯 매핑 (protocols/ 폴더 연동)</h2>
              <form onSubmit={handleRegisterProtocol} style={{ marginBottom: 14 }}>
                <div className="form-row">
                  <label>프로토콜 표시 이름</label>
                  <input
                    required
                    value={protoName}
                    onChange={(e) => setProtoName(e.target.value)}
                    placeholder="예: Bioneer Miniprep OV v1"
                  />
                </div>
                <div className="form-row">
                  <label>protocols/ 내 파일 경로</label>
                  <input
                    required
                    value={protoPath}
                    onChange={(e) => setProtoPath(e.target.value)}
                    placeholder="예: bioneer_miniprep_ov.py"
                  />
                </div>
                <div className="form-row">
                  <label>배치 모드</label>
                  <select
                    value={protoMode}
                    onChange={(e) =>
                      setProtoMode(e.target.value as 'MORNING_OV' | 'AFTERNOON_FAST')
                    }
                  >
                    <option value="MORNING_OV">MORNING_OV</option>
                    <option value="AFTERNOON_FAST">AFTERNOON_FAST</option>
                  </select>
                </div>
                <button type="submit" className="btn btn-primary">
                  활성 프로토콜 등록
                </button>
              </form>

              <table>
                <thead>
                  <tr>
                    <th>모드</th>
                    <th>이름</th>
                    <th>파일 경로</th>
                    <th>활성</th>
                  </tr>
                </thead>
                <tbody>
                  {protocols.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ color: '#64748b' }}>
                        등록된 프로토콜이 없습니다 (Mock 테스트 모드 사용 가능).
                      </td>
                    </tr>
                  ) : (
                    protocols.map((p) => (
                      <tr key={p.id}>
                        <td>{p.batch_mode}</td>
                        <td>{p.name}</td>
                        <td>
                          <code>{p.file_path}</code>
                        </td>
                        <td>{p.is_active ? '활성' : '-'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h2>로봇 실행·에러 로그 검색</h2>
            <div className="btn-row" style={{ marginBottom: 12 }}>
              <input
                placeholder="에러 코드 (예: 3001)"
                value={logErrorCode}
                onChange={(e) => setLogErrorCode(e.target.value)}
              />
              <select value={logLevel} onChange={(e) => setLogLevel(e.target.value)}>
                <option value="">전체 레벨</option>
                <option value="error">error</option>
                <option value="info">info</option>
              </select>
              <button className="btn" onClick={refreshHistory}>
                검색
              </button>
            </div>
            <table>
              <thead>
                <tr>
                  <th>시각 (KST)</th>
                  <th>Run</th>
                  <th>레벨</th>
                  <th>코드 / 타입</th>
                  <th>상세</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: '#64748b' }}>
                      기록된 로그가 없습니다.
                    </td>
                  </tr>
                ) : (
                  logs.map((l) => (
                    <tr key={l.id}>
                      <td>{formatKstTime(l.created_at)}</td>
                      <td>#{l.run_id}</td>
                      <td>
                        <span className={`pill ${l.log_level === 'error' ? 'err' : ''}`}>
                          {l.log_level}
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
        </>
      )}
    </div>
  );
};
