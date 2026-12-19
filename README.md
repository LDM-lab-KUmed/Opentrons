# Opentrons Automation Server

랩 내 **Opentrons Flex (Gripper 포함)** 미니프렙 자동화 중앙 서버 및 CI/CD 배포 시스템 저장소입니다.

* 전체 설계 및 로드맵: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
* 윈도우 노트북 1회 세팅 가이드: [docs/WINDOWS_SERVER_SETUP.md](docs/WINDOWS_SERVER_SETUP.md)

## 로컬 실행 방법 (MacBook / Windows)

```bash
cp .env.example .env
docker compose up --build
```

* 웹 대시보드: `http://localhost:3000`
* 백엔드 API: `http://localhost:8080/api/health`
* 가상 로봇 (`mock-robot`): `http://localhost:31950`
* 기본 담당자 PIN (`.env`의 `ADMIN_PIN`): `1234`

> 실제 Opentrons Flex 연결 시 `.env`의 `ROBOT_URL`을 `http://[로봇_IP]:31950`으로 변경합니다.

## 폴더 구조

```text
.github/workflows/ci_cd.yml  # 조건부 시뮬레이션, Deploy Lock, 자동 배포, workflow_dispatch 롤백
docs/
  ARCHITECTURE.md            # 확정 시스템 설계서
  WINDOWS_SERVER_SETUP.md    # 3단계 윈도우 노트북 1회 세팅·백업 가이드
scripts/windows/             # Windows 자동 세팅, 일일 pg_dump 로테이션 백업, 복구 스크립트
protocols/                   # 추후 Opentrons 프로토콜(.py) 슬롯
labware/                     # 추후 커스텀 랩웨어(.json) 슬롯
mock-robot/                  # 개발/검증용 가상 Opentrons Flex (HTTP API :31950)
backend/
  migrations/                # SQLx DB 스키마 마이그레이션 (6개 테이블)
  src/                       # Rust 제어 서버 (Axum + Tokio + SQLx + Reqwest)
frontend/
  src/                       # React (Vite) 3개 탭 웹 대시보드
docker-compose.yml           # 4개 컨테이너 통합 실행 설정
```

## 현재 상태

* **1단계 완료**: 확정 설계 문서(`docs/ARCHITECTURE.md`) 및 기본 폴더 구조
* **2단계 완료**: 중앙 서버 MVP 구현 (`mock-robot`, SQLx 마이그레이션, Rust 백엔드, React 3개 탭, `docker-compose.yml`, `ci_cd.yml`)
* **3단계 준비 완료**: 윈도우 노트북 1회 자동 세팅·백업·복구 스크립트 및 가이드(`docs/WINDOWS_SERVER_SETUP.md`) 작성 완료 (윈도우 노트북에서 1회 실행 필요)
* **다음 단계**: 4단계 실장비(Opentrons Flex) 유선 직결 연동 및 5단계 바이오니아 프로토콜 연결