import React from 'react';
import type { WellAssignment } from '../types';

const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const COLS = Array.from({ length: 12 }, (_, i) => i + 1);

const PALETTE = [
  '#dbeafe',
  '#dcfce7',
  '#fef3c7',
  '#fce7f3',
  '#e0e7ff',
  '#ffedd5',
  '#ccfbf1',
  '#f3e8ff',
  '#fee2e2',
  '#ecfccb',
];

interface Props {
  wells: WellAssignment[];
}

export const PlateMap96: React.FC<Props> = ({ wells }) => {
  const byPos = new Map<string, WellAssignment>();
  const requesterColors = new Map<string, string>();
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
        {Array.from(requesterColors.entries()).map(([name, color]) => (
          <span key={name} className="legend-chip" style={{ backgroundColor: color }}>
            {name}
          </span>
        ))}
        <span className="legend-chip blank-chip">BLANK (빈칸 격리)</span>
        <span className="legend-chip empty-chip">미사용</span>
      </div>

      <div className="plate-grid" role="grid" aria-label="96-well plate map">
        <div className="plate-corner" />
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
              let bg = '#f8fafc';
              let cls = 'well-cell empty';
              let title = `${pos}: 미사용`;
              let label = '';

              if (w) {
                if (w.slot_type === 'blank') {
                  bg = '#e2e8f0';
                  cls = 'well-cell blank';
                  title = `${pos}: BLANK (신청자 간 빈칸)`;
                  label = 'BLK';
                } else if (w.slot_type === 'sample') {
                  bg = requesterColors.get(w.requester_name ?? '') ?? '#dbeafe';
                  cls = 'well-cell sample';
                  title = `${pos}: ${w.requester_name ?? ''} / ${w.sample_label}`;
                  label = w.sample_label;
                }
              }

              return (
                <div key={pos} className={cls} style={{ backgroundColor: bg }} title={title}>
                  <span className="well-pos">{pos}</span>
                  <span className="well-label">{label}</span>
                </div>
              );
            })}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};
