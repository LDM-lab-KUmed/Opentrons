# 3단계: 윈도우 노트북 중앙 제어 서버 1회 세팅 가이드

> 본 가이드는 오픈트론 전용 윈도우 노트북(Windows 10/11)을 **24시간 가동 중앙 서버 + GitHub Actions Self-hosted Runner**로 세팅하기 위한 1회 절차입니다.
> 0단계(절전 모드 및 덮개 닫기 동작 해제)가 완료된 상태에서 시작합니다.

---

## 1. 사전 준비 및 자동 세팅 스크립트 실행 (관리자 PowerShell)

1. 윈도우 시작 메뉴에서 **PowerShell**을 우클릭 → **관리자 권한으로 실행**합니다.
2. 먼저 저장소를 임시로 클론하거나, 이미 `git`이 없다면 `winget`으로 Git만 먼저 설치 후 클론합니다.

```powershell
# Git이 아직 없는 경우
winget install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
# 새 관리자 PowerShell 창을 연 뒤 실행:
git clone https://github.com/LDM-lab-KUmed/Opentrons.git C:\opentrons-automation
cd C:\opentrons-automation
```

3. 자동 세팅 스크립트를 실행합니다. (Tailscale도 함께 설치하려면 `-InstallTailscale` 옵션을 붙입니다.)

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\windows\setup-server.ps1 -InstallTailscale
```

이 스크립트가 자동으로 처리하는 항목:
* WSL 2 활성화 및 `%USERPROFILE%\.wslconfig` 생성 (메모리 `4GB` 상한으로 Windows 멈춤 방지)
* `Git`, `Docker Desktop`, (선택) `Tailscale` 설치
* Windows Update 활동 시간(`08:00~22:00`) 설정 및 강제 연속 재부팅 완화
* Windows 방화벽 `TCP 3000` (Private 프로필) 인바운드 허용
* 수동 우회용 폴더 `Desktop\Opentrons_Manual_Protocols` 생성
* `C:\opentrons-automation\.env` 초안 생성

4. WSL 2 또는 Docker Desktop이 새로 설치되었다면 **노트북을 1회 재부팅**합니다.

---

## 2. Docker Desktop 자동 시작 & 재부팅 대비 자동 로그인 설정

Docker Desktop은 Windows 사용자 로그인 세션에서 동작하므로, Windows Update 등으로 재부팅되더라도 자동으로 복구되도록 아래 2가지를 설정합니다.

### 2.1 Docker Desktop 설정
1. Docker Desktop 실행 → 우측 상단 톱니바퀴(**Settings**) → **General**
2. **Start Docker Desktop when you sign in to your computer** 체크 → **Apply & restart**

### 2.2 재부팅 후 자동 로그인 (선택이지만 24시간 서버 강력 권장)
1. `Win + R` → `netplwiz` 실행
2. **"사용자 이름과 암호를 입력해야 이 컴퓨터를 사용할 수 있음"** 체크 해제 → 적용 → 현재 Windows 계정 암호 입력
   * 해당 체크박스가 보이지 않으면 Windows 설정 → 계정 → 로그인 옵션 → **"보안을 강화하기 위해 이 장치의 Microsoft 계정에 대해 Windows Hello 로그인만 허용"**을 끈 뒤 `netplwiz`를 다시 엽니다.
   * 또는 Microsoft 공식 Sysinternals **Autologon** 유틸리티를 사용해도 됩니다.

---

## 3. `.env` 설정 및 중앙 서버 1차 기동

1. `C:\opentrons-automation\.env` 파일을 메모장 또는 VS Code로 열어 필수 값을 수정합니다.
   * `POSTGRES_PASSWORD`: 안전한 비밀번호로 변경
   * `ADMIN_PIN`: 탭 2·3 담당자 PIN (기본 `1234`에서 변경 권장)
   * `ROBOT_URL`: 3단계 검증 중에는 `http://mock-robot:31950` 유지 (4단계 실장비 연결 시 실제 Flex IP로 전환)
   * `WEBHOOK_URL`: (추후 선정 시) Slack/Discord 웹훅 URL 입력

2. 컨테이너 1차 기동:

```powershell
cd C:\opentrons-automation
docker compose up -d --build
docker compose ps
```

3. 브라우저에서 `http://localhost:3000` 접속 → 상단 상태 배지가 `DB: connected`, `Robot: Mock-Flex-01`로 녹색 표시되는지 확인합니다.

---

## 4. GitHub Actions Self-hosted Runner (Windows 서비스 등록)

외부 포트포워딩 없이 `git push`만으로 자동 배포·롤백이 동작하도록 Runner를 Windows 서비스로 등록합니다.

1. GitHub 저장소 페이지 접속:
   `https://github.com/LDM-lab-KUmed/Opentrons/settings/actions/runners/new`
   * OS: **Windows**, Architecture: **x64** 선택
2. **관리자 PowerShell**에서 `C:\actions-runner` 폴더를 만들고 GitHub 화면에 나온 다운로드/압축해제 명령을 실행합니다.
3. `./config.cmd` 실행 시 아래처럼 응답합니다:
   * Runner group: 기본값 (`Enter`)
   * Runner name: `lab-flex-windows` (원하는 이름)
   * Labels: 기본값 (`self-hosted,Windows,X64` 유지 — `ci_cd.yml`이 `[self-hosted, windows]`를 사용)
   * Work folder: `_work` (`Enter`)
   * **Run runner as service?**: **`Y`** (필수!)
   * 서비스 계정: **현재 Windows 로그인 계정** 입력 (Docker Desktop과 동일한 사용자여야 `docker compose` 접근 가능)
4. GitHub 저장소 Settings → Actions → Runners에서 상태가 **`Idle` (녹색)**인지 확인합니다.
5. GitHub 저장소 Settings → Secrets and variables → Actions에 **`ADMIN_PIN`** Secret을 `.env`의 `ADMIN_PIN`과 동일하게 등록합니다 (CI/CD 유지보수 잠금 API 호출용).

---

## 5. 일일 `pg_dump` 자동 백업 등록 & 복구 리허설 (1회 필수)

### 5.1 일일 백업 스케줄러 등록 (매일 새벽 04:00)
OneDrive나 Google Drive 등 클라우드 동기화 폴더를 `-BackupDir`로 지정하면 노트북 고장 시에도 DB를 안전하게 복구할 수 있습니다.

```powershell
cd C:\opentrons-automation
# 예시: OneDrive 동기화 폴더로 백업 (기본 14일 로테이션)
powershell -ExecutionPolicy Bypass -File .\scripts\windows\register-backup-task.ps1 `
  -BackupDir "$env:USERPROFILE\OneDrive\OpentronsBackups" `
  -RetentionDays 14
```

### 5.2 백업 실행 및 복구 리허설 (1회 검증)
```powershell
# 1) 즉시 백업 테스트
powershell -ExecutionPolicy Bypass -File .\scripts\windows\backup-db.ps1 `
  -BackupDir "$env:USERPROFILE\OneDrive\OpentronsBackups"

# 2) 생성된 .sql.zip 파일로 복구 리허설 (프롬프트에 RESTORE 입력)
powershell -ExecutionPolicy Bypass -File .\scripts\windows\restore-db.ps1 `
  -BackupFile "$env:USERPROFILE\OneDrive\OpentronsBackups\opentrons_db_YYYYMMDD_HHMMSS.sql.zip"
```

---

## 6. 랩원 접속망 (Tailscale 권장) 및 4단계 실장비 직결 준비

* **랩원 대시보드 접속**:
  * Tailscale 로그인 후 노트북의 Tailscale IP(예: `100.x.y.z`) 확인 → 랩원들은 `http://100.x.y.z:3000`으로 접속
  * 또는 실험실 전용 공유기 고정 IP 사용 시 `http://[노트북_고정IP]:3000`
* **4단계(Opentrons Flex 유선 직결) 시 주의사항**:
  * 노트북 유선 LAN(또는 USB-to-Ethernet) 어댑터는 **기본 게이트웨이를 비운 고정 사설 IP(예: `192.168.50.2 / 255.255.255.0`)**로 설정하고, Flex를 동일 대역(예: `192.168.50.10`)에 연결해야 Wi-Fi/Tailscale 인터넷 라우팅과 충돌하지 않습니다.
  * 연결 후 아래 명령으로 **Docker 컨테이너 내부에서 Flex `:31950` 통신**이 되는지 확인한 뒤 `.env`의 `ROBOT_URL`을 전환하세요:
    ```powershell
    docker compose exec backend curl -H "Opentrons-Version: *" http://192.168.50.10:31950/health
    ```
