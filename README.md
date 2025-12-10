# Django IntelliGo (MVP)

VS Code에서 Django `manage.py`를 더 똑똑하게 쓰도록 돕는 확장입니다. 커스텀 PseudoTerminal(PTY)에서 `manage.py` 명령과 옵션을 자동완성하고, 실제 프로젝트로부터 동적으로 명령/옵션을 수집하여 생산성을 끌어올립니다.

## 1) 프로젝트 소개

Django IntelliGo는 “manage.py 스마트 터미널”을 핵심으로 하는 VS Code 확장입니다. 터미널에서 `python manage.py …` 혹은 `./manage.py …`처럼 타이핑하면 Tab으로 명령/옵션 제안을 받아 빠르게 완성할 수 있습니다. 동적 감지 실패 시에도 기본(정적) 목록으로 안전하게 폴백합니다.

## 2) 주요 기능

- manage.py 터미널 자동완성: `manage.py` 이후의 명령과 각 명령의 옵션을 Tab으로 제안·순환·선택.
- 동적 명령어/옵션 감지: 
  - 명령: `manage.py help --commands` 실행 결과를 파싱
  - 옵션: `manage.py <command> --help` 출력에서 플래그 추출
  - 실시간 입력에 맞춰 추천 목록 필터링 및 이미 사용한 옵션은 제안에서 제외
- 캐싱 및 fallback:
  - 프로젝트별 결과를 메모리 캐시에 보관(기본 5분)
  - 동적 감지 실패 시 내장된 정적 명령/옵션 리스트로 폴백
- 사용성 디테일:
  - Tab: 제안 열기/선택 순환, Enter: 제안 확정, Esc 또는 Ctrl+C: 제안 취소
  - ↑/↓: 제안 표시 중에는 선택 이동, 평소에는 입력 히스토리 탐색
  - 기본 `sh -lc` 셸 실행, `clear` 입력 시 터미널 화면 지우기

## 3) 설치 및 사용법

사전 요구사항
- VS Code 1.84+ 권장
- Node.js 18+ (확장 빌드용)
- Python 3.10+ 및 로컬 Django 프로젝트(프로젝트 루트에 `manage.py` 존재)

설치
1. 의존성 설치: `npm install`
2. 빌드: `npm run compile` (감시 모드: `npm run watch`)
3. VS Code에서 F5 실행 → Extension Development Host가 뜹니다.

사용법
1. Extension Development Host 창에서 Django 프로젝트 폴더를 엽니다.
2. 다음 중 하나로 PTY 터미널을 실행합니다.
   - 커맨드 팔레트: `Django IntelliGo: Open PTY Terminal`
   - 터미널 드롭다운 프로파일: `Django IntelliGo PTY`
3. 터미널에서 `python manage.py` 또는 `./manage.py`를 입력한 뒤 Tab으로 자동완성을 사용합니다.
   - 명령 제안 → Tab으로 순환, Enter로 확정
   - 명령 입력 후 옵션 위치에서 Tab → 해당 명령의 옵션 제안
   - `--`를 타이핑하면 긴 옵션만 필터링됩니다. 이미 사용한 긴 옵션은 다시 제안하지 않습니다.

환경/동작 참고
- 동적 감지 시 내부 파이썬 헬퍼가 `manage.py`를 실제로 호출해(`help --commands`, `<cmd> --help`) 결과를 파싱합니다.
- 파이썬 실행 경로는 환경변수 `PYTHON`을 우선 사용하고, 없으면 `python` 명령을 사용합니다.
- 명령 실행은 `/bin/sh -lc`를 사용합니다(리눅스/맥 우선). Windows에선 향후 PowerShell 지원을 추가할 예정입니다.

## 4) 기술 스택

- VS Code 확장(Typescript): PseudoTerminal API 기반 커스텀 터미널 구현
- 파서: 간단한 토크나이저로 `manage.py`/명령/옵션 커서 위치 인식
- 동적 브리지: Node ⇄ Python(JSON-RPC over stdio)
- 캐시: 프로젝트별 메모리 캐시로 명령/옵션 결과 TTL 관리
- 정적 폴백: 대표적인 Django 명령/옵션의 기본 리스트 내장

## 5) 향후 계획

- Windows(PowerShell/CMD) 호환성 개선
- 옵션 값/인자(예: `--name`, `--database` 등)까지 컨텍스트 기반 추천
- Django 가상환경/런타임 자동 감지 및 `PYTHON` 경로 자동 설정
- 명령 실행/출력 UX 향상(색상/하이라이트, 진행 상태 등)
- 결과 캐시의 영속화(프로젝트 로컬 캐시 파일)와 무효화 전략 고도화
- Command Palette 연동: “Django: Run <manage.py …>” 등 워크플로 단축키

## 6) 기여 가이드

개발 환경
- Node.js 18+, Python 3.10+
- 의존성 설치: `npm install`
- 빌드: `npm run compile` 또는 개발 중 `npm run watch`
- 디버그: VS Code에서 F5로 Extension Development Host 실행

코드 스타일/구조
- Typescript(확장), Python(헬퍼)을 각각 기존 구조/스타일에 맞춰 수정해주세요.
- 기능 추가 시, 정적 폴백과 캐시 무효화 정책을 함께 고려해주세요.

이슈/PR
- 버그/제안은 GitHub 이슈로 남겨주세요(재현 단계, 로그/스크린샷 환영).
- 작은 단위의 집중된 PR을 선호합니다(테스트/동작 설명 포함).

알려진 제한
- 현재 셸 실행은 `/bin/sh` 기준입니다. Windows는 제한적으로 동작할 수 있습니다.
- 일부 프로젝트에서는 `manage.py` 헬프 출력 포맷 차이로 동적 파싱 품질이 달라질 수 있습니다(폴백이 동작합니다).

---

스크립트 요약
- `npm run compile`: esbuild로 확장 번들 생성
- `npm run watch`: 변경 감지하여 재번들

엔진 타깃
- VS Code `^1.84.0` (필요 시 `package.json`에서 조정)

## 7) Ctrl+Click 네비게이션 테스트

아래 예제 프로젝트(`test_project/`)로 뷰/템플릿/URL 간 Ctrl+Click 이동을 빠르게 검증할 수 있습니다.

사전 준비
- 위의 설치 단계를 마치고, VS Code Extension Development Host에서 이 리포지토리를 열어 둡니다.
- 워크스페이스에 `test_project/manage.py`가 보이는 상태여야 자동 인덱싱이 동작합니다.

테스트 시나리오
1) `urls.py`에서 뷰로 이동
- 파일: `test_project/blog/urls.py`
- 액션: `views.index` 또는 `views.PostDetailView.as_view()`의 뷰 이름에 Ctrl+마우스 오버 → 밑줄 표시 → 클릭
- 기대: `test_project/blog/views.py`의 해당 뷰 정의 위치로 이동

2) `views.py`에서 템플릿으로 이동
- 파일: `test_project/blog/views.py`
- 액션: 다음 문자열에 Ctrl+마우스 오버 → 클릭
  - `render(request, "blog/index.html", ...)`의 템플릿 문자열
  - `template_name = "blog/detail.html"`의 템플릿 문자열
- 기대: 각각 `test_project/blog/templates/blog/index.html`, `test_project/blog/templates/blog/detail.html`로 이동

3) 템플릿에서 URL 패턴으로 이동
- 파일: `test_project/blog/templates/blog/index.html`, `detail.html`
- 액션: `{% url 'blog:detail' post.id %}`, `{% url 'blog:index' %}`의 따옴표 안 URL 이름에 Ctrl+마우스 오버 → 클릭
- 기대: `test_project/blog/urls.py`의 해당 URL 패턴 라인으로 이동

예상 동작
- Ctrl 키를 누르고 식별자/문자열에 마우스를 올리면 밑줄이 나타납니다.
- 밑줄 상태에서 클릭하면 대상 파일의 정의(혹은 관련 라인)로 점프합니다.

디버깅 팁
- Python 경로: 내부 헬퍼는 `PYTHON` 환경변수 또는 `python` 실행 파일로 구동됩니다. 필요 시 VS Code 런치 환경에 `PYTHON`을 지정하세요.
- 인덱싱 재시도: 창이 오래 켜져 있었다면 “Developer: Reload Window” 실행 후 다시 시도하세요. 워크스페이스에 `manage.py`가 있으면 자동 인덱싱이 시작됩니다.
- 템플릿 언어 모드: 일부 확장(예: Django Template)이 `.html`을 `django-html`로 변경할 수 있습니다. 본 네비게이션은 `html` 언어 모드에서도 동작하므로 테스트 중 문제가 있으면 상태 표시줄에서 언어 모드를 `HTML`로 전환해 확인하세요.
- 호버 위치: 문자열(따옴표 내부) 또는 뷰 이름 위에 커서를 두고 시도하세요. 따옴표 바깥이나 공백에서는 인식되지 않을 수 있습니다.
- 출력 로그 확인: 문제가 지속되면 “View: Output → Log (Extension Host)”에서 에러 메시지를 확인해주세요.
