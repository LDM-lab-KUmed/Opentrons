use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use crate::models::{
    SseEvent, TipInventoryRow, TipRackSummary, TipResetInput, TipRunLogItem, TipSetInput,
    TipStatusQuery, TipStatusResponse, TipSyncFromLogsInput,
};
use crate::poller::AppState;
use crate::routes::{err_resp, require_admin};

pub(crate) fn detect_kit_key(file_path: &str, name: &str) -> &'static str {
    let lower = format!("{} {}", file_path.to_lowercase(), name.to_lowercase());
    if lower.contains("dabead") {
        "dabead"
    } else {
        "maglisto"
    }
}

/// Exact simulator-verified 1000 uL columns (worst-case on a fresh rack) for n=1..32
/// matching MagListo v27 & DaBead v1 with ZERO underestimates across all 64 cases.
const MAGLISTO_D2_COLS: [i32; 32] = [
    2, 3, 4, 4, 7, 7, 7, 8, 11, 12, 14, 14, 18, 18, 18, 11,
    14, 15, 17, 17, 21, 21, 21, 14, 17, 18, 20, 20, 24, 24, 24, 17,
];
const DABEAD_D2_COLS: [i32; 32] = [
    2, 3, 4, 4, 6, 6, 6, 7, 8, 9, 11, 11, 15, 15, 15, 10,
    13, 13, 15, 15, 18, 18, 18, 13, 16, 16, 18, 18, 21, 21, 21, 16,
];

/// Returns (needed_1000_cols, exact_1000_tips, exact_200_tips) matching MagListo v27 & DaBead v1.
pub fn estimate_tip_usage(kit: &str, sample_count: i32, elution_ul: i32) -> (i32, i32, i32) {
    let n = sample_count.clamp(1, 32);
    let idx = (n - 1) as usize;
    let is_dabead = kit.eq_ignore_ascii_case("dabead");
    let needed_1000_cols = if is_dabead {
        DABEAD_D2_COLS[idx]
    } else {
        MAGLISTO_D2_COLS[idx]
    };

    let full_cols = n / 8;
    let rem = n % 8;
    let all_picks = if full_cols > 0 {
        if is_dabead {
            3 + 2 * full_cols
        } else {
            4 + 2 * full_cols
        }
    } else {
        0
    };
    let partial_picks = if rem > 0 {
        if full_cols == 0 {
            if is_dabead { 5 } else { 6 }
        } else if is_dabead {
            7
        } else {
            9
        }
    } else {
        0
    };
    // Exact 1000 uL tip count: Step 1 (n) + EtOH (1) + 8*ALL + rem*PARTIAL
    let needed_1000_tips = (n + 1) + all_picks * 8 + partial_picks * rem;

    // 200 uL tips on A2/C4:
    // 1 (NanoBeads/DaBead) + 1 (Elution multi-dispense) + n*(2 if 2-stage polish else 1)
    let can_polish = is_dabead || n <= 24;
    let two_stage = elution_ul <= 30 && can_polish;
    let needed_200_tips = 2 + n * (if two_stage { 2 } else { 1 });

    (needed_1000_cols, needed_1000_tips, needed_200_tips)
}

fn full_mask_96() -> String {
    "1".repeat(96)
}

pub fn normalize_mask_96(raw: &str) -> String {
    let mut out = String::with_capacity(96);
    for ch in raw.chars().take(96) {
        out.push(if ch == '0' { '0' } else { '1' });
    }
    while out.len() < 96 {
        out.push('1');
    }
    out
}

pub fn encode_mask_4x24(mask: &str) -> [i32; 4] {
    let norm = normalize_mask_96(mask);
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

fn mask_count_present(mask: &str) -> i32 {
    normalize_mask_96(mask).bytes().filter(|&b| b == b'1').count() as i32
}

fn mask_count_full_cols(mask: &str) -> i32 {
    let norm = normalize_mask_96(mask);
    let b = norm.as_bytes();
    (0..12)
        .filter(|&c| (0..8).all(|r| b[c * 8 + r] == b'1'))
        .count() as i32
}

fn partial_top_row_grid(
    grid: &[[bool; 8]; 12],
    parked: &[bool; 12],
    c: usize,
    rem: usize,
) -> Option<usize> {
    if rem == 0 || parked[c] {
        return None;
    }
    let top_r = grid[c].iter().position(|&x| x)?;
    if top_r + rem > 8 {
        return None;
    }
    if grid[c][top_r..top_r + rem].iter().all(|&x| x) {
        Some(top_r)
    } else {
        None
    }
}

fn find_all_col_grid(grid: &[[bool; 8]; 12], parked: &[bool; 12]) -> Option<usize> {
    grid.iter()
        .enumerate()
        .find(|&(c, col)| !parked[c] && col.iter().all(|&x| x))
        .map(|(c, _)| c)
}

fn find_partial_pick_grid(
    grid: &[[bool; 8]; 12],
    parked: &[bool; 12],
    rem: usize,
    full_cols: usize,
) -> Option<(usize, usize)> {
    if full_cols == 0 {
        for c in 0..12 {
            if let Some(top_r) = partial_top_row_grid(grid, parked, c, rem) {
                return Some((c, top_r));
            }
        }
        return None;
    }
    for prefer_partial in [true, false] {
        for (c, col) in grid.iter().enumerate() {
            let is_full = col.iter().all(|&x| x);
            if prefer_partial && is_full {
                continue;
            }
            if let Some(top_r) = partial_top_row_grid(grid, parked, c, rem) {
                return Some((c, top_r));
            }
        }
    }
    None
}

fn find_1ch_pick_grid(
    grid: &[[bool; 8]; 12],
    parked: &[bool; 12],
    rem: usize,
) -> Option<(usize, usize)> {
    // Double-ended allocation: 1ch picks right-to-left (Col 12 -> 1)
    // Priority 1: scattered / non-8ch-usable tips first (unblocks PARTIAL underneath)
    for c in (0..12).rev() {
        let col = &grid[c];
        if parked[c] {
            continue;
        }
        let any_t = col.iter().any(|&x| x);
        let all_t = col.iter().all(|&x| x);
        if !any_t || all_t {
            continue;
        }
        if rem == 0 || partial_top_row_grid(grid, parked, c, rem).is_none() {
            if let Some(r) = col.iter().position(|&x| x) {
                return Some((c, r));
            }
        }
    }
    // Priority 2: any partial col (right-to-left)
    for c in (0..12).rev() {
        let col = &grid[c];
        if parked[c] {
            continue;
        }
        let any_t = col.iter().any(|&x| x);
        let all_t = col.iter().all(|&x| x);
        if any_t && !all_t {
            if let Some(r) = col.iter().position(|&x| x) {
                return Some((c, r));
            }
        }
    }
    // Priority 3: any col (right-to-left)
    for c in (0..12).rev() {
        let col = &grid[c];
        if parked[c] {
            continue;
        }
        if let Some(r) = col.iter().position(|&x| x) {
            return Some((c, r));
        }
    }
    None
}

fn can_serve_on_d2_grid(
    grid: &[[bool; 8]; 12],
    parked: &[bool; 12],
    rem: usize,
    full_cols: usize,
    need_all: usize,
    need_partial: usize,
    need_1ch: usize,
) -> bool {
    let mut sim = *grid;
    for _ in 0..need_all {
        if let Some(c) = find_all_col_grid(&sim, parked) {
            sim[c] = [false; 8];
        } else {
            return false;
        }
    }
    for _ in 0..need_partial {
        if let Some((c, top_r)) = find_partial_pick_grid(&sim, parked, rem, full_cols) {
            for cell in sim[c].iter_mut().skip(top_r).take(rem) {
                *cell = false;
            }
        } else {
            return false;
        }
    }
    for _ in 0..need_1ch {
        if let Some((c, r)) = find_1ch_pick_grid(&sim, parked, rem) {
            sim[c][r] = false;
        } else {
            return false;
        }
    }
    true
}

/// Simulates exact step-by-step D2 1000 uL tip consumption (including parked columns and
/// Step 4 / Step 5d pre-reserve swaps) matching MagListo v27 & DaBead v1 bit-for-bit.
/// Returns (b4_spare_required, resulting_96_mask).
pub fn simulate_d2_bitmask_run(kit: &str, sample_count: i32, initial_mask: &str) -> (bool, String) {
    let n = sample_count.clamp(1, 32) as usize;
    let full_cols = n / 8;
    let rem = n % 8;
    let is_dabead = kit.eq_ignore_ascii_case("dabead");

    let norm = normalize_mask_96(initial_mask);
    let norm_bytes = norm.as_bytes();
    let mut grid = [[false; 8]; 12];
    for (c, col) in grid.iter_mut().enumerate() {
        for (r, cell) in col.iter_mut().enumerate() {
            *cell = norm_bytes[c * 8 + r] == b'1';
        }
    }

    let mut parked = [false; 12];
    let mut swapped_b4 = false;

    let replenish = |g: &mut [[bool; 8]; 12], p: &mut [bool; 12], sw: &mut bool| {
        *sw = true;
        *g = [[true; 8]; 12];
        *p = [false; 12];
    };

    let pick_1ch = |g: &mut [[bool; 8]; 12], p: &mut [bool; 12], sw: &mut bool| {
        if let Some((c, r)) = find_1ch_pick_grid(g, p, rem) {
            g[c][r] = false;
        } else {
            replenish(g, p, sw);
            if let Some((c, r)) = find_1ch_pick_grid(g, p, rem) {
                g[c][r] = false;
            }
        }
    };

    let pick_all = |g: &mut [[bool; 8]; 12], p: &mut [bool; 12], sw: &mut bool| -> usize {
        let c = if let Some(c) = find_all_col_grid(g, p) {
            c
        } else {
            replenish(g, p, sw);
            find_all_col_grid(g, p).unwrap_or(0)
        };
        g[c] = [false; 8];
        c
    };

    let pick_partial = |g: &mut [[bool; 8]; 12], p: &mut [bool; 12], sw: &mut bool| {
        let hit = if let Some(h) = find_partial_pick_grid(g, p, rem, full_cols) {
            Some(h)
        } else {
            replenish(g, p, sw);
            find_partial_pick_grid(g, p, rem, full_cols)
        };
        if let Some((c, top_r)) = hit {
            for cell in g[c].iter_mut().skip(top_r).take(rem) {
                *cell = false;
            }
        }
    };

    // Step 1: n single 1000 uL tips (PM1/P1 resuspension)
    for _ in 0..n {
        pick_1ch(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 2: P2 Lysis (dispense_above_all)
    if full_cols > 0 {
        pick_all(&mut grid, &mut parked, &mut swapped_b4);
    }
    if rem > 0 {
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 3: PC / N3 Neutralization (dispense_above_all)
    if full_cols > 0 {
        pick_all(&mut grid, &mut parked, &mut swapped_b4);
    }
    if rem > 0 {
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 4: Clarification
    if is_dabead {
        for _ in 0..full_cols {
            pick_all(&mut grid, &mut parked, &mut swapped_b4);
        }
        if rem > 0 {
            pick_partial(&mut grid, &mut parked, &mut swapped_b4);
        }
    } else {
        // MagListo dual clarification with Step 4a pre-reserve & parked ALL tips
        if full_cols > 0
            && !can_serve_on_d2_grid(&grid, &parked, rem, full_cols, full_cols, usize::from(rem > 0), 0)
        {
            replenish(&mut grid, &mut parked, &mut swapped_b4);
        }
        let mut parked_clear = Vec::with_capacity(full_cols);
        for _ in 0..full_cols {
            let c = pick_all(&mut grid, &mut parked, &mut swapped_b4);
            parked[c] = true;
            parked_clear.push(c);
        }
        if rem > 0 {
            pick_partial(&mut grid, &mut parked, &mut swapped_b4);
        }
        // Step 4b: repick parked ALL tips (unparks them), plus fresh PARTIAL if full_cols > 0
        for c in parked_clear {
            parked[c] = false;
        }
        if rem > 0 && full_cols > 0 {
            pick_partial(&mut grid, &mut parked, &mut swapped_b4);
        }
    }

    // Step 5: PB / Binding Buffer (dispense_above_all)
    if full_cols > 0 {
        pick_all(&mut grid, &mut parked, &mut swapped_b4);
    }
    if rem > 0 {
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 5d pre-reserve (before parking waste tips for EtOH + WE)
    let all_post = if full_cols > 0 {
        full_cols + usize::from(!is_dabead)
    } else {
        0
    };
    let partial_post = if rem > 0 {
        (if full_cols == 0 { 1 } else { 3 }) + usize::from(!is_dabead)
    } else {
        0
    };
    if full_cols > 0 && !can_serve_on_d2_grid(&grid, &parked, rem, full_cols, all_post, partial_post, 1) {
        replenish(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 5d: Binding waste (ALL cols parked until end of EtOH/WE)
    let mut parked_waste = Vec::with_capacity(full_cols);
    for _ in 0..full_cols {
        let c = pick_all(&mut grid, &mut parked, &mut swapped_b4);
        parked[c] = true;
        parked_waste.push(c);
    }
    if rem > 0 {
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 6: 80% EtOH single 1000 uL tip
    pick_1ch(&mut grid, &mut parked, &mut swapped_b4);

    // Step 7: EtOH wash #1 & #2 waste (PARTIAL picks new tips when full_cols > 0; ALL reuses parked_waste)
    if rem > 0 && full_cols > 0 {
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
        pick_partial(&mut grid, &mut parked, &mut swapped_b4);
    }

    // Step 8 (MagListo only): WE wash dispense
    if !is_dabead {
        if full_cols > 0 {
            pick_all(&mut grid, &mut parked, &mut swapped_b4);
        }
        if rem > 0 {
            pick_partial(&mut grid, &mut parked, &mut swapped_b4);
        }
    }

    for c in parked_waste {
        parked[c] = false;
    }

    let mut out = String::with_capacity(96);
    for col in &grid {
        for &present in col {
            out.push(if present { '1' } else { '0' });
        }
    }
    (swapped_b4, out)
}

/// Simulates exact A2 200 uL tip consumption. Returns (c4_spare_required, resulting_96_mask).
pub fn simulate_a2_bitmask_run(need_200_tips: i32, initial_mask: &str) -> (bool, String) {
    let norm = normalize_mask_96(initial_mask);
    let mut bits: Vec<bool> = norm.bytes().map(|b| b == b'1').collect();
    let mut swapped_c4 = false;
    for _ in 0..need_200_tips.max(0) {
        if let Some(pos) = bits.iter().position(|&x| x) {
            bits[pos] = false;
        } else {
            swapped_c4 = true;
            bits = vec![true; 96];
            bits[0] = false;
        }
    }
    let out: String = bits.into_iter().map(|b| if b { '1' } else { '0' }).collect();
    (swapped_c4, out)
}

pub(crate) async fn load_tip_state(pool: &sqlx::PgPool) -> (i32, i32, String, String) {
    let rows = sqlx::query_as::<_, TipInventoryRow>(
        "SELECT rack_slot, tip_type, capacity, used_tips, used_cols, present_mask, last_run_id, updated_at FROM tip_inventory",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut d2_cols = 0;
    let mut a2_tips = 0;
    let mut d2_mask = full_mask_96();
    let mut a2_mask = full_mask_96();
    for r in rows {
        if r.rack_slot == "D2_1000" {
            d2_cols = r.used_cols.clamp(0, 12);
            d2_mask = normalize_mask_96(&r.present_mask);
        } else if r.rack_slot == "A2_200" {
            a2_tips = r.used_tips.clamp(0, 96);
            a2_mask = normalize_mask_96(&r.present_mask);
        }
    }
    (d2_cols, a2_tips, d2_mask, a2_mask)
}

/// Shared runtime parameter injector for both Batch runs and Quick runs so they never drift.
pub(crate) async fn inject_protocol_runtime_params(
    pool: &sqlx::PgPool,
    protocol_text: &str,
    rt_params: &mut Value,
    is_mock_robot: bool,
    mock_outcome: Option<&str>,
) {
    let (d2_used_cols_now, a2_used_tips_now, d2_mask_now, a2_mask_now) = load_tip_state(pool).await;
    if protocol_text.contains("d2_used_cols") {
        rt_params["d2_used_cols"] = json!(d2_used_cols_now);
    }
    if protocol_text.contains("a2_used_tips") {
        rt_params["a2_used_tips"] = json!(a2_used_tips_now);
    }
    if protocol_text.contains("d2_mask_0") {
        let d2m = encode_mask_4x24(&d2_mask_now);
        let a2m = encode_mask_4x24(&a2_mask_now);
        for k in 0..4 {
            rt_params[format!("d2_mask_{}", k)] = json!(d2m[k]);
            rt_params[format!("a2_mask_{}", k)] = json!(a2m[k]);
        }
    }
    if protocol_text.contains("wet_run_confirmed") {
        rt_params["wet_run_confirmed"] = json!(true);
    }
    crate::plates::inject_c2_runtime_params(pool, protocol_text, rt_params).await;
    if is_mock_robot {
        if let Some(outcome) = mock_outcome {
            rt_params["mock_outcome"] = json!(outcome);
        }
    }
}

pub(crate) async fn record_tip_consumption(
    pool: &sqlx::PgPool,
    run_id: i64,
    kit: &str,
    sample_count: i32,
    elution_ul: i32,
) {
    let (_, _, need_200_tips) = estimate_tip_usage(kit, sample_count, elution_ul);
    let (_, _, cur_d2_mask, cur_a2_mask) = load_tip_state(pool).await;

    let (_, next_d2_mask) = simulate_d2_bitmask_run(kit, sample_count, &cur_d2_mask);
    let (_, next_a2_mask) = simulate_a2_bitmask_run(need_200_tips, &cur_a2_mask);

    let next_d2_used_tips = 96 - mask_count_present(&next_d2_mask);
    let next_d2_used_cols = 12 - mask_count_full_cols(&next_d2_mask);
    let next_a2_used_tips = 96 - mask_count_present(&next_a2_mask);

    let _ = sqlx::query(
        r#"
        UPDATE tip_inventory
        SET used_cols = $1, used_tips = $2, present_mask = $3, last_run_id = $4, updated_at = NOW()
        WHERE rack_slot = 'D2_1000'
        "#,
    )
    .bind(next_d2_used_cols)
    .bind(next_d2_used_tips)
    .bind(&next_d2_mask)
    .bind(run_id)
    .execute(pool)
    .await;

    let _ = sqlx::query(
        r#"
        UPDATE tip_inventory
        SET used_tips = $1, used_cols = $2, present_mask = $3, last_run_id = $4, updated_at = NOW()
        WHERE rack_slot = 'A2_200'
        "#,
    )
    .bind(next_a2_used_tips)
    .bind(next_a2_used_tips / 8)
    .bind(&next_a2_mask)
    .bind(run_id)
    .execute(pool)
    .await;
}

pub(crate) async fn get_tip_status(
    State(state): State<AppState>,
    Query(q): Query<TipStatusQuery>,
) -> Result<Json<TipStatusResponse>, (StatusCode, Json<Value>)> {
    let kit = q.kit.unwrap_or_else(|| "maglisto".to_string());
    let sample_count = q.sample_count.unwrap_or(4).clamp(1, 32);
    let elution_ul = q.elution_volume_ul.unwrap_or(30).clamp(15, 100);
    let (need_cols, need_1000_tips, need_200_tips) = estimate_tip_usage(&kit, sample_count, elution_ul);

    let rows = sqlx::query_as::<_, TipInventoryRow>(
        "SELECT rack_slot, tip_type, capacity, used_tips, used_cols, present_mask, last_run_id, updated_at FROM tip_inventory",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let now = Utc::now();
    let d2_row = rows.iter().find(|r| r.rack_slot == "D2_1000");
    let a2_row = rows.iter().find(|r| r.rack_slot == "A2_200");

    let d2_mask = d2_row
        .map(|r| normalize_mask_96(&r.present_mask))
        .unwrap_or_else(full_mask_96);
    let a2_mask = a2_row
        .map(|r| normalize_mask_96(&r.present_mask))
        .unwrap_or_else(full_mask_96);

    let d2_rem_tips = mask_count_present(&d2_mask);
    let d2_used_tips = 96 - d2_rem_tips;
    let d2_rem_cols = mask_count_full_cols(&d2_mask);
    let d2_used_cols = 12 - d2_rem_cols;
    let (b4_spare_required, _) = simulate_d2_bitmask_run(&kit, sample_count, &d2_mask);

    let a2_rem_tips = mask_count_present(&a2_mask);
    let a2_used_tips = 96 - a2_rem_tips;
    let c4_spare_required = a2_rem_tips < need_200_tips;

    // Count how many consecutive runs of (kit, sample_count) fit on current D2 without B4 swap
    let mut remaining_runs_estimate = 0i32;
    let mut sim_mask = d2_mask.clone();
    for _ in 0..10 {
        let (swapped, next_mask) = simulate_d2_bitmask_run(&kit, sample_count, &sim_mask);
        if swapped {
            break;
        }
        remaining_runs_estimate += 1;
        sim_mask = next_mask;
    }

    #[derive(sqlx::FromRow)]
    struct RecentTipRunRow {
        id: i64,
        protocol_name: String,
        sample_count: i32,
        elution_volume_ul: i32,
        started_at: chrono::DateTime<Utc>,
    }

    let recent_rows = sqlx::query_as::<_, RecentTipRunRow>(
        r#"
        SELECT id, protocol_name, sample_count, elution_volume_ul, started_at
        FROM runs
        WHERE status = 'succeeded' AND assay_type = 'miniprep'
        ORDER BY started_at DESC, id DESC
        LIMIT 10
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let recent_runs: Vec<TipRunLogItem> = recent_rows
        .into_iter()
        .map(|r| {
            let r_kit = detect_kit_key("", &r.protocol_name);
            let eff_elu = r.elution_volume_ul.clamp(15, 100);
            let (_, t1000, t200) = estimate_tip_usage(r_kit, r.sample_count, eff_elu);
            TipRunLogItem {
                id: r.id,
                protocol_name: r.protocol_name,
                sample_count: r.sample_count,
                elution_volume_ul: eff_elu,
                tips_1000_used: t1000,
                tips_200_used: t200,
                started_at: r.started_at,
            }
        })
        .collect();

    let latest_log_id = recent_runs.first().map(|r| r.id);
    let d2_last_run_id = d2_row.and_then(|r| r.last_run_id);
    let log_sync_needed = match (latest_log_id, d2_last_run_id) {
        (Some(latest), Some(last)) => latest > last,
        (Some(_), None) => d2_rem_tips == 96,
        (None, _) => false,
    };

    let recommendation_ko = if c4_spare_required && b4_spare_required {
        format!(
            "D2 1000 µL(잔여 {}개) 멀티채널 팁 부족 → B4 여분 1000 µL 필수 & A2 200 µL({}개 < {}개) → C4 여분 200 µL 필수! (실행 중 자동 교체)",
            d2_rem_tips, a2_rem_tips, need_200_tips
        )
    } else if b4_spare_required {
        format!(
            "D2 1000 µL 현재 배치(잔여 {}개)만으로는 8채널 필수 블록이 부족합니다 → 아래 주황색 최소 보충 칸에 팁을 채우거나 B4에 여분 1000 µL 팁랙을 올려두세요.",
            d2_rem_tips
        )
    } else if c4_spare_required {
        format!(
            "A2 200 µL({}개 남음 < {}개 필요) → 빈 칸에 200 µL 팁을 추가하거나 C4에 여분 200 µL 팁랙을 올려두세요.",
            a2_rem_tips, need_200_tips
        )
    } else {
        format!(
            "팁을 옮기지 않고 현재 남은 위치 그대로 바로 실행 가능! (D2 {}개 · A2 {}개 남음 · 현재 {}샘플 기준 약 {}회 연속 실행 가능)",
            d2_rem_tips, a2_rem_tips, sample_count, remaining_runs_estimate
        )
    };

    Ok(Json(TipStatusResponse {
        kit,
        sample_count,
        elution_volume_ul: elution_ul,
        d2_1000: TipRackSummary {
            rack_slot: "D2_1000".to_string(),
            tip_type: "1000ul".to_string(),
            capacity: 96,
            used_tips: d2_used_tips,
            remaining_tips: d2_rem_tips,
            used_cols: d2_used_cols,
            remaining_cols: d2_rem_cols,
            needed_tips: need_1000_tips,
            needed_cols: need_cols,
            needs_spare_or_refill: b4_spare_required,
            present_mask: d2_mask,
            updated_at: d2_row.map(|r| r.updated_at).unwrap_or(now),
        },
        a2_200: TipRackSummary {
            rack_slot: "A2_200".to_string(),
            tip_type: "200ul".to_string(),
            capacity: 96,
            used_tips: a2_used_tips,
            remaining_tips: a2_rem_tips,
            used_cols: a2_used_tips / 8,
            remaining_cols: a2_rem_tips / 8,
            needed_tips: need_200_tips,
            needed_cols: (need_200_tips + 7) / 8,
            needs_spare_or_refill: c4_spare_required,
            present_mask: a2_mask,
            updated_at: a2_row.map(|r| r.updated_at).unwrap_or(now),
        },
        b4_spare_required,
        c4_spare_required,
        remaining_runs_estimate,
        log_sync_needed,
        recent_runs,
        recommendation_ko,
    }))
}

pub(crate) async fn set_tip_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TipSetInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    if let Some(raw_mask) = input.d2_present_mask {
        let mask = normalize_mask_96(&raw_mask);
        let used_tips = 96 - mask_count_present(&mask);
        let used_cols = 12 - mask_count_full_cols(&mask);
        sqlx::query(
            "UPDATE tip_inventory SET used_cols = $1, used_tips = $2, present_mask = $3, updated_at = NOW() WHERE rack_slot = 'D2_1000'",
        )
        .bind(used_cols)
        .bind(used_tips)
        .bind(&mask)
        .execute(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    } else if let Some(cols) = input.d2_used_cols {
        let clamped = cols.clamp(0, 12) as usize;
        let mask = format!("{}{}", "0".repeat(clamped * 8), "1".repeat((12 - clamped) * 8));
        sqlx::query(
            "UPDATE tip_inventory SET used_cols = $1, used_tips = $2, present_mask = $3, updated_at = NOW() WHERE rack_slot = 'D2_1000'",
        )
        .bind(clamped as i32)
        .bind((clamped * 8) as i32)
        .bind(&mask)
        .execute(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    if let Some(raw_mask) = input.a2_present_mask {
        let mask = normalize_mask_96(&raw_mask);
        let used_tips = 96 - mask_count_present(&mask);
        sqlx::query(
            "UPDATE tip_inventory SET used_tips = $1, used_cols = $2, present_mask = $3, updated_at = NOW() WHERE rack_slot = 'A2_200'",
        )
        .bind(used_tips)
        .bind(used_tips / 8)
        .bind(&mask)
        .execute(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    } else if let Some(tips) = input.a2_used_tips {
        let clamped = tips.clamp(0, 96) as usize;
        let mask = format!("{}{}", "0".repeat(clamped), "1".repeat(96 - clamped));
        sqlx::query(
            "UPDATE tip_inventory SET used_tips = $1, used_cols = $2, present_mask = $3, updated_at = NOW() WHERE rack_slot = 'A2_200'",
        )
        .bind(clamped as i32)
        .bind((clamped / 8) as i32)
        .bind(&mask)
        .execute(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }
    let _ = state.events_tx.send(SseEvent {
        event_type: "tips_updated".to_string(),
        batch_id: None,
        run_id: None,
        status: None,
        message: Some("팁랙 배치 정보 업데이트됨".to_string()),
        timestamp: Utc::now(),
    });
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn reset_tip_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TipResetInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    let slot = input.rack_slot.trim().to_uppercase();
    let full = full_mask_96();
    match slot.as_str() {
        "D2_1000" | "A2_200" => {
            sqlx::query(
                "UPDATE tip_inventory SET used_tips = 0, used_cols = 0, present_mask = $1, updated_at = NOW() WHERE rack_slot = $2",
            )
            .bind(&full)
            .bind(&slot)
            .execute(&state.pool)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        }
        "ALL" => {
            sqlx::query(
                "UPDATE tip_inventory SET used_tips = 0, used_cols = 0, present_mask = $1, updated_at = NOW()",
            )
            .bind(&full)
            .execute(&state.pool)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        }
        _ => {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                "rack_slot은 D2_1000, A2_200, ALL 중 하나여야 합니다.",
            ));
        }
    }
    let _ = state.events_tx.send(SseEvent {
        event_type: "tips_updated".to_string(),
        batch_id: None,
        run_id: None,
        status: None,
        message: Some(format!("팁랙 초기화됨 ({})", slot)),
        timestamp: Utc::now(),
    });
    Ok(Json(json!({ "ok": true, "reset": slot })))
}

pub(crate) async fn sync_tips_from_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<TipSyncFromLogsInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    #[derive(sqlx::FromRow)]
    struct TipReplayRow {
        id: i64,
        protocol_name: String,
        sample_count: i32,
        elution_volume_ul: i32,
    }

    let rows: Vec<TipReplayRow> = if let Some(ids) = input.run_ids.filter(|v| !v.is_empty()) {
        sqlx::query_as::<_, TipReplayRow>(
            r#"
            SELECT id, protocol_name, sample_count, elution_volume_ul
            FROM runs
            WHERE id = ANY($1) AND assay_type = 'miniprep'
            ORDER BY started_at ASC, id ASC
            "#,
        )
        .bind(&ids)
        .fetch_all(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        let limit = input.max_runs.unwrap_or(3).clamp(1, 15);
        let mut recent = sqlx::query_as::<_, TipReplayRow>(
            r#"
            SELECT id, protocol_name, sample_count, elution_volume_ul
            FROM runs
            WHERE status = 'succeeded' AND assay_type = 'miniprep'
            ORDER BY started_at DESC, id DESC
            LIMIT $1
            "#,
        )
        .bind(limit)
        .fetch_all(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        recent.reverse();
        recent
    };

    let mut d2_mask = full_mask_96();
    let mut a2_mask = full_mask_96();
    let mut last_id: Option<i64> = None;

    for r in &rows {
        let kit = detect_kit_key("", &r.protocol_name);
        let eff_elution = r.elution_volume_ul.clamp(15, 100);
        let (_, _, need_200_tips) = estimate_tip_usage(kit, r.sample_count, eff_elution);
        let (_, next_d2) = simulate_d2_bitmask_run(kit, r.sample_count, &d2_mask);
        let (_, next_a2) = simulate_a2_bitmask_run(need_200_tips, &a2_mask);
        d2_mask = next_d2;
        a2_mask = next_a2;
        last_id = Some(r.id);
    }

    let d2_rem = mask_count_present(&d2_mask);
    let d2_used_tips = 96 - d2_rem;
    let d2_used_cols = 12 - mask_count_full_cols(&d2_mask);
    let a2_rem = mask_count_present(&a2_mask);
    let a2_used_tips = 96 - a2_rem;

    sqlx::query(
        r#"
        UPDATE tip_inventory
        SET used_cols = $1, used_tips = $2, present_mask = $3, last_run_id = $4, updated_at = NOW()
        WHERE rack_slot = 'D2_1000'
        "#,
    )
    .bind(d2_used_cols)
    .bind(d2_used_tips)
    .bind(&d2_mask)
    .bind(last_id)
    .execute(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    sqlx::query(
        r#"
        UPDATE tip_inventory
        SET used_tips = $1, used_cols = $2, present_mask = $3, last_run_id = $4, updated_at = NOW()
        WHERE rack_slot = 'A2_200'
        "#,
    )
    .bind(a2_used_tips)
    .bind(a2_used_tips / 8)
    .bind(&a2_mask)
    .bind(last_id)
    .execute(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "tips_updated".to_string(),
        batch_id: None,
        run_id: last_id,
        status: None,
        message: Some(format!("지난 실행 로그 {}건으로 팁 잔량 자동 복원됨", rows.len())),
        timestamp: Utc::now(),
    });

    Ok(Json(json!({
        "ok": true,
        "applied_runs": rows.len(),
        "d2_remaining_tips": d2_rem,
        "a2_remaining_tips": a2_rem,
        "d2_present_mask": d2_mask,
        "a2_present_mask": a2_mask,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bitmask_encode_and_simulate() {
        let full = full_mask_96();
        assert_eq!(encode_mask_4x24(&full), [16777215; 4]);

        // Minimal 29 tips (A1..E4) for MagListo n=4 should NOT require B4 spare!
        let min4 = format!("{}{}", "1".repeat(29), "0".repeat(67));
        let (swapped, after) = simulate_d2_bitmask_run("maglisto", 4, &min4);
        assert!(!swapped, "minimal 29 tips for n=4 must run without B4 swap");
        assert_eq!(mask_count_present(&after), 0);

        // Checkerboard (48 tips, 0 contiguous blocks of 4) MUST flag B4 spare required!
        let chk: String = (0..96).map(|i| if i % 2 == 0 { '1' } else { '0' }).collect();
        let (swapped_chk, _) = simulate_d2_bitmask_run("maglisto", 4, &chk);
        assert!(swapped_chk, "checkerboard cannot do 4-tip PARTIAL -> must need B4");

        // Exact step-by-step parity check: MagListo n=12 on a full rack triggers Step 5d pre-reserve B4 swap
        // (leaving 63 tips on the fresh B4 rack: 96 - 1*8 - 1*4 - 1 - 2*4 - 1*8 - 1*4 = 63)
        let (swapped_12, after_12) = simulate_d2_bitmask_run("maglisto", 12, &full);
        assert!(swapped_12, "MagListo n=12 must trigger Step 5d pre-reserve swap onto B4");
        assert_eq!(mask_count_present(&after_12), 63);

        // Exact step-by-step parity check: MagListo n=16 fits on 1 rack with 15 tips left (96 - 16 - 64 - 1 = 15)
        let (swapped_16, after_16) = simulate_d2_bitmask_run("maglisto", 16, &full);
        assert!(!swapped_16, "MagListo n=16 fits on 1 full D2 rack without swap");
        assert_eq!(mask_count_present(&after_16), 15);
    }

    #[test]
    fn test_estimate_tip_usage_maglisto_and_dabead() {
        // n=4, elu=30 (2-stage polish): exact 29x 1000uL + 10x 200uL tips
        let (c4, t1000_4, t200_4) = estimate_tip_usage("maglisto", 4, 30);
        assert!((3..=6).contains(&c4), "n=4 cols={}", c4);
        assert_eq!(t1000_4, 29);
        assert_eq!(t200_4, 10);

        // n=4 DaBead, elu=30: exact 25x 1000uL + 10x 200uL tips
        let (dc4, dt1000_4, dt200_4) = estimate_tip_usage("dabead", 4, 30);
        assert!((3..=6).contains(&dc4), "dabead n=4 cols={}", dc4);
        assert_eq!(dt1000_4, 25);
        assert_eq!(dt200_4, 10);

        // n=12 MagListo: exact 97x 1000uL tips; n=16 MagListo: exact 81x 1000uL tips
        assert_eq!(estimate_tip_usage("maglisto", 12, 30).1, 97);
        assert_eq!(estimate_tip_usage("maglisto", 16, 30).1, 81);

        // n=4, elu=50 (single-stage, no 2nd polish): 2 + 4*1 = 6x 200uL tips
        let (_, _, t200_4_50) = estimate_tip_usage("maglisto", 4, 50);
        assert_eq!(t200_4_50, 6);

        // n=32 MagListo, elu=30 (no in-plate polish): 2 + 32*1 = 34x 200uL tips
        let (c32, _, t200_32) = estimate_tip_usage("maglisto", 32, 30);
        assert!(c32 > 12, "n=32 needs B4 spare rack: cols={}", c32);
        assert_eq!(t200_32, 34);
    }
}
