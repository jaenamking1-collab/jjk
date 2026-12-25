# AGENTS.md — Codex 용 입구

**규칙 원본은 `CLAUDE.md` 하나다. 작업을 시작하기 전에 `CLAUDE.md` 를 끝까지 읽고 그대로 따른다.**
여기에 규칙을 베껴 적지 않는다 — 2026-11-24 에 베낀 사본이 한 달 만에 낡아 최신 규칙이 빠져 있었다(2026-12-25 정리).

## 0. 사용자에게는 존댓말로, 전부 한국어로 답한다 — 예외 없다

## Codex 에서 다른 점

- `CLAUDE.md` 의 '규칙 목록' 표에서 고칠 파일에 맞는 것을 찾아 **직접 읽는다**: `.claude/rules/<주제>.md`, 그 폴더의 `CLAUDE.md`. 저절로 읽힌다고 기대하지 않는다.
- 스킬 이름이 나오면 `.claude/skills/<이름>/SKILL.md` 를 직접 읽는다. `gas-deploy`·`dist-public-release`·`private-sheet-apply` 는 Claude 계정에만 있으니 `.claude/rules/deploy.md`·`public-page.md`·`backend.md` 를 따른다.
- `start_session`·`reveal_path`·`SendUserFile` 은 Claude 앱 도구다. Codex 에서는 같은 일을 하는 기능(새 대화는 `create_thread`)을 쓴다.
- 공통 규칙과 일지는 `~/claude-memory/`(`일하는_방식.md`, `jjk/WORKLOG.md`)에 있다.
- 이 저장소는 **공개**다. 비밀번호·실명·금액을 적지 않는다. 자동 저장 훅은 `.codex/hooks.json`.
