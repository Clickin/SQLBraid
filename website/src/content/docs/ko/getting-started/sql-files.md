---
title: SQL 파일 가져오기
description: TypeScript 7.1로 SQL 파일의 매개변수를 검사하고 Vite로 쿼리를 불러옵니다.
---

이 실험 기능은 파일 하나에 행을 반환하는 쿼리 하나를 작성할 때 사용하세요.
JavaScript 표현식이나 쿼리에 연결한 스키마가 필요하면 [인라인 템플릿](/SQLBraid/ko/getting-started/vite/)을 사용하세요.

## TypeScript와 Vite 설정하기

Node.js 22.18.0 이상을 사용하세요. TypeScript는 타입 검사를 위해 콘텐츠 매퍼를 실행합니다. Vite는 실행할 모듈을 만듭니다.
`contentMappers`는 `compilerOptions` 밖의 최상위에 추가하세요.

```sh
pnpm add @sqlbraid/template
pnpm add -D typescript@7.1.2 vite@8 @sqlbraid/vite
```

**vite.config.ts**

```ts
import { defineConfig } from "vite";
import sqlbraid from "@sqlbraid/vite";

export default defineConfig({ plugins: [sqlbraid({ sqlFiles: true })] });
```

Vite는 `dialect`와 `limits.maxNestingDepth`를 적용해 SQL 파일을 분석합니다. 기본 방언이 아니면 해당 SQLBraid 방언 패키지를 설치하세요. 생성된 모듈은 이 패키지의 `sql` 태그를 가져옵니다. 사용자 정의 방언에는 인라인 템플릿을 사용하세요.

TypeScript 매퍼는 Vite 설정을 읽지 않습니다. PostgreSQL 어휘 규칙과 기본 중첩 한도를 사용하므로 Vite가 허용하는 SQL에도 오류를 표시할 수 있습니다.

**tsconfig.json**

```json
{
  "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "strict": true },
  "contentMappers": [{ "package": "@sqlbraid/vite" }]
}
```

## 쿼리 작성하고 호출하기

두 파일을 같은 디렉터리에 저장하세요. 행 타입은 TypeScript에서 선언하세요. 매퍼는 SQL에서 열 타입을 추론하지 않습니다.

**users.sql**

```sql
SELECT id, name FROM users
/*@braid where*/
  AND team_id = ${team: number}
  /*@braid if ${filter}*/
    AND name = ${name: string}
  /*@braid end*/
/*@braid end*/
```

**main.ts**

<!-- doc-snippet: skip -->

```ts
import users, { type Params } from "./users.sql";

type User = { id: string; name: string };
const team: Params = { team: 1, filter: false };
const allNames = users<User>(team);
const oneName = users<User>({ team: 1, filter: true, name: "Ada" });
```

`filter: false`이면 팩터리는 `name`을 읽지 않습니다. `filter: true`이면 TypeScript가 `name`을 요구합니다.
애플리케이션에서 반환된 쿼리를 `db.all()`에 전달하세요.

## 파일 검사하기

신뢰하는 프로젝트에서만 다음 명령을 실행하세요. 이 옵션은 TypeScript가 매퍼 패키지를 실행하도록 허용합니다.

```sh
pnpm exec tsc --noEmit --runExternalCode
```

두 번째 호출에서 `name: "Ada"`를 지워 보세요. TypeScript가 호출 위치에 누락된 매개변수를 표시합니다.
인수를 복원하세요. 신뢰하는 작업 공간에서 TypeScript 7.1 언어 서버의 외부 코드 실행을 허용하세요.
객체의 `team`에서 정의로 이동하세요. SQL에서 매개변수 이름에 포인터를 올리면 타입이 표시됩니다.

## 매개변수 규칙

- `${id}` 또는 `${id: number}`를 사용하세요. 한 번 지정한 타입은 같은 이름의 모든 매개변수에 적용됩니다.
- `string`, `number`, `boolean`, `bigint`, `Date`, `Uint8Array`를 사용하세요. 널을 허용하려면 `| null`을 추가하세요.
- `if`와 `when`에는 불리언을 사용하세요. 조건이 6개를 넘으면 모든 매개변수를 전달하세요.
- 매개변수가 없는 팩터리는 인수 없이 호출하세요.

타입 표기는 값을 변환하거나 데이터베이스 타입을 지정하지 않습니다. 팩터리는 SQL 조각이 아니라 값을 바인딩합니다.

## 문제 해결

| 증상                                  | 조치                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------- |
| TypeScript가 SQL 모듈을 찾지 못합니다 | 작업 공간의 TypeScript 버전, 매퍼 설정, 외부 코드 실행 권한을 확인하세요. |
| Vite가 문자열을 반환합니다            | 가져오기 경로에서 `?raw`를 제거하세요. `sqlFiles: true`를 확인하세요.     |
| 타입이 충돌합니다                     | 표시된 이름을 수정하거나 두 번째 타입 표기를 제거하세요.                  |
| Node.js가 파일을 불러오지 못합니다    | 먼저 Vite로 빌드하세요. 매퍼는 Node.js 로더가 아닙니다.                   |
