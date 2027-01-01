# Opentrons Flex ROS 2 3D 기구학 & 충돌 시뮬레이터 (단계 1)

Windows 10/11 (Docker Desktop + WSL2) 노트북에서도 가볍게 돌아가도록 설계된 **Headless ROS 2 Jazzy + Foxglove Studio** 기반 Opentrons Flex 시뮬레이터입니다.

- **컨테이너 내부**: ROS 2 (`robot_state_publisher`, `flex_trajectory_player`, `foxglove_bridge`) + `opentrons` 분석기만 실행 (~300 MB RAM)
- **로컬 PC (Windows)**: 브라우저 또는 Foxglove Desktop 앱이 노트북 GPU로 3D 화면을 60fps 렌더링 (`ws://localhost:8765`)

---

## 1. 빠른 시작 (Windows PowerShell)

레포지토리 루트(`Opentrons/`)에서 실행합니다.

```powershell
# 1) ROS 2 시뮬레이터 빌드 및 실행 (최초 1회 빌드 약 2~3분 소요)
docker compose -f ros2-sim/docker-compose.sim.yml up --build
```

컨테이너 로그에 아래와 같이 뜨면 준비 완료입니다:
```text
Ready! ... frames, 0 3D collisions detected. Connect Foxglove Studio to ws://localhost:8765
```

---

## 2. Foxglove Studio로 3D 로봇 보기

1. 웹 브라우저에서 [https://app.foxglove.dev](https://app.foxglove.dev) 접속 (또는 Windows용 Foxglove Desktop 설치)
2. **Open connection → Foxglove WebSocket** 선택
3. URL에 `ws://localhost:8765` 입력 후 **Open**
4. 패널에 **3D** 패널을 추가하고 아래 설정을 켭니다:
   - **Frame**: `deck_base`
   - **URDF / Robot Model**: `/robot_description` 활성화 (Opentrons Flex 갠트리·피펫·그리퍼 표시)
   - **Topics 활성화**:
     - `/flex_sim/deck_markers` (데크 슬롯 `A1~D4`, 모듈 `D1`/`C1`, 반투명 랩웨어, 장착된 팁)
     - `/flex_sim/liquid_markers` (**실시간 웰별 3D 액체 수위 + 거품 층** — 흡입/분주·8채널 다중웰·그리퍼 플레이트 이동 연동, 버블 위험 시 수면 위 하얀 거품 층 표시, 넘침 시 마젠타 경고)
     - `/flex_sim/trajectory_markers` (피펫/그리퍼 3D 이동 궤적)
     - `/flex_sim/collision_markers` (충돌 발생 시 빨간색 3D 박스 강조)
5. **Raw Messages** 패널을 하나 더 열어 `/flex_sim/status` 토픽을 구독하면 현재 진행 중인 단계(STAGE), 액체가 담긴 웰 수(`active_liquid_wells`), 거품 발생 웰 수(`foamy_wells`), 총 액체량(`total_liquid_ml`), 충돌 및 버블 리스크 카운트를 실시간으로 볼 수 있습니다.

---

## 3. 헤드리스 3D 충돌 & 버블 리스크 검사만 빠르게 돌리기 (CLI)

화면 없이 프로토콜의 3D 충돌 및 버블 리스크만 몇 초 만에 JSON 리포트로 뽑을 수 있습니다.

```powershell
# MagListo v27 프로토콜 (샘플 4개) 3D 충돌 + 버블 리스크 검사
docker compose -f ros2-sim/docker-compose.sim.yml run --rm flex-ros2-sim `
  flex-sim-check /workspace/protocols/maglisto_k3601_flex_v27.py --sample-count 4

# 열린 1.7 mL 튜브 뚜껑 여유 높이(+15 mm)와 근접 경고(+2 mm)까지 켜서 보수적 검사
docker compose -f ros2-sim/docker-compose.sim.yml run --rm flex-ros2-sim `
  flex-sim-check /workspace/protocols/maglisto_k3601_flex_v27.py --sample-count 16 --tube-lid-margin-mm 15 --near-miss-mm 2
```

### 검출하는 3D 충돌 및 버블/액체 경고 유형
| 코드 | 구분 | 의미 |
|---|---|---|
| `MANIFOLD_OVERHANG_COLLISION` | 3D 충돌 | 8채널 피펫 `PARTIAL_COLUMN` 사용 시 미사용 노즐/매니폴드가 인접 슬롯(`B1`, `B3` 등) 랩웨어와 충돌 |
| `TRANSIT_CLEARANCE_COLLISION` | 3D 충돌 | 팁 장착 상태 또는 그리퍼 플레이트 이송 중 `A3` 50 mL 코니컬 튜브랙 등 높은 랩웨어와 간섭 |
| `LATCH_COLLISION` | 3D 충돌 | `D1` Heater-Shaker 래치가 닫힌 상태에서 그리퍼로 플레이트를 집거나 내려놓으려 시도 |
| `Z_DECK_LIMIT` | 3D 충돌 | 팁이나 노즐이 데크 바닥(`z < 0 mm`) 아래로 충돌 |
| `WELL_OVERFLOW` | 액체 경고 | 특정 웰의 누적 액체량이 최대 용량(`totalLiquidVolume`)을 초과함 |
| `AIR_ASPIRATION` | 버블 리스크 | 흡입 시 팁 끝이 현재 액체 수면보다 높거나 흡입 도중 수면 위로 노출되어 공기 흡입 |
| `UNDERWATER_BLOWOUT` / `UNDERWATER_PUSHOUT` | 버블 리스크 | 팁이 액체 속에 잠긴 상태에서 `blowout` 또는 `pushOut > 0` 실행 |
| `HIGH_FLOW_CAVITATION` / `HIGH_FLOW_JETTING` | 버블 리스크 | 시약/랩웨어별 안전 유속(예: 80% EtOH 160 µL/s) 초과 고속 흡입/분주 |
| `HIGH_DROP_SPLASH` | 버블 리스크 | 기존 액체 수면 위 12 mm 이상 높이에서 고속(`>=250 µL/s`) 낙하 분주로 튐·거품 발생 |

---

## 4. 다른 프로토콜 / 샘플 수로 실행하기

`ros2-sim/docker-compose.sim.yml`의 환경변수를 바꾸거나 실행 시 덮어씁니다:
- `SIM_PROTOCOL_PATH`: `/workspace/protocols/dabead_miniprep_flex_v1.py` 등
- `SIM_SAMPLE_COUNT`: `1` ~ `32`
- `SIM_PLAYBACK_HZ`: 재생 속도 (기본 `15.0`, 빠르게 보려면 `30.0`, 천천히 보려면 `5.0`)
- `SIM_TUBE_LID_MARGIN_MM`: 열린 1.7 mL 튜브 뚜껑 높이 가정값 (mm)
