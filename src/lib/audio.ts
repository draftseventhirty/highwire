import { rmSync } from "node:fs";

export interface StreamMetadata {
  StreamTitle?: string;
  StreamUrl?: string;
}

/**
 * Runs mpv as a child process and controls it over JSON IPC.
 *
 * Two IPC channels are opened deliberately:
 *
 * - `--input-ipc-server=<socket>` gives the bidirectional socket IPC needs (a pipe's read end
 *   cannot be written to, so `fd://0` alone delivers no metadata).
 * - `--input-ipc-client=fd://0` makes mpv hold a second connection on the child's own stdin, and
 *   mpv quits when that connection closes. That is the lifetime tie: whenever this process dies —
 *   window closed, crash, `kill -9` — the write end of the pipe closes and mpv shuts itself down,
 *   so audio can never outlive the app.
 */
export class NativeRadioPlayer {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private socket: { write(chunk: string): unknown; end(): unknown } | null = null;
  private ipcPath = `/tmp/highwire-mpv-${process.pid}.sock`;
  private volume = 0.8;
  private muted = false;

  onPlay?: () => void;
  onStop?: () => void;
  onMetadata?: (meta: StreamMetadata) => void;

  async play(url: string) {
    await this.stop();

    const volPercent = this.muted ? 0 : Math.round(this.volume * 100);
    rm_socket(this.ipcPath);

    const proc = Bun.spawn(
      [
        "mpv",
        "--no-video",
        "--no-terminal",
        `--input-ipc-server=${this.ipcPath}`,
        "--input-ipc-client=fd://0",
        `--volume=${volPercent}`,
        url,
      ],
      { stdin: "pipe", stdout: "ignore", stderr: "ignore" },
    );

    this.proc = proc;
    register_exit_guard(this.kill_now);

    // mpv exiting on its own (stream error, `quit`) must not leave the UI thinking it plays.
    proc.exited.then(() => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.socket = null;
      this.onStop?.();
    });

    this.onPlay?.();
    void this.connect_socket(proc);
  }

  /** Stop playback: close the kill-switch pipe, then make sure the process is gone. */
  async stop() {
    const proc = this.proc;
    this.proc = null;
    this.socket = null;
    if (!proc) {
      this.onStop?.();
      return;
    }

    // Closing stdin ends mpv's fd://0 connection, which is mpv's own cue to quit.
    close_stdin(proc);
    const exited = await Promise.race([
      proc.exited.then(() => true),
      Bun.sleep(600).then(() => false),
    ]);
    if (!exited) kill(proc);

    rm_socket(this.ipcPath);
    this.onStop?.();
  }

  /** Synchronous teardown for process-exit paths, where nothing can be awaited. */
  kill_now = () => {
    const proc = this.proc;
    this.proc = null;
    this.socket = null;
    if (!proc) return;
    close_stdin(proc);
    kill(proc);
    rm_socket(this.ipcPath);
  };

  setVolume(vol: number, muted: boolean) {
    this.volume = vol;
    this.muted = muted;
    if (!this.socket) return;

    // Instant live volume & mute update via mpv IPC (no stream restart!)
    const volPercent = muted ? 0 : Math.round(vol * 100);
    try {
      this.socket.write(
        JSON.stringify({ command: ["set_property", "volume", volPercent] }) +
          "\n",
      );
    } catch {}
  }

  private async connect_socket(proc: ReturnType<typeof Bun.spawn>) {
    for (let i = 0; i < 40; i++) {
      await Bun.sleep(100);
      if (this.proc !== proc) return;
      try {
        let buffer = "";
        const socket = await Bun.connect({
          unix: this.ipcPath,
          socket: {
            open: (sock: {
              write(chunk: string): unknown;
            }) => {
              // Observe live track title & ICY metadata changes
              sock.write(
                JSON.stringify({
                  command: ["observe_property", 1, "media-title"],
                }) +
                  "\n" +
                  JSON.stringify({
                    command: ["observe_property", 2, "metadata"],
                  }) +
                  "\n",
              );
            },
            data: (_sock: unknown, data: Uint8Array) => {
              buffer += new TextDecoder().decode(data);
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";

              for (const line of lines) {
                if (!line.trim()) continue;
                this.handle_message(line);
              }
            },
          },
        });
        if (this.proc !== proc) {
          try {
            socket.end();
          } catch {}
          return;
        }
        this.socket = socket as unknown as typeof this.socket;
        return;
      } catch {
        // Socket not ready yet, retry
      }
    }
  }

  private handle_message(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg?.event !== "property-change") return;

    if (msg.name === "media-title" && typeof msg.data === "string") {
      // Ignore raw URL/playlist filenames until the real ICY title arrives
      if (!msg.data.startsWith("http") && !msg.data.endsWith(".pls")) {
        this.onMetadata?.({ StreamTitle: msg.data });
      }
      return;
    }

    if (msg.name === "metadata" && msg.data) {
      const title =
        msg.data["icy-title"] || msg.data["TITLE"] || msg.data["title"];
      // SomaFM and friends advertise artwork in icy-logo; icy-url is the homepage.
      const artwork = msg.data["icy-logo"] || msg.data["icy_artwork"];
      const streamUrl = artwork || msg.data["icy-url"] || msg.data["StreamUrl"];
      if (title || streamUrl) {
        this.onMetadata?.({ StreamTitle: title, StreamUrl: streamUrl });
      }
    }
  }
}

function close_stdin(proc: ReturnType<typeof Bun.spawn>) {
  try {
    (proc.stdin as unknown as { end?(): void })?.end?.();
  } catch {}
}

function kill(proc: ReturnType<typeof Bun.spawn>) {
  try {
    proc.kill();
  } catch {}
}

function rm_socket(path: string) {
  try {
    rmSync(path, { force: true });
  } catch {}
}

/**
 * Last-resort teardown, registered once per process. gpuix-svelte exits with `process.exit(0)`
 * when the window closes, which runs `exit` handlers; a signal or a crash is covered too. The
 * fd://0 pipe is what reliably stops mpv, this only makes it immediate.
 */
let guard_registered = false;
const guards = new Set<() => void>();

function register_exit_guard(run: () => void) {
  guards.add(run);
  if (guard_registered) return;
  guard_registered = true;

  const teardown = () => {
    for (const guard of guards) {
      try {
        guard();
      } catch {}
    }
  };

  process.on("exit", teardown);
  process.on("beforeExit", teardown);
  process.on("uncaughtException", (err) => {
    teardown();
    console.error(err);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      teardown();
      process.exit(0);
    });
  }
}
