# Opentrons Automation Server (Nix Flake)

랩 내 **Opentrons Flex (Gripper + Heater-Shaker 포함)** 미니프렙 자동화 중앙 서버 및 CI/CD 배포 시스템 저장소입니다.
Docker 대신 **Nix Flake (`flake.nix`) + WSL 2 `systemd`**로 패키징·배포합니다.

* 전체 설계 및 로드맵: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
* **윈도우 노트북 WSL 2 + Nix 1회 세팅 가이드**: [docs/WINDOWS_NIX_SETUP.md](docs/WINDOWS_NIX_SETUP.md)
* (참고용 레거시 Docker 가이드): [docs/WINDOWS_SERVER_SETUP.md](docs/WINDOWS_SERVER_SETUP.md)

## 로컬 실행 방법 (Nix — MacBook / WSL 2 공통)

```bash
cp .env.example .env
nix run .
```

* 웹 대시보드 + REST API + SSE (단일 포트): `http://localhost:3000`
* 가상 로봇 (`mock-robot`, 로컬 테스트 시 자동 기동): `http://127.0.0.1:31950`
* 기본 담당자 PIN (`.env`의 `ADMIN_PIN`): `1234`
* 개발 쉘 진입: `nix develop`

> 실제 Opentrons Flex 연결 시 `.env`의 `ROBOT_URL`을 `http://[로봇_IP]:31950`으로 변경합니다.

## 폴더 구조

```text
flake.nix                     # Nix Flake (backend, frontend, mock-robot, opentrons-stack, devShell, nixosModules)
.github/workflows/ci_cd.yml   # opentrons_simulate, Rust/React 검증, Deploy Lock, Nix 원자적 배포·롤백
docs/
  ARCHITECTURE.md             # 시스템 설계서
  WINDOWS_NIX_SETUP.md        # 3단계 윈도우 노트북 WSL 2 + Nix 1회 세팅·백업 가이드
scripts/nix/                  # WSL 2 호스트 세팅(.ps1), Nix+systemd 설치(.sh), 일일 pg_dump 백업/복구
protocols/
  maglisto_k3601_flex_v27.py  # 바이오니아 MagListo K-3601 Flex 최적화 프로토콜 (opentrons_simulate 검증 완료)
labware/                      # 커스텀 랩웨어(.json) 슬롯 (커스텀 24-well 1.7 mL 튜브 랙 등)
mock-robot/                   # 개발/검증용 가상 Opentrons Flex (HTTP API :31950)
backend/
  migrations/                 # SQLx DB 스키마 마이그레이션 (6개 테이블)
  src/                        # Rust 제어 서버 (Axum + Tokio + SQLx + Reqwest + Static SPA 서빙)
frontend/
  src/                        # React (Vite) 3개 탭 웹 대시보드
```