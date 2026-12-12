"""Native Git guard: inspect staged additions and every outgoing commit.

No matched values are printed. Optional private terms live outside this repo.
"""
import os
import re
import subprocess
import sys
from pathlib import Path


def git(*args):
    p = subprocess.run(['git', '-c', 'core.quotepath=false', *args], capture_output=True)
    if p.returncode:
        raise RuntimeError('Git inspection failed')
    return p.stdout


DENIED = re.compile(r'(^|/)(transcripts|sessions|archived_sessions|개인적인거|학생명단|생기부)(/|$)|\.(jsonl|talk|sqlite\d*|db|gz|zip|7z|hwp|hwpx|docx?|xlsx?|csv|pdf|pptx?|pem|pfx|key)$', re.I)
PATTERNS = [
    ('national-id', re.compile(r'(?<!\d)\d{6}-[1-4]\d{6}(?!\d)')),
    ('phone', re.compile(r'(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)')),
    ('access-token', re.compile(r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:ant-)?[A-Za-z0-9_-]{30,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16})')),
    ('private-key', re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----')),
    ('assigned-secret', re.compile(r'''\b(?:APP_TOKEN|password|passwd)\s*[:=]\s*["']([^"'\s]{8,})["']''', re.I)),
]


def inspect(names, diff):
    issues = []
    for name in names.decode('utf-8', 'replace').split('\0'):
        if name and DENIED.search(name):
            issues.append((name, 'private-file-type'))
    private = Path.home() / '.privacy-vault' / 'public-deny.txt'
    terms = private.read_text(encoding='utf-8').splitlines() if private.exists() else []
    current = ''
    for line in diff.decode('utf-8', 'replace').splitlines():
        if line.startswith('+++ b/'):
            current = line[6:]
        elif line.startswith('+') and not line.startswith('+++'):
            body = line[1:]
            for label, rx in PATTERNS:
                if rx.search(body):
                    issues.append((current, label))
            if any(t and t in body for t in terms):
                issues.append((current, 'private-term'))
    if issues:
        for name, label in sorted(set(issues))[:12]:
            print(f'Privacy guard blocked: {name} [{label}]', file=sys.stderr)
        return False
    return True


def check_commit(commit):
    # --root and -m also inspect initial and merge commits, including intermediate leaks.
    args = ['diff-tree', '--root', '-m', '--no-commit-id', '-r', '--diff-filter=ACMRT']
    names = git(*args, '--name-only', '-z', commit)
    diff = git(*args, '-p', '-U0', '--no-ext-diff', '--no-textconv', commit)
    return inspect(names, diff)


def main():
    if sys.argv[1] == 'pre-commit':
        args = ['diff', '--cached', '--diff-filter=ACMRT']
        return 0 if inspect(git(*args, '--name-only', '-z'), git(*args, '-U0', '--no-ext-diff', '--no-textconv')) else 1
    for line in sys.stdin:
        fields = line.split()
        if len(fields) != 4:
            raise RuntimeError('Invalid push input')
        _, local, _, remote = fields
        if set(local) == {'0'}:
            continue
        if set(remote) == {'0'}:
            # A new ref exposes its entire reachable history.
            commits = git('rev-list', local)
        else:
            git('cat-file', '-e', remote + '^{commit}')
            commits = git('rev-list', local, '^' + remote)
        for commit in commits.decode('ascii').split():
            if not check_commit(commit):
                return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        print('Privacy guard: inspection failed; upload blocked.', file=sys.stderr)
        sys.exit(1)
