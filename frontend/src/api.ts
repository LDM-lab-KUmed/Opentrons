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
  RunRecord,
  SampleRequest,
} from './types';

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  adminPin?: string,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (adminPin) {
    headers.set('X-Admin-Pin', adminPin);
  }
  const resp = await fetch(path, { ...options, headers });
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`;
    try {
      const data = await resp.json();
      if (data?.error) message = data.error;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(message);
  }
  return resp.json() as Promise<T>;
}

export const api = {
  getHealth: () => apiFetch<HealthResponse>('/api/health'),
  getMeta: () => apiFetch<MetaResponse>('/api/meta'),
  getTodayBatches: () => apiFetch<Batch[]>('/api/batches/today'),
  listBatches: () => apiFetch<Batch[]>('/api/batches'),
  getBatchDetail: (batchId: number) => apiFetch<BatchDetail>(`/api/batches/${batchId}`),
  createRequest: (
    batchId: number,
    payload: {
      requester_name: string;
      sample_count: number;
      sample_prefix: string;
      note: string;
    },
  ) =>
    apiFetch<{ request: SampleRequest; edit_token: string }>(
      `/api/batches/${batchId}/requests`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  updateRequest: (
    reqId: number,
    payload: {
      requester_name?: string;
      sample_count?: number;
      sample_prefix?: string;
      note?: string;
      edit_token?: string;
    },
    adminPin?: string,
  ) =>
    apiFetch<SampleRequest>(
      `/api/requests/${reqId}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      adminPin,
    ),
  deleteRequest: (reqId: number, editToken?: string, adminPin?: string) => {
    const qs = editToken ? `?edit_token=${encodeURIComponent(editToken)}` : '';
    return apiFetch<{ ok: boolean }>(`/api/requests/${reqId}${qs}`, { method: 'DELETE' }, adminPin);
  },
  updateGapPolicy: (batchId: number, gapPolicy: GapPolicy, adminPin: string) =>
    apiFetch<Batch>(
      `/api/batches/${batchId}/gap-policy`,
      { method: 'PATCH', body: JSON.stringify({ gap_policy: gapPolicy }) },
      adminPin,
    ),
  lockBatch: (batchId: number, adminPin: string) =>
    apiFetch<BatchDetail>(`/api/batches/${batchId}/lock`, { method: 'POST' }, adminPin),
  reopenBatch: (batchId: number, adminPin: string) =>
    apiFetch<BatchDetail>(`/api/batches/${batchId}/reopen`, { method: 'POST' }, adminPin),
  updateRequestStatus: (batchId: number, reqId: number, status: string, adminPin: string) =>
    apiFetch<SampleRequest>(
      `/api/batches/${batchId}/requests/${reqId}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
      adminPin,
    ),
  triggerRun: (
    batchId: number,
    payload: {
      triggered_by: string;
      checklist_snapshot: Record<string, boolean>;
      protocol_id?: number;
      sample_count?: number;
      elution_volume_ul?: number;
      pm1_well?: string;
      bead_well?: string;
      mock_outcome?: string;
    },
    adminPin: string,
  ) =>
    apiFetch<RunRecord>(
      `/api/batches/${batchId}/run`,
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  triggerQuickRun: (
    payload: {
      assay_type: AssayType;
      protocol_id?: number;
      sample_count: number;
      elution_volume_ul?: number;
      pm1_well?: string;
      bead_well?: string;
      batch_mode?: string;
      triggered_by: string;
      checklist_snapshot: Record<string, boolean>;
      start_step?: number;
      end_step?: number;
      mock_outcome?: string;
    },
    adminPin: string,
  ) =>
    apiFetch<RunRecord>(
      '/api/quick-runs',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  listRecentRuns: () => apiFetch<RunRecord[]>('/api/runs/recent'),
  issueRunAction: (runId: number, action: 'play' | 'pause' | 'stop', adminPin: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/runs/${runId}/action`,
      { method: 'POST', body: JSON.stringify({ action }) },
      adminPin,
    ),
  listLogs: (params?: { error_code?: string; run_id?: string; level?: string }) => {
    const qs = new URLSearchParams();
    if (params?.error_code) qs.set('error_code', params.error_code);
    if (params?.run_id) qs.set('run_id', params.run_id);
    if (params?.level) qs.set('level', params.level);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<RobotLog[]>(`/api/logs${suffix}`);
  },
  listProtocols: () => apiFetch<Protocol[]>('/api/protocols'),
  listProtocolFiles: () =>
    apiFetch<Array<{ file_path: string; size_bytes: number; exists: boolean }>>(
      '/api/protocols/files',
    ),
  getProtocolFileContent: (filename: string) =>
    apiFetch<{ file_path: string; content: string }>(
      `/api/protocols/files/${encodeURIComponent(filename)}`,
    ),
  registerProtocol: (
    payload: {
      name: string;
      file_path: string;
      batch_mode: ProtocolBatchMode;
      assay_type: AssayType;
      vendor_kit: string;
    },
    adminPin: string,
  ) =>
    apiFetch<Protocol>(
      '/api/protocols',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  getTipStatus: (kit: string, sampleCount: number, elutionVolumeUl: number) =>
    apiFetch<import('./types').TipStatusResponse>(
      `/api/tips/status?kit=${encodeURIComponent(kit)}&sample_count=${sampleCount}&elution_volume_ul=${elutionVolumeUl}`,
    ),
  resetTipInventory: (rackSlot: 'D2_1000' | 'A2_200' | 'ALL', adminPin: string) =>
    apiFetch<{ ok: boolean; reset: string }>(
      '/api/tips/reset',
      { method: 'POST', body: JSON.stringify({ rack_slot: rackSlot }) },
      adminPin,
    ),
  setTipInventory: (
    payload: {
      d2_used_cols?: number;
      a2_used_tips?: number;
      d2_present_mask?: string;
      a2_present_mask?: string;
    },
    adminPin: string,
  ) =>
    apiFetch<{ ok: boolean }>(
      '/api/tips/set',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  syncTipsFromLogs: (payload: { run_ids?: number[]; max_runs?: number }, adminPin: string) =>
    apiFetch<{
      ok: boolean;
      applied_runs: number;
      d2_remaining_tips: number;
      a2_remaining_tips: number;
      d2_present_mask: string;
      a2_present_mask: string;
    }>(
      '/api/tips/sync-from-logs',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  getPlateStatus: (kit: string, sampleCount: number, elutionVolumeUl: number) =>
    apiFetch<import('./types').PlateStatusResponse>(
      `/api/plate/status?kit=${encodeURIComponent(kit)}&sample_count=${sampleCount}&elution_volume_ul=${elutionVolumeUl}`,
    ),
  setPlateInventory: (
    payload: {
      used_mask?: string;
      preferred_start_col?: number;
      preferred_start_row?: number;
      plate_label?: string;
    },
    adminPin: string,
  ) =>
    apiFetch<{ ok: boolean }>(
      '/api/plate/set',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
  resetPlateInventory: (adminPin: string) =>
    apiFetch<{ ok: boolean }>('/api/plate/reset', { method: 'POST' }, adminPin),
  syncPlateFromLogs: (payload: { run_ids?: number[]; max_runs?: number }, adminPin: string) =>
    apiFetch<{ ok: boolean; applied_runs: number; used_wells: number; used_mask: string }>(
      '/api/plate/sync-from-logs',
      { method: 'POST', body: JSON.stringify(payload) },
      adminPin,
    ),
};

