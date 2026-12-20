#!/usr/bin/env python3
"""Per-user Docker shells for the Tab Audio /video/editor AI. Only the Worker may call it."""
import hmac, json, os, re, shlex, shutil, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

TOKEN = os.environ["SANDBOX_TOKEN"].encode()
ROOT = Path(os.environ.get("SANDBOX_ROOT", "/srv/tab-shell/users"))
IMAGES = ROOT.parent / "images"
HOST_RESERVE = 4 * 1024 * 1024 * 1024
IMAGE = os.environ.get("SANDBOX_IMAGE", "tab-audio-shell")
HOME = "/home/node/project"
OUTPUT_LIMIT = 12 * 1024
OUTPUT_HEAD = 2 * 1024
FILE_LIMIT = 100 * 1024 * 1024
DISK_LIMIT = 2 * 1024 * 1024 * 1024
MAX_RUNNING = 3
IDLE_SECONDS = 20 * 60
USER = re.compile(r"[0-9a-f]{32}")
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\r(?!\n)")
runs = threading.BoundedSemaphore(2)
lock = threading.Lock()
last_used = {}


def docker(*args, **kw):
    return subprocess.run(["docker", *args], capture_output=True, text=True, **kw)


def name(user):
    return f"tabshell-{user}"


def running():
    out = docker("ps", "--filter", "name=^tabshell-", "--format", "{{.Names}}").stdout.split()
    return [n.removeprefix("tabshell-") for n in out]


class Unavailable(Exception):
    pass


def mount_workspace(user):
    """Each workspace is its own 2 GiB ext4 image, so one user cannot fill the host disk."""
    home, image = ROOT / user, IMAGES / f"{user}.img"
    if os.path.ismount(home):
        return False
    fresh = not image.exists()
    if fresh:
        if shutil.disk_usage(IMAGES).free < HOST_RESERVE + DISK_LIMIT:
            raise Unavailable("The shell server is out of disk space.")
        subprocess.run(["truncate", "-s", str(DISK_LIMIT), str(image)], check=True)
        subprocess.run(["mkfs.ext4", "-q", "-m", "0", "-E", "root_owner=1000:1000", str(image)], check=True)
    home.mkdir(mode=0o700, exist_ok=True)
    subprocess.run(["mount", "-o", "loop,nosuid,nodev", str(image), str(home)], check=True)
    if fresh:
        (home / "lost+found").rmdir()
    return fresh


def ensure(user):
    """Starts the user's container, seeding the Open Slide starter on first use."""
    with lock:
        last_used[user] = time.time()
        home = ROOT / user
        if mount_workspace(user):
            docker("run", "--rm", "--network", "none", "--user", "1000:1000", "-v", f"{home}:/out", IMAGE,
                   "cp", "-a", "/opt/starter/.", "/out/", check=True)
        state = docker("inspect", "-f", "{{.State.Running}}", name(user))
        if state.returncode == 0 and state.stdout.strip() == "true":
            return
        live = running()
        for idle in sorted(live, key=lambda u: last_used.get(u, 0))[: max(0, len(live) - MAX_RUNNING + 1)]:
            docker("stop", "-t", "2", name(idle))
        if state.returncode == 0:
            docker("start", name(user), check=True)
            return
        docker("run", "-d", "--name", name(user), "--hostname", "tab-audio-shell", "--user", "1000:1000",
               "--network", "tabshell", "--dns", "1.1.1.1", "--memory", "512m", "--memory-swap", "1g", "--cpus", "1",
               "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
               "--ulimit", "nofile=4096:4096", "--ulimit", "fsize=1073741824", "--tmpfs", "/tmp:rw,size=256m",
               "-v", f"{home}:{HOME}", "-w", HOME, IMAGE, check=True)


def reaper():
    while True:
        time.sleep(60)
        for user in running():
            if time.time() - last_used.get(user, 0) > IDLE_SECONDS:
                with lock:
                    if time.time() - last_used.get(user, 0) > IDLE_SECONDS:
                        docker("stop", "-t", "2", name(user))


def relative(path, fallback=""):
    """Validates a workspace-relative path like the browser shell does."""
    raw = (path if isinstance(path, str) else fallback).strip().replace("\\", "/")
    raw = re.sub(r"^/home/(node/)?project(/|$)", "", raw)
    parts = [p for p in raw.split("/") if p not in ("", ".")]
    if raw.startswith("/") or ".." in parts or len(raw) > 500:
        raise ValueError("Use a path inside the shell workspace.")
    return "/".join(parts)


class Output:
    def __init__(self):
        self.head, self.tail, self.total = "", "", 0

    def add(self, text):
        text = ANSI.sub("", text)
        self.total += len(text)
        if len(self.head) < OUTPUT_HEAD:
            take = OUTPUT_HEAD - len(self.head)
            self.head += text[:take]
            text = text[take:]
        self.tail = (self.tail + text)[-(OUTPUT_LIMIT - OUTPUT_HEAD):]

    def text(self):
        dropped = self.total - len(self.head) - len(self.tail)
        return self.head + (f"\n[... {dropped} characters omitted ...]\n" if dropped > 0 else "") + self.tail


def run(user, body, beat):
    command = body.get("command") if isinstance(body.get("command"), str) else ""
    command = command.strip()
    if not command or len(command) > 4000:
        raise ValueError("Give a shell command of up to 4000 characters.")
    try:
        timeout = min(600, max(1, round(float(body.get("timeoutSeconds") or 60))))
    except (TypeError, ValueError):
        timeout = 60
    cwd = relative(body.get("cwd"), "")
    background = body.get("background") is True
    ensure(user)
    workdir = f"{HOME}/{cwd}".rstrip("/")
    if background:
        script = ("mkdir -p .shell; [ -f .shell/background.pid ] && kill -- -$(cat .shell/background.pid) 2>/dev/null; "
                  f"setsid bash -lc {shlex.quote(command)} > .shell/background.log 2>&1 < /dev/null & echo $! > .shell/background.pid")
        docker("exec", "-w", HOME, name(user), "bash", "-c", script, check=True)
        time.sleep(3)
        log = docker("exec", "-w", HOME, name(user), "tail", "-c", str(OUTPUT_LIMIT), ".shell/background.log").stdout
        return {"ok": True, "summary": "Started in the background; output goes to .shell/background.log",
                "data": {"sandbox": "server", "exitCode": None, "timedOut": False, "running": True, "durationMs": 3000,
                         "output": ANSI.sub("", log), "truncated": False}}
    started = time.time()
    proc = subprocess.Popen(["docker", "exec", "-w", workdir, name(user), "timeout", "-s", "KILL", str(timeout),
                             "bash", "-lc", command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    output = Output()
    reader = threading.Thread(target=lambda: [output.add(chunk.decode(errors="replace")) for chunk in iter(lambda: proc.stdout.read1(4096), b"")])
    reader.start()
    try:
        while reader.is_alive() and time.time() - started < timeout + 10:
            reader.join(2)
            beat()
    except OSError:
        # The editor cancelled or disconnected; restarting kills the command inside the container.
        proc.kill()
        docker("restart", "-t", "1", name(user))
        raise
    if reader.is_alive():
        proc.kill()
        docker("restart", "-t", "1", name(user))
    code = proc.wait()
    reader.join(5)
    last_used[user] = time.time()
    timed_out = code in (124, 137) and time.time() - started >= timeout
    return {"ok": True, "summary": f"Stopped after {timeout}s timeout" if timed_out else f"Exited with code {code}",
            "data": {"sandbox": "server", "exitCode": None if timed_out else code, "timedOut": timed_out, "running": False,
                     "durationMs": round((time.time() - started) * 1000), "output": output.text(),
                     "truncated": output.total > len(output.head) + len(output.tail)}}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def reply(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def user(self):
        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode(), b"Bearer " + TOKEN):
            self.reply(401, {"error": "Unauthorized"})
            return None
        user = self.headers.get("X-Shell-User", "")
        if not USER.fullmatch(user):
            self.reply(400, {"error": "Missing shell user"})
            return None
        return user

    def query_path(self):
        return parse_qs(urlparse(self.path).query).get("path", [""])[0]

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            return self.reply(200, {"ok": True})
        if urlparse(self.path).path != "/v1/files":
            return self.reply(404, {"error": "Not found"})
        user = self.user()
        if not user:
            return
        # Files move through the container as its own user, so workspace symlinks cannot reach the host.
        try:
            path = relative(self.query_path())
            if not path:
                raise ValueError("Give a file path.")
            ensure(user)
        except ValueError as error:
            return self.reply(400, {"error": str(error)})
        except (Unavailable, subprocess.CalledProcessError):
            return self.reply(503, {"error": "The server shell could not start.", "unavailable": True})
        stat = docker("exec", "-w", HOME, name(user), "stat", "-L", "-c", "%F %s", "--", path)
        kind, _, size = stat.stdout.strip().rpartition(" ")
        if stat.returncode or kind != "regular file":
            return self.reply(404, {"error": f"{path} is not a file in the shell workspace."})
        if int(size) > FILE_LIMIT:
            return self.reply(413, {"error": "Files over 100 MiB cannot be imported."})
        proc = subprocess.Popen(["docker", "exec", "-w", HOME, name(user), "head", "-c", str(FILE_LIMIT), "--", path],
                                stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
        data = proc.stdout.read()
        proc.wait()
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_PUT(self):
        if urlparse(self.path).path != "/v1/files":
            return self.reply(404, {"error": "Not found"})
        user = self.user()
        if not user:
            return
        size = int(self.headers.get("Content-Length") or -1)
        if size < 0 or size > FILE_LIMIT:
            return self.reply(413, {"error": "Files over 100 MiB cannot be copied into the shell."})
        try:
            path = relative(self.query_path())
            if not path:
                raise ValueError("Give a file path.")
            ensure(user)
        except ValueError as error:
            return self.reply(400, {"error": str(error)})
        except (Unavailable, subprocess.CalledProcessError):
            return self.reply(503, {"error": "The server shell could not start.", "unavailable": True})
        proc = subprocess.Popen(["docker", "exec", "-i", "-w", HOME, name(user), "sh", "-c",
                                 'mkdir -p "$(dirname "$1")" && t=$(mktemp "$1.XXXXXX.part") && '
                                 '{ cat > "$t" && [ "$(wc -c < "$t")" -eq "$2" ] && mv -fT "$t" "$1" '
                                 '|| { rm -f "$t"; exit 1; }; }',
                                 "sh", f"./{path}", str(size)],
                                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        left = size
        try:
            while left:
                chunk = self.rfile.read(min(left, 1 << 20))
                if not chunk:
                    break
                proc.stdin.write(chunk)
                left -= len(chunk)
        except OSError:
            pass
        finally:
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass
        if proc.wait() or left:
            if left:
                self.close_connection = True
            return self.reply(400, {"error": f"Could not write {path} in the shell workspace (it holds up to 2 GiB)."})
        self.reply(200, {"path": f"{HOME}/{path}", "bytes": size})

    def do_POST(self):
        if urlparse(self.path).path != "/v1/run":
            return self.reply(404, {"error": "Not found"})
        user = self.user()
        if not user:
            return
        size = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(min(size, 16384)) or b"{}")
        except ValueError:
            return self.reply(400, {"error": "Invalid JSON"})
        if not runs.acquire(timeout=30):
            return self.reply(503, {"error": "The shell server is busy."})
        # Leading spaces keep proxies from timing out long commands; JSON allows them.
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        write = lambda raw: self.wfile.write(b"%x\r\n%s\r\n" % (len(raw), raw)) and self.wfile.flush()
        try:
            try:
                result = run(user, body, lambda: write(b" "))
            except ValueError as error:
                result = {"error": str(error)}
            except (Unavailable, subprocess.CalledProcessError):
                result = {"error": "The server shell could not start.", "unavailable": True}
            write(json.dumps(result).encode())
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            runs.release()


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    IMAGES.mkdir(mode=0o700, exist_ok=True)
    threading.Thread(target=reaper, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", 8088), Handler).serve_forever()
