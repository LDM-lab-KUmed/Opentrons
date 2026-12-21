import React from 'react';
import type { WellAssignment } from '../types';

const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const COLS = Array.from({ length: 12 }, (_, i) => i + 1);

const PALETTE = [
  { bg: '#e0f2fe', border: '#38bdf8', text: '#0369a1' },
  { bg: '#dcfce7', border: '#4ade80', text: '#15803d' },
  { bg: '#fef3c7', border: '#fbbf24', text: '#b45309' },
  { bg: '#fce7f3', border: '#f472b6', text: '#be185d' },
  { bg: '#ede9fe', border: '#a78bfa', text: '#6d28d9' },
  { bg: '#ffedd5', border: '#fb923c', text: '#c2410c' },
  { bg: '#ccfbf1', border: '#2dd4bf', text: '#0f766e' },
  { bg: '#fee2e2', border: '#f87171', text: '#b91c1c' },
  { bg: '#e0e7ff', border: '#818cf8', text: '#4338ca' },
  { bg: '#ecfccb', border: '#a3e635', text: '#4d7c0f' },
];

interface Props {
  wells: WellAssignment[];
}

export const PlateMap96: React.FC<Props> = ({ wells }) => {
  const byPos = new Map<string, WellAssignment>();
  const requesterColors = new Map<string, (typeof PALETTE)[number]>();
  let colorIdx = 0;

  for (const w of wells) {
    if (w.plate_index === 1) {
      byPos.set(w.well_pos, w);
      if (w.slot_type === 'sample' && w.requester_name && !requesterColors.has(w.requester_name)) {
        requesterColors.set(w.requester_name, PALETTE[colorIdx % PALETTE.length]);
        colorIdx++;
      }
    }
  }

  return (
    <div className="plate-wrapper">
      <div className="plate-legend">
        {Array.from(requesterColors.entries()).map(([name, style]) => (
          <span
            key={name}
            className="legend-chip"
            style={{
              backgroundColor: style.bg,
              borderColor: style.border,
              color: style.text,
            }}
          >
            <span className="legend-dot" style={{ backgroundColor: style.border }} />
            {name}
          </span>
        ))}
        <span className="legend-chip blank-chip">BLANK (빈칸 격리)</span>
        <span className="legend-chip empty-chip">미사용</span>
      </div>

      <div className="plate-chassis">
        <div className="plate-grid" role="grid" aria-label="96-well plate map">
          <div className="plate-corner" title="A1 기준 방향 (좌상단)">
            A1
          </div>
          {COLS.map((c) => (
            <div key={c} className="plate-col-header">
              {c}
            </div>
          ))}

          {ROWS.map((row) => (
            <React.Fragment key={row}>
              <div className="plate-row-header">{row}</div>
              {COLS.map((col) => {
                const pos = `${row}${col}`;
                const w = byPos.get(pos);

                if (w?.slot_type === 'sample') {
                  const style = requesterColors.get(w.requester_name ?? '') ?? PALETTE[0];
                  return (
                    <div
                      key={pos}
                      className="well-cell sample"
                      style={{
                        backgroundColor: style.bg,
                        borderColor: style.border,
                        color: style.text,
                      }}
                      title={`${pos} · ${w.requester_name ?? ''} · ${w.sample_label}`}
                    >
                      <span className="well-pos">{pos}</span>
                      <span className="well-label">{w.sample_label}</span>
                    </div>
                  );
                }

                if (w?.slot_type === 'blank') {
                  return (
                    <div
                      key={pos}
                      className="well-cell blank"
                      title={`${pos} · BLANK (신청자 간 빈칸 격리)`}
                    >
                      <span className="well-pos">{pos}</span>
                      <span className="well-label">BLANK</span>
                    </div>
                  );
                }

                return (
                  <div key={pos} className="well-cell empty" title={`${pos} · 미사용`}>
                    <span className="well-pos">{pos}</span>
                    <span className="well-dot" />
                  </div>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
};
