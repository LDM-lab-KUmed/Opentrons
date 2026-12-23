use crate::models::SampleRequest;

pub const ROWS: [char; 8] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
pub const WELLS_PER_PLATE: usize = 96;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedWell {
    pub request_id: Option<i64>,
    pub plate_index: i32,
    pub well_pos: String,
    pub slot_type: String, // sample | blank
    pub sample_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappingResult {
    pub wells: Vec<PlannedWell>,
    pub assigned_request_ids: Vec<i64>,
    pub deferred_request_ids: Vec<i64>,
}

/// Convert 0-based column-major index (0..96) into standard 96-well coordinate (A1..H12).
/// Column-major order: 0=A1, 1=B1, ..., 7=H1, 8=A2, ..., 95=H12.
pub fn index_to_well_pos(idx: usize) -> String {
    let col = (idx / 8) + 1;
    let row = ROWS[idx % 8];
    format!("{}{}", row, col)
}

/// Assign queued sample requests onto a 96-well plate (column-major) according to `gap_policy`.
///
/// Supported policies:
/// - `none`: Pack samples back-to-back with no blank wells.
/// - `one_well`: Insert 1 explicit `blank` well between consecutive requesters.
/// - `new_column` (default): Fill remainder of current column with `blank` wells so the next requester starts at row A of the next column (optimal for 8-channel pipette).
/// - `one_column`: Start next requester on a new column AND leave 1 full blank column (8 blank wells) between requesters.
///
/// If a request does not fit in the remaining wells of plate 1 (when `allow_multi_plate` is false),
/// it is added to `deferred_request_ids`.
pub fn assign_wells(
    requests: &[SampleRequest],
    gap_policy: &str,
    allow_multi_plate: bool,
) -> MappingResult {
    let mut wells: Vec<PlannedWell> = Vec::new();
    let mut assigned_request_ids: Vec<i64> = Vec::new();
    let mut deferred_request_ids: Vec<i64> = Vec::new();

    let mut plate_index: i32 = 1;
    let mut cursor: usize = 0;
    let mut has_assigned_any = false;

    for req in requests {
        if req.status != "queued" && req.status != "assigned" {
            continue;
        }
        let count = req.sample_count.max(0) as usize;
        if count == 0 {
            continue;
        }

        // Compute gap wells required BEFORE this requester (only if a previous requester exists on this plate)
        let mut gap_indices: Vec<usize> = Vec::new();
        let mut start_cursor = cursor;

        if has_assigned_any && cursor > 0 {
            match gap_policy {
                "none" => {}
                "one_well" => {
                    if start_cursor < WELLS_PER_PLATE {
                        gap_indices.push(start_cursor);
                        start_cursor += 1;
                    }
                }
                "new_column" => {
                    let rem = start_cursor % 8;
                    if rem != 0 {
                        let pad = 8 - rem;
                        for offset in 0..pad {
                            if start_cursor + offset < WELLS_PER_PLATE {
                                gap_indices.push(start_cursor + offset);
                            }
                        }
                        start_cursor += pad;
                    }
                }
                "one_column" => {
                    // Finish current partial column if needed
                    let rem = start_cursor % 8;
                    if rem != 0 {
                        let pad = 8 - rem;
                        for offset in 0..pad {
                            if start_cursor + offset < WELLS_PER_PLATE {
                                gap_indices.push(start_cursor + offset);
                            }
                        }
                        start_cursor += pad;
                    }
                    // Add 1 full blank column (8 wells)
                    for offset in 0..8 {
                        if start_cursor + offset < WELLS_PER_PLATE {
                            gap_indices.push(start_cursor + offset);
                        }
                    }
                    start_cursor += 8;
                }
                _ => {
                    // Fallback to new_column
                    let rem = start_cursor % 8;
                    if rem != 0 {
                        let pad = 8 - rem;
                        for offset in 0..pad {
                            if start_cursor + offset < WELLS_PER_PLATE {
                                gap_indices.push(start_cursor + offset);
                            }
                        }
                        start_cursor += pad;
                    }
                }
            }
        }

        // Check capacity on current plate
        if start_cursor + count > WELLS_PER_PLATE {
            if allow_multi_plate && count <= WELLS_PER_PLATE {
                plate_index += 1;
                start_cursor = 0;
                gap_indices.clear();
            } else {
                deferred_request_ids.push(req.id);
                continue;
            }
        }

        // Emit explicit blank slots
        for idx in gap_indices {
            wells.push(PlannedWell {
                request_id: None,
                plate_index,
                well_pos: index_to_well_pos(idx),
                slot_type: "blank".to_string(),
                sample_label: "BLANK".to_string(),
            });
        }

        // Emit sample slots
        let prefix = if req.sample_prefix.trim().is_empty() {
            req.requester_name.trim().to_string()
        } else {
            req.sample_prefix.trim().to_string()
        };

        for i in 0..count {
            let idx = start_cursor + i;
            wells.push(PlannedWell {
                request_id: Some(req.id),
                plate_index,
                well_pos: index_to_well_pos(idx),
                slot_type: "sample".to_string(),
                sample_label: format!("{}_{:02}", prefix, i + 1),
            });
        }

        cursor = start_cursor + count;
        has_assigned_any = true;
        assigned_request_ids.push(req.id);
    }

    MappingResult {
        wells,
        assigned_request_ids,
        deferred_request_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn mock_req(id: i64, name: &str, count: i32, prefix: &str) -> SampleRequest {
        SampleRequest {
            id,
            batch_id: 1,
            requester_name: name.to_string(),
            sample_count: count,
            sample_prefix: prefix.to_string(),
            note: String::new(),
            status: "queued".to_string(),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        }
    }

    #[test]
    fn test_new_column_policy_column_major() {
        let reqs = vec![mock_req(1, "Kim", 3, "K"), mock_req(2, "Lee", 4, "L")];
        let res = assign_wells(&reqs, "new_column", false);
        assert_eq!(res.assigned_request_ids, vec![1, 2]);
        assert!(res.deferred_request_ids.is_empty());

        // Kim: A1, B1, C1; Blanks: D1..H1 (5 wells); Lee: A2..D2
        assert_eq!(res.wells[0].well_pos, "A1");
        assert_eq!(res.wells[0].slot_type, "sample");
        assert_eq!(res.wells[2].well_pos, "C1");
        assert_eq!(res.wells[3].well_pos, "D1");
        assert_eq!(res.wells[3].slot_type, "blank");
        assert_eq!(res.wells[7].well_pos, "H1");
        assert_eq!(res.wells[7].slot_type, "blank");
        assert_eq!(res.wells[8].well_pos, "A2");
        assert_eq!(res.wells[8].slot_type, "sample");
        assert_eq!(res.wells[8].sample_label, "L_01");
    }

    #[test]
    fn test_one_well_policy() {
        let reqs = vec![mock_req(1, "Kim", 3, "K"), mock_req(2, "Lee", 2, "L")];
        let res = assign_wells(&reqs, "one_well", false);
        assert_eq!(res.wells.len(), 6);
        assert_eq!(res.wells[3].well_pos, "D1");
        assert_eq!(res.wells[3].slot_type, "blank");
        assert_eq!(res.wells[4].well_pos, "E1");
        assert_eq!(res.wells[4].sample_label, "L_01");
    }

    #[test]
    fn test_one_column_policy() {
        let reqs = vec![mock_req(1, "Kim", 8, "K"), mock_req(2, "Lee", 2, "L")];
        let res = assign_wells(&reqs, "one_column", false);
        // Col 1: Kim (8), Col 2: Blank (8), Col 3: Lee (A3, B3)
        assert_eq!(res.wells.len(), 18);
        assert_eq!(res.wells[8].well_pos, "A2");
        assert_eq!(res.wells[8].slot_type, "blank");
        assert_eq!(res.wells[16].well_pos, "A3");
        assert_eq!(res.wells[16].slot_type, "sample");
    }

    #[test]
    fn test_overflow_defers_when_single_plate() {
        let reqs = vec![mock_req(1, "Kim", 90, "K"), mock_req(2, "Lee", 10, "L")];
        let res = assign_wells(&reqs, "new_column", false);
        assert_eq!(res.assigned_request_ids, vec![1]);
        assert_eq!(res.deferred_request_ids, vec![2]);
    }

    #[test]
    fn test_mathematical_invariants_exhaustive() {
        use std::collections::HashSet;
        let policies = ["none", "one_well", "new_column", "one_column"];
        let shapes: &[&[i32]] = &[
            &[1],
            &[32],
            &[96],
            &[96, 1],
            &[1, 1, 1, 1, 1, 1, 1, 1, 1],
            &[3, 5, 7, 11, 13],
            &[8, 8, 8, 8],
            &[90, 10, 2],
            &[95, 1],
            &[48, 48],
            &[0, 4, 0, 6],
        ];
        for policy in policies {
            for shape in shapes {
                let reqs: Vec<SampleRequest> = shape
                    .iter()
                    .enumerate()
                    .map(|(i, &c)| mock_req((i + 1) as i64, &format!("U{}", i + 1), c, ""))
                    .collect();
                let res = assign_wells(&reqs, policy, false);

                // Invariant 1: Every assigned/deferred request is disjoint and covers all non-zero queued requests
                let assigned_set: HashSet<i64> = res.assigned_request_ids.iter().copied().collect();
                let deferred_set: HashSet<i64> = res.deferred_request_ids.iter().copied().collect();
                assert!(assigned_set.is_disjoint(&deferred_set));
                let nonzero_count = shape.iter().filter(|&&c| c > 0).count();
                assert_eq!(assigned_set.len() + deferred_set.len(), nonzero_count);

                // Invariant 2: No duplicate (plate_index, well_pos) and all coordinates valid A1..H12
                let mut seen_wells: HashSet<(i32, String)> = HashSet::new();
                for w in &res.wells {
                    assert_eq!(w.plate_index, 1);
                    let row = w.well_pos.chars().next().unwrap();
                    let col: usize = w.well_pos[1..].parse().unwrap();
                    assert!(ROWS.contains(&row));
                    assert!((1..=12).contains(&col));
                    assert!(seen_wells.insert((w.plate_index, w.well_pos.clone())));
                }

                // Invariant 3: Exact sample count conservation
                let expected_samples: usize = reqs
                    .iter()
                    .filter(|r| assigned_set.contains(&r.id))
                    .map(|r| r.sample_count as usize)
                    .sum();
                let actual_samples = res.wells.iter().filter(|w| w.slot_type == "sample").count();
                assert_eq!(actual_samples, expected_samples);
                assert!(res.wells.len() <= WELLS_PER_PLATE);

                // Invariant 4: Exact policy-specific isolation between distinct requesters
                for win in res.wells.windows(2) {
                    if win[0].slot_type == "sample" && win[1].slot_type == "sample" && win[0].request_id != win[1].request_id {
                        let col0: usize = win[0].well_pos[1..].parse().unwrap();
                        let col1: usize = win[1].well_pos[1..].parse().unwrap();
                        match policy {
                            "one_well" | "one_column" => {
                                panic!("Missing blank well between requesters under policy={}", policy);
                            }
                            "new_column" => {
                                assert_ne!(col0, col1, "Two requesters shared a column under new_column");
                            }
                            _ => {}
                        }
                    }
                }
                if policy == "one_column" {
                    let mut prev_req_col: Option<(Option<i64>, usize)> = None;
                    for w in &res.wells {
                        if w.slot_type == "sample" {
                            let col: usize = w.well_pos[1..].parse().unwrap();
                            if let Some((pr, pc)) = prev_req_col {
                                if pr != w.request_id {
                                    assert!(col >= pc + 2, "one_column requires >=1 blank col between requesters");
                                }
                            }
                            prev_req_col = Some((w.request_id, col));
                        }
                    }
                }
            }
        }
    }
}
