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

/**
 * Builds a collision-free 96-well template on D2 starting from `startCol` (0..11, wrapping)
 * so users NEVER have to move tips back to Column 1.
 */
function buildRecommendedD2Template(
  kit: 'maglisto' | 'dabead',
  nSamples: number,
  startCol = 0,
) {
  const { rem, allPicks, partialPicks, p1Picks } = getD2PickCounts(kit, nSamples);
  const role = new Array<'none' | 'all' | 'partial' | '1ch'>(96).fill('none');
  const grid = Array.from({ length: 12 }, () => new Array<boolean>(8).fill(false));
  const colOrder = Array.from({ length: 12 }, (_, i) => (startCol + i) % 12);

  let cursorIdx = 0;
  // 1) Reserve intact full columns for 8ch ALL
  for (let k = 0; k < allPicks && cursorIdx < 12; k++) {
    const c = colOrder[cursorIdx];
    for (let r = 0; r < 8; r++) {
      grid[c][r] = true;
      role[c * 8 + r] = 'all';
    }
    cursorIdx++;
  }

  // 2) Pack contiguous top-to-bottom rem-tip blocks for 8ch PARTIAL_COLUMN
  let pRem = partialPicks;
  while (pRem > 0 && cursorIdx < 12) {
    const c = colOrder[cursorIdx];
    let rowCursor = 0;
    while (pRem > 0 && rowCursor + rem <= 8) {
      for (let r = rowCursor; r < rowCursor + rem; r++) {
        grid[c][r] = true;
        role[c * 8 + r] = 'partial';
      }
      rowCursor += rem;
      pRem--;
    }
    cursorIdx++;
  }

  // 3) Place p1 (Step 1 + EtOH) single tips cleanly into remaining empty slots
  let s1Rem = p1Picks;
  for (let i = cursorIdx; i < 12 && s1Rem > 0; i++) {
    const c = colOrder[i];
    for (let r = 0; r < 8 && s1Rem > 0; r++) {
      grid[c][r] = true;
      role[c * 8 + r] = '1ch';
      s1Rem--;
    }
  }
  for (let i = 0; i < cursorIdx && s1Rem > 0; i++) {
    const c = colOrder[i];
    for (let r = 0; r < 8 && s1Rem > 0; r++) {
      if (!grid[c][r]) {
        grid[c][r] = true;
        role[c * 8 + r] = '1ch';
        s1Rem--;
      }
    }
  }

  const requiredBits = new Array<boolean>(96);
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 8; r++) {
      requiredBits[c * 8 + r] = grid[c][r];
    }
  }
  return {
    requiredBits,
    role,
    overflowNeedsB4: allPicks + partialPicks > 0 && (pRem > 0 || s1Rem > 0),
  };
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
    for (let c = 0; c < 12; c++) {
      if (parked[c]) continue;
      const anyT = g[c].some(Boolean);
      const allT = g[c].every(Boolean);
      if (!anyT || allT) continue;
      if (rem === 0 || partialTopRow(g, parked, c, rem) === null) {
        const r = g[c].findIndex(Boolean);
        return [c, r];
      }
    }
    for (let c = 0; c < 12; c++) {
      if (parked[c]) continue;
      const anyT = g[c].some(Boolean);
      const allT = g[c].every(Boolean);
      if (anyT && !allT) {
        const r = g[c].findIndex(Boolean);
        return [c, r];
      }
    }
    for (let c = 0; c < 12; c++) {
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
  const [showTipLogs, setShowTipLogs] = useState(false);
  const [selectedTipRunIds, setSelectedTipRunIds] = useState<number[]>([]);

  const dragRef = useRef<{ rack: 'd2' | 'a2'; value: boolean } | null>(null);
  const d2LatestRef = useRef(d2Bits);
  const a2LatestRef = useRef(a2Bits);
  const inFlightSavesRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoSyncedLogIdRef = useRef<number | null>(null);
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

  // Only accept incoming server mask updates when user is NOT dragging, debouncing, or saving!
  // This completely eliminates the "왔다갔다" (snap-back / flicker) race condition on fast clicks.
  useEffect(() => {
    if (dragRef.current !== null || inFlightSavesRef.current > 0 || debounceTimerRef.current !== null) {
      return;
    }
    setD2Bits(maskToBits(tipStatus.d2_1000.present_mask));
    setA2Bits(maskToBits(tipStatus.a2_200.present_mask));
  }, [tipStatus.d2_1000.present_mask, tipStatus.a2_200.present_mask]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const persistMasks = useCallback(
    async (nextD2: boolean[], nextA2: boolean[], msg = '팁 위치가 서버에 저장되었습니다 ✓') => {
      if (!adminPin) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      inFlightSavesRef.current += 1;
      setSaving(true);
      try {
        await api.setTipInventory(
          {
            d2_present_mask: bitsToMask(nextD2),
            a2_present_mask: bitsToMask(nextA2),
          },
          adminPin,
        );
        showToast(msg);
        if (inFlightSavesRef.current === 1) {
          onUpdated();
        }
      } catch {
        showToast('저장 실패 (담당자 PIN을 확인하세요)');
      } finally {
        inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
        if (inFlightSavesRef.current === 0) {
          setSaving(false);
        }
      }
    },
    [adminPin, onUpdated, showToast],
  );

  const scheduleDebouncedPersist = useCallback(
    (msg: string) => {
      if (!adminPin) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        persistMasks(d2LatestRef.current, a2LatestRef.current, msg);
      }, 260);
    },
    [adminPin, persistMasks],
  );

  const finishDrag = useCallback(() => {
    if (!dragRef.current) return;
    const finishedRack = dragRef.current.rack;
    dragRef.current = null;
    if (adminPin) {
      scheduleDebouncedPersist(
        finishedRack === 'd2' ? 'D2 1000 µL 팁 위치 저장됨 ✓' : 'A2 200 µL 팁 위치 저장됨 ✓',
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

  // Summarize which columns the robot will actually pick from right now (no hand-moving needed!)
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

  const needColsApprox = Math.max(1, Math.min(12, tipStatus.d2_1000.needed_cols));
  const rightStartCol = Math.max(0, 12 - needColsApprox);

  const need200 = tipStatus.a2_200.needed_tips;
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

  const handleSyncTipsFromLogs = useCallback(
    async (runIds?: number[]) => {
      if (!adminPin) return;
      inFlightSavesRef.current += 1;
      setSaving(true);
      try {
        const res = await api.syncTipsFromLogs(
          runIds && runIds.length > 0 ? { run_ids: runIds } : { max_runs: 3 },
          adminPin,
        );
        const nextD2 = maskToBits(res.d2_present_mask);
        const nextA2 = maskToBits(res.a2_present_mask);
        setD2Bits(nextD2);
        setA2Bits(nextA2);
        d2LatestRef.current = nextD2;
        a2LatestRef.current = nextA2;
        showToast(
          `지난 로그 ${res.applied_runs}건 반영 완료 (D2 ${res.d2_remaining_tips}개 · A2 ${res.a2_remaining_tips}개 남음) ✓`,
          3000,
        );
        onUpdated();
      } catch {
        showToast('로그 동기화 실패 (담당자 PIN을 확인하세요)');
      } finally {
        inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
        if (inFlightSavesRef.current === 0) setSaving(false);
      }
    },
    [adminPin, onUpdated, showToast],
  );

  // Auto-calculate remaining tips from past logs when newer completed runs exist and PIN is unlocked
  useEffect(() => {
    const latestId = recentTipRuns[0]?.id ?? null;
    if (
      tipStatus.log_sync_needed &&
      adminPin &&
      latestId !== null &&
      autoSyncedLogIdRef.current !== latestId &&
      inFlightSavesRef.current === 0
    ) {
      autoSyncedLogIdRef.current = latestId;
      handleSyncTipsFromLogs();
    }
  }, [tipStatus.log_sync_needed, adminPin, recentTipRuns, handleSyncTipsFromLogs]);

  const toggleCell = (rack: 'd2' | 'a2', idx: number, startDrag = false) => {
    if (!adminPin) return;
    if (rack === 'd2') {
      const nextVal = !d2Bits[idx];
      if (startDrag) dragRef.current = { rack: 'd2', value: nextVal };
      setD2Bits((prev) => {
        const next = [...prev];
        next[idx] = nextVal;
        d2LatestRef.current = next;
        return next;
      });
    } else {
      const nextVal = !a2Bits[idx];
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
    if (!adminPin || saving) return;
    if (rack === 'd2') {
      const allOn = Array.from({ length: 8 }, (_, r) => d2Bits[col * 8 + r]).every(Boolean);
      const next = [...d2Bits];
      for (let r = 0; r < 8; r++) next[col * 8 + r] = !allOn;
      setD2Bits(next);
      persistMasks(next, a2Bits, `D2 ${col + 1}열 ${!allOn ? '채움' : '비움'} 저장됨 ✓`);
    } else {
      const allOn = Array.from({ length: 8 }, (_, r) => a2Bits[col * 8 + r]).every(Boolean);
      const next = [...a2Bits];
      for (let r = 0; r < 8; r++) next[col * 8 + r] = !allOn;
      setA2Bits(next);
      persistMasks(d2Bits, next, `A2 ${col + 1}열 ${!allOn ? '채움' : '비움'} 저장됨 ✓`);
    }
  };

  const applyD2TopUpInPlace = () => {
    if (!adminPin || saving || topUpD2.addedCount === 0) return;
    setD2Bits(topUpD2.nextBits);
    persistMasks(
      topUpD2.nextBits,
      a2Bits,
      `기존 팁 유지 + 빈 칸 ${topUpD2.addedCount}개 최소 보충 반영됨 ✓`,
    );
  };

  const applyD2StartColPreset = (startCol: number, label: string) => {
    if (!adminPin || saving) return;
    const tpl = buildRecommendedD2Template(kit, sampleCount, startCol);
    setD2Bits(tpl.requiredBits);
    persistMasks(tpl.requiredBits, a2Bits, `D2 [${label}] 배치(${tpl.requiredBits.filter(Boolean).length}개) 반영됨 ✓`);
  };

  const applyA2TopUpInPlace = () => {
    if (!adminPin || saving || a2Ready) return;
    const next = [...a2Bits];
    let need = need200 - a2PresentCount;
    for (let i = 0; i < 96 && need > 0; i++) {
      if (!next[i]) {
        next[i] = true;
        need--;
      }
    }
    setA2Bits(next);
    persistMasks(d2Bits, next, `A2 기존 팁 유지 + ${need200 - a2PresentCount}개 최소 보충 반영됨 ✓`);
  };

  const applyAllOrClear = (rack: 'd2' | 'a2', fill: boolean) => {
    if (!adminPin || saving) return;
    const next = new Array<boolean>(96).fill(fill);
    if (rack === 'd2') {
      setD2Bits(next);
      persistMasks(next, a2Bits, fill ? 'D2 새 팁랙(96/96) 적용됨 ✓' : 'D2 전체 비움(0/96) 적용됨 ✓');
    } else {
      setA2Bits(next);
      persistMasks(d2Bits, next, fill ? 'A2 새 팁랙(96/96) 적용됨 ✓' : 'A2 전체 비움(0/96) 적용됨 ✓');
    }
  };

  const modeBadge =
    fullCols > 0 && rem > 0
      ? `8채널 전체(${fullCols}열) + 부분 ${rem}채널 동시`
      : fullCols > 0
        ? `8채널 전체(${fullCols}열)`
        : rem === 1
          ? '1팁(SINGLE) 모드'
          : `부분 ${rem}채널 동시 피펫팅`;

  const d2ShortageParts = [
    simD2.missingAll > 0 ? `8채널 ${simD2.missingAll}열` : null,
    simD2.missingPartial > 0 ? `부분${rem}채널 ${simD2.missingPartial}블록` : null,
    simD2.missing1ch > 0 ? `1채널 ${simD2.missing1ch}개` : null,
  ].filter(Boolean);
  const d2WarnText = !simD2.readyOnD2
    ? d2ShortageParts.length > 0
      ? `D2 부족(${d2ShortageParts.join(' · ')} → 아래 주황 점선 ${topUpD2.addedCount}개만 보충하거나 B4 여분 팁랙 자동 스왑)`
      : `D2 1랙 파킹 예약 초과(필요 ${tipStatus.d2_1000.needed_tips}개) → D2 건드리지 말고 B4 여분 1000 µL만 올리면 자동 스왑`
    : null;

  const sampleFlexRuleKo =
    fullCols === 0 && rem > 1
      ? `${sampleCount}샘플은 팁을 1열로 옮길 필요 없이, 아무 열에나 위쪽부터 ${rem}개 연속(${ROW_LABELS[0]}~${ROW_LABELS[rem - 1]} 또는 아래 ${rem}개) × ${partialPicks}블록 + 1채널 ${p1Picks}개만 있으면 자동 실행됩니다.`
      : fullCols > 0 && rem > 0
        ? `${sampleCount}샘플은 아무 열에나 온전한 8개 열 × ${allPicks}열 + ${rem}개 연속 × ${partialPicks}블록 + 1채널 ${p1Picks}개가 있으면 위치와 무관하게 자동 실행됩니다.`
        : fullCols > 0
          ? `${sampleCount}샘플은 아무 열에나 온전한 8개 열 × ${allPicks}열 + 1채널 ${p1Picks}개가 있으면 위치와 무관하게 8채널로 자동 실행됩니다.`
          : `1샘플은 아무 위치에나 1000 µL 팁 ${tipStatus.d2_1000.needed_tips}개만 있으면 위치 상관없이 자동 실행됩니다.`;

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
              ? '✅ 손으로 팁을 옮길 필요 없습니다! 현재 남은 위치 그대로 자동 실행 가능'
              : d2ShortageParts.length === 0 && simD2.needsPreReserveSwap && a2Ready
                ? '📦 B4 여분 1000 µL 팁랙 배치 권장 (D2 팁 이동 불필요 · 자동 스왑):'
                : '⚠️ 팁 보충 또는 여분 팁랙(B4/C4) 필요:'}
          </strong>{' '}
          {simD2.readyOnD2 && a2Ready
            ? `현재 체크된 팁(${plannedD2ColsText ? `D2 ${plannedD2ColsText}` : `D2 ${d2PresentCount}개`} · A2 ${a2PresentCount}개)으로 [${modeBadge}] 즉시 실행 가능${
                tipStatus.remaining_runs_estimate && tipStatus.remaining_runs_estimate > 0
                  ? ` (현재 ${sampleCount}샘플 기준 약 ${tipStatus.remaining_runs_estimate}회 연속 가능)`
                  : ''
              }.`
            : [
                d2WarnText,
                !a2Ready
                  ? `A2 200 µL ${need200 - a2PresentCount}개 부족 (빈 칸에 추가하거나 C4 여분 자동 스왑)`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: '4px 10px', fontSize: 11.5 }}
            disabled={!adminPin || saving || recentTipRuns.length === 0}
            onClick={() => handleSyncTipsFromLogs()}
            title="최근 완료된 Miniprep 실행 로그를 기반으로 D2/A2 잔여 팁 위치를 자동 계산하고 바로 추천합니다"
          >
            📜 지난 로그로 남은 팁 계산 ({recentTipRuns.length}건)
          </button>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 9px', fontSize: 11.5 }}
            onClick={() => setShowTipLogs((v) => !v)}
          >
            {showTipLogs ? '로그 닫기 ▲' : '로그 선택 ▼'}
          </button>
          {!simD2.readyOnD2 && (
            <label style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showRequiredGuide}
                onChange={(e) => setShowRequiredGuide(e.target.checked)}
              />
              최소 보충 위치 표시
            </label>
          )}
          {savedNotice && <span className="applied-pill">{savedNotice}</span>}
        </div>
      </div>

      {/* Sample-count-aware placement rule & alternative options (no forced Column 1!) */}
      <div className="plate-alt-row" style={{ marginBottom: 10 }}>
        <span className="plate-alt-label">💡 {sampleFlexRuleKo}</span>
        {!simD2.readyOnD2 && topUpD2.addedCount > 0 && (
          <button
            type="button"
            className="plate-alt-chip active"
            disabled={!adminPin || saving}
            onClick={applyD2TopUpInPlace}
            title="이미 꽂혀 있는 팁은 그대로 두고 부족한 빈 칸에만 최소한으로 추가 꽂았을 때 클릭"
          >
            ➕ 기존 팁 유지 + {topUpD2.addedCount}개만 최소 보충
          </button>
        )}
        <button
          type="button"
          className="plate-alt-chip"
          disabled={!adminPin || saving}
          onClick={() => applyD2StartColPreset(rightStartCol, `오른쪽 ${rightStartCol + 1}~12열`)}
          title={`왼쪽 열을 다 썼을 때, 오른쪽 ${rightStartCol + 1}~12열에 팁이 남아있는 상태로 체크`}
        >
          ▶ 오른쪽({rightStartCol + 1}~12열)에 배치
        </button>
        <button
          type="button"
          className="plate-alt-chip"
          disabled={!adminPin || saving}
          onClick={() => applyD2StartColPreset(0, `왼쪽 1~${needColsApprox}열`)}
          title={`1~${needColsApprox}열에 최소 팁만 배치한 상태로 체크`}
        >
          ◀ 왼쪽(1~{needColsApprox}열)에 배치
        </button>
      </div>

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
              남은 팁 <strong>{d2PresentCount}/96</strong> · 이번 필요{' '}
              <strong>{tipStatus.d2_1000.needed_tips}개</strong>
            </span>
          </div>

          <div className="tip-toolbar">
            {!simD2.readyOnD2 && topUpD2.addedCount > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={!adminPin || saving}
                onClick={applyD2TopUpInPlace}
                title="기존 팁은 옮기지 않고 부족한 빈 칸에만 최소 보충"
              >
                ➕ 최소 {topUpD2.addedCount}개 보충 완료 체크
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyAllOrClear('d2', true)}
            >
              🆕 새 팁랙 (96/96)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyAllOrClear('d2', false)}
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
                disabled={!adminPin || saving}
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
                  const topUpRole = topUpD2.topUpRole[idx];
                  const isMissingReq = showRequiredGuide && !simD2.readyOnD2 && !present && topUpRole !== 'none';

                  let stateCls = 'empty';
                  if (sim === 'blocked') stateCls = 'blocked';
                  else if (present && sim === 'sim_all') stateCls = 'sim-all';
                  else if (present && sim === 'sim_partial') stateCls = 'sim-partial';
                  else if (present && sim === 'sim_1ch') stateCls = 'sim-1ch';
                  else if (present) stateCls = 'present';

                  const reqRing = isMissingReq ? `req-missing req-${topUpRole}` : '';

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
                              ? ' → 이번 실행: 좌 1채널(Step1/EtOH) 사용'
                              : sim === 'blocked'
                                ? ' → ⚠️ 위쪽 팁이 부분 8채널을 가로막음!'
                                : isMissingReq
                                  ? ' → ➕ 기존 팁 유지 시 여기만 추가 보충 추천'
                                  : ''
                      }`}
                    />
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          <div className="tip-map-legend">
            <span><i className="dot sim-all" />8ch 전체</span>
            <span><i className="dot sim-partial" />부분 {rem > 0 ? `${rem}ch` : '8ch'}</span>
            <span><i className="dot sim-1ch" />1ch(자투리 우선)</span>
            <span><i className="dot avail" />여유 팁</span>
            {!simD2.readyOnD2 && <span><i className="dot req-ring" />최소 보충 추천</span>}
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
                좌 1채널 전용 · 위치 무관
              </span>
            </div>
            <span>
              남은 팁 <strong>{a2PresentCount}/96</strong> · 이번 필요{' '}
              <strong>{need200}개</strong> (용출 {elutionVolumeUl} µL)
            </span>
          </div>

          <div className="tip-toolbar">
            {!a2Ready && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={!adminPin || saving}
                onClick={applyA2TopUpInPlace}
                title="기존 200 µL 팁은 옮기지 않고 부족한 개수만 빈 칸에 추가 보충"
              >
                ➕ 부족 {need200 - a2PresentCount}개 보충 완료 체크
              </button>
            )}
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyAllOrClear('a2', true)}
            >
              🆕 새 팁랙 (96/96)
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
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
                disabled={!adminPin || saving}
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
                  const reqRing = !a2Ready && showRequiredGuide && !present && idx < need200 ? 'req-missing' : '';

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
              {adminPin ? '칸 클릭·드래그 / 열 번호 클릭으로 체크' : '상단 담당자 PIN 해제 후 체크 가능'}
            </span>
          </div>
        </div>
      </div>

      {showTipLogs && (
        <div className="plate-logs-panel" style={{ marginTop: 10 }}>
          <div className="plate-logs-header">
            <strong>📜 지난 Miniprep 실행 로그 (현재 팁랙에서 돌린 실행만 골라 남은 팁 자동 계산)</strong>
            {selectedTipRunIds.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                disabled={!adminPin || saving}
                onClick={() => handleSyncTipsFromLogs(selectedTipRunIds)}
              >
                선택한 {selectedTipRunIds.length}건으로 남은 팁 계산
              </button>
            )}
          </div>
          {recentTipRuns.length === 0 ? (
            <div style={{ fontSize: 12, color: '#64748b', padding: '8px 0' }}>
              아직 완료된 Miniprep 실행 로그가 없습니다. 첫 실행이 완료되면 남은 팁이 자동으로 계산됩니다.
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

      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 8, lineHeight: 1.45 }}>
        <strong>사용 방법:</strong> ① 실행이 끝나면 잔여 팁 위치가 자동 차감되며, 상단 <strong>[📜 지난 로그로 남은 팁 계산]</strong> 또는 <strong>[로그 선택 ▼]</strong>으로 현재 팁랙에 해당하는 실행만 골라 즉시 복원할 수 있습니다. ② <strong>팁을 손으로 1열로 옮길 필요 없이</strong> 현재 남은 위치를 그대로 사용하며, 부족할 때만 <strong>[➕ 최소 보충]</strong> 또는 <strong>B4·C4 여분 팁랙</strong>을 올려두면 자동 스왑됩니다.
      </div>
    </div>
  );
};
