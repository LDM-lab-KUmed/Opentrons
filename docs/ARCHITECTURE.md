# Opentrons Flex 자동화 중앙 서버 및 CI/CD 배포 시스템 설계서

> 본 문서는 랩 내 Opentrons Flex 미니프렙 자동화 중앙 서버 구축을 위해 확정한 최종 아키텍처, 데이터베이스 스키마, 장비 통신 규약, CI/CD·롤백 정책 및 단계별 로드맵을 정리한 기준 문서입니다.

---

## 1. 프로젝트 목표 및 기본 원칙

* **목표**: 랩원들이 하루 2회(`오전 10:30`, `오후 15:30`) 진행하는 미니프렙 샘플을 웹으로 취합해 96웰 플레이트에 자동 배정하고, 윈도우 노트북 중앙 제어 서버에서 Opentrons Flex로 프로토콜을 전송해 실행·에러 수집·이력 관리까지 일원화하는 시스템 구축
* **코드와 운영 데이터 분리**: 프로토콜/랩웨어 원본 코드와 버전 관리(변경 비교, 롤백)는 **GitHub 단일 진실 공급원(Single Source of Truth)**에만 두고, PostgreSQL에는 코드 전문 대신 파일 경로, Git 커밋 해시, 매일 쌓이는 배치·신청·웰 매핑·실행·에러 데이터만 저장
* **프로토콜·랩웨어 슬롯 분리**: 바이오니아 미니프렙 코드는 추후 별도로 제공될 예정이므로 현재 단계에서는 임의 작성/포함하지 않고, 추후 어떤 프로토콜과 커스텀 랩웨어든 배치 모드에 맞춰 연결할 수 있도록 빈 슬롯(`protocols/`, `labware/`)만 유지
* **원격 개발 및 자동 배포**: 일상적인 개발·테스트·푸시는 맥북에서 수행하고, 윈도우 노트북은 초기 1회 세팅 이후 24시간 가동되는 중앙 제어 서버 겸 장비 중계기로 운영
* **타임존 고정 원칙**: 모든 컨테이너(`TZ=Asia/Seoul`), PostgreSQL(`TIMESTAMPTZ`), 백엔드 배치 생성·마감 로직은 **한국 표준시(KST, `Asia/Seoul`)** 기준으로 통일
* **설정 외부화**: 배치 마감 시각, 알림 웹훅 대상, `gap_policy` 기본값, 담당자 PIN 등은 코드에 하드코딩하지 않고 환경변수(`.env`) 또는 DB 설정 테이블로 관리해 추후 무코드 변경 가능

---

## 2. 전체 시스템 구조 및 하드웨어 환경

```mermaid
flowchart LR
    Dev["맥북 개발 PC<br/>(VS Code, Git, Docker Desktop)"] -->|git push| GH["GitHub Private Monorepo<br/>& GitHub Actions"]
    GH -->|"Self-hosted Runner<br/>(Windows 서비스)"| Win["윈도우 노트북 중앙 서버<br/>(Docker Compose, 24h)"]
    Win <-->|"유선 직결 Ethernet<br/>HTTP API :31950"| Flex["Opentrons Flex<br/>(Gripper 포함)"]
    Lab["랩원 / 담당자 브라우저"] -->|"Tailscale 또는<br/>랩 전용 공유기"| Win
    Win -.->|"완료/에러/일시정지 웹훅"| Chat["메신저 알림<br/>(추후 선정)"]
```

### 2.1 구성 요소
* **외부 개발 PC (맥북)**: VS Code(Mac용 Visual Studio는 2024년 8월 31일 공식 지원 종료), Git, Docker Desktop으로 개발·로컬 검증 후 GitHub Private 저장소에 `git push`
* **GitHub & GitHub Actions (CI/CD)**: 단일 저장소(Monorepo)로 프로토콜, 커스텀 랩웨어, 서버 코드를 통합 관리하며, `main` 브랜치 푸시 시 자동 검증·배포 워크플로우 실행 및 `workflow_dispatch` 기반 롤백 지원
* **중앙 제어 서버 (오픈트론 전용 윈도우 노트북)**: GitHub Actions Self-hosted Runner를 Windows 서비스로 상시 구동해 외부 포트포워딩이나 방화벽 개방 없이 최신 코드를 받아와 Docker 서비스를 갱신
* **장비 연동 (Opentrons Flex)**: 윈도우 노트북과 유선(LAN 또는 노트북용 USB-to-Ethernet 어댑터)으로 직결하고 HTTP API(`31950` 포트)로 통신. 서버가 프로토콜/랩웨어 업로드·실행(`POST`)과 1~2초 주기 상태·에러 조회(`GET` 폴링)를 주도
  * **듀얼 네트워크 충돌 방지**: Wi-Fi/Tailscale(인터넷·랩망)과 유선 직결(로봇)을 분리할 때, 유선 어댑터는 **기본 게이트웨이를 비운 고정 사설 IP 대역(예: `192.168.50.x/24`)**을 사용해 Docker/WSL2 라우팅 충돌을 방지(실장비 연결 시 컨테이너 → Flex `:31950` 통신 최우선 검증)
* **랩 내부 접속 망 분리**: 노트북과 로봇 사이는 유선 직결을 유지하고, 랩원 접속 경로는 Tailscale(우선 권장) 또는 실험실 전용 공유기(고정 IP)로 분리해 공용 와이파이 차단을 회피

### 2.2 대상 하드웨어 기준 (Opentrons Flex)
* **그리퍼**: **Flex Gripper 장착 (확정)** — Heater-Shaker(`D1`) / Magnetic Block(`C1`) ↔ 일반 슬롯 및 Staging Area 팁랙·플레이트 자동 이동
* **피펫**: 좌 `1000 µL 1채널 피펫` (1~7샘플 및 `B1` 1.7 mL 튜브 재현탁 담당), 우 `1000 µL 8채널 피펫` (8~32샘플 플레이트 처리 담당)
* **모듈 및 픽스처**:
  * `B1`: **24-well 1.5/1.7 mL 튜브랙** (`opentrons_24_tuberack_nest_1.5ml_snapcap`) — Col 1~5 펠릿 튜브(`A1–D1` 등, 뚜껑 개방) 및 1채널 소량 시약(`A6` NanoBeads, `B6` DW/EA)
  * `B2`: 12-well 시약 리저버 (`nest_12_reservoir_15ml`) / `B3`: 폐액 리저버 (`nest_1_reservoir_195ml`)
  * `C1`: **96-well Magnetic Block GEN1** / `C2`: 작업용 96 Deep-Well Plate (`nest_96_wellplate_2ml_deep`)
  * `D1`: **Heater-Shaker Module GEN1 + 96 Deep-Well 어댑터** (`opentrons_96_deep_well_adapter`, Temperature Module 미장착)
  * `D2`: 최종 96-well PCR 용출 플레이트 / `D3`: Trash Bin
  * `A4~C4`: Staging Area (대량 배치 시 예비 팁랙 및 스왑 슬롯)
* **기본 팁랙 배치**: `A1` (`200 µL` 필터 팁랙), `A2` (`1000 µL` 활성 팁랙; 샘플 수 증가 시 `A3`/`C3` 및 Staging `A4`/`B4` 자동 확장)

---

## 3. 기술 스택 및 Docker 컨테이너 구성

모든 서버 구성 요소는 Docker Compose로 통합해 맥북에서 검증한 구성을 윈도우 노트북에 그대로 이식합니다.

| 컨테이너 | 기술 스택 | 역할 |
|---|---|---|
| `db` | PostgreSQL 16 (`postgres:16-alpine`) | 배치, 신청, 96웰 매핑, 실행 이력, 에러 원본(`JSONB`)을 영구 볼륨(`pgdata`)에 저장 (`TZ=Asia/Seoul`) |
| `backend` | **Rust** (`Axum` + `Tokio` + `SQLx` + `Reqwest`) | REST API, SSE 실시간 상태 브로드캐스트, DB 트랜잭션·마이그레이션, Opentrons `:31950` 통신, 백그라운드 폴링, Deploy Lock 상태 관리, 웹훅 알림 |
| `frontend` | React (Vite) + Nginx | 3개 탭 웹 대시보드 제공 및 `/api/` 요청을 `backend:8080`으로 리버스 프록시(SSE 버퍼링 비활성화 포함) |
| `mock-robot` | Python (`FastAPI`) | 실제 장비 연동 전 통신·에러·상태 전이를 검증하는 가상 로봇 컨테이너(`:31950` 모방). 실장비 연결 시 `ROBOT_URL` 환경변수만 `http://[로봇_IP]:31950`으로 전환 |

### 확정 프로젝트 폴더 구조

```text
Opentrons/
  .github/workflows/
    ci_cd.yml                 # 검증, Deploy Lock, 자동 배포, workflow_dispatch 롤백
  docs/
    ARCHITECTURE.md           # 본 설계 문서
  protocols/                  # 추후 프로토콜(.py) 추가 자리 (.gitkeep만 유지)
  labware/                    # 추후 바이오니아 등 커스텀 랩웨어(.json) 추가 자리 (.gitkeep만 유지)
  mock-robot/                 # 테스트용 가상 오픈트론 (HTTP API :31950 모방)
  backend/
    migrations/               # SQLx 스키마 마이그레이션 (하위 호환 원칙)
    src/                      # Rust 제어 서버 (Axum + Tokio + SQLx + Reqwest)
  frontend/
    src/                      # React 3개 탭 대시보드
  docker-compose.yml          # 4개 컨테이너 통합 실행 설정
  .gitattributes              # LF 줄바꿈 고정 (macOS 개발 ↔ Windows Runner 호환)
  .gitignore
  README.md
```

---

## 4. Opentrons Flex HTTP API (`31950`) 연동 규약

`backend`의 로봇 클라이언트와 `mock-robot`은 아래 동일한 API 시퀀스 계약을 따릅니다.

1. **공통 헤더**: 모든 요청에 **`Opentrons-Version: *`** (또는 검증된 고정 메이저 버전) 헤더 필수 포함
2. **프로토콜 & 커스텀 랩웨어 업로드**: `POST /protocols`
   * 프로토콜 `.py` 파일과 `labware/*.json` 커스텀 랩웨어 정의 파일을 함께 멀티파트 업로드
   * 비동기 분석이 수행되므로 `GET /protocols/{protocolId}/analyses` 폴링으로 **분석 완료(`completed`) 및 에러 없음**을 확인한 뒤 다음 단계 진행
3. **데이터 파일 업로드 (웰 매핑/런타임 입력 전달 시)**: `POST /dataFiles`
   * `blank` 칸이 섞인 실제 사용 웰 좌표 목록 등을 프로토콜 API 2.20+ CSV 런타임 파라미터 규약에 맞춰 전달(최종 파라미터 스키마는 바이오니아 코드 수령 후 확정)
4. **실행(Run) 생성**: `POST /runs`
   * `protocolId`, `runTimeParameterValues`, `runTimeParameterFiles` 전달
5. **Labware Offset(LPC) 적용**: `POST /runs/{runId}/labware_offsets`
   * 로봇에 저장된 Labware Calibration/Offset을 조회해 Run에 반영(실장비 Z축 오차 방지)
6. **실행 제어 액션**: `POST /runs/{runId}/actions`
   * `play`(시작/재개), `pause`(일시정지), `stop`(비상 중단)
7. **상태·에러 폴링 (백그라운드 1~2초 주기)**:
   * `GET /runs/{runId}`: 전체 상태(`running`, `paused`, `awaiting-recovery`, `stop-requested`, `succeeded`, `failed`, `stopped`)
   * `GET /runs/{runId}/commandErrors`: 상세 명령 에러 수집 → `robot_logs`에 `raw_payload(JSONB)` 포함 기록
   * 수집된 상태는 백엔드가 **SSE(Server-Sent Events)**로 접속 중인 대시보드에 브로드캐스트
   * `awaiting-recovery`, `paused`, `succeeded`, `failed` 전환 시 외부 웹훅 알림 트리거

---

## 5. 하루 2회 배치 운영 워크플로우

오전·오후 배치는 배양 조건과 용출 기준이 다르므로 DB와 UI에서 별도 모드로 완전히 격리합니다.

| 모드 코드 | 기본 실행 시각 | 마감 시각 | 배양 조건 / 기준 태깅 |
|---|---|---|---|
| `MORNING_OV` | `10:30` KST | 설정값 (추후 확정, 예: `09:45~10:00` 권장) | Overnight 배양 기준, 스핀컬럼 기준 Elution `30 µL` 상당 |
| `AFTERNOON_FAST` | `15:30` KST | 설정값 (추후 확정, 예: `14:45~15:00` 권장) | 당일 10시 시작 2 mL 저균체 배양(~5.5h, 빠른 시퀀싱 스크리닝), 스핀컬럼 기준 Elution 약 `12 µL` 상당 |

> 실행 시각·마감 시각 및 주말/공휴일 배치 생성 여부는 환경변수/설정으로 관리해 코드 수정 없이 변경 가능합니다.

### 처리 흐름 (5단계)
1. **배치 생성 및 신청**: 매일 오전·오후 배치가 자동 생성되고, 랩원이 탭 1에서 배치·이름·샘플 수·샘플명 접두어(선택)·메모를 등록. **마감 전까지 본인 신청 수정/취소 가능**
2. **마감 및 96웰 자동 배정**: 마감 시각(또는 담당자 수동 마감)에 접수가 잠기고 96웰 플레이트(`A1~H12`, 세로 컬럼 우선) 좌표에 자동 배정. 늦은 신청은 다음 배치 대기열(`deferred`)로 넘기거나 담당자가 수동 편입
   * **확정 후 재배정 금지 가드**: `locked` 이후 상태에서는 이미 플레이트에 샘플을 옮겼을 수 있으므로 자동 웰 좌표 재계산을 금지
   * **96웰 초과 처리**: 빈칸 포함 96웰 초과 시 `plate_index` 확장 또는 초과 신청 자동 `deferred` 처리(정책으로 제어)
3. **준비 및 체크리스트 확인**: 담당자가 96웰 도면을 보고 샘플을 옮긴 뒤 준비 체크리스트(시약/팁랙 잔량, 폐기물 통, D1 Heater-Shaker 96웰 어댑터 및 C1 자석 블록 세팅, 플레이트 A1 방향, 그리퍼 영역 장애물 확인 등)를 체크하고 담당자명을 입력해야 `[오픈트론 실행]` 버튼 활성화
4. **전송·실행·실시간 관제**: 버튼 클릭 시 해당 배치 모드에 매핑된 프로토콜·커스텀 랩웨어·파라미터를 Flex에 전송하고 상태 및 에러 코드를 DB에 기록(실행 시 `triggered_by`, `checklist_snapshot` 함께 저장)
5. **결과 확정 및 CSV 내보내기**: 실행 종료 후 완료/실패 상태를 확정하고, 시퀀싱 의뢰서 작성에 바로 쓸 수 있는 웰별 소유자 정보 CSV 내려받기 지원(추후 업체별 포맷 템플릿 확장 가능)

### 신청자 간 빈칸 규칙 (`gap_policy`)
DB에 빈칸을 `slot_type = 'blank'` (`request_id = NULL`)로 명시 기록하며, `batches.gap_policy` 설정값으로 코드 수정 없이 변경합니다.

| 정책값 | 동작 (세로 `A1→H1` 컬럼 기준) | 특징 |
|---|---|---|
| `none` | 신청자 간 빈칸 없음 | 최대 96샘플 수용, 교차 오염/오입 위험 큼 |
| `one_well` | 신청자 사이 1웰 비우기 | 웰 낭비 최소, 단 **한 컬럼에 여러 신청자가 섞여 8채널 피펫 사용 불리** |
| **`new_column` (기본 권장)** | 다음 신청자는 새 컬럼(`A*`)에서 시작 | **1컬럼=1사람**, **8채널 피펫 최적화**, 실수/오염 방지 균형 우수 |
| `one_column` | 신청자 사이 1컬럼(8웰) 전체 비우기 | 물리적 격리 최상, 수용 샘플 수 크게 감소 |

---

## 6. PostgreSQL 데이터베이스 설계 (6개 테이블)

모든 시각 컬럼은 `TIMESTAMPTZ`를 사용하고, 모든 스키마 변경은 **Rust 기동 시 자동 적용되는 `sqlx::migrate!()`**로 관리합니다.
> 롤백 안전을 위해 마이그레이션은 **하위 호환(Expand-and-Contract)** 원칙을 따릅니다(컬럼 즉시 삭제/이름 변경 금지).

### 1) `protocols`
* `id` (PK), `name`, `file_path`, `commit_hash`, `batch_mode` (`MORNING_OV` / `AFTERNOON_FAST`), `is_active`, `deployed_at`
* 프로토콜 코드 전문은 저장하지 않으며 배치 모드별 활성 프로토콜 매핑 용도

### 2) `batches`
* `id` (PK), `batch_date` (`DATE`, KST 기준), `mode` (`MORNING_OV` / `AFTERNOON_FAST`), `cutoff_at` (`TIMESTAMPTZ`), `scheduled_run_at` (`TIMESTAMPTZ`), `gap_policy`, `status` (`open` / `locked` / `running` / `completed` / `failed` / `cancelled`), `total_samples`, `created_at`, `locked_at`
* `(batch_date, mode)` `UNIQUE` 제약으로 중복 배치 생성 방지

### 3) `sample_requests`
* `id` (PK), `batch_id` (FK → `batches`), `requester_name`, `sample_count`, `sample_prefix`, `note`, `edit_token_hash` (마감 전 본인 수정/취소용), `status` (`queued` / `assigned` / `deferred` / `cancelled`), `created_at`, `updated_at`

### 4) `well_assignments`
* `id` (PK), `batch_id` (FK → `batches`), `request_id` (FK → `sample_requests`, nullable), `plate_index` (기본 `1`, 96웰 초과 대비), `well_pos` (`A1`~`H12`), `slot_type` (`sample` / `blank` / `control` / `empty`), `sample_label`, `is_flagged`
* `(batch_id, plate_index, well_pos)` `UNIQUE` 제약으로 중복 배정 원천 차단

### 5) `runs`
* `id` (PK), `batch_id` (FK → `batches`), `protocol_id` (FK → `protocols`), `commit_hash` (실행 시점 버전 스냅샷), `opentrons_run_id`, `status`, `triggered_by` (담당자명), `checklist_snapshot` (`JSONB`), `error_summary`, `started_at`, `ended_at`

### 6) `robot_logs`
* `id` (PK), `run_id` (FK → `runs`), `log_level`, `error_code`, `error_type`, `detail`, `raw_payload` (`JSONB`), `created_at`

---

## 7. 웹 대시보드 화면 구성 (3개 탭)

* **탭 1 — 프렙 신청 (랩원용, 무로그인)**:
  * 이름, 오늘 오전/오후 배치 선택, 샘플 개수, 샘플 접두어/메모 입력 폼
  * 현재 누적 샘플 수, 마감 카운트다운, 신청 내역 확인 및 **마감 전 본인 신청 수정/취소**
* **탭 2 — 배치 관제 및 96웰 맵 (담당자용, 최소 PIN 보호)**:
  * 오전/오후 배치 전환, 마감·재개 및 늦은 신청 편입/이월 처리
  * 신청자별 색상·빈칸(`blank`)이 구분된 96웰 도면 및 인쇄/CSV 미리보기
  * 담당자명 입력 + 준비 체크리스트 확인 후 활성화되는 `[오픈트론 실행]` 및 비상 `[일시정지 / 재개 / 중단]` 버튼
  * **SSE 기반 실시간 상태** 및 에러/`awaiting-recovery`/`paused` 배너
* **탭 3 — 이력·에러·배포 관리 (운영자용, 최소 PIN 보호)**:
  * 과거 배치 이력, `triggered_by`/체크리스트 스냅샷, 에러 코드별 로그 검색
  * 배치별 플레이트 맵 CSV 다운로드(추후 시퀀싱 업체별 템플릿 확장)
  * 현재 배포된 Git 커밋 해시/태그 확인 및 **GitHub Actions 롤백 워크플로우 바로가기**

> 보안 기준: 랩원 편의성을 위해 탭 1은 무로그인으로 두되, 탭 2·3의 상태 변경 API(마감 해제, 실행, 중단 등)는 환경변수 기반 **담당자 PIN/토큰**으로 최소한의 오작동 방어선을 둡니다.

---

## 8. CI/CD, 배포 안전장치, 롤백 및 유지보수 계획

### 8.1 GitHub Actions & Deploy Lock
* **조건부 시뮬레이션 검증**: 클라우드 단계에서 `protocols/*.py` 파일이 존재할 때만 `opentrons_simulate` 검증 실행(`labware/` 커스텀 랩웨어 JSON 경로 함께 전달)
* **실행 중 배포 차단 (Deploy Lock)**: 로봇이 `running` / `paused` / `awaiting-recovery` 상태일 때 `git push`가 들어오면 모니터링 끊김을 막기 위해 배포를 보류·대기
* **경쟁 상태 방지**: 배포 직전 백엔드 유지보수 잠금 API를 호출해 **컨테이너 교체 중 신규 `[실행]` 요청이 들어오지 않도록 차단**
* **배포 시 DB 보존**: 일반적인 앱 업데이트에서는 `db` 컨테이너(`pgdata`)를 유지한 채 `backend`와 `frontend`만 재시작
* **줄바꿈 고정**: `.gitattributes`로 `*.py`, `*.sh`, `*.sql`, `*.yml`, `*.rs`, `*.ts` 등을 `LF`로 고정해 macOS ↔ Windows 호환성 확보

### 8.2 롤백 전략 (Git 태그 + `workflow_dispatch`)
* 정상 배포 완료 시 Git 태그(`v1.0.0`, `v1.0.1` 등)를 유지
* 장애 발생 시 GitHub Actions의 `workflow_dispatch` 워크플로우에 **되돌릴 태그 또는 커밋 해시**를 입력해 재배포
  * 별도 서버 아카이브 폴더 없이 Git 단일 진실 공급원 유지
  * 기존 Deploy Lock 및 검증 절차를 동일하게 통과
  * DB(`pgdata`)는 보존하며, 하위 호환 마이그레이션 원칙으로 구버전 앱 기동 안전성 확보

### 8.3 윈도우 노트북 운영 안정화 및 백업
* **전원/재부팅 관리**: 절전·덮개 닫기 해제(완료), Windows Update 자동 재부팅 방지, 재부팅 대비 자동 로그인 설정 및 Docker Desktop 자동 시작, `.wslconfig` 메모리 상한 지정
* **데이터 백업**: Windows 작업 스케줄러(PowerShell 스크립트)로 하루 1회 `pg_dump` 결과를 클라우드 동기화 폴더에 백업하고 **최근 N일 자동 로테이션** 적용. 3단계 세팅 시 **실제 복구 테스트 1회** 수행
* **수동 우회 경로**: 중앙 서버 장애 시에도 공식 Opentrons App으로 즉시 실행할 수 있도록 최신 정상 프로토콜·커스텀 랩웨어 파일을 노트북 일반 폴더에도 동기화 유지
* **외부 알림**: `succeeded`, `failed`, `paused`, `awaiting-recovery` 상태 전환 시 Rust 백엔드가 메신저 웹훅으로 요약 전송

---

## 9. 단계별 실행 로드맵

* **완료 (0단계 사전 작업)**: 윈도우 노트북 절전 모드 및 덮개 닫기 동작 해제, GitHub Private 저장소 연결, 최종 아키텍처·폴더 구조 확정
* **1단계 — 저장소 기본 구조 및 설계 문서 정비 (현재 단계)**
  * `docs/ARCHITECTURE.md`, `.gitattributes`, `.gitignore`, 빈 슬롯(`protocols/`, `labware/`, `mock-robot/`, `backend/`, `frontend/`, `.github/workflows/`) 및 `README.md` 구성
* **2단계 — 중앙 서버 MVP 구현 및 맥북 로컬 검증**
  * 6개 테이블 `sqlx` 마이그레이션, `mock-robot`(전체 HTTP API 시퀀스 모방), Rust 백엔드(배치·신청·`gap_policy` 96웰 매핑·실행·`commandErrors` 폴링·SSE·PIN·Deploy Lock), React 3개 탭 대시보드, `docker-compose.yml`, `ci_cd.yml`(자동 배포 + `workflow_dispatch` 롤백) 작성 후 `http://localhost:3000`에서 전체 흐름 검증 및 `git push`
* **3단계 — 윈도우 노트북 서버 세팅 (1회)**
  * WSL 2(`.wslconfig`)·Git·Docker Desktop 설치 및 자동 시작, Windows Update 자동 재부팅 방지/자동 로그인 설정 → GitHub Actions Self-hosted Runner(Windows x64) Windows 서비스 등록(`Idle` 확인) → 저장소 클론 및 Docker 1차 기동 → `pg_dump` 일일 백업 + 로테이션 + 복구 테스트 1회
* **4단계 — 실장비 연동**
  * Opentrons App 설치 후 Flex 유선 직결 고정 IP(`192.168.50.x/24` 등) 확인, 컨테이너 → Flex `:31950` 통신 및 Tailscale 공존 라우팅 검증 후 `ROBOT_URL`을 실장비 IP로 전환
* **5단계 — 프로토콜 연결 및 확장**
  * 바이오니아 미니프렙 코드 및 커스텀 랩웨어(`.json`) 수령 → Python 가상환경(`opentrons_simulate`) 검증 → `MORNING_OV` / `AFTERNOON_FAST` 모드·런타임 파라미터 매핑 → 이후 PCR/Gel 정제·농도 보정(Normalization)·시퀀싱 준비로 단계적 확장

---

## 10. 추후 확정·설정 예정 항목 (코드 외부화)

| 항목 | 현재 상태 | 기본/권장값 |
|---|---|---|
| 배치 접수 마감 시각 | 추후 조정 | 예시 `09:45~10:00` / `14:45~15:00` (`batches` / `.env` 설정) |
| 완료·에러·일시정지 알림 메신저 | 추후 선정 | Slack 또는 Discord Webhook (`.env` `WEBHOOK_URL`) |
| 랩원 접속용 내부망 방식 | 추후 확정 | Tailscale 우선 권장 vs 실험실 전용 공유기 고정 IP |
| `gap_policy` 기본값 | 권장 확정 | `new_column` (우측 8채널 피펫 최적화, `batches` 단위 변경 가능) |
| 담당자/운영자 최소 PIN | 구현 시 설정 | `.env` `ADMIN_PIN` |
| 바이오니아 프로토콜·커스텀 랩웨어 | 수령 대기 | 수령 시 `protocols/`·`labware/` 추가 및 파라미터 계약 확정 |
