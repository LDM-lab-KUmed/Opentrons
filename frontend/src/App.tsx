import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import {
  DeckSetupGuide,
  describePipettePlan,
  GuideKitKey,
  resolveGuideKitKey,
} from './components/DeckSetupGuide';
import { PlateMap96 } from './components/PlateMap96';
import { RobotErrorCenter, VisualErrorCard } from './components/RobotErrorGuide';
import { StepTestPanel } from './components/StepTestPanel';
import type {
  AssayType,
  Batch,
  BatchDetail,
  GapPolicy,
  HealthResponse,
  MetaResponse,
  Protocol,
  ProtocolBatchMode,
  RobotLog,
  RunProgressEvent,
  RunRecord,
} from './types';

type TopTab = 'reservation' | 'quickrun' | 'steptest' | 'guide' | 'history';
type ReservationSubTab = 'apply' | 'operate';

const QUICK_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16];
const ALL_SAMPLE_COUNTS = Array.from({ length: 32 }, (_, i) => i + 1);

interface StageTextInfo {
  short: string;
  title: string;
  desc: string;
}

const MAGLISTO_STAGE_INFO: StageTextInfo[] = [
  {
    short: '1. PM1 현탁',
    title: 'PM1 펠릿 현탁 및 C2 96 딥웰 이송',
    desc: 'A1 6열(D6~B6)의 PM1 버퍼를 강하게 재현탁한 뒤 각 1.7 mL 펠릿 튜브에 분주·현탁하여 C2 96 딥웰 플레이트로 옮기고 있습니다.',
  },
  {
    short: '2. P2 용균',
    title: 'P2 알칼리 용균 (D1 Heater-Shaker 1000 rpm)',
    desc: '플레이트를 D1 Heater-Shaker로 올려 P2 용균 버퍼를 분주하고 1000 rpm으로 부드럽게 흔들어 세포를 용해하고 있습니다.',
  },
  {
    short: '3. PC 중화',
    title: 'PC 중화 및 C1 마그넷 이동',
    desc: 'D1에서 즉시 PC 중화 버퍼를 분주·혼합해 gDNA 손상을 막고, 단백질·세포 찌꺼기 분리를 위해 C1 자석 블록으로 옮깁니다.',
  },
  {
    short: '4. 자석 정제',
    title: '1·2차 자석 정제 (세포 찌꺼기 제거)',
    desc: 'C1 자석 블록에서 찌꺼기 비드를 두 번에 걸쳐 포집하고, 맑은 상층액만 깨끗한 C2 클린 웰로 옮기고 있습니다.',
  },
  {
    short: '5. PB+Bead 결합',
    title: 'PB 버퍼 + NanoBeads DNA 결합 및 포집',
    desc: 'PB 결합 버퍼와 A1:A6 NanoBeads(200 µL 정밀 팁)를 분주한 뒤 D1 1000 rpm 진탕으로 플라스미드 DNA를 비드에 결합·포집하고 있습니다.',
  },
  {
    short: '6. EtOH 세척×2',
    title: '80% 에탄올 1·2차 세척 (A3 50 mL 저속 무버블)',
    desc: 'A3 50 mL 튜브에서 80% 에탄올을 저속(120 µL/s)으로 흡입·분주하고 D1 진탕 + C1 자석 포집을 2회 반복해 염분을 세척하고 있습니다.',
  },
  {
    short: '7. WE·건조',
    title: 'WE 세척·초저속 잔량 완전 제거 및 건조',
    desc: 'WE 세척액으로 웰 벽면을 헹군 뒤 15초 배수 및 초저속(25 µL/s) 흡입으로 잔여 에탄올을 완전히 제거하고 60초 건조 중입니다.',
  },
  {
    short: '8. 55°C 용출·회수',
    title: '55°C 가열 용출·2중 자석 정제 및 A1 최종 회수',
    desc: 'D1 55°C 1200 rpm 가열 용출 후 C1 2중 자석 정제를 거쳐 비드가 전혀 섞이지 않은 깨끗한 DNA를 A1 1.7 mL 튜브로 최종 회수하고 있습니다.',
  },
];

const DABEAD_STAGE_INFO: StageTextInfo[] = [
  {
    short: '1. P1 현탁',
    title: 'Buffer P1 펠릿 현탁 및 C2 96 딥웰 이송',
    desc: 'C3:A1의 Buffer P1을 A1 1.7 mL 펠릿 튜브에 분주·현탁한 뒤 C2 96 딥웰 플레이트로 자동 이송하고 있습니다.',
  },
  {
    short: '2. P2 용균',
    title: 'Buffer P2 용균 (D1 Heater-Shaker 1000 rpm)',
    desc: '플레이트를 D1 Heater-Shaker로 올려 Buffer P2를 분주하고 1000 rpm으로 부드럽게 흔들어 세포를 용해하고 있습니다.',
  },
  {
    short: '3. N3 중화·정제',
    title: 'Buffer N3 중화 및 C1 마그넷 정제',
    desc: 'D1에서 즉시 Buffer N3를 분주·혼합해 중화한 뒤 C1 자석 블록에서 세포 찌꺼기를 가라앉히고 있습니다.',
  },
  {
    short: '4. 상층액 이송',
    title: '정제된 상층액 600 µL 클린 웰 이송',
    desc: '깨끗하게 정제된 상층액 600 µL를 C2 딥웰의 클린 구역으로 옮기고 있습니다.',
  },
  {
    short: '5. DaBead 결합',
    title: 'Binding Buffer + DaBead DNA 결합 및 포집',
    desc: 'Binding Buffer와 DaBead(200 µL 정밀 팁)를 분주한 뒤 D1 1000 rpm 진탕으로 DNA를 비드에 결합·포집하고 있습니다.',
  },
  {
    short: '6. EtOH 세척·건조',
    title: '80% 에탄올 1·2차 세척·잔량 제거 및 건조',
    desc: 'A3 50 mL 튜브의 80% 에탄올로 2회 세척한 뒤 초저속 잔량 제거 및 자연 건조를 진행하고 있습니다.',
  },
  {
    short: '7. 56°C 용출·회수',
    title: '56°C 가열 용출·2중 자석 정제 및 A1 최종 회수',
    desc: 'D1 56°C 가열 용출 및 C1 2중 자석 정제를 거쳐 비드 없는 순수 플라스미드 DNA를 A1 1.7 mL 튜브로 회수하고 있습니다.',
  },
];

function getStageInfoList(run: RunRecord): StageTextInfo[] {
  const isDabead = resolveGuideKitKey(run.protocol_name, '') === 'dabead' || run.total_steps === 7;
  if (isDabead && (run.assay_type === 'miniprep' || run.total_steps === 7)) {
    return DABEAD_STAGE_INFO;
  }
  if (run.assay_type === 'miniprep' || run.total_steps === 8) {
    return MAGLISTO_STAGE_INFO;
  }
  return [];
}

function getStageShortLabels(run: RunRecord): string[] {
  return getStageInfoList(run).map((s) => s.short);
}

function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}분 ${String(rem).padStart(2, '0')}초` : `${rem}초`;
}

function estimateMiniprepDurationSec(run: RunRecord): number | null {
  if (run.assay_type !== 'miniprep') return null;
  const isDabead = resolveGuideKitKey(run.protocol_name, '') === 'dabead';
  return Math.round((isDabead ? 930 : 990) + Math.max(1, run.sample_count) * (isDabead ? 26 : 28));
}

function describeFinalTubePickupKo(run: RunRecord): string {
  if (run.assay_type !== 'miniprep') {
    return '덱 최종 회수 플레이트/튜브랙 확인';
  }
  const isDabead = resolveGuideKitKey(run.protocol_name, '') === 'dabead';
  const n = Math.max(1, run.sample_count);
  if (!isDabead) {
    if (n <= 8) {
      const slots = ['A4', 'B4', 'C4', 'D4', 'A5', 'B5', 'C5', 'D5'].slice(0, n);
      const rangeStr = slots.length === 1 ? slots[0] : `${slots[0]}~${slots[slots.length - 1]}`;
      return `A1 24구 튜브랙 ${n <= 4 ? '4열' : '4~5열'} (${rangeStr} · ${n}개 1.7 mL 튜브)`;
    }
    return `A1 교체 장착한 새 1.7 mL 회수 튜브랙 (1~${n}번)`;
  }
  if (n <= 12) {
    const slots = ['A4', 'B4', 'C4', 'D4', 'A5', 'B5', 'C5', 'D5', 'A6', 'B6', 'C6', 'D6'].slice(0, n);
    const rangeStr = slots.length === 1 ? slots[0] : `${slots[0]}~${slots[slots.length - 1]}`;
    return `A1 24구 튜브랙 우측 회수 열 (${rangeStr} · ${n}개 1.7 mL 튜브)`;
  }
  return `A1 교체 장착한 새 1.7 mL 회수 튜브랙 (1~${n}번)`;
}

const ASSAY_META: Array<{
  key: AssayType;
  title: string;
  shortDesc: string;
}> = [
  {
    key: 'miniprep',
    title: 'Miniprep',
    shortDesc: '바이오니아 MagListo · 바이오팩트 DaBead 플라스미드 추출',
  },
  {
    key: 'pcr_purification',
    title: 'PCR Purification',
    shortDesc: 'PCR 증폭 산물 정제 (자성 비드 / 클린업)',
  },
  {
    key: 'gel_purification',
    title: 'Gel Purification',
    shortDesc: '아가로스 젤 절편 DNA 추출 및 정제',
  },
  {
    key: 'midiprep',
    title: 'Midiprep',
    shortDesc: '중·대용량 플라스미드 추출 (고수율)',
  },
];

const CHECKLIST_ITEMS = [
  { key: 'plate_loaded', label: 'A1 24구 튜브랙에 펠릿 + PM1(6열 D6~B6) + NanoBeads(A6, MagListo) + 새 회수 튜브(8개 이하 동시 장착, 뚜껑 개방)와 C2 96 딥웰(재활용 구역 또는 새 플레이트)을 올렸어요' },
  { key: 'tips_ok', label: '팁랙 뚜껑을 모두 벗겼어요 (활성: A2 200 µL · D2 1000 µL / 여분: C4 200 µL · B4 1000 µL)' },
  { key: 'modules_ok', label: 'D1 Heater-Shaker(96웰 어댑터·위 비움), C1 자석 블록, C3 Opentrons Tough 22 mL 리저버(A4=P2·A5=PC·A7=PB·A8=WE·A9=DW/EA · +3 mL 여유), A3 50 mL 80% EtOH 튜브랙을 확인했어요' },
  { key: 'trash_ok', label: 'A4(스왑 버퍼)·B1·B3는 비워두고, B2 폐액통·D3 쓰레기통을 비워두었어요' },
  { key: 'gripper_clear', label: '그리퍼 이동 경로 및 D1 Heater-Shaker 래치 주변에 장애물이 없고 문을 닫았어요' },
];

const GAP_LABELS: Record<GapPolicy, string> = {
  new_column: '신청자마다 새 열에서 시작 (8채널 추천)',
  one_well: '신청자 사이 1칸 띄우기',
  one_column: '신청자 사이 1줄(8칸) 통째로 비우기',
  none: '빈칸 없이 붙여서 배치',
};

function assayLabelKo(assay: string): string {
  switch (assay) {
    case 'miniprep':
      return 'Miniprep';
    case 'pcr_purification':
      return 'PCR 정제';
    case 'gel_purification':
      return 'Gel 정제';
    case 'midiprep':
      return 'Midiprep';
    default:
      return assay;
  }
}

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
    case 'idle':
      return '실행 대기';
    case 'running':
      return '실행 중';
    case 'paused':
      return '일시정지';
    case 'awaiting-recovery':
      return '현장 확인 필요';
    case 'stop-requested':
      return '중단 처리 중';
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
    ? 'Overnight 배양 · 2차 정제 용출 30 µL (정확 회수)'
    : '당일 5.5시간 배양 · 빠른 스크리닝 · 2차 정제 용출 15 µL';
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

const RELOAD_DRAFT_KEY = 'ldm_reload_draft_v1';

interface ReloadDraft {
  tab?: TopTab;
  resSubTab?: ReservationSubTab;
  reqName?: string;
  reqCount?: number;
  reqPrefix?: string;
  reqNote?: string;
  showOptional?: boolean;
  operatorName?: string;
  quickAddName?: string;
  quickAddCount?: number;
  checklist?: Record<string, boolean>;
  runSampleCount?: number;
  runElutionUl?: number;
  qrAssay?: AssayType;
  qrSampleCount?: number;
  qrElutionUl?: number;
  qrChecklist?: Record<string, boolean>;
  guideKit?: GuideKitKey;
  guideSamples?: number;
  guideElution?: number;
  appliedGuide?: { kitKey: GuideKitKey; sampleCount: number; elutionUl: number };
  appliedBatchGuide?: { kitKey: GuideKitKey; sampleCount: number; elutionUl: number };
  appliedQrGuide?: { kitKey: GuideKitKey; sampleCount: number; elutionUl: number };
}

function consumeReloadDraft(): ReloadDraft {
  try {
    const raw = sessionStorage.getItem(RELOAD_DRAFT_KEY);
    if (!raw) return {};
    sessionStorage.removeItem(RELOAD_DRAFT_KEY);
    return JSON.parse(raw) as ReloadDraft;
  } catch {
    return {};
  }
}

export const App: React.FC = () => {
  const initialDraft = useMemo(() => consumeReloadDraft(), []);
  const [tab, setTab] = useState<TopTab>(initialDraft.tab ?? 'reservation');
  const [resSubTab, setResSubTab] = useState<ReservationSubTab>(initialDraft.resSubTab ?? 'apply');

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const initialDeployKeyRef = useRef<string | null>(null);
  const lastTypingAtRef = useRef<number>(0);
  const [newDeployInfo, setNewDeployInfo] = useState<{
    key: string;
    commitHash: string;
    commitMessage?: string;
    deployedAt?: string;
  } | null>(null);
  const [autoReloadSec, setAutoReloadSec] = useState<number | null>(null);
  const [autoReloadPausedForTyping, setAutoReloadPausedForTyping] = useState(false);
  const [todayBatches, setTodayBatches] = useState<Batch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);
  const [detail, setDetail] = useState<BatchDetail | null>(null);
  const [protocols, setProtocols] = useState<Protocol[]>([]);
  const [recentRuns, setRecentRuns] = useState<RunRecord[]>([]);
  const [runSubmitting, setRunSubmitting] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [runFeedback, setRunFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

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

  // Reservation -> Apply form
  const [reqName, setReqName] = useState<string>(
    () => initialDraft.reqName ?? localStorage.getItem('opentrons_last_requester') ?? '',
  );
  const [reqCount, setReqCount] = useState(initialDraft.reqCount ?? 4);
  const [reqPrefix, setReqPrefix] = useState(initialDraft.reqPrefix ?? '');
  const [reqNote, setReqNote] = useState(initialDraft.reqNote ?? '');
  const [showOptional, setShowOptional] = useState(initialDraft.showOptional ?? false);

  // Reservation -> Operator state
  const [operatorName, setOperatorName] = useState<string>(
    () => initialDraft.operatorName ?? localStorage.getItem('opentrons_last_operator') ?? '',
  );
  const [quickAddName, setQuickAddName] = useState(initialDraft.quickAddName ?? '');
  const [quickAddCount, setQuickAddCount] = useState(initialDraft.quickAddCount ?? 4);
  const [checklist, setChecklist] = useState<Record<string, boolean>>(initialDraft.checklist ?? {});
  const [batchProtocolId, setBatchProtocolId] = useState<number | undefined>(undefined);
  const [runSampleCount, setRunSampleCount] = useState<number>(initialDraft.runSampleCount ?? 8);
  const [runElutionUl, setRunElutionUl] = useState<number>(initialDraft.runElutionUl ?? 30);
  const [mockOutcome, setMockOutcome] = useState<string>('succeed');

  // Quick Run tab state
  const [qrAssay, setQrAssay] = useState<AssayType>(initialDraft.qrAssay ?? 'miniprep');
  const [qrProtocolId, setQrProtocolId] = useState<number | undefined>(undefined);
  const [qrSampleCount, setQrSampleCount] = useState<number>(initialDraft.qrSampleCount ?? 4);
  const [qrElutionUl, setQrElutionUl] = useState<number>(initialDraft.qrElutionUl ?? 30);
  const [qrChecklist, setQrChecklist] = useState<Record<string, boolean>>(initialDraft.qrChecklist ?? {});

  // Deck & Protocol Guide tab + inline pre-run preview toggles (updated only when user clicks Apply button)
  const [guideKit, setGuideKit] = useState<GuideKitKey>(initialDraft.guideKit ?? 'maglisto');
  const [guideSamples, setGuideSamples] = useState<number>(initialDraft.guideSamples ?? 4);
  const [guideElution, setGuideElution] = useState<number>(initialDraft.guideElution ?? 30);
  const [pm1Well, setPm1WellState] = useState<string>(() => localStorage.getItem('ldm_a1_pm1_well') || 'D6');
  const [beadWell, setBeadWellState] = useState<string>(() => localStorage.getItem('ldm_a1_bead_well') || 'A6');
  const setPm1Well = useCallback((well: string) => {
    setPm1WellState(well);
    localStorage.setItem('ldm_a1_pm1_well', well);
  }, []);
  const setBeadWell = useCallback((well: string) => {
    setBeadWellState(well);
    localStorage.setItem('ldm_a1_bead_well', well);
  }, []);
  const [appliedGuide, setAppliedGuide] = useState<{
    kitKey: GuideKitKey;
    sampleCount: number;
    elutionUl: number;
  }>(initialDraft.appliedGuide ?? { kitKey: 'maglisto', sampleCount: 4, elutionUl: 30 });
  const [appliedBatchGuide, setAppliedBatchGuide] = useState<{
    kitKey: GuideKitKey;
    sampleCount: number;
    elutionUl: number;
  }>(initialDraft.appliedBatchGuide ?? { kitKey: 'maglisto', sampleCount: 8, elutionUl: 30 });
  const [appliedQrGuide, setAppliedQrGuide] = useState<{
    kitKey: GuideKitKey;
    sampleCount: number;
    elutionUl: number;
  }>(initialDraft.appliedQrGuide ?? { kitKey: 'maglisto', sampleCount: 4, elutionUl: 30 });
  const [showBatchDeckGuide, setShowBatchDeckGuide] = useState<boolean>(true);
  const [showQuickDeckGuide, setShowQuickDeckGuide] = useState<boolean>(true);
  const [deckFlash, setDeckFlash] = useState<'batch' | 'quick' | 'guide' | null>(null);
  const batchDeckRef = useRef<HTMLDivElement | null>(null);
  const quickDeckRef = useRef<HTMLDivElement | null>(null);
  const guideDeckRef = useRef<HTMLDivElement | null>(null);

  const saveDraftAndReload = useCallback(
    (deployKey: string) => {
      try {
        const draft: ReloadDraft = {
          tab,
          resSubTab,
          reqName,
          reqCount,
          reqPrefix,
          reqNote,
          showOptional,
          operatorName,
          quickAddName,
          quickAddCount,
          checklist,
          runSampleCount,
          runElutionUl,
          qrAssay,
          qrSampleCount,
          qrElutionUl,
          qrChecklist,
          guideKit,
          guideSamples,
          guideElution,
          appliedGuide,
          appliedBatchGuide,
          appliedQrGuide,
        };
        sessionStorage.setItem(RELOAD_DRAFT_KEY, JSON.stringify(draft));
        sessionStorage.setItem('ldm_auto_reloaded_key', deployKey);
      } catch {
        // Ignore storage quota errors
      }
      window.location.reload();
    },
    [
      tab,
      resSubTab,
      reqName,
      reqCount,
      reqPrefix,
      reqNote,
      showOptional,
      operatorName,
      quickAddName,
      quickAddCount,
      checklist,
      runSampleCount,
      runElutionUl,
      qrAssay,
      qrSampleCount,
      qrElutionUl,
      qrChecklist,
      guideKit,
      guideSamples,
      guideElution,
      appliedGuide,
      appliedBatchGuide,
      appliedQrGuide,
    ],
  );

  useEffect(() => {
    const markTyping = () => {
      lastTypingAtRef.current = Date.now();
    };
    window.addEventListener('keydown', markTyping, true);
    window.addEventListener('input', markTyping, true);
    return () => {
      window.removeEventListener('keydown', markTyping, true);
      window.removeEventListener('input', markTyping, true);
    };
  }, []);

  useEffect(() => {
    if (!health?.commit_hash) return;
    const key = `${health.commit_hash}@${health.deployed_at ?? ''}`;
    if (initialDeployKeyRef.current === null) {
      initialDeployKeyRef.current = key;
    } else if (initialDeployKeyRef.current !== key) {
      setNewDeployInfo((prev) => {
        if (prev?.key === key) return prev;
        if (sessionStorage.getItem('ldm_auto_reloaded_key') !== key) {
          setAutoReloadSec(3);
        }
        return {
          key,
          commitHash: health.commit_hash,
          commitMessage: health.commit_message,
          deployedAt: health.deployed_at,
        };
      });
    }
  }, [health?.commit_hash, health?.commit_message, health?.deployed_at]);

  useEffect(() => {
    if (autoReloadSec === null || !newDeployInfo) return;
    const timer = window.setTimeout(() => {
      const tag = document.activeElement?.tagName ?? '';
      const isEditing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Date.now() - lastTypingAtRef.current < 5000;
      if (isEditing || runSubmitting) {
        setAutoReloadPausedForTyping(true);
        setAutoReloadSec((prev) => (prev === null ? null : Math.max(3, prev)));
        return;
      }
      setAutoReloadPausedForTyping(false);
      if (autoReloadSec <= 1) {
        saveDraftAndReload(newDeployInfo.key);
      } else {
        setAutoReloadSec(autoReloadSec - 1);
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoReloadSec, newDeployInfo, runSubmitting, saveDraftAndReload]);

  const triggerDeckScrollAndFlash = useCallback(
    (target: 'batch' | 'quick' | 'guide') => {
      setDeckFlash(target);
      window.setTimeout(() => {
        const el =
          target === 'batch'
            ? batchDeckRef.current
            : target === 'quick'
              ? quickDeckRef.current
              : guideDeckRef.current;
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
      window.setTimeout(() => {
        setDeckFlash((prev) => (prev === target ? null : prev));
      }, 1600);
    },
    [],
  );

  // Live protocols/*.py file linkage & code viewer
  const [protocolFiles, setProtocolFiles] = useState<
    Array<{ file_path: string; size_bytes: number; exists: boolean }>
  >([]);
  const [viewingPy, setViewingPy] = useState<{ file_path: string; content: string } | null>(null);

  // History & Protocol Registration tab state
  const [allBatches, setAllBatches] = useState<Batch[]>([]);
  const [logs, setLogs] = useState<RobotLog[]>([]);
  const [liveRobotError, setLiveRobotError] = useState<RobotLog | null>(null);
  const [dismissedErrorId, setDismissedErrorId] = useState<number | null>(null);
  const [logErrorCode, setLogErrorCode] = useState('');
  const [logLevel, setLogLevel] = useState('');
  const [protoName, setProtoName] = useState('');
  const [protoVendor, setProtoVendor] = useState('');
  const [protoPath, setProtoPath] = useState('');
  const [protoAssay, setProtoAssay] = useState<AssayType>('miniprep');
  const [protoMode, setProtoMode] = useState<ProtocolBatchMode>('ANY');

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const savePin = (val: string) => {
    setAdminPin(val);
    sessionStorage.setItem('opentrons_admin_pin', val);
  };

  const handleViewPyFile = async (filename: string) => {
    setErrorMsg(null);
    try {
      const res = await api.getProtocolFileContent(filename);
      setViewingPy(res);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '.py 파일 내용을 불러오지 못했습니다.');
    }
  };

  const refreshCore = useCallback(async () => {
    try {
      const [h, m, today, protos, runs, pFiles] = await Promise.all([
        api.getHealth(),
        api.getMeta(),
        api.getTodayBatches(),
        api.listProtocols(),
        api.listRecentRuns().catch(() => [] as RunRecord[]),
        api.listProtocolFiles().catch(() => []),
      ]);
      setHealth(h);
      setMeta(m);
      setTodayBatches(today);
      setProtocols(protos);
      setRecentRuns(runs);
      setProtocolFiles(pFiles);
      setSelectedBatchId((prev) => prev ?? today[0]?.id ?? null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '서버에 연결할 수 없습니다.');
    }
  }, []);

  const refreshDetail = useCallback(async (batchId: number | null, syncSampleCount = false) => {
    if (!batchId) return;
    try {
      const d = await api.getBatchDetail(batchId);
      setDetail(d);
      if (syncSampleCount) {
        const assigned = d.wells.filter((w) => w.slot_type === 'sample').length;
        const fallbackCount = assigned > 0 ? assigned : Math.max(1, d.batch.total_samples);
        const clamped = Math.min(32, Math.max(1, fallbackCount));
        const defaultElu = d.batch.mode === 'MORNING_OV' ? 30 : 15;
        setRunSampleCount(clamped);
        setRunElutionUl(defaultElu);
        setAppliedBatchGuide((prev) => ({
          ...prev,
          sampleCount: clamped,
          elutionUl: defaultElu,
        }));
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '배치 정보를 불러오지 못했습니다.');
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      const [b, l, p, runs] = await Promise.all([
        api.listBatches(),
        api.listLogs({ error_code: logErrorCode || undefined, level: logLevel || undefined }),
        api.listProtocols(),
        api.listRecentRuns(),
      ]);
      setAllBatches(b);
      setLogs(l);
      setProtocols(p);
      setRecentRuns(runs);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '이력을 불러오지 못했습니다.');
    }
  }, [logErrorCode, logLevel]);

  useEffect(() => {
    refreshCore();
  }, [refreshCore]);

  useEffect(() => {
    refreshDetail(selectedBatchId, true);
  }, [selectedBatchId, refreshDetail]);

  useEffect(() => {
    if (tab === 'history') {
      refreshHistory();
    }
  }, [tab, refreshHistory]);

  // Auto-select first matching protocol when switching Quick Run assay type
  const qrMatchingProtocols = useMemo(() => {
    const seen = new Set<string>();
    return protocols.filter((p) => {
      if (p.assay_type !== qrAssay || !p.is_active) return false;
      const key = `${p.file_path}:${p.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [protocols, qrAssay]);

  useEffect(() => {
    if (qrMatchingProtocols.length > 0) {
      if (!qrMatchingProtocols.some((p) => p.id === qrProtocolId)) {
        setQrProtocolId(qrMatchingProtocols[0].id);
      }
    } else {
      setQrProtocolId(undefined);
    }
  }, [qrMatchingProtocols, qrProtocolId]);

  const miniprepProtocols = useMemo(() => {
    const seen = new Set<string>();
    return protocols.filter((p) => {
      if (p.assay_type !== 'miniprep' || !p.is_active) return false;
      const key = `${p.file_path}:${p.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [protocols]);

  const [tipRefreshKey, setTipRefreshKey] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [dismissedResultRunId, setDismissedResultRunId] = useState<number | null>(() => {
    const raw = localStorage.getItem('opentrons_dismissed_result_run_id');
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  });
  const selectedBatchIdRef = useRef<number | null>(selectedBatchId);
  selectedBatchIdRef.current = selectedBatchId;
  const refreshHistoryRef = useRef(refreshHistory);
  refreshHistoryRef.current = refreshHistory;

  useEffect(() => {
    const es = new EventSource('/api/events');
    const onEvent = () => {
      refreshCore();
      const bid = selectedBatchIdRef.current;
      if (bid) refreshDetail(bid);
    };
    const onRunOrTipChange = () => {
      onEvent();
      setTipRefreshKey((k) => k + 1);
    };
    const onTipsOnly = () => {
      setTipRefreshKey((k) => k + 1);
    };
    const onRunProgress = (ev: Event) => {
      try {
        const msgEv = ev as MessageEvent<string>;
        const outer = JSON.parse(msgEv.data) as { message?: string | null };
        if (!outer.message) return;
        const prog = JSON.parse(outer.message) as RunProgressEvent;
        let foundInList = false;
        setRecentRuns((prev) => {
          foundInList = prev.some((r) => r.id === prog.run_id);
          if (!foundInList) return prev;
          return prev.map((r) =>
            r.id === prog.run_id
              ? {
                  ...r,
                  status: prog.status || r.status,
                  progress_pct: prog.progress_pct,
                  current_step: prog.current_step,
                  total_steps: prog.total_steps,
                  step_title: prog.step_title,
                  step_detail: prog.step_detail,
                  executed_commands: prog.executed_commands,
                }
              : r,
          );
        });
        if (!foundInList) {
          refreshCore();
        }
        setDetail((prev) =>
          prev && prev.latest_run && prev.latest_run.id === prog.run_id
            ? {
                ...prev,
                latest_run: {
                  ...prev.latest_run,
                  status: prog.status || prev.latest_run.status,
                  progress_pct: prog.progress_pct,
                  current_step: prog.current_step,
                  total_steps: prog.total_steps,
                  step_title: prog.step_title,
                  step_detail: prog.step_detail,
                  executed_commands: prog.executed_commands,
                },
              }
            : prev,
        );
      } catch {
        // Ignore malformed SSE payload
      }
    };
    const onRobotError = () => {
      onEvent();
      api
        .listLogs({ level: 'error' })
        .then((errLogs) => {
          if (errLogs.length > 0) {
            setLiveRobotError(errLogs[0]);
            setDismissedErrorId(null);
          }
        })
        .catch(() => {});
      refreshHistoryRef.current();
    };
    es.onopen = () => {
      api.getHealth().then((h) => setHealth(h)).catch(() => {});
    };
    es.addEventListener('run_staged', onRunOrTipChange);
    es.addEventListener('run_started', onEvent);
    es.addEventListener('run_status', onRunOrTipChange);
    es.addEventListener('run_progress', onRunProgress);
    es.addEventListener('tips_updated', onTipsOnly);
    es.addEventListener('plate_updated', onTipsOnly);
    es.addEventListener('robot_error', onRobotError);
    es.addEventListener('batch_locked', onEvent);
    es.addEventListener('request_created', onEvent);
    es.addEventListener('robot_ip_updated', onEvent);
    return () => es.close();
  }, [refreshCore, refreshDetail]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      api
        .getHealth()
        .then((h) => setHealth(h))
        .catch(() => {
          setHealth((prev) =>
            prev ? { ...prev, ok: false, robot: { ...prev.robot, connected: false } } : prev,
          );
        });
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const allChecked = useMemo(
    () => CHECKLIST_ITEMS.every((item) => Boolean(checklist[item.key])),
    [checklist],
  );
  const qrAllChecked = useMemo(
    () => CHECKLIST_ITEMS.every((item) => Boolean(qrChecklist[item.key])),
    [qrChecklist],
  );

  const toggleAll = (
    current: boolean,
    setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
  ) => {
    const next: Record<string, boolean> = {};
    for (const item of CHECKLIST_ITEMS) next[item.key] = !current;
    setter(next);
  };

  const activeRun = useMemo(
    () =>
      recentRuns.find((r) =>
        ['running', 'paused', 'awaiting-recovery', 'idle', 'stop-requested'].includes(r.status),
      ) ?? null,
    [recentRuns],
  );

  // 1-second live elapsed clock + 5-second proxy-safe fallback sync while a run is active
  useEffect(() => {
    if (!activeRun) return;
    setNowMs(Date.now());
    let ticks = 0;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      ticks += 1;
      if (ticks % 5 === 0 && !document.hidden) {
        refreshCore();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeRun, refreshCore]);

  const latestFinishedRun = useMemo(() => {
    if (activeRun || recentRuns.length === 0) return null;
    const latest = recentRuns[0];
    if (!['succeeded', 'failed', 'stopped'].includes(latest.status)) return null;
    if (dismissedResultRunId === latest.id) return null;
    const refIso = latest.ended_at ?? latest.started_at;
    const endedTs = new Date(refIso).getTime();
    if (Number.isFinite(endedTs) && Date.now() - endedTs > 24 * 3600 * 1000) {
      return null;
    }
    return latest;
  }, [activeRun, recentRuns, dismissedResultRunId]);

  const dismissResultBanner = useCallback((runId: number) => {
    setDismissedResultRunId(runId);
    localStorage.setItem('opentrons_dismissed_result_run_id', String(runId));
  }, []);

  const isMockEnv = Boolean(
    meta?.robot_url.includes('mock') || meta?.robot_url.includes('localhost'),
  );

  // Handlers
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
      setErrorMsg(err instanceof Error ? err.message : '신청 실패');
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
      setNotice('현장 샘플을 추가했습니다.');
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
      setErrorMsg(err instanceof Error ? err.message : '샘플 수 변경 실패');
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
    if (!selectedBatchId || actionBusy) return;
    setErrorMsg(null);
    setActionBusy(true);
    try {
      await api.lockBatch(selectedBatchId, adminPin);
      setNotice('접수가 마감되고 96웰 자리가 배치되었습니다!');
      await refreshCore();
      await refreshDetail(selectedBatchId, true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '마감 실패 (담당자 PIN을 확인하세요)');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReopenBatch = async () => {
    if (!selectedBatchId || actionBusy) return;
    setErrorMsg(null);
    setActionBusy(true);
    try {
      await api.reopenBatch(selectedBatchId, adminPin);
      setNotice('접수를 다시 열었습니다.');
      await refreshCore();
      await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '마감 해제 실패');
    } finally {
      setActionBusy(false);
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

  const handleTriggerBatchRun = async () => {
    if (!selectedBatchId || runSubmitting) return;
    setErrorMsg(null);
    setRunFeedback(null);
    setRunSubmitting(true);
    try {
      localStorage.setItem('opentrons_last_operator', operatorName.trim());
      await api.triggerRun(
        selectedBatchId,
        {
          triggered_by: operatorName,
          checklist_snapshot: checklist,
          protocol_id: batchProtocolId,
          sample_count: runSampleCount,
          elution_volume_ul: runElutionUl,
          pm1_well: pm1Well,
          bead_well: beadWell,
          mock_outcome: isMockEnv ? mockOutcome : undefined,
        },
        adminPin,
      );
      const msg = isMockEnv
        ? `가상 로봇(mock-robot)에 프로토콜을 전송했습니다 (${runSampleCount}개 · 용출 ${runElutionUl} µL · PM1 ${pm1Well} · Bead ${beadWell} · 실행 대기 중). 상단 [로봇 시작] 버튼으로 테스트할 수 있습니다.`
        : `Opentrons Flex로 프로토콜 전송 완료! (${runSampleCount}개 · 용출 ${runElutionUl} µL · PM1 ${pm1Well} · Bead ${beadWell} · 아직 실행 안 됨). Flex 화면/앱에서 셋팅 확인 후 시작하세요.`;
      setNotice(msg);
      setRunFeedback({ kind: 'ok', text: msg });
      setLiveRobotError(null);
      await refreshCore();
      await refreshDetail(selectedBatchId);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '전송 실패';
      setErrorMsg(msg);
      setRunFeedback({ kind: 'err', text: `프로토콜 전송 실패: ${msg}` });
    } finally {
      setRunSubmitting(false);
    }
  };

  const handleTriggerQuickRun = async () => {
    if (runSubmitting) return;
    setErrorMsg(null);
    setRunFeedback(null);
    setRunSubmitting(true);
    try {
      localStorage.setItem('opentrons_last_operator', operatorName.trim());
      await api.triggerQuickRun(
        {
          assay_type: qrAssay,
          protocol_id: qrProtocolId,
          sample_count: qrSampleCount,
          elution_volume_ul: qrElutionUl,
          pm1_well: pm1Well,
          bead_well: beadWell,
          triggered_by: operatorName,
          checklist_snapshot: qrChecklist,
          mock_outcome: isMockEnv ? mockOutcome : undefined,
        },
        adminPin,
      );
      const msg = isMockEnv
        ? `가상 로봇(mock-robot)에 ${assayLabelKo(qrAssay)} 프로토콜을 전송했습니다 (${qrSampleCount}개 · 용출 ${qrElutionUl} µL · PM1 ${pm1Well} · Bead ${beadWell} · 실행 대기 중).`
        : `Opentrons Flex로 ${assayLabelKo(qrAssay)} 프로토콜 전송 완료! (${qrSampleCount}개 · 용출 ${qrElutionUl} µL · PM1 ${pm1Well} · Bead ${beadWell} · 아직 실행 안 됨). Flex 화면/앱에서 셋팅 확인 후 시작하세요.`;
      setNotice(msg);
      setRunFeedback({ kind: 'ok', text: msg });
      setLiveRobotError(null);
      await refreshCore();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '전송 실패';
      setErrorMsg(msg);
      setRunFeedback({ kind: 'err', text: `프로토콜 전송 실패: ${msg}` });
    } finally {
      setRunSubmitting(false);
    }
  };

  const handleTriggerStepTest = async (payload: {
    assay_type: AssayType;
    protocol_id: number;
    protocol_name: string;
    sample_count: number;
    elution_volume_ul: number;
    pm1_well: string;
    bead_well: string;
    start_step: number;
    end_step: number;
  }) => {
    if (runSubmitting) return;
    setErrorMsg(null);
    setRunFeedback(null);
    setRunSubmitting(true);
    try {
      localStorage.setItem('opentrons_last_operator', operatorName.trim());
      await api.triggerQuickRun(
        {
          assay_type: payload.assay_type,
          protocol_id: payload.protocol_id,
          sample_count: payload.sample_count,
          elution_volume_ul: payload.elution_volume_ul,
          pm1_well: payload.pm1_well,
          bead_well: payload.bead_well,
          triggered_by: operatorName,
          checklist_snapshot: { step_test_safety: true },
          start_step: payload.start_step,
          end_step: payload.end_step,
          mock_outcome: isMockEnv ? mockOutcome : undefined,
        },
        adminPin,
      );
      const rangeText =
        payload.start_step === payload.end_step
          ? `Step ${payload.start_step}`
          : `Step ${payload.start_step}~${payload.end_step}`;
      const msg = `${isMockEnv ? '가상 로봇(mock-robot)' : 'Opentrons Flex'}로 [단계 테스트 ${rangeText}] 전송 완료! (${payload.protocol_name} · ${payload.sample_count}개 샘플). 상단 [로봇 시작 (Play)] 또는 Flex 화면에서 바로 실행할 수 있습니다.`;
      setNotice(msg);
      setRunFeedback({ kind: 'ok', text: msg });
      setLiveRobotError(null);
      await refreshCore();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '단계 테스트 전송 실패';
      setErrorMsg(msg);
      setRunFeedback({ kind: 'err', text: `단계 테스트 전송 실패: ${msg}` });
    } finally {
      setRunSubmitting(false);
    }
  };

  const handleRunAction = async (runId: number, action: 'play' | 'pause' | 'stop') => {
    if (actionBusy) return;
    setErrorMsg(null);
    setActionBusy(true);
    try {
      await api.issueRunAction(runId, action, adminPin);
      const label = action === 'pause' ? '일시정지' : action === 'play' ? '재개' : '비상 중단';
      setNotice(`로봇에 "${label}" 명령을 보냈습니다.`);
      await refreshCore();
      if (selectedBatchId) await refreshDetail(selectedBatchId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '제어 명령 실패');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRegisterProtocol = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      await api.registerProtocol(
        {
          name: protoName,
          file_path: protoPath,
          batch_mode: protoMode,
          assay_type: protoAssay,
          vendor_kit: protoVendor,
        },
        adminPin,
      );
      setProtoName('');
      setProtoVendor('');
      setProtoPath('');
      setNotice('새 프로토콜을 등록했습니다!');
      await refreshHistory();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '프로토콜 등록 실패');
    }
  };

  const currentStep = useMemo(() => {
    if (!detail) return 1;
    if (detail.batch.status === 'open') return 1;
    if (detail.batch.status === 'locked' && !allChecked) return 2;
    return 3;
  }, [detail, allChecked]);

  const renderPinBar = () => (
    <div className={`pin-bar ${adminPin && !showPinInput ? 'unlocked' : ''}`}>
      {adminPin && !showPinInput ? (
        <>
          <strong style={{ color: '#166534' }}>담당자 모드 활성화됨 ✓</strong>
          <span style={{ color: '#475569' }}>
            로봇 실행 · 일시정지 · 마감 · 프로토콜 관리 기능을 사용할 수 있습니다.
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
          <strong>담당자 PIN</strong>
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
            오작동 방지용 담당자 번호입니다 (`.env`에서 변경 가능)
          </span>
        </>
      )}
    </div>
  );

  const renderRobotTargetBanner = () => (
    <div
      style={{
        marginBottom: 10,
        padding: '8px 12px',
        borderRadius: 8,
        fontSize: 12.5,
        background: isMockEnv ? '#fff7ed' : '#ecfdf5',
        border: `1px solid ${isMockEnv ? '#fdba74' : '#6ee7b7'}`,
        color: isMockEnv ? '#9a3412' : '#065f46',
      }}
    >
      {isMockEnv ? (
        <>
          <strong>연결 대상: 가상 테스트 로봇</strong> (
          <code>{meta?.robot_url ?? 'http://mock-robot:31950'}</code>) — 실물 Flex를 움직이려면{' '}
          <code>.env</code>의 <code>ROBOT_URL</code>에 Flex IP를 입력하세요.
        </>
      ) : (
        <>
          <strong>
            연결 대상: 실물 Opentrons Flex
            {health?.robot.info?.name ? ` (${health.robot.info.name})` : ''}
          </strong>{' '}
          (<code>{health?.robot_url ?? meta?.robot_url}</code>) ·{' '}
          {health?.robot.connected
            ? '연결 정상 (유동 IP 자동 추적 활성)'
            : '연결 끊김 · 같은 네트워크에서 유동 IP 자동 탐색 중...'}
        </>
      )}
    </div>
  );

  const renderRunFeedback = () =>
    runFeedback ? (
      <div
        style={{
          marginTop: 10,
          padding: '10px 12px',
          borderRadius: 8,
          fontSize: 13,
          background: runFeedback.kind === 'ok' ? '#ecfdf5' : '#fef2f2',
          border: `1px solid ${runFeedback.kind === 'ok' ? '#6ee7b7' : '#fca5a5'}`,
          color: runFeedback.kind === 'ok' ? '#065f46' : '#991b1b',
        }}
      >
        {runFeedback.text}
      </div>
    ) : null;

  return (
    <div className="app-shell">
      {/* #1 TOPMOST LIVE STATUS BAR: Active Run Progress (sticky) / Post-Run Completion Result / Idle Standby */}
      {activeRun ? (() => {
        const pct = Math.max(0, Math.min(100, activeRun.progress_pct ?? 0));
        const curStep = activeRun.current_step ?? 0;
        const totSteps = activeRun.total_steps ?? 0;
        const stageInfoList = getStageInfoList(activeRun);
        const stageLabels = getStageShortLabels(activeRun);
        const curStageInfo =
          curStep >= 1 && curStep <= stageInfoList.length ? stageInfoList[curStep - 1] : null;
        const displayStageTitle =
          curStep > 0 && totSteps > 0
            ? `Step ${curStep}/${totSteps} · ${activeRun.step_title || curStageInfo?.title || '실행 중'}`
            : activeRun.step_title || '장비 초기화 및 덱 준비 중';
        const displayStageDesc = curStageInfo
          ? curStageInfo.desc
          : activeRun.status === 'paused'
            ? '장비가 일시정지되어 사용자 확인(Resume)을 기다리고 있습니다.'
            : '로봇 호밍 및 피펫 초기화를 진행하고 있습니다. 잠시 후 1단계(펠릿 현탁)가 자동으로 시작됩니다.';
        const elapsedSec = Math.max(0, Math.floor((nowMs - new Date(activeRun.started_at).getTime()) / 1000));
        const estSec = estimateMiniprepDurationSec(activeRun);
        const cardVariant =
          activeRun.status === 'awaiting-recovery'
            ? 'recovery'
            : activeRun.status === 'idle'
              ? 'idle'
              : activeRun.status === 'paused'
                ? 'paused'
                : 'running';
        const isPauseWait =
          activeRun.status === 'paused' || Boolean(activeRun.step_detail?.startsWith('⏸'));

        return (
          <div className={`run-monitor-card ${cardVariant}`}>
            <div className="run-monitor-head">
              <div>
                <div className="run-monitor-title-row">
                  <span
                    className={`run-live-dot ${
                      activeRun.status === 'idle'
                        ? 'idle'
                        : activeRun.status === 'paused'
                          ? 'paused'
                          : ''
                    }`}
                  />
                  <strong>
                    {activeRun.status === 'idle'
                      ? `프로토콜 전송 완료 · 설정 확인 대기 (#${activeRun.id})`
                      : `실시간 로봇 진행 현황 (#${activeRun.id})`}
                  </strong>
                  <span className={`pill ${activeRun.status}`}>
                    {activeRun.status === 'idle' ? '실행 대기' : runStatusKo(activeRun.status)}
                  </span>
                  <span>
                    · {activeRun.run_mode === 'quick' ? '즉시 실행' : '예약 배치'} ·{' '}
                    <strong>{activeRun.protocol_name || assayLabelKo(activeRun.assay_type)}</strong> (
                    {activeRun.sample_count}개
                    {activeRun.elution_volume_ul ? ` · ${activeRun.elution_volume_ul} µL` : ''}) · 담당자:{' '}
                    {activeRun.triggered_by}
                  </span>
                </div>
              </div>
              <div className="btn-row">
                <button
                  className={activeRun.status === 'idle' ? 'btn btn-primary' : 'btn btn-warn'}
                  onClick={() =>
                    handleRunAction(activeRun.id, activeRun.status === 'running' ? 'pause' : 'play')
                  }
                >
                  {activeRun.status === 'idle'
                    ? '로봇 시작 (Play)'
                    : activeRun.status === 'running'
                      ? '일시정지'
                      : '다시 재개 (Resume)'}
                </button>
                <button
                  className="btn btn-danger"
                  onClick={() => handleRunAction(activeRun.id, 'stop')}
                >
                  {activeRun.status === 'idle' ? '전송 취소' : '비상 중단'}
                </button>
              </div>
            </div>

            {activeRun.status === 'idle' ? (
              <div className="run-live-detail-box" style={{ marginTop: 10 }}>
                <span>
                  Opentrons App 또는 Flex 터치스크린에서 덱 배치를 확인한 뒤, 장비에서 시작하거나 오른쪽{' '}
                  <strong>[로봇 시작 (Play)]</strong>을 누르면 실시간 진행률이 자동 연동됩니다.
                </span>
              </div>
            ) : (
              <>
                <div className="run-progress-summary">
                  <div className="run-progress-stage">{displayStageTitle}</div>
                  <div className="run-progress-metrics">
                    <span>경과 {formatDurationSec(elapsedSec)}</span>
                    {estSec ? <span>· 예상 약 {Math.round(estSec / 60)}분</span> : null}
                    {activeRun.executed_commands ? (
                      <span>· 명령 {activeRun.executed_commands}건 처리</span>
                    ) : null}
                    <span className="run-progress-pct">{pct}%</span>
                  </div>
                </div>

                <div className="run-live-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div
                    className={`run-live-progress-fill ${activeRun.status === 'paused' ? 'paused' : ''}`}
                    style={{ width: `${Math.max(2, pct)}%` }}
                  />
                </div>

                <div className={`run-live-detail-box ${isPauseWait ? 'pause-wait' : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ fontWeight: 600, color: '#0f172a' }}>{displayStageDesc}</span>
                    {activeRun.step_detail && (
                      <span style={{ fontSize: 12, color: isPauseWait ? '#92400e' : '#4338ca', fontWeight: 700 }}>
                        현재 동작: {activeRun.step_detail}
                      </span>
                    )}
                  </div>
                  {isPauseWait && (
                    <span style={{ fontSize: 12 }}>
                      확인 후 상단 <strong>[다시 재개]</strong> 또는 Flex 화면 Resume을 눌러주세요.
                    </span>
                  )}
                </div>

                {stageLabels.length > 0 && (
                  <div className="run-stage-stepper">
                    {stageLabels.map((label, idx) => {
                      const stepNum = idx + 1;
                      const stateCls =
                        curStep > stepNum ? 'done' : curStep === stepNum ? 'active' : '';
                      return (
                        <span key={label} className={`run-stage-pill ${stateCls}`}>
                          {curStep > stepNum ? '✓ ' : ''}
                          {label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })() : latestFinishedRun ? (() => {
        const isOk = latestFinishedRun.status === 'succeeded';
        const isStopped = latestFinishedRun.status === 'stopped';
        const startMs = new Date(latestFinishedRun.started_at).getTime();
        const endMs = latestFinishedRun.ended_at ? new Date(latestFinishedRun.ended_at).getTime() : startMs;
        const durationSec = Math.max(0, Math.round((endMs - startMs) / 1000));

        return (
          <div className={`run-result-card ${isOk ? 'succeeded' : isStopped ? 'stopped' : 'failed'}`}>
            <div className="run-result-head">
              <div>
                <div className="run-result-title">
                  {isOk
                    ? `✅ 실험 정상 완료! (#${latestFinishedRun.id} · ${latestFinishedRun.protocol_name || assayLabelKo(latestFinishedRun.assay_type)})`
                    : isStopped
                      ? `⏹ 수동 중단된 실행 (#${latestFinishedRun.id} · ${latestFinishedRun.protocol_name || assayLabelKo(latestFinishedRun.assay_type)})`
                      : `❌ 에러로 중단된 실행 (#${latestFinishedRun.id} · ${latestFinishedRun.protocol_name || assayLabelKo(latestFinishedRun.assay_type)})`}
                </div>
                <div style={{ fontSize: 12.5, color: '#475569', marginTop: 4 }}>
                  {latestFinishedRun.sample_count}개 샘플
                  {latestFinishedRun.elution_volume_ul ? ` · 용출 ${latestFinishedRun.elution_volume_ul} µL` : ''} · 담당자:{' '}
                  <strong>{latestFinishedRun.triggered_by}</strong> · 완료 시각:{' '}
                  {formatKstTime(latestFinishedRun.ended_at ?? latestFinishedRun.started_at)} · 총 소요{' '}
                  <strong>{formatDurationSec(durationSec)}</strong>
                </div>
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '6px 12px', fontSize: 12 }}
                  onClick={() => setTab('history')}
                >
                  실행 기록 보기
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '6px 12px', fontSize: 12 }}
                  onClick={() => dismissResultBanner(latestFinishedRun.id)}
                >
                  확인 · 닫기
                </button>
              </div>
            </div>

            {isOk ? (
              <div className="run-result-grid">
                <div className="run-result-item">
                  <div className="run-result-label">최종 정제 DNA 회수 위치</div>
                  <div className="run-result-value pickup">
                    {describeFinalTubePickupKo(latestFinishedRun)}
                  </div>
                </div>
                <div className="run-result-item">
                  <div className="run-result-label">자동 재고 반영 완료</div>
                  <div className="run-result-value">
                    {latestFinishedRun.assay_type === 'miniprep'
                      ? 'D2/A2 잔여 팁 및 C2 96 딥웰 재활용 맵 자동 업데이트됨'
                      : '실행 이력 DB 저장 완료'}
                  </div>
                </div>
                {latestFinishedRun.step_detail && (
                  <div className="run-result-item" style={{ gridColumn: '1 / -1' }}>
                    <div className="run-result-label">장비 최종 완료 보고</div>
                    <div className="run-result-value" style={{ fontWeight: 600, fontSize: 12.5 }}>
                      {latestFinishedRun.step_detail}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="run-result-grid">
                <div className="run-result-item">
                  <div className="run-result-label">중단 시점</div>
                  <div className="run-result-value">
                    {latestFinishedRun.total_steps && latestFinishedRun.current_step
                      ? `Step ${latestFinishedRun.current_step}/${latestFinishedRun.total_steps} (${latestFinishedRun.progress_pct ?? 0}%) · ${latestFinishedRun.step_title || ''}`
                      : `진행률 ${latestFinishedRun.progress_pct ?? 0}%`}
                  </div>
                </div>
                <div className="run-result-item">
                  <div className="run-result-label">재고 보호 안내</div>
                  <div className="run-result-value">
                    중단된 실행은 팁/C2 딥웰 재고가 자동 차감되지 않습니다. 실제 잔여 상태를 확인해 주세요.
                  </div>
                </div>
                {latestFinishedRun.error_summary && (
                  <div className="run-result-item" style={{ gridColumn: '1 / -1' }}>
                    <div className="run-result-label">에러 요약</div>
                    <div className="run-result-value" style={{ color: '#be123c' }}>
                      {latestFinishedRun.error_summary}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })() : (
        <div className="run-standby-strip">
          <span className={`run-standby-dot ${health?.robot.connected ? 'ok' : 'err'}`} />
          <strong>실시간 진행 모니터</strong>
          <span style={{ color: '#475569' }}>
            {health?.robot.connected
              ? '로봇 대기 중 · 실험을 시작하면 진행률(%)·단계(1~8)·남은 타이머가 화면 맨 위에 실시간 표시됩니다.'
              : '로봇 연결 대기 중 · 장비가 연결되고 실행되면 실시간 진행률이 여기에 표시됩니다.'}
          </span>
        </div>
      )}

      {newDeployInfo && (
        <div className="deploy-update-banner" role="status">
          <span>
            <strong>새 버전 자동 배포 완료</strong> (<code>{window.location.host}</code> · v
            <code>{newDeployInfo.commitHash}</code>
            {newDeployInfo.deployedAt
              ? ` · ${new Date(newDeployInfo.deployedAt).toLocaleString('ko-KR', {
                  timeZone: 'Asia/Seoul',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })} KST`
              : ''}
            )
            {newDeployInfo.commitMessage ? (
              <>
                {' '}
                · <strong>「{newDeployInfo.commitMessage}」</strong>
              </>
            ) : null}{' '}
            —{' '}
            {autoReloadSec !== null
              ? autoReloadPausedForTyping
                ? '입력 중인 내용이 보호됩니다 (입력 완료 5초 후 자동 전환 · 입력값 자동 복원).'
                : `${autoReloadSec}초 후 화면이 자동으로 최신 버전으로 전환됩니다 (입력값 유지).`
              : '최신 UI와 프로토콜이 서버에 반영되었습니다.'}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={() => saveDraftAndReload(newDeployInfo.key)}
            >
              지금 전환
            </button>
            {autoReloadSec !== null && (
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 9px', fontSize: 12 }}
                onClick={() => setAutoReloadSec(null)}
              >
                잠시 유지
              </button>
            )}
          </div>
        </div>
      )}

      <header className="topbar">
        <div className="brand-group">
          <div className="brand-logo-wrap">
            <img src="/ldm-logo.jpg?v=2" alt="LDM LAB Logo" className="brand-logo" />
          </div>
          <div>
            <h1>LDM LAB</h1>
            <div className="topbar-sub">
              <span>Opentrons Flex Automation</span>
            </div>
          </div>
        </div>

        <div className="status-pills">
          <span className={`status-chip ${health?.ok ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            서버 {health?.ok ? '정상' : '점검 필요'}
          </span>
          <span className={`status-chip ${health?.robot.connected ? 'ok' : 'err'}`}>
            <span className="status-dot" />
            로봇 {health?.robot.connected ? '연결됨' : '미연결'}
          </span>
          {health?.maintenance_mode && (
            <span className="status-chip warn">
              <span className="status-dot" />
              자동 배포 진행 중...
            </span>
          )}
          {health?.commit_hash && (() => {
            const repoBase = (meta?.github_repo_url || 'https://github.com/LDM-lab-KUmed/Opentrons').replace(/\/$/, '');
            const isRealCommit = health.commit_hash !== 'dev-local' && /^[0-9a-f]{6,40}$/i.test(health.commit_hash);
            const deployedMs = health.deployed_at ? Date.parse(health.deployed_at) : NaN;
            const isRecent = Number.isFinite(deployedMs) && Date.now() - deployedMs < 15 * 60 * 1000;
            const kstStr = Number.isFinite(deployedMs)
              ? new Date(deployedMs).toLocaleString('ko-KR', {
                  timeZone: 'Asia/Seoul',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : '';
            const commitMsg = (health.commit_message || meta?.commit_message || '').trim();
            const deployHost = window.location.host;
            const label = `배포 v${health.commit_hash}${kstStr ? ` · ${kstStr}` : ''}${isRecent ? ' (방금)' : ''}`;
            const tooltip = [
              `배포 주소: ${window.location.origin}`,
              `커밋: ${health.commit_hash}`,
              commitMsg ? `변경 내용: ${commitMsg}` : '',
              isRealCommit ? '클릭하면 GitHub 커밋 변경 내역 확인' : '',
            ]
              .filter(Boolean)
              .join('\n');
            const badgeBody = (
              <>
                <span className="status-dot" />
                <span>{label}</span>
                <span className="deploy-host">({deployHost})</span>
                {commitMsg && <span className="deploy-commit-msg">· {commitMsg}</span>}
              </>
            );
            return isRealCommit ? (
              <a
                href={`${repoBase}/commit/${health.commit_hash}`}
                target="_blank"
                rel="noreferrer"
                className={`status-chip deploy-chip ${isRecent ? 'ok' : ''}`}
                title={tooltip}
              >
                {badgeBody}
              </a>
            ) : (
              <span className="status-chip deploy-chip" title={tooltip}>
                {badgeBody}
              </span>
            );
          })()}
          {activeRun && (
            <span className="status-chip warn">
              <span className="status-dot" />
              {assayLabelKo(activeRun.assay_type)} {activeRun.status === 'idle' ? '실행 대기' : runStatusKo(activeRun.status)}
            </span>
          )}
        </div>
      </header>

      {/* Main Top Navigation */}
      <nav className="tabs" role="tablist">
        <button
          className={`tab-btn ${tab === 'reservation' ? 'active' : ''}`}
          onClick={() => setTab('reservation')}
        >
          예약 배치
        </button>
        <button
          className={`tab-btn ${tab === 'quickrun' ? 'active' : ''}`}
          onClick={() => setTab('quickrun')}
        >
          즉시 전송
        </button>
        <button
          className={`tab-btn ${tab === 'steptest' ? 'active' : ''}`}
          onClick={() => setTab('steptest')}
        >
          단계 테스트
        </button>
        <button
          className={`tab-btn ${tab === 'guide' ? 'active' : ''}`}
          onClick={() => setTab('guide')}
        >
          덱 배치 & 가이드
        </button>
        <button
          className={`tab-btn ${tab === 'history' ? 'active' : ''}`}
          onClick={() => setTab('history')}
        >
          기록 · 프로토콜
        </button>
      </nav>

      {errorMsg && <div className="banner error">{errorMsg}</div>}
      {notice && <div className="banner info">{notice}</div>}

      {/* Global Visual Robot Error Alert (with SVG diagram + step-by-step Korean guide) */}
      {liveRobotError && liveRobotError.id !== dismissedErrorId && (
        <div style={{ marginBottom: 14 }}>
          <VisualErrorCard
            errorCode={liveRobotError.error_code}
            errorType={liveRobotError.error_type}
            detail={liveRobotError.detail}
            timestamp={liveRobotError.created_at}
            runId={liveRobotError.run_id}
            rawPayload={liveRobotError.raw_payload}
            onDismiss={() => setDismissedErrorId(liveRobotError.id)}
          />
        </div>
      )}
      {!liveRobotError && activeRun?.error_summary && (
        <div style={{ marginBottom: 14 }}>
          <VisualErrorCard
            errorCode={activeRun.error_summary.match(/\[([^\]]+)\]/)?.[1] ?? null}
            errorType={activeRun.status}
            detail={activeRun.error_summary}
            runId={activeRun.id}
          />
        </div>
      )}

      {/* ==================== TAB 1: RESERVATION BATCH (MORNING / AFTERNOON) ==================== */}
      {tab === 'reservation' && (
        <>
          <div className="sub-switch">
            <button
              type="button"
              className={`sub-switch-btn ${resSubTab === 'apply' ? 'active' : ''}`}
              onClick={() => setResSubTab('apply')}
            >
              랩원 신청하기
            </button>
            <button
              type="button"
              className={`sub-switch-btn ${resSubTab === 'operate' ? 'active' : ''}`}
              onClick={() => setResSubTab('operate')}
            >
              담당자 자리 배치 & 실행
            </button>
          </div>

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

          {/* SUB-TAB 1A: LAB MEMBER APPLY */}
          {resSubTab === 'apply' && detail && (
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
                        onChange={(e) =>
                          setReqCount(Math.max(1, Math.min(96, Number(e.target.value) || 1)))
                        }
                        style={{ width: 88, textAlign: 'center', fontWeight: 800 }}
                      />
                      <button
                        type="button"
                        className="counter-btn"
                        onClick={() => setReqCount((c) => Math.min(96, c + 1))}
                      >
                        +
                      </button>
                      <span style={{ fontSize: 13, color: '#64748b' }}>개</span>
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
                        <label>샘플 이름 접두어</label>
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
                    마감 전까지 내 샘플 수 바로 수정 가능
                  </span>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>이름</th>
                        <th>샘플 수</th>
                        <th>상태</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.requests.filter((r) => r.status !== 'cancelled').length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 28 }}>
                            아직 신청자가 없습니다.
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
                                  <span className={`pill ${r.status}`}>
                                    {requestStatusKo(r.status)}
                                  </span>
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

          {/* SUB-TAB 1B: OPERATOR 3-STEP BATCH FLOW */}
          {resSubTab === 'operate' && detail && (
            <>
              {renderPinBar()}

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
                  <span>키트 선택 & 오픈트론 실행</span>
                </div>
              </div>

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
                        <th>관리</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.requests.filter((r) => r.status !== 'cancelled').length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ color: '#64748b', textAlign: 'center', padding: 18 }}>
                            접수된 샘플이 없습니다.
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
                                <span className={`pill ${r.status}`}>
                                  {requestStatusKo(r.status)}
                                </span>
                              </td>
                              <td className="btn-row">
                                {detail.batch.status === 'open' && r.status === 'deferred' && (
                                  <button
                                    className="btn"
                                    onClick={() => handleRequestStatus(r.id, 'queued')}
                                  >
                                    이번 배치 포함
                                  </button>
                                )}
                                {detail.batch.status === 'open' && r.status === 'queued' && (
                                  <button
                                    className="btn"
                                    onClick={() => handleRequestStatus(r.id, 'deferred')}
                                  >
                                    다음 배치로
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
                      onChange={(e) =>
                        setQuickAddCount(Math.max(1, Math.min(96, Number(e.target.value) || 1)))
                      }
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
                      빈칸 규칙:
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
                      disabled={detail.batch.status !== 'locked' && detail.batch.status !== 'failed'}
                      onClick={handleReopenBatch}
                    >
                      ← 샘플 수 다시 수정하기 (마감 해제)
                    </button>
                  )}
                </div>
              </div>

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
                  <div style={{ color: '#64748b', fontSize: 13.5, padding: '16px 4px' }}>
                    위에서 <strong>[접수 마감하고 96웰 자리 배치하기]</strong>를 누르면 도면이 생성됩니다.
                  </div>
                ) : (
                  <PlateMap96 wells={detail.wells} />
                )}
              </div>

              {/* STEP 3: Kit, Sample Count & Elution Config -> Apply to update Deck below */}
              <div className="card">
                <div className="card-header">
                  <h2>STEP 3. 미니프렙 키트 · 샘플 수 · 용출량 설정</h2>
                  <span style={{ fontSize: 12.5, color: '#64748b' }}>
                    샘플 수와 용출량을 고른 뒤 <strong>[반영하기]</strong>를 누르면 아래 덱 배치도·시약량이 바로 업데이트됩니다
                  </span>
                </div>

                <div className="run-config-box" style={{ marginBottom: 0 }}>
                  <div className="grid-2" style={{ gap: 16 }}>
                    <div>
                      <div className="form-row">
                        <label>사용할 미니프렙 키트</label>
                        <select
                          value={batchProtocolId ?? ''}
                          onChange={(e) =>
                            setBatchProtocolId(e.target.value ? Number(e.target.value) : undefined)
                          }
                        >
                          <option value="">기본 연결 프로토콜 (자동 선택)</option>
                          {miniprepProtocols.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.file_path})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="form-row" style={{ marginBottom: 0 }}>
                        <label>용출 버퍼 양 (DW / EA · µL)</label>
                        <div className="quick-counts" style={{ marginBottom: 0 }}>
                          {[15, 30, 50, 100].map((v) => (
                            <button
                              key={v}
                              type="button"
                              className={`chip-btn ${runElutionUl === v ? 'active' : ''}`}
                              onClick={() => setRunElutionUl(v)}
                            >
                              {v} µL
                            </button>
                          ))}
                          <input
                            type="number"
                            min={15}
                            max={100}
                            value={runElutionUl}
                            onChange={(e) =>
                              setRunElutionUl(Math.max(15, Math.min(100, Number(e.target.value) || 30)))
                            }
                            style={{ width: 76, textAlign: 'center', fontWeight: 700 }}
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="form-row" style={{ marginBottom: 0 }}>
                        <label>실행 샘플 수 · 1~32개 전체 선택 (배정됨: {detail.batch.total_samples}개)</label>
                        {detail.batch.total_samples > 32 && (
                          <div className="banner warn" style={{ marginBottom: 8, fontSize: 12.5 }}>
                            배정된 샘플({detail.batch.total_samples}개)이 Miniprep 1회 최대 용량(32개)을 초과합니다. 32개 이하로 나누어 2회 실행해 주세요.
                          </div>
                        )}
                        <div className="sample-count-grid">
                          {ALL_SAMPLE_COUNTS.map((n) => (
                            <button
                              key={n}
                              type="button"
                              className={`chip-btn ${runSampleCount === n ? 'active' : ''}`}
                              onClick={() => setRunSampleCount(n)}
                            >
                              {n}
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
                            max={32}
                            value={runSampleCount}
                            onChange={(e) =>
                              setRunSampleCount(
                                Math.max(1, Math.min(32, Number(e.target.value) || 1)),
                              )
                            }
                            style={{ width: 84, textAlign: 'center', fontWeight: 800 }}
                          />
                          <button
                            type="button"
                            className="counter-btn"
                            onClick={() => setRunSampleCount((c) => Math.min(32, c + 1))}
                          >
                            +
                          </button>
                          <span style={{ fontSize: 12.5, color: '#0369a1', fontWeight: 700 }}>
                            {describePipettePlan(runSampleCount)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const draftKit = resolveGuideKitKey(
                      'miniprep',
                      miniprepProtocols.find((p) => p.id === batchProtocolId)?.file_path,
                      miniprepProtocols.find((p) => p.id === batchProtocolId)?.name,
                    );
                    const draftElu =
                      runElutionUl > 0
                        ? runElutionUl
                        : detail.batch.mode === 'MORNING_OV'
                          ? 30
                          : 15;
                    const isDirty =
                      appliedBatchGuide.kitKey !== draftKit ||
                      appliedBatchGuide.sampleCount !== runSampleCount ||
                      appliedBatchGuide.elutionUl !== draftElu;
                    return (
                      <div className="apply-bar">
                        <button
                          type="button"
                          className={`btn ${isDirty ? 'btn-primary' : 'btn-success'}`}
                          style={{ padding: '10px 18px', fontSize: 14 }}
                          onClick={() => {
                            setAppliedBatchGuide({
                              kitKey: draftKit,
                              sampleCount: runSampleCount,
                              elutionUl: draftElu,
                            });
                            setShowBatchDeckGuide(true);
                            triggerDeckScrollAndFlash('batch');
                          }}
                        >
                          {isDirty
                            ? `반영하기 → 아래 덱 배치도 업데이트 (${runSampleCount}개 · ${draftElu} µL)`
                            : `반영됨 ✓ (${appliedBatchGuide.sampleCount}개 · ${appliedBatchGuide.elutionUl} µL) · 덱 배치도 보기 ↓`}
                        </button>
                        {isDirty && (
                          <span className="apply-hint">
                            설정이 변경되었습니다. [반영하기]를 눌러 아래 덱 배치도와 시약량을 업데이트하세요.
                          </span>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* STEP 4: Deck Setup Guide (immediately below settings, auto-scrolled on Apply) */}
              <div
                ref={batchDeckRef}
                className={`card ${deckFlash === 'batch' ? 'deck-card-flash' : ''}`}
              >
                <div className="card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h2>STEP 4. 실행 전 덱 배치도 & 시약량 확인</h2>
                    <span className="applied-pill">
                      반영 기준: {appliedBatchGuide.sampleCount}개 · 용출 {appliedBatchGuide.elutionUl} µL
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowBatchDeckGuide((v) => !v)}
                  >
                    {showBatchDeckGuide ? '배치도 접기' : '배치도 · 프로토콜 펼치기'}
                  </button>
                </div>
                {showBatchDeckGuide && (
                  <DeckSetupGuide
                    kitKey={appliedBatchGuide.kitKey}
                    sampleCount={appliedBatchGuide.sampleCount}
                    elutionVolumeUl={appliedBatchGuide.elutionUl}
                    adminPin={adminPin}
                    refreshKey={tipRefreshKey}
                    pm1Well={pm1Well}
                    beadWell={beadWell}
                    onChangePm1Well={setPm1Well}
                    onChangeBeadWell={setBeadWell}
                  />
                )}
              </div>

              {/* STEP 5: Pre-Run Checklist & Launch */}
              <div className="card">
                <div className="card-header">
                  <h2>STEP 5. 준비 확인 체크리스트 & 오픈트론 시작</h2>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => toggleAll(allChecked, setChecklist)}
                  >
                    {allChecked ? '체크 모두 해제' : '준비 항목 전체 확인 ✓'}
                  </button>
                </div>

                <div className="grid-2">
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
                                setChecklist((prev) => ({
                                  ...prev,
                                  [item.key]: e.target.checked,
                                }))
                              }
                            />
                            <span>{item.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="form-row">
                      <label>실행 담당자 이름 *</label>
                      <input
                        value={operatorName}
                        onChange={(e) => setOperatorName(e.target.value)}
                        placeholder="담당자 성함"
                      />
                    </div>

                    {renderRobotTargetBanner()}

                    {(() => {
                      const reasons: string[] = [];
                      if (detail.batch.status !== 'locked' && detail.batch.status !== 'failed') {
                        reasons.push('먼저 1단계에서 [접수 마감 & 자리 배정]을 눌러주세요');
                      }
                      if (!operatorName.trim()) reasons.push('실행 담당자 이름을 입력해 주세요');
                      const unchecked = CHECKLIST_ITEMS.filter((i) => !checklist[i.key]).length;
                      if (unchecked > 0) reasons.push(`체크리스트 ${unchecked}개 미체크`);
                      if (activeRun) reasons.push('이미 실행 중인 오픈트론 작업이 있습니다');
                      return (
                        <>
                          <button
                            className="btn btn-primary"
                            style={{ width: '100%', padding: '13px 18px', fontSize: 15 }}
                            disabled={runSubmitting || reasons.length > 0}
                            onClick={handleTriggerBatchRun}
                          >
                            {runSubmitting
                              ? '오픈트론으로 전송 중...'
                              : `오픈트론으로 프로토콜 전송 (${runSampleCount}개 · 용출 ${runElutionUl} µL)`}
                          </button>
                          {reasons.length > 0 && (
                            <div style={{ marginTop: 8, fontSize: 12.5, color: '#b45309' }}>
                              실행 버튼이 비활성화된 이유: {reasons.join(' · ')}
                            </div>
                          )}
                          {renderRunFeedback()}
                        </>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== TAB 2: QUICK RUN (DIRECT LAUNCH BY ASSAY & SAMPLE COUNT) ==================== */}
      {tab === 'quickrun' && (
        <>
          {renderPinBar()}

          {/* STEP 1: Assay, Kit, Sample Count & Elution Config -> Apply to update Deck below */}
          <div className="card">
            <div className="card-header">
              <h2>STEP 1. 실험 · 키트 · 샘플 수 설정</h2>
              <span style={{ fontSize: 12.5, color: '#64748b' }}>
                실험과 샘플 수를 고른 뒤 <strong>[반영하기]</strong>를 누르면 아래 덱 배치도·시약량이 바로 업데이트됩니다
              </span>
            </div>

            <div className="assay-grid">
              {ASSAY_META.map((a) => {
                const count = protocols.filter(
                  (p) => p.assay_type === a.key && p.is_active,
                ).length;
                return (
                  <button
                    key={a.key}
                    type="button"
                    className={`assay-card ${qrAssay === a.key ? 'selected' : ''}`}
                    onClick={() => setQrAssay(a.key)}
                  >
                    <div className="assay-card-title">
                      <span>{a.title}</span>
                      <span className={`pill ${count > 0 ? 'open' : ''}`}>
                        {count > 0 ? '실행 가능' : '프로토콜 대기'}
                      </span>
                    </div>
                    <div className="assay-card-desc">{a.shortDesc}</div>
                  </button>
                );
              })}
            </div>

            <div className="run-config-title" style={{ marginTop: 14 }}>
              키트 / 프로토콜 선택
            </div>
            {qrMatchingProtocols.length === 0 ? (
              <div className="banner warn" style={{ marginBottom: 12 }}>
                <span>
                  <strong>{assayLabelKo(qrAssay)}</strong> 프로토콜(.py)이 아직 등록되지 않았습니다.
                  {isMockEnv
                    ? ' (현재 가상 로봇 테스트 모드에서는 테스트 실행이 가능합니다)'
                    : ' 탭 4에서 .py 파일을 등록해 주세요.'}
                </span>
              </div>
            ) : (
              <div className="kit-list" style={{ marginBottom: 14 }}>
                {qrMatchingProtocols.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`kit-card ${qrProtocolId === p.id ? 'selected' : ''}`}
                    onClick={() => setQrProtocolId(p.id)}
                  >
                    <div className="kit-card-name">{p.name}</div>
                    <div className="kit-card-sub">
                      {p.vendor_kit || assayLabelKo(p.assay_type)} · <code>{p.file_path}</code>
                    </div>
                  </button>
                ))}
              </div>
            )}

            <div className="run-config-box" style={{ marginBottom: 0 }}>
              <div className="grid-2" style={{ gap: 16 }}>
                <div className="form-row" style={{ marginBottom: 0 }}>
                  <label>샘플 개수 (1~32개 전체 선택 · 8개=1열 기준)</label>
                  <div className="sample-count-grid">
                    {ALL_SAMPLE_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`chip-btn ${qrSampleCount === n ? 'active' : ''}`}
                        onClick={() => setQrSampleCount(n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <div className="counter-group">
                    <button
                      type="button"
                      className="counter-btn"
                      onClick={() => setQrSampleCount((c) => Math.max(1, c - 1))}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={32}
                      value={qrSampleCount}
                      onChange={(e) =>
                        setQrSampleCount(Math.max(1, Math.min(32, Number(e.target.value) || 1)))
                      }
                      style={{ width: 84, textAlign: 'center', fontWeight: 800 }}
                    />
                    <button
                      type="button"
                      className="counter-btn"
                      onClick={() => setQrSampleCount((c) => Math.min(32, c + 1))}
                    >
                      +
                    </button>
                    <span style={{ fontSize: 12.5, color: '#0369a1', fontWeight: 700 }}>
                      {describePipettePlan(qrSampleCount)}
                    </span>
                  </div>
                </div>

                <div className="form-row" style={{ marginBottom: 0 }}>
                  <label>용출 버퍼 양 (DW / EA · µL)</label>
                  <div className="quick-counts" style={{ marginBottom: 10 }}>
                    {[15, 30, 50, 100].map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={`chip-btn ${qrElutionUl === v ? 'active' : ''}`}
                        onClick={() => setQrElutionUl(v)}
                      >
                        {v} µL
                      </button>
                    ))}
                    <input
                      type="number"
                      min={15}
                      max={100}
                      value={qrElutionUl}
                      onChange={(e) =>
                        setQrElutionUl(Math.max(15, Math.min(100, Number(e.target.value) || 30)))
                      }
                      style={{ width: 76, textAlign: 'center', fontWeight: 700 }}
                    />
                  </div>

                  {(() => {
                    const draftKit = resolveGuideKitKey(
                      qrAssay,
                      qrMatchingProtocols.find((p) => p.id === qrProtocolId)?.file_path,
                      qrMatchingProtocols.find((p) => p.id === qrProtocolId)?.name,
                    );
                    const isDirty =
                      appliedQrGuide.kitKey !== draftKit ||
                      appliedQrGuide.sampleCount !== qrSampleCount ||
                      appliedQrGuide.elutionUl !== qrElutionUl;
                    return (
                      <div className="apply-bar" style={{ marginTop: 10 }}>
                        <button
                          type="button"
                          className={`btn ${isDirty ? 'btn-primary' : 'btn-success'}`}
                          style={{ padding: '10px 18px', fontSize: 14 }}
                          onClick={() => {
                            setAppliedQrGuide({
                              kitKey: draftKit,
                              sampleCount: qrSampleCount,
                              elutionUl: qrElutionUl,
                            });
                            setShowQuickDeckGuide(true);
                            triggerDeckScrollAndFlash('quick');
                          }}
                        >
                          {isDirty
                            ? `반영하기 → 아래 덱 배치도 업데이트 (${qrSampleCount}개 · ${qrElutionUl} µL)`
                            : `반영됨 ✓ (${appliedQrGuide.sampleCount}개 · ${appliedQrGuide.elutionUl} µL) · 덱 배치도 보기 ↓`}
                        </button>
                        {isDirty && (
                          <span className="apply-hint">
                            설정이 변경되었습니다. [반영하기]를 눌러 아래 덱 배치도와 시약량을 업데이트하세요.
                          </span>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>

          {/* STEP 2: Deck Setup Guide (immediately below settings, auto-scrolled on Apply) */}
          <div
            ref={quickDeckRef}
            className={`card ${deckFlash === 'quick' ? 'deck-card-flash' : ''}`}
          >
            <div className="card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2>STEP 2. 실행 전 덱 배치도 · 시약량 · 프로토콜 확인</h2>
                <span className="applied-pill">
                  반영 기준: {appliedQrGuide.sampleCount}개 · 용출 {appliedQrGuide.elutionUl} µL
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setShowQuickDeckGuide((v) => !v)}
              >
                {showQuickDeckGuide ? '배치도 접기' : '배치도 · 프로토콜 펼치기'}
              </button>
            </div>
            {showQuickDeckGuide && (
              <DeckSetupGuide
                kitKey={appliedQrGuide.kitKey}
                sampleCount={appliedQrGuide.sampleCount}
                elutionVolumeUl={appliedQrGuide.elutionUl}
                adminPin={adminPin}
                refreshKey={tipRefreshKey}
                pm1Well={pm1Well}
                beadWell={beadWell}
                onChangePm1Well={setPm1Well}
                onChangeBeadWell={setBeadWell}
              />
            )}
          </div>

          {/* STEP 3: Pre-Run Checklist & Launch */}
          <div className="card">
            <div className="card-header">
              <h2>STEP 3. 준비 확인 체크리스트 & 바로 실행</h2>
              <button
                type="button"
                className="btn"
                onClick={() => toggleAll(qrAllChecked, setQrChecklist)}
              >
                {qrAllChecked ? '체크 모두 해제' : '준비 항목 전체 확인 ✓'}
              </button>
            </div>

            <div className="grid-2">
              <div>
                <div className="checklist" style={{ marginTop: 0 }}>
                  {CHECKLIST_ITEMS.map((item) => {
                    const checked = Boolean(qrChecklist[item.key]);
                    return (
                      <label
                        key={item.key}
                        className={`checklist-item ${checked ? 'checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setQrChecklist((prev) => ({ ...prev, [item.key]: e.target.checked }))
                          }
                        />
                        <span>{item.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="form-row">
                  <label>실행 담당자 이름 *</label>
                  <input
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    placeholder="담당자 성함"
                  />
                </div>

                {isMockEnv && (
                  <div className="form-row">
                    <label>가상 로봇 테스트 시나리오</label>
                    <select value={mockOutcome} onChange={(e) => setMockOutcome(e.target.value)}>
                      <option value="succeed">정상 완료 테스트</option>
                      <option value="fail">중간 에러 발생 테스트 (3003 · 팁 장착 실패)</option>
                      <option value="awaiting_recovery">현장 확인 대기 테스트 (2017 · 시약 부족)</option>
                    </select>
                  </div>
                )}

                {renderRobotTargetBanner()}

                {(() => {
                  const reasons: string[] = [];
                  if (!operatorName.trim()) reasons.push('실행 담당자 이름을 입력해 주세요');
                  const unchecked = CHECKLIST_ITEMS.filter((i) => !qrChecklist[i.key]).length;
                  if (unchecked > 0) reasons.push(`체크리스트 ${unchecked}개 미체크`);
                  if (activeRun) reasons.push('이미 실행 중인 오픈트론 작업이 있습니다');
                  return (
                    <>
                      <button
                        className="btn btn-primary"
                        style={{ width: '100%', padding: '14px 18px', fontSize: 15 }}
                        disabled={runSubmitting || reasons.length > 0}
                        onClick={handleTriggerQuickRun}
                      >
                        {runSubmitting
                          ? '오픈트론으로 전송 중...'
                          : `오픈트론으로 ${assayLabelKo(qrAssay)} 전송 (${qrSampleCount}개 · 용출 ${qrElutionUl} µL)`}
                      </button>
                      {reasons.length > 0 && (
                        <div style={{ marginTop: 8, fontSize: 12.5, color: '#b45309' }}>
                          실행 버튼이 비활성화된 이유: {reasons.join(' · ')}
                        </div>
                      )}
                      {renderRunFeedback()}
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        </>
      )}

      {/* ==================== TAB 3: VISUAL DECK SETUP & PROTOCOL GUIDE ==================== */}
      {tab === 'guide' && (
        <div className="card">
          <div className="card-header">
            <h2>덱 배치도 · 시약 분주량 · 한글 프로토콜 안내</h2>
            <span style={{ fontSize: 12.5, color: '#64748b' }}>
              키트와 샘플 수를 고르면 필요한 시약량(mL)과 덱 배치가 자동으로 계산됩니다
            </span>
          </div>

          <div className="run-config-box" style={{ marginBottom: 18 }}>
            <div className="btn-row" style={{ justifyContent: 'space-between' }}>
              <div className="btn-row">
                <strong style={{ fontSize: 13 }}>키트 / 실험:</strong>
                <div className="quick-counts" style={{ marginBottom: 0 }}>
                  {(
                    [
                      ['maglisto', '바이오니아 MagListo (v27)'],
                      ['dabead', '바이오팩트 DaBead (v1)'],
                      ['pcr', 'PCR 정제'],
                      ['gel', 'Gel 정제'],
                      ['midiprep', 'Midiprep'],
                    ] as Array<[GuideKitKey, string]>
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={`chip-btn ${guideKit === k ? 'active' : ''}`}
                      onClick={() => setGuideKit(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>
                    샘플 수 (1~32개 전체 선택 · {guideSamples}개 선택됨)
                  </strong>
                  <div className="sample-count-grid" style={{ marginBottom: 0 }}>
                    {ALL_SAMPLE_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`chip-btn ${guideSamples === n ? 'active' : ''}`}
                        onClick={() => setGuideSamples(n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="btn-row">
                  <strong style={{ fontSize: 13 }}>용출:</strong>
                  {[15, 30, 50, 100].map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`chip-btn ${guideElution === v ? 'active' : ''}`}
                      onClick={() => setGuideElution(v)}
                    >
                      {v} µL
                    </button>
                  ))}
                  {(() => {
                    const isDirty =
                      appliedGuide.kitKey !== guideKit ||
                      appliedGuide.sampleCount !== guideSamples ||
                      appliedGuide.elutionUl !== guideElution;
                    return (
                      <button
                        type="button"
                        className={`btn ${isDirty ? 'btn-primary' : 'btn-success'}`}
                        style={{ marginLeft: 8, padding: '8px 16px' }}
                        onClick={() => {
                          setAppliedGuide({
                            kitKey: guideKit,
                            sampleCount: guideSamples,
                            elutionUl: guideElution,
                          });
                          triggerDeckScrollAndFlash('guide');
                        }}
                      >
                        {isDirty
                          ? `반영하기 → 덱 배치도 업데이트 (${guideSamples}개 · ${guideElution} µL)`
                          : `반영됨 ✓ (${appliedGuide.sampleCount}개 · ${appliedGuide.elutionUl} µL)`}
                      </button>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>

          <div
            ref={guideDeckRef}
            className={deckFlash === 'guide' ? 'deck-card-flash' : ''}
            style={{ borderRadius: 12 }}
          >
            <DeckSetupGuide
              kitKey={appliedGuide.kitKey}
              sampleCount={appliedGuide.sampleCount}
              elutionVolumeUl={appliedGuide.elutionUl}
              adminPin={adminPin}
              refreshKey={tipRefreshKey}
              pm1Well={pm1Well}
              beadWell={beadWell}
              onChangePm1Well={setPm1Well}
              onChangeBeadWell={setBeadWell}
            />
          </div>
        </div>
      )}

      {/* ==================== TAB 4: HISTORY, CSV, PROTOCOLS ==================== */}
      {tab === 'history' && (
        <>
          {renderPinBar()}

          <div className="card">
            <div className="card-header">
              <h2>최근 로봇 실행 이력 (예약 배치 + 즉시 실행)</h2>
              {meta?.rollback_workflow_url && (
                <a
                  href={meta.rollback_workflow_url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn"
                  style={{ textDecoration: 'none' }}
                >
                  GitHub 롤백 페이지 열기 ↗
                </a>
              )}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>시각</th>
                    <th>방식</th>
                    <th>실험 / 프로토콜</th>
                    <th>샘플 수</th>
                    <th>담당자</th>
                    <th>진행률 · 소요</th>
                    <th>상태</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ color: '#64748b', textAlign: 'center', padding: 20 }}>
                        아직 실행 기록이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    recentRuns.map((r) => {
                      const pct = r.status === 'succeeded' ? 100 : (r.progress_pct ?? 0);
                      const durSec = r.ended_at
                        ? Math.max(0, Math.round((new Date(r.ended_at).getTime() - new Date(r.started_at).getTime()) / 1000))
                        : null;
                      return (
                        <tr key={r.id}>
                          <td>{formatKstTime(r.started_at)}</td>
                          <td>
                            <span className="pill">
                              {r.run_mode === 'quick' ? '즉시 실행' : '예약 배치'}
                            </span>
                          </td>
                          <td>
                            <strong>{r.protocol_name || assayLabelKo(r.assay_type)}</strong>
                            {r.step_title && r.status !== 'succeeded' ? (
                              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                                {r.total_steps && r.current_step ? `Step ${r.current_step}/${r.total_steps} · ` : ''}
                                {r.step_title}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            {r.sample_count}개
                            {r.elution_volume_ul ? (
                              <span style={{ color: '#64748b', fontSize: 12 }}> · {r.elution_volume_ul} µL</span>
                            ) : null}
                          </td>
                          <td>{r.triggered_by}</td>
                          <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                            <strong>{pct}%</strong>
                            {durSec !== null ? (
                              <span style={{ color: '#64748b' }}> · {formatDurationSec(durSec)}</span>
                            ) : null}
                          </td>
                          <td>
                            <span className={`pill ${r.status}`}>{runStatusKo(r.status)}</span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-header">
                <h2>과거 예약 배치 & CSV 다운로드</h2>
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
                <h2>실험별 프로토콜 등록 & 관리</h2>
              </div>
              <form onSubmit={handleRegisterProtocol} style={{ marginBottom: 16 }}>
                <div className="form-row">
                  <label>실험 종류</label>
                  <select
                    value={protoAssay}
                    onChange={(e) => setProtoAssay(e.target.value as AssayType)}
                  >
                    <option value="miniprep">Miniprep</option>
                    <option value="pcr_purification">PCR Purification</option>
                    <option value="gel_purification">Gel Purification</option>
                    <option value="midiprep">Midiprep</option>
                  </select>
                </div>
                <div className="form-row">
                  <label>프로토콜 이름</label>
                  <input
                    required
                    value={protoName}
                    onChange={(e) => setProtoName(e.target.value)}
                    placeholder="예: 바이오팩트 DaBead Miniprep v1"
                  />
                </div>
                <div className="form-row">
                  <label>키트 / 제조사 (선택)</label>
                  <input
                    value={protoVendor}
                    onChange={(e) => setProtoVendor(e.target.value)}
                    placeholder="예: BioFACT DaBead"
                  />
                </div>
                <div className="form-row">
                  <label>protocols/ 폴더 파일명</label>
                  <input
                    required
                    value={protoPath}
                    onChange={(e) => setProtoPath(e.target.value)}
                    placeholder="예: dabead_miniprep_flex_v1.py"
                  />
                </div>
                <div className="form-row">
                  <label>적용 모드</label>
                  <select
                    value={protoMode}
                    onChange={(e) => setProtoMode(e.target.value as ProtocolBatchMode)}
                  >
                    <option value="ANY">즉시 실행 / 공용 (ANY)</option>
                    <option value="MORNING_OV">오전 예약 배치 전용</option>
                    <option value="AFTERNOON_FAST">오후 예약 배치 전용</option>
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
                      <th>실험</th>
                      <th>이름</th>
                      <th>.py 파일 연동</th>
                      <th>모드</th>
                    </tr>
                  </thead>
                  <tbody>
                    {protocols.map((p) => {
                      const linked = protocolFiles.some((f) => f.file_path === p.file_path);
                      return (
                        <tr key={p.id}>
                          <td>
                            <span className="pill">{assayLabelKo(p.assay_type)}</span>
                          </td>
                          <td>{p.name}</td>
                          <td>
                            <code>{p.file_path}</code>{' '}
                            <span className={`pill ${linked ? 'open' : 'err'}`}>
                              {linked ? '✓ 연결됨' : '파일 없음'}
                            </span>{' '}
                            {linked && (
                              <button
                                type="button"
                                className="btn"
                                style={{ padding: '3px 8px', fontSize: 11.5 }}
                                onClick={() => handleViewPyFile(p.file_path)}
                              >
                                코드 보기
                              </button>
                            )}
                          </td>
                          <td>
                            {p.batch_mode === 'ANY'
                              ? '공용'
                              : p.batch_mode === 'MORNING_OV'
                                ? '오전'
                                : '오후'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {viewingPy && (
                <div style={{ marginTop: 14 }}>
                  <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                    <strong>연동된 소스코드: protocols/{viewingPy.file_path}</strong>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => setViewingPy(null)}
                    >
                      닫기
                    </button>
                  </div>
                  <pre
                    style={{
                      background: '#0f172a',
                      color: '#e2e8f0',
                      padding: 14,
                      borderRadius: 10,
                      maxHeight: 340,
                      overflow: 'auto',
                      fontSize: 12,
                      lineHeight: 1.5,
                    }}
                  >
                    {viewingPy.content}
                  </pre>
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2>장비 에러 진단 · 해결 가이드 & 상세 로그</h2>
            </div>

            <RobotErrorCenter logs={logs} />

            <div className="deck-section-title" style={{ marginTop: 22 }}>
              전체 원시 로그 검색 (실행 상태 변경 + 에러 전체)
            </div>
            <div className="btn-row" style={{ marginBottom: 14 }}>
              <input
                placeholder="에러 코드 검색 (예: 3003, 2017)"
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
                        <td>{l.run_id != null ? `#${l.run_id}` : '사전/시스템'}</td>
                        <td>
                          <span className={`pill ${l.log_level}`}>
                            {l.log_level === 'error' ? '에러' : '기록'}
                          </span>
                        </td>
                        <td>{l.error_code ? `${l.error_code} (${l.error_type ?? ''})` : '-'}</td>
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

      {tab === 'steptest' && (
        <StepTestPanel
          protocols={protocols}
          operatorName={operatorName}
          onChangeOperatorName={setOperatorName}
          pm1Well={pm1Well}
          beadWell={beadWell}
          onChangePm1Well={setPm1Well}
          onChangeBeadWell={setBeadWell}
          adminPin={adminPin}
          runSubmitting={runSubmitting}
          hasActiveRun={Boolean(activeRun)}
          isMockEnv={isMockEnv}
          renderAdminPinBar={renderPinBar}
          renderRobotTargetBanner={renderRobotTargetBanner}
          renderRunFeedback={renderRunFeedback}
          onSubmitStepTest={handleTriggerStepTest}
        />
      )}
    </div>
  );
};
