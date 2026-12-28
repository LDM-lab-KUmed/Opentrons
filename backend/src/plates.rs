use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use crate::models::{
    PlateAlternativeOption, PlateInventoryRow, PlatePlanSummary, PlateRunLogItem, PlateSetInput,
    PlateStatusQuery, PlateStatusResponse, PlateSyncFromLogsInput, SseEvent,
};
use crate::poller::AppState;
use crate::routes::{err_resp, require_admin};
use crate::tips;

const ROW_CHARS: [char; 8] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

pub fn empty_plate_mask_96() -> String {
    "0".repeat(96)
}

/// Normalizes a 96-char column-major C2 plate mask ('1' = USED/dirty, '0' = CLEAN).
pub fn normalize_plate_mask_96(raw: &str) -> String {
    let mut out = String::with_capacity(96);
    for ch in raw.chars().take(96) {
        out.push(if ch == '1' { '1' } else { '0' });
    }
    while out.len() < 96 {
        out.push('0');
    }
    out
}

pub fn encode_plate_mask_4x24(mask: &str) -> [i32; 4] {
    let norm = normalize_plate_mask_96(mask);
    let bytes = norm.as_bytes();
    let mut out = [0i32; 4];
    for (k, slot) in out.iter_mut().enumerate() {
        let mut val = 0i32;
        for b in 0..24 {
            if bytes[k * 24 + b] == b'1' {
                val |= 1 << b;
            }
        }
        *slot = val;
    }
    out
}

pub fn count_used_wells(mask: &str) -> i32 {
    normalize_plate_mask_96(mask)
        .bytes()
        .filter(|&b| b == b'1')
        .count() as i32
}

fn build_col_order(preferred_start_col: i32) -> Vec<usize> {
    if (1..=12).contains(&preferred_start_col) {
        let start = (preferred_start_col - 1) as usize;
        let mut order = Vec::with_capacity(12);
        for offset in 0..12 {
            order.push((start + offset) % 12);
        }
        order
    } else {
        (0..12).collect()
    }
}

fn build_row_order(rem: usize, preferred_start_row: i32) -> Vec<usize> {
    if rem == 0 || rem > 8 {
        return vec![];
    }
    let max_start = 8 - rem;
    let mut order = Vec::with_capacity(max_start + 1);
    if (1..=8).contains(&preferred_start_row) {
        let pref = (preferred_start_row - 1) as usize;
        if pref <= max_start {
            order.push(pref);
        }
    }
    for r in 0..=max_start {
        if !order.contains(&r) {
            order.push(r);
        }
    }
    order
}

fn stage_info(kit: &str, n_samples: usize, elution_ul: i32) -> (usize, Vec<String>, Vec<char>) {
    let is_dabead = kit.eq_ignore_ascii_case("dabead");
    if is_dabead {
        let two_stage = elution_ul <= 30;
        if two_stage {
            (
                3,
                vec!["Crude".into(), "Clean".into(), "Polish".into()],
                vec!['1', '3', '4'],
            )
        } else {
            (2, vec!["Crude".into(), "Clean".into()], vec!['1', '3'])
        }
    } else {
        let can_polish = n_samples <= 24;
        let two_stage = elution_ul <= 30 && can_polish;
        if two_stage {
            (
                4,
                vec!["Crude".into(), "Inter".into(), "Clean".into(), "Polish".into()],
                vec!['1', '2', '3', '4'],
            )
        } else {
            (
                3,
                vec!["Crude".into(), "Inter".into(), "Clean".into()],
                vec!['1', '2', '3'],
            )
        }
    }
}

fn format_col_list(cols: &[usize]) -> String {
    if cols.is_empty() {
        return String::new();
    }
    let mut sorted: Vec<usize> = cols.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let is_contig = sorted.windows(2).all(|w| w[1] == w[0] + 1);
    if is_contig && sorted.len() > 1 {
        format!("{}~{}열", sorted[0] + 1, sorted[sorted.len() - 1] + 1)
    } else {
        sorted
            .iter()
            .map(|c| format!("{}열", c + 1))
            .collect::<Vec<_>>()
            .join("·")
    }
}

/// Deterministic C2 96-well deep-well plate allocator matching Python Flex protocols & Frontend UI bit-for-bit.
pub fn plan_c2_plate_run(
    kit: &str,
    sample_count: i32,
    elution_ul: i32,
    used_mask: &str,
    preferred_start_col: i32,
    preferred_start_row: i32,
) -> (PlatePlanSummary, Vec<PlateAlternativeOption>) {
    let n = sample_count.clamp(1, 32) as usize;
    let full_cols = n / 8;
    let rem = n % 8;
    let (stages, stage_names, stage_codes) = stage_info(kit, n, elution_ul);

    let norm = normalize_plate_mask_96(used_mask);
    let bytes = norm.as_bytes();
    let mut grid = [[false; 8]; 12];
    for (c, col) in grid.iter_mut().enumerate() {
        for (r, cell) in col.iter_mut().enumerate() {
            *cell = bytes[c * 8 + r] == b'1';
        }
    }

    type PlateAlloc = (Vec<Vec<usize>>, Option<(usize, Vec<usize>)>);
    let try_alloc = |g: &[[bool; 8]; 12], pref_c: i32, pref_r: i32| -> Option<PlateAlloc> {
        let col_order = build_col_order(pref_c);
        let mut reserved = [false; 12];

        // 1) Allocate ALL columns: need full_cols * stages completely clean columns
        let mut all_stage_cols: Vec<Vec<usize>> = vec![Vec::with_capacity(full_cols); stages];
        if full_cols > 0 {
            let clean_full: Vec<usize> = col_order
                .iter()
                .copied()
                .filter(|&c| g[c].iter().all(|&used| !used))
                .collect();
            if clean_full.len() < full_cols * stages {
                return None;
            }
            for s in 0..stages {
                for i in 0..full_cols {
                    let c = clean_full[s * full_cols + i];
                    all_stage_cols[s].push(c);
                    reserved[c] = true;
                }
            }
        }

        // 2) Allocate PARTIAL columns: need stages distinct non-reserved columns sharing same clean [r0..r0+rem)
        let mut partial_alloc: Option<(usize, Vec<usize>)> = None;
        if rem > 0 {
            let row_order = build_row_order(rem, pref_r);
            for r0 in row_order {
                let clean_partial: Vec<usize> = col_order
                    .iter()
                    .copied()
                    .filter(|&c| !reserved[c] && g[c][r0..r0 + rem].iter().all(|&used| !used))
                    .collect();
                if clean_partial.len() >= stages {
                    partial_alloc = Some((r0, clean_partial[..stages].to_vec()));
                    break;
                }
            }
            partial_alloc.as_ref()?;
        }

        Some((all_stage_cols, partial_alloc))
    };

    // Build clickable alternative clean zones for the user on the current plate
    let mut alternatives: Vec<PlateAlternativeOption> = Vec::new();
    let mut seen_signatures: Vec<String> = Vec::new();
    let candidate_rows: Vec<usize> = if rem > 0 {
        (0..=(8 - rem)).collect()
    } else {
        vec![0]
    };
    for &r0 in &candidate_rows {
        for c0 in 0..12usize {
            if let Some((all_sc, part_sc)) = try_alloc(&grid, (c0 + 1) as i32, (r0 + 1) as i32) {
                let mut cols_used: Vec<usize> = Vec::new();
                for stage_cols in &all_sc {
                    cols_used.extend(stage_cols.iter().copied());
                }
                let actual_r0 = if let Some((pr, ref pcols)) = part_sc {
                    cols_used.extend(pcols.iter().copied());
                    pr
                } else {
                    0
                };
                cols_used.sort_unstable();
                cols_used.dedup();
                let sig = format!("{}:{:?}", actual_r0, cols_used);
                if !seen_signatures.contains(&sig) {
                    seen_signatures.push(sig);
                    let row_lbl = if full_cols > 0 && rem > 0 {
                        format!(
                            "A~H + {}~{}행",
                            ROW_CHARS[actual_r0],
                            ROW_CHARS[actual_r0 + rem - 1]
                        )
                    } else if full_cols > 0 {
                        "A~H행".to_string()
                    } else if rem == 1 {
                        format!("{}행", ROW_CHARS[actual_r0])
                    } else {
                        format!("{}~{}행", ROW_CHARS[actual_r0], ROW_CHARS[actual_r0 + rem - 1])
                    };
                    alternatives.push(PlateAlternativeOption {
                        start_col: (cols_used.first().copied().unwrap_or(0) + 1) as i32,
                        start_row: (actual_r0 + 1) as i32,
                        label_ko: format!("{} ({})", format_col_list(&cols_used), row_lbl),
                        cols_used: cols_used.iter().map(|&c| (c + 1) as i32).collect(),
                    });
                    if alternatives.len() >= 6 {
                        break;
                    }
                }
            }
        }
        if alternatives.len() >= 6 {
            break;
        }
    }

    let (needs_new_plate, alloc, base_grid) =
        if let Some(a) = try_alloc(&grid, preferred_start_col, preferred_start_row) {
            (false, a, grid)
        } else {
            let fresh = [[false; 8]; 12];
            let a = try_alloc(&fresh, 0, 0)
                .unwrap_or_else(|| (vec![vec![]; stages], None));
            (true, a, fresh)
        };

    let (all_sc, part_sc) = alloc;
    let mut planned = [['0'; 8]; 12];
    let mut next_grid = base_grid;
    let mut all_used_cols: Vec<usize> = Vec::new();
    let mut planned_well_count = 0i32;

    for (s_idx, stage_cols) in all_sc.iter().enumerate() {
        let code = stage_codes[s_idx];
        for &c in stage_cols {
            all_used_cols.push(c);
            for r in 0..8 {
                planned[c][r] = code;
                next_grid[c][r] = true;
                planned_well_count += 1;
            }
        }
    }
    let chosen_row = if let Some((r0, ref pcols)) = part_sc {
        for (s_idx, &c) in pcols.iter().enumerate() {
            let code = stage_codes[s_idx];
            all_used_cols.push(c);
            for r in r0..r0 + rem {
                planned[c][r] = code;
                next_grid[c][r] = true;
                planned_well_count += 1;
            }
        }
        r0
    } else {
        0
    };

    let chosen_col = all_used_cols.iter().copied().min().unwrap_or(0);
    let mut planned_mask = String::with_capacity(96);
    let mut next_used_mask = String::with_capacity(96);
    for c in 0..12 {
        for r in 0..8 {
            planned_mask.push(planned[c][r]);
            next_used_mask.push(if next_grid[c][r] { '1' } else { '0' });
        }
    }

    let next_remaining = 96 - count_used_wells(&next_used_mask);
    let row_desc = if full_cols > 0 && rem > 0 {
        format!(
            "A~H행 + {}~{}행",
            ROW_CHARS[chosen_row],
            ROW_CHARS[chosen_row + rem - 1]
        )
    } else if full_cols > 0 {
        "A~H행".to_string()
    } else if rem == 1 {
        format!("{}행", ROW_CHARS[chosen_row])
    } else {
        format!("{}~{}행", ROW_CHARS[chosen_row], ROW_CHARS[chosen_row + rem - 1])
    };

    let summary_ko = if needs_new_plate {
        format!(
            "현재 C2 플레이트에 깨끗한 구역이 부족합니다 → 새 96 Deep-Well 플레이트로 교체하세요 (교체 후 {} · {} 사용 예정)",
            format_col_list(&all_used_cols),
            row_desc
        )
    } else if count_used_wells(&norm) == 0 {
        format!(
            "새 C2 플레이트 배치: {} ({}, {}웰 사용 · 실행 후 {}웰 재활용 가능)",
            format_col_list(&all_used_cols),
            row_desc,
            planned_well_count,
            next_remaining
        )
    } else {
        format!(
            "재활용 가능! 추천 구역: {} ({}, {}웰 사용 · 실행 후 {}웰 남음)",
            format_col_list(&all_used_cols),
            row_desc,
            planned_well_count,
            next_remaining
        )
    };

    (
        PlatePlanSummary {
            needs_new_plate,
            stages: stages as i32,
            stage_names,
            planned_mask,
            next_used_mask,
            planned_well_count,
            chosen_start_col: (chosen_col + 1) as i32,
            chosen_start_row: (chosen_row + 1) as i32,
            summary_ko,
        },
        alternatives,
    )
}

pub(crate) async fn load_c2_plate_state(pool: &sqlx::PgPool) -> PlateInventoryRow {
    sqlx::query_as::<_, PlateInventoryRow>(
        r#"
        SELECT slot, plate_label, used_mask, preferred_start_col, preferred_start_row,
               reuse_count, last_run_id, updated_at
        FROM plate_inventory
        WHERE slot = 'C2_DEEPWELL'
        "#,
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| PlateInventoryRow {
        slot: "C2_DEEPWELL".to_string(),
        plate_label: "C2 96 Deep-Well #1".to_string(),
        used_mask: empty_plate_mask_96(),
        preferred_start_col: 0,
        preferred_start_row: 0,
        reuse_count: 0,
        last_run_id: None,
        updated_at: Utc::now(),
    })
}

pub(crate) async fn inject_c2_runtime_params(
    pool: &sqlx::PgPool,
    protocol_text: &str,
    rt_params: &mut Value,
) {
    if !protocol_text.contains("c2_mask_0") {
        return;
    }
    let state = load_c2_plate_state(pool).await;
    let c2m = encode_plate_mask_4x24(&state.used_mask);
    for (k, val) in c2m.iter().enumerate() {
        rt_params[format!("c2_mask_{}", k)] = json!(val);
    }
    if protocol_text.contains("c2_start_col") {
        rt_params["c2_start_col"] = json!(state.preferred_start_col.clamp(0, 12));
    }
    if protocol_text.contains("c2_start_row") {
        rt_params["c2_start_row"] = json!(state.preferred_start_row.clamp(0, 8));
    }
}

pub(crate) async fn record_c2_plate_consumption(
    pool: &sqlx::PgPool,
    run_id: i64,
    kit: &str,
    sample_count: i32,
    elution_ul: i32,
) {
    let cur = load_c2_plate_state(pool).await;
    let (plan, _) = plan_c2_plate_run(
        kit,
        sample_count,
        elution_ul,
        &cur.used_mask,
        cur.preferred_start_col,
        cur.preferred_start_row,
    );

    // Binary mask of wells touched by THIS run ('1' where planned_mask != '0')
    let this_run_mask: String = plan
        .planned_mask
        .chars()
        .map(|ch| if ch == '0' { '0' } else { '1' })
        .collect();

    let next_reuse = if plan.needs_new_plate {
        1
    } else {
        cur.reuse_count + 1
    };

    let _ = sqlx::query(
        r#"
        UPDATE plate_inventory
        SET used_mask = $1,
            preferred_start_col = 0,
            preferred_start_row = 0,
            reuse_count = $2,
            last_run_id = $3,
            updated_at = NOW()
        WHERE slot = 'C2_DEEPWELL'
        "#,
    )
    .bind(&plan.next_used_mask)
    .bind(next_reuse)
    .bind(run_id)
    .execute(pool)
    .await;

    let _ = sqlx::query("UPDATE runs SET c2_used_wells_mask = $1 WHERE id = $2")
        .bind(&this_run_mask)
        .bind(run_id)
        .execute(pool)
        .await;
}

pub(crate) async fn get_plate_status(
    State(state): State<AppState>,
    Query(q): Query<PlateStatusQuery>,
) -> Result<Json<PlateStatusResponse>, (StatusCode, Json<Value>)> {
    let kit = q.kit.unwrap_or_else(|| "maglisto".to_string());
    let sample_count = q.sample_count.unwrap_or(4).clamp(1, 32);
    let elution_ul = q.elution_volume_ul.unwrap_or(30).clamp(15, 100);

    let row = load_c2_plate_state(&state.pool).await;
    let norm_used = normalize_plate_mask_96(&row.used_mask);
    let used_wells = count_used_wells(&norm_used);
    let (plan, alternatives) = plan_c2_plate_run(
        &kit,
        sample_count,
        elution_ul,
        &norm_used,
        row.preferred_start_col,
        row.preferred_start_row,
    );

    let recent_runs = sqlx::query_as::<_, PlateRunLogItem>(
        r#"
        SELECT id, protocol_name, sample_count, elution_volume_ul, triggered_by,
               status, c2_used_wells_mask, started_at, ended_at
        FROM runs
        WHERE assay_type = 'miniprep' AND status = 'succeeded'
        ORDER BY started_at DESC
        LIMIT 12
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    Ok(Json(PlateStatusResponse {
        slot: row.slot,
        plate_label: row.plate_label,
        kit,
        sample_count,
        elution_volume_ul: elution_ul,
        used_mask: norm_used,
        used_wells,
        remaining_wells: 96 - used_wells,
        reuse_count: row.reuse_count,
        preferred_start_col: row.preferred_start_col,
        preferred_start_row: row.preferred_start_row,
        plan,
        alternatives,
        recent_runs,
        updated_at: row.updated_at,
    }))
}

pub(crate) async fn set_plate_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<PlateSetInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    let cur = load_c2_plate_state(&state.pool).await;
    let next_mask = input
        .used_mask
        .as_deref()
        .map(normalize_plate_mask_96)
        .unwrap_or(cur.used_mask);
    let next_col = input
        .preferred_start_col
        .map(|v| v.clamp(0, 12))
        .unwrap_or(cur.preferred_start_col);
    let next_row = input
        .preferred_start_row
        .map(|v| v.clamp(0, 8))
        .unwrap_or(cur.preferred_start_row);
    let next_label = input
        .plate_label
        .map(|s| s.trim().chars().take(60).collect::<String>())
        .filter(|s| !s.is_empty())
        .unwrap_or(cur.plate_label);

    sqlx::query(
        r#"
        UPDATE plate_inventory
        SET used_mask = $1,
            preferred_start_col = $2,
            preferred_start_row = $3,
            plate_label = $4,
            updated_at = NOW()
        WHERE slot = 'C2_DEEPWELL'
        "#,
    )
    .bind(&next_mask)
    .bind(next_col)
    .bind(next_row)
    .bind(&next_label)
    .execute(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "plate_updated".to_string(),
        batch_id: None,
        run_id: None,
        status: None,
        message: Some("C2 96-Well 플레이트 배치 업데이트됨".to_string()),
        timestamp: Utc::now(),
    });
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn reset_plate_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    let clean = empty_plate_mask_96();
    sqlx::query(
        r#"
        UPDATE plate_inventory
        SET used_mask = $1,
            preferred_start_col = 0,
            preferred_start_row = 0,
            reuse_count = 0,
            updated_at = NOW()
        WHERE slot = 'C2_DEEPWELL'
        "#,
    )
    .bind(&clean)
    .execute(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "plate_updated".to_string(),
        batch_id: None,
        run_id: None,
        status: None,
        message: Some("새 C2 96-Well 플레이트로 초기화됨".to_string()),
        timestamp: Utc::now(),
    });
    Ok(Json(json!({ "ok": true })))
}

/// Rebuilds C2 plate occupancy from past succeeded miniprep runs in PostgreSQL.
pub(crate) async fn sync_plate_from_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<PlateSyncFromLogsInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    let runs: Vec<PlateRunLogItem> = if let Some(ids) = input.run_ids.filter(|v| !v.is_empty()) {
        sqlx::query_as::<_, PlateRunLogItem>(
            r#"
            SELECT id, protocol_name, sample_count, elution_volume_ul, triggered_by,
                   status, c2_used_wells_mask, started_at, ended_at
            FROM runs
            WHERE id = ANY($1) AND assay_type = 'miniprep'
            ORDER BY started_at ASC
            "#,
        )
        .bind(&ids)
        .fetch_all(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        let limit = input.max_runs.unwrap_or(6).clamp(1, 20) as i64;
        let mut rows = sqlx::query_as::<_, PlateRunLogItem>(
            r#"
            SELECT id, protocol_name, sample_count, elution_volume_ul, triggered_by,
                   status, c2_used_wells_mask, started_at, ended_at
            FROM runs
            WHERE assay_type = 'miniprep' AND status = 'succeeded'
            ORDER BY started_at DESC
            LIMIT $1
            "#,
        )
        .bind(limit)
        .fetch_all(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        rows.reverse();
        rows
    };

    let mut mask = empty_plate_mask_96();
    let mut applied = 0i32;
    let mut last_id: Option<i64> = None;

    for r in &runs {
        if let Some(ref saved_mask) = r.c2_used_wells_mask {
            let norm = normalize_plate_mask_96(saved_mask);
            let mut merged = String::with_capacity(96);
            for (a, b) in mask.bytes().zip(norm.bytes()) {
                merged.push(if a == b'1' || b == b'1' { '1' } else { '0' });
            }
            mask = merged;
        } else {
            let kit = tips::detect_kit_key("", &r.protocol_name);
            let (plan, _) = plan_c2_plate_run(
                kit,
                r.sample_count,
                r.elution_volume_ul.clamp(15, 100),
                &mask,
                0,
                0,
            );
            mask = plan.next_used_mask;
        }
        applied += 1;
        last_id = Some(r.id);
    }

    sqlx::query(
        r#"
        UPDATE plate_inventory
        SET used_mask = $1,
            preferred_start_col = 0,
            preferred_start_row = 0,
            reuse_count = $2,
            last_run_id = $3,
            updated_at = NOW()
        WHERE slot = 'C2_DEEPWELL'
        "#,
    )
    .bind(&mask)
    .bind(applied)
    .bind(last_id)
    .execute(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "plate_updated".to_string(),
        batch_id: None,
        run_id: None,
        status: None,
        message: Some(format!("지난 실행 로그 {}건 기준으로 C2 플레이트 복원됨", applied)),
        timestamp: Utc::now(),
    });

    Ok(Json(json!({
        "ok": true,
        "applied_runs": applied,
        "used_wells": count_used_wells(&mask),
        "used_mask": mask
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_maglisto_n4_fits_6_runs_on_single_plate() {
        let mut mask = empty_plate_mask_96();
        let expected_starts = [(1, 1), (5, 1), (9, 1), (1, 5), (5, 5), (9, 5)];
        for (i, (exp_c, exp_r)) in expected_starts.iter().enumerate() {
            let (plan, _) = plan_c2_plate_run("maglisto", 4, 30, &mask, 0, 0);
            assert!(!plan.needs_new_plate, "run {} should fit on plate", i + 1);
            assert_eq!(plan.planned_well_count, 16);
            assert_eq!((plan.chosen_start_col, plan.chosen_start_row), (*exp_c, *exp_r));
            mask = plan.next_used_mask;
            assert_eq!(count_used_wells(&mask), ((i + 1) * 16) as i32);
        }
        // 7th run must request a new plate!
        let (plan7, _) = plan_c2_plate_run("maglisto", 4, 30, &mask, 0, 0);
        assert!(plan7.needs_new_plate);
        assert_eq!(count_used_wells(&plan7.next_used_mask), 16);
    }

    #[test]
    fn test_dabead_n4_fits_8_runs_on_single_plate() {
        let mut mask = empty_plate_mask_96();
        for i in 0..8 {
            let (plan, _) = plan_c2_plate_run("dabead", 4, 30, &mask, 0, 0);
            assert!(!plan.needs_new_plate, "dabead run {} should fit", i + 1);
            assert_eq!(plan.planned_well_count, 12);
            mask = plan.next_used_mask;
        }
        assert_eq!(count_used_wells(&mask), 96);
        let (plan9, _) = plan_c2_plate_run("dabead", 4, 30, &mask, 0, 0);
        assert!(plan9.needs_new_plate);
    }

    #[test]
    fn test_manual_override_start_col_and_row() {
        let clean = empty_plate_mask_96();
        let (plan, alts) = plan_c2_plate_run("maglisto", 4, 30, &clean, 5, 5);
        assert!(!plan.needs_new_plate);
        assert_eq!(plan.chosen_start_col, 5);
        assert_eq!(plan.chosen_start_row, 5); // Row E
        assert!(!alts.is_empty());
    }
}
