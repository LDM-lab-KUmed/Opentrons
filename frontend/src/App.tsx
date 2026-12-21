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
  { key: 'plate_loaded', label: 'C2 딥웰 플레이트 샘플 분주 완료 및 A1 방향 확인' },
  { key: 'tips_ok', label: '팁랙 뚜껑 제거 및 잔량 확인 (A1 200 µL, A2/A3/C3/A4/B4 1000 µL)' },
  { key: 'modules_ok', label: 'B1 Heater-Shaker(96 어댑터), C1 Magnetic Block, D1 Temp Module 확인' },
  { key: 'trash_ok', label: 'D3 Trash Bin 비움, B3 Waste 비움, D2 용출 플레이트 장착 확인' },
  { key: 'gripper_clear', label: 'Flex Gripper 이동 경로 장애물 없음 및 전면 도어 닫힘 확인' },
];

function modeShortTitle(mode: string): string {
  return mode === 'MORNING_OV' ? '오전 배치 (MORNING_OV)' : '오후 배치 (AFTERNOON_FAST)';
}

function modeDetailSubtitle(mode: string): string {
  return mode === 'MORNING_OV'
    ? 'Overnight 배양 · Elution 30 µL (회수 ~22 µL)'
    : '당일 5.5h 저균체 배양 · 빠른 스크리닝 · Elution ~12 µL';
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
          : `${res.request.requester_name}님 샘플 ${res.request.sample_count}개 신청이 완료되었습니다.`,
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
        <div className="brand-group">
          <div className="brand-logo-wrap">
            <img src="/ldm-logo.jpg" alt="LDM Biotech Lab Tiger-Cat Logo" className="brand-logo" />
          </div>
          <div>
            <div className="brand-eyebrow">KOREA UNIVERSITY · LDM BIOTECH LAB</div>
            <h1>Opentrons Flex 중앙 관제 시스템</h1>
            <div className="topbar-sub">
              <span>Flex · Gripper · B1 Heater-Shaker · C1 MagBlock · D1 TempMod</span>
              <code>{health?.commit_hash ?? '...'}</code>
            </div>
          </div>
        </div>

        <div className="status-pills">
          <span className={`status-chip ${health?.ok ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            DB {health?.db === 'connected' ? '연결됨' : '점검 중'}
          </span>
          <span className={`status-chip ${health?.robot.connected ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            {health?.robot.connected
              ? health.robot.info?.name ?? 'Flex 연결됨'
              : '로봇 미연결'}
          </span>
          {health?.deploy_locked && (
            <span className="status-chip warn">
              <span className="status-dot" />
              Deploy Lock (실행 중)
            </span>
          )}
          {health?.maintenance_mode && (
            <span className="status-chip warn">
              <span className="status-dot" />
              유지보수 잠금
            </span>
          )}
        </div>
      </header>

      <nav className="tabs" role="tablist">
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
      {sseNotice && (
        <div className="banner warn">
          <span>실시간 장비 이벤트: {sseNotice}</span>
        </div>
      )}

      {/* Today's Morning / Afternoon Batch Cards */}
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
                  <span className={`pill ${b.status}`}>{b.status}</span>
                </div>
                <div className="batch-meta">{modeDetailSubtitle(b.mode)}</div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="batch-foot">
                  <span>
                    누적 {b.total_samples} / 96 샘플 ({pct}%)
                  </span>
                  <span>
                    마감 {formatKstTime(b.cutoff_at)} · 실행 {formatKstTime(b.scheduled_run_at)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 1: Lab member request form */}
      {tab === 'apply' && detail && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h2>미니프렙 샘플 신청</h2>
              <span className={`pill ${detail.batch.status}`}>{detail.batch.status}</span>
            </div>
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
                <label>샘플명 접두어 (선택, 미입력 시 이름 자동 사용)</label>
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
                  placeholder="예: 저복제 플라스미드 / 특이사항"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={detail.batch.status !== 'open' && detail.batch.status !== 'locked'}
              >
                {detail.batch.status === 'locked'
                  ? '늦은 신청 (대기열) 등록'
                  : '미니프렙 신청 등록'}
              </button>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>현재 접수 현황 ({detail.batch.total_samples} / 96 샘플)</h2>
              <code>gap: {detail.batch.gap_policy}</code>
            </div>
            <div className="table-wrap">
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
                      <td colSpan={5} style={{ color: '#64748b', textAlign: 'center', padding: 24 }}>
                        아직 등록된 신청이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    detail.requests.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.requester_name}</strong>
                        </td>
                        <td>{r.sample_count}개</td>
                        <td>{r.sample_prefix || '-'}</td>
                        <td>
                          <span className={`pill ${r.status}`}>{r.status}</span>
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
        </div>
      )}

      {/* TAB 2: Operator control & 96-well plate map */}
      {tab === 'control' && detail && (
        <>
          <div className="pin-bar">
            <strong>담당자 PIN</strong>
            <input
              type="password"
              value={adminPin}
              onChange={(e) => savePin(e.target.value)}
              placeholder="기본값: 1234"
              style={{ width: 150, padding: '6px 10px' }}
            />
            <span style={{ color: '#64748b' }}>
              마감 · 재개 · 오픈트론 실행 · 비상 중단 제어 시 필요 (`.env`의 `ADMIN_PIN`으로 변경 가능)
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
              <div>
                <strong>최근 실행 #{detail.latest_run.id}</strong> · 상태:{' '}
                <span className={`pill ${detail.latest_run.status}`}>{detail.latest_run.status}</span>{' '}
                · 담당자: {detail.latest_run.triggered_by}
                {detail.latest_run.error_summary && (
                  <div style={{ marginTop: 4 }}>에러: {detail.latest_run.error_summary}</div>
                )}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <h2>배치 마감 및 빈칸 규칙(gap_policy) 제어</h2>
              <span className={`pill ${detail.batch.status}`}>{detail.batch.status}</span>
            </div>
            <div className="btn-row">
              <label style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>빈칸 규칙:</label>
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
            <div className="card-header">
              <h2>96웰 플레이트 배정 도면 (세로 컬럼 우선 A1→H1)</h2>
              <span style={{ fontSize: 12, color: '#64748b' }}>
                마우스를 올리면 웰별 소유자와 샘플명이 표시됩니다
              </span>
            </div>
            {detail.wells.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: 13.5, padding: '20px 4px' }}>
                상단의 <strong>[접수 마감 & 96웰 자동 배정]</strong>을 누르면 신청자별 색상과 빈칸이
                구분된 96웰 도면이 생성됩니다.
              </div>
            ) : (
              <PlateMap96 wells={detail.wells} />
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-header">
                <h2>신청 목록 / 늦은 신청 관리</h2>
              </div>
              <div className="table-wrap">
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
                    {detail.requests.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 20 }}>
                          접수된 신청이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      detail.requests.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <strong>{r.requester_name}</strong>
                          </td>
                          <td>{r.sample_count}개</td>
                          <td>
                            <span className={`pill ${r.status}`}>{r.status}</span>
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
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <h2>준비 체크리스트 & 오픈트론 실행</h2>
                <span className="pill">
                  {Object.values(checklist).filter(Boolean).length} / {CHECKLIST_ITEMS.length} 확인
                </span>
              </div>
              <div className="form-row">
                <label>실행 담당자 이름 *</label>
                <input
                  value={operatorName}
                  onChange={(e) => setOperatorName(e.target.value)}
                  placeholder="담당자 성함"
                />
              </div>

              <div className="checklist">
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
            <strong>운영자 PIN</strong>
            <input
              type="password"
              value={adminPin}
              onChange={(e) => savePin(e.target.value)}
              placeholder="기본값: 1234"
              style={{ width: 150, padding: '6px 10px' }}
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
              <div className="card-header">
                <h2>과거 배치 이력 & CSV 다운로드</h2>
              </div>
              <div className="table-wrap">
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
                        <td>{b.total_samples}개</td>
                        <td>
                          <span className={`pill ${b.status}`}>{b.status}</span>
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
            </div>

            <div className="card">
              <div className="card-header">
                <h2>프로토콜 슬롯 매핑 (protocols/ 연동)</h2>
              </div>
              <form onSubmit={handleRegisterProtocol} style={{ marginBottom: 16 }}>
                <div className="form-row">
                  <label>프로토콜 표시 이름</label>
                  <input
                    required
                    value={protoName}
                    onChange={(e) => setProtoName(e.target.value)}
                    placeholder="예: BIONEER MagListo K-3601 Flex v27"
                  />
                </div>
                <div className="form-row">
                  <label>protocols/ 내 파일 경로</label>
                  <input
                    required
                    value={protoPath}
                    onChange={(e) => setProtoPath(e.target.value)}
                    placeholder="예: maglisto_k3601_flex_v27.py"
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

              <div className="table-wrap">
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
                        <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 18 }}>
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
                          <td>
                            <span className={`pill ${p.is_active ? 'open' : ''}`}>
                              {p.is_active ? '활성' : '-'}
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
              <h2>로봇 실행 · 에러 로그 검색</h2>
            </div>
            <div className="btn-row" style={{ marginBottom: 14 }}>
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
            <div className="table-wrap">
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
                          <span className={`pill ${l.log_level}`}>{l.log_level}</span>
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
