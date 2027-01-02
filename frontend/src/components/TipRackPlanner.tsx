import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { TipStatusResponse } from '../types';

interface Props {
  kit: 'maglisto' | 'dabead';
  sampleCount: number;
  elutionVolumeUl: number;
  tipStatus: TipStatusResponse;
  adminPin: string;
  onUpdated: () => void;
}

const ROW_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

function maskToBits(mask?: string): boolean[] {
  const out = new Array<boolean>(96).fill(true);
  if (!mask) return out;
  for (let i = 0; i < Math.min(96, mask.length); i++) {
    out[i] = mask[i] !== '0';
  }
  return out;
}

function bitsToMask(bits: boolean[]): string {
  return bits.map((b) => (b ? '1' : '0')).join('');
}

function getD2PickCounts(kit: 'maglisto' | 'dabead', nSamples: number) {
  const n = Math.max(1, Math.min(32, nSamples));
  const fullCols = Math.floor(n / 8);
  const rem = n % 8;
  const isDabead = kit === 'dabead';
  const allPicks = fullCols > 0 ? (isDabead ? 3 + 2 * fullCols : 4 + 2 * fullCols) : 0;
  const partialPicks =
    rem > 0 ? (fullCols === 0 ? (isDabead ? 5 : 6) : isDabead ? 7 : 9) : 0;
  const p1Picks = n + 1; // Step 1 (n) + EtOH (1)
  return { n, fullCols, rem, allPicks, partialPicks, p1Picks };
}

interface TipCandidateOption {
  id: string;
  label: string;
  startCol: number;
  endCol: number;
  span: number;
  tipCount: number;
  bits: boolean[];
  fillGuideKo: string;
  isBottomHalf?: boolean;
  needsB4?: boolean;
}

function summarizeBitsKo(bits: boolean[]): string {
  const colDescs: Array<{ c: number; desc: string }> = [];
  for (let c = 0; c < 12; c++) {
    const rows: number[] = [];
    for (let r = 0; r < 8; r++) {
      if (bits[c * 8 + r]) rows.push(r);
    }
    if (rows.length === 0) continue;
    let desc: string;
    if (rows.length === 8) {
      desc = '전체(A~H)';
    } else {
      const runs: string[] = [];
      let s = rows[0];
      let e = rows[0];
      for (let i = 1; i < rows.length; i++) {
        if (rows[i] === e + 1) {
          e = rows[i];
        } else {
          runs.push(s === e ? ROW_LABELS[s] : `${ROW_LABELS[s]}~${ROW_LABELS[e]}`);
          s = e = rows[i];
        }
      }
      runs.push(s === e ? ROW_LABELS[s] : `${ROW_LABELS[s]}~${ROW_LABELS[e]}`);
      desc = `${runs.join(',')} (${rows.length}개)`;
    }
    colDescs.push({ c: c + 1, desc });
  }
  if (colDescs.length === 0) return '없음';
  const grouped: string[] = [];
  let gStart = colDescs[0].c;
  let gEnd = colDescs[0].c;
  let gDesc = colDescs[0].desc;
  for (let i = 1; i < colDescs.length; i++) {
    if (colDescs[i].c === gEnd + 1 && colDescs[i].desc === gDesc) {
      gEnd = colDescs[i].c;
    } else {
      grouped.push(gStart === gEnd ? `${gStart}열 ${gDesc}` : `${gStart}~${gEnd}열 ${gDesc}`);
      gStart = gEnd = colDescs[i].c;
      gDesc = colDescs[i].desc;
    }
  }
  grouped.push(gStart === gEnd ? `${gStart}열 ${gDesc}` : `${gStart}~${gEnd}열 ${gDesc}`);
  return grouped.join(' · ');
}

function bitsEqual(a: boolean[], b: boolean[]): boolean {
  for (let i = 0; i < 96; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getMissingWells(current: boolean[], required: boolean[]) {
  const indices: number[] = [];
  const labels: string[] = [];
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 8; r++) {
      const idx = c * 8 + r;
      if (required[idx] && !current[idx]) {
        indices.push(idx);
        labels.push(`${ROW_LABELS[r]}${c + 1}`);
      }
    }
  }
  return { count: indices.length, indices, labels };
}

/**
 * Keeps ALL existing tips in place and computes the minimal empty wells to top up
 * so the user NEVER has to move existing tips by hand!
 */
function buildMinimalTopUpPlan(
  kit: 'maglisto' | 'dabead',
  nSamples: number,
  currentBits: boolean[],
  missingAll: number,
  missingPartial: number,
  missing1ch: number,
) {
  const { rem } = getD2PickCounts(kit, nSamples);
  const nextBits = [...currentBits];
  const topUpRole = new Array<'none' | 'all' | 'partial' | '1ch'>(96).fill('none');
  let addedCount = 0;

  // 1) Fill columns with fewest missing tips first for missing ALL cols
  const colMissing = Array.from({ length: 12 }, (_, c) => {
    let empty = 0;
    for (let r = 0; r < 8; r++) if (!nextBits[c * 8 + r]) empty++;
    return { c, empty };
  })
    .filter((x) => x.empty > 0)
    .sort((a, b) => a.empty - b.empty || a.c - b.c);

  let leftAll = missingAll;
  for (const { c } of colMissing) {
    if (leftAll <= 0) break;
    for (let r = 0; r < 8; r++) {
      const idx = c * 8 + r;
      if (!nextBits[idx]) {
        nextBits[idx] = true;
        topUpRole[idx] = 'all';
        addedCount++;
      }
    }
    leftAll--;
  }

  // 2) Fill empty columns (or empty contiguous top blocks) for missing PARTIAL blocks
  let leftPartial = missingPartial;
  if (rem > 0 && leftPartial > 0) {
    for (let c = 0; c < 12 && leftPartial > 0; c++) {
      const colEmpty = Array.from({ length: 8 }, (_, r) => !nextBits[c * 8 + r]).every(Boolean);
      if (!colEmpty) continue;
      let r = 0;
      while (leftPartial > 0 && r + rem <= 8) {
        for (let k = r; k < r + rem; k++) {
          nextBits[c * 8 + k] = true;
          topUpRole[c * 8 + k] = 'partial';
          addedCount++;
        }
        r += rem;
        leftPartial--;
      }
    }
  }

  // 3) Fill any remaining empty slots for missing 1ch tips
  let left1ch = missing1ch;
  for (let c = 0; c < 12 && left1ch > 0; c++) {
    for (let r = 0; r < 8 && left1ch > 0; r++) {
      const idx = c * 8 + r;
      if (!nextBits[idx]) {
        nextBits[idx] = true;
        topUpRole[idx] = '1ch';
        addedCount++;
        left1ch--;
      }
    }
  }

  return { nextBits, topUpRole, addedCount };
}

type D2WellSimRole = 'none' | 'sim_all' | 'sim_partial' | 'sim_1ch' | 'blocked';

function partialTopRow(grid: boolean[][], parked: boolean[], c: number, rem: number): number | null {
  if (rem <= 0 || parked[c]) return null;
  let topR = -1;
  for (let r = 0; r < 8; r++) {
    if (grid[c][r]) {
      topR = r;
      break;
    }
  }
  if (topR < 0 || topR + rem > 8) return null;
  for (let r = topR; r < topR + rem; r++) {
    if (!grid[c][r]) return null;
  }
  return topR;
}

/**
 * Runs the EXACT step-by-step collision-free bitmask allocator (including parked columns
 * and Step 4 / Step 5d pre-reserves) matching Python Flex protocols and Rust backend bit-for-bit.
 */
function simulateUserD2Mask(kit: 'maglisto' | 'dabead', nSamples: number, bits: boolean[]) {
  const { n, fullCols, rem } = getD2PickCounts(kit, nSamples);
  const isDabead = kit === 'dabead';
  const grid = Array.from({ length: 12 }, (_, c) =>
    Array.from({ length: 8 }, (_, r) => Boolean(bits[c * 8 + r])),
  );
  const parked = new Array<boolean>(12).fill(false);
  const simRole = new Array<D2WellSimRole>(96).fill('none');

  const findAll = (g: boolean[][]): number | null => {
    for (let c = 0; c < 12; c++) {
      if (!parked[c] && g[c].every(Boolean)) return c;
    }
    return null;
  };
  const findPartial = (g: boolean[][]): [number, number] | null => {
    if (fullCols === 0) {
      for (let c = 0; c < 12; c++) {
        const tr = partialTopRow(g, parked, c, rem);
        if (tr !== null) return [c, tr];
      }
      return null;
    }
    for (const preferPartial of [true, false]) {
      for (let c = 0; c < 12; c++) {
        const isFull = g[c].every(Boolean);
        if (preferPartial && isFull) continue;
        const tr = partialTopRow(g, parked, c, rem);
        if (tr !== null) return [c, tr];
      }
    }
    return null;
  };
  const find1ch = (g: boolean[][]): [number, number] | null => {
    // Double-ended allocation: 1ch picks right-to-left (Col 12 -> 1)
    for (let c = 11; c >= 0; c--) {
      if (parked[c]) continue;
      const anyT = g[c].some(Boolean);
      const allT = g[c].every(Boolean);
      if (!anyT || allT) continue;
      if (rem === 0 || partialTopRow(g, parked, c, rem) === null) {
        const r = g[c].findIndex(Boolean);
        return [c, r];
      }
    }
    for (let c = 11; c >= 0; c--) {
      if (parked[c]) continue;
      const anyT = g[c].some(Boolean);
      const allT = g[c].every(Boolean);
      if (anyT && !allT) {
        const r = g[c].findIndex(Boolean);
        return [c, r];
      }
    }
    for (let c = 11; c >= 0; c--) {
      if (parked[c]) continue;
      const r = g[c].findIndex(Boolean);
      if (r >= 0) return [c, r];
    }
    return null;
  };

  const canServe = (needAll: number, needPartial: number, need1ch: number): boolean => {
    const sim = grid.map((col) => [...col]);
    for (let i = 0; i < needAll; i++) {
      const c = findAll(sim);
      if (c === null) return false;
      for (let r = 0; r < 8; r++) sim[c][r] = false;
    }
    for (let i = 0; i < needPartial; i++) {
      const hit = findPartial(sim);
      if (!hit) return false;
      for (let r = hit[1]; r < hit[1] + rem; r++) sim[hit[0]][r] = false;
    }
    for (let i = 0; i < need1ch; i++) {
      const hit = find1ch(sim);
      if (!hit) return false;
      sim[hit[0]][hit[1]] = false;
    }
    return true;
  };

  let missing1ch = 0;
  let missingAll = 0;
  let missingPartial = 0;
  let needsPreReserveSwap = false;

  const take1ch = () => {
    const hit = find1ch(grid);
    if (hit) {
      grid[hit[0]][hit[1]] = false;
      simRole[hit[0] * 8 + hit[1]] = 'sim_1ch';
    } else {
      missing1ch++;
    }
  };
  const takeAll = (): number | null => {
    const c = findAll(grid);
    if (c !== null) {
      for (let r = 0; r < 8; r++) {
        grid[c][r] = false;
        simRole[c * 8 + r] = 'sim_all';
      }
      return c;
    }
    missingAll++;
    return null;
  };
  const takePartial = () => {
    const hit = findPartial(grid);
    if (hit) {
      const [c, tr] = hit;
      for (let r = tr; r < tr + rem; r++) {
        grid[c][r] = false;
        simRole[c * 8 + r] = 'sim_partial';
      }
    } else {
      missingPartial++;
    }
  };

  // Step 1: n single tips
  for (let i = 0; i < n; i++) take1ch();

  // Step 2 (P2) & Step 3 (PC/N3)
  for (let step = 0; step < 2; step++) {
    if (fullCols > 0) takeAll();
    if (rem > 0) takePartial();
  }

  // Step 4: Clarification
  if (isDabead) {
    for (let i = 0; i < fullCols; i++) takeAll();
    if (rem > 0) takePartial();
  } else {
    if (fullCols > 0 && !canServe(fullCols, rem > 0 ? 1 : 0, 0)) {
      needsPreReserveSwap = true;
    }
    const parkedClear: number[] = [];
    for (let i = 0; i < fullCols; i++) {
      const c = takeAll();
      if (c !== null) {
        parked[c] = true;
        parkedClear.push(c);
      }
    }
    if (rem > 0) takePartial();
    for (const c of parkedClear) parked[c] = false;
    if (rem > 0 && fullCols > 0) takePartial();
  }

  // Step 5: PB / Binding Buffer
  if (fullCols > 0) takeAll();
  if (rem > 0) takePartial();

  // Step 5d pre-reserve check (before parking waste tips across EtOH/WE)
  const allPost = fullCols > 0 ? fullCols + (isDabead ? 0 : 1) : 0;
  const partialPost = rem > 0 ? (fullCols === 0 ? 1 : 3) + (isDabead ? 0 : 1) : 0;
  if (fullCols > 0 && !canServe(allPost, partialPost, 1)) {
    needsPreReserveSwap = true;
  }

  // Step 5d: Binding waste (parked ALL cols)
  const parkedWaste: number[] = [];
  for (let i = 0; i < fullCols; i++) {
    const c = takeAll();
    if (c !== null) {
      parked[c] = true;
      parkedWaste.push(c);
    }
  }
  if (rem > 0) takePartial();

  // Step 6: EtOH 1ch
  take1ch();

  // Step 7: EtOH wash #1 & #2 waste
  if (rem > 0 && fullCols > 0) {
    takePartial();
    takePartial();
  }

  // Step 8 (MagListo only): WE wash dispense
  if (!isDabead) {
    if (fullCols > 0) takeAll();
    if (rem > 0) takePartial();
  }

  for (const c of parkedWaste) parked[c] = false;

  // Flag any leftover blocking tip sitting above a contiguous rem-tip block
  let blockedCount = 0;
  if (rem > 1) {
    for (let c = 0; c < 12; c++) {
      if (grid[c].every(Boolean) || !grid[c].some(Boolean)) continue;
      const topR = grid[c].findIndex(Boolean);
      if (partialTopRow(grid, parked, c, rem) === null) {
        for (let start = topR + 1; start + rem <= 8; start++) {
          let ok = true;
          for (let r = start; r < start + rem; r++) {
            if (!grid[c][r]) ok = false;
          }
          if (ok) {
            simRole[c * 8 + topR] = 'blocked';
            blockedCount++;
            break;
          }
        }
      }
    }
  }

  const readyOnD2 =
    missingAll === 0 && missingPartial === 0 && missing1ch === 0 && !needsPreReserveSwap;
  return {
    simRole,
    readyOnD2,
    needsPreReserveSwap,
    missingAll,
    missingPartial,
    missing1ch,
    blockedCount,
  };
}

function buildAllD2Candidates(
  kit: 'maglisto' | 'dabead',
  nSamples: number,
  rowStart = 0,
  rowEnd = 7,
): TipCandidateOption[] {
  let minSpan: number | null = null;
  for (let span = 1; span <= 12; span++) {
    const bits = new Array<boolean>(96).fill(false);
    for (let c = 0; c < span; c++) {
      for (let r = rowStart; r <= rowEnd; r++) bits[c * 8 + r] = true;
    }
    if (simulateUserD2Mask(kit, nSamples, bits).readyOnD2) {
      minSpan = span;
      break;
    }
  }

  const isBottomHalf = rowStart > 0;
  if (minSpan === null) {
    if (isBottomHalf) return [];
    const full96 = new Array<boolean>(96).fill(true);
    return [
      {
        id: 'd2-full-b4',
        label: '1~12열 전체 (+B4 여분)',
        startCol: 0,
        endCol: 11,
        span: 12,
        tipCount: 96,
        bits: full96,
        fillGuideKo: '1~12열 전체(A~H, 96개) 채움 + B4 여분 1000 µL 팁랙 배치 필수',
        needsB4: true,
      },
    ];
  }

  const out: TipCandidateOption[] = [];
  for (let startCol = 0; startCol <= 12 - minSpan; startCol++) {
    const spanBits = new Array<boolean>(96).fill(false);
    for (let c = startCol; c < startCol + minSpan; c++) {
      for (let r = rowStart; r <= rowEnd; r++) spanBits[c * 8 + r] = true;
    }
    const sim = simulateUserD2Mask(kit, nSamples, spanBits);
    const usedBits = sim.simRole.map(
      (role) => role === 'sim_all' || role === 'sim_partial' || role === 'sim_1ch',
    );
    const finalBits = simulateUserD2Mask(kit, nSamples, usedBits).readyOnD2 ? usedBits : spanBits;
    const endCol = startCol + minSpan - 1;
    const baseLabel = minSpan === 1 ? `${startCol + 1}열` : `${startCol + 1}~${endCol + 1}열`;
    out.push({
      id: isBottomHalf ? `d2-bot-${startCol}-${endCol}` : `d2-top-${startCol}-${endCol}`,
      label: isBottomHalf ? `${baseLabel} (E~H)` : baseLabel,
      startCol,
      endCol,
      span: minSpan,
      tipCount: finalBits.filter(Boolean).length,
      bits: finalBits,
      fillGuideKo: summarizeBitsKo(finalBits),
      isBottomHalf,
    });
  }
  return out;
}

function buildAllA2Candidates(need200: number): TipCandidateOption[] {
  const needed = Math.max(1, Math.min(96, need200));
  const span = Math.min(12, Math.ceil(needed / 8));
  const out: TipCandidateOption[] = [];
  for (let startCol = 0; startCol <= 12 - span; startCol++) {
    const bits = new Array<boolean>(96).fill(false);
    let left = needed;
    for (let c = startCol; c < startCol + span && left > 0; c++) {
      for (let r = 0; r < 8 && left > 0; r++) {
        bits[c * 8 + r] = true;
        left--;
      }
    }
    const endCol = startCol + span - 1;
    out.push({
      id: `a2-${startCol}-${endCol}`,
      label: span === 1 ? `${startCol + 1}열` : `${startCol + 1}~${endCol + 1}열`,
      startCol,
      endCol,
      span,
      tipCount: needed,
      bits,
      fillGuideKo: summarizeBitsKo(bits),
    });
  }
  return out;
}

export const TipRackPlanner: React.FC<Props> = ({
  kit,
  sampleCount,
  elutionVolumeUl,
  tipStatus,
  adminPin,
  onUpdated,
}) => {
  const [d2Bits, setD2Bits] = useState<boolean[]>(() => maskToBits(tipStatus.d2_1000.present_mask));
  const [a2Bits, setA2Bits] = useState<boolean[]>(() => maskToBits(tipStatus.a2_200.present_mask));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [showRequiredGuide, setShowRequiredGuide] = useState(true);
  const [showBottomCandidates, setShowBottomCandidates] = useState(false);
  const [showTipLogs, setShowTipLogs] = useState(false);
  const [showCameraPanel, setShowCameraPanel] = useState(false);
  const [cameraImgUrl, setCameraImgUrl] = useState<string | null>(null);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraCapturedAt, setCameraCapturedAt] = useState<string | null>(null);

  const handleCaptureCamera = useCallback(async () => {
    setShowCameraPanel(true);
    setCameraLoading(true);
    setCameraError(null);
    try {
      const resp = await fetch(`/api/robot/camera/snapshot?t=${Date.now()}`, { cache: 'no-store' });
      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          if (errJson?.error) msg = errJson.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      setCameraImgUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return objUrl;
      });
      setCameraCapturedAt(new Date().toLocaleTimeString('ko-KR'));
    } catch (e) {
      setCameraError(e instanceof Error ? e.message : String(e));
    } finally {
      setCameraLoading(false);
    }
  }, []);
  const [selectedTipRunIds, setSelectedTipRunIds] = useState<number[]>([]);

  const dragRef = useRef<{ rack: 'd2' | 'a2'; value: boolean } | null>(null);
  const d2LatestRef = useRef(d2Bits);
  const a2LatestRef = useRef(a2Bits);
  const isSavingLoopRef = useRef(false);
  const pendingSaveRef = useRef<{ d2: boolean[]; a2: boolean[]; msg: string } | null>(null);
  const localEditUntilRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  d2LatestRef.current = d2Bits;
  a2LatestRef.current = a2Bits;

  const showToast = useCallback((msg: string, ms = 2400) => {
    setSavedNotice(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setSavedNotice((prev) => (prev === msg ? null : prev));
      toastTimerRef.current = null;
    }, ms);
  }, []);

  // Only adopt server mask updates when completely idle and outside the local-edit grace window.
  // Prevents SSE / overlapping GET responses from snapping candidate or cell edits back.
  useEffect(() => {
    if (
      dragRef.current !== null ||
      isSavingLoopRef.current ||
      pendingSaveRef.current !== null ||
      debounceTimerRef.current !== null ||
      Date.now() < localEditUntilRef.current
    ) {
      return;
    }
    const incomingD2 = tipStatus.d2_1000.present_mask;
    const incomingA2 = tipStatus.a2_200.present_mask;
    if (incomingD2 && incomingD2 !== bitsToMask(d2LatestRef.current)) {
      const next = maskToBits(incomingD2);
      d2LatestRef.current = next;
      setD2Bits(next);
    }
    if (incomingA2 && incomingA2 !== bitsToMask(a2LatestRef.current)) {
      const next = maskToBits(incomingA2);
      a2LatestRef.current = next;
      setA2Bits(next);
    }
  }, [tipStatus.d2_1000.present_mask, tipStatus.a2_200.present_mask]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Serialized latest-wins save queue: rapid clicks never lock up UI or revert to stale saves.
  const drainSaveQueue = useCallback(async () => {
    if (isSavingLoopRef.current) return;
    isSavingLoopRef.current = true;
    setSaving(true);
    let savedAny = false;
    try {
      while (pendingSaveRef.current !== null) {
        const job = pendingSaveRef.current;
        pendingSaveRef.current = null;
        if (!adminPin) break;
        localEditUntilRef.current = Date.now() + 2000;
        await api.setTipInventory(
          {
            d2_present_mask: bitsToMask(job.d2),
            a2_present_mask: bitsToMask(job.a2),
          },
          adminPin,
        );
        localEditUntilRef.current = Date.now() + 1800;
        savedAny = true;
        if (pendingSaveRef.current === null) {
          showToast(job.msg);
        }
      }
      if (savedAny) {
        onUpdated();
      }
    } catch {
      showToast('저장 실패 (담당자 PIN을 확인하세요)');
    } finally {
      isSavingLoopRef.current = false;
      setSaving(false);
    }
  }, [adminPin, onUpdated, showToast]);

  const enqueuePersist = useCallback(
    (nextD2: boolean[], nextA2: boolean[], msg = '팁 위치가 서버에 저장되었습니다') => {
      if (!adminPin) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      localEditUntilRef.current = Date.now() + 2000;
      pendingSaveRef.current = { d2: nextD2, a2: nextA2, msg };
      void drainSaveQueue();
    },
    [adminPin, drainSaveQueue],
  );

  const scheduleDebouncedPersist = useCallback(
    (msg: string) => {
      if (!adminPin) return;
      localEditUntilRef.current = Date.now() + 2000;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        enqueuePersist(d2LatestRef.current, a2LatestRef.current, msg);
      }, 240);
    },
    [adminPin, enqueuePersist],
  );

  const finishDrag = useCallback(() => {
    if (!dragRef.current) return;
    const finishedRack = dragRef.current.rack;
    dragRef.current = null;
    if (adminPin) {
      scheduleDebouncedPersist(
        finishedRack === 'd2' ? 'D2 1000 µL 팁 위치 저장됨' : 'A2 200 µL 팁 위치 저장됨',
      );
    }
  }, [adminPin, scheduleDebouncedPersist]);

  useEffect(() => {
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [finishDrag]);

  const simD2 = useMemo(() => simulateUserD2Mask(kit, sampleCount, d2Bits), [kit, sampleCount, d2Bits]);
  const { fullCols, rem, allPicks, partialPicks, p1Picks } = useMemo(
    () => getD2PickCounts(kit, sampleCount),
    [kit, sampleCount],
  );

  const d2Candidates = useMemo(() => buildAllD2Candidates(kit, sampleCount, 0, 7), [kit, sampleCount]);
  const d2BottomCandidates = useMemo(
    () => (fullCols === 0 && rem > 0 && rem <= 4 ? buildAllD2Candidates(kit, sampleCount, 4, 7) : []),
    [kit, sampleCount, fullCols, rem],
  );

  const need200 = tipStatus.a2_200.needed_tips;
  const a2Candidates = useMemo(() => buildAllA2Candidates(need200), [need200]);

  const activeD2Candidate = useMemo(() => {
    const all = [...d2Candidates, ...d2BottomCandidates];
    return all.find((c) => bitsEqual(d2Bits, c.bits)) ?? null;
  }, [d2Candidates, d2BottomCandidates, d2Bits]);

  const activeA2Candidate = useMemo(
    () => a2Candidates.find((c) => bitsEqual(a2Bits, c.bits)) ?? null,
    [a2Candidates, a2Bits],
  );

  const topUpD2 = useMemo(
    () =>
      simD2.readyOnD2
        ? { nextBits: d2Bits, topUpRole: new Array<'none' | 'all' | 'partial' | '1ch'>(96).fill('none'), addedCount: 0 }
        : buildMinimalTopUpPlan(
            kit,
            sampleCount,
            d2Bits,
            simD2.missingAll,
            simD2.missingPartial,
            simD2.missing1ch,
          ),
    [kit, sampleCount, d2Bits, simD2],
  );

  // Proposal 2: Find the candidate requiring the FEWEST tips added to the current rack
  // (e.g., when 1-2 holes exist inside a candidate zone).
  const bestTopUpD2 = useMemo(() => {
    if (simD2.readyOnD2) return null;
    let best: { cand: TipCandidateOption; missing: ReturnType<typeof getMissingWells> } | null = null;
    for (const cand of d2Candidates) {
      if (cand.needsB4) continue;
      const missing = getMissingWells(d2Bits, cand.bits);
      if (missing.count > 0 && (!best || missing.count < best.missing.count)) {
        best = { cand, missing };
      }
    }
    return best;
  }, [simD2.readyOnD2, d2Candidates, d2Bits]);

  const bestTopUpA2 = useMemo(() => {
    if (a2Bits.filter(Boolean).length >= need200) return null;
    let best: { cand: TipCandidateOption; missing: ReturnType<typeof getMissingWells> } | null = null;
    for (const cand of a2Candidates) {
      const missing = getMissingWells(a2Bits, cand.bits);
      if (missing.count > 0 && (!best || missing.count < best.missing.count)) {
        best = { cand, missing };
      }
    }
    return best;
  }, [a2Bits, need200, a2Candidates]);

  // Prefer the candidate hole-plugging set when it needs <= topUpD2.addedCount (or when topUpD2 has 0)
  const useCandTopUpD2 =
    Boolean(bestTopUpD2) &&
    (topUpD2.addedCount === 0 || (bestTopUpD2 !== null && bestTopUpD2.missing.count <= topUpD2.addedCount));

  const d2ReqHighlightSet = useMemo(() => {
    const s = new Set<number>();
    if (simD2.readyOnD2) return s;
    if (useCandTopUpD2 && bestTopUpD2) {
      for (const idx of bestTopUpD2.missing.indices) s.add(idx);
    } else {
      for (let i = 0; i < 96; i++) {
        if (!d2Bits[i] && topUpD2.topUpRole[i] !== 'none') s.add(i);
      }
    }
    return s;
  }, [simD2.readyOnD2, useCandTopUpD2, bestTopUpD2, d2Bits, topUpD2.topUpRole]);

  const a2ReqHighlightSet = useMemo(() => {
    const s = new Set<number>();
    if (a2Bits.filter(Boolean).length >= need200) return s;
    if (bestTopUpA2) {
      for (const idx of bestTopUpA2.missing.indices) s.add(idx);
    }
    return s;
  }, [a2Bits, need200, bestTopUpA2]);

  const plannedD2ColsText = useMemo(() => {
    const cols = new Set<number>();
    for (let c = 0; c < 12; c++) {
      for (let r = 0; r < 8; r++) {
        const sr = simD2.simRole[c * 8 + r];
        if (sr === 'sim_all' || sr === 'sim_partial' || sr === 'sim_1ch') {
          cols.add(c + 1);
        }
      }
    }
    if (cols.size === 0) return '';
    const arr = Array.from(cols).sort((a, b) => a - b);
    const contig = arr.every((v, i) => i === 0 || v === arr[i - 1] + 1);
    return contig && arr.length > 1 ? `${arr[0]}~${arr[arr.length - 1]}열` : arr.map((c) => `${c}열`).join('·');
  }, [simD2.simRole]);

  const d2PlannedCount = useMemo(
    () =>
      simD2.simRole.filter((r) => r === 'sim_all' || r === 'sim_partial' || r === 'sim_1ch').length,
    [simD2.simRole],
  );

  const a2PresentCount = a2Bits.filter(Boolean).length;
  const d2PresentCount = d2Bits.filter(Boolean).length;
  const a2PlannedIndices = useMemo(() => {
    const s = new Set<number>();
    let left = need200;
    for (let i = 0; i < 96 && left > 0; i++) {
      if (a2Bits[i]) {
        s.add(i);
        left--;
      }
    }
    return s;
  }, [a2Bits, need200]);
  const a2Ready = a2PresentCount >= need200;
  const recentTipRuns = tipStatus.recent_runs ?? [];

  // Strictly manual log sync (only triggered if user explicitly clicks inside the optional log drawer).
  const handleSyncTipsFromLogs = useCallback(
    async (runIds?: number[]) => {
      if (!adminPin || isSavingLoopRef.current) return;
      isSavingLoopRef.current = true;
      localEditUntilRef.current = Date.now() + 2500;
      setSaving(true);
      try {
        const res = await api.syncTipsFromLogs(
          runIds && runIds.length > 0 ? { run_ids: runIds } : { max_runs: 3 },
          adminPin,
        );
        const nextD2 = maskToBits(res.d2_present_mask);
        const nextA2 = maskToBits(res.a2_present_mask);
        d2LatestRef.current = nextD2;
        a2LatestRef.current = nextA2;
        setD2Bits(nextD2);
        setA2Bits(nextA2);
        localEditUntilRef.current = Date.now() + 1800;
        showToast(
          `로그 ${res.applied_runs}건 참고 반영 완료 (D2 ${res.d2_remaining_tips}개 · A2 ${res.a2_remaining_tips}개)`,
          3000,
        );
        onUpdated();
      } catch {
        showToast('로그 동기화 실패 (담당자 PIN을 확인하세요)');
      } finally {
        isSavingLoopRef.current = false;
        setSaving(false);
      }
    },
    [adminPin, onUpdated, showToast],
  );

  const toggleCell = (rack: 'd2' | 'a2', idx: number, startDrag = false) => {
    if (!adminPin) return;
    localEditUntilRef.current = Date.now() + 2000;
    if (rack === 'd2') {
      const nextVal = !d2LatestRef.current[idx];
      if (startDrag) dragRef.current = { rack: 'd2', value: nextVal };
      setD2Bits((prev) => {
        const next = [...prev];
        next[idx] = nextVal;
        d2LatestRef.current = next;
        return next;
      });
    } else {
      const nextVal = !a2LatestRef.current[idx];
      if (startDrag) dragRef.current = { rack: 'a2', value: nextVal };
      setA2Bits((prev) => {
        const next = [...prev];
        next[idx] = nextVal;
        a2LatestRef.current = next;
        return next;
      });
    }
  };

  const paintCell = (rack: 'd2' | 'a2', idx: number, e: React.PointerEvent) => {
    if (!dragRef.current || dragRef.current.rack !== rack) return;
    if (e.pointerType === 'mouse' && e.buttons !== 1) {
      finishDrag();
      return;
    }
    localEditUntilRef.current = Date.now() + 2000;
    const val = dragRef.current.value;
    if (rack === 'd2') {
      setD2Bits((prev) => {
        if (prev[idx] === val) return prev;
        const next = [...prev];
        next[idx] = val;
        d2LatestRef.current = next;
        return next;
      });
    } else {
      setA2Bits((prev) => {
        if (prev[idx] === val) return prev;
        const next = [...prev];
        next[idx] = val;
        a2LatestRef.current = next;
        return next;
      });
    }
  };

  const toggleColumn = (rack: 'd2' | 'a2', col: number) => {
    if (!adminPin) return;
    if (rack === 'd2') {
      const cur = d2LatestRef.current;
      const allOn = Array.from({ length: 8 }, (_, r) => cur[col * 8 + r]).every(Boolean);
      const next = [...cur];
      for (let r = 0; r < 8; r++) next[col * 8 + r] = !allOn;
      d2LatestRef.current = next;
      setD2Bits(next);
      enqueuePersist(next, a2LatestRef.current, `D2 ${col + 1}열 ${!allOn ? '채움' : '비움'} 저장됨`);
    } else {
      const cur = a2LatestRef.current;
      const allOn = Array.from({ length: 8 }, (_, r) => cur[col * 8 + r]).every(Boolean);
      const next = [...cur];
      for (let r = 0; r < 8; r++) next[col * 8 + r] = !allOn;
      a2LatestRef.current = next;
      setA2Bits(next);
      enqueuePersist(d2LatestRef.current, next, `A2 ${col + 1}열 ${!allOn ? '채움' : '비움'} 저장됨`);
    }
  };

  const applyD2Candidate = (cand: TipCandidateOption) => {
    if (!adminPin) return;
    const next = [...cand.bits];
    d2LatestRef.current = next;
    setD2Bits(next);
    enqueuePersist(next, a2LatestRef.current, `D2 후보 [${cand.label}] (${cand.tipCount}개) 선택됨`);
  };

  const applyA2Candidate = (cand: TipCandidateOption) => {
    if (!adminPin) return;
    const next = [...cand.bits];
    a2LatestRef.current = next;
    setA2Bits(next);
    enqueuePersist(d2LatestRef.current, next, `A2 후보 [${cand.label}] (${cand.tipCount}개) 선택됨`);
  };

  const applyD2TopUpInPlace = () => {
    if (!adminPin) return;
    if (useCandTopUpD2 && bestTopUpD2) {
      const next = [...d2LatestRef.current];
      for (const idx of bestTopUpD2.missing.indices) next[idx] = true;
      d2LatestRef.current = next;
      setD2Bits(next);
      enqueuePersist(
        next,
        a2LatestRef.current,
        `기존 팁 유지 + [${bestTopUpD2.cand.label}] 부족 ${bestTopUpD2.missing.count}개 보충 완료`,
      );
      return;
    }
    if (topUpD2.addedCount === 0) return;
    const next = [...topUpD2.nextBits];
    d2LatestRef.current = next;
    setD2Bits(next);
    enqueuePersist(
      next,
      a2LatestRef.current,
      `기존 팁 유지 + 빈 칸 ${topUpD2.addedCount}개 최소 보충 반영됨`,
    );
  };

  const applyA2TopUpInPlace = () => {
    if (!adminPin || a2Ready) return;
    const next = [...a2LatestRef.current];
    if (bestTopUpA2) {
      for (const idx of bestTopUpA2.missing.indices) next[idx] = true;
      a2LatestRef.current = next;
      setA2Bits(next);
      enqueuePersist(
        d2LatestRef.current,
        next,
        `A2 기존 팁 유지 + [${bestTopUpA2.cand.label}] 부족 ${bestTopUpA2.missing.count}개 보충 완료`,
      );
      return;
    }
    let need = need200 - a2PresentCount;
    for (let i = 0; i < 96 && need > 0; i++) {
      if (!next[i]) {
        next[i] = true;
        need--;
      }
    }
    a2LatestRef.current = next;
    setA2Bits(next);
    enqueuePersist(
      d2LatestRef.current,
      next,
      `A2 기존 팁 유지 + ${need200 - a2PresentCount}개 보충 반영됨`,
    );
  };

  const applyAllOrClear = (rack: 'd2' | 'a2', fill: boolean) => {
    if (!adminPin) return;
    const next = new Array<boolean>(96).fill(fill);
    if (rack === 'd2') {
      d2LatestRef.current = next;
      setD2Bits(next);
      enqueuePersist(next, a2LatestRef.current, fill ? 'D2 새 팁랙(96/96) 적용됨' : 'D2 전체 비움(0/96) 적용됨');
    } else {
      a2LatestRef.current = next;
      setA2Bits(next);
      enqueuePersist(d2LatestRef.current, next, fill ? 'A2 새 팁랙(96/96) 적용됨' : 'A2 전체 비움(0/96) 적용됨');
    }
  };

  const modeBadge =
    fullCols > 0 && rem > 0
      ? `8채널 전체(${fullCols}열) + 부분 ${rem}채널`
      : fullCols > 0
        ? `8채널 전체(${fullCols}열)`
        : rem === 1
          ? '1팁(SINGLE) 모드'
          : `부분 ${rem}채널 동시 피펫팅`;

  const d2PickBreakdown = [
    allPicks > 0 ? `8ch 전체 ${allPicks}열` : null,
    partialPicks > 0 ? `부분 ${rem}ch ${partialPicks}블록` : null,
    `1ch ${p1Picks}개`,
  ]
    .filter(Boolean)
    .join(' + ');

  const d2ShortageParts = [
    simD2.missingAll > 0 ? `8채널 ${simD2.missingAll}열` : null,
    simD2.missingPartial > 0 ? `부분${rem}채널 ${simD2.missingPartial}블록` : null,
    simD2.missing1ch > 0 ? `1채널 ${simD2.missing1ch}개` : null,
  ].filter(Boolean);

  const d2WarnText = !simD2.readyOnD2
    ? d2ShortageParts.length > 0
      ? `D2 부족(${d2ShortageParts.join(' · ')}) — 아래 D2 후보 중 원하는 위치를 선택해 채우세요`
      : `D2 1랙 용량 초과(필요 ${tipStatus.d2_1000.needed_tips}개) — D2 전체 채우고 B4 여분 1000 µL 팁랙 필수`
    : null;

  const isBottomRowOpen = showBottomCandidates || Boolean(activeD2Candidate?.isBottomHalf);
  const d2FirstCand = d2Candidates[0];
  const a2FirstCand = a2Candidates[0];

  return (
    <div className="tip-inventory-box">
      <div
        className={`banner ${simD2.readyOnD2 && a2Ready ? 'ok' : 'warn'}`}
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
            {simD2.readyOnD2 && a2Ready
              ? '멀티채널 실행 준비 완료'
              : d2ShortageParts.length === 0 && simD2.needsPreReserveSwap && a2Ready
                ? 'B4 여분 1000 µL 팁랙 배치 필요 (1랙 초과)'
                : '팁 배치 후보를 선택하거나 부족한 칸을 채워주세요'}
          </strong>{' '}
          {simD2.readyOnD2 && a2Ready
            ? `— ${
                activeD2Candidate
                  ? `D2 [${activeD2Candidate.label}]`
                  : plannedD2ColsText
                    ? `D2 ${plannedD2ColsText}`
                    : `D2 ${d2PresentCount}개`
              } · ${
                activeA2Candidate ? `A2 [${activeA2Candidate.label}]` : `A2 ${a2PresentCount}개`
              } (${modeBadge})`
            : `— ${[
                d2WarnText,
                !a2Ready ? `A2 200 µL ${need200 - a2PresentCount}개 부족 (아래 A2 후보 선택)` : null,
              ]
                .filter(Boolean)
                .join(' · ')}`}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {!adminPin && (
            <span className="pill" style={{ fontSize: 11, background: '#fef3c7', color: '#92400e' }}>
              상단 담당자 PIN 입력 후 선택 가능
            </span>
          )}
          {saving && <span className="pill" style={{ fontSize: 11 }}>저장 중...</span>}
          {savedNotice && !saving && <span className="applied-pill">{savedNotice}</span>}
          <button
            type="button"
            className="btn"
            style={{
              padding: '4px 10px',
              fontSize: 11.5,
              background: showCameraPanel ? '#0284c7' : '#e0f2fe',
              color: showCameraPanel ? '#ffffff' : '#0369a1',
              borderColor: '#7dd3fc',
              fontWeight: 600,
            }}
            disabled={cameraLoading}
            onClick={() => {
              if (showCameraPanel && cameraImgUrl) {
                setShowCameraPanel(false);
              } else {
                void handleCaptureCamera();
              }
            }}
          >
            {cameraLoading
              ? '📷 촬영 중...'
              : showCameraPanel
                ? '📷 카메라 닫기'
                : '📷 카메라로 팁 확인'}
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 9px', fontSize: 11.5 }}
            onClick={() => setShowTipLogs((v) => !v)}
          >
            {showTipLogs ? '지난 로그 닫기' : `지난 로그 참고 (${recentTipRuns.length})`}
          </button>
        </div>
      </div>

      {showCameraPanel && (
        <div
          style={{
            margin: '10px 0 12px',
            padding: 12,
            borderRadius: 10,
            border: '1px solid #7dd3fc',
            background: '#f0f9ff',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0c4a6e' }}>
              📷 Opentrons Flex 데크 카메라 단발 촬영 — 실제 남은 팁 눈으로 확인
              {cameraCapturedAt && (
                <span style={{ fontWeight: 500, color: '#0369a1', marginLeft: 8, fontSize: 11.5 }}>
                  (촬영 시각: {cameraCapturedAt})
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 9px', fontSize: 11.5 }}
                disabled={cameraLoading}
                onClick={() => void handleCaptureCamera()}
              >
                🔄 다시 촬영
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 9px', fontSize: 11.5 }}
                onClick={() => setShowCameraPanel(false)}
              >
                닫기
              </button>
            </div>
          </div>
          {cameraError ? (
            <div style={{ fontSize: 12, color: '#b91c1c', background: '#fef2f2', padding: '8px 10px', borderRadius: 6, border: '1px solid #fecaca' }}>
              {cameraError}
            </div>
          ) : cameraImgUrl ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <img
                src={cameraImgUrl}
                alt="Opentrons Flex 데크 카메라 팁랙 스냅샷"
                style={{
                  width: '100%',
                  maxHeight: 340,
                  objectFit: 'contain',
                  borderRadius: 8,
                  border: '1px solid #bae6fd',
                  background: '#0f172a',
                }}
              />
              <div style={{ fontSize: 11.5, color: '#334155' }}>
                💡 <strong>로그 + 카메라 이중 확인:</strong> 실행 로그의 잔량과 실제 카메라 사진을 비교한 뒤, 다른 칸이 있다면 아래 D2/A2 팁랙 맵에서 바로 클릭해 동기화하세요. (필요할 때만 1장 촬영하므로 네트워크/장비 부하가 없습니다.)
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: '#475569', padding: 12 }}>카메라 스냅샷을 불러오는 중입니다...</div>
          )}
        </div>
      )}

      <div className="tip-map-grid">
        {/* D2 1000 uL Interactive 96-Well Planner */}
        <div className="tip-map-card">
          <div className="tip-map-header">
            <div>
              <strong>D2 1000 µL 팁랙 (여분: B4)</strong>{' '}
              <span className="pill" style={{ marginLeft: 4, fontSize: 10.5 }}>
                {modeBadge}
              </span>
            </div>
            <span>
              체크됨 <strong>{d2PresentCount}/96</strong> · 이번 필요{' '}
              <strong>{d2FirstCand?.needsB4 ? tipStatus.d2_1000.needed_tips : d2FirstCand?.tipCount ?? tipStatus.d2_1000.needed_tips}개</strong>
            </span>
          </div>

          {/* All Multi-Channel Candidate Positions for D2 */}
          <div className="tip-candidate-panel">
            <div className="tip-candidate-head">
              <span className="tip-candidate-title">
                {d2FirstCand?.needsB4
                  ? `D2 필수 배치 (${sampleCount}샘플 · 1랙 초과 → B4 여분 필수)`
                  : `멀티채널 필수 자리 후보 (${sampleCount}샘플 · ${d2Candidates.length}개 · 양방향 소모: 멀티 1열→ / 1ch 12열←)`}
              </span>
              <span className="tip-candidate-sub">{d2PickBreakdown}</span>
            </div>

            <div className="tip-candidate-chips">
              {d2Candidates.map((cand) => {
                const isExact = activeD2Candidate?.id === cand.id;
                const missing = getMissingWells(d2Bits, cand.bits);
                const isCovered = !isExact && missing.count === 0;
                const showShortage = !isExact && d2PresentCount > 0 && missing.count > 0 && missing.count <= 6;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    className={`tip-candidate-chip ${isExact ? 'active' : isCovered ? 'covered' : showShortage ? 'near' : ''}`}
                    disabled={!adminPin}
                    onClick={() => applyD2Candidate(cand)}
                    title={`${cand.label} (${cand.tipCount}개): ${cand.fillGuideKo}${
                      isCovered
                        ? ' — 현재 팁랙에 이미 채워짐'
                        : showShortage
                          ? ` — 현재 팁랙에서 ${missing.count}개만 보충(${missing.labels.join(', ')})`
                          : ''
                    }`}
                  >
                    {isCovered && <span className="cand-dot" aria-hidden="true" />}
                    {cand.label}
                    {showShortage && <span className="cand-need">+{missing.count}</span>}
                  </button>
                );
              })}
            </div>

            {d2BottomCandidates.length > 0 && (
              <div className="tip-candidate-secondary">
                <button
                  type="button"
                  className="tip-candidate-toggle"
                  onClick={() => setShowBottomCandidates((v) => !v)}
                >
                  {isBottomRowOpen
                    ? '하단(E~H행) 후보 접기 ▲'
                    : `상단(A~D)을 이미 쓴 경우 · 하단(E~H) 후보 ${d2BottomCandidates.length}개 보기 ▼`}
                </button>
                {isBottomRowOpen && (
                  <div className="tip-candidate-chips" style={{ marginTop: 6 }}>
                    {d2BottomCandidates.map((cand) => {
                      const isExact = activeD2Candidate?.id === cand.id;
                      const missing = getMissingWells(d2Bits, cand.bits);
                      const isCovered = !isExact && missing.count === 0;
                      const showShortage = !isExact && d2PresentCount > 0 && missing.count > 0 && missing.count <= 6;
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          className={`tip-candidate-chip ${isExact ? 'active' : isCovered ? 'covered' : showShortage ? 'near' : ''}`}
                          disabled={!adminPin}
                          onClick={() => applyD2Candidate(cand)}
                          title={`${cand.label} (${cand.tipCount}개): ${cand.fillGuideKo} (위쪽 A~D 비움 필수)`}
                        >
                          {isCovered && <span className="cand-dot" aria-hidden="true" />}
                          {cand.label}
                          {showShortage && <span className="cand-need">+{missing.count}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className={`tip-fill-guide ${simD2.readyOnD2 ? 'ok' : 'warn'}`}>
              {activeD2Candidate ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>채울 위치 [{activeD2Candidate.label}] ({activeD2Candidate.tipCount}개):</strong>{' '}
                    {activeD2Candidate.fillGuideKo}
                  </div>
                  <div className="tip-fill-guide-note">
                    {activeD2Candidate.isBottomHalf
                      ? '주의: 선택한 열의 위쪽 A~D행은 반드시 비어 있어야 8채널 노즐 충돌을 방지합니다.'
                      : activeD2Candidate.needsB4
                        ? 'D2 96개를 모두 채우고, B4 슬롯에 새 1000 µL 팁랙을 함께 올려두면 자동 스왑됩니다.'
                        : '아래 색칠된 칸에 팁을 채우세요. 멀티채널은 왼쪽(1열→), 1채널은 오른쪽(12열←)에서 양방향 소모되어 구멍이 생기지 않습니다.'}
                  </div>
                </>
              ) : simD2.readyOnD2 ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>현재 배치 실행 가능:</strong> 로봇 예정 사용 열 {plannedD2ColsText} ({d2PresentCount}개 중 {d2PlannedCount}개 사용)
                  </div>
                  <div className="tip-fill-guide-note">
                    양방향 소모(멀티 1열→ · 1채널 12열←)로 구멍 발생을 방지합니다. 초록 점이 붙은 후보는 현재 팁랙에 이미 채워진 구역입니다.
                  </div>
                </>
              ) : useCandTopUpD2 && bestTopUpD2 ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>최소 보충 추천 [{bestTopUpD2.cand.label}]:</strong> 딱{' '}
                    <strong>{bestTopUpD2.missing.count}개</strong>만 채우면 멀티채널 가능{' '}
                    {bestTopUpD2.missing.labels.length <= 8
                      ? `(${bestTopUpD2.missing.labels.join(', ')})`
                      : `(${bestTopUpD2.missing.labels.slice(0, 6).join(', ')} 외 ${bestTopUpD2.missing.labels.length - 6}개)`}
                  </div>
                  <div className="tip-fill-guide-note">
                    다른 열에 남은 자투리 팁을 아래 주황 점선 칸에 옮겨 꽂고 [기존 팁 유지 + 보충]을 누르거나, 위 후보 중 원하는 구역을 선택하세요.
                  </div>
                </>
              ) : (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>팁 부족:</strong> {d2ShortageParts.length > 0 ? d2ShortageParts.join(' · ') : '1랙 초과 (B4 여분 필요)'}
                  </div>
                  <div className="tip-fill-guide-note">
                    위 후보 중 하나를 클릭해 그 자리에 채우거나, 아래 주황 점선 {topUpD2.addedCount}개만 추가 보충하세요.
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="tip-toolbar">
            {!simD2.readyOnD2 && (useCandTopUpD2 && bestTopUpD2 ? bestTopUpD2.missing.count > 0 : topUpD2.addedCount > 0) && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={!adminPin}
                onClick={applyD2TopUpInPlace}
                title="기존 팁은 그대로 두고 부족한 빈 칸(주황 점선)에만 최소 보충"
              >
                {useCandTopUpD2 && bestTopUpD2
                  ? `기존 팁 유지 + [${bestTopUpD2.cand.label}] ${bestTopUpD2.missing.count}개 보충`
                  : `기존 팁 유지 + ${topUpD2.addedCount}개 보충`}
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin}
              onClick={() => applyAllOrClear('d2', true)}
            >
              새 팁랙 (96/96)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin}
              onClick={() => applyAllOrClear('d2', false)}
            >
              전체 비움
            </button>
            {!simD2.readyOnD2 && (
              <label
                style={{
                  marginLeft: 'auto',
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                  color: '#475569',
                }}
              >
                <input
                  type="checkbox"
                  checked={showRequiredGuide}
                  onChange={(e) => setShowRequiredGuide(e.target.checked)}
                />
                보충 위치 표시
              </label>
            )}
          </div>

          <div className="tip-96-editor">
            <div className="tip-96-corner" />
            {Array.from({ length: 12 }, (_, c) => (
              <button
                key={c}
                type="button"
                className="tip-96-col-hdr"
                disabled={!adminPin}
                onClick={() => toggleColumn('d2', c)}
                title={adminPin ? `클릭하여 ${c + 1}열(8칸) 전체 채움/비움 토글` : 'PIN 입력 후 열 클릭 가능'}
              >
                {c + 1}
              </button>
            ))}

            {ROW_LABELS.map((rowChar, r) => (
              <React.Fragment key={rowChar}>
                <div className="tip-96-row-hdr">{rowChar}</div>
                {Array.from({ length: 12 }, (_, c) => {
                  const idx = c * 8 + r;
                  const present = d2Bits[idx];
                  const sim = simD2.simRole[idx];
                  const isMissingReq = showRequiredGuide && !simD2.readyOnD2 && !present && d2ReqHighlightSet.has(idx);

                  let stateCls = 'empty';
                  if (sim === 'blocked') stateCls = 'blocked';
                  else if (present && sim === 'sim_all') stateCls = 'sim-all';
                  else if (present && sim === 'sim_partial') stateCls = 'sim-partial';
                  else if (present && sim === 'sim_1ch') stateCls = 'sim-1ch';
                  else if (present) stateCls = 'present';

                  const reqRing = isMissingReq ? 'req-missing' : '';

                  return (
                    <button
                      key={idx}
                      type="button"
                      className={`tip-96-well ${stateCls} ${reqRing}`}
                      disabled={!adminPin}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        toggleCell('d2', idx, true);
                      }}
                      onPointerEnter={(e) => paintCell('d2', idx, e)}
                      title={`${rowChar}${c + 1} | ${
                        present ? '팁 있음' : '비어있음'
                      }${
                        sim === 'sim_all'
                          ? ' → 이번 실행: 8채널 전체 사용'
                          : sim === 'sim_partial'
                            ? ` → 이번 실행: 부분 ${rem}채널 동시 사용`
                            : sim === 'sim_1ch'
                              ? ' → 이번 실행: 좌 1채널(Step1/EtOH · 12열←) 사용'
                              : sim === 'blocked'
                                ? ' → 위쪽 팁이 부분 8채널을 가로막음 (제거 필요)'
                                : isMissingReq
                                  ? ' → 기존 팁 유지 시 여기 보충 추천'
                                  : ''
                      }`}
                    />
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          <div className="tip-map-legend">
            <span><i className="dot sim-all" />8ch 전체(1열→)</span>
            <span><i className="dot sim-partial" />부분 {rem > 0 ? `${rem}ch` : '8ch'}(1열→)</span>
            <span><i className="dot sim-1ch" />1ch(12열←)</span>
            <span><i className="dot avail" />여유 팁</span>
            {!simD2.readyOnD2 && <span><i className="dot req-ring" />보충 추천</span>}
            {simD2.blockedCount > 0 && (
              <span style={{ color: '#dc2626', fontWeight: 700 }}>
                <i className="dot blocked" />위쪽 충돌 팁({simD2.blockedCount})
              </span>
            )}
          </div>
        </div>

        {/* A2 200 uL Interactive 96-Well Planner */}
        <div className="tip-map-card">
          <div className="tip-map-header">
            <div>
              <strong>A2 200 µL 정밀 팁랙 (여분: C4)</strong>{' '}
              <span className="pill" style={{ marginLeft: 4, fontSize: 10.5 }}>
                좌 1채널 전용
              </span>
            </div>
            <span>
              체크됨 <strong>{a2PresentCount}/96</strong> · 이번 필요{' '}
              <strong>{need200}개</strong> (용출 {elutionVolumeUl} µL)
            </span>
          </div>

          {/* All Contiguous Candidate Positions for A2 */}
          <div className="tip-candidate-panel">
            <div className="tip-candidate-head">
              <span className="tip-candidate-title">
                A2 배치 후보 ({a2Candidates.length}개 후보 · {a2FirstCand?.span ?? 1}열 / {need200}개)
              </span>
              <span className="tip-candidate-sub">비드 분주 · 용출 · 최종 회수</span>
            </div>

            <div className="tip-candidate-chips">
              {a2Candidates.map((cand) => {
                const isExact = activeA2Candidate?.id === cand.id;
                const missing = getMissingWells(a2Bits, cand.bits);
                const isCovered = !isExact && missing.count === 0;
                const showShortage = !isExact && a2PresentCount > 0 && missing.count > 0 && missing.count <= 6;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    className={`tip-candidate-chip ${isExact ? 'active' : isCovered ? 'covered' : showShortage ? 'near' : ''}`}
                    disabled={!adminPin}
                    onClick={() => applyA2Candidate(cand)}
                    title={`${cand.label} (${cand.tipCount}개): ${cand.fillGuideKo}${
                      isCovered
                        ? ' — 현재 팁랙에 이미 채워짐'
                        : showShortage
                          ? ` — 현재 팁랙에서 ${missing.count}개만 보충(${missing.labels.join(', ')})`
                          : ''
                    }`}
                  >
                    {isCovered && <span className="cand-dot" aria-hidden="true" />}
                    {cand.label}
                    {showShortage && <span className="cand-need">+{missing.count}</span>}
                  </button>
                );
              })}
            </div>

            <div className={`tip-fill-guide ${a2Ready ? 'ok' : 'warn'}`}>
              {activeA2Candidate ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>채울 위치 [{activeA2Candidate.label}] ({activeA2Candidate.tipCount}개):</strong>{' '}
                    {activeA2Candidate.fillGuideKo}
                  </div>
                  <div className="tip-fill-guide-note">
                    아래 파란 칸에 200 µL 팁을 채우세요. 다른 열에 남은 팁은 건드리지 않으므로 옮길 필요 없습니다.
                  </div>
                </>
              ) : a2Ready ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>현재 배치 실행 가능:</strong> 체크된 {a2PresentCount}개 중 위에서부터 {need200}개 사용
                  </div>
                  <div className="tip-fill-guide-note">
                    위 후보 중 원하는 열을 선택하면 해당 구역만 깔끔하게 지정해 채울 수 있습니다.
                  </div>
                </>
              ) : bestTopUpA2 ? (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>최소 보충 추천 [{bestTopUpA2.cand.label}]:</strong>{' '}
                    <strong>{bestTopUpA2.missing.count}개</strong>만 추가{' '}
                    {bestTopUpA2.missing.labels.length <= 8
                      ? `(${bestTopUpA2.missing.labels.join(', ')})`
                      : `(${bestTopUpA2.missing.labels.slice(0, 6).join(', ')} 외 ${bestTopUpA2.missing.labels.length - 6}개)`}
                  </div>
                  <div className="tip-fill-guide-note">
                    아래 주황 점선 칸에 200 µL 팁을 채우고 [기존 팁 유지 + 보충]을 누르거나, 위 후보 중 원하는 열을 선택하세요.
                  </div>
                </>
              ) : (
                <>
                  <div className="tip-fill-guide-main">
                    <strong>200 µL 팁 {need200 - a2PresentCount}개 부족</strong>
                  </div>
                  <div className="tip-fill-guide-note">
                    위 후보 중 하나를 선택해 채우거나, 부족한 개수만큼 빈 칸에 추가하세요.
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="tip-toolbar">
            {!a2Ready && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={!adminPin}
                onClick={applyA2TopUpInPlace}
                title="기존 200 µL 팁은 옮기지 않고 부족한 칸에만 추가 보충"
              >
                {bestTopUpA2
                  ? `기존 팁 유지 + [${bestTopUpA2.cand.label}] ${bestTopUpA2.missing.count}개 보충`
                  : `부족 ${need200 - a2PresentCount}개 보충`}
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin}
              onClick={() => applyAllOrClear('a2', true)}
            >
              새 팁랙 (96/96)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin}
              onClick={() => applyAllOrClear('a2', false)}
            >
              전체 비움
            </button>
          </div>

          <div className="tip-96-editor">
            <div className="tip-96-corner" />
            {Array.from({ length: 12 }, (_, c) => (
              <button
                key={c}
                type="button"
                className="tip-96-col-hdr"
                disabled={!adminPin}
                onClick={() => toggleColumn('a2', c)}
                title={adminPin ? `클릭하여 ${c + 1}열(8칸) 전체 채움/비움 토글` : 'PIN 입력 후 열 클릭 가능'}
              >
                {c + 1}
              </button>
            ))}

            {ROW_LABELS.map((rowChar, r) => (
              <React.Fragment key={rowChar}>
                <div className="tip-96-row-hdr">{rowChar}</div>
                {Array.from({ length: 12 }, (_, c) => {
                  const idx = c * 8 + r;
                  const present = a2Bits[idx];
                  const isPlanned = a2PlannedIndices.has(idx);
                  const stateCls = present
                    ? isPlanned
                      ? 'sim-200'
                      : 'present-200'
                    : 'empty';
                  const reqRing = !a2Ready && showRequiredGuide && !present && a2ReqHighlightSet.has(idx) ? 'req-missing' : '';

                  return (
                    <button
                      key={idx}
                      type="button"
                      className={`tip-96-well ${stateCls} ${reqRing}`}
                      disabled={!adminPin}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        toggleCell('a2', idx, true);
                      }}
                      onPointerEnter={(e) => paintCell('a2', idx, e)}
                      title={`${rowChar}${c + 1} | ${
                        present ? (isPlanned ? '팁 있음 → 이번 실행 사용' : '여유 팁 있음') : '비어있음'
                      }`}
                    />
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          <div className="tip-map-legend">
            <span><i className="dot sim-partial" />이번 사용({Math.min(a2PresentCount, need200)})</span>
            <span><i className="dot avail-200" />여유 팁</span>
            {!a2Ready && <span><i className="dot req-ring" />부족 보충</span>}
            <span style={{ marginLeft: 'auto', color: '#64748b' }}>
              {adminPin ? '칸 클릭·드래그 / 열 번호 클릭으로 수동 조정' : '담당자 PIN 해제 후 수정 가능'}
            </span>
          </div>
        </div>
      </div>

      {showTipLogs && (
        <div className="plate-logs-panel" style={{ marginTop: 10 }}>
          <div className="plate-logs-header">
            <strong>지난 Miniprep 실행 로그 (수동 참고용 — 자동 덮어쓰기 비활성화)</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {recentTipRuns.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '4px 9px', fontSize: 11.5 }}
                  disabled={!adminPin || saving}
                  onClick={() => handleSyncTipsFromLogs()}
                >
                  최근 실행 기준 추정 불러오기
                </button>
              )}
              {selectedTipRunIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  disabled={!adminPin || saving}
                  onClick={() => handleSyncTipsFromLogs(selectedTipRunIds)}
                >
                  선택한 {selectedTipRunIds.length}건으로 추정 계산
                </button>
              )}
            </div>
          </div>
          {recentTipRuns.length === 0 ? (
            <div style={{ fontSize: 12, color: '#64748b', padding: '8px 0' }}>
              아직 완료된 Miniprep 실행 로그가 없습니다.
            </div>
          ) : (
            <div className="plate-logs-list">
              {recentTipRuns.map((r) => {
                const checked = selectedTipRunIds.includes(r.id);
                const kstTime = (() => {
                  try {
                    return new Date(r.started_at).toLocaleString('ko-KR', {
                      timeZone: 'Asia/Seoul',
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                  } catch {
                    return r.started_at;
                  }
                })();
                return (
                  <label key={r.id} className={`plate-log-item ${checked ? 'checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!adminPin}
                      onChange={() =>
                        setSelectedTipRunIds((prev) =>
                          prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id],
                        )
                      }
                    />
                    <span className="plate-log-id">#{r.id}</span>
                    <span className="plate-log-time">{kstTime}</span>
                    <span className="plate-log-proto">
                      {r.protocol_name} ({r.sample_count}개 · {r.elution_volume_ul}µL)
                    </span>
                    <span className="plate-log-wells">
                      1000µL {r.tips_1000_used}개 · 200µL {r.tips_200_used}개
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 8, lineHeight: 1.5 }}>
        <strong>사용 방법:</strong> ① 샘플 수에 맞춰 표시된 <strong>D2 / A2 배치 후보</strong> 중 실제 팁랙에서 쓰려는 구역(예: <code>5~8열</code>)을 클릭합니다. ② 아래 색칠된 칸과 안내 문구대로 실제 팁을 채우면 되며, <strong>선택하지 않은 다른 열에 팁이 남아 있어도 로봇이 건드리지 않으므로 빼거나 옮길 필요 없습니다.</strong> ③ 이전 로그는 자동으로 팁 배치를 덮어쓰지 않으며, 필요할 때만 우측 상단 <strong>[지난 로그 참고]</strong>에서 수동으로 불러올 수 있습니다.
      </div>
    </div>
  );
};
