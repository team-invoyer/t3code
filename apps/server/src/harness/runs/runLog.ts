// Ported from Harness `runs.rs`: the last lines a command printed, colour codes dropped.

export const LOG_LINES = 200;
const LINE_LENGTH = 2000;
const PARTIAL_LENGTH = 8000;

// CSI sequences (colours, cursor moves) and OSC sequences (links, titles).
const ANSI = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[@-_]/gu;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export class RunLog {
  private readonly lines: Array<string> = [];
  private partial = "";

  push(chunk: string): void {
    this.partial += stripAnsi(chunk).replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
    let at = this.partial.indexOf("\n");
    while (at !== -1) {
      if (this.lines.length === LOG_LINES) this.lines.shift();
      this.lines.push(this.partial.slice(0, at).slice(0, LINE_LENGTH));
      this.partial = this.partial.slice(at + 1);
      at = this.partial.indexOf("\n");
    }
    if (this.partial.length > PARTIAL_LENGTH) this.partial = this.partial.slice(-PARTIAL_LENGTH);
  }

  /** Oldest first, with a line that is still being written. */
  tail(): Array<string> {
    return this.partial === "" ? [...this.lines] : [...this.lines, this.partial];
  }
}
