# 3단계 (Nix 버전): 윈도우 노트북 WSL 2 + Nix 중앙 서버 1회 세팅 가이드

Docker Desktop 없이 **WSL 2 (Ubuntu 24.04) + Nix Flake (`flake.nix`) + `systemd`**로 24시간 중앙 제어 서버를 운영하는 가이드입니다.

### Docker 대비 Nix + WSL 2의 장점
* **Docker Desktop GUI / 로그인 의존 제거**: Windows 부팅 시 WSL 2 + `systemd`가 백그라운드에서 바로 올라옵니다.
* **단일 프로세스 서빙**: Rust `opentrons-backend`가 `/api/*`(SSE 포함)와 Nix로 빌드된 React 정적 파일(`STATIC_DIR`)을 한 포트(`:3000`)에서 직접 서빙해 별도 Nginx가 필요 없습니다.
* **원자적 배포 & 초고속 롤백**: `nix build`가 먼저 성공한 뒤 `/srv/opentrons/current-*` 심볼릭 링크만 원자적으로 교체하고 `systemctl restart opentrons-backend`만 수행합니다(PostgreSQL `PGDATA` 100% 보존).
* **`networkingMode=mirrored`**: Windows 11에서 WSL 2가 노트북의 유선 LAN(Flex 직결)과 Tailscale 인터페이스를 그대로 공유해 Docker 브리지 라우팅 충돌이 사라집니다.

---

## 1단계: Windows 호스트 1회 세팅 (관리자 PowerShell)

1. 윈도우 시작 메뉴에서 **PowerShell** 우클릭 → **관리자 권한으로 실행**합니다.
2. 저장소에서 스크립트를 내려받거나 클론한 뒤 실행합니다(Tailscale 포함 시 `-InstallTailscale` 추가):

```powershell
# 저장소가 아직 없다면 Git 또는 브라우저에서 setup-wsl-windows.ps1 다운로드 후 실행
powershell -ExecutionPolicy Bypass -File .\scripts\nix\setup-wsl-windows.ps1 -InstallTailscale
```

자동 처리되는 항목:
* `%USERPROFILE%\.wslconfig` 생성 (`memory=4GB`, `networkingMode=mirrored`)
* WSL 2 + `Ubuntu-24.04` 설치
* Windows Update 활동 시간(`08:00~22:00`) 설정 및 방화벽 `TCP 3000` 허용
* 수동 우회 폴더 `Desktop\Opentrons_Manual_Protocols` 생성
* 로그인/부팅 시 WSL 2 상시 유지 작업 스케줄러(`OpentronsWsl2AutoStart`) 등록

> WSL 2가 처음 설치된 경우 **재부팅 1회** 후 `Ubuntu-24.04`를 열어 초기 리눅스 계정을 생성합니다.

---

## 2단계: WSL 2 내부에서 Nix + PostgreSQL 16 + `systemd` 설치

`Ubuntu-24.04` 터미널을 열고 아래 명령을 실행합니다.

```bash
git clone https://github.com/LDM-lab-KUmed/Opentrons.git /tmp/opentrons-init
chmod +x /tmp/opentrons-init/scripts/nix/*.sh
/tmp/opentrons-init/scripts/nix/install-in-wsl.sh
```

1. **최초 실행 시**: `/etc/wsl.conf`에 `systemd=true`를 기록하고 종료합니다.
2. Windows PowerShell에서 **`wsl --shutdown`** 실행 → `Ubuntu-24.04` 다시 열기 → 같은 명령을 한 번 더 실행:
   ```bash
   /tmp/opentrons-init/scripts/nix/install-in-wsl.sh
   ```
3. 자동으로 완료되는 항목:
   * `Asia/Seoul` 타임존 설정 및 PostgreSQL 16 설치·`opentrons` DB 생성
   * Determinate Nix Installer 설치 (Flakes 기본 활성화)
   * `nix build .#backend .#frontend .#mock-robot` 빌드 및 `/srv/opentrons/current-*` 링크 생성
   * `opentrons-backend.service`, `opentrons-mock-robot.service`, 일일 새벽 04:00 백업 타이머(`opentrons-backup.timer`) 등록 및 기동

4. 브라우저(Windows Chrome/Edge)에서 **`http://localhost:3000`** 접속 → 상단 `DB: connected`, `Robot: Mock-Flex-01` 녹색 확인!

---

## 3단계: `.env` 비밀번호·PIN 변경 & 클라우드 백업 경로 설정

```bash
nano /srv/opentrons/.env
```
* `POSTGRES_PASSWORD`, `ADMIN_PIN` 변경 (DB 비밀번호 변경 시 `sudo -u postgres psql -c "ALTER USER opentrons WITH PASSWORD '새비번';"` 함께 실행)
* Windows OneDrive/Google Drive 폴더로 일일 백업을 자동 동기화하려면 `.env`에 아래 1줄 추가:
  ```bash
  BACKUP_DIR=/mnt/c/Users/<윈도우사용자명>/OneDrive/OpentronsBackups
  ```
* 적용: `sudo systemctl restart opentrons-backend`

### 백업·복구 리허설 (1회 필수)
```bash
/srv/opentrons/repo/scripts/nix/backup-db.sh
/srv/opentrons/repo/scripts/nix/restore-db.sh /srv/opentrons/backups/opentrons_db_YYYYMMDD_HHMMSS.sql.gz
```

---

## 4단계: GitHub Actions Self-hosted Runner 등록 (WSL 2 Linux 서비스)

> Runner를 Windows가 아닌 **WSL 2 Ubuntu 내부**에 `systemd` 서비스로 등록합니다 (`ci_cd.yml`의 `runs-on: [self-hosted, linux]`와 일치).

1. GitHub 저장소 → `Settings → Actions → Runners → New self-hosted runner` → **Linux / x64** 선택
2. `Ubuntu-24.04` 터미널에서 `mkdir -p ~/actions-runner && cd ~/actions-runner` 후 GitHub 화면의 다운로드·`./config.sh` 명령 실행
3. `systemd` 서비스로 등록 및 시작:
   ```bash
   sudo ./svc.sh install
   sudo ./svc.sh start
   ```
4. GitHub 저장소 `Settings → Secrets and variables → Actions`에 **`ADMIN_PIN`** 등록 (`.env`와 동일 값)
5. (선택) Windows 바탕화면 수동 우회 폴더 자동 동기화를 원하면 Runner 환경변수에 `WINDOWS_FALLBACK_DIR=/mnt/c/Users/<윈도우사용자명>/Desktop/Opentrons_Manual_Protocols` 추가

---

## 5단계: 맥북에서 로컬 개발 & 실장비(Flex) 전환

* **맥북 개발 환경 (Docker 없이 Nix로 동일 환경 실행)**:
  ```bash
  # 맥북에 Determinate Nix 설치 후 저장소에서:
  nix run .          # PostgreSQL 16 + mock-robot + Rust 백엔드 + React UI(:3000) 한 번에 실행!
  # 또는 개발 쉘 진입:
  nix develop
  ```
* **실장비 Opentrons Flex 연결 시 (4단계)**:
  1. Windows 유선 LAN(또는 USB-to-Ethernet)을 게이트웨이 비운 고정 사설 IP(`192.168.50.2/24`)로 설정, Flex를 `192.168.50.10`에 직결
  2. WSL 2에서 직접 통신 확인:
     ```bash
     curl -H "Opentrons-Version: *" http://192.168.50.10:31950/health
     ```
  3. `/srv/opentrons/.env`에서 `ROBOT_URL=http://192.168.50.10:31950`으로 변경 후:
     ```bash
     sudo systemctl disable --now opentrons-mock-robot
     sudo systemctl restart opentrons-backend
     ```
