#!/usr/bin/env python3
"""cctoolkit with-postgres — a command run against a throwaway PostgreSQL, removed after it.

    cctoolkit with-postgres [--image IMAGE] [--wait SECONDS] -- <command>

Starts a `postgres:16` container (`--image` to change it) published on a free local port, waits until
`pg_isready` answers over TCP (default 60 s), then runs the command under bash, `{postgresUrl}` replaced
by the database URL in its words and in the value of every environment variable
(`DATABASE_URL={postgresUrl} cctoolkit with-postgres -- cargo test`), `KIT_POSTGRES_URL` set to it. One word
is a shell line, several are joined as words. The container is removed when the command ends, green or red,
or when the job is stopped: it carries the label `cctoolkit.bg=<job>` of the `cctoolkit bg` job it runs in
(`CCTOOLKIT_BG_JOB`), which `cctoolkit bg stop` removes too — a hard kill leaves the wrapper no time.
Called by run-plan's final check for a suite of `commands.finalCheck.suites` that `requires` postgres,
after `cctoolkit docker-up`.

Prints `postgres=ready <url>` before the command, `postgres=down — <why>` and exit 1 when the database never
answers. Exit: the command's; 1 database down; 2 usage or no `docker` CLI.
"""
import os
import shlex
import shutil
import signal
import subprocess
import sys
import time
import uuid

USER = PASSWORD = DB = "postgres"
CLI = None


def docker_cli():
    """The `docker` CLI, `DOCKER_BIN` overriding it; on Windows a script without `.exe` runs under bash."""
    cli = shutil.which(os.environ.get("DOCKER_BIN", "docker")) or os.environ.get("DOCKER_BIN", "")
    if not cli or not os.path.isfile(cli):
        return None
    return [shutil.which("bash") or "bash", cli] if os.name == "nt" and not cli.lower().endswith(".exe") else [cli]


def docker(*args, **kw):
    return subprocess.run([*CLI, *args], capture_output=True, text=True, **kw)


def main(argv):
    image, wait_max = "postgres:16", 60
    if "--" not in argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    i = argv.index("--")
    opts, words = argv[:i], argv[i + 1:]
    while opts:
        if opts[0] in ("--image", "--wait") and len(opts) > 1:
            if opts[0] == "--image":
                image = opts[1]
            elif opts[1].isdigit():
                wait_max = int(opts[1])
            else:
                print("with-postgres: --wait takes seconds", file=sys.stderr)
                return 2
            opts = opts[2:]
        else:
            print(__doc__.strip(), file=sys.stderr)
            return 2
    if not words:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    global CLI
    CLI = docker_cli()
    if not CLI:
        print("with-postgres: no docker CLI", file=sys.stderr)
        return 2
    job = os.environ.get("CCTOOLKIT_BG_JOB", "")
    name = f"cctoolkit-pg-{job or uuid.uuid4().hex[:8]}"
    docker("rm", "-f", name)  # a container left by a job killed hard
    run = ["run", "-d", "--rm", "--name", name, "--label", f"cctoolkit.bg={job}", "-p", "127.0.0.1::5432",
           "-e", f"POSTGRES_USER={USER}", "-e", f"POSTGRES_PASSWORD={PASSWORD}", "-e", f"POSTGRES_DB={DB}", image]
    started = docker(*run)
    if started.returncode != 0:
        print(f"postgres=down — docker run failed: {(started.stderr or started.stdout).strip()[:300]}")
        return 1

    def remove(*_):
        docker("rm", "-f", name)
        if _:
            sys.exit(143)

    signal.signal(signal.SIGTERM, remove)
    try:
        port = docker("port", name, "5432/tcp").stdout.strip().splitlines()
        port = port[0].rsplit(":", 1)[-1] if port else ""
        # The image's init server listens on its socket only: TCP answers once the real server is up.
        deadline = time.time() + wait_max
        while docker("exec", name, "pg_isready", "-h", "127.0.0.1", "-U", USER, "-d", DB).returncode != 0:
            if time.time() >= deadline or not port:
                print(f"postgres=down — {'no published port' if not port else f'pg_isready silent for {wait_max} s'}")
                return 1
            time.sleep(1)
        url = f"postgres://{USER}:{PASSWORD}@127.0.0.1:{port}/{DB}"
        print(f"postgres=ready {url}", flush=True)
        env = {k: v.replace("{postgresUrl}", url) for k, v in os.environ.items()}
        env["KIT_POSTGRES_URL"] = url
        words = [w.replace("{postgresUrl}", url) for w in words]
        line = words[0] if len(words) == 1 else shlex.join(words)
        return subprocess.run([shutil.which("bash") or "bash", "-c", line], env=env).returncode
    finally:
        remove()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
