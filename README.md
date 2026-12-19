# Opentrons Automation Server

랩 내 **Opentrons Flex (Gripper 포함)** 미니프렙 자동화 중앙 서버 및 CI/CD 배포 시스템 저장소입니다.

* 전체 설계 및 로드맵: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 폴더 구조

```text
.github/workflows/   # CI/CD 검증, Deploy Lock, 자동 배포, 롤백 워크플로우
docs/                # 시스템 설계 및 운영 문서
protocols/           # 추후 Opentrons 프로토콜(.py) 슬롯
labware/             # 추후 커스텀 랩웨어(.json) 슬롯
mock-robot/          # 개발/검증용 가상 Opentrons Flex (HTTP API :31950)
backend/
  migrations/        # SQLx DB 스키마 마이그레이션
  src/               # Rust 제어 서버 (Axum + Tokio + SQLx + Reqwest)
frontend/
  src/               # React (Vite) 3개 탭 웹 대시보드
```

## 현재 상태

* **1단계 완료**: 확정 설계 문서(`docs/ARCHITECTURE.md`) 및 기본 폴더 구조 생성
* **다음 단계**: 2단계 MVP 구현 (`mock-robot`, DB 마이그레이션, Rust 백엔드, React 대시보드, `docker-compose.yml`, `ci_cd.yml`)