# 오늘뭐먹지? 서비스 설계

팀원이 회의 전 시간과 메뉴를 함께 정하고, 확정 내용과 회의록을 회의 상세 한 화면에서 확인한다. 핵심 시나리오는 팀 생성·가입 → 회의 생성 → 후보 제출 → 메뉴 확정 → 확정 시간과 회의록 조회다.

## 기술 선택과 과제 요구사항

| 영역 | 선택과 근거 |
| --- | --- |
| 서버 | Node.js 24, ESM, Express 5. 과제 2와 같은 실행 환경과 앱 생성 구조를 사용한다. 화면과 API가 한 포트에서 동작하므로 JCloud에서도 같은 주소의 상대 경로로 API를 호출할 수 있다. |
| 화면 | HTML, CSS, JavaScript 및 `fetch`. 9주차 실습처럼 페이지에서 필요한 데이터를 불러온다. 이 범위에서는 프런트엔드 빌드 서버가 따로 필요 없다. |
| DB | `node:sqlite` 파일 DB와 순차 SQL 마이그레이션. 단일 앱 인스턴스로 운영하며, 별도 DB 서비스를 설치하지 않고 외래 키와 트랜잭션을 사용할 수 있다. |
| 테스트 | 내장 `node:test`, 실제 HTTP 요청, 임시 SQLite DB. API 응답과 저장 결과를 함께 검증한다. |
| 배포 | JCloud Linux VM에서 Node.js와 SQLite 파일을 사용한다. 최종 배포에서는 Nginx가 HTTPS 요청을 받아 같은 VM의 Express로 전달한다. |

기말 안내문은 화면·API·DB 연결, 회원가입·로그인과 해시 저장, 서버 권한 검사, 업무 상태 변화, 오류 시 데이터 일관성, 자동화 테스트와 JCloud 외부 접속을 요구한다. 이 서비스의 데이터 CRUD는 회의 메뉴 후보로 보여주고, 마감된 후보와 확정 결과는 투표와 회의 기록을 보존하기 위해 변경·삭제를 막는다. 회원·팀 경계는 2번 채팅, 메뉴 상태·중복·롤백은 3번 채팅, 최종 외부 시연과 제출물은 5~6번 채팅에서 검증한다.

기존 과제 2의 Express 앱 생성·정적 파일 제공과 SQLite 외래 키 적용, 9주차 실습의 페이지와 API 연결 방식을 참고했다. 과제 1의 Express·Vue 분리 구성과 초기 Spring Boot 실습도 검토했다. 이번 프로젝트의 스키마·화면·업무 규칙은 새로 작성한다. 보고서에는 실습 참고 범위, AI를 활용한 설계·코드와 실제 확인 결과를 기록한다.

## 화면 구성

```mermaid
flowchart LR
    Home["홈 · 식사 룰렛 / 팀 초대"] --> Auth["로그인 · 회원가입"]
    Home --> Restaurants["식사 결과 · 주변 식당 검색"]
    Home --> Teams["내 팀"]
    Auth --> Teams
    Teams --> Create["팀 생성 · 초대 코드 가입"]
    Create --> Team["팀 상세 · 회의 목록"]
    Teams --> Team
    Team --> Meeting["회의 상세 · 시간 / 메뉴 / 회의록"]
```

| 화면 | 구성과 동작 | 접근 |
| --- | --- | --- |
| 홈 `/` | 초대 코드나 링크로 팀에 참여한다. **뭐 먹지?**에서 로그인 없이 식사 룰렛을 돌리고, **회의**에서 소속 팀의 회의를 찾는다. 모바일에서 주요 메뉴는 하단에 표시한다. | 공개 · 팀 참여와 회의 조회에는 로그인 필요 |
| 로그인 `/login`, 회원가입 `/register` | 아이디와 비밀번호를 입력하고 회원가입할 때는 닉네임을 추가한다. 두 화면은 카드의 상단 위치와 폭을 공유한다. 성공하면 내 팀 페이지로 이동하고, 실패 시 입력란 가까이에 오류를 표시한다. | 공개 |
| 내 팀 `/teams` | 소속 팀 목록과 내 역할, 팀 생성, 초대 코드 가입을 표시한다. | 로그인 |
| 팀 상세 `/teams/:teamId` | 팀 이름과 회의 목록을 표시한다. 팀장은 초대 코드와 링크를 복사하고 회의를 만들 수 있다. | 해당 팀원 |
| 회의 상세 `/teams/:teamId/meetings/:meetingId` | 회의 제목, 식사 후보와 확정 결과를 표시한다. 시간 투표와 회의록은 4단계에서 같은 화면에 추가한다. | 해당 팀원 |

회의 상세의 식사 영역은 접수, 마감, 투표, 확정 상태를 표시한다. 접수 중에는 제출 폼과 본인 후보의 수정·삭제 버튼을 표시한다. 투표 중에는 후보별 득표와 내 투표를 표시하고, 확정 후에는 메뉴 이름과 결정 방식을 보여준다. 팀장에게만 마감, 투표 시작, 확정 버튼을 표시한다. 식사 메뉴 새로고침으로 다른 사용자가 반영한 변경을 조회한다.

회의의 랜덤 추천은 서버 기본 식사 목록에서 이름을 골라 입력란에 채운다. 제안자가 제출을 누르면 후보가 생성된다. 랜덤 확정은 해당 회의의 제출 후보에서 추첨한다. 개인 식사 룰렛(`/food-picker`)은 로그인 없이 브라우저에서 동작한다. 상황과 음식 종류를 선택하고 후보를 최대 12개까지 담을 수 있다. 커피 룰렛은 후속 단계에서 구현한다.

팀장이 공유한 링크를 열면 홈에 초대 코드가 채워진다. 로그인이나 회원가입을 거쳐도 코드를 유지한다. 사용자가 **참여하기**를 누르면 기존 팀 가입 API가 해당 코드를 확인한다.

식당 검색은 식사 룰렛 결과에서 사용자가 버튼을 눌렀을 때 위치 권한을 요청한다. 동의하면 당시 좌표와 메뉴로 반경 2km 이내를 검색하고 이름·거리·주소·지도 링크를 거리순으로 표시한다. 카카오 로컬 API 연동을 검토하며, 연동 시 API 키는 서버에 두고 위치는 검색 요청에만 사용한다. 권한 거부나 검색 결과가 없는 경우에도 룰렛 결과를 유지하고 상태를 표시한다. 배포에서는 HTTPS에서 위치 기능을 확인한다. [카카오 로컬 API](https://developers.kakao.com/docs/ko/local/dev-guide#search-by-keyword)

## ERD

`USERS`부터 `MEETINGS`까지는 첫 마이그레이션에 포함돼 있다. 3단계에서 식사 결정 테이블을 추가했다. 시간·회의록 테이블은 4단계 설계다.

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : authenticates
    USERS ||--o{ TEAM_MEMBERS : joins
    TEAMS ||--o{ TEAM_MEMBERS : contains
    TEAMS ||--o{ MEETINGS : holds
    TEAM_MEMBERS ||--o{ MEETINGS : creates
    MEETINGS ||--|| MEAL_DECISIONS : has
    MEAL_DECISIONS ||--o{ MEAL_CANDIDATES : collects
    USERS ||--o{ MEAL_CANDIDATES : submits
    MEAL_DECISIONS ||--o{ MEAL_VOTES : receives
    MEAL_CANDIDATES ||--o{ MEAL_VOTES : receives
    USERS ||--o{ MEAL_VOTES : casts
    MEAL_DECISIONS ||--o| MEAL_RESULTS : finalizes
    MEAL_CANDIDATES ||--o| MEAL_RESULTS : wins
    USERS ||--o{ MEAL_RESULTS : finalizes
    MEETINGS ||--o{ TIME_OPTIONS : proposes
    MEETINGS ||--o{ TIME_VOTES : receives
    TIME_OPTIONS ||--o{ TIME_VOTES : receives
    USERS ||--o{ TIME_VOTES : casts
    MEETINGS ||--o| TIME_RESULTS : schedules
    TIME_OPTIONS ||--o| TIME_RESULTS : selected
    USERS ||--o{ TIME_RESULTS : finalizes
    MEETINGS ||--o{ MINUTES : records
    USERS ||--o{ MINUTES : writes

    USERS {
        int id PK
        text username UK
        text display_name
        text password_salt
        text password_hash
    }
    SESSIONS {
        text token_hash PK
        int user_id FK
        text expires_at
    }
    TEAMS {
        int id PK
        text name
        text invite_code UK
    }
    TEAM_MEMBERS {
        int team_id PK, FK
        int user_id PK, FK
        text role
    }
    MEETINGS {
        int id PK
        int team_id FK
        int created_by FK
        text title
        text description
        text created_at
    }
    MEAL_DECISIONS {
        int meeting_id PK, FK
        text state
    }
    MEAL_CANDIDATES {
        int id PK
        int meeting_id FK
        int submitted_by FK
        text name
    }
    MEAL_VOTES {
        int meeting_id PK, FK
        int user_id PK, FK
        int candidate_id FK
    }
    MEAL_RESULTS {
        int meeting_id PK, FK
        int candidate_id FK
        int finalized_by FK
        text method
        text finalized_at
    }
    TIME_OPTIONS {
        int id PK
        int meeting_id FK
        text starts_at
    }
    TIME_VOTES {
        int meeting_id PK, FK
        int user_id PK, FK
        int option_id PK, FK
    }
    TIME_RESULTS {
        int meeting_id PK, FK
        int option_id FK
        int finalized_by FK
        text finalized_at
    }
    MINUTES {
        int id PK
        int meeting_id FK
        int author_id FK
        text discussion
        text decisions
        text action_items
        text created_at
        text updated_at
    }
```

- 사용자의 역할은 팀마다 `team_members`의 `LEADER`·`MEMBER`로 관리한다. 팀 생성과 생성자의 팀장 등록은 하나의 트랜잭션으로 처리한다. 회의의 `(team_id, created_by)`는 같은 팀 소속을 참조한다.
- 회의별 식사 결정은 `meal_decisions.meeting_id`를 기본 키로 사용한다. 마이그레이션이 기존 회의마다 접수 중인 결정 행 하나를 생성한다. 새 회의와 식사 결정 행은 한 트랜잭션에서 저장한다. [식사 결정 마이그레이션](../db/migrations/002-meal-decisions.sql)
- 식사 투표·결과는 `(meeting_id, candidate_id)` 복합 외래 키로 해당 회의의 후보만 참조한다. `meal_votes`의 기본 키는 `(meeting_id, user_id)`다. 후속 시간 투표·결과도 `(meeting_id, option_id)`를 묶어 검사한다.
- 4번 채팅에서 팀원은 가능한 시간을 여러 개 선택할 수 있다. 팀원별로 같은 후보에는 한 번만 투표하며 확정 전에는 자기 선택을 바꿀 수 있다. 팀장은 최다 득표 시간 중 하나를 확정한다. 시간과 저장 시각은 UTC ISO 8601로 보관하고 한국 시간으로 표시한다.
- 팀원은 논의 내용, 결정 사항, 다음 할 일을 회의록에 작성하고 팀의 회의록을 읽을 수 있다. 각 회의록의 수정·삭제는 작성자만 할 수 있다.

## 식사 결정 상태전이도

팀장이 후보 접수를 마감한 뒤 투표와 랜덤 확정 중 하나를 선택한다.

```mermaid
stateDiagram-v2
    [*] --> COLLECTING
    COLLECTING --> CLOSED: 팀장 마감 · 후보 1개 이상
    CLOSED --> VOTING: 팀장 투표 시작
    CLOSED --> FINALIZED: 팀장 랜덤 확정
    VOTING --> FINALIZED: 팀장 투표 확정 · 유효 투표 1표 이상
    FINALIZED --> [*]
```

| 현재 상태 | 요청 | 실행 주체와 조건 |
| --- | --- | --- |
| `COLLECTING` 수집 중 | 추천과 후보 등록·수정·삭제 | 팀원이 기본 목록에서 추천을 받거나 이름을 직접 입력해 등록한다. 작성자가 본인 후보를 수정·삭제한다. 이름의 앞뒤 공백을 제거한 뒤 1~80자인지 확인한다. |
| `COLLECTING` 수집 중 | 수집 마감 | 팀장이 후보가 하나 이상일 때 마감한다. 이후 후보 목록을 고정한다. |
| `CLOSED` 수집 마감 | 투표 열기 또는 랜덤 확정 | 팀장만 실행한다. 랜덤 확정은 제출된 해당 결정 후보에서 균등하게 하나를 뽑는다. |
| `VOTING` 투표 중 | 투표 | 해당 팀원은 해당 결정의 후보에 한 표를 낼 수 있다. 재투표는 409로 거절한다. |
| `VOTING` 투표 중 | 투표 마감 및 확정 | 팀장이 유효 투표가 하나 이상일 때 최다 득표 후보를 확정한다. 동률이면 팀장이 공동 1위 후보 중 하나를 선택한다. |
| `FINALIZED` 확정 | 조회 | 팀원이 저장 결과를 확인한다. 상태 변경 요청과 중복 확정은 409로 거절한다. |

식사 API는 세션 인증, 팀 소속, 팀과 회의의 관계를 공통 라우터에서 확인한다. 팀장 전용 조작은 역할을 확인한다. 후보 수정·삭제에는 작성자 검사도 적용한다. 미인증은 401, 팀 소속·역할·소유권 오류는 403, 존재하지 않는 자원은 404, 입력 오류는 400, 상태 충돌이나 중복 투표·확정은 409로 응답한다.

모든 식사 변경 요청은 SQLite 쓰기 트랜잭션(`BEGIN IMMEDIATE`)에서 상태를 확인한 뒤 저장한다. 투표 확정 요청에 후보가 지정됐으면 그 시점 집계에서 최다 득표인지 재검사한다. 확정은 후보 선택과 상태 갱신, 결과 삽입을 한 트랜잭션에서 처리한다. `meal_results.meeting_id`는 기본 키이며 결정 방식과 UTC 확정 시각을 함께 저장한다. 조회는 읽기 트랜잭션에서 상태, 후보, 투표와 결과를 한 시점으로 읽는다. [식사 결정 코드](../src/meal.js)

## 주요 API

아래 표에서 `{meal}`은 `/api/teams/:teamId/meetings/:meetingId/meal`을 뜻한다.

| 단계 | 메서드와 경로 | 역할 |
| --- | --- | --- |
| 1 | `GET /api/health` | 공개 상태 확인. |
| 2 | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me` | 가입·로그인·로그아웃·현재 사용자 조회. |
| 2 | `GET /api/teams`, `POST /api/teams`, `POST /api/teams/join` | 내 팀 조회, 팀 생성, 초대 코드 가입. |
| 2 | `GET /api/teams/:teamId`, `POST /api/teams/:teamId/meetings`, `GET /api/teams/:teamId/meetings/:meetingId` | 팀 상세에 회의 목록 표시, 팀장 회의 생성, 소속 팀원 상세 조회. |
| 3 | `GET {meal}`, `POST {meal}/recommendation` | 식사 상태·후보·내 투표·결과 조회, 기본 식사 목록 추천. |
| 3 | `POST {meal}/candidates`, `PATCH {meal}/candidates/:candidateId`, `DELETE {meal}/candidates/:candidateId` | 후보 제출과 작성자의 수정·삭제. 제출과 수정에 `name`을 전달한다. |
| 3 | `POST {meal}/close`, `POST {meal}/open-voting`, `POST {meal}/votes` | 후보 마감, 투표 열기, 한 표 투표. 투표에 `candidateId`를 전달한다. |
| 3 | `POST {meal}/finalize-random`, `POST {meal}/finalize-vote` | 제출 후보에서 추첨하거나 최다 득표 후보를 확정한다. 동률을 확정할 때는 `candidateId`가 필요하다. |
| 4 | `GET /api/meetings/:meetingId/time-options`, `POST /api/meetings/:meetingId/time-options`, `PUT /api/meetings/:meetingId/time-votes`, `POST /api/meetings/:meetingId/finalize-time` | 시간 후보 조회·등록, 본인의 시간 투표 목록 저장, 시간 확정. |
| 4 | `POST /api/meetings/:meetingId/minutes`, `PATCH /api/meetings/:meetingId/minutes/:minutesId`, `DELETE /api/meetings/:meetingId/minutes/:minutesId` | 회의록 등록 및 본인 회의록 수정·삭제. 확정 시간과 회의록은 회의 상세 조회에 포함한다. |
| 식당 검색 | `POST /api/restaurants/search` | 룰렛 결과와 현재 좌표로 주변 식당을 검색한다. |

4단계의 시간·회의록 API에도 팀 소속과 회의 관계 검사를 적용한다. 팀 응답의 초대 코드는 팀장에게만 포함한다.

## 2단계 구현 결정

- [첫 마이그레이션](../db/migrations/001-members-teams-meetings.sql)의 테이블을 사용한다. 신규 회원가입은 아이디에 영문·숫자 6~16자, 비밀번호에 영문·숫자·특수문자를 각각 포함한 6~16자, 닉네임에 한글·영문·숫자 2~8자를 요구한다. 화면과 API는 [같은 입력 규칙](../public/signup-rules.js)을 사용한다. 로그인은 기존 계정의 아이디와 비밀번호 형식도 허용한다. 아이디 중복과 로그인 비교 시 영문 대소문자를 구분하지 않으며, 비밀번호는 사용자별 임의 salt와 `scrypt`로 해시한다.
- 가입 시 세션을 발급한다. 쿠키 `what_to_eat_session`에는 임의 토큰을 넣고, DB에는 SHA-256 토큰 해시와 7일 후 만료 시각을 저장한다. 쿠키는 `HttpOnly`와 `SameSite=Lax`를 사용한다. 로그인 시 현재 브라우저의 토큰을 교체하고, 로그아웃 시 DB 행과 쿠키를 지운다. HTTPS 배포에서는 `SESSION_COOKIE_SECURE=true`를 설정한다. [인증 코드](../src/auth.js)
- 내 팀 목록은 `{ teams }`, 팀 상세는 `{ team, meetings }`로 반환한다. `team.role`은 `LEADER` 또는 `MEMBER`이며 `team.inviteCode`는 팀장 응답에만 있다. 초대 코드는 24자리 대문자 16진수다. 이미 소속된 팀에 다시 가입하면 `409`가 반환된다. [팀·회의 코드](../src/teams.js)
- 회의 생성은 `title`과 선택 입력인 `description`을 받는다. 생성·상세 응답의 `{ meeting }`에는 `id`, `teamId`, `createdBy`, `title`, `description`, `createdAt`이 있다. 상세 조회는 팀 ID와 회의 ID를 함께 확인한다. [권한 테스트](../tests/stage2.test.js)

## 3단계 검증과 4단계 인수인계

- `npm test`는 버전 1 DB 업그레이드와 재실행, 직접 입력·추천 후보, 작성자 권한, 접수 마감, 사용자별 투표, 동률 선택, 별도 DB 연결의 동시 확정 요청을 확인한다. SQLite 트리거로 식사 행과 결과 삽입을 각각 실패시켜 회의 생성과 확정이 롤백되는지도 확인한다. [3단계 테스트](../tests/stage3.test.js)
- 시간 후보와 다중 선택 투표, 회의록은 다음 마이그레이션에서 추가한다. 회의별 라우터를 연결할 때 기존 세션, 팀 소속과 회의 관계 검사를 재사용한다. [팀·회의 코드](../src/teams.js)
- 회의 상세에 시간 후보·확정 시간과 회의록을 추가한다. 시간 투표는 가능한 시간을 여러 개 선택하는 흐름이며, 회의록 수정·삭제는 작성자 ID로 제한한다. [회의 상세 화면](../public/workspace.html)
