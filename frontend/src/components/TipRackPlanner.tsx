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
 * Builds the exact recommended minimum 96-well template on D2 so 8-channel ALL & PARTIAL_COLUMN
 * ALWAYS work with zero collisions (up to 96 tips on D2; overflow covered by B4 spare rack).
 */
function buildRecommendedD2Template(kit: 'maglisto' | 'dabead', nSamples: number) {
  const { rem, allPicks, partialPicks, p1Picks } = getD2PickCounts(kit, nSamples);
  const role = new Array<'none' | 'all' | 'partial' | '1ch'>(96).fill('none');
  const grid = Array.from({ length: 12 }, () => new Array<boolean>(8).fill(false));

  // 1) Reserve intact full columns for 8ch ALL
  let colCursor = 0;
  for (let k = 0; k < allPicks && colCursor < 12; k++) {
    for (let r = 0; r < 8; r++) {
      grid[colCursor][r] = true;
      role[colCursor * 8 + r] = 'all';
    }
    colCursor++;
  }

  // 2) Pack contiguous top-to-bottom rem-tip blocks for 8ch PARTIAL_COLUMN
  let pRem = partialPicks;
  while (pRem > 0 && colCursor < 12) {
    let rowCursor = 0;
    while (pRem > 0 && rowCursor + rem <= 8) {
      for (let r = rowCursor; r < rowCursor + rem; r++) {
        grid[colCursor][r] = true;
        role[colCursor * 8 + r] = 'partial';
      }
      rowCursor += rem;
      pRem--;
    }
    colCursor++;
  }

  // 3) Place p1 (Step 1 + EtOH) single tips cleanly into remaining empty slots
  let s1Rem = p1Picks;
  for (let c = colCursor; c < 12 && s1Rem > 0; c++) {
    for (let r = 0; r < 8 && s1Rem > 0; r++) {
      grid[c][r] = true;
      role[c * 8 + r] = '1ch';
      s1Rem--;
    }
  }
  for (let c = 0; c < colCursor && s1Rem > 0; c++) {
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
  return { requiredBits, role, overflowNeedsB4: allPicks + partialPicks > 0 && (pRem > 0 || s1Rem > 0) };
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

  const dragRef = useRef<{ rack: 'd2' | 'a2'; value: boolean } | null>(null);
  const d2LatestRef = useRef(d2Bits);
  const a2LatestRef = useRef(a2Bits);
  d2LatestRef.current = d2Bits;
  a2LatestRef.current = a2Bits;

  useEffect(() => {
    setD2Bits(maskToBits(tipStatus.d2_1000.present_mask));
    setA2Bits(maskToBits(tipStatus.a2_200.present_mask));
  }, [tipStatus.d2_1000.present_mask, tipStatus.a2_200.present_mask]);

  const persistMasks = useCallback(
    async (nextD2: boolean[], nextA2: boolean[], msg = '팁 위치가 서버에 저장되었습니다 ✓') => {
      if (!adminPin) return;
      setSaving(true);
      try {
        await api.setTipInventory(
          {
            d2_present_mask: bitsToMask(nextD2),
            a2_present_mask: bitsToMask(nextA2),
          },
          adminPin,
        );
        setSavedNotice(msg);
        onUpdated();
        window.setTimeout(() => setSavedNotice(null), 2200);
      } catch {
        setSavedNotice('저장 실패 (담당자 PIN을 확인하세요)');
      } finally {
        setSaving(false);
      }
    },
    [adminPin, onUpdated],
  );

  const finishDrag = useCallback(() => {
    if (!dragRef.current) return;
    const finishedRack = dragRef.current.rack;
    dragRef.current = null;
    if (adminPin) {
      persistMasks(
        d2LatestRef.current,
        a2LatestRef.current,
        finishedRack === 'd2' ? 'D2 1000 µL 팁 위치 저장됨 ✓' : 'A2 200 µL 팁 위치 저장됨 ✓',
      );
    }
  }, [adminPin, persistMasks]);

  useEffect(() => {
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [finishDrag]);

  const recD2 = useMemo(() => buildRecommendedD2Template(kit, sampleCount), [kit, sampleCount]);
  const simD2 = useMemo(() => simulateUserD2Mask(kit, sampleCount, d2Bits), [kit, sampleCount, d2Bits]);
  const { fullCols, rem } = useMemo(() => getD2PickCounts(kit, sampleCount), [kit, sampleCount]);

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

  const applyRequiredPreset = (rack: 'd2' | 'a2') => {
    if (!adminPin || saving) return;
    if (rack === 'd2') {
      const next = [...recD2.requiredBits];
      setD2Bits(next);
      persistMasks(next, a2Bits, `D2 필수 8채널 위치(${next.filter(Boolean).length}개) 자동 체크됨 ✓`);
    } else {
      const next = Array.from({ length: 96 }, (_, i) => i < need200);
      setA2Bits(next);
      persistMasks(d2Bits, next, `A2 필수 200 µL 위치(${need200}개) 자동 체크됨 ✓`);
    }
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
      ? `D2 부족(${d2ShortageParts.join(' · ')} → 채우거나 B4 여분 자동 스왑)`
      : `D2 1랙 파킹 예약 초과(필요 ${tipStatus.d2_1000.needed_tips}개) → B4 여분 1000 µL 필수 (자동 스왑)`
    : null;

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
              ? '✅ 8채널 멀티채널 100% 준비 완료!'
              : d2ShortageParts.length === 0 && simD2.needsPreReserveSwap && a2Ready
                ? '📦 B4 여분 1000 µL 팁랙 배치 필수 (자동 스왑 예정):'
                : '⚠️ 팁 배치 확인 필요 (아래 주황색 점선 위치에 팁을 꽂거나 B4/C4 여분 배치):'}
          </strong>{' '}
          {simD2.readyOnD2 && a2Ready
            ? `현재 체크된 팁 위치만으로 [${modeBadge}] 충돌 없이 실행됩니다. (D2 ${d2PresentCount}개 · A2 ${a2PresentCount}개)`
            : [
                d2WarnText,
                !a2Ready
                  ? `A2 200 µL ${need200 - a2PresentCount}개 부족 (채우거나 C4 여분 자동 스왑)`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showRequiredGuide}
              onChange={(e) => setShowRequiredGuide(e.target.checked)}
            />
            필수 배치 위치 표시
          </label>
          {savedNotice && <span className="applied-pill">{savedNotice}</span>}
        </div>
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
              체크됨 <strong>{d2PresentCount}/96</strong> · 이번 필요{' '}
              <strong>{tipStatus.d2_1000.needed_tips}개</strong>
            </span>
          </div>

          <div className="tip-toolbar">
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyRequiredPreset('d2')}
              title="강조된 필수 8채널 위치에만 팁을 꽂았을 때 한 번에 체크"
            >
              ★ 필수 위치만 배치함 체크
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyAllOrClear('d2', true)}
            >
              새 팁랙 (96/96)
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
                  const isReq = showRequiredGuide && recD2.requiredBits[idx];
                  const reqRole = recD2.role[idx];
                  const isMissingReq = isReq && !present && !simD2.readyOnD2;

                  let stateCls = 'empty';
                  if (sim === 'blocked') stateCls = 'blocked';
                  else if (present && sim === 'sim_all') stateCls = 'sim-all';
                  else if (present && sim === 'sim_partial') stateCls = 'sim-partial';
                  else if (present && sim === 'sim_1ch') stateCls = 'sim-1ch';
                  else if (present) stateCls = 'present';

                  const reqRing = isMissingReq
                    ? `req-missing req-${reqRole}`
                    : isReq && !present
                      ? `req-hint req-${reqRole}`
                      : '';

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
                          ? ' → 8채널 전체 사용'
                          : sim === 'sim_partial'
                            ? ` → 부분 ${rem}채널 동시 사용`
                            : sim === 'sim_1ch'
                              ? ' → 좌 1채널(Step1/EtOH) 사용'
                              : sim === 'blocked'
                                ? ' → ⚠️ 위쪽 팁이 부분 8채널을 가로막음!'
                                : isMissingReq
                                  ? ' → ★ 8채널 필수 배치 권장 위치'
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
            <span><i className="dot req-ring" />필수 배치 위치</span>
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

          <div className="tip-toolbar">
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyRequiredPreset('a2')}
              title={`이번 실행에 꼭 필요한 ${need200}개 위치만 한 번에 체크`}
            >
              ★ 필수 {need200}개만 배치함 체크
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              disabled={!adminPin || saving}
              onClick={() => applyAllOrClear('a2', true)}
            >
              새 팁랙 (96/96)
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
                  const isReq = showRequiredGuide && idx < need200;
                  const isMissingReq = isReq && !present && !a2Ready;

                  const stateCls = present
                    ? isPlanned
                      ? 'sim-200'
                      : 'present-200'
                    : 'empty';
                  const reqRing = isMissingReq ? 'req-missing' : '';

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
            <span><i className="dot req-ring" />필수 배치 위치</span>
            <span style={{ marginLeft: 'auto', color: '#64748b' }}>
              {adminPin ? '칸 클릭·드래그 / 열 번호 클릭으로 체크' : '상단 담당자 PIN 해제 후 체크 가능'}
            </span>
          </div>
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 8, lineHeight: 1.45 }}>
        <strong>사용 방법:</strong> ① 위 지도에서 <strong>필수 위치(점선/색상)</strong>를 보고 실제 팁랙에 팁을 꽂은 뒤, ② <strong>클릭·드래그</strong> 또는 <strong>[★ 필수 위치만 배치함 체크]</strong>로 실제 팁이 있는 칸을 표시하세요. 체크된 96칸 위치가 Opentrons Flex 프로토콜에 그대로 전달되어 빈 칸은 절대 집지 않고 <strong>8채널·부분 8채널</strong>로 안전하게 동작합니다.
      </div>
    </div>
  );
};
