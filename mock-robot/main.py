"""Mock Opentrons Flex HTTP API server (:31950) for local integration testing.

Mirrors the Opentrons Flex HTTP API contract:
- Requires `Opentrons-Version` header on robot API routes
- POST /protocols (multipart) + GET /protocols/{id}/analyses
- POST /dataFiles (multipart CSV/data files)
- GET /labwareOffsets
- POST /runs + POST /runs/{id}/labware_offsets + POST /runs/{id}/actions
- GET /runs/{id} + GET /runs/{id}/commandErrors
- POST /mock/trigger-error/{id} (test-only error injection)
"""

from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

app = FastAPI(title="Mock Opentrons Flex HTTP API", version="1.0.0")

MOCK_STEP_DELAY_SEC = float(os.getenv("MOCK_STEP_DELAY_SEC", "1.5"))
MOCK_TOTAL_STEPS = int(os.getenv("MOCK_TOTAL_STEPS", "8"))

MOCK_STAGE_SEQUENCE: list[tuple[str, str, dict[str, Any]]] = [
    ("[STAGE 1/8] PM1 펠릿 현탁 및 C2 96 딥웰 자동 이송", "aspirate", {"volume": 205}),
    ("[STAGE 2/8] P2 용균 (D1 Heater-Shaker 1000 rpm 진탕)", "heaterShaker/setAndWaitForShakeSpeed", {"rpm": 1000}),
    ("[STAGE 3/8] PC 중화 (D1 즉시 혼합 후 C1 마그넷 이동)", "moveLabware", {"newLocation": {"slotName": "C1"}}),
    ("[STAGE 4/8] 1·2차 자석 정제 (세포 찌꺼기 제거)", "waitForDuration", {"seconds": 60, "message": "First debris magnetic clearing on C1"}),
    ("[STAGE 5/8] PB + NanoBeads DNA 결합 및 자석 포집", "heaterShaker/setAndWaitForShakeSpeed", {"rpm": 1000}),
    ("[STAGE 6/8] 80% 에탄올 1·2차 세척 (A3 50 mL 동적 수위 추적)", "waitForDuration", {"seconds": 35, "message": "80% EtOH wash #2 bead settling"}),
    ("[STAGE 7/8] WE 세척·파이프라인 잔량 완전 제거 및 건조", "waitForDuration", {"seconds": 75, "message": "Air-drying beads on C1 (1.25 min)"}),
    ("[STAGE 8/8] 60°C 가열 용출·2중 자석 정제 및 A1 최종 회수", "heaterShaker/setTargetTemperature", {"celsius": 60}),
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# In-memory state stores
PROTOCOLS: dict[str, dict[str, Any]] = {}
DATA_FILES: dict[str, dict[str, Any]] = {}
RUNS: dict[str, dict[str, Any]] = {}
RUN_TASKS: dict[str, asyncio.Task[None]] = {}

SAVED_LABWARE_OFFSETS: list[dict[str, Any]] = [
    {
        "id": "offset-mock-tips-200",
        "createdAt": "2026-01-01T00:00:00+00:00",
        "definitionUri": "opentrons/opentrons_flex_96_tiprack_200ul/1",
        "location": {"slotName": "A1"},
        "vector": {"x": 0.0, "y": 0.0, "z": 0.0},
    },
    {
        "id": "offset-mock-tips-1000",
        "createdAt": "2026-01-01T00:00:00+00:00",
        "definitionUri": "opentrons/opentrons_flex_96_tiprack_1000ul/1",
        "location": {"slotName": "A2"},
        "vector": {"x": 0.0, "y": 0.0, "z": 0.0},
    },
]


def require_opentrons_version(opentrons_version: str | None) -> None:
    if not opentrons_version:
        raise HTTPException(
            status_code=400,
            detail={
                "errors": [
                    {
                        "id": "MissingHeader",
                        "title": "Missing Opentrons-Version header",
                        "detail": "The Opentrons-Version header is required (e.g. '*').",
                    }
                ]
            },
        )


@app.get("/health")
async def get_health(
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    return {
        "name": "Mock-Flex-01",
        "robot_model": "OT-3 Standard",
        "api_version": "8.4.0",
        "fw_version": "mock-1.0.0",
        "system_version": "8.4.0",
        "robot_serial": "FLX-MOCK-0001",
        "links": {
            "apiLog": "/logs/api.log",
            "serialLog": "/logs/serial.log",
        },
    }


@app.post("/protocols", status_code=201)
async def upload_protocol(
    files: list[UploadFile] = File(...),
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    protocol_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())
    stored_files = []
    for f in files:
        content = await f.read()
        stored_files.append(
            {
                "name": f.filename or "unnamed",
                "role": "main" if (f.filename or "").endswith(".py") else "labware",
                "size": len(content),
            }
        )

    protocol_record = {
        "id": protocol_id,
        "createdAt": utc_now_iso(),
        "protocolType": "python",
        "robotType": "OT-3 Standard",
        "files": stored_files,
        "analysisSummaries": [{"id": analysis_id, "status": "pending"}],
        "analyses": [
            {
                "id": analysis_id,
                "status": "pending",
                "result": None,
                "errors": [],
                "createdAt": utc_now_iso(),
            }
        ],
    }
    PROTOCOLS[protocol_id] = protocol_record

    async def complete_analysis() -> None:
        await asyncio.sleep(0.25)
        rec = PROTOCOLS.get(protocol_id)
        if rec:
            rec["analysisSummaries"][0]["status"] = "completed"
            rec["analyses"][0]["status"] = "completed"
            rec["analyses"][0]["result"] = "ok"

    asyncio.create_task(complete_analysis())
    return {"data": protocol_record}


@app.get("/protocols/{protocol_id}/analyses")
async def get_protocol_analyses(
    protocol_id: str,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    rec = PROTOCOLS.get(protocol_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Protocol not found")
    return {"data": rec["analyses"]}


@app.post("/dataFiles", status_code=201)
async def upload_data_file(
    file: UploadFile = File(...),
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    file_id = str(uuid.uuid4())
    content = await file.read()
    record = {
        "id": file_id,
        "name": file.filename or "well_map.csv",
        "createdAt": utc_now_iso(),
        "size": len(content),
    }
    DATA_FILES[file_id] = record
    return {"data": record}


@app.get("/labwareOffsets")
async def get_labware_offsets(
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    return {"data": SAVED_LABWARE_OFFSETS}


class CreateRunData(BaseModel):
    protocolId: str | None = None
    runTimeParameterValues: dict[str, Any] = Field(default_factory=dict)
    runTimeParameterFiles: dict[str, str] = Field(default_factory=dict)


class CreateRunRequest(BaseModel):
    data: CreateRunData


@app.post("/runs", status_code=201)
async def create_run(
    body: CreateRunRequest,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run_id = str(uuid.uuid4())
    now = utc_now_iso()
    run_record = {
        "id": run_id,
        "createdAt": now,
        "startedAt": None,
        "completedAt": None,
        "status": "idle",
        "current": True,
        "protocolId": body.data.protocolId,
        "runTimeParameterValues": body.data.runTimeParameterValues,
        "runTimeParameterFiles": body.data.runTimeParameterFiles,
        "labwareOffsets": [],
        "errors": [],
        "commandErrors": [],
        "commands": [],
        "actions": [],
        "progress": {"step": 0, "total": MOCK_TOTAL_STEPS},
    }
    # Mark older runs as non-current
    for existing in RUNS.values():
        existing["current"] = False
    RUNS[run_id] = run_record
    return {"data": run_record}


@app.post("/runs/{run_id}/labware_offsets", status_code=201)
async def add_labware_offset(
    run_id: str,
    request: Request,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    payload = await request.json()
    data = payload.get("data", payload)
    if isinstance(data, list):
        run["labwareOffsets"].extend(data)
    else:
        run["labwareOffsets"].append(data)
    return {"data": data}


class RunActionData(BaseModel):
    actionType: str


class RunActionRequest(BaseModel):
    data: RunActionData


def _append_mock_command(
    run: dict[str, Any],
    command_type: str,
    params: dict[str, Any],
    status: str = "succeeded",
) -> dict[str, Any]:
    now = utc_now_iso()
    cmd = {
        "id": str(uuid.uuid4()),
        "key": str(len(run["commands"])),
        "commandType": command_type,
        "status": status,
        "createdAt": now,
        "startedAt": now,
        "completedAt": now if status == "succeeded" else None,
        "params": params,
    }
    run["commands"].append(cmd)
    return cmd


async def _simulate_run(run_id: str) -> None:
    run = RUNS[run_id]
    rtp = run.get("runTimeParameterValues", {})
    outcome = str(rtp.get("mock_outcome", "succeed"))
    n_samples = int(rtp.get("sample_count", 4))
    elution_ul = int(rtp.get("elution_volume_ul", 50))
    step = int(run["progress"]["step"])
    total = int(run["progress"]["total"])

    while step < total:
        stage_idx = min(step, len(MOCK_STAGE_SEQUENCE) - 1)
        stage_msg, action_type, action_params = MOCK_STAGE_SEQUENCE[stage_idx]
        _append_mock_command(run, "comment", {"message": stage_msg}, status="succeeded")
        active_cmd = _append_mock_command(run, action_type, action_params, status="running")

        await asyncio.sleep(MOCK_STEP_DELAY_SEC)
        if run["status"] == "paused":
            continue
        if run["status"] in ("stopped", "stop-requested", "failed", "succeeded"):
            return

        active_cmd["status"] = "succeeded"
        active_cmd["completedAt"] = utc_now_iso()
        step += 1
        run["progress"]["step"] = step

        # Inject simulated failure/recovery midway if requested
        if outcome == "fail" and step == max(2, total // 2):
            err = {
                "id": str(uuid.uuid4()),
                "errorType": "TipPickupFailed",
                "errorCode": "3003",
                "createdAt": utc_now_iso(),
                "detail": "Simulated tip pickup failure on Flex pipette (slot A2/D2).",
            }
            active_cmd["status"] = "failed"
            active_cmd["error"] = err
            run["errors"].append(err)
            run["commandErrors"].append(err)
            run["status"] = "failed"
            run["completedAt"] = utc_now_iso()
            return

        if outcome == "awaiting_recovery" and step == max(2, total // 2):
            err = {
                "id": str(uuid.uuid4()),
                "errorType": "PipetteLiquidNotFound",
                "errorCode": "2017",
                "createdAt": utc_now_iso(),
                "detail": "Simulated liquid level detection warning; awaiting operator recovery.",
            }
            run["errors"].append(err)
            run["commandErrors"].append(err)
            run["status"] = "awaiting-recovery"
            return

    tube_loc = "A1 Cols 4-5 (A4-D5)" if n_samples <= 8 else "A1 clean 1.7mL tubes"
    _append_mock_command(
        run,
        "comment",
        {
            "message": (
                f"DONE [MagListo v27 | C2 Cols 1-4 (A-D) | A2/C4 200uL | {n_samples} samples]: "
                f"Clean DNA in {tube_loc} ({elution_ul} uL from {elution_ul + 10} uL elution)."
            )
        },
        status="succeeded",
    )
    run["status"] = "succeeded"
    run["completedAt"] = utc_now_iso()


@app.post("/runs/{run_id}/actions", status_code=201)
async def issue_run_action(
    run_id: str,
    body: RunActionRequest,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")

    action_type = body.data.actionType
    action = {
        "id": str(uuid.uuid4()),
        "createdAt": utc_now_iso(),
        "actionType": action_type,
    }
    run["actions"].append(action)

    if action_type == "play":
        if run["status"] in ("idle", "paused", "awaiting-recovery"):
            if run["startedAt"] is None:
                run["startedAt"] = utc_now_iso()
            run["status"] = "running"
            task = RUN_TASKS.get(run_id)
            if task is None or task.done():
                RUN_TASKS[run_id] = asyncio.create_task(_simulate_run(run_id))
    elif action_type == "pause":
        if run["status"] == "running":
            run["status"] = "paused"
    elif action_type == "stop":
        run["status"] = "stopped"
        run["completedAt"] = utc_now_iso()
        task = RUN_TASKS.get(run_id)
        if task and not task.done():
            task.cancel()
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported actionType: {action_type}")

    return {"data": action}


@app.get("/runs/{run_id}")
async def get_run(
    run_id: str,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    return {"data": run}


@app.get("/runs/{run_id}/commands")
async def get_run_commands(
    run_id: str,
    cursor: int | None = None,
    pageLength: int = 50,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    cmds: list[dict[str, Any]] = run.get("commands", [])
    total_len = len(cmds)
    page_len = max(1, min(250, pageLength))
    start = max(0, min(cursor, total_len)) if cursor is not None else max(0, total_len - page_len)
    sliced = cmds[start : start + page_len]
    return {
        "data": sliced,
        "meta": {
            "cursor": start,
            "totalLength": total_len,
        },
    }


@app.get("/runs/{run_id}/commandErrors")
async def get_run_command_errors(
    run_id: str,
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
) -> dict[str, Any]:
    require_opentrons_version(opentrons_version)
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    return {"data": run["commandErrors"]}


class TriggerErrorRequest(BaseModel):
    errorCode: str = "3999"
    errorType: str = "SimulatedHardwareError"
    detail: str = "Manually injected error from mock-robot test endpoint."
    targetStatus: str = "failed"


@app.post("/mock/trigger-error/{run_id}")
async def trigger_mock_error(run_id: str, body: TriggerErrorRequest) -> JSONResponse:
    run = RUNS.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    err = {
        "id": str(uuid.uuid4()),
        "errorType": body.errorType,
        "errorCode": body.errorCode,
        "createdAt": utc_now_iso(),
        "detail": body.detail,
    }
    run["errors"].append(err)
    run["commandErrors"].append(err)
    run["status"] = body.targetStatus
    if body.targetStatus == "failed":
        run["completedAt"] = utc_now_iso()
    return JSONResponse({"data": err, "runStatus": run["status"]})


@app.post("/camera/picture")
async def capture_mock_camera_picture(
    opentrons_version: str | None = Header(default=None, alias="Opentrons-Version"),
):
    """Simulates Opentrons Flex POST /camera/picture for local tip-rack camera inspection."""
    from fastapi.responses import Response

    require_opentrons_version(opentrons_version)
    ts = utc_now_iso()[:19].replace("T", " ") + " UTC"
    # Clean synthetic top-down Flex deck snapshot showing D2 (1000 uL) and A2 (200 uL) tip racks
    dots_d2 = []
    for c in range(12):
        for r in range(8):
            cx = 72 + c * 22
            cy = 110 + r * 22
            present = c >= 3
            fill = "#38bdf8" if present else "#1e293b"
            stroke = "#bae6fd" if present else "#475569"
            dots_d2.append(f'<circle cx="{cx}" cy="{cy}" r="7" fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>')
    dots_a2 = []
    for c in range(12):
        for r in range(8):
            cx = 412 + c * 22
            cy = 110 + r * 22
            present = c >= 2
            fill = "#facc15" if present else "#1e293b"
            stroke = "#fef08a" if present else "#475569"
            dots_a2.append(f'<circle cx="{cx}" cy="{cy}" r="6.5" fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>')

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="720" height="320" viewBox="0 0 720 320">
      <rect width="720" height="320" fill="#0f172a"/>
      <rect x="20" y="16" width="680" height="34" rx="6" fill="#1e293b"/>
      <text x="34" y="38" fill="#e2e8f0" font-family="sans-serif" font-size="14" font-weight="bold">Opentrons Flex Deck Camera Snapshot (Mock) — {ts}</text>
      <rect x="44" y="66" width="298" height="224" rx="10" fill="#111827" stroke="#38bdf8" stroke-width="2"/>
      <text x="58" y="90" fill="#7dd3fc" font-family="sans-serif" font-size="13" font-weight="bold">Slot D2 · 1000 uL Filter Tips (72/96 present)</text>
      {"".join(dots_d2)}
      <rect x="384" y="66" width="298" height="224" rx="10" fill="#111827" stroke="#facc15" stroke-width="2"/>
      <text x="398" y="90" fill="#fde047" font-family="sans-serif" font-size="13" font-weight="bold">Slot A2 · 200 uL Filter Tips (80/96 present)</text>
      {"".join(dots_a2)}
    </svg>"""
    return Response(content=svg.encode("utf-8"), media_type="image/svg+xml")

